"""Bazzy Music VIP: an artist's besties.

Fans are anonymous by default. The artist lets some in:
  • codes: a shared code for a group ("Greenhouse show", with a cap and an expiry) or single-use personal codes
  • superfans: the site suggests the fans who've spent the most on the artist's music; the artist approves each
VIPs can then
  • message the artist directly: two-way conversations in a VIP tab of the inbox (emails stay private), with a
    daily limit per VIP, and the artist can pause VIP messages or remove anyone
  • during a show (the artist turns on show mode): request songs, which stack up on the artist's stage screen,
    and ask to meet after the show; an accepted VIP gets a one-night QR pass the door scans with the night's code
Everything here is free.
"""
from __future__ import annotations

import secrets
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.music import artist_card, my_artist, optional_user
from app.core.config import settings
from app.core.security import get_current_user
from app.db.database import get_db
from app.models.models import (MusicArtist, MusicListen, MusicMeetRequest, MusicMessage, MusicRelease, MusicShowNight,
                               MusicSongRequest, MusicTrack, MusicVip, MusicVipCode, User)
from app.services.money import num

router = APIRouter(prefix="/music/vip", tags=["music-vip"])

ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"   # no 0/O, 1/I/L
OPEN_REQUESTS_EACH = 3
SUPERFAN_MIN = Decimal("100")                    # credits spent to be suggested ($1)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(d: Optional[datetime]) -> Optional[datetime]:
    return d if d is None or d.tzinfo else d.replace(tzinfo=timezone.utc)


def _code(n: int = 8) -> str:
    raw = "".join(secrets.choice(ALPHABET) for _ in range(n))
    return f"VIP-{raw[:4]}-{raw[4:]}"


def first_name(u: Optional[User]) -> str:
    return ((u.display_name if u else None) or "A VIP").split()[0]


async def _artist_by_slug(db: AsyncSession, slug: str) -> MusicArtist:
    a = (await db.execute(select(MusicArtist).where(MusicArtist.slug == slug, MusicArtist.is_published.is_(True)))).scalar_one_or_none()
    if not a:
        raise HTTPException(404, "No such artist")
    return a


async def vip_of(db: AsyncSession, artist_id: str, user_id: str) -> Optional[MusicVip]:
    return (await db.execute(select(MusicVip).where(MusicVip.artist_id == artist_id, MusicVip.user_id == user_id,
                                                    MusicVip.status == "active"))).scalar_one_or_none()


async def _need_vip(db: AsyncSession, a: MusicArtist, me: User) -> MusicVip:
    v = await vip_of(db, a.id, me.id)
    if not v:
        raise HTTPException(403, f"This is for {a.name}'s VIPs.")
    return v


async def _tonight(db: AsyncSession, artist_id: str) -> Optional[MusicShowNight]:
    n = (await db.execute(select(MusicShowNight).where(MusicShowNight.artist_id == artist_id, MusicShowNight.ended_at.is_(None))
                          .order_by(MusicShowNight.started_at.desc()).limit(1))).scalar_one_or_none()
    # A show left on by mistake ends by itself after 12 hours
    if n and _aware(n.started_at) < _now() - timedelta(hours=12):
        n.ended_at = _aware(n.started_at) + timedelta(hours=12)
        await db.commit()
        return None
    return n


async def _note(db: AsyncSession, a: MusicArtist, to_user_id: str, text: str, subject: str):
    """A short note from the artist to a VIP, in the VIP tab of their inbox."""
    db.add(MusicMessage(id=str(uuid.uuid4()), sender_id=a.user_id, recipient_id=to_user_id, kind="vip",
                        subject=subject[:150], text=text))


async def guard_vip_message(db: AsyncSession, artist_user_id: str, fan: User):
    """Called before a fan writes to an artist in a VIP conversation: still a VIP, messages not paused, and
    under their daily limit. Raises if not."""
    a = (await db.execute(select(MusicArtist).where(MusicArtist.user_id == artist_user_id))).scalar_one_or_none()
    if not a:
        return
    v = await vip_of(db, a.id, fan.id)
    if not v:
        raise HTTPException(403, f"You're not on {a.name}'s VIP list anymore.")
    if a.vip_paused:
        raise HTTPException(423, f"{a.name} has paused VIP messages for now. Try again later.")
    sent = (await db.execute(select(func.count()).select_from(MusicMessage).where(
        MusicMessage.sender_id == fan.id, MusicMessage.recipient_id == a.user_id, MusicMessage.kind == "vip",
        MusicMessage.created_at >= _now() - timedelta(days=1)))).scalar_one()
    if sent >= v.daily_limit:
        raise HTTPException(429, f"That's your {v.daily_limit} messages to {a.name} for today.")


