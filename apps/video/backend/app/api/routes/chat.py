"""Bazzy Chat: Zoom / Google Meet-style video meetings on the Bazzy TV platform.

Same account and wallet as Bazzy TV, Bazzy Live and BazzyBox. Bazzy Live sends one stage to many
viewers (RTMP in, HLS out); a meeting is many-to-many and needs sub-second delay, so the room runs on
LiveKit (a WebRTC SFU). This API is the only one that hands out LiveKit passes: it decides who may join,
who hosts, and it can remove people or end the meeting for everyone.

Pricing (1 credit = $0.01, the shared Bazzy wallet):
  - Each host gets one free meeting a day (the day in CHAT_DAY_TIMEZONE): CHAT_FREE_MINUTES (30), counted
    from when the first person joins. After that, the host's meetings open only when the host is there to
    add time.
  - The host can keep going in 15-minute steps, paid from their wallet, priced by how many people are in
    the room right then (EXTEND_BANDS): from $0.25 an hour for a one-to-one. Guests never pay.
  - A Chat Pass (599 credits, 30 days, never renews by itself) takes the time limit off the host's meetings.
  - When time's up and nobody kept it going, the room closes CHAT_GRACE_MINUTES later. The link still works.
"""
from __future__ import annotations

import json
import secrets
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

import math
from zoneinfo import ZoneInfo

import httpx
import structlog
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from fastapi.security import OAuth2PasswordBearer
from jose import JWTError, jwt
from pydantic import BaseModel, Field
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.security import get_current_user
from app.db.database import get_db
from app.models.models import ChatFreeDay, ChatMeeting, ChatPass, CreditTransaction, TransactionType, User

log = structlog.get_logger()
router = APIRouter(prefix="/chat", tags=["chat"])
_optional_bearer = OAuth2PasswordBearer(tokenUrl="/api/v1/auth/token", auto_error=False)

DOORS_OPEN_MINUTES = 10   # guests can join a scheduled meeting this long before it starts
CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"  # no 0/o, 1/l/i: easy to read out on a call


# Price of more time, by how many people are in the room. Each band stays above what the meeting costs
# to run on LiveKit Cloud (about $0.10 a person an hour).
EXTEND_BANDS = [    # (up to this many people, credits per hour; 1 credit = $0.01)
    (2, 25),        # $0.25 an hour: one-to-ones
    (5, 75),        # $0.75
    (10, 150),      # $1.50
    (25, 300),      # $3
    (50, 600),      # $6
    (10_000, 1200), # $12
]
EXTEND_STEPS = (15, 30, 60)
NO_FREE_DECIDE_MINUTES = 3   # a host with no free meeting left gets this long in the room to add time


def extend_price(people: int, minutes: int) -> int:
    per_hour = next(c for n, c in EXTEND_BANDS if max(people, 1) <= n)
    return math.ceil(per_hour * minutes / 60)


def chat_day(now: datetime) -> str:
    return now.astimezone(ZoneInfo(settings.CHAT_DAY_TIMEZONE)).date().isoformat()


# ── helpers ──────────────────────────────────────────────────────────────────

def livekit_ready() -> bool:
    return bool(settings.LIVEKIT_URL and settings.LIVEKIT_API_KEY and settings.LIVEKIT_API_SECRET)


def livekit_api_base() -> str:
    base = settings.LIVEKIT_API_URL or settings.LIVEKIT_URL.replace("wss://", "https://").replace("ws://", "http://")
    return base.rstrip("/")


def room_name(m: ChatMeeting) -> str:
    return f"chat-{m.id}"


def new_code() -> str:
    part = lambda n: "".join(secrets.choice(CODE_ALPHABET) for _ in range(n))  # noqa: E731
    return f"{part(3)}-{part(4)}-{part(3)}"


def livekit_token(identity: str, name: str, room: str, *, host: bool, metadata: str = "") -> str:
    """A LiveKit access token: an HS256 JWT signed with the API secret (same format the official SDKs make)."""
    now = int(time.time())
    claims = {
        "iss": settings.LIVEKIT_API_KEY,
        "sub": identity,
        "name": name,
        "nbf": now - 10,
        "exp": now + settings.CHAT_TOKEN_HOURS * 3600,
        "jti": uuid.uuid4().hex,
        "metadata": metadata,
        "video": {
            "room": room,
            "roomJoin": True,
            "canPublish": True,
            "canSubscribe": True,
            "canPublishData": True,
            "roomAdmin": host,
        },
    }
    return jwt.encode(claims, settings.LIVEKIT_API_SECRET, algorithm="HS256")


