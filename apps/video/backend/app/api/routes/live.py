"""Bazzy Live — livestream routes, on the shared Bazzy TV backend.

A show is a Title with a live_state. Tickets go through the same purchase as a film rental, so they
come out of the one Bazzy wallet and pay the artist the same creator share; if the band has a split
sheet for the show (app "live", source_ref = the show's id), the share is divided across everyone on it.

How a show reaches viewers:

  ATEM switcher ──RTMP──▶ MediaMTX ──HLS──▶ hls.js in the browser
   (artist's venue)       (mediamtx container)   (/hls/live/<playback_id>/index.m3u8)

* The artist schedules a show here and gets an RTMP server URL + stream key,
  which go into ATEM Software Control → Output → Live Stream (or they import
  the generated Streaming.xml).
* MediaMTX asks /live/ingest/auth before every publish and every read:
  publishing needs the show's stream key, watching needs a playback pass
  from /live/{id}/playback (only issued to ticket holders).
* MediaMTX calls /live/ingest/hook when the feed starts and stops, which
  flips the show between scheduled → on_air → ended.
"""
import asyncio
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Optional
from urllib.parse import parse_qs
from xml.sax.saxutils import escape
import re
import secrets
import time
import uuid

import structlog
from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import FileResponse, RedirectResponse
from jose import jwt, JWTError
from pydantic import BaseModel, Field
from sqlalchemy import select, desc
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.security import get_creator_user, get_current_user, get_optional_user
from app.db.database import get_db
from app.models.models import (
    LIVE_CATEGORIES, Title, User, ContentCategory, ContentStatus, LiveState, AccessType, FilmmakerProfile, ContentAccess,
    CreditTransaction,
)
from app.api.routes.titles import TitleOut
from app.services.discovery_service import DiscoveryService
from app.services.credit_service import CreditService
from app.services.box_import import with_songs
from app.services import live_cdn, replay_service, storage

router = APIRouter(prefix="/live", tags=["live"])
logger = structlog.get_logger()
credits_svc = CreditService()

PASS_TYPE = "playback"


def new_playback_id() -> str:
    return secrets.token_hex(8)


def new_stream_key() -> str:
    return secrets.token_urlsafe(24)


def ingest_info(t: Title) -> dict:
    """What the artist types into ATEM Software Control or OBS."""
    return {
        "server_url": settings.INGEST_RTMP_URL,
        "other_servers": [u.strip() for u in settings.INGEST_RTMP_ALT_URLS.split(",") if u.strip()],
        "public_server": settings.INGEST_RTMP_PUBLIC_URL or None,
        # MediaMTX reads "<path>?key=<secret>": the path is public, the key isn't
        "stream_key": f"{t.playback_id}?key={t.stream_key}",
        "playback_id": t.playback_id,
        "srt": _srt_info(t),
    }


def _srt_info(t: Title) -> Optional[dict]:
    """SRT for encoders on shaky internet (YoloBox, OBS): the same show, the same key, sturdier delivery."""
    base = (settings.INGEST_SRT_URL or "").strip().rstrip("/")
    if not base or not t.stream_key:
        return None
    from urllib.parse import urlparse as _up
    u = _up(base)
    streamid = f"publish:live/{t.playback_id}:bazzy:{t.stream_key}"
    lat = max(120, int(settings.INGEST_SRT_LATENCY_MS))
    return {"host": u.hostname, "port": u.port or 8890, "streamid": streamid, "latency_ms": lat,
            # For apps that take one address (OBS, ffmpeg); latency there is in microseconds
            "url": f"srt://{u.hostname}:{u.port or 8890}?streamid={streamid}&latency={lat * 1000}&pkt_size=1316"}


def _owned_show(t: Optional[Title], user: User) -> Title:
    if not t:
        raise HTTPException(404, "Livestream not found")
    is_admin = user.role == "admin"
    fm = user.filmmaker_profile
    if not is_admin and (not fm or t.filmmaker_id != fm.id):
        raise HTTPException(404, "Livestream not found")
    return t


# ── Artist: schedule + ATEM setup ─────────────────────────────────────────────

async def _artist_profile(db: AsyncSession, user: User) -> FilmmakerProfile:
    """Any member can put on a show. Their first show gives them a creator profile (earnings,
    splits, payouts) without film-upload rights on Bazzy TV."""
    if user.filmmaker_profile:
        return user.filmmaker_profile
    fm = FilmmakerProfile(id=str(uuid.uuid4()), user_id=user.id)
    db.add(fm)
    await db.flush()
    return fm


@router.get("/home-rails")
async def live_home_rails(db: AsyncSession = Depends(get_db)):
    """Bazzy Live's home page: the poster slider (on air first, then soonest) and past shows."""
    rails = await DiscoveryService().get_live_rails(db)
    return {k: [TitleOut.model_validate(t).model_dump() for t in v] for k, v in rails.items()}


def _check_show_type(category: ContentCategory) -> None:
    if category.name not in ("CONCERTS", "ALBUM_RELEASES", "LISTENING", "SCREENINGS", "SOUND_BATHS"):
        raise HTTPException(400, "Pick a show type: concert, album release, listening, screening or sound bath")


