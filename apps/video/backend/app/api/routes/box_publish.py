"""Publish to Bazzy TV from BazzyBox.

BazzyBox's Publish button shares the video as a one-track Mazzy link and opens /filmmaker/upload here with it.
This takes that link, makes the title and copies the video over in the background, then queues the normal
transcode. Like any upload, the title goes to review before it's live.

Two destinations:
  • live_concerts: a recorded concert, in Bazzy TV's Live Concerts row. Any member can publish one; the first
    gives them a creator profile, the same way their first Bazzy Live show does.
    A show cut up by song comes over as a set (songs=[…]): one card, one ticket, a track list.
  • films: the regular film catalog, for filmmaker accounts.
"""
from __future__ import annotations

import re
import uuid
from datetime import date, datetime, time, timezone
from typing import Literal, Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import or_, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.music import mazzy_base
from app.core.security import get_current_user
from app.core.config import settings
from app.db.database import get_db
from app.models.models import LIVE_CATEGORIES, ContentCategory, ContentStatus, FilmmakerProfile, Title, User
from app.services import box_import
from app.services.box_import import COPYING, MAX_VIDEO_BYTES, STOPPED, is_iso, song_title

router = APIRouter(prefix="/titles", tags=["titles"])

MAX_SONGS = 60


class SongIn(BaseModel):
    index: int = Field(..., ge=0)                                  # its place in the BazzyBox link
    title: str = Field("", max_length=200)


class BoxPublishIn(BaseModel):
    url: str = Field(..., min_length=10, max_length=500)          # https://box.bazzy.tv/p/<token>
    title: str = Field(..., min_length=1, max_length=300)
    synopsis: str = Field("", max_length=4000)
    destination: Literal["live_concerts", "films"] = "live_concerts"
    category: Optional[ContentCategory] = None                     # films only; default New Releases
    performer_name: str = Field("", max_length=300)                # concerts: who's on the bill
    venue: str = Field("", max_length=300)
    show_date: Optional[date] = None
    rent_credits: Optional[int] = Field(None, ge=0, le=100_000)    # default: the replay price for a show, $2 for a film
    buy_credits: int = Field(800, ge=0, le=100_000)
    is_free: bool = False
    # A show cut up by song: these videos, in set order, under one card and one ticket. Concerts only.
    songs: Optional[list[SongIn]] = Field(None, max_length=MAX_SONGS)
    first_song_free: bool = True                                   # paid shows: anyone signed in can play song 1


async def _fetch_videos(base: str, token: str) -> list[tuple[int, str, int]]:
    """(index, file name, size) of each video in the shared link, in its order."""
    import httpx
    async with httpx.AsyncClient(timeout=60, follow_redirects=False) as c:
        r = await c.get(f"{base}/p/{token}/tracks.tsv")
    if r.status_code != 200:
        raise HTTPException(400, "That BazzyBox link isn't shared any more. Publish again from BazzyBox.")
    out = []
    for line in r.text.splitlines():
        parts = line.split("\t")
        if len(parts) >= 4 and parts[1] == "video" and parts[0].isdigit():
            out.append((int(parts[0]), parts[3], int(parts[2]) if parts[2].isdigit() else 0))
    if not out:
        raise HTTPException(400, "That link has no video in it. Songs go to Bazzy Music.")
    return out


def _check(name: str, size: int) -> None:
    if is_iso(name):
        raise HTTPException(400, f"“{name}” is a single-camera ISO. Publish the finished edit instead.")
    if size > MAX_VIDEO_BYTES:
        raise HTTPException(400, f"“{name}” is over {MAX_VIDEO_BYTES // 1024 ** 3} GB.")


def _source(base: str, token: str, index: int, name: str) -> str:
    return f"{base}/p/{token}/t/{index}/{quote(name)}"


def _slug(title: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:100] or "title"
    return f"{s}-{uuid.uuid4().hex[:8]}"


async def _profile(db: AsyncSession, user: User) -> FilmmakerProfile:
    if user.filmmaker_profile:
        return user.filmmaker_profile
    fm = FilmmakerProfile(id=str(uuid.uuid4()), user_id=user.id)
    db.add(fm)
    await db.flush()
    return fm


class BoxLink(BaseModel):
    url: str = Field(..., min_length=10, max_length=500)


@router.post("/import/box/videos")
async def videos_in_link(req: BoxLink, me: User = Depends(get_current_user)):
    """What's in a BazzyBox link, for the publish form: a song list to name and order. ISOs come back marked."""
    base, token = mazzy_base(req.url)
    return [{"index": i, "name": name, "size": size, "title": song_title(name), "iso": is_iso(name)}
            for i, name, size in await _fetch_videos(base, token)]