def _server_token(room: str) -> str:
    now = int(time.time())
    return jwt.encode(
        {"iss": settings.LIVEKIT_API_KEY, "sub": "bazzy-api", "nbf": now - 10, "exp": now + 300,
         "video": {"room": room, "roomAdmin": True, "roomCreate": True}},
        settings.LIVEKIT_API_SECRET, algorithm="HS256",
    )


async def livekit_call(method: str, room: str, body: dict) -> bool:
    """Call LiveKit's RoomService (Twirp over HTTP). Best effort: the meeting row is the source of truth."""
    if not livekit_ready():
        return False
    try:
        async with httpx.AsyncClient(timeout=5) as c:
            r = await c.post(
                f"{livekit_api_base()}/twirp/livekit.RoomService/{method}",
                json=body, headers={"Authorization": f"Bearer {_server_token(room)}"},
            )
        return r.status_code < 300
    except httpx.HTTPError as e:
        log.warning("chat.livekit_call_failed", method=method, error=str(e))
        return False


async def livekit_people(room: str) -> Optional[int]:
    """How many people are in the room right now (None if the meeting server can't be asked)."""
    if not livekit_ready():
        return None
    try:
        async with httpx.AsyncClient(timeout=5) as c:
            r = await c.post(
                f"{livekit_api_base()}/twirp/livekit.RoomService/ListParticipants",
                json={"room": room}, headers={"Authorization": f"Bearer {_server_token(room)}"},
            )
        if r.status_code >= 300:
            return None
        return len(r.json().get("participants") or [])
    except (httpx.HTTPError, ValueError) as e:
        log.warning("chat.list_participants_failed", error=str(e))
        return None


async def active_pass(db: AsyncSession, user_id: Optional[str]) -> Optional[ChatPass]:
    if not user_id:
        return None
    now = datetime.now(timezone.utc)
    rows = (await db.execute(select(ChatPass).where(ChatPass.user_id == user_id))).scalars().all()
    live = [p for p in rows if _aware(p.starts_at) <= now < _aware(p.expires_at)]
    return max(live, key=lambda p: _aware(p.expires_at)) if live else None


async def free_today_used(db: AsyncSession, host_id: str, now: datetime) -> bool:
    return (await db.execute(select(ChatFreeDay.id).where(
        ChatFreeDay.host_id == host_id, ChatFreeDay.day == chat_day(now)))).first() is not None


async def claim_free_today(db: AsyncSession, host_id: str, meeting_id: str, now: datetime) -> bool:
    """Use the host's free meeting for today. False if it's already been used."""
    if await free_today_used(db, host_id, now):
        return False
    try:
        async with db.begin_nested():
            db.add(ChatFreeDay(host_id=host_id, day=chat_day(now), meeting_id=meeting_id))
        return True
    except IntegrityError:   # two meetings started at the same moment
        return False


async def latest_pass_end(db: AsyncSession, user_id: str) -> Optional[datetime]:
    rows = (await db.execute(select(ChatPass.expires_at).where(ChatPass.user_id == user_id))).scalars().all()
    return max((_aware(e) for e in rows), default=None)


def session_over(m: ChatMeeting, now: datetime) -> bool:
    """The free/paid time of the current session ran out (grace included)."""
    paid = _aware(m.paid_until)
    return paid is not None and now >= paid + timedelta(minutes=settings.CHAT_GRACE_MINUTES)


async def time_view(db: AsyncSession, m: ChatMeeting) -> dict:
    """What the room shows: free or paid time left, or no limit with the host's Chat Pass."""
    p = await active_pass(db, m.host_id)
    paid = _aware(m.paid_until)
    now = datetime.now(timezone.utc)
    running = paid is not None and not session_over(m, now)
    return {
        "unlimited": p is not None,
        "pass_expires_at": utc_iso(p.expires_at) if p else None,
        "session_started_at": utc_iso(m.session_started_at) if running else None,
        "paid_until": utc_iso(paid) if running else None,
        "seconds_left": max(0, int((paid - now).total_seconds())) if running else None,
        "grace_minutes": settings.CHAT_GRACE_MINUTES,
        "free_minutes": settings.CHAT_FREE_MINUTES,
        "free_session": bool(m.session_free) if running else None,   # False: the host's free meeting for today was used
        "credits_spent": m.credits_spent or 0,
    }


