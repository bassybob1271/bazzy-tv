"""Texts: confirming a member's mobile, Twilio's reports and replies, and Bazzy staff's news texts."""
from __future__ import annotations

import uuid
from datetime import timedelta

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import case, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.music_fans import unknown_link
from app.api.routes.waitlist import _staff
from app.core.config import settings
from app.core.security import get_current_user
from app.db.database import get_db
from app.models.models import TextMessage, User
from app.services import texts

router = APIRouter(prefix="/texts", tags=["texts"])

CODES_AN_HOUR = 3


class CodeIn(BaseModel):
    code: str = Field(..., pattern=r"^\d{4,10}$")


class NewsIn(BaseModel):
    text: str = Field(..., min_length=2, max_length=400)


# ── A member's own number ──────────────────────────────────────────────────────────────────────────────

@router.get("/me")
async def mine(me: User = Depends(get_current_user)):
    return {"mobile": me.mobile, "confirmed": bool(me.mobile and me.mobile_confirmed),
            "can_confirm": bool(texts.can_confirm() and me.mobile and not me.mobile_confirmed and texts.reachable(me.mobile))}


@router.post("/me/code")
async def send_code(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    if not texts.can_confirm():
        raise HTTPException(409, "Confirming mobiles isn't available yet.")
    if not me.mobile or not texts.reachable(me.mobile):
        raise HTTPException(400, "We can only text US and Canadian mobiles for now.")
    if me.mobile_confirmed:
        raise HTTPException(400, "That number is already confirmed.")
    hour = texts._now() - timedelta(hours=1)
    recent = (await db.execute(select(func.count()).select_from(TextMessage).where(
        TextMessage.kind == "code", TextMessage.created_at >= hour, (TextMessage.user_id == me.id) | (TextMessage.mobile == me.mobile)))).scalar_one()
    if recent >= CODES_AN_HOUR:
        raise HTTPException(429, "That's a few codes already. Try again in an hour.")
    row = TextMessage(id=str(uuid.uuid4()), kind="code", mobile=me.mobile, user_id=me.id, body="", status="sent", send_after=texts._now(), created_at=texts._now())
    db.add(row)
    await db.commit()
    try:
        ok = await texts.start_code(me.mobile)
    except httpx.HTTPError:
        ok = False
    if not ok:
        row.status = "failed"
        await db.commit()
        raise HTTPException(502, "The code couldn't be sent. Check the number and try again.")
    return {"sent": True}


@router.post("/me/confirm")
async def confirm(req: CodeIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    if not texts.can_confirm() or not me.mobile:
        raise HTTPException(409, "Confirming mobiles isn't available yet.")
    mobile = me.mobile
    try:
        ok = await texts.check_code(mobile, req.code)
    except httpx.HTTPError:
        raise HTTPException(502, "We couldn't check that code. Try again.")
    if not ok:
        raise HTTPException(400, "That code isn't right, or it has expired.")
    # Only if it's still the number the code went to
    r = await db.execute(update(User).where(User.id == me.id, User.mobile == mobile).values(mobile_confirmed=True).execution_options(synchronize_session=False))
    await db.commit()
    if not r.rowcount:
        raise HTTPException(409, "Your number changed. Ask for a new code.")
    return {"confirmed": True}


# ── From Twilio ────────────────────────────────────────────────────────────────────────────────────────

async def _twilio(request: Request, path: str) -> dict[str, str]:
    form = {k: str(v) for k, v in (await request.form()).items()}
    if not texts.signed(texts.hook(path), form, request.headers.get("x-twilio-signature", "")):
        raise HTTPException(403, "Not from Twilio")
    return form


@router.post("/inbound", include_in_schema=False)
async def inbound(request: Request, db: AsyncSession = Depends(get_db)):
    """Replies. Twilio answers STOP, START and HELP itself, so this never texts back."""
    f = await _twilio(request, "inbound")
    word = "".join(c for c in f.get("Body", "").upper() if c.isalpha())
    kind = f.get("OptOutType", "").upper() or ("STOP" if word in texts.STOP_WORDS else "START" if word in texts.START_WORDS else "")
    if kind == "STOP":
        await texts.stop(db, f.get("From", ""))
    elif kind == "START":
        await texts.start(db, f.get("From", ""))
    await db.commit()
    return Response("<Response></Response>", media_type="text/xml")


@router.post("/status", include_in_schema=False)
async def status(request: Request, db: AsyncSession = Depends(get_db)):
    f = await _twilio(request, "status")
    state, code = f.get("MessageStatus", ""), f.get("ErrorCode", "")
    m = (await db.execute(select(TextMessage).where(TextMessage.sid == f.get("MessageSid", "")))).scalar_one_or_none()
    if m and state == "delivered":
        m.status = "delivered"
    elif m and state in ("failed", "undelivered"):
        m.status, m.reason = "failed", f"Twilio {code}"[:120]
    if code in ("21610", "30630") and f.get("To"):
        await texts.stop(db, f["To"])
    await db.commit()
    return Response(status_code=204)


# ── Bazzy staff ────────────────────────────────────────────────────────────────────────────────────────

def _checked(text: str) -> str:
    bad = unknown_link(text)
    if bad:
        raise HTTPException(400, f"Texts can only link to Bazzy and well-known music and social sites, and {bad} isn't one of them.")
    body = texts.news_body(text)
    if texts.segments(body) > texts.MAX_SEGMENTS:
        raise HTTPException(400, "That's too long for a text. Shorten it, or leave out emojis.")
    return body


def _on():
    if not texts.sending():
        raise HTTPException(409, "Texts are switched off until Twilio approves the campaign.")


@router.get("/status")
async def overview(me: User = Depends(_staff), db: AsyncSession = Depends(get_db)):
    def n(*states):
        return func.sum(case((TextMessage.status.in_(states), 1), else_=0))
    rows = (await db.execute(select(TextMessage.batch_id, func.min(TextMessage.body), func.min(TextMessage.created_at), func.count(), n("queued", "sending"),
                                    n("sent", "delivered"), n("delivered"), n("failed"), n("skipped"))
                             .where(TextMessage.batch_id.is_not(None)).group_by(TextMessage.batch_id).order_by(func.min(TextMessage.created_at).desc()).limit(10))).all()
    keys = {"account": settings.TWILIO_ACCOUNT_SID and settings.TWILIO_AUTH_TOKEN, "service": settings.TWILIO_MESSAGING_SERVICE_SID, "codes": settings.TWILIO_VERIFY_SERVICE_SID}
    return {"on": texts.sending(), "setup": {k: bool(v) for k, v in keys.items()}, "audience": len(await texts.news_audience(db)), "a_month": texts.A_MONTH,
            "segment_usd": texts.SEGMENT_USD, "my_mobile": bool(me.mobile and me.mobile_confirmed),
            "sent": [{"id": b, "body": body, "at": texts._aware(at).isoformat(), "total": t, "waiting": w, "sent": s, "delivered": d, "failed": f, "skipped": k}
                     for b, body, at, t, w, s, d, f, k in rows]}


@router.post("/news", status_code=202)
async def news(req: NewsIn, me: User = Depends(_staff), db: AsyncSession = Depends(get_db)):
    """One text to everyone who agreed to Bazzy news and has had fewer than two this month."""
    _on()
    body = _checked(req.text)
    now = texts._now()
    if (await db.execute(select(TextMessage.id).where(TextMessage.kind == "news", TextMessage.body == body, TextMessage.created_at >= now - timedelta(days=1)))).first():
        raise HTTPException(409, "You already sent this one today.")
    to = await texts.news_audience(db)
    if not to:
        raise HTTPException(400, "No one can get a text right now. They've either not signed up for them or had two this month.")
    batch = str(uuid.uuid4())
    db.add_all([TextMessage(id=str(uuid.uuid4()), batch_id=batch, kind="news", mobile=m, user_id=me.id, body=body, created_at=now, send_after=texts.next_open(m, now)) for m in to])
    await db.commit()
    return {"id": batch, "queued": len(to)}


@router.post("/test", status_code=202)
async def test(req: NewsIn, me: User = Depends(_staff), db: AsyncSession = Depends(get_db)):
    """The same text, to my own confirmed mobile only."""
    _on()
    if not me.mobile or not me.mobile_confirmed:
        raise HTTPException(400, "Confirm your own mobile in My music first.")
    now = texts._now()
    db.add(TextMessage(id=str(uuid.uuid4()), kind="test", mobile=me.mobile, user_id=me.id, body=_checked(req.text), created_at=now, send_after=now))
    await db.commit()
    return {"queued": 1}


@router.post("/{batch_id}/cancel")
async def cancel(batch_id: str, _: User = Depends(_staff), db: AsyncSession = Depends(get_db)):
    """Stop what hasn't left yet."""
    r = await db.execute(update(TextMessage).where(TextMessage.batch_id == batch_id, TextMessage.status == "queued")
                         .values(status="skipped", reason="Cancelled").execution_options(synchronize_session=False))
    await db.commit()
    return {"cancelled": r.rowcount}