@router.post("/import/box", status_code=202)
async def publish_from_box(req: BoxPublishIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    concert = req.destination == "live_concerts"
    if not concert and me.role not in ("filmmaker", "admin"):
        raise HTTPException(403, "Films need a filmmaker account. Concerts can go to Live Concerts from any account.")
    if concert:
        category = ContentCategory.CONCERTS
    else:
        category = req.category or ContentCategory.NEW_RELEASES
        if category.name in LIVE_CATEGORIES:
            raise HTTPException(400, "Pick a film category, or publish this to Live Concerts.")

    if req.songs is not None and not concert:
        raise HTTPException(400, "Only a concert can be published as a set of songs.")
    rent = req.rent_credits
    if rent is None:
        rent = settings.CREDITS_REPLAY if concert else settings.CREDITS_RENT_DEFAULT
    buy = req.buy_credits
    if concert and not req.is_free:
        if rent < settings.CREDITS_REPLAY:
            raise HTTPException(400, f"A recorded show is at least {settings.CREDITS_REPLAY:,} credits "
                                     f"(${settings.CREDITS_REPLAY / settings.CREDITS_PER_DOLLAR:.0f}), or make it free")
        buy = max(buy, rent)      # keeping it never costs less than renting it
    base, token = mazzy_base(req.url)
    videos = await _fetch_videos(base, token)
    if req.songs is not None:
        by_index = {i: (name, size) for i, name, size in videos}
        if not req.songs or len({s.index for s in req.songs}) != len(req.songs) or any(s.index not in by_index for s in req.songs):
            raise HTTPException(400, "The songs in that BazzyBox link have changed. Publish again from BazzyBox.")
        for s in req.songs:
            _check(*by_index[s.index])
    else:
        index, name, size = videos[0]
        _check(name, size)
    fm = await _profile(db, me)
    performer = (req.performer_name.strip() or me.display_name or "") if concert else None
    t = Title(
        id=str(uuid.uuid4()), filmmaker_id=fm.id, title=req.title.strip(), slug=_slug(req.title),
        synopsis=req.synopsis.strip(), category=category, tags=["from-bazzybox"],
        year=req.show_date.year if req.show_date else None,
        # Dates and sorts the show on Bazzy Live. Noon in New York, so the day is right across the US.
        starts_at=datetime.combine(req.show_date, time(17), timezone.utc) if concert and req.show_date else None,
        performer_name=performer or None, venue=(req.venue.strip() or None) if concert else None,
        rent_credits=rent, buy_credits=buy, is_free=req.is_free,
        status=ContentStatus.PENDING,
    )
    db.add(t)
    if req.songs is None:
        t.import_source, t.import_state = _source(base, token, index, name), COPYING
    else:
        t.track_count = len(req.songs)
        for n, song in enumerate(req.songs, 1):
            name = by_index[song.index][0]
            title = song.title.strip() or song_title(name)
            db.add(Title(
                id=str(uuid.uuid4()), filmmaker_id=fm.id, collection_id=t.id, track_no=n,
                title=title, slug=_slug(f"{title} {t.performer_name or ''}"), category=category, tags=["from-bazzybox"],
                year=t.year, starts_at=t.starts_at, performer_name=t.performer_name, venue=t.venue,
                rent_credits=t.rent_credits, buy_credits=t.buy_credits,
                is_free=t.is_free or (n == 1 and req.first_song_free),
                status=ContentStatus.PENDING, import_source=_source(base, token, song.index, name), import_state=COPYING,
            ))
    await db.commit()
    box_import.start(t.id)
    return {"title_id": t.id, "slug": t.slug, "status": "importing",
            "destination": req.destination, "category": category.value}


@router.post("/{title_id}/import/retry")
async def retry_import(title_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Carry on with a copy that stopped: the video, or the songs of a show that didn't make it."""
    t = await db.get(Title, title_id)
    fm = me.filmmaker_profile
    if not t or (me.role != "admin" and (not fm or fm.id != t.filmmaker_id)):
        raise HTTPException(404, "Title not found")
    res = await db.execute(
        update(Title).where(or_(Title.id == title_id, Title.collection_id == title_id),
                            Title.import_state == STOPPED).values(import_state=COPYING))
    await db.commit()
    if res.rowcount:
        box_import.start(title_id)
    return {"restarted": res.rowcount or 0}
