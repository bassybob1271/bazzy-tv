"""Bring your catalog: an artist drops in the folders their music already lives in and gets draft releases back.

Each file comes up in pieces (Cloudflare refuses a request over 100 MB, and a master is often bigger), then becomes a
song: the file's own tags, or its folder and name, say which release it belongs to and fill in codes and credits.
Everything lands as a draft. Running the same folder again skips what's already here, so a stopped import can just be repeated.
"""
from __future__ import annotations

import asyncio
import os
import re
import time
import uuid
from pathlib import Path
from typing import Literal, Optional

import structlog
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.music import (AUDIO_EXT, MAX_AUDIO_BYTES, MAX_IMAGE_BYTES, CreditIn, _audio_type, _may_release, _own_release, _resolve_credits,
                                  _store, _title_from, _tmpdir, _voice_memo_to_m4a, release_out, track_out)
from app.core.config import settings
from app.core.security import get_current_user
from app.db.database import get_db
from app.models.models import MusicArtist, MusicLabelRelease, MusicRelease, MusicTrack, User
from app.services import labels, song_tags
from app.services.listening_copies import make_copies
from app.services.song_tags import norm

log = structlog.get_logger()
router = APIRouter(prefix="/music", tags=["music"])

MAX_PIECE = 32 * 1024 * 1024
KEEP_HOURS = 24          # unfinished uploads
MAX_SONGS = 60           # a release, the same as adding songs by hand
UPLOAD_ID = r"^[a-f0-9]{32}$"
DISC = re.compile(r"^(?:cd|dis[ck])\s*[-_ ]?(\d{1,2})$", re.I)
PLAIN_FOLDERS = {"music", "downloads", "desktop", "documents", "masters", "master", "wav", "wavs", "mp3", "mp3s", "flac", "audio", "songs", "tracks", "final", "finals", "bounces", "mixes"}


def _part(me: User, upload_id: str) -> Path:
    return Path(_tmpdir()) / f"catalog-{me.id}-{upload_id}.part"


def _sweep():
    for p in Path(_tmpdir()).glob("catalog-*.part"):
        try:
            if time.time() - p.stat().st_mtime > KEEP_HOURS * 3600:
                p.unlink()
        except OSError:
            pass


