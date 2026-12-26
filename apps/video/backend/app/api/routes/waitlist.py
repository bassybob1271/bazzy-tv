"""The waitlist before Bazzy opens (bazzy.tv/list and music.bazzy.tv/waitlist). Not a login: staff send invites, and
the link in the email signs people up."""
from __future__ import annotations

import csv
import html
import io
import re
import secrets
import time
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.music import is_staff
from app.api.routes.music_contacts import _cell
from app.core.regions import open_here
from app.core.config import settings
from app.core.security import get_current_user
from app.db.database import get_db
from app.models.models import TextSubscriber, User, WaitlistEntry
from app.services import mailer, texts
from app.services.contact import clean_mobile

router = APIRouter(prefix="/waitlist", tags=["waitlist"])

# Each yes keeps the words it was given for; keep the start the same (texts.py looks for it). People who ticked the older "Text me when the beta opens" agreed to that
# one text only, so campaigns leave them out.
TEXT_WORDING = ("Text me about Bazzy: invites, shows and news. Recurring automated marketing texts, message frequency varies. Not required to join or buy "
                "anything. Msg & data rates may apply. Reply HELP for help, STOP to opt out.")
JOINS_AN_HOUR = 20
# What Bazzy promises, in the invite email. Keep it true: BazzyBox plans do renew monthly, so "no subscription" is Music and TV only.
PROMISES = (
    ("Your work stays yours.", "Bazzy is different: we don't sell your data, and we don't scrape your music to copy it. We never will."),
    ("No subscription fees on Bazzy Music and Bazzy TV.", "Artists use both for free to house their projects, for as long as they want."),
    ("Pay your way on BazzyBox.", "Pay as you go at a penny a gig per month: delete files and your cost drops the next day. "
                                  "Or pick a monthly plan: 1 TB for $4.99. Switch or cancel any day."),
)
_joins: dict[str, list[float]] = {}


class JoinIn(BaseModel):
    email: EmailStr
    name: str = Field("", max_length=80)
    source: str = Field("", max_length=40)     # where the link was: bazzy.tv/list?from=story
    mobile: str = Field("", max_length=40)
    text_ok: bool = False


class InviteIn(BaseModel):
    count: int = Field(25, ge=1, le=200)


def _staff(me: User = Depends(get_current_user)) -> User:
    if not is_staff(me):
        raise HTTPException(403, "Only Bazzy staff can do this.")
    return me


@router.get("/config")
async def config():
    return {"waitlist_only": settings.MUSIC_WAITLIST_ONLY, "text_wording": TEXT_WORDING}


@router.post("", status_code=202, dependencies=[Depends(open_here)])
async def join(req: JoinIn, request: Request, later: BackgroundTasks, db: AsyncSession = Depends(get_db)):
    """Always answers the same way, so it can't be used to find out who's on the list. Someone already on it
    stays as they were: a stranger can't change their number or tick texts for them."""
    ip = request.headers.get("cf-connecting-ip") or (request.client.host if request.client else "?")
    now = time.time()
    recent = [t for t in _joins.get(ip, []) if now - t < 3600]
    if len(recent) >= JOINS_AN_HOUR:
        raise HTTPException(429, "Too many sign-ups from here. Try again in an hour.")
    if len(_joins) > 10_000:
        _joins.clear()
    _joins[ip] = recent + [now]
    mobile = clean_mobile(req.mobile)
    if req.text_ok and not mobile:
        raise HTTPException(400, "Add your mobile number to get a text, or untick the box.")
    email = req.email.strip().lower()
    if not (await db.execute(select(WaitlistEntry.id).where(WaitlistEntry.email == email))).first():
        db.add(WaitlistEntry(id=str(uuid.uuid4()), email=email, name=" ".join(req.name.split()) or None,
                             source=re.sub(r"[^a-z0-9_-]", "", req.source.lower())[:40] or None, mobile=mobile, text_ok=req.text_ok,
                             text_wording=TEXT_WORDING if req.text_ok else None, token=secrets.token_urlsafe(32), created_at=datetime.now(timezone.utc)))
        try:
            await db.commit()
        except IntegrityError:      # joined twice at the same moment
            await db.rollback()
    if req.text_ok:       # the yes is kept per number, so someone already on the list can still add texts
        if await texts.subscribe(db, mobile, TEXT_WORDING, req.source):
            later.add_task(texts.welcome, mobile)
    return {"joined": True}


