"""Bazzy's text messages, through Twilio.

Off until TEXTS_ENABLED=true and the Twilio settings are filled in; while off nothing is queued either, so
switching on never releases a backlog. Every rule is checked when a text is queued and again as it leaves:

  • the person ticked the box, for this kind of text, and hasn't stopped
  • US and Canadian numbers only
  • 10am to 8pm where they are (a reply to something they just did goes straight away)
  • two texts a month, not counting the sign-up confirmation

These are Bazzy's own texts, which is all the first carrier campaign covers. Texts about artists need their own
registration, so nothing here reads the artist opt-ins except to end them on STOP.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional
from zoneinfo import ZoneInfo

import httpx
import phonenumbers
import structlog
from phonenumbers import timezone as phone_timezone
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.db.database import AsyncSessionLocal
from app.models.models import MusicFanConsent, TextMessage, TextStop, User, WaitlistEntry

log = structlog.get_logger()

A_MONTH = 2
COUNTED = ("invite", "welcome", "news")
OPEN_HOUR, CLOSE_HOUR = 10, 20
GIVE_UP = timedelta(days=3)          # news that couldn't go out in time is dropped, not sent late
MAX_SEGMENTS = 3
SEGMENT_USD = 0.0133                 # Twilio's price plus the dearest carrier fee

STOP_WORDS = {"STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "REVOKE", "OPTOUT"}
START_WORDS = {"START", "UNSTOP", "YES"}

PROGRAM = {
    "confirm": "Bazzy: You're signed up for Bazzy texts, up to 2 msgs/month. Msg & data rates may apply. Reply HELP for help, STOP to opt out.",
    "invite": "Bazzy: You're in! Your beta invite is in your email. Reply STOP to opt out.",
    "welcome": "Bazzy: Welcome to Bazzy, where the artist always comes first. You just joined the revolution. Reply STOP to opt out, HELP for help.",
}

_PLAIN = str.maketrans({"\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"', "\u2013": "-", "\u2014": "-", "\u2026": "...", "\u00a0": " "})
_GSM = set("@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà")
_GSM_TWO = set("^{}\\[~]|€")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(d: datetime) -> datetime:
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def sending() -> bool:
    return bool(settings.TEXTS_ENABLED and settings.TWILIO_ACCOUNT_SID and settings.TWILIO_AUTH_TOKEN and settings.TWILIO_MESSAGING_SERVICE_SID)


def can_confirm() -> bool:
    return bool(settings.TWILIO_ACCOUNT_SID and settings.TWILIO_AUTH_TOKEN and settings.TWILIO_VERIFY_SERVICE_SID)


def news_body(text: str) -> str:
    """The sender's name and the way out are added here, so no one can forget or delete them."""
    return f"Bazzy: {' '.join(text.translate(_PLAIN).split())} Reply STOP to opt out"