@router.put("/catalog/uploads/{upload_id}")
async def upload_piece(upload_id: str, request: Request, offset: int = Query(..., ge=0),
                       me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Add the next piece of a file. Answers with how much has arrived, so a dropped connection picks up from there."""
    if not re.match(UPLOAD_ID, upload_id):
        raise HTTPException(400, "Bad upload id")
    await _may_release(db, me)
    path = _part(me, upload_id)
    if offset == 0 and not path.exists():
        _sweep()
    have = path.stat().st_size if path.exists() else 0
    if offset != have:
        return {"received": have}
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_PIECE:
            raise HTTPException(413, "Send the file in smaller pieces.")
    if have + len(body) > MAX_AUDIO_BYTES:
        path.unlink(missing_ok=True)
        raise HTTPException(413, f"That file is over {MAX_AUDIO_BYTES // (1024 * 1024)} MB.")
    if (path.stat().st_size if path.exists() else 0) != have:      # the same piece arrived twice at once
        return {"received": path.stat().st_size}
    with open(path, "ab") as f:
        f.write(body)
    return {"received": have + len(body)}


class SongIn(BaseModel):
    upload_id: str = Field(..., pattern=UPLOAD_ID)
    name: str = Field(..., min_length=1, max_length=400)          # "02 - Night Drive.wav"
    folder: str = Field("", max_length=1000)                      # "Albums/Midnight Parade/CD 1"
    size: int = Field(..., gt=0)
    release: str = Field("", max_length=300)                      # a title the artist typed for this folder; wins over the tags
    kind: Literal["auto", "single"] = "auto"                      # single: every song here is its own release
    rights: bool = False


def place(folder: str) -> tuple[str, Optional[int]]:
    """The release title and disc number a folder path suggests: 'Albums/Midnight Parade/CD 1' → ('Midnight Parade', 1)."""
    parts = [p.strip() for p in re.split(r"[\\/]", folder) if p.strip() and p.strip() not in (".", "..")]
    disc = None
    while parts:
        if m := DISC.match(parts[-1]):
            disc = disc or int(m.group(1))
        elif norm(parts[-1]) not in PLAIN_FOLDERS:
            return re.sub(r"^\s*(?:19|20)\d{2}\s*[-_.]\s*", "", parts[-1])[:300] or parts[-1][:300], disc
        parts.pop()
    return "", disc


def _kind(songs: int) -> str:
    return "single" if songs <= 1 else "ep" if songs <= 6 else "album"


def _same_song(t: MusicTrack, title: str, seconds: Optional[int], isrc: Optional[str]) -> bool:
    if isrc and t.isrc:
        return isrc == t.isrc
    return norm(t.title) == norm(title) and (t.duration_sec is None or seconds is None or abs(t.duration_sec - seconds) <= 1)


def fill_song(t: MusicTrack, tags: dict):
    """Codes, copyright and credits from the file, only where the song has none."""
    t.isrc = t.isrc or tags.get("isrc")
    t.p_line = t.p_line or tags.get("p_line")
    t.c_line = t.c_line or tags.get("c_line")
    t.explicit = bool(t.explicit or tags.get("explicit"))
    t.credits = _merge(t.credits or [], tags.get("credits", []))


def fill_release(r: MusicRelease, tags: dict):
    r.label = r.label or tags.get("label")
    r.upc = r.upc or tags.get("upc")
    # Without a date, releasing would stamp an old album with today's. Only a year known: January 1, which the artist can change.
    r.release_date = r.release_date or tags.get("date") or (f"{tags['year']}-01-01" if tags.get("year") else None)


def _merge(had: list[dict], more: list[dict]) -> list[dict]:
    """Add credits that aren't there yet. The same person in the same role gains the email or link it was missing."""
    out = [dict(c) for c in had]
    at = {(norm(c.get("name")), (c.get("role") or "").lower()): c for c in out}
    for c in more:
        key = (norm(c["name"]), c["role"].lower())
        if key in at:
            if not at[key].get("email") and not at[key].get("user_id"):
                at[key].update({k: c[k] for k in ("email", "user_id") if c.get(k)})
        elif len(out) < 80:
            at[key] = dict(c)
            out.append(at[key])
    return out


@router.post("/catalog/songs", status_code=201)
async def add_song(req: SongIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Turn an uploaded file into a song on the draft release it belongs to, making the release if needed."""
    a = await _may_release(db, me)
    if not req.rights:
        raise HTTPException(400, "Confirm that you own these recordings or have permission to release them.")
    part = _part(me, req.upload_id)
    if not part.exists() or part.stat().st_size != req.size:
        raise HTTPException(409, "That file didn't finish uploading. Try it again.")
    ext = os.path.splitext(req.name)[1].lower()
    src = part.with_name(f"{part.stem}-{uuid.uuid4().hex[:6]}{ext or '.bin'}")
    part.rename(src)
    try:
        if ext not in AUDIO_EXT | {".qta"}:
            raise HTTPException(400, "That isn't a song file Bazzy can read.")
        if ext == ".qta":
            src, ext = await asyncio.to_thread(_voice_memo_to_m4a, src), ".m4a"
        return await _add(db, a, req, src, ext)
    finally:
        src.unlink(missing_ok=True)


async def _add(db: AsyncSession, a: MusicArtist, req: SongIn, src: Path, ext: str) -> dict:
    info = await asyncio.to_thread(song_tags.probe, src)
    if not info["audio"]:
        raise HTTPException(400, "Bazzy couldn't read that file as a song.")
    tags = song_tags.read(info["tags"])
    folder_title, folder_disc = place(req.folder)
    title = (tags.get("title") or _title_from(req.name))[:300]
    single = req.kind == "single"
    album = title if single else (req.release.strip() or tags.get("album") or folder_title or title)[:300]

    rows = (await db.execute(select(MusicRelease).where(MusicRelease.artist_id == a.id).order_by(MusicRelease.created_at))).scalars().all()
    same = [r for r in rows if norm(r.title) == norm(album)]
    # A label fills its own drafts and never the artist's; the artist never adds to a draft the label is putting together.
    owned = dict((await db.execute(select(MusicLabelRelease.release_id, MusicLabelRelease.label_id).where(
        MusicLabelRelease.release_id.in_([r.id for r in same])))).all()) if same else {}
    mine = labels.acting_label.get()
    same = [r for r in same if owned.get(r.id) == mine or r.status == "published"]
    number = tags.get("track") or (int(m.group(1)) if (m := re.match(r"^\s*(\d{1,2})\s*[-_.) ]", req.name)) else None)
    order = ((tags.get("disc") or folder_disc or 1) * 1000 + number) if number else None

    def answer(r: MusicRelease, t: MusicTrack, status: str) -> dict:
        by = tags.get("album_artist") or tags.get("artist") or ""
        other = by if by and norm(a.name) not in norm(by) and norm(by) not in norm(a.name) else None
        return {"status": status, "release_id": r.id, "release_title": r.title, "track_id": t.id, "title": t.title, "order": order,
                "has_artwork": bool(r.artwork_key), "draft": r.status != "published", "tagged_artist": other}

    for r in same:
        for t in r.tracks:
            if _same_song(t, title, info["duration"], tags.get("isrc")):
                return answer(r, t, "already_here")
    # Only ever add to a draft: a song must not appear on a release fans can already see.
    r = None if single else next((r for r in same if r.status == "draft" and owned.get(r.id) == mine and len(r.tracks) < MAX_SONGS), None)
    if r is None:
        r = MusicRelease(id=str(uuid.uuid4()), artist_id=a.id, title=album, kind="single", status="draft", source="catalog")
        db.add(r)
        await db.flush()
        await labels.claim(db, r)
        count = 0
    else:
        count = len(r.tracks)
    fill_release(r, tags)
    t = MusicTrack(id=str(uuid.uuid4()), release_id=r.id, artist_id=a.id, position=count, title=title, play_credits=settings.MUSIC_PLAY_CREDITS,
                   buy_credits=settings.MUSIC_BUY_CREDITS, audio_type=_audio_type(ext), duration_sec=info["duration"],
                   credits=[{"name": a.name, "role": "Primary artist"}])
    fill_song(t, tags)
    if r.source == "catalog":
        r.kind = _kind(count + 1)
    t.audio_key = await asyncio.to_thread(_store, src, f"music/{a.id}/{r.id}/{uuid.uuid4().hex[:12]}{ext}")
    await make_copies(t, src)   # if it fails, the first play tries again
    if info["cover"] and not r.artwork_key:
        art = src.with_suffix(".cover.jpg")
        try:
            if await asyncio.to_thread(song_tags.cover_from, src, art) and art.stat().st_size <= MAX_IMAGE_BYTES:
                r.artwork_key = await asyncio.to_thread(_store, art, f"music/{a.id}/{r.id}/artwork-{uuid.uuid4().hex[:8]}.jpg")
        finally:
            art.unlink(missing_ok=True)
    db.add(t)
    await labels.stamp(db, [t])
    await db.commit()
    log.info("music.catalog_song", artist=a.id, release=r.id, track=t.id, rights_confirmed=True)
    return answer(r, t, "added")


class ReleaseCreditsIn(BaseModel):
    credits: list[CreditIn] = Field(default_factory=list, max_length=60)
    p_line: str = Field("", max_length=300)
    c_line: str = Field("", max_length=300)
    master_owner: str = Field("", max_length=200)


@router.post("/releases/{release_id}/credits")
async def credit_release(release_id: str, req: ReleaseCreditsIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Put the same people on every song of a release. Adds to each song's credits and fills blank copyright and master
    owner; nothing already filled in changes. Publishing shares and splits stay song by song, because they are money."""
    a, r = await _own_release(db, me, release_id)
    people = await _resolve_credits(db, req.credits)
    strip = lambda s: re.sub(r"^\s*[℗©]\s*", "", s).strip()  # noqa: E731
    for t in r.tracks:
        t.credits = _merge(t.credits or [], people)
        t.p_line = t.p_line or strip(req.p_line) or None
        t.c_line = t.c_line or strip(req.c_line) or None
        if req.master_owner.strip() and not (t.master or {}).get("owner"):
            t.master = {"owner": req.master_owner.strip(), "percent": 50}
    await db.commit()
    return release_out(r, [track_out(t, owner=True) for t in r.tracks])