@router.get("/invite/{token}")
async def invite(token: str, db: AsyncSession = Depends(get_db)):
    """Fills in the sign-up form from an invite link."""
    w = (await db.execute(select(WaitlistEntry).where(WaitlistEntry.token == token))).scalar_one_or_none()
    if not w or not w.invited_at or w.user_id:
        raise HTTPException(404, "This invite has already been used or isn't valid.")
    return {"email": w.email, "mobile": w.mobile}


@router.get("/stats")
async def stats(_: User = Depends(_staff), db: AsyncSession = Depends(get_db)):
    total, invited, joined, texts = (await db.execute(select(
        func.count(), func.count(WaitlistEntry.invited_at), func.count(WaitlistEntry.user_id),
        func.count(WaitlistEntry.text_wording)))).one()
    return {"total": total, "waiting": total - invited, "invited": invited, "joined": joined, "want_text": texts}


@router.get("/export.csv")
async def export(_: User = Depends(_staff), db: AsyncSession = Depends(get_db)):
    """The whole list for staff. "Agreed to texts" is the only column that allows a text."""
    await texts.sync_from_waitlist(db)
    yes = set((await db.execute(select(TextSubscriber.mobile).where(TextSubscriber.stopped_at.is_(None)))).scalars())
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["Name", "Email", "Mobile", "Agreed to texts", "Words they agreed to", "Came from", "Signed up (UTC)", "Status"])
    for e in (await db.execute(select(WaitlistEntry).order_by(WaitlistEntry.created_at))).scalars():
        w.writerow([_cell(e.name or ""), _cell(e.email), _cell(e.mobile or ""), "yes" if e.text_ok and e.mobile in yes else "no", e.text_wording or "",
                    e.source or "", f"{e.created_at:%Y-%m-%d %H:%M}", "joined" if e.user_id else "invited" if e.invited_at else "waiting"])
    return Response("\ufeff" + buf.getvalue(), media_type="text/csv; charset=utf-8", headers={
        "Content-Disposition": f'attachment; filename="bazzy-list-{datetime.now(timezone.utc):%Y-%m-%d}.csv"', "Cache-Control": "no-store"})


def invite_email(url: str) -> tuple[str, str]:
    """The invite as plain text and as HTML."""
    text = (f"Bazzy is open for you. Create your account here: {url}\n\nThis link is just for you.\n\n"
            + "\n\n".join(f"{head} {body}" for head, body in PROMISES))
    body = "Bazzy is open for you. Your email is already filled in. This link is just for you." + "".join(
        f'<br><br><b style="color:#E8ECF7">{html.escape(head)}</b><br>{html.escape(line)}' for head, line in PROMISES)
    return text, mailer.button_html("You're in", body, "Create your account", html.escape(url))


@router.post("/invite")
async def send_invites(req: InviteIn, _: User = Depends(_staff), db: AsyncSession = Depends(get_db)):
    """Email invites to the next people in line. Anyone whose email couldn't be sent stays in line."""
    rows = (await db.execute(select(WaitlistEntry).where(WaitlistEntry.invited_at.is_(None))
                             .order_by(WaitlistEntry.created_at).limit(req.count).with_for_update(skip_locked=True))).scalars().all()
    sent = 0
    for w in rows:
        url = f"{settings.MUSIC_SITE_URL.rstrip('/')}/auth/register?invite={w.token}"
        ok = await mailer.send(w.email, "You're in: your Bazzy invite", *invite_email(url))
        if ok:
            w.invited_at = datetime.now(timezone.utc)
            sent += 1
    await db.commit()
    return {"sent": sent, "failed": len(rows) - sent}