async def optional_user(token: Optional[str] = Depends(_optional_bearer), db: AsyncSession = Depends(get_db)) -> Optional[User]:
    if not token:
        return None
    try:
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
    except JWTError:
        return None
    if payload.get("typ") is not None or not payload.get("sub"):
        return None
    return (await db.execute(select(User).where(User.id == payload["sub"], User.is_active == True))).scalar_one_or_none()  # noqa: E712


async def get_meeting(db: AsyncSession, code: str) -> ChatMeeting:
    m = (await db.execute(select(ChatMeeting).where(ChatMeeting.code == code.strip().lower()))).scalar_one_or_none()
    if not m:
        raise HTTPException(404, "No meeting with that code. Check the link or the code.")
    return m


def utc_iso(dt: Optional[datetime]) -> Optional[str]:
    """Always send times as UTC with the offset written out (some databases hand them back without one)."""
    if dt is None:
        return None
    return (dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)).isoformat()


def public_view(m: ChatMeeting, user: Optional[User] = None) -> dict:
    return {
        "code": m.code,
        "title": m.title,
        "host_name": (m.host.display_name if m.host else None) or "Bazzy member",
        "starts_at": utc_iso(m.starts_at),
        # when guests may join a scheduled meeting (the host can always start it early)
        "opens_at": utc_iso(m.starts_at - timedelta(minutes=DOORS_OPEN_MINUTES)) if m.starts_at else None,
        "guests_allowed": m.guests_allowed,
        "locked": m.locked,
        "ended": m.ended_at is not None,
        "is_host": bool(user and user.id == m.host_id),
        "viewer_name": (user.display_name or user.email.split("@")[0]) if user else None,   # who you'd join as
        "link": f"{settings.CHAT_SITE_URL.rstrip('/')}/m/{m.code}",
    }


# ── schemas ──────────────────────────────────────────────────────────────────

class CreateMeeting(BaseModel):
    title: str = Field("", max_length=200)
    starts_at: Optional[datetime] = None
    guests_allowed: bool = True


class UpdateMeeting(BaseModel):
    title: Optional[str] = Field(None, max_length=200)
    starts_at: Optional[datetime] = None   # a new day and time (also turns an instant meeting into a scheduled one)
    guests_allowed: Optional[bool] = None
    locked: Optional[bool] = None


class JoinMeeting(BaseModel):
    name: str = Field("", max_length=60)   # guests only; members join with their Bazzy name


class RemovePerson(BaseModel):
    identity: str = Field(..., max_length=120)


# ── routes ───────────────────────────────────────────────────────────────────

@router.get("/config")
async def chat_config():
    """Whether meetings can run (LiveKit set up) — the site shows a notice instead of a broken room."""
    return {"enabled": livekit_ready(), "max_participants": settings.CHAT_MAX_PARTICIPANTS}


