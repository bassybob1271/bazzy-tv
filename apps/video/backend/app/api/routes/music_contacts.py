"""Stay in touch: a fan chooses, artist by artist, to share their email, their mobile, or neither.

Fans are anonymous by default. A yes is for one artist and one channel, and is kept with the exact words the
fan was shown and when (MusicFanConsent). The artist sees only fans with a live yes and can take that list with
them as a CSV. Mobile numbers never leave Bazzy: carriers reject texting programs that pass numbers or text consent
to anyone else, even with the fan's permission, so the artist sees only that a fan gets texts, and texts go through
Bazzy. Texts aren't sent yet: a yes to texts is saved for when they are.
"""
from __future__ import annotations

import csv
import io
import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.music import DEMO_ARTIST_DOMAIN, artist_card, is_demo, is_staff, my_artist, optional_user, team_access
from app.core.security import get_current_user
from app.db.database import get_db
from app.models.models import (MusicAccess, MusicArtist, MusicArtistMute, MusicFanBlast, MusicFanConsent, MusicListen, MusicMessage,
                               MusicTrack, User)
from app.services.contact import change_mobile, clean_mobile

router = APIRouter(prefix="/music", tags=["music-contacts"])

# Change the version whenever the words change. Old rows keep the words those fans saw.
WORDING_VERSION = "2026-12-23b"
CHANNELS = ("email", "text")


def wording(artist: str) -> dict[str, str]:
    return {
        "email": f"Email me news from {artist}. {artist} and their team will see my name, email, city and the songs I've bought from them. "
                 "I can stop any time.",
        "text": f"Bazzy can text me when {artist} has a new album, a new tour or a limited drop: up to 2 texts a month, which may be sent "
                f"automatically. {artist} and their team will see my name, city, the songs I've bought from them and that I get texts, but never my "
                "mobile number. I don't have to agree to buy anything. Msg & data rates may apply. Reply HELP for help, STOP to opt out.",
    }


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(d: Optional[datetime]) -> Optional[str]:
    return (d if d.tzinfo else d.replace(tzinfo=timezone.utc)).isoformat() if d else None


async def _artist(db: AsyncSession, slug: str) -> MusicArtist:
    a = (await db.execute(select(MusicArtist).where(MusicArtist.slug == slug, MusicArtist.is_published.is_(True)))).scalar_one_or_none()
    if not a:
        raise HTTPException(404, "No such artist")
    return a


async def _demo_artist(db: AsyncSession, a: MusicArtist) -> bool:
    """Invented artists. Their logins are public, so a real fan's email or number must never reach them."""
    owner = (await db.execute(select(User.email).where(User.id == a.user_id))).scalar_one_or_none() or ""
    return owner.lower().endswith("@" + DEMO_ARTIST_DOMAIN)


async def _live(db: AsyncSession, artist_id: str, user_id: str) -> dict[str, list[MusicFanConsent]]:
    out: dict[str, list[MusicFanConsent]] = {c: [] for c in CHANNELS}
    for r in (await db.execute(select(MusicFanConsent).where(MusicFanConsent.artist_id == artist_id, MusicFanConsent.user_id == user_id,
                                                             MusicFanConsent.opted_out_at.is_(None)))).scalars():
        out[r.channel].append(r)
    return out


async def _mute(db: AsyncSession, artist_id: str, user_id: str) -> Optional[MusicArtistMute]:
    return (await db.execute(select(MusicArtistMute).where(MusicArtistMute.artist_id == artist_id,
                                                           MusicArtistMute.user_id == user_id))).scalar_one_or_none()


# ── The fan's side ─────────────────────────────────────────────────────────────────────────────────────

class StayIn(BaseModel):
    email: bool = False
    text: bool = False
    mobile: Optional[str] = Field(None, max_length=40)       # when they haven't saved one yet
    source: Literal["artist_page", "purchase", "show"] = "artist_page"
    version: str = Field(..., max_length=20)                 # the wording they were shown


class MuteIn(BaseModel):
    on: bool = True
    report: bool = False


