"""Bazzy's own texts: staff write and send, Twilio reports back. See app/services/texts.py."""
from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.waitlist import _staff
from app.core.config import settings
from app.db.database import get_db
from app.models.models import TextCampaign, TextMessage, TextSubscriber, User
from app.services import texts

router = APIRouter(prefix="/texts", tags=["texts"])
RANK = {"sending": 0, "unknown": 0, "sent": 1, "failed": 2, "delivered": 3}


class MessageIn(BaseModel):
    message: str = Field("", max_length=1000)


class SendIn(MessageIn):
    id: uuid.UUID                        # made once by the page: a double tap is the same send
    people: int = Field(ge=1)            # how many staff were told it would reach


class StopIn(BaseModel):
    mobile: str = Field(max_length=20)


def _on():
    if not texts.ready():
        raise HTTPException(409, "Texts aren't switched on yet.")


def _text(message: str) -> str:
    try:
        return texts.compose(message)
    except texts.BadText as e:
        raise HTTPException(400, str(e))


async def _reach(db: AsyncSession) -> int:
    return (await db.execute(select(func.count()).select_from(TextSubscriber).where(TextSubscriber.stopped_at.is_(None)))).scalar()


@router.get("")
async def overview(me: User = Depends(_staff), db: AsyncSession = Depends(get_db)):
    await texts.sync_from_waitlist(db)
    camps = (await db.execute(select(TextCampaign).order_by(TextCampaign.created_at.desc()).limit(10))).scalars().all()
    counts: dict[str, dict[str, int]] = {}
    for cid, st, n in (await db.execute(select(TextMessage.campaign_id, TextMessage.status, func.count()).where(
            TextMessage.campaign_id.in_([c.id for c in camps])).group_by(TextMessage.campaign_id, TextMessage.status))).all():
        counts.setdefault(cid, {})[st] = n
    replies = (await db.execute(select(TextMessage, TextSubscriber.stopped_at).outerjoin(TextSubscriber, TextSubscriber.mobile == TextMessage.mobile)
                                .where(TextMessage.kind == "reply").order_by(TextMessage.created_at.desc()).limit(20))).all()
    stopped = (await db.execute(select(func.count()).select_from(TextSubscriber).where(TextSubscriber.stopped_at.is_not(None)))).scalar()
    return {"on": texts.ready(), "open_now": texts.in_hours(), "people": await _reach(db), "stopped": stopped, "my_mobile": me.mobile,
            "campaigns": [{"id": c.id, "body": c.body, "status": c.status, "note": c.note, "created_at": c.created_at,
                           "counts": counts.get(c.id, {})} for c in camps],
            "replies": [{"id": m.id, "mobile": m.mobile, "body": m.body, "at": m.created_at, "stopped": bool(s)} for m, s in replies]}


@router.post("/preview")
async def preview(req: MessageIn, _: User = Depends(_staff), db: AsyncSession = Depends(get_db)):
    text = _text(req.message)
    n, p = await _reach(db), texts.parts(text)
    return {"text": text, "parts": p, "people": n, "cost_usd": round(n * p * settings.TEXT_COST_USD, 2)}


@router.post("/test")
async def test(req: MessageIn, me: User = Depends(_staff), db: AsyncSession = Depends(get_db)):
    """To the staff member's own number only."""
    _on()
    text = _text(req.message)
    if not texts.can_text(me.mobile):
        raise HTTPException(400, "Add your own US mobile number to your Bazzy account first.")
    s = await db.get(TextSubscriber, me.mobile)
    if s and s.stopped_at:
        raise HTTPException(400, "Your number replied STOP. Text START to the Bazzy number first.")
    if await texts.send_one("test", me.mobile, text) == "failed":
        raise HTTPException(502, "Twilio didn't take the test text. Check the Twilio account.")
    return {"sent": True}


@router.post("/send", status_code=202)
async def send(req: SendIn, me: User = Depends(_staff), db: AsyncSession = Depends(get_db)):
    _on()
    cid = str(req.id)
    if await db.get(TextCampaign, cid):
        return {"id": cid}
    text = _text(req.message)
    if not texts.in_hours():
        raise HTTPException(409, "Texts can go out between 1pm and 8pm Eastern, so nobody gets one too early or too late.")
    if (await db.execute(select(TextCampaign.id).where(TextCampaign.status.in_(("sending", "paused"))))).first():
        raise HTTPException(409, "Another text is still going out. Let it finish, or stop it first.")
    who = (await db.execute(select(TextSubscriber.mobile).where(TextSubscriber.stopped_at.is_(None)))).scalars().all()
    if len(who) != req.people:
        raise HTTPException(409, f"The list just changed: this would now reach {len(who)}. Check it and send again.")
    at = texts.now()
    db.add(TextCampaign(id=cid, body=text, parts=texts.parts(text), status="sending", created_by=me.id, created_at=at))
    try:
        await db.flush()
        db.add_all([TextMessage(id=str(uuid.uuid4()), campaign_id=cid, kind="campaign", mobile=m, status="queued", created_at=at) for m in who])
        await db.commit()
    except IntegrityError:          # the same tap, twice at once
        await db.rollback()
        return {"id": cid}
    texts.start_campaign(cid)
    return {"id": cid}