def segments(body: str) -> int:
    if all(c in _GSM or c in _GSM_TWO for c in body):
        n = sum(2 if c in _GSM_TWO else 1 for c in body)
        return 1 if n <= 160 else -(-n // 153)
    n = len(body.encode("utf-16-le")) // 2
    return 1 if n <= 70 else -(-n // 67)


def reachable(mobile: str) -> bool:
    """A real US or Canadian number. The +1 code also covers Caribbean countries that cost far more."""
    try:
        n = phonenumbers.parse(mobile)
    except phonenumbers.NumberParseException:
        return False
    return phonenumbers.is_valid_number(n) and phonenumbers.region_code_for_number(n) in ("US", "CA")


def next_open(mobile: str, at: datetime) -> datetime:
    """The first moment from `at` when it's 10am to 8pm in every time zone the number could be in."""
    try:
        zones = [ZoneInfo(z) for z in phone_timezone.time_zones_for_number(phonenumbers.parse(mobile)) if z != "Etc/Unknown"]
    except Exception:
        zones = []
    if not zones or len(zones) > 4:      # a number that isn't tied to a place: suit both coasts
        zones = [ZoneInfo("America/New_York"), ZoneInfo("America/Los_Angeles")]
    t = at
    for _ in range(24 * 4 * 2):
        if all(OPEN_HOUR <= t.astimezone(z).hour < CLOSE_HOUR for z in zones):
            return t
        t = (t + timedelta(minutes=15)).replace(second=0, microsecond=0)
    return at + timedelta(days=1)


def agreed(w: WaitlistEntry, kind: str) -> bool:
    """Did they tick a box that covers this? Earlier wording was only for the beta opening."""
    if not (w.text_ok and w.mobile and w.text_wording) or w.text_stopped_at:
        return False
    return kind == "invite" or "Bazzy news" in w.text_wording


async def _used(db: AsyncSession, mobile: str) -> int:
    return (await db.execute(select(func.count()).select_from(TextMessage).where(
        TextMessage.mobile == mobile, TextMessage.kind.in_(COUNTED), TextMessage.status.not_in(("failed", "skipped")),
        TextMessage.created_at >= _now() - timedelta(days=30)))).scalar_one()


async def _stopped(db: AsyncSession, mobile: str) -> bool:
    return await db.get(TextStop, mobile) is not None


async def queue_program(db: AsyncSession, w: WaitlistEntry, kind: str) -> bool:
    """Queue a confirmation, invite or welcome if this person agreed to it. The caller commits."""
    if not sending() or not agreed(w, kind) or not reachable(w.mobile) or await _stopped(db, w.mobile):
        return False
    if kind == "confirm":       # one per number, whoever types it in and however many emails they use
        if (await db.execute(select(TextMessage.id).where(TextMessage.mobile == w.mobile, TextMessage.kind == "confirm"))).first():
            return False
    elif await _used(db, w.mobile) >= A_MONTH:
        return False
    now = _now()
    db.add(TextMessage(id=str(uuid.uuid4()), kind=kind, mobile=w.mobile, body=PROGRAM[kind], created_at=now,
                       send_after=now if kind == "confirm" else next_open(w.mobile, now)))
    return True


async def link_waitlist(db: AsyncSession, user: User):
    """Someone from the waitlist joined with Google or Apple instead of their invite link."""
    w = (await db.execute(select(WaitlistEntry).where(WaitlistEntry.email == (user.email or "").lower(), WaitlistEntry.user_id.is_(None)))).scalar_one_or_none()
    if w:
        await db.flush()
        w.user_id = user.id
        if w.mobile and not user.mobile:
            user.mobile = w.mobile
        await queue_program(db, w, "welcome")


async def news_audience(db: AsyncSession) -> list[str]:
    """Numbers that agreed to Bazzy news and still have room this month."""
    stops = {m for (m,) in (await db.execute(select(TextStop.mobile))).all()}
    full = {m for (m,) in (await db.execute(select(TextMessage.mobile).where(
        TextMessage.kind.in_(COUNTED), TextMessage.status.not_in(("failed", "skipped")), TextMessage.created_at >= _now() - timedelta(days=30))
        .group_by(TextMessage.mobile).having(func.count() >= A_MONTH))).all()}
    rows = (await db.execute(select(WaitlistEntry).where(WaitlistEntry.text_ok.is_(True), WaitlistEntry.text_stopped_at.is_(None)))).scalars()
    return sorted({w.mobile for w in rows if agreed(w, "news") and reachable(w.mobile)} - stops - full)


# ── STOP and START ─────────────────────────────────────────────────────────────────────────────────────
# Twilio sends the replies and blocks the number itself. This keeps Bazzy's own records in step.

async def stop(db: AsyncSession, mobile: str):
    now = _now()
    if not await _stopped(db, mobile):
        db.add(TextStop(mobile=mobile, stopped_at=now))
    await db.execute(update(WaitlistEntry).where(WaitlistEntry.mobile == mobile, WaitlistEntry.text_stopped_at.is_(None))
                     .values(text_stopped_at=now, text_stop_source="stop").execution_options(synchronize_session=False))
    await db.execute(update(MusicFanConsent).where(MusicFanConsent.channel == "text", MusicFanConsent.contact == mobile, MusicFanConsent.opted_out_at.is_(None))
                     .values(opted_out_at=now, opt_out_source="stop").execution_options(synchronize_session=False))
    await db.execute(update(TextMessage).where(TextMessage.mobile == mobile, TextMessage.status == "queued")
                     .values(status="skipped", reason="Replied STOP").execution_options(synchronize_session=False))


async def start(db: AsyncSession, mobile: str):
    """START undoes STOP for Bazzy's texts. Artists are chosen one by one, so the fan picks those again on the site."""
    s = await db.get(TextStop, mobile)
    if not s:
        return
    await db.delete(s)
    await db.execute(update(WaitlistEntry).where(WaitlistEntry.mobile == mobile, WaitlistEntry.text_stop_source == "stop")
                     .values(text_stopped_at=None, text_stop_source=None).execution_options(synchronize_session=False))


def signed(url: str, form: dict[str, str], signature: str) -> bool:
    """Twilio signs each request with the account's token, so no one else can post a STOP or a delivery report."""
    if not settings.TWILIO_AUTH_TOKEN:
        return False
    payload = url + "".join(k + form[k] for k in sorted(form))
    want = base64.b64encode(hmac.new(settings.TWILIO_AUTH_TOKEN.encode(), payload.encode(), hashlib.sha1).digest()).decode()
    return hmac.compare_digest(want.encode(), signature.encode())


def hook(path: str) -> str:
    return f"{settings.MUSIC_SITE_URL.rstrip('/')}/api/v1/texts/{path}"


# ── Sending ────────────────────────────────────────────────────────────────────────────────────────────

async def _post(url: str, data: dict) -> httpx.Response:
    async with httpx.AsyncClient(timeout=20) as c:
        return await c.post(url, data=data, auth=(settings.TWILIO_ACCOUNT_SID, settings.TWILIO_AUTH_TOKEN))


async def _still_fine(db: AsyncSession, m: TextMessage) -> Optional[str]:
    """Why this text shouldn't leave after all, or None."""
    if await _stopped(db, m.mobile):
        return "Replied STOP"
    if m.kind in PROGRAM or m.kind == "news":
        rows = (await db.execute(select(WaitlistEntry).where(WaitlistEntry.mobile == m.mobile))).scalars().all()
        if not any(agreed(w, m.kind) for w in rows):
            return "No longer agrees to texts"
    if m.kind in COUNTED and _now() - _aware(m.created_at) > GIVE_UP:
        return "Too late to send"
    return None


async def send_due(limit: int = 50) -> int:
    """Send what's due. Each row is claimed and saved first, so a crash can lose a text but never send it twice."""
    if not sending():
        return 0
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(select(TextMessage).where(TextMessage.status == "queued", TextMessage.send_after <= _now())
                                 .order_by(TextMessage.send_after).limit(limit).with_for_update(skip_locked=True))).scalars().all()
        go = []
        for m in rows:
            m.reason = await _still_fine(db, m)
            if m.reason:
                m.status = "skipped"
                continue
            if m.kind in COUNTED:
                at = next_open(m.mobile, _now())
                if at > _now() + timedelta(seconds=1):
                    m.send_after = at
                    continue
            m.status = "sending"
            go.append(m.id)
        await db.commit()
    for mid in go:
        async with AsyncSessionLocal() as db:
            m = await db.get(TextMessage, mid)
            try:
                r = await _post(f"https://api.twilio.com/2010-04-01/Accounts/{settings.TWILIO_ACCOUNT_SID}/Messages.json",
                                {"To": m.mobile, "MessagingServiceSid": settings.TWILIO_MESSAGING_SERVICE_SID, "Body": m.body, "StatusCallback": hook("status")})
                out = r.json() if r.content else {}
                if r.status_code < 300:
                    m.sid, m.sent_at, m.status = out.get("sid"), _now(), "sent"
                elif r.status_code == 429:
                    m.status, m.send_after = "queued", _now() + timedelta(minutes=1)
                else:
                    m.status, m.reason = "failed", f"Twilio {out.get('code') or r.status_code}"
                    if out.get("code") == 21610:
                        await stop(db, m.mobile)
            except Exception as e:      # unknown whether it went, so don't try again
                m.status, m.reason = "failed", type(e).__name__[:120]
            await db.commit()
    return len(go)


async def run_queue(every: int = 15):
    """Runs in each API process; row locks keep them from picking up the same text."""
    while True:
        try:
            while await send_due():
                pass
        except Exception as e:
            log.warning("texts.queue", error=type(e).__name__)
        await asyncio.sleep(every)


async def start_code(mobile: str) -> bool:
    r = await _post(f"https://verify.twilio.com/v2/Services/{settings.TWILIO_VERIFY_SERVICE_SID}/Verifications", {"To": mobile, "Channel": "sms"})
    return r.status_code < 300


async def check_code(mobile: str, code: str) -> bool:
    r = await _post(f"https://verify.twilio.com/v2/Services/{settings.TWILIO_VERIFY_SERVICE_SID}/VerificationCheck", {"To": mobile, "Code": code})
    return r.status_code < 300 and r.json().get("status") == "approved"