# ── Fans: redeem a code, see what VIP gives me, message, request, meet ───────────────────────────────────

class RedeemIn(BaseModel):
    code: str = Field(..., min_length=3, max_length=40)


@router.post("/redeem")
async def redeem(req: RedeemIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    code = req.code.strip().upper()
    c = (await db.execute(select(MusicVipCode).where(MusicVipCode.code == code))).scalar_one_or_none()
    if not c or c.revoked or (c.expires_at and _aware(c.expires_at) < _now()) or (c.max_uses is not None and c.uses >= c.max_uses):
        raise HTTPException(404, "That code doesn't work. Check it, or ask for a new one.")
    a = await db.get(MusicArtist, c.artist_id)
    if a.user_id == me.id:
        raise HTTPException(400, "That's your own code.")
    v = (await db.execute(select(MusicVip).where(MusicVip.artist_id == a.id, MusicVip.user_id == me.id))).scalar_one_or_none()
    if v and v.status == "active":
        return {"vip": True, "artist": artist_card(a), "already": True}
    if v and v.status == "removed":
        raise HTTPException(403, "That code doesn't work. Check it, or ask for a new one.")
    db.add(MusicVip(id=str(uuid.uuid4()), artist_id=a.id, user_id=me.id, code_id=c.id, source="code"))
    c.uses += 1
    await db.commit()
    return {"vip": True, "artist": artist_card(a), "already": False}


@router.get("/artists/{slug}")
async def my_vip(slug: str, user: Optional[User] = Depends(optional_user), db: AsyncSession = Depends(get_db)):
    """On an artist's page: am I a VIP, is a show on, what I've requested, and my meet request or pass."""
    a = await _artist_by_slug(db, slug)
    out = {"artist": artist_card(a), "vip": False, "show": None}
    if not user:
        return out
    v = await vip_of(db, a.id, user.id)
    if not v:
        return out
    out |= {"vip": True, "paused": a.vip_paused, "daily_limit": v.daily_limit, "artist_member_id": a.user_id}
    n = await _tonight(db, a.id)
    if n:
        mine = (await db.execute(select(MusicSongRequest).where(MusicSongRequest.night_id == n.id, MusicSongRequest.user_id == user.id)
                                 .order_by(MusicSongRequest.created_at))).scalars().all()
        meet = (await db.execute(select(MusicMeetRequest).where(MusicMeetRequest.night_id == n.id, MusicMeetRequest.user_id == user.id))).scalar_one_or_none()
        songs = (await db.execute(select(MusicTrack.id, MusicTrack.title).join(MusicRelease, MusicRelease.id == MusicTrack.release_id)
                                  .where(MusicTrack.artist_id == a.id, MusicRelease.status == "published")
                                  .order_by(MusicTrack.title))).all()
        out["show"] = {"id": n.id, "title": n.title, "requests_open": n.requests_open, "meet_open": n.meet_open,
                       "songs": [{"id": i, "title": t} for i, t in songs],
                       "my_requests": [{"id": r.id, "song_title": r.song_title, "state": r.state} for r in mine],
                       "meet": {"state": meet.state, "pass_url": _pass_url(meet) if meet.state in ("accepted", "admitted") else None} if meet else None}
    return out


class VipMessageIn(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000)


@router.post("/artists/{slug}/message", status_code=201)
async def message_artist(slug: str, req: VipMessageIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """A VIP writes straight to the artist. Lands in the VIP tab of their inbox; emails stay private."""
    a = await _artist_by_slug(db, slug)
    await _need_vip(db, a, me)
    await guard_vip_message(db, a.user_id, me)
    db.add(MusicMessage(id=str(uuid.uuid4()), sender_id=me.id, recipient_id=a.user_id, kind="vip",
                        subject="VIP", text=req.text.strip()))
    await db.commit()
    return {"status": "sent"}


class SongRequestIn(BaseModel):
    track_id: Optional[str] = Field(None, max_length=36)
    title: str = Field("", max_length=200)      # a song that isn't on Bazzy (a cover, an old one)
    note: str = Field("", max_length=200)


@router.post("/artists/{slug}/request", status_code=201)
async def request_song(slug: str, req: SongRequestIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await _artist_by_slug(db, slug)
    await _need_vip(db, a, me)
    n = await _tonight(db, a.id)
    if not n or not n.requests_open:
        raise HTTPException(409, "Requests are closed right now.")
    if req.track_id:
        t = await db.get(MusicTrack, req.track_id)
        if not t or t.artist_id != a.id:
            raise HTTPException(404, "No such song")
        key, title = t.id, t.title
    else:
        title = req.title.strip()
        if len(title) < 2:
            raise HTTPException(400, "Which song?")
        key = title.lower()
    open_mine = (await db.execute(select(MusicSongRequest).where(MusicSongRequest.night_id == n.id, MusicSongRequest.user_id == me.id,
                                                                 MusicSongRequest.state == "open"))).scalars().all()
    if any(r.song_key == key for r in open_mine):
        raise HTTPException(409, "You've already asked for that one tonight.")
    if len(open_mine) >= OPEN_REQUESTS_EACH:
        raise HTTPException(429, f"Up to {OPEN_REQUESTS_EACH} requests at a time. Wait for one to be played.")
    db.add(MusicSongRequest(id=str(uuid.uuid4()), night_id=n.id, user_id=me.id, track_id=req.track_id or None,
                            song_key=key, song_title=title, note=req.note.strip() or None))
    await db.commit()
    return {"status": "requested", "song_title": title}


class MeetIn(BaseModel):
    note: str = Field("", max_length=200)


@router.post("/artists/{slug}/meet", status_code=201)
async def ask_to_meet(slug: str, req: MeetIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await _artist_by_slug(db, slug)
    await _need_vip(db, a, me)
    n = await _tonight(db, a.id)
    if not n or not n.meet_open:
        raise HTTPException(409, "Not tonight. Keep an eye out next show.")
    if (await db.execute(select(MusicMeetRequest.id).where(MusicMeetRequest.night_id == n.id, MusicMeetRequest.user_id == me.id))).first():
        raise HTTPException(409, "You've already asked tonight.")
    db.add(MusicMeetRequest(id=str(uuid.uuid4()), night_id=n.id, user_id=me.id, note=req.note.strip() or None))
    await db.commit()
    return {"status": "asked"}


# ── Passes (the door) ──────────────────────────────────────────────────────────────────────────────────

def _pass_url(m: MusicMeetRequest) -> str:
    return f"{settings.MUSIC_SITE_URL.rstrip('/')}/pass/{m.pass_token}"


async def _pass(db: AsyncSession, token: str) -> tuple[MusicMeetRequest, MusicShowNight, MusicArtist, User]:
    m = (await db.execute(select(MusicMeetRequest).where(MusicMeetRequest.pass_token == token))).scalar_one_or_none()
    if not m:
        raise HTTPException(404, "Not a Bazzy pass")
    n = await db.get(MusicShowNight, m.night_id)
    return m, n, await db.get(MusicArtist, n.artist_id), await db.get(User, m.user_id)


@router.get("/pass/{token}")
async def get_pass(token: str, db: AsyncSession = Depends(get_db)):
    """What the door sees when it scans a pass: good tonight, already used, or expired. First name only."""
    m, n, a, u = await _pass(db, token)
    valid = m.state == "accepted" and n.ended_at is None
    return {"artist": artist_card(a), "show": n.title, "first_name": first_name(u), "state": m.state,
            "valid": valid, "expired": n.ended_at is not None and m.state != "admitted",
            "admitted_at": _aware(m.admitted_at).isoformat() if m.admitted_at else None}


class AdmitIn(BaseModel):
    door_code: str = Field(..., min_length=4, max_length=8)


@router.post("/pass/{token}/admit")
async def admit(token: str, req: AdmitIn, db: AsyncSession = Depends(get_db)):
    """The door lets them in, with tonight's door code (shown on the artist's stage screen). Once only."""
    m, n, a, u = await _pass(db, token)
    if req.door_code.strip() != n.door_code:
        raise HTTPException(403, "Wrong door code.")
    if n.ended_at is not None:
        raise HTTPException(410, "This pass was for a show that's over.")
    if m.state == "admitted":
        raise HTTPException(409, f"Already used at {_aware(m.admitted_at).strftime('%H:%M')} UTC.")
    if m.state != "accepted":
        raise HTTPException(403, "This pass isn't active.")
    m.state, m.admitted_at = "admitted", _now()
    await db.commit()
    return await get_pass(token, db)


# ── The artist: codes, VIPs, superfans, show mode and the stage screen ─────────────────────────────────

class CodeIn(BaseModel):
    kind: Literal["personal", "shared"] = "personal"
    label: str = Field("", max_length=120)
    count: int = Field(1, ge=1, le=50)                  # personal codes to make at once
    code: str = Field("", max_length=30)                # a shared code's word, e.g. GREENHOUSE (a suffix is added)
    max_uses: Optional[int] = Field(None, ge=1, le=100_000)
    days: Optional[int] = Field(None, ge=1, le=365)


def _code_out(c: MusicVipCode) -> dict:
    return {"id": c.id, "code": c.code, "kind": c.kind, "label": c.label, "max_uses": c.max_uses, "uses": c.uses,
            "expires_at": _aware(c.expires_at).isoformat() if c.expires_at else None, "revoked": c.revoked,
            "live": not c.revoked and not (c.expires_at and _aware(c.expires_at) < _now()) and not (c.max_uses is not None and c.uses >= c.max_uses)}


@router.post("/codes", status_code=201)
async def make_codes(req: CodeIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await my_artist(db, me, "shows")
    exp = _now() + timedelta(days=req.days) if req.days else None
    made = []
    for _ in range(1 if req.kind == "shared" else req.count):
        for _try in range(10):
            if req.kind == "shared" and req.code.strip():
                word = "".join(ch for ch in req.code.upper() if ch.isalnum())[:20] or "VIP"
                code = f"{word}-{''.join(secrets.choice(ALPHABET) for _ in range(4))}"
            else:
                code = _code()
            if not (await db.execute(select(MusicVipCode.id).where(MusicVipCode.code == code))).first():
                break
        c = MusicVipCode(id=str(uuid.uuid4()), artist_id=a.id, code=code, kind=req.kind, label=req.label.strip() or None,
                         max_uses=1 if req.kind == "personal" else req.max_uses, expires_at=exp)
        db.add(c)
        made.append(c)
    await db.commit()
    return [_code_out(c) for c in made]


@router.get("/codes")
async def list_codes(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await my_artist(db, me, "shows")
    rows = (await db.execute(select(MusicVipCode).where(MusicVipCode.artist_id == a.id).order_by(MusicVipCode.created_at.desc()).limit(500))).scalars()
    return [_code_out(c) for c in rows]


@router.delete("/codes/{code_id}")
async def revoke_code(code_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Stop a code working. People already in stay VIPs."""
    a = await my_artist(db, me, "shows")
    c = await db.get(MusicVipCode, code_id)
    if not c or c.artist_id != a.id:
        raise HTTPException(404, "No such code")
    c.revoked = True
    await db.commit()
    return _code_out(c)


async def _spent(db: AsyncSession, artist_id: str, user_ids: Optional[list[str]] = None) -> dict[str, tuple[Decimal, Optional[str]]]:
    q = (select(MusicListen.user_id, func.coalesce(func.sum(MusicListen.credits), 0), func.max(MusicListen.city))
         .where(MusicListen.artist_id == artist_id, MusicListen.user_id.is_not(None)).group_by(MusicListen.user_id))
    if user_ids is not None:
        q = q.where(MusicListen.user_id.in_(user_ids))
    return {uid: (Decimal(str(sp)), city) for uid, sp, city in (await db.execute(q)).all()}


@router.get("/members")
async def list_vips(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """My VIPs: first name, city, how they got in, what they've spent on my music. No emails."""
    a = await my_artist(db, me, "shows")
    rows = (await db.execute(select(MusicVip, User.display_name, MusicVipCode.label).join(User, User.id == MusicVip.user_id)
                             .outerjoin(MusicVipCode, MusicVipCode.id == MusicVip.code_id)
                             .where(MusicVip.artist_id == a.id, MusicVip.status == "active").order_by(MusicVip.created_at.desc()))).all()
    spent = await _spent(db, a.id, [v.user_id for v, _, _ in rows]) if rows else {}
    return {"paused": a.vip_paused, "members": [
        {"id": v.id, "member_id": v.user_id, "first_name": (name or "VIP").split()[0], "city": spent.get(v.user_id, (0, None))[1],
         "spent": num(spent.get(v.user_id, (0, None))[0]), "source": v.source, "code_label": label, "daily_limit": v.daily_limit,
         "since": _aware(v.created_at).isoformat() if v.created_at else None} for v, name, label in rows]}


class VipEdit(BaseModel):
    daily_limit: Optional[int] = Field(None, ge=1, le=50)
    remove: bool = False


@router.patch("/members/{vip_id}")
async def edit_vip(vip_id: str, req: VipEdit, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await my_artist(db, me, "shows")
    v = await db.get(MusicVip, vip_id)
    if not v or v.artist_id != a.id:
        raise HTTPException(404, "No such VIP")
    if req.daily_limit is not None:
        v.daily_limit = req.daily_limit
    if req.remove:
        v.status = "removed"
    await db.commit()
    return {"id": v.id, "status": v.status, "daily_limit": v.daily_limit}


class PauseIn(BaseModel):
    paused: bool


@router.put("/pause")
async def pause(req: PauseIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await my_artist(db, me, "shows")
    a.vip_paused = req.paused
    await db.commit()
    return {"paused": a.vip_paused}


@router.get("/suggestions")
async def superfans(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Fans who've spent the most on my music and aren't VIPs yet. I approve each one."""
    a = await my_artist(db, me, "shows")
    already = {u for (u,) in (await db.execute(select(MusicVip.user_id).where(MusicVip.artist_id == a.id))).all()}
    spent = await _spent(db, a.id)
    top = sorted(((uid, sp, city) for uid, (sp, city) in spent.items() if uid not in already and uid != a.user_id and sp >= SUPERFAN_MIN),
                 key=lambda x: -x[1])[:20]
    names = dict((await db.execute(select(User.id, User.display_name).where(User.id.in_([t[0] for t in top])))).all()) if top else {}
    return [{"member_id": uid, "first_name": (names.get(uid) or "A fan").split()[0], "city": city, "spent": num(sp)} for uid, sp, city in top]


class ApproveIn(BaseModel):
    member_id: str = Field(..., max_length=36)


@router.post("/suggestions/approve", status_code=201)
async def approve_superfan(req: ApproveIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await my_artist(db, me, "shows")
    spent = (await _spent(db, a.id, [req.member_id])).get(req.member_id)
    if not spent or spent[0] < SUPERFAN_MIN:
        raise HTTPException(404, "Not one of your superfans")
    if (await db.execute(select(MusicVip.id).where(MusicVip.artist_id == a.id, MusicVip.user_id == req.member_id))).first():
        raise HTTPException(409, "Already decided on this fan")
    db.add(MusicVip(id=str(uuid.uuid4()), artist_id=a.id, user_id=req.member_id, source="superfan"))
    await _note(db, a, req.member_id, f"You're on {a.name}'s VIP list. Write to them any time from their page, "
                                     f"request songs at shows, and ask to say hi after.\n\n{settings.MUSIC_SITE_URL.rstrip('/')}/a/{a.slug}",
                f"You're a {a.name} VIP")
    await db.commit()
    return {"status": "vip"}


# Show mode

class ShowIn(BaseModel):
    title: str = Field("", max_length=200)


def _night_out(n: Optional[MusicShowNight]) -> Optional[dict]:
    if not n:
        return None
    return {"id": n.id, "title": n.title, "requests_open": n.requests_open, "meet_open": n.meet_open, "door_code": n.door_code,
            "started_at": _aware(n.started_at).isoformat() if n.started_at else None}


@router.post("/show", status_code=201)
async def start_show(req: ShowIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await my_artist(db, me, "shows")
    n = await _tonight(db, a.id)
    if not n:
        n = MusicShowNight(id=str(uuid.uuid4()), artist_id=a.id, title=req.title.strip() or None,
                           door_code="".join(secrets.choice("0123456789") for _ in range(4)))
        db.add(n)
        await db.commit()
    return _night_out(n)


class ShowEdit(BaseModel):
    requests_open: Optional[bool] = None
    meet_open: Optional[bool] = None
    end: bool = False


@router.patch("/show")
async def edit_show(req: ShowEdit, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await my_artist(db, me, "shows")
    n = await _tonight(db, a.id)
    if not n:
        raise HTTPException(404, "Show mode isn't on")
    if req.requests_open is not None:
        n.requests_open = req.requests_open
    if req.meet_open is not None:
        n.meet_open = req.meet_open
    if req.end:
        n.ended_at = _now()
    await db.commit()
    return None if req.end else _night_out(n)


@router.get("/stage")
async def stage(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """The stage screen: tonight's requests stacked by song (most asked first, with who asked first), and
    who wants to meet after. The site polls it every few seconds."""
    a = await my_artist(db, me, "shows")
    n = await _tonight(db, a.id)
    if not n:
        return {"show": None, "requests": [], "meet": [], "vips": 0}
    reqs = (await db.execute(select(MusicSongRequest, User.display_name).join(User, User.id == MusicSongRequest.user_id)
                             .where(MusicSongRequest.night_id == n.id).order_by(MusicSongRequest.created_at))).all()
    uids = list({r.user_id for r, _ in reqs})
    spent = await _spent(db, a.id, uids) if uids else {}
    songs: dict[str, dict] = {}
    for r, name in reqs:
        s = songs.setdefault(r.song_key, {"song_key": r.song_key, "title": r.song_title, "count": 0, "state": "open",
                                          "first": None, "notes": [], "on_bazzy": bool(r.track_id), "last_at": None})
        if r.state == "open":
            s["count"] += 1
            s["last_at"] = _aware(r.created_at).isoformat()
            if not s["first"]:
                s["first"] = {"first_name": (name or "VIP").split()[0], "city": spent.get(r.user_id, (0, None))[1]}
            if r.note:
                s["notes"].append(f"{(name or 'VIP').split()[0]}: {r.note}")
    open_songs = sorted((s for s in songs.values() if s["count"]), key=lambda s: (-s["count"], s["last_at"] or ""))
    done = {r.song_key: r.state for r, _ in reqs if r.state != "open"}
    meets = (await db.execute(select(MusicMeetRequest, User.display_name).join(User, User.id == MusicMeetRequest.user_id)
                              .where(MusicMeetRequest.night_id == n.id).order_by(MusicMeetRequest.created_at))).all()
    mspent = await _spent(db, a.id, [m.user_id for m, _ in meets]) if meets else {}
    vips = (await db.execute(select(func.count()).select_from(MusicVip).where(MusicVip.artist_id == a.id, MusicVip.status == "active"))).scalar_one()
    return {"show": _night_out(n), "vips": vips,
            "requests": [{k: v for k, v in s.items() if k != "last_at"} for s in open_songs],
            "done": [{"song_key": k, "title": songs[k]["title"], "state": st} for k, st in done.items() if not songs[k]["count"]],
            "meet": [{"id": m.id, "first_name": (name or "VIP").split()[0], "city": mspent.get(m.user_id, (0, None))[1],
                      "spent": num(mspent.get(m.user_id, (0, None))[0]), "note": m.note, "state": m.state} for m, name in meets]}


class SongDoneIn(BaseModel):
    song_key: str = Field(..., max_length=200)
    state: Literal["played", "skipped"]


@router.post("/stage/song")
async def song_done(req: SongDoneIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Played, or not tonight: every VIP who asked for it hears back."""
    a = await my_artist(db, me, "shows")
    n = await _tonight(db, a.id)
    if not n:
        raise HTTPException(404, "Show mode isn't on")
    rows = (await db.execute(select(MusicSongRequest).where(MusicSongRequest.night_id == n.id, MusicSongRequest.song_key == req.song_key,
                                                            MusicSongRequest.state == "open"))).scalars().all()
    for r in rows:
        r.state = req.state
        text = (f"🎶 {a.name} played “{r.song_title}”. That one was for you." if req.state == "played"
                else f"{a.name} can't do “{r.song_title}” tonight. Ask again next time!")
        await _note(db, a, r.user_id, text, f"{a.name} · your request")
    await db.commit()
    return {"updated": len(rows)}


class MeetDecideIn(BaseModel):
    accept: bool


@router.post("/stage/meet/{meet_id}")
async def decide_meet(meet_id: str, req: MeetDecideIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await my_artist(db, me, "shows")
    m = await db.get(MusicMeetRequest, meet_id)
    n = await db.get(MusicShowNight, m.night_id) if m else None
    if not m or n.artist_id != a.id or n.ended_at is not None:
        raise HTTPException(404, "No such request")
    if m.state != "pending":
        raise HTTPException(409, "Already decided")
    if req.accept:
        m.state, m.pass_token = "accepted", secrets.token_urlsafe(18)
        await _note(db, a, m.user_id, f"Come say hi after the show! Show this pass at the door; it's good for tonight only.\n\n{_pass_url(m)}",
                    f"{a.name} · after the show")
    else:
        m.state = "declined"
        await _note(db, a, m.user_id, f"{a.name} can't do meet & greets tonight. Next time!", f"{a.name} · after the show")
    await db.commit()
    return {"id": m.id, "state": m.state}