@router.get("/stay")
async def my_artists(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Manage my artists: everyone I share contact details with, or have muted."""
    rows: dict[str, dict] = {}
    for aid, ch in (await db.execute(select(MusicFanConsent.artist_id, MusicFanConsent.channel).where(
            MusicFanConsent.user_id == me.id, MusicFanConsent.opted_out_at.is_(None)))).all():
        rows.setdefault(aid, {"email": False, "text": False, "muted": False})[ch] = True
    for (aid,) in (await db.execute(select(MusicArtistMute.artist_id).where(MusicArtistMute.user_id == me.id))).all():
        rows.setdefault(aid, {"email": False, "text": False, "muted": False})["muted"] = True
    artists = (await db.execute(select(MusicArtist).where(MusicArtist.id.in_(list(rows))).order_by(MusicArtist.name))).scalars() if rows else []
    return [{"artist": artist_card(a)} | rows[a.id] for a in artists]


@router.get("/stay/{slug}")
async def stay(slug: str, me: Optional[User] = Depends(optional_user), db: AsyncSession = Depends(get_db)):
    a = await _artist(db, slug)
    out = {"artist": artist_card(a), "wording": wording(a.name), "version": WORDING_VERSION, "demo": await _demo_artist(db, a),
           "email": False, "text": False, "muted": False}
    if me:
        live = await _live(db, a.id, me.id)
        out |= {"email": bool(live["email"]), "text": bool(live["text"]), "muted": await _mute(db, a.id, me.id) is not None,
                "my_email": me.email, "email_confirmed": bool(me.is_verified), "mobile": me.mobile}
    return out


@router.put("/stay/{slug}")
async def set_stay(slug: str, req: StayIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Say yes or no to each channel for this artist. A new yes is a new record; a no stamps the old one."""
    a = await _artist(db, slug)
    if a.user_id == me.id:
        raise HTTPException(400, "That's your own page.")
    if await _demo_artist(db, a) or is_demo(me):
        return {"demo": True, "email": False, "text": False}      # nothing is saved
    live = await _live(db, a.id, me.id)
    want = {"email": req.email, "text": req.text}
    new = [c for c in CHANNELS if want[c] and not live[c]]
    if new and req.version != WORDING_VERSION:
        raise HTTPException(409, "This has been updated. Refresh the page and try again.")
    if "email" in new and not me.is_verified:
        raise HTTPException(403, "Confirm your email first (check your inbox), so artists only get addresses that are really yours.")
    if req.text and req.mobile and not live["text"]:
        await change_mobile(db, me, clean_mobile(req.mobile))
    if "text" in new and not me.mobile:
        raise HTTPException(400, "Add your mobile number to get texts.")
    words = wording(a.name)
    now = _now()
    for c in CHANNELS:
        if c in new:
            db.add(MusicFanConsent(id=str(uuid.uuid4()), artist_id=a.id, user_id=me.id, channel=c, contact=me.email if c == "email" else me.mobile,
                                   wording=words[c], wording_version=WORDING_VERSION, source=req.source, opted_in_at=now))
        elif not want[c]:
            for r in live[c]:
                r.opted_out_at, r.opt_out_source = now, "settings"
    await db.commit()
    return {"demo": False, "email": req.email, "text": req.text}


# Too many fans pushing back on what an artist sends stops them until Bazzy staff have looked. Only fans who
# got a message count, so a pile-on by strangers can't silence anyone.
REPORTS_MIN, REPORTS_SHARE = 3, 0.01
MUTES_MIN, MUTES_SHARE = 10, 0.05


async def _check_pushback(db: AsyncSession, a: MusicArtist):
    if a.messages_paused_at:
        return
    since = _now() - timedelta(days=7)
    if a.messages_cleared_at:
        cleared = a.messages_cleared_at if a.messages_cleared_at.tzinfo else a.messages_cleared_at.replace(tzinfo=timezone.utc)
        since = max(since, cleared)
    got = select(MusicMessage.recipient_id).join(MusicFanBlast, MusicFanBlast.id == MusicMessage.blast_id).where(MusicFanBlast.artist_id == a.id)
    reached = (await db.execute(select(func.count(func.distinct(MusicMessage.recipient_id))).join(
        MusicFanBlast, MusicFanBlast.id == MusicMessage.blast_id).where(MusicFanBlast.artist_id == a.id))).scalar_one()
    rows = [r for (r,) in (await db.execute(select(MusicArtistMute.reported).where(
        MusicArtistMute.artist_id == a.id, MusicArtistMute.created_at >= since, MusicArtistMute.user_id.in_(got)))).all()]
    reports = sum(1 for r in rows if r)
    if reports >= max(REPORTS_MIN, reached * REPORTS_SHARE) or len(rows) >= max(MUTES_MIN, reached * MUTES_SHARE):
        a.messages_paused_at = _now()


@router.post("/stay/{slug}/mute")
async def mute(slug: str, req: MuteIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Stop one artist's group messages reaching my inbox (or let them back in). Reporting also mutes."""
    a = await _artist(db, slug)
    m = await _mute(db, a.id, me.id)
    if req.on or req.report:
        if not m:
            m = MusicArtistMute(id=str(uuid.uuid4()), artist_id=a.id, user_id=me.id, reported=False, created_at=_now())
            db.add(m)
        m.reported = m.reported or req.report
        await db.flush()
        await _check_pushback(db, a)
    elif m:
        await db.delete(m)
    await db.commit()
    return {"muted": req.on or req.report}


# ── The artist's side: My fans ─────────────────────────────────────────────────────────────────────────

async def _list_owner(db: AsyncSession, me: User) -> MusicArtist:
    """The artist and their full-access team only. The list is the artist's: Bazzy staff see the artist's
    numbers elsewhere, never fans' contact details."""
    a = await my_artist(db, me, "full")
    if await team_access(db, me, a) not in ("owner", "full"):
        raise HTTPException(403, "Fan contacts belong to the artist. Only they and their full-access team can open this list.")
    return a


async def _fans(db: AsyncSession, a: MusicArtist) -> list[dict]:
    fans: dict[str, dict] = {}
    for c, u in (await db.execute(select(MusicFanConsent, User).join(User, User.id == MusicFanConsent.user_id).where(
            MusicFanConsent.artist_id == a.id, MusicFanConsent.opted_out_at.is_(None), User.is_active.is_(True))
            .order_by(MusicFanConsent.opted_in_at))).all():
        f = fans.setdefault(u.id, {"id": c.id, "name": u.display_name or "A fan", "email": None, "texts": False,
                                   "city": None, "bought": [], "email_since": None, "text_since": None, "since": _iso(c.opted_in_at)})
        if c.channel == "email":
            f["email"], f["email_since"] = c.contact, _iso(c.opted_in_at)
        else:
            f["texts"], f["text_since"] = True, _iso(c.opted_in_at)       # never the number itself
    if fans:
        said_yes = select(MusicFanConsent.user_id).where(MusicFanConsent.artist_id == a.id, MusicFanConsent.opted_out_at.is_(None))
        for uid, city in (await db.execute(select(MusicListen.user_id, MusicListen.city).where(
                MusicListen.artist_id == a.id, MusicListen.city.is_not(None), MusicListen.user_id.in_(said_yes)).order_by(MusicListen.created_at))).all():
            if uid in fans:
                fans[uid]["city"] = city
        for uid, title in (await db.execute(select(MusicAccess.user_id, MusicTrack.title).join(MusicTrack, MusicTrack.id == MusicAccess.track_id).where(
                MusicTrack.artist_id == a.id, MusicAccess.kind == "buy", MusicAccess.user_id.in_(said_yes)).order_by(MusicAccess.created_at))).all():
            if uid in fans:
                fans[uid]["bought"].append(title)
    return sorted(fans.values(), key=lambda f: f["since"], reverse=True)


@router.get("/fans/contacts")
async def contacts(q: str = "", channel: Literal["", "email", "text"] = "", offset: int = 0, limit: int = 100,
                   me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Fans who said yes to hearing from me, newest first."""
    a = await _list_owner(db, me)
    fans = await _fans(db, a)
    out = {"slug": a.slug, "total": len(fans), "email": sum(1 for f in fans if f["email"]), "text": sum(1 for f in fans if f["texts"])}
    if channel:
        fans = [f for f in fans if f["email" if channel == "email" else "texts"]]
    needle = q.strip().lower()
    if needle:
        fans = [f for f in fans if needle in " ".join(filter(None, (f["name"], f["email"], f["city"], *f["bought"]))).lower()]
    offset, limit = max(0, offset), max(1, min(limit, 200))
    return out | {"matching": len(fans), "fans": fans[offset:offset + limit]}


def _cell(v: str) -> str:
    """Names and titles are typed by strangers: keep spreadsheets from running one as a formula."""
    return "'" + v if v[:1] in ("=", "+", "-", "@", "\t", "\r") else v


@router.get("/fans/contacts.csv")
async def contacts_csv(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await _list_owner(db, me)
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["Name", "Email", "Email opt-in (UTC)", "Texts through Bazzy", "Text opt-in (UTC)", "City", "Bought"])
    for f in await _fans(db, a):
        w.writerow([_cell(f["name"]), _cell(f["email"] or ""), f["email_since"] or "", "yes" if f["texts"] else "no", f["text_since"] or "",
                    _cell(f["city"] or ""), _cell("; ".join(f["bought"]))])
    return Response("\ufeff" + buf.getvalue(), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{a.slug}-fans-{_now():%Y-%m-%d}.csv"', "Cache-Control": "no-store"})


@router.post("/fans/unpause")
async def unpause(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Bazzy staff only: let an artist message their listeners again."""
    if not is_staff(me):
        raise HTTPException(403, "Only Bazzy staff can turn messages back on.")
    a = await my_artist(db, me, "shows")
    a.messages_paused_at, a.messages_cleared_at = None, _now()
    await db.commit()
    return {"paused": False}
