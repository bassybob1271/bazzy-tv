"""The waitlist before Bazzy opens. Not a login: staff send invites, and the link in the email signs people up."""
from __future__ import annotations

import html
import secrets
import time
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.music import is_staff
from app.core.config import settings
from app.core.security import get_current_user
from app.db.database import get_db
from app.models.models import User, WaitlistEntry
from app.services import mailer
from app.services.contact import clean_mobile
from app.services.texts import queue_program

router = APIRouter(prefix="/waitlist", tags=["waitlist"])

TEXT_WORDING = ("Bazzy can text me a welcome, my beta invite and Bazzy news: up to 2 texts a month, which may be sent automatically. "
                "I don't have to agree to join or buy anything. Msg & data rates may apply. Reply HELP for help, STOP to opt out.")
JOINS_AN_HOUR = 20
_joins: dict[str, list[float]] = {}


class JoinIn(BaseModel):
    email: EmailStr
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


@router.post("", status_code=202)
async def join(req: JoinIn, request: Request, db: AsyncSession = Depends(get_db)):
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
        w = WaitlistEntry(id=str(uuid.uuid4()), email=email, mobile=mobile, text_ok=req.text_ok,
                             text_wording=TEXT_WORDING if req.text_ok else None, token=secrets.token_urlsafe(32), created_at=datetime.now(timezone.utc))
        db.add(w)
        await queue_program(db, w, "confirm")
        try:
            await db.commit()
        except IntegrityError:      # joined twice at the same moment
            await db.rollback()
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


@router.post("/invite")
async def send_invites(req: InviteIn, _: User = Depends(_staff), db: AsyncSession = Depends(get_db)):
    """Email invites to the next people in line. Anyone whose email couldn't be sent stays in line."""
    rows = (await db.execute(select(WaitlistEntry).where(WaitlistEntry.invited_at.is_(None))
                             .order_by(WaitlistEntry.created_at).limit(req.count).with_for_update(skip_locked=True))).scalars().all()
    sent = 0
    for w in rows:
        url = f"{settings.MUSIC_SITE_URL.rstrip('/')}/auth/register?invite={w.token}"
        ok = await mailer.send(w.email, "You're in: your Bazzy invite",
                               f"Bazzy is open for you. Create your account here: {url}\n\nThis link is just for you.",
                               mailer.button_html("You're in", "Bazzy is open for you. Your email is already filled in. This link is just for you.",
                                                  "Create your account", html.escape(url)))
        if ok:
            w.invited_at = datetime.now(timezone.utc)
            await queue_program(db, w, "invite")
            sent += 1
    await db.commit()
    return {"sent": sent, "failed": len(rows) - sent}
