"""Members' optional mobile, the welcome email, and waitlist invites."""
from __future__ import annotations

import html
import re
from datetime import datetime, timezone
from typing import Optional

from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.models import MusicFanConsent, User, WaitlistEntry
from app.services import mailer


def clean_mobile(raw: Optional[str]) -> Optional[str]:
    """'(504) 555-0123' → '+15045550123'. Ten digits are read as US/Canada; anywhere else needs its + code."""
    s = (raw or "").strip()
    if not s:
        return None
    digits = re.sub(r"\D", "", s)
    if re.fullmatch(r"\+?[\d\s().-]+", s):
        if s.startswith("+") and not digits.startswith("1") and 8 <= len(digits) <= 15:
            return "+" + digits
        if len(digits) == 11 and digits[0] == "1":
            digits = digits[1:]
        if len(digits) == 10 and digits[0] in "23456789" and digits[3] in "23456789":
            return "+1" + digits
    raise HTTPException(400, "Check that mobile number. Outside the US and Canada, start with + and the country code.")


async def change_mobile(db: AsyncSession, user: User, mobile: Optional[str]) -> int:
    """Set the number. If it changed, every yes to texts (given for the old number) ends. Returns how many."""
    now = datetime.now(timezone.utc)
    user.mobile_asked_at = user.mobile_asked_at or now
    if mobile == user.mobile:
        return 0
    had = user.mobile
    user.mobile, user.mobile_confirmed = mobile, False
    if not had:
        return 0
    r = await db.execute(update(MusicFanConsent).where(MusicFanConsent.user_id == user.id, MusicFanConsent.channel == "text",
                                                       MusicFanConsent.opted_out_at.is_(None))
                         .values(opted_out_at=now, opt_out_source="mobile_changed").execution_options(synchronize_session=False))
    await db.execute(update(WaitlistEntry).where(WaitlistEntry.user_id == user.id, WaitlistEntry.mobile == had, WaitlistEntry.text_stopped_at.is_(None))
                     .values(text_stopped_at=now, text_stop_source="mobile_changed").execution_options(synchronize_session=False))
    return r.rowcount


async def send_welcome(user: User):
    """Once per member, when their email is confirmed (or they join with Google/Apple)."""
    url = settings.MUSIC_SITE_URL.rstrip("/")
    head = "Welcome to Bazzy, where the artist always comes first."
    body = "You just joined the revolution. Every listen pays the people who made the music, the moment you press play."
    await mailer.send(user.email, "Welcome to Bazzy. You just joined the revolution.", f"{head}\n\n{body}\n\nStart listening: {url}",
                      mailer.button_html(head, body, "Start listening", html.escape(url)))


async def waitlist_invite(db: AsyncSession, token: Optional[str], email: str) -> Optional[WaitlistEntry]:
    """The invited, unused waitlist entry for this token, if it's for this email."""
    if not token:
        return None
    w = (await db.execute(select(WaitlistEntry).where(WaitlistEntry.token == token))).scalar_one_or_none()
    return w if w and w.invited_at and not w.user_id and w.email == email.strip().lower() else None


async def was_invited(db: AsyncSession, email: str) -> bool:
    return (await db.execute(select(WaitlistEntry.id).where(WaitlistEntry.email == email.strip().lower(),
                                                           WaitlistEntry.invited_at.is_not(None)))).first() is not None