@router.post("/meetings", status_code=201)
async def create_meeting(body: CreateMeeting, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    title = body.title.strip() or f"{user.display_name or 'Bazzy'}'s meeting"
    for _ in range(5):
        code = new_code()
        if not (await db.execute(select(ChatMeeting.id).where(ChatMeeting.code == code))).first():
            break
    starts = body.starts_at
    if starts is not None:
        starts = (starts.replace(tzinfo=timezone.utc) if starts.tzinfo is None else starts.astimezone(timezone.utc))
    m = ChatMeeting(code=code, title=title, host_id=user.id, starts_at=starts, guests_allowed=body.guests_allowed)
    db.add(m)
    await db.commit()
    await db.refresh(m)
    m.host = user
    log.info("chat.meeting_created", code=m.code, host=user.id)
    return public_view(m, user)


def _aware(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt


def is_stale(m: ChatMeeting, now: datetime) -> bool:
    """Old meetings drop off the host's list by themselves: a scheduled one 12 hours after its start
    time, an instant one a day after it was made. Their links keep working until the host ends them."""
    starts, made = _aware(m.starts_at), _aware(m.created_at)
    if starts is not None:
        return starts < now - timedelta(hours=12)
    return made is not None and made < now - timedelta(hours=24)


@router.get("/meetings/mine")
async def my_meetings(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(
        select(ChatMeeting).where(ChatMeeting.host_id == user.id, ChatMeeting.ended_at.is_(None))
        .order_by(ChatMeeting.created_at.desc()).limit(200)
    )).scalars().all()
    now = datetime.now(timezone.utc)
    fresh = [m for m in rows if not is_stale(m, now)]
    # upcoming scheduled meetings first (soonest first), then instant ones (newest first)
    far = datetime.max.replace(tzinfo=timezone.utc)
    fresh.sort(key=lambda m: (_aware(m.starts_at) is None, _aware(m.starts_at) or far))
    return [public_view(m, user) for m in fresh[:50]]


@router.post("/meetings/clear")
async def clear_my_meetings(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """End every meeting this host still has open (the "Clear all" button)."""
    rows = (await db.execute(
        select(ChatMeeting).where(ChatMeeting.host_id == user.id, ChatMeeting.ended_at.is_(None))
    )).scalars().all()
    now = datetime.now(timezone.utc)
    for m in rows:
        m.ended_at = now
    await db.commit()
    for m in rows:
        await livekit_call("DeleteRoom", room_name(m), {"room": room_name(m)})
    return {"cleared": len(rows)}


@router.get("/meetings/{code}")
async def meeting_info(code: str, user: Optional[User] = Depends(optional_user), db: AsyncSession = Depends(get_db)):
    return public_view(await get_meeting(db, code), user)


def _ics_text(s: str) -> str:
    return s.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\n", "\\n")


@router.get("/meetings/{code}/calendar.ics")
async def meeting_calendar(code: str, db: AsyncSession = Depends(get_db)):
    """The meeting as a calendar file. Opened on an iPhone or Mac it goes straight to Calendar's Add sheet;
    Outlook and other calendar apps open it too. Booked for 1 hour, with a reminder 10 minutes before."""
    m = await get_meeting(db, code)
    starts = _aware(m.starts_at)
    if starts is None:
        raise HTTPException(404, "This meeting has no start time.")
    fmt = lambda d: d.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")  # noqa: E731
    link = f"{settings.CHAT_SITE_URL.rstrip('/')}/m/{m.code}"
    lines = [
        "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Bazzy TV//Bazzy Chat//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
        "BEGIN:VEVENT",
        f"UID:{m.code}@chat.bazzy.tv",
        f"DTSTAMP:{fmt(datetime.now(timezone.utc))}",
        f"DTSTART:{fmt(starts)}",
        f"DTEND:{fmt(starts + timedelta(hours=1))}",
        f"SUMMARY:{_ics_text(m.title)}",
        f"DESCRIPTION:{_ics_text(f'Join on Bazzy Chat: {link}' + chr(10) + f'Meeting ID: {m.code}')}",
        f"LOCATION:{_ics_text(link)}",
        f"URL:{link}",
        "BEGIN:VALARM", "TRIGGER:-PT10M", "ACTION:DISPLAY", f"DESCRIPTION:{_ics_text(m.title)} starts in 10 minutes", "END:VALARM",
        "END:VEVENT", "END:VCALENDAR", "",
    ]
    safe = "".join(c for c in m.title if c.isalnum() or c in " -_").strip() or "bazzy-meeting"
    return Response("\r\n".join(lines), media_type="text/calendar; charset=utf-8",
                    headers={"Content-Disposition": f'inline; filename="{safe}.ics"'})


@router.post("/meetings/{code}/join")
async def join_meeting(code: str, body: JoinMeeting, user: Optional[User] = Depends(optional_user), db: AsyncSession = Depends(get_db)):
    m = await get_meeting(db, code)
    if m.ended_at:
        raise HTTPException(410, "This meeting has ended.")
    if not livekit_ready():
        raise HTTPException(503, "Bazzy Chat isn't switched on yet: the meeting server isn't set up.")
    is_host = bool(user and user.id == m.host_id)
    if m.locked and not is_host:
        raise HTTPException(423, "The host locked this meeting.")
    starts = _aware(m.starts_at)
    if starts and not is_host and datetime.now(timezone.utc) < starts - timedelta(minutes=DOORS_OPEN_MINUTES):
        raise HTTPException(425, f"This meeting hasn't started yet. You can join {DOORS_OPEN_MINUTES} minutes before it starts.")
    now = datetime.now(timezone.utc)
    if m.paid_until is None or session_over(m, now):
        # First one in starts the clock. The host's one free meeting a day gives it 30 minutes;
        # after that it opens only for the host, who gets a few minutes to add time.
        if await active_pass(db, m.host_id) or await claim_free_today(db, m.host_id, m.id, now):
            m.paid_until, m.session_free = now + timedelta(minutes=settings.CHAT_FREE_MINUTES), True
        elif is_host:
            m.paid_until, m.session_free = now + timedelta(minutes=NO_FREE_DECIDE_MINUTES) - timedelta(minutes=settings.CHAT_GRACE_MINUTES), False
        else:
            host = (m.host.display_name if m.host else None) or "The host"
            raise HTTPException(402, f"{host} has used today's free meeting. The meeting opens when the host joins and adds time.")
        m.session_started_at = now
        await db.commit()
    if user:
        name = (user.display_name or user.email.split("@")[0])[:60]
        identity = f"u-{user.id}-{secrets.token_hex(3)}"   # same person on two devices = two tiles
    else:
        if not m.guests_allowed:
            raise HTTPException(401, "Sign in with your Bazzy account to join this meeting.")
        name = body.name.strip()
        if not name:
            raise HTTPException(400, "Enter your name to join.")
        name = f"{name[:50]} (guest)"
        identity = f"g-{secrets.token_hex(6)}"
    meta = json.dumps({"host": is_host, "member": bool(user)})
    return {
        "url": settings.LIVEKIT_URL,
        "token": livekit_token(identity, name, room_name(m), host=is_host, metadata=meta),
        "identity": identity,
        "name": name,
        "is_host": is_host,
        "meeting": public_view(m, user),
        "time": await time_view(db, m),
    }


@router.patch("/meetings/{code}")
async def update_meeting(code: str, body: UpdateMeeting, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    m = await get_meeting(db, code)
    if m.host_id != user.id:
        raise HTTPException(403, "Only the host can change this meeting.")
    if body.title is not None and body.title.strip():
        m.title = body.title.strip()
    if body.guests_allowed is not None:
        m.guests_allowed = body.guests_allowed
    if body.locked is not None:
        m.locked = body.locked
    if body.starts_at is not None:
        starts = body.starts_at.replace(tzinfo=timezone.utc) if body.starts_at.tzinfo is None else body.starts_at.astimezone(timezone.utc)
        if starts < datetime.now(timezone.utc) - timedelta(minutes=5):
            raise HTTPException(400, "Pick a time that hasn't passed yet.")
        m.starts_at = starts
    await db.commit()
    return public_view(m, user)


@router.post("/meetings/{code}/remove")
async def remove_person(code: str, body: RemovePerson, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    m = await get_meeting(db, code)
    if m.host_id != user.id:
        raise HTTPException(403, "Only the host can remove people.")
    ok = await livekit_call("RemoveParticipant", room_name(m), {"room": room_name(m), "identity": body.identity})
    return {"removed": ok}


@router.post("/meetings/{code}/end")
async def end_meeting(code: str, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    m = await get_meeting(db, code)
    if m.host_id != user.id:
        raise HTTPException(403, "Only the host can end the meeting for everyone.")
    m.ended_at = datetime.now(timezone.utc)
    await db.commit()
    await livekit_call("DeleteRoom", room_name(m), {"room": room_name(m)})   # disconnects everyone
    return {"ended": True}


# ── time: free 30 minutes, keep going, Chat Pass ──────────────────────────────

@router.get("/meetings/{code}/time")
async def meeting_time(code: str, db: AsyncSession = Depends(get_db)):
    """Everyone in the room checks this every half minute. When the time has run out (and the grace
    minutes too) the room is closed here: whoever asks first after that closes it."""
    m = await get_meeting(db, code)
    now = datetime.now(timezone.utc)
    t = await time_view(db, m)
    if t["unlimited"] and m.session_started_at is not None:
        # With a pass the clock keeps moving forward, so a pass that runs out mid-meeting leaves a few minutes.
        if (_aware(m.paid_until) or now) < now + timedelta(minutes=5):
            m.paid_until = now + timedelta(minutes=5)
            await db.commit()
    if not t["unlimited"] and m.paid_until is not None and session_over(m, now) and m.session_started_at is not None:
        m.session_started_at = None
        await db.commit()
        await livekit_call("DeleteRoom", room_name(m), {"room": room_name(m)})
        log.info("chat.time_up", code=m.code)
        t["closed"] = True
    return t


@router.get("/meetings/{code}/extend")
async def extend_quote(code: str, people: int = 0, db: AsyncSession = Depends(get_db)):
    """Prices for 15 / 30 / 60 more minutes with the people in the room now."""
    m = await get_meeting(db, code)
    n = await livekit_people(room_name(m)) or max(people, 1)
    return {"people": n, "options": [{"minutes": mins, "credits": extend_price(n, mins)} for mins in EXTEND_STEPS]}


class Extend(BaseModel):
    minutes: int = Field(15)
    people: int = Field(0, ge=0, le=10_000)   # what the host's screen counts; used only if the server can't be asked


@router.post("/meetings/{code}/extend")
async def extend_meeting(code: str, body: Extend, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    m = await get_meeting(db, code)
    if m.host_id != user.id:
        raise HTTPException(403, "Only the host can keep the meeting going.")
    if m.ended_at:
        raise HTTPException(410, "This meeting has ended.")
    if body.minutes not in EXTEND_STEPS:
        raise HTTPException(400, "Choose 15, 30 or 60 minutes.")
    if await active_pass(db, user.id):
        return {"charged": 0, "time": await time_view(db, m)}   # no limit with a pass: nothing to buy
    now = datetime.now(timezone.utc)
    if m.paid_until is None or m.session_started_at is None or session_over(m, now):
        raise HTTPException(409, "This meeting isn't running right now. Join it to start a new session.")
    n = await livekit_people(room_name(m)) or max(body.people, 1)
    cost = extend_price(n, body.minutes)
    # Charge only if the balance covers it, in one statement (two taps at once can't overdraw).
    res = await db.execute(
        update(User).where(User.id == user.id, User.credit_balance >= cost)
        .values(credit_balance=User.credit_balance - cost)
    )
    if res.rowcount != 1:
        await db.rollback()
        raise HTTPException(402, f"Keeping going costs {cost} credits. Add credits to your wallet.")
    m.paid_until = max(_aware(m.paid_until), now) + timedelta(minutes=body.minutes)
    m.credits_spent = (m.credits_spent or 0) + cost
    db.add(CreditTransaction(
        id=str(uuid.uuid4()), user_id=user.id, transaction_type=TransactionType.APP_DEBIT,
        credits_delta=-cost, usd_equivalent=cost / settings.CREDITS_PER_DOLLAR,
        description=f"Bazzy Chat: {body.minutes} more minutes, {n} {'person' if n == 1 else 'people'} — {m.title}"[:500],
    ))
    await db.commit()
    log.info("chat.extended", code=m.code, minutes=body.minutes, people=n, credits=cost)
    bal = (await db.execute(select(User.credit_balance).where(User.id == user.id))).scalar_one()
    return {"charged": cost, "credit_balance": bal, "time": await time_view(db, m)}


@router.get("/pass")
async def chat_pass(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    p = await active_pass(db, user.id)
    return {
        "active": p is not None,
        "expires_at": utc_iso(p.expires_at) if p else None,
        "credits": settings.CHAT_PASS_CREDITS,
        "days": settings.CHAT_PASS_DAYS,
        "free_minutes": settings.CHAT_FREE_MINUTES,
        "free_today_available": p is not None or not await free_today_used(db, user.id, datetime.now(timezone.utc)),
        "bands": [{"up_to": n if n < 10_000 else None, "credits_per_hour": c} for n, c in EXTEND_BANDS],
    }


@router.post("/pass")
async def buy_chat_pass(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """30 days with no time limit. Buying again while one is running adds 30 days after it ends."""
    cost = settings.CHAT_PASS_CREDITS
    res = await db.execute(
        update(User).where(User.id == user.id, User.credit_balance >= cost)
        .values(credit_balance=User.credit_balance - cost)
    )
    if res.rowcount != 1:
        await db.rollback()
        raise HTTPException(402, f"A Chat Pass is {cost} credits. Add credits to your wallet.")
    now = datetime.now(timezone.utc)
    start = max(now, await latest_pass_end(db, user.id) or now)
    end = start + timedelta(days=settings.CHAT_PASS_DAYS)
    db.add(ChatPass(user_id=user.id, starts_at=start, expires_at=end, credits=cost))
    db.add(CreditTransaction(
        id=str(uuid.uuid4()), user_id=user.id, transaction_type=TransactionType.APP_DEBIT,
        credits_delta=-cost, usd_equivalent=cost / settings.CREDITS_PER_DOLLAR,
        description=f"Bazzy Chat Pass: {settings.CHAT_PASS_DAYS} days, no time limit (until {end:%b %-d, %Y})",
    ))
    await db.commit()
    bal = (await db.execute(select(User.credit_balance).where(User.id == user.id))).scalar_one()
    return {"active": True, "starts_at": utc_iso(start), "expires_at": utc_iso(end), "credit_balance": bal}