def _check_ticket(credits: int) -> int:
    """A paid show's ticket has a floor; a show can always be free instead."""
    if credits < settings.CREDITS_TICKET_MIN:
        raise HTTPException(400, f"A ticket is at least {settings.CREDITS_TICKET_MIN:,} credits "
                                 f"(${settings.CREDITS_TICKET_MIN / settings.CREDITS_PER_DOLLAR:.0f}), or make the show free")
    return credits


class LivestreamCreate(BaseModel):
    title: str
    synopsis: str = ""
    category: ContentCategory = ContentCategory.CONCERTS
    performer_name: Optional[str] = None
    venue: Optional[str] = None
    starts_at: datetime
    rent_credits: int = settings.CREDITS_TICKET_DEFAULT  # ticket
    buy_credits: int = 800                                # keep the replay
    is_free: bool = False
    poster_url: Optional[str] = None


@router.post("/", status_code=201)
async def schedule_livestream(
    req: LivestreamCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    _check_show_type(req.category)
    ticket = 0 if req.is_free else _check_ticket(req.rent_credits)
    fm = await _artist_profile(db, current_user)
    base = "".join(c if c.isalnum() else "-" for c in req.title.lower()).strip("-")[:90]
    t = Title(
        id=str(uuid.uuid4()),
        filmmaker_id=fm.id if fm else None,
        title=req.title,
        slug=f"{base}-{uuid.uuid4().hex[:6]}",
        synopsis=req.synopsis,
        category=req.category,
        performer_name=req.performer_name or current_user.display_name,
        venue=req.venue,
        starts_at=req.starts_at,
        year=req.starts_at.year,
        rent_credits=ticket,
        buy_credits=0 if req.is_free else max(req.buy_credits, ticket),   # keeping it never costs less than a ticket
        is_free=req.is_free,
        poster_url=req.poster_url,
        drm_enabled=False,
        live_state=LiveState.SCHEDULED,
        playback_id=new_playback_id(),
        stream_key=new_stream_key(),
        # Listed once an admin approves it, same as Bazzy Video uploads
        status=ContentStatus.REVIEW,
    )
    db.add(t)
    await db.commit()
    # title_id is also the show id for its split sheet (Splits → a live show → this id).
    return {"title_id": t.id, "slug": t.slug, "status": "review", "ingest": ingest_info(t)}


class GoLiveNow(BaseModel):
    title: Optional[str] = None
    is_free: bool = True
    rent_credits: int = settings.CREDITS_TICKET_DEFAULT


async def _trusted_creator(db: AsyncSession, user: User, fm: FilmmakerProfile) -> bool:
    """Admins, and creators who already had a show approved, can go live without waiting for review."""
    if str(getattr(user.role, "value", user.role)) == "admin":
        return True
    approved = (await db.execute(
        select(Title.id).where(Title.filmmaker_id == fm.id, Title.live_state.is_not(None),
                               Title.status == ContentStatus.LIVE).limit(1)
    )).scalar_one_or_none()
    return approved is not None


@router.post("/now", status_code=201)
async def go_live_now(
    req: GoLiveNow,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Instant stream: a show that starts now, with its server and key ready for OBS or the ATEM.
    Trusted creators are listed straight away (it shows as LIVE NOW the moment the feed arrives);
    anyone else's goes to review like a scheduled show."""
    ticket = 0 if req.is_free else _check_ticket(req.rent_credits)
    fm = await _artist_profile(db, current_user)
    name = current_user.display_name or "Bazzy Live"
    title = (req.title or "").strip() or f"{name} — live now"
    now = datetime.now(timezone.utc)
    base = "".join(c if c.isalnum() else "-" for c in title.lower()).strip("-")[:90]
    trusted = await _trusted_creator(db, current_user, fm)
    t = Title(
        id=str(uuid.uuid4()),
        filmmaker_id=fm.id,
        title=title[:200],
        slug=f"{base}-{uuid.uuid4().hex[:6]}",
        synopsis="",
        category=ContentCategory.CONCERTS,
        performer_name=name,
        starts_at=now,
        year=now.year,
        rent_credits=ticket,
        buy_credits=0 if req.is_free else max(800, ticket),
        is_free=req.is_free,
        drm_enabled=False,
        live_state=LiveState.SCHEDULED,
        playback_id=new_playback_id(),
        stream_key=new_stream_key(),
        status=ContentStatus.LIVE if trusted else ContentStatus.REVIEW,
    )
    db.add(t)
    await db.commit()
    return {"title_id": t.id, "slug": t.slug, "status": "live" if trusted else "review", "ingest": ingest_info(t)}


@router.get("/mine")
async def my_livestreams(
    current_user: User = Depends(get_creator_user),
    db: AsyncSession = Depends(get_db),
):
    fm = current_user.filmmaker_profile
    if not fm:
        return []
    rows = (await db.execute(
        # Deleted shows (taken down) drop out of the dashboard too: deleting is final for the artist.
        select(Title).where(Title.filmmaker_id == fm.id, Title.standalone(), Title.status != ContentStatus.TAKEDOWN)
        .order_by(desc(Title.starts_at))
    )).scalars().all()
    return [
        {
            "id": t.id, "slug": t.slug, "title": t.title, "status": t.status,
            "live_state": t.live_state, "starts_at": t.starts_at,
            "performer_name": t.performer_name, "venue": t.venue,
            "synopsis": t.synopsis, "category": t.category, "poster_url": t.poster_url, "is_free": t.is_free,
            "rent_credits": t.rent_credits, "view_count": t.view_count,
            "on_slider": bool(t.on_slider),
            "preroll_on": bool(t.preroll_on), "preroll_message": t.preroll_message, "postroll_message": t.postroll_message,
            "ingest": ingest_info(t) if t.playback_id else None,
        }
        for t in rows
    ]


class LivestreamEdit(BaseModel):
    """Only what's sent changes."""
    title: Optional[str] = Field(None, min_length=1, max_length=200)
    synopsis: Optional[str] = Field(None, max_length=5000)
    category: Optional[ContentCategory] = None
    performer_name: Optional[str] = Field(None, max_length=200)
    venue: Optional[str] = Field(None, max_length=200)
    starts_at: Optional[datetime] = None
    rent_credits: Optional[int] = Field(None, ge=0, le=100_000)
    is_free: Optional[bool] = None


@router.patch("/{title_id}")
async def edit_livestream(
    title_id: str,
    req: LivestreamEdit,
    current_user: User = Depends(get_creator_user),
    db: AsyncSession = Depends(get_db),
):
    """Change a show's details. Its link, stream key and tickets stay as they are; a new ticket price
    applies to tickets sold from now on. The start time can only move before the show has started."""
    t = _owned_show((await db.execute(select(Title).where(Title.id == title_id))).scalar_one_or_none(), current_user)
    if not t.live_state:
        raise HTTPException(404, "Livestream not found")
    if req.title is not None:
        if not req.title.strip():
            raise HTTPException(400, "The show needs a title")
        t.title = req.title.strip()
    if req.category is not None:
        _check_show_type(req.category)
        t.category = req.category
    if req.starts_at is not None:
        if t.live_state != LiveState.SCHEDULED:
            raise HTTPException(409, "This show has already started, so its start time can't change")
        t.starts_at = req.starts_at
        t.year = req.starts_at.year
    if req.is_free is True and not t.is_free:
        if (await db.execute(select(CreditTransaction.id).where(CreditTransaction.title_id == t.id).limit(1))).scalar_one_or_none():
            raise HTTPException(409, "Tickets have been sold for this show, so it can't become free")
        t.is_free, t.rent_credits, t.buy_credits = True, 0, 0
    elif req.is_free is False and t.is_free:
        # People who already joined while it was free keep their access.
        price = _check_ticket(req.rent_credits if req.rent_credits is not None else settings.CREDITS_TICKET_DEFAULT)
        t.is_free, t.rent_credits, t.buy_credits = False, price, max(t.buy_credits or 0, price)
    # The form sends the price back with every edit, so an older show's lower price is left alone unless it changes.
    if req.rent_credits is not None and not t.is_free and req.rent_credits != t.rent_credits:
        t.rent_credits = _check_ticket(req.rent_credits)
        t.buy_credits = max(t.buy_credits or 0, t.rent_credits)
    for f in ("synopsis", "performer_name", "venue"):
        v = getattr(req, f)
        if v is not None:
            setattr(t, f, v.strip())
    await db.commit()
    return {"title_id": t.id, "slug": t.slug}


# ── Posters uploaded by the artist ────────────────────────────────────────────

MAX_POSTER_BYTES = 15 * 1024 * 1024
_POSTER_FILE = re.compile(r"^[0-9a-f]{16}\.(jpg|png|webp)$")


def _image_ext(head: bytes) -> Optional[str]:
    """What the file really is, whatever it's called."""
    if head.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp"
    return None


def _poster_path(title_id: str, name: str) -> Path:
    return Path(settings.UPLOAD_DIR) / "posters" / title_id / name


@router.post("/{title_id}/poster")
async def upload_poster(
    title_id: str,
    file: UploadFile = File(...),
    current_user: User = Depends(get_creator_user),
    db: AsyncSession = Depends(get_db),
):
    """The show's photo. Each upload gets its own address, so browsers never show an old one."""
    t = _owned_show((await db.execute(select(Title).where(Title.id == title_id))).scalar_one_or_none(), current_user)
    if not t.live_state and t.category.name not in LIVE_CATEGORIES:   # shows published from BazzyBox have photos too
        raise HTTPException(404, "Livestream not found")
    data = await file.read(MAX_POSTER_BYTES + 1)
    if len(data) > MAX_POSTER_BYTES:
        raise HTTPException(413, "That photo is over 15 MB. Pick a smaller one.")
    ext = _image_ext(data[:16])
    if not ext:
        raise HTTPException(400, "Use a JPG, PNG or WebP photo")
    name = f"{secrets.token_hex(8)}.{ext}"
    path = _poster_path(t.id, name)
    path.parent.mkdir(parents=True, exist_ok=True)
    await asyncio.to_thread(path.write_bytes, data)
    if storage.b2_configured():   # a second copy, off the Mac
        try:
            await asyncio.to_thread(storage.upload_file, path, f"posters/{t.id}/{name}", "public, max-age=31536000")
        except Exception as e:
            logger.warning("poster.b2_upload_failed", title_id=t.id, err=str(e))
    t.poster_url = f"/api/v1/live/posters/{t.id}/{name}"
    await db.commit()
    return {"poster_url": t.poster_url}


@router.get("/posters/{title_id}/{name}", include_in_schema=False)
async def poster_file(title_id: str, name: str):
    if not _POSTER_FILE.match(name) or not re.fullmatch(r"[A-Za-z0-9-]{1,64}", title_id):
        raise HTTPException(404, "Not found")
    path = _poster_path(title_id, name)
    if path.is_file():
        media = {"jpg": "image/jpeg", "png": "image/png", "webp": "image/webp"}[name.rsplit(".", 1)[1]]
        return FileResponse(path, media_type=media, headers={
            "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff"})
    if storage.b2_configured():
        return RedirectResponse(storage.presigned_get(f"posters/{title_id}/{name}", 3600), headers={"Cache-Control": "no-store"})
    raise HTTPException(404, "Not found")


@router.post("/{title_id}/rotate-key")
async def rotate_stream_key(
    title_id: str,
    current_user: User = Depends(get_creator_user),
    db: AsyncSession = Depends(get_db),
):
    """New stream key, e.g. if the old one was shared by mistake."""
    t = _owned_show((await db.execute(select(Title).where(Title.id == title_id))).scalar_one_or_none(), current_user)
    t.stream_key = new_stream_key()
    await db.commit()
    return {"ingest": ingest_info(t)}


@router.post("/{title_id}/join")
async def join_live(
    title_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Join a show that's already on air, for the price of its ticket. Same access, including the replay."""
    t = (await db.execute(
        select(Title).where(Title.id == title_id, Title.status == ContentStatus.LIVE)
    )).scalar_one_or_none()
    if not t:
        raise HTTPException(404, "Livestream not found")
    if t.live_state != LiveState.ON_AIR:
        raise HTTPException(409, "This show isn't on air right now")
    charged, grant = await credits_svc.purchase_access(
        db, current_user.id, title_id, AccessType.RENT,
        cost=t.join_credits, label="Joined live",
    )
    return {"status": "joined", "charged": charged, "credits": t.join_credits if charged else 0,
            "expires_at": grant.expires_at}


@router.post("/{title_id}/end")
async def end_livestream(
    title_id: str,
    current_user: User = Depends(get_creator_user),
    db: AsyncSession = Depends(get_db),
):
    """Mark the show finished: it moves to Previous Livestreams, and its recording becomes the
    replay on the show's page as soon as the feed stops (replay_service)."""
    t = _owned_show((await db.execute(select(Title).where(Title.id == title_id))).scalar_one_or_none(), current_user)
    already = t.live_state == LiveState.ENDED
    t.live_state = LiveState.ENDED
    if not already:
        t.ended_at = datetime.now(timezone.utc)
    if not t.hls_manifest_url:
        t.replay_state = "waiting"
    await db.commit()
    if not t.hls_manifest_url:
        replay_service.start(t.id)
    return {"live_state": t.live_state, "replay_state": t.replay_state}


@router.post("/{title_id}/replay")
async def rebuild_replay(
    title_id: str,
    current_user: User = Depends(get_creator_user),
    db: AsyncSession = Depends(get_db),
):
    """Make (or remake) an ended show's replay from its recording."""
    t = _owned_show((await db.execute(select(Title).where(Title.id == title_id))).scalar_one_or_none(), current_user)
    if t.live_state != LiveState.ENDED:
        raise HTTPException(409, "End the show first")
    t.replay_state = "waiting"
    await db.commit()
    replay_service.start(t.id)
    return {"replay_state": t.replay_state}


def _replay_url(t: Title, user: User) -> Optional[str]:
    """Where the player fetches an ended show's replay (relative to the API's /api/v1 when local)."""
    url = t.hls_manifest_url
    if not url:
        return None
    if url.startswith(("http://", "https://")):
        return url
    from app.api.routes.stream import _stream_token
    tok = _stream_token(t.id, user.id)
    if replay_service.is_local(url):
        return f"/api/v1/live/{t.id}/replay/master.m3u8?t={tok}"
    return f"/api/v1/stream/{t.id}/master.m3u8?t={tok}"


_REPLAY_FILE = re.compile(r"^(master\.m3u8|seg\d{5}\.ts)$")


@router.get("/{title_id}/replay/{name}", include_in_schema=False)
async def replay_file(title_id: str, name: str, t: str = Query(...)):
    """A replay built on this Mac: the playlist (segment lines carry the same stream token) and its segments."""
    try:
        claims = jwt.decode(t, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
    except JWTError:
        raise HTTPException(401, "Playback link expired — press play again")
    if claims.get("typ") != "stream" or claims.get("tid") != title_id:
        raise HTTPException(403, "Invalid playback link")
    if not _REPLAY_FILE.match(name) or not re.fullmatch(r"[A-Za-z0-9-]{1,64}", title_id):
        raise HTTPException(404, "Not found")
    f = replay_service.replay_dir(title_id) / name
    if not f.is_file():
        raise HTTPException(404, "Replay not found")
    if name.endswith(".m3u8"):
        lines = [(ln if not ln.strip() or ln.startswith("#") else f"{ln.strip()}?t={t}") for ln in f.read_text().splitlines()]
        return Response("\n".join(lines) + "\n", media_type="application/vnd.apple.mpegurl",
                        headers={"Cache-Control": "private, no-store"})
    return FileResponse(f, media_type="video/mp2t", headers={"Cache-Control": "private, max-age=86400"})


@router.post("/{title_id}/remove")
async def remove_livestream(
    title_id: str,
    current_user: User = Depends(get_creator_user),
    db: AsyncSession = Depends(get_db),
):
    """Take a show off the site (slider, listings, Previous Shows). Hidden, not deleted: Restore brings it back.
    Ticket holders keep their access, so a show with tickets sold is only hidden after it has ended."""
    t = _owned_show((await db.execute(select(Title).where(Title.id == title_id))).scalar_one_or_none(), current_user)
    if t.live_state == LiveState.ON_AIR:
        raise HTTPException(409, "This show is on air. End it first.")
    if t.live_state == LiveState.SCHEDULED and t.rent_credits and (await db.execute(
        select(ContentAccess.id).where(ContentAccess.title_id == t.id).limit(1)
    )).scalar_one_or_none():
        raise HTTPException(409, "Tickets have been sold for this show. Refund them before removing it.")
    t.status = ContentStatus.TAKEDOWN
    await with_songs(db, t.id, ContentStatus.TAKEDOWN)
    await db.commit()
    return {"status": t.status}


class SliderReq(BaseModel):
    on: bool


@router.post("/{title_id}/slider")
async def set_on_slider(
    title_id: str,
    req: SliderReq,
    current_user: User = Depends(get_creator_user),
    db: AsyncSession = Depends(get_db),
):
    """Add a show to Live's home slider (promo), or take it off. Once any show is on the slider,
    only promoted shows (and whatever is on air) appear there."""
    t = _owned_show((await db.execute(select(Title).where(Title.id == title_id))).scalar_one_or_none(), current_user)
    t.on_slider = req.on
    await db.commit()
    return {"on_slider": t.on_slider}


class PrerollReq(BaseModel):
    on: bool
    message: Optional[str] = Field(None, max_length=120)
    starts_at: Optional[datetime] = None          # the countdown counts to this (moves the show's start time)
    postroll_message: Optional[str] = Field(None, max_length=120)


@router.post("/{title_id}/preroll")
async def set_preroll(
    title_id: str,
    req: PrerollReq,
    current_user: User = Depends(get_creator_user),
    db: AsyncSession = Depends(get_db),
):
    """Run (or stop) the pre-roll on Bazzy Live's player: the colour bars, the message and a countdown to
    the show time. Viewers see it instead of the stage feed until the countdown reaches zero (then the
    show plays by itself if it's on air) or the engineer stops it."""
    t = _owned_show((await db.execute(select(Title).where(Title.id == title_id))).scalar_one_or_none(), current_user)
    if not t.live_state:
        raise HTTPException(404, "Livestream not found")
    if req.message is not None:
        t.preroll_message = req.message.strip() or None
    if req.postroll_message is not None:
        t.postroll_message = req.postroll_message.strip() or None
    if req.starts_at is not None and t.live_state != LiveState.ENDED:
        t.starts_at = req.starts_at
    t.preroll_on = req.on and t.live_state != LiveState.ENDED
    await db.commit()
    return _roll(t)


@router.get("/showcase")
async def showcase(limit: int = Query(5, ge=1, le=12), db: AsyncSession = Depends(get_db)):
    """Public: a few Bazzy Live shows for the other Bazzy sites (the Live concerts bar on Bazzy TV).
    On air first, then coming up (soonest first), then replays (newest first). Only shows with a poster,
    so test shows stay out."""
    rows = (await db.execute(select(Title).where(
        Title.status == ContentStatus.LIVE, Title.live_state.is_not(None), Title.poster_url.is_not(None),
    ).order_by(desc(Title.starts_at)).limit(60))).scalars().all()
    now = datetime.utcnow()
    def naive(d): return d.replace(tzinfo=None) if d and d.tzinfo else d
    on_air = [t for t in rows if t.live_state == LiveState.ON_AIR]
    soon = sorted([t for t in rows if t.live_state == LiveState.SCHEDULED and t.starts_at
                   and naive(t.starts_at) > now - timedelta(hours=6)], key=lambda t: naive(t.starts_at))
    replays = [t for t in rows if t.live_state == LiveState.ENDED and t.replay_state == "ready"]
    base = settings.LIVE_SITE_URL.rstrip("/")
    return [{"id": t.id, "slug": t.slug, "title": t.title, "performer_name": t.performer_name, "venue": t.venue,
             "poster_url": t.poster_url, "starts_at": t.starts_at, "is_free": t.is_free,
             "live_state": t.live_state.value, "url": f"{base}/watch/{t.slug}",
             "preview_hls_url": t.preview_hls_url}
            for t in (on_air + soon + replays)[:limit]]


@router.get("/rolls")
async def running_prerolls(db: AsyncSession = Depends(get_db)):
    """Public: shows with a pre-roll running right now, so the home page and show pages can put the bars up
    even before the stream starts (nothing secret here: what viewers will see anyway)."""
    rows = (await db.execute(select(Title).where(
        Title.preroll_on.is_(True), Title.status == ContentStatus.LIVE, Title.live_state != LiveState.ENDED,
    ))).scalars().all()
    return [{"id": t.id, "slug": t.slug, "title": t.title, "performer_name": t.performer_name,
             "live_state": t.live_state.value if t.live_state else None, **_roll(t)["preroll"]} for t in rows]


def _roll(t: Title) -> dict:
    return {"preroll": {"on": bool(t.preroll_on), "message": t.preroll_message or "GET READY FOR BAZZY",
                        "starts_at": t.starts_at},
            "postroll": {"message": t.postroll_message or "THANKS FOR WATCHING"}}


@router.post("/{title_id}/restore")
async def restore_livestream(
    title_id: str,
    current_user: User = Depends(get_creator_user),
    db: AsyncSession = Depends(get_db),
):
    """Put a removed show back on the site."""
    t = _owned_show((await db.execute(select(Title).where(Title.id == title_id))).scalar_one_or_none(), current_user)
    if t.status != ContentStatus.TAKEDOWN:
        raise HTTPException(409, "This show isn't removed")
    # Back on the site for admins and trusted creators; anyone else's goes back to review,
    # so removing and restoring can't skip approval.
    fm = current_user.filmmaker_profile
    trusted = fm is not None and await _trusted_creator(db, current_user, fm)
    t.status = ContentStatus.LIVE if trusted else ContentStatus.REVIEW
    await with_songs(db, t.id, t.status)
    await db.commit()
    return {"status": t.status}


@router.get("/{title_id}/atem-streaming.xml")
async def atem_streaming_xml(
    title_id: str,
    current_user: User = Depends(get_creator_user),
    db: AsyncSession = Depends(get_db),
):
    """Streaming.xml for ATEM Software Control (Output → Live Stream → Platform →
    Load Streaming File). Adds "Bazzy Live" as a platform; the key is pasted
    separately so this file is safe to keep on a shared machine."""
    t = _owned_show((await db.execute(select(Title).where(Title.id == title_id))).scalar_one_or_none(), current_user)

    def config(res: str, fps: int, video_bps: int) -> str:
        return (f'          <config resolution="{res}" fps="{fps}">\n'
                f"            <bitrate>{video_bps}</bitrate>\n"
                f"            <audio-bitrate>256000</audio-bitrate>\n"
                f"            <keyframe-interval>2</keyframe-interval>\n"
                f"          </config>\n")

    profiles = [
        ("Streaming High",   9_000_000, 6_000_000),
        ("Streaming Medium", 6_000_000, 4_500_000),
        ("Streaming Low",    4_500_000, 3_000_000),
    ]
    body = "".join(
        f"        <profile>\n          <name>{name}</name>\n"
        + config("1080p", 60, hi) + config("1080p", 30, lo)
        + "        </profile>\n"
        for name, hi, lo in profiles
    )
    xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        "<streaming>\n"
        "  <service>\n"
        "    <name>Bazzy Live</name>\n"
        "    <servers>\n"
        "      <server>\n"
        "        <name>Primary</name>\n"
        f"        <url>{escape(settings.INGEST_RTMP_URL)}</url>\n"
        "      </server>\n"
        "    </servers>\n"
        "    <profiles>\n"
        f"{body}"
        "    </profiles>\n"
        "  </service>\n"
        "</streaming>\n"
    )
    return Response(
        xml, media_type="application/xml",
        headers={"Content-Disposition": f'attachment; filename="BazzyLive-{t.slug[:40]}.xml"'},
    )


# ── Viewer: playback pass ─────────────────────────────────────────────────────

def anon_preview_on() -> bool:
    until = (settings.ANON_PREVIEW_UNTIL or "").strip()
    try:
        return bool(until) and datetime.utcnow().date() <= datetime.fromisoformat(until).date()
    except ValueError:
        return False


async def _anon_playback(t: Title) -> dict:
    """Not signed in. Free shows: the whole show, no sign-in (after ANON_PREVIEW_SECONDS the player shows a
    small free-account invite the viewer can close). Ticketed shows: the pre-roll, then ANON_PREVIEW_SECONDS of
    the show on a pass that runs out soon after (Bunny / MediaMTX stop serving it), then the account card."""
    if not anon_preview_on() or t.live_state in (None, LiveState.ENDED):
        raise HTTPException(401, "Not authenticated")
    secs = settings.ANON_PREVIEW_SECONDS
    hard = not t.is_free
    base = {"preview_seconds": secs, "preview_hard": hard, **_roll(t)}
    if t.live_state == LiveState.SCHEDULED:
        return {"live_state": "scheduled", "starts_at": t.starts_at, "hls_url": None, "token": None, **base}
    # Ticketed: room for the player's buffer, then the address stops working. Free: a normal pass.
    grace = secs + 45 if hard else settings.PLAYBACK_TOKEN_HOURS * 3600
    abr = await _abr_ready(t.playback_id)
    if live_cdn.enabled():
        url = live_cdn.sign_dir(settings.LIVE_CDN_URL, settings.LIVE_CDN_TOKEN_KEY,
                                f"/abr/live/{t.playback_id}/" if abr else f"/live/{t.playback_id}/",
                                "master.m3u8" if abr else "index.m3u8", int(time.time()) + grace)
        return {"live_state": "on_air", "hls_url": url, "token": None, **base}
    token = jwt.encode({"typ": PASS_TYPE, "uid": None, "pid": t.playback_id,
                        "exp": datetime.utcnow() + timedelta(seconds=grace)},
                       settings.SECRET_KEY, algorithm=settings.ALGORITHM)
    return {"live_state": "on_air", "hls_url": _hls_path(t.playback_id, abr), "token": token, **base}


@router.get("/{title_id}/playback")
async def playback(
    title_id: str,
    current_user: Optional[User] = Depends(get_optional_user),
    db: AsyncSession = Depends(get_db),
):
    """Where to watch, for ticket holders. While on air: the live HLS URL plus a
    short-lived pass that MediaMTX checks. After the show: the replay.
    Visitors who aren't signed in get the free taster while it's on (see _anon_playback)."""
    t = (await db.execute(
        select(Title).where(Title.id == title_id, Title.status == ContentStatus.LIVE)
    )).scalar_one_or_none()
    if not t or (t.live_state is None and t.category.name not in LIVE_CATEGORIES):   # films play on Bazzy TV
        raise HTTPException(404, "Livestream not found")
    if current_user is None:
        return await _anon_playback(t)
    if not t.is_free and not await credits_svc.active_access(db, current_user.id, title_id):
        raise HTTPException(402, f"Ticket required ({t.price_now} credits)")

    if t.live_state == LiveState.ENDED or t.live_state is None:   # a replay, or a past show published from BazzyBox
        return {"live_state": "ended", "hls_url": _replay_url(t, current_user), "token": None,
                "replay_state": t.replay_state, **_roll(t)}
    if t.live_state == LiveState.SCHEDULED:
        return {"live_state": "scheduled", "starts_at": t.starts_at, "hls_url": None, "token": None, **_roll(t)}

    abr = await _abr_ready(t.playback_id)
    if live_cdn.enabled():
        # Through Bunny: the signed address is the pass (checked at Bunny's edge), so no extra token.
        return {"live_state": "on_air", "hls_url": live_cdn.show_url(t.playback_id, abr=abr), "token": None, **_roll(t)}

    token = jwt.encode(
        {
            # no "sub": a pass can't be used as a sign-in token
            "typ": PASS_TYPE, "uid": current_user.id, "pid": t.playback_id,
            "exp": datetime.utcnow() + timedelta(hours=settings.PLAYBACK_TOKEN_HOURS),
        },
        settings.SECRET_KEY, algorithm=settings.ALGORITHM,
    )
    return {
        "live_state": "on_air",
        "hls_url": _hls_path(t.playback_id, abr),
        "token": token,
        **_roll(t),
    }


# ── MediaMTX callbacks ────────────────────────────────────────────────────────

# ── The quality ladder (ladder.sh / abr-serve.py beside MediaMTX) ─────────────────────────────────────

_abr_seen: dict[str, tuple[float, bool]] = {}


async def _abr_ready(pid: str) -> bool:
    """Is this show's 1080/720/480 ladder running? Asked of abr-serve.py, remembered for 15 s. Anything wrong
    (not set up, not running, slow) means no: viewers get the single stream, as before."""
    base = (settings.LIVE_ABR_INTERNAL_URL or "").strip().rstrip("/")
    if not base or not settings.MEDIAMTX_HOOK_SECRET:
        return False
    hit = _abr_seen.get(pid)
    if hit and hit[0] > time.time():
        return hit[1]
    try:
        import httpx
        async with httpx.AsyncClient(timeout=1.5) as c:
            r = await c.head(f"{base}/live/{pid}/master.m3u8", headers={"X-Bazzy-Internal": settings.MEDIAMTX_HOOK_SECRET})
        ok = r.status_code == 200
    except Exception:
        ok = False
    if len(_abr_seen) > 2000:
        _abr_seen.clear()
    _abr_seen[pid] = (time.time() + 15, ok)
    return ok


def _hls_path(pid: str, abr: bool) -> str:
    return f"{settings.LIVE_HLS_BASE}/abr/live/{pid}/master.m3u8" if abr else f"{settings.LIVE_HLS_BASE}/live/{pid}/index.m3u8"


def _check_hook_secret(request: Request) -> None:
    if not settings.MEDIAMTX_HOOK_SECRET:
        raise HTTPException(503, "MEDIAMTX_HOOK_SECRET is not set")
    if not secrets.compare_digest(request.query_params.get("secret", ""), settings.MEDIAMTX_HOOK_SECRET):
        raise HTTPException(401, "Bad secret")


PREVIEW_SUFFIX = "_preview"
LOOPBACK = {"127.0.0.1", "::1"}   # MediaMTX's own ffmpeg (makes the preview)


REEL_PATH = "reel"


def _parse_path(path: str) -> tuple[Optional[str], bool]:
    """live/<playback_id> → (id, False); live/<playback_id>_preview → (id, True)."""
    parts = (path or "").strip("/").split("/")
    if len(parts) != 2 or parts[0] != "live" or not parts[1]:
        return None, False
    name = parts[1]
    if name.endswith(PREVIEW_SUFFIX):
        return name[: -len(PREVIEW_SUFFIX)] or None, True
    return name, False


def _playback_id_from_path(path: str) -> Optional[str]:
    pid, is_preview = _parse_path(path)
    return None if is_preview else pid


CAM_RE = re.compile(r"^([a-f0-9]+)_cam([1-8])$")


def _parse_cam(path: str) -> tuple[Optional[str], Optional[int]]:
    """live/<playback_id>_cam3 → (id, 3): a band phone feeding Bazzy Switch · Phones (not the show itself)."""
    parts = (path or "").strip("/").split("/")
    m = CAM_RE.match(parts[1]) if len(parts) == 2 and parts[0] == "live" else None
    return (m.group(1), int(m.group(2))) if m else (None, None)


@router.post("/ingest/auth", include_in_schema=False)
async def mediamtx_auth(request: Request, db: AsyncSession = Depends(get_db)):
    """MediaMTX external auth (authMethod: http). 2xx = allow, anything else = deny."""
    _check_hook_secret(request)
    body = await request.json()
    action = body.get("action")
    query = parse_qs(body.get("query") or "")
    # Tools on this Mac (the preview encoder, the replay reel) prove it with the hook secret. Loopback
    # alone isn't enough: a relay through the Cloudflare tunnel (a studio Mac streaming in) also
    # arrives from 127.0.0.1, and it must not get a free pass to watch shows or replace the reel.
    from_this_mac = (
        body.get("ip") in LOOPBACK and body.get("protocol", "rtmp") == "rtmp"
        and bool(settings.MEDIAMTX_HOOK_SECRET)
        and secrets.compare_digest((query.get("internal") or [""])[0], settings.MEDIAMTX_HOOK_SECRET)
    )
    if (body.get("path") or "").strip("/") == REEL_PATH:
        # Off-air replay reel (silent clips of past shows): published by reel.sh on this Mac, watchable by anyone.
        if (action == "publish" and from_this_mac) or action == "read":
            return {"ok": True}
        raise HTTPException(401, "Not allowed")
    cam_pid, cam_n = _parse_cam(body.get("path", ""))
    if cam_pid:
        # A phone camera for Bazzy Switch · Phones: it publishes with the show's own key; the mixer on
        # this Mac and the switcher's operators (with a watch pass for the show) may read it.
        t = (await db.execute(select(Title).where(Title.playback_id == cam_pid))).scalar_one_or_none()
        if not t or t.status != ContentStatus.LIVE or t.live_state == LiveState.ENDED:
            raise HTTPException(401, "Show not open")
        if action == "publish":
            key = (query.get("key") or [""])[0] or body.get("password") or ""
            if t.stream_key and secrets.compare_digest(key, t.stream_key):
                return {"ok": True}
            raise HTTPException(401, "Bad stream key")
        if action == "read":
            if from_this_mac:
                return {"ok": True}
            token = body.get("token") or (query.get("t") or query.get("jwt") or [""])[0]
            try:
                claims = jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
            except JWTError:
                raise HTTPException(401, "Bad pass")
            if claims.get("typ") == PASS_TYPE and claims.get("pid") == cam_pid:
                return {"ok": True}
        raise HTTPException(401, "Not allowed")
    pid, is_preview = _parse_path(body.get("path", ""))
    if not pid:
        raise HTTPException(401, "Unknown path")
    # Viewers' HLS requests can also arrive from loopback (the Live site proxies /hls, and a native
    # MediaMTX on a Mac sees Docker's requests as 127.0.0.1), so they always need a ticket pass.
    from_mediamtx = from_this_mac

    t = (await db.execute(select(Title).where(Title.playback_id == pid))).scalar_one_or_none()
    if not t or t.status != ContentStatus.LIVE or t.live_state == LiveState.ENDED:
        raise HTTPException(401, "Show not open")

    if is_preview:
        # Only MediaMTX's own ffmpeg writes the preview; anyone may watch it
        # while the show is on air (silent, low-res: a window into the room).
        if action == "publish" and from_mediamtx:
            return {"ok": True}
        if action == "read" and t.live_state == LiveState.ON_AIR:
            return {"ok": True}
        raise HTTPException(401, "Preview not available")

    if action == "publish":
        key = (query.get("key") or [""])[0] or body.get("password") or ""
        if t.stream_key and secrets.compare_digest(key, t.stream_key):
            return {"ok": True}
        raise HTTPException(401, "Bad stream key")

    if action == "read":
        if from_mediamtx:  # the preview encoder reading the show
            return {"ok": True}
        token = body.get("token") or (query.get("t") or query.get("jwt") or [""])[0]
        if live_cdn.is_origin(token):  # Bunny fetching the show for its edge (viewers were checked there)
            return {"ok": True}
        try:
            claims = jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
        except JWTError:
            raise HTTPException(401, "Bad pass")
        if claims.get("typ") == PASS_TYPE and claims.get("pid") == pid:
            return {"ok": True}
        raise HTTPException(401, "Pass is for another show")

    raise HTTPException(401, "Not allowed")


@router.post("/ingest/hook", include_in_schema=False)
async def mediamtx_hook(request: Request, event: str, path: str, db: AsyncSession = Depends(get_db)):
    """runOnReady / runOnNotReady: the ATEM feed started or stopped."""
    _check_hook_secret(request)
    if _parse_cam(path)[0]:
        return {"camera": True}   # a band phone coming and going doesn't change the show
    pid = _playback_id_from_path(path)
    t = (await db.execute(select(Title).where(Title.playback_id == pid))).scalar_one_or_none() if pid else None
    if not t:
        raise HTTPException(404, "Unknown show")
    if event == "ready" and t.live_state != LiveState.ENDED:
        t.live_state = LiveState.ON_AIR
    elif event == "notready" and t.live_state == LiveState.ON_AIR:
        # A dropped connection also lands here; the ATEM reconnects within
        # seconds and "ready" puts it back on air. The artist ends the show.
        t.live_state = LiveState.SCHEDULED
    await db.commit()
    return {"live_state": t.live_state}