@router.post("/{cid}/stop")
async def stop_campaign(cid: uuid.UUID, _: User = Depends(_staff), db: AsyncSession = Depends(get_db)):
    r = await db.execute(update(TextCampaign).where(TextCampaign.id == str(cid), TextCampaign.status.in_(("sending", "paused")))
                         .values(status="stopped", note=None))
    await db.commit()
    return {"stopped": bool(r.rowcount)}


@router.post("/{cid}/resume")
async def resume_campaign(cid: uuid.UUID, _: User = Depends(_staff), db: AsyncSession = Depends(get_db)):
    _on()
    if not texts.in_hours():
        raise HTTPException(409, "Texts can go out between 1pm and 8pm Eastern.")
    r = await db.execute(update(TextCampaign).where(TextCampaign.id == str(cid), TextCampaign.status == "paused").values(status="sending", note=None))
    await db.commit()
    if r.rowcount:
        texts.start_campaign(str(cid))
    return {"resumed": bool(r.rowcount)}


@router.post("/opt-out")
async def opt_out(req: StopIn, _: User = Depends(_staff), db: AsyncSession = Depends(get_db)):
    """For someone who asked in their own words, or by email."""
    from app.services.contact import clean_mobile
    mobile = clean_mobile(req.mobile)
    if not mobile:
        raise HTTPException(400, "Which number?")
    await texts.stop(db, mobile, "staff")
    await db.commit()
    return {"stopped": True}


async def _form(name: str, request: Request) -> dict[str, str]:
    form = {k: str(v) for k, v in (await request.form()).items()}
    if not texts.from_twilio(name, form, request.headers.get("x-twilio-signature", "")):
        raise HTTPException(403, "Not from Twilio.")
    return form


@router.post("/incoming")
async def incoming(request: Request, db: AsyncSession = Depends(get_db)):
    """Someone replied. Twilio itself answers STOP, HELP and START, so this only keeps the record and never texts back."""
    f = await _form("incoming", request)
    sid, mobile, body = f.get("MessageSid", ""), f.get("From", "")[:20], f.get("Body", "")[:1600]
    if sid and mobile and not (await db.execute(select(TextMessage.id).where(TextMessage.twilio_sid == sid))).first():
        db.add(TextMessage(id=str(uuid.uuid4()), kind="reply", mobile=mobile, body=body, status="received", twilio_sid=sid, created_at=texts.now()))
        means = texts.reply_means(body, f.get("OptOutType", ""))
        if means == "stop":
            await texts.stop(db, mobile, "reply")
        elif means == "start":
            s = await db.get(TextSubscriber, mobile)
            if s and s.wording.startswith(texts.AGREED):      # only someone who agreed before
                s.stopped_at = s.stop_source = None
        try:
            await db.commit()
        except IntegrityError:
            await db.rollback()           # delivered twice at once; a STOP must still count
            if means == "stop":
                await db.execute(update(TextSubscriber).where(TextSubscriber.mobile == mobile, TextSubscriber.stopped_at.is_(None))
                                 .values(stopped_at=texts.now(), stop_source="reply"))
                await db.commit()
    return Response("<Response/>", media_type="text/xml")


@router.post("/status")
async def status(request: Request, db: AsyncSession = Depends(get_db)):
    f = await _form("status", request)
    new = {"sent": "sent", "delivered": "delivered", "undelivered": "failed", "failed": "failed"}.get(f.get("MessageStatus", ""))
    m = (await db.execute(select(TextMessage).where(TextMessage.twilio_sid == f.get("MessageSid", "-")))).scalar_one_or_none()
    if m and new and RANK[new] > RANK.get(m.status, 9):        # reports can arrive out of order
        m.status, m.error = new, (f.get("ErrorCode") or None)
        if m.error == "21610":
            await texts.stop(db, m.mobile, "twilio")
        await db.commit()
    return Response(status_code=204)
