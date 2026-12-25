"""Bazzy Music (music.bazzy.tv): artists release music, fans spend wallet credits to listen.

An artist pushes a finished release, either uploading masters and artwork or sending a Mazzy playlist
from BazzyBox, then adds the things the original Bazzy TV artist pages had:
  • expanded credits per song (musicians, producers, engineers, writers…), publishing (publisher, PRO, IPI, %)
    and splits (who gets paid: the song's split sheet, app "music")
  • representation: booking agent, management, lawyer, touring agent, publicity, label
  • recent press for singles and albums, and links to every social account
  • music videos and concerts (their Bazzy Live shows come in by themselves)

Money is the one Bazzy wallet (1 credit = $0.01). A listen charges the fan the song's price and unlocks
replays for 24 hours; buying keeps it forever. The creator share (3% + 7% fees, then 80%, the same as
films and Bazzy Live tickets) goes straight to the artist's earnings, or is divided by the song's split
sheet, at the moment of the sale.
"""
from __future__ import annotations

import asyncio
import hashlib
import html
import hmac
import os
import re
import shutil
import tempfile
import time
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from typing import Literal, Optional
from urllib.parse import quote, urlparse

from fastapi import (APIRouter, BackgroundTasks, Depends, File, Form, Header, HTTPException, Query,
                     Request, UploadFile)
from fastapi.responses import FileResponse
from jose import JWTError, jwt
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.security import create_access_token, get_current_user
from app.db.database import AsyncSessionLocal, get_db
from app.models.models import (ContentStatus, CreditTransaction, FilmmakerProfile, LiveState, MusicAccess,
                               MusicArtist, MusicLabel, MusicLabelMember, MusicLabelRelease, MusicListen, MusicMessage, MusicPlaylist, MusicPlaylistItem, MusicRelease, MusicReview, MusicTrack, MusicVideo,
                               SplitShare, SplitSheet, Title, TransactionType, User)
from app.services import labels, song_tags, storage
from app.services.credit_service import CreditService, creator_share
from app.services.listening_copies import COPY_TYPE, ensure_copies, make_copies
from app.services.splits import pay_sale, sheet_for
from app.services.money import from_milli, num, to_milli

router = APIRouter(prefix="/music", tags=["music"])

PLAY_HOURS = 24
# The listening terms a fan accepts when they buy a song (music.bazzy.tv/terms). Change this whenever the wording
# changes, here and in apps/music/web/src/lib/terms.ts: each purchase keeps the version it was made under.
LISTENING_TERMS = "2026-12-22"
# What an artist confirms about who wrote a song before it's released (the wording is in apps/music/web/src/lib/terms.ts).
# Change this whenever the wording changes, here and there: each answer keeps the version it was given under.
SONGWRITING_TERMS = "2026-12-25"
AUDIO_EXT = {".mp3", ".m4a", ".aac", ".wav", ".flac", ".aif", ".aiff", ".ogg", ".opus"}
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp"}
LOOP_EXT = {".mp4", ".webm"}  # a short muted loop can stand in for the banner photo
MAX_LOOP_BYTES = 40 * 1024 * 1024
MAX_AUDIO_BYTES = 600 * 1024 * 1024
MAX_IMAGE_BYTES = 15 * 1024 * 1024
REP_ROLES = ["Booking agent", "Management", "Lawyer", "Touring agent", "Publicist", "Label", "Business manager", "Publisher"]
SOCIALS = ["instagram", "tiktok", "youtube", "x", "facebook", "threads", "spotify", "apple_music",
           "bandcamp", "soundcloud", "website"]


# ── Files: B2 when configured, otherwise a local folder (dev, or a Mac mini without B2 keys) ─────────────

def _local_root() -> Path:
    return Path(settings.MUSIC_LOCAL_DIR)


def _store(local: Path, key: str) -> str:
    if storage.b2_configured():
        storage.upload_file(local, key, cache_control="private, max-age=31536000")
    else:
        dest = _local_root() / key
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(local, dest)
    return key


def _sign(key: str, exp: int) -> str:
    return hmac.new(settings.SECRET_KEY.encode(), f"music:{key}:{exp}".encode(), hashlib.sha256).hexdigest()[:32]


def file_url(key: Optional[str], ttl: int = 6 * 3600) -> Optional[str]:
    """A link the browser can load: an outside URL as is, a presigned B2 link, or a signed local one."""
    if not key:
        return None
    if key.startswith(("http://", "https://")):
        return key
    if storage.b2_configured():
        return storage.presigned_get(key, ttl)
    exp = int(time.time()) + ttl
    exp -= exp % 600  # round so pages cache nicely
    exp += 600
    return f"/api/v1/music/files/{quote(key)}?exp={exp}&sig={_sign(key, exp)}"


@router.get("/files/{key:path}", include_in_schema=False)
async def local_file(key: str, exp: int, sig: str):
    if storage.b2_configured() or exp < time.time() or not hmac.compare_digest(sig, _sign(key, exp)):
        raise HTTPException(404, "not found")
    root = _local_root().resolve()
    path = (root / key).resolve()
    if root not in path.parents or not path.is_file():
        raise HTTPException(404, "not found")
    return FileResponse(path, headers={"Cache-Control": "private, max-age=3600"})


async def _save_upload(f: UploadFile, kinds: set[str], cap: int) -> tuple[Path, str]:
    ext = os.path.splitext(f.filename or "")[1].lower()
    if ext not in kinds:
        raise HTTPException(400, f"Use one of: {', '.join(sorted(kinds))}")
    fd, tmp = tempfile.mkstemp(suffix=ext, dir=_tmpdir())
    size = 0
    with os.fdopen(fd, "wb") as out:
        while chunk := await f.read(8 * 1024 * 1024):
            size += len(chunk)
            if size > cap:
                out.close()
                os.unlink(tmp)
                raise HTTPException(413, f"That file is over {cap // (1024 * 1024)} MB.")
            out.write(chunk)
    return Path(tmp), ext


def _tmpdir() -> str:
    d = os.path.join(settings.UPLOAD_DIR, "music-tmp")
    os.makedirs(d, exist_ok=True)
    return d


def _audio_type(ext: str) -> str:
    return {".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".wav": "audio/wav", ".flac": "audio/flac",
            ".aif": "audio/aiff", ".aiff": "audio/aiff", ".ogg": "audio/ogg", ".opus": "audio/ogg"}.get(ext, "audio/mpeg")


# ── Who's asking ─────────────────────────────────────────────────────────────────────────────────────

async def optional_user(authorization: str | None = Header(None), db: AsyncSession = Depends(get_db)) -> Optional[User]:
    if not authorization or not authorization.lower().startswith("bearer "):
        return None
    try:
        p = jwt.decode(authorization[7:], settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
    except JWTError:
        return None
    if p.get("typ") is not None or not p.get("sub"):
        return None
    u = await db.get(User, p["sub"])
    return u if u and u.is_active else None


# ── Who's acting: the artist, or someone on their team ──────────────────────────────────────────────────
# A team member (manager, tour manager…) works in an artist's back end with the access the artist gave them.
# The site says which artist with the X-Bazzy-Artist header (their slug) when someone works for several.

import contextvars

acting_artist_slug: contextvars.ContextVar[Optional[str]] = contextvars.ContextVar("acting_artist_slug", default=None)
ACCESS_COVERS = {"full": {"full", "release", "shows", "sync", "insights"}, "staff": {"full", "release", "shows", "sync", "insights"}, "demo": {"insights"},
                 "shows": {"shows", "insights"}, "sync": {"sync", "insights"}}


def is_demo(user: Optional[User]) -> bool:
    """The demo login (demo@bazzy.tv, and the invented demo people): Admin on the demo artists, view only, with the
    maps running simulated listening. Never sees anything real."""
    if not user:
        return False
    e = user.email.lower()
    return e == "demo@bazzy.tv" or e.endswith("@" + DEMO_ARTIST_DOMAIN)


DEMO_ARTIST_DOMAIN = "demo.bazzy.tv"


async def demo_artists(db: AsyncSession) -> list[MusicArtist]:
    return list((await db.execute(select(MusicArtist).join(User, User.id == MusicArtist.user_id)
                                  .where(func.lower(User.email).like(f"%@{DEMO_ARTIST_DOMAIN}"), MusicArtist.is_published.is_(True))
                                  .order_by(MusicArtist.name))).scalars())


def is_staff(user: Optional[User]) -> bool:
    """Bazzy's own team: the admin role, or an email in BAZZY_STAFF_EMAILS (confirmed)."""
    if not user:
        return False
    role = getattr(user.role, "value", user.role)
    if role == "admin":
        return True
    staff = {e.strip().lower() for e in (settings.BAZZY_STAFF_EMAILS or "").split(",") if e.strip()}
    return bool(user.is_verified) and user.email.lower() in staff


async def team_access(db: AsyncSession, user: Optional[User], a: MusicArtist) -> Optional[str]:
    """owner, full, shows, sync, or None."""
    if not user:
        return None
    if a.user_id == user.id:
        return "owner"
    from app.models.models import MusicTeamMember
    acc = (await db.execute(select(MusicTeamMember.access).where(MusicTeamMember.artist_id == a.id, MusicTeamMember.user_id == user.id,
                                                                MusicTeamMember.status == "active"))).scalar_one_or_none()
    if acc is None and is_demo(user):
        owner_email = (await db.execute(select(User.email).where(User.id == a.user_id))).scalar_one_or_none() or ""
        if owner_email.lower().endswith("@" + DEMO_ARTIST_DOMAIN):
            return "demo"
    return "staff" if is_staff(user) and acc != "full" else acc


def covers(access: Optional[str], need: str) -> bool:
    return access == "owner" or need in ACCESS_COVERS.get(access or "", set())


async def my_artist(db: AsyncSession, me: User, need: str = "full") -> MusicArtist:
    """The artist page this person is working on: their own, or one whose team they're on with access that
    covers `need` (full: profile and the rest; release: releases and songs; shows: fans, VIP, stage; sync; insights: the heat map)."""
    from app.models.models import MusicTeamMember
    slug = acting_artist_slug.get()
    if labels.acting_label.get():
        # Working for a label: its own releases for this artist, and nothing else on their page
        if need != "release":
            raise HTTPException(403, "Only the artist can change this.")
        a = (await db.execute(select(MusicArtist).where(MusicArtist.slug == (slug or "")))).scalar_one_or_none()
        await labels.working_label(db, me, a)
        return a
    if slug:
        a = (await db.execute(select(MusicArtist).where(MusicArtist.slug == slug))).scalar_one_or_none()
        if a:
            acc = await team_access(db, me, a)
            if covers(acc, need):
                return a
            if acc:
                raise HTTPException(403, "Your team access doesn't cover this. Ask the artist.")
    a = (await db.execute(select(MusicArtist).where(MusicArtist.user_id == me.id))).scalar_one_or_none()
    if a:
        return a
    rows = (await db.execute(select(MusicArtist, MusicTeamMember.access).join(MusicTeamMember, MusicTeamMember.artist_id == MusicArtist.id)
                             .where(MusicTeamMember.user_id == me.id, MusicTeamMember.status == "active")
                             .order_by(MusicTeamMember.created_at))).all()
    for a, acc in rows:
        if covers(acc, need):
            return a
    if rows:
        raise HTTPException(403, "Your team access doesn't cover this. Ask the artist.")
    if is_demo(me):
        demos = await demo_artists(db)
        if demos and covers("demo", need):
            return demos[0]
        raise HTTPException(403, "The demo login can only look.")
    if is_staff(me):
        raise HTTPException(404, "Pick an artist to open their back end.")
    raise HTTPException(404, "Set up your artist page first.")


async def _own_release(db: AsyncSession, me: User, release_id: str) -> tuple[MusicArtist, MusicRelease]:
    a = await my_artist(db, me, "release")
    r = await db.get(MusicRelease, release_id)
    if not r or r.artist_id != a.id or (labels.acting_label.get() and not await _label_holds(db, a, r)):
        raise HTTPException(404, "No such release")
    return a, r


async def _label_holds(db: AsyncSession, a: MusicArtist, r: MusicRelease) -> bool:
    """Is this release the acting label's to change: its own, under an accepted deal or on a page it's preparing."""
    lid = labels.acting_label.get()
    if await labels.release_label(db, r.id) != lid:
        return False
    d = await labels.release_deal(db, r)
    return bool(d and d.label_id == lid) or not a.user_id


async def _own_track(db: AsyncSession, me: User, track_id: str) -> tuple[MusicArtist, MusicTrack]:
    a = await my_artist(db, me, "release")
    t = await db.get(MusicTrack, track_id)
    if not t or t.artist_id != a.id:
        raise HTTPException(404, "No such song")
    if lid := labels.acting_label.get():
        d = await labels.deal_for(db, t)
        if d.label_id != lid if d else not await _label_holds(db, a, await db.get(MusicRelease, t.release_id)):
            raise HTTPException(404, "No such song")
    return a, t


async def owns_track(db: AsyncSession, user_id: str, track_id: str) -> bool:
    return (await db.execute(select(MusicTrack.id).join(MusicArtist, MusicTrack.artist_id == MusicArtist.id)
                             .where(MusicTrack.id == track_id, MusicArtist.user_id == user_id))).first() is not None


# ── Shapes sent to the site ────────────────────────────────────────────────────────────────────────────

def _slugify(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")[:80] or "artist"


def artist_card(a: MusicArtist) -> dict:
    return {"id": a.id, "name": a.name, "slug": a.slug, "tagline": a.tagline, "hometown": a.hometown,
            "genres": a.genres or [], "photo_url": file_url(a.photo_key), "banner_url": file_url(a.banner_key)}


def _split_view(sheet: Optional[SplitSheet]) -> list[dict]:
    # Names and roles only: collaborators' emails stay private.
    if not sheet:
        return []
    return [{"name": s.name or s.email.split("@")[0], "role": s.role, "percent": s.bp / 100} for s in sheet.shares]


def _credits_view(credits: list[dict], owner: bool) -> list[dict]:
    """A credit's email is private: the artist sees it in the studio; fans only see that the person is on
    Bazzy (member_id), and reach them through /music/members/{id}/contact."""
    out = []
    for c in credits or []:
        d = {"name": c.get("name", ""), "role": c.get("role", "")}
        if c.get("user_id"):
            d["member_id"] = c["user_id"]
        if owner and c.get("email"):
            d["email"] = c["email"]
        out.append(d)
    return out


def _publishing_view(pub: list[dict], owner: bool) -> list[dict]:
    """Publishers' approval emails are private, like credit emails: only the artist sees them."""
    return [p if owner else {k: v for k, v in p.items() if k != "email"} for p in (pub or [])]


def _master_view(m: Optional[dict], owner: bool) -> dict:
    m = m or {}
    if not m.get("owner"):
        return {}
    d = {"owner": m["owner"], "percent": m.get("percent", 50)}
    if owner and m.get("email"):
        d["email"] = m["email"]
    return d


def sync_missing(t: MusicTrack) -> list[str]:
    """What a song still needs before it can be licensed for sync: the master owner, the ISRC, and publishing
    that adds up to 100% with an email for each publisher (every rights holder approves a deal and is paid)."""
    missing = []
    if not (t.master or {}).get("owner"):
        missing.append("master owner")
    if not t.isrc:
        missing.append("ISRC")
    pub = t.publishing or []
    if not pub or round(sum(float(p.get("percent") or 0) for p in pub), 2) != 100:
        missing.append("publishing adding up to 100%")
    elif any(not p.get("email") for p in pub):
        missing.append("an email for each publisher")
    return missing


def instant_tiers(t: MusicTrack) -> list[str]:
    """The instant licenses on sale for this song: only while its rights are complete, and only once the
    artist has confirmed it can be licensed directly (royalty-free for the buyer)."""
    if sync_missing(t) or not (t.instant or {}).get("direct"):
        return []
    return [k for k in ((t.instant or {}).get("tiers") or []) if k in ("campaign", "indie_film")]


def track_out(t: MusicTrack, sheet: Optional[SplitSheet] = None, access: Optional[dict] = None, owner: bool = False) -> dict:
    d = {"id": t.id, "release_id": t.release_id, "position": t.position, "title": t.title,
         "duration_sec": t.duration_sec, "isrc": t.isrc, "iswc": t.iswc, "p_line": t.p_line, "c_line": t.c_line,
         "explicit": t.explicit,
         "play_credits": t.play_credits, "buy_credits": t.buy_credits,
         "credits": _credits_view(t.credits, owner), "publishing": _publishing_view(t.publishing, owner),
         "master": _master_view(t.master, owner), "sync_ready": not sync_missing(t), "splits": _split_view(sheet),
         "instant": instant_tiers(t),
         "has_audio": bool(t.audio_key), "plays": t.plays,
         "access": access or {"kind": "owner" if owner else None}}
    if owner:
        d["sync_missing"] = sync_missing(t)
        d["publishing_share"] = (t.pub_share_bp if t.pub_share_bp is not None else 1500) / 100
        d["publishers_paid"] = publishers_payable(t)
        d["earned_credits"] = t.paid_credits
        d["gross_credits"] = t.gross_credits
        d["songwriting"] = {k: t.songwriting[k] for k in ("answer", "side") if k in t.songwriting} if t.songwriting else None
    return d


def release_out(r: MusicRelease, tracks: list[dict], artist: Optional[MusicArtist] = None) -> dict:
    d = {"id": r.id, "title": r.title, "kind": r.kind, "release_date": r.release_date, "description": r.description,
         "label": r.label, "upc": r.upc, "status": r.status, "artwork_url": file_url(r.artwork_key),
         "tracks": tracks, "track_count": len(tracks)}
    if artist:
        d["artist"] = artist_card(artist)
    return d


def review_out(v: MusicReview) -> dict:
    return {"id": v.id, "release_id": v.release_id, "outlet": v.outlet, "author": v.author, "headline": v.headline,
            "excerpt": v.excerpt, "url": v.url, "rating": v.rating, "published_on": v.published_on}


def live_url(t: Title) -> str:
    return f"{settings.LIVE_SITE_URL.rstrip('/')}/watch/{t.slug}"


def live_poster(t: Title) -> str | None:
    """Show posters are saved as paths on Bazzy Live ("/posters/x.jpg"); other sites need the full address."""
    p = t.poster_url
    return f"{settings.LIVE_SITE_URL.rstrip('/')}{p}" if p and p.startswith("/") and not p.startswith("//") else p


def show_out(t: Title) -> dict:
    return {"id": f"live-{t.id}", "title": t.title, "kind": "concert", "source": "bazzy_live",
            "url": live_url(t), "thumbnail": live_poster(t), "performer": t.performer_name, "venue": t.venue,
            "starts_at": t.starts_at.isoformat() if t.starts_at else None,
            "live_state": t.live_state.value if t.live_state else None,
            "preview_hls_url": t.preview_hls_url if t.live_state == LiveState.ON_AIR else None,
            "replay_state": t.replay_state}


def video_out(v: MusicVideo) -> dict:
    return {"id": v.id, "title": v.title, "kind": v.kind, "source": "link", "url": v.url, "thumbnail": v.thumbnail}


async def _sheets(db: AsyncSession, owner_id: str, track_ids: list[str]) -> dict[str, SplitSheet]:
    if not track_ids:
        return {}
    rows = (await db.execute(select(SplitSheet).where(SplitSheet.owner_id == owner_id, SplitSheet.app == "music",
                                                      SplitSheet.source_ref.in_(track_ids)))).scalars().all()
    return {s.source_ref: s for s in rows}


async def _access(db: AsyncSession, user: Optional[User], track_ids: list[str]) -> dict[str, dict]:
    if not user or not track_ids:
        return {}
    now = datetime.now(timezone.utc)
    rows = (await db.execute(select(MusicAccess).where(
        MusicAccess.user_id == user.id, MusicAccess.track_id.in_(track_ids),
        or_(MusicAccess.expires_at.is_(None), MusicAccess.expires_at > now)))).scalars().all()
    out: dict[str, dict] = {}
    for g in rows:
        if g.kind == "buy":
            out[g.track_id] = {"kind": "buy"}
        elif out.get(g.track_id, {}).get("kind") != "buy":
            exp = g.expires_at if g.expires_at.tzinfo else g.expires_at.replace(tzinfo=timezone.utc)
            prev = out.get(g.track_id)
            if not prev or prev["expires_at"] < exp.isoformat():
                out[g.track_id] = {"kind": "play", "expires_at": exp.isoformat()}
    return out


async def _artist_shows(db: AsyncSession, a: MusicArtist, limit: int = 12) -> list[Title]:
    """This artist's Bazzy Live shows: on air, coming up and replays."""
    return (await db.execute(
        select(Title).join(FilmmakerProfile, Title.filmmaker_id == FilmmakerProfile.id)
        .where(FilmmakerProfile.user_id == a.user_id, Title.status == ContentStatus.LIVE, Title.live_state.is_not(None))
        .order_by(Title.starts_at.desc().nulls_last()).limit(limit))).scalars().all()


# ── Public pages ─────────────────────────────────────────────────────────────────────────────────────

@router.get("/config")
async def config():
    return {"preview_seconds": settings.MUSIC_PREVIEW_SEC, "play_hours": PLAY_HOURS,
            "default_play_credits": settings.MUSIC_PLAY_CREDITS, "default_buy_credits": settings.MUSIC_BUY_CREDITS,
            "live_site_url": settings.LIVE_SITE_URL, "rep_roles": REP_ROLES, "socials": SOCIALS}


@router.get("/home")
async def home(db: AsyncSession = Depends(get_db)):
    artists = (await db.execute(select(MusicArtist).where(MusicArtist.is_published.is_(True))
                                .order_by(MusicArtist.updated_at.desc()).limit(24))).scalars().all()
    by_id = {a.id: a for a in artists}
    releases = (await db.execute(
        select(MusicRelease, MusicArtist).join(MusicArtist, MusicRelease.artist_id == MusicArtist.id)
        .where(MusicRelease.status == "published", MusicArtist.is_published.is_(True))
        .order_by(MusicRelease.release_date.desc().nulls_last(), MusicRelease.created_at.desc()).limit(24))).all()
    shows = (await db.execute(
        select(Title).where(Title.status == ContentStatus.LIVE, Title.live_state.is_not(None))
        .order_by(Title.starts_at.desc().nulls_last()).limit(30))).scalars().all()
    # On air first, then coming up, then replays
    order = {LiveState.ON_AIR: 0, LiveState.SCHEDULED: 1, LiveState.ENDED: 2}
    shows = sorted(shows, key=lambda t: order.get(t.live_state, 3))[:12]
    vids = (await db.execute(select(MusicVideo).join(MusicArtist, MusicVideo.artist_id == MusicArtist.id)
                             .where(MusicArtist.is_published.is_(True)).order_by(MusicVideo.created_at.desc()).limit(12))).scalars().all()
    return {
        "artists": [artist_card(a) for a in artists],
        "releases": [release_out(r, [], a) | {"track_count": len(r.tracks)} for r, a in releases],
        "shows": [show_out(t) for t in shows],
        "videos": [video_out(v) | {"artist": artist_card(by_id[v.artist_id])} for v in vids if v.artist_id in by_id],
    }


@router.get("/artists")
async def list_artists(q: str = "", db: AsyncSession = Depends(get_db)):
    stmt = select(MusicArtist).where(MusicArtist.is_published.is_(True))
    if q.strip():
        stmt = stmt.where(MusicArtist.name.ilike(f"%{q.strip()[:80]}%"))
    return [artist_card(a) for a in (await db.execute(stmt.order_by(MusicArtist.name).limit(100))).scalars().all()]


@router.get("/artists/{slug}")
async def artist_page(slug: str, user: Optional[User] = Depends(optional_user), db: AsyncSession = Depends(get_db)):
    a = (await db.execute(select(MusicArtist).where(MusicArtist.slug == slug))).scalar_one_or_none()
    # The artist, or a team member with full access, sees it as its owner (drafts, private emails)
    who = await team_access(db, user, a) if a else None
    owner = bool(a and covers(who, "full"))
    # Bazzy staff (and the demo login) see the page as its editor, but the songs aren't theirs: they get
    # Buy, License and Sync like any fan. Only the artist and their own team see a song as "yours".
    mine = who in ("owner", "full")
    if not a or not (a.is_published or owner):
        raise HTTPException(404, "No such artist")
    q = select(MusicRelease).where(MusicRelease.artist_id == a.id)
    if not owner:
        q = q.where(MusicRelease.status == "published")
    releases = (await db.execute(q.order_by(MusicRelease.release_date.desc().nulls_last(), MusicRelease.created_at.desc()))).scalars().all()
    ids = [t.id for r in releases for t in r.tracks]
    sheets = await _sheets(db, a.user_id, ids)
    acc = await _access(db, user, ids)
    reviews = (await db.execute(select(MusicReview).where(MusicReview.artist_id == a.id)
                                .order_by(MusicReview.published_on.desc().nulls_last(), MusicReview.created_at.desc()))).scalars().all()
    vids = (await db.execute(select(MusicVideo).where(MusicVideo.artist_id == a.id).order_by(MusicVideo.position, MusicVideo.created_at.desc()))).scalars().all()
    shows = await _artist_shows(db, a)
    return {
        **artist_card(a),
        "bio": a.bio, "banner_url": file_url(a.banner_key), "is_published": a.is_published, "owner": owner,
        "socials": {k: v for k, v in (a.socials or {}).items() if v},
        "representation": a.representation or [],
        "releases": [release_out(r, [track_out(t, sheets.get(t.id), acc.get(t.id) or (None if mine else {"kind": None}), owner) for t in r.tracks]) for r in releases],
        "reviews": [review_out(v) for v in reviews],
        "videos": [video_out(v) for v in vids] + [show_out(t) for t in shows],
        "pick": a.pick or None,
    }


class PickIn(BaseModel):
    kind: Optional[Literal["release", "video"]] = None   # empty: no pick (the page shows the newest release)
    id: Optional[str] = Field(None, max_length=36)
    note: str = Field("", max_length=140)


@router.put("/me/pick")
async def set_pick(body: PickIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """The artist pick at the top of the page: one release or video the artist pins, with a short note."""
    a = await my_artist(db, me)
    if not body.kind or not body.id:
        a.pick = None
    else:
        model = MusicRelease if body.kind == "release" else MusicVideo
        x = await db.get(model, body.id)
        if not x or x.artist_id != a.id:
            raise HTTPException(404, "That isn't one of yours.")
        a.pick = {"kind": body.kind, "id": body.id, "note": body.note.strip()}
    await db.commit()
    return {"pick": a.pick}


@router.get("/releases/{release_id}")
async def release_page(release_id: str, user: Optional[User] = Depends(optional_user), db: AsyncSession = Depends(get_db)):
    r = await db.get(MusicRelease, release_id)
    a = await db.get(MusicArtist, r.artist_id) if r else None
    owner = bool(user and a and a.user_id == user.id)
    if not r or not a or not ((r.status == "published" and a.is_published) or owner):
        raise HTTPException(404, "No such release")
    ids = [t.id for t in r.tracks]
    sheets, acc = await _sheets(db, a.user_id, ids), await _access(db, user, ids)
    return release_out(r, [track_out(t, sheets.get(t.id), acc.get(t.id), owner) for t in r.tracks], a)


async def _listenable(db: AsyncSession, track_id: str, user: Optional[User]) -> tuple[MusicTrack, MusicArtist, bool]:
    t = await db.get(MusicTrack, track_id)
    if not t or not t.audio_key:
        raise HTTPException(404, "No such song")
    a = await db.get(MusicArtist, t.artist_id)
    r = await db.get(MusicRelease, t.release_id)
    owner = bool(user and a.user_id == user.id)
    if not owner and not (r and r.status == "published" and a.is_published):
        raise HTTPException(404, "No such song")
    return t, a, owner


@router.get("/tracks/{track_id}/preview")
async def preview(track_id: str, user: Optional[User] = Depends(optional_user), db: AsyncSession = Depends(get_db)):
    """A free preview for anyone: a file that holds only the first MUSIC_PREVIEW_SEC seconds."""
    t, _, _ = await _listenable(db, track_id, user)
    await ensure_copies(db, t)
    return {"url": file_url(t.preview_key, 900), "preview_seconds": settings.MUSIC_PREVIEW_SEC, "type": COPY_TYPE}


# ── Selling: listens and purchases ────────────────────────────────────────────────────────────────────

def publishers_payable(t: MusicTrack) -> bool:
    """Every publisher has an email to be paid at and the shares add up to 100%."""
    pub = t.publishing or []
    return bool(pub) and all(p.get("email") for p in pub) and round(sum(float(p.get("percent") or 0) for p in pub), 2) == 100


async def rebuild_publishing_sheet(db: AsyncSession, t: MusicTrack, artist_user_id: Optional[str]) -> Optional[SplitSheet]:
    """The song's publishing split ("music-pub"), rebuilt from its publishing lines whenever they change. A
    publisher who isn't on Bazzy yet has their cut held under their email until they join."""
    if not artist_user_id:   # a page a label is preparing: built when the artist accepts
        return None
    sheet = await sheet_for(db, artist_user_id, "music-pub", t.id)
    if not publishers_payable(t):
        if sheet:
            await db.delete(sheet)
        return None
    pubs = t.publishing
    bps = [int(round(float(p["percent"]) * 100)) for p in pubs]
    merged: dict[str, list] = {}
    for p, bp in zip(pubs, bps):
        m = merged.setdefault(p["email"], [p.get("publisher") or p["email"], 0])
        m[1] += bp
    items = list(merged.items())
    items[0][1][1] += 10_000 - sum(m[1] for _, m in items)
    if not sheet:
        sheet = SplitSheet(id=str(uuid.uuid4()), owner_id=artist_user_id, name=f"Publishing · {t.title}",
                           app="music-pub", source_ref=t.id)
        db.add(sheet)
        await db.flush()
        await db.refresh(sheet, ["shares"])
    sheet.shares = [SplitShare(id=str(uuid.uuid4()), sheet_id=sheet.id, position=i, email=e, name=m[0],
                               role="publishing", bp=m[1]) for i, (e, m) in enumerate(items)]
    await db.flush()
    return sheet


async def _pay_artist(db: AsyncSession, t: MusicTrack, a: MusicArtist, gross, sale_ref: str):
    """Pay this sale's creator share now, to the millicredit, rights holders first: the publishing side
    (pub_share_bp of it) goes to the song's publishers, then the label's part if a deal covers the song, then the
    rest to the song's split sheet if it has one, otherwise to the artist's earnings. No one holds anyone else's money. Worked on the song's
    running total, so the sub-millicredit remainders add up over time instead of being lost. Doesn't commit."""
    row = (await db.execute(update(MusicTrack).where(MusicTrack.id == t.id)
                            .values(gross_credits=MusicTrack.gross_credits + gross)
                            .returning(MusicTrack.gross_credits, MusicTrack.paid_credits))).one()
    owed = creator_share(row.gross_credits) - row.paid_credits
    if owed <= 0:
        return 0
    await db.execute(update(MusicTrack).where(MusicTrack.id == t.id).values(paid_credits=MusicTrack.paid_credits + owed))
    paid: list[dict] = []
    deal = await labels.deal_for(db, t)
    pub_bp = deal.pub_bp if deal else t.pub_share_bp if t.pub_share_bp is not None else 1500
    pub_sheet = await sheet_for(db, a.user_id, "music-pub", t.id) if pub_bp > 0 else None
    if pub_sheet and pub_sheet.shares:
        pub_cut = from_milli(to_milli(owed) * pub_bp // 10_000)
        if pub_cut > 0:
            paid += await pay_sale(db, pub_sheet, pub_cut, sale_ref + ":pub")
            owed -= pub_cut
    if deal:
        cut = await labels.pay_label(db, t, deal, owed, sale_ref)
        paid.append({"email": None, "role": "label", "credits": float(cut), "held": False})
        owed -= cut
        if owed <= 0:
            return paid
    sheet = await sheet_for(db, a.user_id, "music", t.id)
    if sheet:
        return paid + await pay_sale(db, sheet, owed, sale_ref)
    await CreditService().add_earning(db, a.user_id, owed)
    return paid + [{"email": None, "role": "artist", "credits": float(owed), "held": False}] if paid else owed


def _sum_paid(paid) -> Decimal:
    """_pay_artist returns the credits paid, or pay_sale's list of cuts."""
    if isinstance(paid, list):
        return sum((Decimal(str(p["credits"])) for p in paid), Decimal(0))
    return Decimal(str(paid or 0))


async def _charge(db: AsyncSession, user: User, credits, note: str, ref: str):
    uid = user.id  # read before a rollback expires the object
    res = await db.execute(update(User).where(User.id == uid, User.credit_balance >= credits)
                           .values(credit_balance=User.credit_balance - credits).returning(User.credit_balance))
    bal = res.scalar_one_or_none()
    if bal is None:
        await db.rollback()
        have = (await db.execute(select(User.credit_balance).where(User.id == uid))).scalar_one()
        raise HTTPException(402, detail={"error": "insufficient credits", "credits": num(have), "needed": num(credits)})
    db.add(CreditTransaction(id=str(uuid.uuid4()), user_id=uid, transaction_type=TransactionType.APP_DEBIT,
                             credits_delta=-credits, description=f"Bazzy Music · {note}",
                             extra_data={"app": "music", "ref": ref}))
    return bal


def listen_place(request: Optional[Request]) -> dict:
    """Where a listen came from, by city: the visitor-location headers Cloudflare adds in front of Bazzy
    (Rules → Managed Transforms → "Add visitor location headers"). Rounded to a tenth of a degree, about
    10 km, so it marks a city, never an address. Empty when the headers aren't there (local dev)."""
    if request is None:
        return {}
    h = request.headers

    def coord(name: str) -> Optional[float]:
        try:
            return round(float(h.get(name, "")), 1)
        except ValueError:
            return None
    lat, lng = coord("cf-iplatitude"), coord("cf-iplongitude")
    city = (h.get("cf-ipcity") or "").strip()[:120] or None
    country = (h.get("cf-ipcountry") or "").strip().upper()[:2] or None
    if country in ("XX", "T1"):   # unknown, Tor
        country = None
    if lat is None or lng is None or not city:
        return {"country": country} if country else {}
    return {"city": city, "region": (h.get("cf-region") or "").strip()[:120] or None, "country": country, "lat": lat, "lng": lng}


@router.post("/tracks/{track_id}/play")
async def play(track_id: str, request: Request = None, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Listen to the whole song. Charges the song's price unless the fan already has it (bought, or
    listened in the last 24 hours); the artist's share is paid in the same transaction."""
    t, a, owner = await _listenable(db, track_id, me)
    if not owner:
        await ensure_copies(db, t)   # before charging: a song that can't play costs nothing
    has = (await _access(db, me, [t.id])).get(t.id)
    charged, balance, until = 0, me.credit_balance, None
    if not owner and not has:
        price = max(0, t.play_credits)
        ref = f"music:play:{uuid.uuid4().hex}"
        if price:
            balance = await _charge(db, me, price, f"{t.title} — {a.name}", ref)
        until = datetime.now(timezone.utc) + timedelta(hours=PLAY_HOURS)
        db.add(MusicAccess(user_id=me.id, track_id=t.id, kind="play", credits=price, expires_at=until))
        earned = 0
        if price:
            earned = await _pay_artist(db, t, a, price, ref)
        charged = price
        db.add(MusicListen(track_id=t.id, artist_id=a.id, user_id=me.id, credits=price,
                           earned=_sum_paid(earned), **listen_place(request)))
    if not owner:
        await db.execute(update(MusicTrack).where(MusicTrack.id == t.id).values(plays=MusicTrack.plays + 1))
    await db.commit()
    if has and has.get("kind") == "play":
        until = has["expires_at"]
    return {"url": file_url(t.audio_key if owner else t.listen_key, 6 * 3600), "type": t.audio_type if owner else COPY_TYPE,
            "charged": charged, "credits": balance,
            "access": "owner" if owner else (has or {}).get("kind", "play"),
            "expires_at": until.isoformat() if isinstance(until, datetime) else until}


class BuyIn(BaseModel):
    terms: str = Field("", max_length=20)   # the listening terms version the fan was shown and accepted


@router.post("/tracks/{track_id}/buy")
async def buy(track_id: str, req: Optional[BuyIn] = None, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    t, a, owner = await _listenable(db, track_id, me)
    if owner:
        return {"status": "owner", "charged": 0, "credits": me.credit_balance}
    if (await _access(db, me, [t.id])).get(t.id, {}).get("kind") == "buy":
        return {"status": "already_owned", "charged": 0, "credits": me.credit_balance}
    if not req or req.terms != LISTENING_TERMS:
        raise HTTPException(409, "Our listening terms have been updated. Refresh the page and try again.")
    ref = f"music:buy:{uuid.uuid4().hex}"
    bal = await _charge(db, me, t.buy_credits, f"Bought {t.title} — {a.name}", ref)
    db.add(MusicAccess(user_id=me.id, track_id=t.id, kind="buy", credits=t.buy_credits, terms_version=LISTENING_TERMS))
    await _pay_artist(db, t, a, t.buy_credits, ref)
    await db.commit()
    return {"status": "bought", "charged": t.buy_credits, "credits": bal}


@router.get("/library")
async def library(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Songs this fan bought or is listening to now."""
    now = datetime.now(timezone.utc)
    rows = (await db.execute(select(MusicAccess, MusicTrack, MusicArtist)
                             .join(MusicTrack, MusicAccess.track_id == MusicTrack.id)
                             .join(MusicArtist, MusicTrack.artist_id == MusicArtist.id)
                             .where(MusicAccess.user_id == me.id,
                                    or_(MusicAccess.expires_at.is_(None), MusicAccess.expires_at > now))
                             .order_by(MusicAccess.created_at.desc()).limit(300))).all()
    # One line per song; a purchase wins over a listen
    rows = sorted(rows, key=lambda x: x[0].kind != "buy")
    seen, out = set(), []
    for g, t, a in rows:
        if t.id in seen:
            continue
        seen.add(t.id)
        r = await db.get(MusicRelease, t.release_id)
        out.append({"track": track_out(t, access={"kind": g.kind}), "artist": artist_card(a),
                    "release": {"id": r.id, "title": r.title, "artwork_url": file_url(r.artwork_key)}})
    return out


# ── Artist studio ───────────────────────────────────────────────────────────────────────────────────

class RepIn(BaseModel):
    role: str = Field(..., min_length=1, max_length=60)
    name: str = Field(..., min_length=1, max_length=200)
    company: str = Field("", max_length=200)
    email: str = Field("", max_length=255)
    phone: str = Field("", max_length=40)
    territory: str = Field("", max_length=120)


class ArtistIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    slug: Optional[str] = Field(None, max_length=80)
    tagline: str = Field("", max_length=300)
    bio: str = Field("", max_length=8000)
    hometown: str = Field("", max_length=200)
    genres: list[str] = Field(default_factory=list, max_length=8)
    socials: dict[str, str] = Field(default_factory=dict)
    representation: list[RepIn] = Field(default_factory=list, max_length=20)
    is_published: bool = False


def _clean_url(u: str) -> str:
    u = (u or "").strip()[:500]
    if not u:
        return ""
    if not re.match(r"^https?://", u, re.I):
        u = "https://" + u.lstrip("/")
    p = urlparse(u)
    if not p.netloc or " " in u:
        raise HTTPException(400, f"{u} isn't a web address.")
    return u


@router.get("/me/role")
async def my_role(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Light check for the menu: is this account industry (an artist page of its own) or a fan.
    Industry gets the Admin link (heat map, analytics, credit counter); fans don't."""
    from app.api.routes.music_team import claim_invites, my_teams
    await claim_invites(db, me)   # an invite to someone's team links itself at sign-in
    a = (await db.execute(select(MusicArtist.slug).where(MusicArtist.user_id == me.id))).scalar_one_or_none()
    teams = await my_teams(db, me)
    staff, demo = is_staff(me), is_demo(me)
    if demo and not a:
        teams = [{"artist": artist_card(x), "role": "Demo", "access": "demo", "access_label": "Demo"} for x in await demo_artists(db)]
    label = (await db.execute(select(MusicLabel.id).where(MusicLabel.owner_id == me.id).union(
        select(MusicLabelMember.label_id).where(func.lower(MusicLabelMember.email) == me.email.lower())).limit(1))).first() is not None
    return {"industry": a is not None or bool(teams) or staff or demo, "artist_slug": a, "teams": teams, "staff": staff, "demo": demo, "label": label}


async def _show_deals(db: AsyncSession, a: MusicArtist, page: dict):
    """Mark the songs and releases under a label deal, so the studio can show the split and what's locked."""
    songs = (await db.execute(select(MusicTrack).where(MusicTrack.artist_id == a.id))).scalars().all()
    deals = await labels.deals_for(db, songs)
    marked = dict((await db.execute(select(MusicLabelRelease.release_id, MusicLabel.name).join(MusicLabel, MusicLabel.id == MusicLabelRelease.label_id)
                                    .where(MusicLabelRelease.release_id.in_([r["id"] for r in page["releases"]])))).all())
    names = {lb.id: lb for lb in (await db.execute(select(MusicLabel).where(MusicLabel.id.in_({d.label_id for d in deals.values()})))).scalars()}
    for r in page["releases"]:
        r["label_release"] = marked.get(r["id"])
        for t in r["tracks"]:
            if d := deals.get(t["id"]):
                t["deal"] = {"label": names[d.label_id].name, "kind": names[d.label_id].kind, "label_percent": d.label_bp / 100,
                             "artist_percent": (10_000 - d.label_bp) / 100}


@router.get("/me")
async def studio(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Everything for the artist studio. `artist` is null until they set up a page. A team member gets the
    artist they work for, with `access` saying what they can do there; `teams` lists every artist they work for."""
    from app.api.routes.music_team import claim_invites, my_teams
    await claim_invites(db, me)
    teams = await my_teams(db, me)
    if is_demo(me) and not teams:
        teams = [{"artist": artist_card(x), "role": "Demo", "access": "demo", "access_label": "Demo"} for x in await demo_artists(db)]
    try:
        a = await my_artist(db, me, "insights")
    except HTTPException:
        a = None
    if not a:
        return {"artist": None, "suggested_name": me.display_name or "", "teams": teams, "access": None, "staff": is_staff(me), "demo": is_demo(me)}
    acc = await team_access(db, me, a)
    page = await artist_page(a.slug, me, db)
    earned = sum(t.get("earned_credits", 0) for r in page["releases"] for t in r["tracks"])
    if acc in ("owner", "full", "staff"):
        await _show_deals(db, a, page)
    return {"artist": page, "earned_credits": earned, "access": acc, "teams": teams, "staff": is_staff(me), "demo": is_demo(me)}


@router.put("/me")
async def save_artist(req: ArtistIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = (await db.execute(select(MusicArtist).where(MusicArtist.user_id == me.id))).scalar_one_or_none()
    slug = _slugify(req.slug or req.name)
    clash = (await db.execute(select(MusicArtist.id).where(MusicArtist.slug == slug))).scalar_one_or_none()
    if clash and (not a or clash != a.id):
        if req.slug:
            raise HTTPException(409, f"music.bazzy.tv/a/{slug} is taken. Try another.")
        slug = f"{slug}-{uuid.uuid4().hex[:4]}"
    if not a:
        a = MusicArtist(user_id=me.id, name=req.name.strip(), slug=slug)
        db.add(a)
    socials = {k: _clean_url(v) for k, v in req.socials.items() if k in SOCIALS}
    a.name, a.slug = req.name.strip(), slug if (req.slug or not a.slug) else a.slug
    a.tagline, a.bio, a.hometown = req.tagline.strip(), req.bio.strip(), req.hometown.strip()
    a.genres = [g.strip()[:40] for g in req.genres if g.strip()]
    a.socials = {k: v for k, v in socials.items() if v}
    a.representation = [r.model_dump() | {"role": r.role.strip(), "name": r.name.strip()} for r in req.representation]
    a.is_published = req.is_published
    await db.commit()
    return await studio(me, db)


@router.post("/me/{which}")
async def artist_image(which: Literal["photo", "banner"], file: UploadFile = File(...),
                       me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await my_artist(db, me)
    is_loop = which == "banner" and os.path.splitext(file.filename or "")[1].lower() in LOOP_EXT
    tmp, ext = await _save_upload(file, LOOP_EXT if is_loop else IMAGE_EXT, MAX_LOOP_BYTES if is_loop else MAX_IMAGE_BYTES)
    try:
        key = _store(tmp, f"music/{a.id}/{which}-{uuid.uuid4().hex[:8]}{ext}")
    finally:
        tmp.unlink(missing_ok=True)
    setattr(a, f"{which}_key", key)
    await db.commit()
    return {"url": file_url(key)}


class ReleaseIn(BaseModel):
    title: str = Field(..., min_length=1, max_length=300)
    kind: Literal["single", "ep", "album"] = "single"
    release_date: Optional[str] = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    description: str = Field("", max_length=4000)
    label: str = Field("", max_length=200)
    upc: str = Field("", max_length=32)


class ReleaseEdit(BaseModel):
    title: Optional[str] = Field(None, min_length=1, max_length=300)
    kind: Optional[Literal["single", "ep", "album"]] = None
    release_date: Optional[str] = Field(None, pattern=r"^(\d{4}-\d{2}-\d{2})?$")
    description: Optional[str] = Field(None, max_length=4000)
    label: Optional[str] = Field(None, max_length=200)
    upc: Optional[str] = Field(None, max_length=32)
    track_order: Optional[list[str]] = None


async def _may_release(db: AsyncSession, me: User) -> MusicArtist:
    """The artist new releases go to. A label needs a deal that covers new music."""
    a = await my_artist(db, me, "release")
    if labels.acting_label.get():
        await labels.may_add(db, await labels.working_label(db, me, a), a)
    return a


@router.post("/releases", status_code=201)
async def create_release(req: ReleaseIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await _may_release(db, me)
    r = MusicRelease(id=str(uuid.uuid4()), artist_id=a.id, title=req.title.strip(), kind=req.kind, release_date=req.release_date,
                     description=req.description.strip(), label=req.label.strip(), upc=req.upc.strip(), source="upload")
    db.add(r)
    await db.flush()
    await labels.claim(db, r)
    await db.commit()
    return release_out(r, [])


@router.patch("/releases/{release_id}")
async def edit_release(release_id: str, req: ReleaseEdit, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a, r = await _own_release(db, me, release_id)
    for f in ("title", "kind", "description", "label", "upc"):
        v = getattr(req, f)
        if v is not None:
            setattr(r, f, v.strip() if isinstance(v, str) else v)
    if req.release_date is not None:
        r.release_date = req.release_date or None
    if req.track_order is not None:
        pos = {tid: i for i, tid in enumerate(req.track_order)}
        for t in r.tracks:
            t.position = pos.get(t.id, len(pos) + t.position)
    await db.commit()
    await db.refresh(r)
    return release_out(r, [track_out(t, owner=True) for t in r.tracks])


@router.post("/releases/{release_id}/artwork")
async def release_artwork(release_id: str, file: UploadFile = File(...), me: User = Depends(get_current_user),
                          db: AsyncSession = Depends(get_db)):
    a, r = await _own_release(db, me, release_id)
    tmp, ext = await _save_upload(file, IMAGE_EXT, MAX_IMAGE_BYTES)
    try:
        r.artwork_key = _store(tmp, f"music/{a.id}/{r.id}/artwork-{uuid.uuid4().hex[:8]}{ext}")
    finally:
        tmp.unlink(missing_ok=True)
    await db.commit()
    return {"artwork_url": file_url(r.artwork_key)}


def _songs_owned(r: MusicRelease):
    """A release goes out only when every song on it is confirmed as fully written and owned by the artist."""
    said = {t.id: (t.songwriting or {}).get("answer") for t in r.tracks}
    held = [t.title for t in r.tracks if said[t.id] == "others"]
    if held:
        raise HTTPException(400, f"“{held[0]}”{f' and {len(held) - 1} more' if len(held) > 1 else ''} can't be released yet: someone else wrote it or owns part of the song.")
    ask = [t.title for t in r.tracks if said[t.id] != "own"]
    if ask:
        raise HTTPException(400, f"Before releasing, say who wrote “{ask[0]}”{f' and {len(ask) - 1} more' if len(ask) > 1 else ''}.")


class SongwritingIn(BaseModel):
    track_ids: list[str] = Field(..., min_length=1, max_length=60)
    answer: Literal["own", "others"]
    terms: str = Field("", max_length=20)


@router.put("/releases/{release_id}/songwriting")
async def set_songwriting(release_id: str, req: SongwritingIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Who wrote these songs. "own": the artist wrote all of it and owns all of it, and lets Bazzy use it. "others": anyone
    else is involved, so it can't be released, and comes down if it's out. When the artist says so, a label can't change it."""
    a, r = await _own_release(db, me, release_id)
    if req.answer == "own" and req.terms != SONGWRITING_TERMS:
        raise HTTPException(409, "The songwriting terms have been updated. Refresh the page and read them again.")
    tracks = [t for t in r.tracks if t.id in set(req.track_ids)]
    if len(tracks) != len(set(req.track_ids)):
        raise HTTPException(404, "No such song")
    side = "label" if labels.acting_label.get() else "artist"
    if side == "label" and a.user_id and req.answer == "own":
        no = next((t for t in tracks if (t.songwriting or {}).get("answer") == "others" and t.songwriting.get("side") == "artist"), None)
        if no:
            raise HTTPException(403, f"{a.name} said someone else wrote or owns part of “{no.title}”. Only {a.name} can change that.")
    for t in tracks:
        t.songwriting = {"answer": req.answer, "side": side, "by": me.id, "at": datetime.now(timezone.utc).isoformat(), "terms": req.terms}
    down = req.answer == "others" and r.status == "published"
    if down:
        r.status = "draft"
    await db.commit()
    return {"status": r.status, "taken_down": down}


@router.post("/releases/{release_id}/publish")
async def publish(release_id: str, on: bool = True, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a, r = await _own_release(db, me, release_id)
    if on and not a.user_id:
        raise HTTPException(400, f"{a.name} has to accept your deal before this can be released.")
    await labels.guard(db, r, doing="release it or take it down")
    if on and await labels.release_label(db, r.id) and not await labels.release_deal(db, r):
        raise HTTPException(403, "The label took this release down when your deal ended.")
    if on:
        missing = []
        if not r.artwork_key:
            missing.append("artwork")
        if not any(t.audio_key for t in r.tracks):
            missing.append("at least one song")
        if r.status == "importing":
            missing.append("the Mazzy import to finish")
        if missing:
            raise HTTPException(400, "Before releasing, add " + " and ".join(missing) + ".")
        _songs_owned(r)
    r.status = "published" if on else "draft"
    if on and not r.release_date:
        r.release_date = datetime.now(timezone.utc).date().isoformat()
    await db.commit()
    return {"status": r.status, "artist_published": a.is_published}


async def _has_sales(db: AsyncSession, track_ids: list[str]) -> bool:
    if not track_ids:
        return False
    return bool((await db.execute(select(func.count()).select_from(MusicAccess).where(MusicAccess.track_id.in_(track_ids)))).scalar())


@router.delete("/releases/{release_id}", status_code=204)
async def delete_release(release_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a, r = await _own_release(db, me, release_id)
    if await _has_sales(db, [t.id for t in r.tracks]):
        raise HTTPException(409, "Fans have paid for songs on this release, so it stays on their shelves. Unpublish it instead.")
    await labels.guard(db, r, r.tracks, "delete it")
    await db.delete(r)
    await db.commit()


@router.post("/releases/{release_id}/tracks", status_code=201)
async def add_track(release_id: str, file: UploadFile = File(...), title: str = Form(""), songwriting: str = Form(""),
                    me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a, r = await _own_release(db, me, release_id)
    await labels.guard(db, r, doing="add songs")
    if r.status == "published" and songwriting != SONGWRITING_TERMS:     # it would be out the moment it lands
        raise HTTPException(400, "This release is out, so confirm who wrote the song before adding it.")
    if len(r.tracks) >= 60:
        raise HTTPException(400, "A release can hold up to 60 songs.")
    tmp, ext = await _save_upload(file, AUDIO_EXT | {".qta"}, MAX_AUDIO_BYTES)
    if ext == ".qta":
        tmp, ext = await asyncio.to_thread(_voice_memo_to_m4a, tmp), ".m4a"
    t = MusicTrack(release_id=r.id, artist_id=a.id, position=len(r.tracks),
                   title=(title.strip() or _title_from(file.filename or "Untitled"))[:300],
                   play_credits=settings.MUSIC_PLAY_CREDITS, buy_credits=settings.MUSIC_BUY_CREDITS,
                   audio_type=_audio_type(ext), duration_sec=_duration(tmp),
                   credits=[{"name": a.name, "role": "Primary artist"}])
    if songwriting == SONGWRITING_TERMS:
        t.songwriting = {"answer": "own", "side": "label" if labels.acting_label.get() else "artist", "by": me.id,
                         "at": datetime.now(timezone.utc).isoformat(), "terms": songwriting}
    try:
        t.audio_key = _store(tmp, f"music/{a.id}/{r.id}/{uuid.uuid4().hex[:12]}{ext}")
        await make_copies(t, tmp)   # if it fails, the first play tries again
    finally:
        tmp.unlink(missing_ok=True)
    db.add(t)
    await labels.stamp(db, [t])
    await db.commit()
    return track_out(t, owner=True)


def _voice_memo_to_m4a(src: Path) -> Path:
    """Newer iPhones save some Voice Memos as .qta (QuickTime audio), which browsers can't play. Same sound in an .m4a:
    moved across untouched when it is AAC or Apple Lossless, otherwise saved as Apple Lossless. Removes src."""
    import subprocess
    fd, name = tempfile.mkstemp(suffix=".m4a", dir=_tmpdir())
    os.close(fd)
    out = Path(name)
    try:
        for codec in ("copy", "alac"):
            try:
                r = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(src), "-map", "0:a:0", "-vn",
                                    "-c:a", codec, "-movflags", "+faststart", "-f", "ipod", str(out)], capture_output=True, timeout=600)
            except (OSError, subprocess.TimeoutExpired):
                break
            if r.returncode == 0 and _duration(out) is not None:
                return out
        out.unlink(missing_ok=True)
        raise HTTPException(400, "Bazzy couldn't read that voice memo. In Voice Memos, share it as a regular audio file (.m4a) and try again.")
    finally:
        src.unlink(missing_ok=True)


def _title_from(name: str) -> str:
    """"02 - Night Drive (mix 3).wav" → "Night Drive (mix 3)" """
    stem = os.path.splitext(os.path.basename(name))[0]
    return re.sub(r"^\s*\d{1,3}\s*[-_.)]\s*", "", stem).strip() or stem


def _duration(path: Path) -> Optional[int]:
    """Seconds, read with ffprobe when it's installed (it is in the API image)."""
    import subprocess
    try:
        out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                             capture_output=True, text=True, timeout=30)
        return int(float(out.stdout.strip())) if out.returncode == 0 and out.stdout.strip() else None
    except Exception:
        return None


class CreditIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    role: str = Field(..., min_length=1, max_length=80)
    # Optional and private: if it belongs to a Bazzy member, their name becomes a contact link on the song.
    email: Optional[str] = Field(None, max_length=255)
    member_id: Optional[str] = Field(None, max_length=36)   # an existing name-confirmed link, sent back unchanged


class PublishingIn(BaseModel):
    publisher: str = Field(..., min_length=1, max_length=200)   # the writer or publisher being paid
    company: str = Field("", max_length=200)
    pro: str = Field("", max_length=40)                         # ASCAP, BMI, SESAC, GMR, PRS, SOCAN…
    ipi: str = Field("", max_length=20)
    percent: float = Field(..., gt=0, le=100)
    email: Optional[str] = Field(None, max_length=255)          # private: approves sync deals and is paid


class MasterIn(BaseModel):
    owner: str = Field("", max_length=200)                      # who owns the recording; empty clears it
    email: Optional[str] = Field(None, max_length=255)          # private approver (empty = the artist's account)
    percent: float = Field(50, ge=0, le=100)                    # master side's share of a sync fee


class TrackEdit(BaseModel):
    title: Optional[str] = Field(None, min_length=1, max_length=300)
    isrc: Optional[str] = Field(None, pattern=r"^([A-Za-z]{2}-?[A-Za-z0-9]{3}-?\d{2}-?\d{5})?$")
    iswc: Optional[str] = Field(None, pattern=r"^([Tt][-. ]?\d{3}[-. ]?\d{3}[-. ]?\d{3}[-. ]?\d)?$")
    p_line: Optional[str] = Field(None, max_length=300)
    c_line: Optional[str] = Field(None, max_length=300)
    explicit: Optional[bool] = None
    play_credits: Optional[Decimal] = Field(None, ge=0, le=100, decimal_places=3)    # fractions allowed: 1.5 = 1½¢
    buy_credits: Optional[Decimal] = Field(None, ge=0, le=5000, decimal_places=3)
    credits: Optional[list[CreditIn]] = Field(None, max_length=80)
    publishing: Optional[list[PublishingIn]] = Field(None, max_length=30)
    master: Optional[MasterIn] = None
    publishing_share: Optional[float] = Field(None, ge=0, le=100)   # % of each listen/purchase paid to publishers first


EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


async def _resolve_credits(db: AsyncSession, credits: list["CreditIn"], before: list[dict] | None = None) -> list[dict]:
    """Keep each credit's private email and link it to the Bazzy member who owns that email, if any.
    A link the artist confirmed by name (no email) stays as long as the credit keeps that name."""
    emails = set()
    for c in credits:
        e = (c.email or "").strip().lower()
        if e and not EMAIL_RE.match(e):
            raise HTTPException(400, f"“{c.email}” (credit for {c.name.strip()}) isn't an email address.")
        if e:
            emails.add(e)
    members = {}
    if emails:
        rows = (await db.execute(select(User.id, User.email).where(
            func.lower(User.email).in_(emails), User.is_active.is_(True), User.is_verified.is_(True)))).all()
        members = {em.lower(): uid for uid, em in rows}
    kept = {(b.get("name") or "").strip().lower(): b["user_id"] for b in (before or []) if b.get("user_id") and not b.get("email")}
    out = []
    for c in credits:
        d = {"name": c.name.strip(), "role": c.role.strip()}
        e = (c.email or "").strip().lower()
        if e:
            d["email"] = e
            if e in members:
                d["user_id"] = members[e]
        elif c.member_id and kept.get(d["name"].lower()) == c.member_id:
            d["user_id"] = c.member_id
        out.append(d)
    return out


async def _keep_the_deal(db: AsyncSession, a: MusicArtist, t: MusicTrack, req: TrackEdit):
    """On a song under a label deal, the money terms are what the artist accepted. The label sets the price; neither
    side moves the publishing share or the master; and songwriters already listed are the artist's to change."""
    deal = await labels.deal_for(db, t)
    acting = labels.acting_label.get()
    if acting and a.user_id and req.publishing is not None and t.publishing:
        now = [(p.publisher.strip(), p.percent, (p.email or "").strip().lower()) for p in req.publishing]
        if now != [(p["publisher"], p["percent"], p.get("email") or "") for p in t.publishing]:
            raise HTTPException(403, "The songwriters and publishers are already filled in. Only the artist can change them.")
    if not deal:
        return
    lb = await db.get(MusicLabel, deal.label_id)
    if not acting and any(getattr(req, f) is not None and Decimal(str(getattr(req, f))) != Decimal(str(getattr(t, f))) for f in ("play_credits", "buy_credits")):
        raise HTTPException(403, f"{lb.name} sets the price of this song.")
    if req.publishing_share is not None and int(round(req.publishing_share * 100)) != deal.pub_bp:
        raise HTTPException(403, f"The publishing share is part of the deal with {lb.name}. It changes when both sides agree new terms.")
    if req.master is not None and lb.kind == "label":
        m = t.master or {}
        if (req.master.owner.strip(), (req.master.email or "").strip().lower(), float(req.master.percent)) != (m.get("owner", ""), m.get("email", ""), float(m.get("percent", 50))):
            raise HTTPException(403, f"{lb.name} owns this recording under your deal, so the master can't be changed here.")


@router.patch("/tracks/{track_id}")
async def edit_track(track_id: str, req: TrackEdit, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a, t = await _own_track(db, me, track_id)
    await _keep_the_deal(db, a, t, req)
    if req.title is not None:
        t.title = req.title.strip()
    if req.isrc is not None:
        t.isrc = req.isrc.replace("-", "").upper() or None
    if req.iswc is not None:
        d = re.sub(r"\D", "", req.iswc)
        t.iswc = f"T-{d[:3]}.{d[3:6]}.{d[6:9]}-{d[9]}" if d else None
    for f in ("p_line", "c_line"):
        v = getattr(req, f)
        if v is not None:
            setattr(t, f, re.sub(r"^\s*[℗©]\s*", "", v).strip() or None)
    for f in ("explicit", "play_credits", "buy_credits"):
        if getattr(req, f) is not None:
            setattr(t, f, getattr(req, f))
    if req.credits is not None:
        t.credits = await _resolve_credits(db, req.credits, t.credits)
    if req.publishing is not None:
        total = round(sum(p.percent for p in req.publishing), 2)
        if req.publishing and total > 100:
            raise HTTPException(400, f"Publishing adds up to {total:g}%. It can't be more than 100%.")
        pubs = []
        for p in req.publishing:
            d = p.model_dump() | {"publisher": p.publisher.strip()}
            e = (p.email or "").strip().lower()
            if e and not EMAIL_RE.match(e):
                raise HTTPException(400, f"“{p.email}” (publishing for {d['publisher']}) isn't an email address.")
            if e:
                d["email"] = e
            else:
                d.pop("email", None)
            pubs.append(d)
        t.publishing = pubs
    if req.master is not None:
        e = (req.master.email or "").strip().lower()
        if e and not EMAIL_RE.match(e):
            raise HTTPException(400, f"“{req.master.email}” (master owner) isn't an email address.")
        owner_name = req.master.owner.strip()
        t.master = ({"owner": owner_name, "percent": req.master.percent} | ({"email": e} if e else {})) if owner_name else {}
    if req.publishing_share is not None:
        t.pub_share_bp = int(round(req.publishing_share * 100))
    if req.publishing is not None or req.title is not None:
        await rebuild_publishing_sheet(db, t, a.user_id)
    await db.commit()
    sheet = await sheet_for(db, a.user_id, "music", t.id)
    return track_out(t, sheet, owner=True) | {"split_sheet_id": sheet.id if sheet else None}


@router.delete("/tracks/{track_id}", status_code=204)
async def delete_track(track_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a, t = await _own_track(db, me, track_id)
    if await _has_sales(db, [t.id]):
        raise HTTPException(409, "Fans have paid for this song, so it stays. Unpublish the release instead.")
    await labels.guard(db, await db.get(MusicRelease, t.release_id), [t], "delete it")
    await db.delete(t)
    await db.commit()


class ReviewIn(BaseModel):
    outlet: str = Field(..., min_length=1, max_length=200)
    author: str = Field("", max_length=200)
    headline: str = Field("", max_length=300)
    excerpt: str = Field("", max_length=600)
    url: str = Field("", max_length=1000)
    rating: str = Field("", max_length=40)
    published_on: Optional[str] = Field(None, pattern=r"^(\d{4}-\d{2}-\d{2})?$")
    release_id: Optional[str] = None


@router.post("/reviews", status_code=201)
async def add_review(req: ReviewIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await my_artist(db, me)
    if req.release_id:
        await _own_release(db, me, req.release_id)
    v = MusicReview(artist_id=a.id, release_id=req.release_id or None, outlet=req.outlet.strip(), author=req.author.strip(),
                    headline=req.headline.strip(), excerpt=req.excerpt.strip(), url=_clean_url(req.url),
                    rating=req.rating.strip(), published_on=req.published_on or None)
    db.add(v)
    await db.commit()
    return review_out(v)


@router.delete("/reviews/{review_id}", status_code=204)
async def delete_review(review_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await my_artist(db, me)
    v = await db.get(MusicReview, review_id)
    if not v or v.artist_id != a.id:
        raise HTTPException(404, "No such review")
    await db.delete(v)
    await db.commit()


class VideoIn(BaseModel):
    title: str = Field(..., min_length=1, max_length=300)
    kind: Literal["music_video", "concert"] = "music_video"
    url: str = Field(..., min_length=1, max_length=1000)
    thumbnail: str = Field("", max_length=1000)


@router.post("/videos", status_code=201)
async def add_video(req: VideoIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await my_artist(db, me)
    v = MusicVideo(artist_id=a.id, title=req.title.strip(), kind=req.kind, url=_clean_url(req.url),
                   thumbnail=_clean_url(req.thumbnail) or None)
    db.add(v)
    await db.commit()
    return video_out(v)


@router.delete("/videos/{video_id}", status_code=204)
async def delete_video(video_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await my_artist(db, me)
    v = await db.get(MusicVideo, video_id)
    if not v or v.artist_id != a.id:
        raise HTTPException(404, "No such video")
    await db.delete(v)
    await db.commit()


# ── Push a Mazzy playlist from BazzyBox ───────────────────────────────────────────────────────────────

class MazzyIn(BaseModel):
    url: str = Field(..., min_length=10, max_length=500)       # the playlist's share link: https://box.bazzy.tv/p/<token>
    title: str = Field("", max_length=300)
    kind: Literal["single", "ep", "album"] = "album"


def mazzy_base(url: str) -> tuple[str, str]:
    """Only BazzyBox share links, so this can't be pointed at anything else on the network."""
    p = urlparse(url.strip())
    m = re.match(r"^/p/([A-Za-z0-9_-]{8,128})/?$", p.path)
    hosts = {h.strip().lower() for h in settings.MAZZY_HOSTS.split(",") if h.strip()}
    if p.scheme != "https" or (p.hostname or "").lower() not in hosts or not m:
        raise HTTPException(400, "Paste the Mazzy playlist's share link, like https://box.bazzy.tv/p/…")
    return f"https://{p.hostname}", m.group(1)


async def _fetch_tsv(base: str, token: str, kind: str = "audio") -> list[tuple[int, str, str]]:
    import httpx
    async with httpx.AsyncClient(timeout=30, follow_redirects=False) as c:
        r = await c.get(f"{base}/p/{token}/tracks.tsv")
    if r.status_code != 200:
        raise HTTPException(400, "That Mazzy link isn't shared any more. Turn its link on in BazzyBox and try again.")
    rows = []
    for line in r.text.splitlines():
        parts = line.split("\t")
        if len(parts) >= 4 and parts[1] == kind and parts[0].isdigit():
            rows.append((int(parts[0]), parts[3], parts[2]))
    return rows


@router.post("/import/mazzy", status_code=202)
async def import_mazzy(req: MazzyIn, bg: BackgroundTasks, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Make a draft release from a Mazzy playlist (or a BazzyBox folder published as one): its songs, in order,
    and its cover as the artwork. Its videos go on the artist page (music videos, or concerts when the name
    says live/concert), playing straight from BazzyBox at full quality. Songs copy in the background; the
    release says "importing" until done."""
    a = await _may_release(db, me)
    base, token = mazzy_base(req.url)
    rows = await _fetch_tsv(base, token)
    if not rows:
        raise HTTPException(400, "That playlist has no songs in it (Bazzy Music takes the audio; videos stay in Mazzy).")
    if len(rows) > 60:
        raise HTTPException(400, "A release can hold up to 60 songs. Split the playlist.")
    r = MusicRelease(id=str(uuid.uuid4()), artist_id=a.id, title=(req.title.strip() or "New release")[:300], kind=req.kind,
                     status="importing", source=f"{base}/p/{token}")
    db.add(r)
    await db.flush()
    await labels.claim(db, r)
    await db.commit()
    # A label adds the songs. Videos go on the artist's own page, which stays the artist's.
    videos = [] if labels.acting_label.get() else await _fetch_tsv(base, token, "video")
    if videos:
        top = (await db.execute(select(func.coalesce(func.max(MusicVideo.position), -1)).where(MusicVideo.artist_id == a.id))).scalar_one()
        have = set((await db.execute(select(MusicVideo.url).where(MusicVideo.artist_id == a.id))).scalars())
        for i, (index, name, _size) in enumerate(videos[:20]):
            url = f"{base}/p/{token}/t/{index}/{quote(name)}"
            if url in have:
                continue
            title = _title_from(name)[:300]
            db.add(MusicVideo(artist_id=a.id, title=title, url=url, position=top + 1 + i,
                              kind="concert" if re.search(r"\b(live|concert|show|session)\b", title, re.I) else "music_video"))
        await db.commit()
    bg.add_task(_copy_mazzy, r.id, a.id, base, token, rows)
    return {"release_id": r.id, "status": "importing", "songs": len(rows), "videos": min(len(videos), 20)}


async def _copy_mazzy(release_id: str, artist_id: str, base: str, token: str, rows: list[tuple[int, str, str]]):
    import httpx
    from app.api.routes.music_catalog import fill_release, fill_song
    async with AsyncSessionLocal() as db:
        r = await db.get(MusicRelease, release_id)
        a = await db.get(MusicArtist, artist_id)
        if not r or not a:
            return
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(60, read=300), follow_redirects=False) as c:
                cover = await c.get(f"{base}/p/{token}/cover")
                ctype = cover.headers.get("content-type", "")
                if cover.status_code == 200 and ctype.startswith("image/") and len(cover.content) <= MAX_IMAGE_BYTES:
                    ext = {"image/png": ".png", "image/webp": ".webp"}.get(ctype.split(";")[0], ".jpg")
                    tmp = Path(tempfile.mkstemp(suffix=ext, dir=_tmpdir())[1])
                    tmp.write_bytes(cover.content)
                    try:
                        r.artwork_key = _store(tmp, f"music/{a.id}/{r.id}/artwork-mazzy{ext}")
                    finally:
                        tmp.unlink(missing_ok=True)
                for pos, (index, name, _size) in enumerate(rows):
                    ext = os.path.splitext(name)[1].lower()
                    if ext not in AUDIO_EXT:
                        ext = ".mp3"
                    tmp = Path(tempfile.mkstemp(suffix=ext, dir=_tmpdir())[1])
                    try:
                        size = 0
                        async with c.stream("GET", f"{base}/p/{token}/t/{index}/{quote(name)}") as resp:
                            if resp.status_code != 200:
                                continue
                            with open(tmp, "wb") as out:
                                async for chunk in resp.aiter_bytes(1024 * 1024):
                                    size += len(chunk)
                                    if size > MAX_AUDIO_BYTES:
                                        raise ValueError(f"{name} is over {MAX_AUDIO_BYTES // (1024 * 1024)} MB")
                                    out.write(chunk)
                        t = MusicTrack(release_id=r.id, artist_id=a.id, position=pos, title=_title_from(name)[:300],
                                          audio_key=_store(tmp, f"music/{a.id}/{r.id}/{uuid.uuid4().hex[:12]}{ext}"),
                                          audio_type=_audio_type(ext), duration_sec=_duration(tmp),
                                          play_credits=settings.MUSIC_PLAY_CREDITS, buy_credits=settings.MUSIC_BUY_CREDITS,
                                          credits=[{"name": a.name, "role": "Primary artist"}])
                        tags = song_tags.read((await asyncio.to_thread(song_tags.probe, tmp))["tags"])
                        fill_song(t, tags)
                        fill_release(r, tags)
                        await make_copies(t, tmp)
                        db.add(t)
                        await labels.stamp(db, [t])
                        await db.commit()
                    finally:
                        tmp.unlink(missing_ok=True)
            r.status = "draft"
        except Exception as e:  # keep whatever copied; the artist can retry or add the rest by hand
            r.status = "draft"
            r.description = ((r.description or "") + f"\n[Mazzy import stopped: {type(e).__name__}]").strip()
        await db.commit()


# ── Reaching someone from a song's credits ─────────────────────────────────────────────────────────────────
# Anonymous both ways: Bazzy emails the message on; neither side sees the other's address, and every email
# carries a reply link (no sign-in needed) that keeps the conversation going the same way.
# Limits keep well-known people from being swamped. They count NEW contacts only; replies in a conversation
# someone started with you are always let through:
#   • each member picks how many new messages a day they'll take (3, 10 or 25; default 10);
#   • one new message a day from the same person to the same person;
#   • each sender can start 10 conversations a day in all.

CONTACT_PREFS = ("message", "email", "none")
DAILY_LIMITS = (3, 10, 25)
SENDER_DAILY = 10
PAIR_DAILY = 1
REPLY_TYP = "music_reply"
REPLY_DAYS = 60


class ContactPrefIn(BaseModel):
    contact_pref: Optional[Literal["message", "email", "none"]] = None
    contact_daily_limit: Optional[Literal[3, 10, 25]] = None
    artist_messages: Optional[bool] = None   # hellos and tour questions from artists they listen to


class MemberMessageIn(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000)
    track_id: Optional[str] = Field(None, max_length=36)
    kind: Literal["message", "hire"] = "message"     # "hire": a booking / work inquiry, flagged in their inbox
    subject: str = Field("", max_length=150)


class ReplyIn(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000)


async def _member(db: AsyncSession, user_id: str) -> User:
    u = await db.get(User, user_id)
    if not u or not u.is_active:
        raise HTTPException(404, "That person isn't on Bazzy anymore.")
    return u


async def _new_contacts(db: AsyncSession, since: datetime, *, sender: str | None = None, recipient: str | None = None) -> int:
    q = select(func.count()).select_from(MusicMessage).where(MusicMessage.reply_to_id.is_(None), MusicMessage.created_at >= since)
    if sender:
        q = q.where(MusicMessage.sender_id == sender)
    if recipient:
        q = q.where(MusicMessage.recipient_id == recipient)
    return (await db.execute(q)).scalar_one()


def _day_ago() -> datetime:
    return datetime.now(timezone.utc) - timedelta(days=1)


def _limit(u: User) -> int:
    return u.contact_daily_limit if u.contact_daily_limit in DAILY_LIMITS else 10


def reply_link(m: MusicMessage) -> str:
    """The link in a delivered message: whoever got it can answer without either side's email showing."""
    tok = create_access_token({"sub": m.recipient_id, "mid": m.id, "typ": REPLY_TYP}, timedelta(days=REPLY_DAYS))
    return f"{settings.MUSIC_SITE_URL.rstrip('/')}/reply?t={tok}"


DEMO_MAIL_DOMAIN = "@demo.bazzy.tv"   # invented demo people: no email; they answer in the Bazzy inbox themselves


def _is_demo_person(u: Optional[User]) -> bool:
    return bool(u and u.email and u.email.lower().endswith(DEMO_MAIL_DOMAIN))


# A closed demo loop: write to an invented demo person through a song's credits (or reply to one) and they
# answer in your Bazzy inbox a little later, in the spirit of what you sent. Nothing leaves Bazzy.
_DEMO_ANSWERS = {
    "hire": ["Thanks for reaching out{about}! I'm open in the next few weeks. What's the timeline and budget?",
             "Love that you found me through the credits{about}. Send me a reference track and dates and I'll quote you.",
             "Sounds great. I usually do this as a flat fee per song; happy to talk. When do you need it?"],
    "sync": ["Thanks for the interest{about}. Master and publishing are both set on the song, so the rate on the page works for us.",
             "Appreciate the offer{about}! Can you tell me a little more about the campaign and where it will run?"],
    "vip":  ["You're the best, thanks for being in the VIP crew 🙏", "See you at the show! I'll play that one for you."],
    "message": ["Hey, thanks for the message{about}! Means a lot.", "Appreciate you reaching out. Let's keep in touch here.",
                "Thank you! Happy to connect{about}."],
}
_DEMO_FOLLOWUPS = ["Perfect, talk soon.", "Got it, thanks!", "Sounds good to me. 🙌", "Great, let's do it."]


def _demo_answer(sender_id: str, demo_id: str, reply_to_id: str, kind: str, subject: Optional[str], track_id: Optional[str], about: str,
                 first: bool):
    """A demo person answers after 15–45 seconds (fire and forget; on its own database session)."""
    import asyncio, random
    from app.db.database import AsyncSessionLocal

    async def run():
        await asyncio.sleep(random.uniform(15, 45))
        try:
            async with AsyncSessionLocal() as db:
                pool = _DEMO_ANSWERS.get(kind) or _DEMO_ANSWERS["message"]
                text = (random.choice(pool) if first else random.choice(_DEMO_FOLLOWUPS)).replace("{about}", about)
                db.add(MusicMessage(id=str(uuid.uuid4()), sender_id=demo_id, recipient_id=sender_id, track_id=track_id,
                                    reply_to_id=reply_to_id, kind=kind if kind in _DEMO_ANSWERS else "message", subject=subject, text=text))
                await db.commit()
        except Exception:
            pass   # a demo nicety: never let it disturb anything real

    try:
        asyncio.get_running_loop().create_task(run())
    except RuntimeError:
        pass


async def _deliver(db: AsyncSession, m: MusicMessage, sender: User, recipient: User, about: str, is_reply: bool):
    """Email the message on (with a private reply link). It's also in both people's Bazzy inbox."""
    from app.services import mailer
    if _is_demo_person(recipient):
        if not _is_demo_person(sender):
            _demo_answer(sender.id, recipient.id, m.id, m.kind or "message", m.subject, m.track_id, about, first=not is_reply)
        return
    who = sender.display_name or "A Bazzy member"
    link = reply_link(m)
    inbox = f"{settings.MUSIC_SITE_URL.rstrip('/')}/messages"
    if is_reply:
        head = f"{who} replied on Bazzy Music{about}"
    elif m.kind == "hire":
        head = f"Work inquiry from {who}" + (f": {m.subject}" if m.subject else about)
    else:
        head = (f"{who}: {m.subject}" if m.subject else f"{who} sent you a message on Bazzy Music{about}")
    text = (f"{head}\n\n{m.text}\n\nReply here (your email stays private): {link}\n"
            f"Or open your Bazzy inbox: {inbox}\n\n"
            f"Bazzy passes messages on without showing anyone's email address. "
            f"To change who can reach you, or how many messages a day you take, go to My music at music.bazzy.tv/library#contact.")
    body = html.escape(m.text).replace("\n", "<br>")
    await mailer.send(recipient.email, head, text, mailer.button_html(html.escape(head), body, "Reply privately", html.escape(link)))


@router.get("/contact/me")
async def my_contact(me: User = Depends(get_current_user)):
    """How people reach me from a credit on a song."""
    return {"contact_pref": me.contact_pref or "message", "contact_daily_limit": _limit(me),
            "email": me.email, "limits": list(DAILY_LIMITS),
            "artist_messages": me.artist_messages is not False}


@router.put("/contact/me")
async def set_my_contact(req: ContactPrefIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    if req.contact_pref is not None:
        me.contact_pref = req.contact_pref
    if req.contact_daily_limit is not None:
        me.contact_daily_limit = req.contact_daily_limit
    if req.artist_messages is not None:
        me.artist_messages = req.artist_messages
    await db.commit()
    return await my_contact(me)


@router.get("/members/{user_id}/contact")
async def member_contact(user_id: str, user: Optional[User] = Depends(optional_user), db: AsyncSession = Depends(get_db)):
    """What a credit link offers: a private Bazzy message, their email (only if they chose to show it), or
    nothing. `open` is false when they've had all the new messages they take today, or you've already
    written to them today."""
    u = await _member(db, user_id)
    via = u.contact_pref if u.contact_pref in CONTACT_PREFS else "message"
    a = (await db.execute(select(MusicArtist).where(MusicArtist.user_id == u.id, MusicArtist.is_published.is_(True)))).scalar_one_or_none()
    d = {"member_id": u.id, "name": u.display_name or (a.name if a else "Bazzy member"), "via": via,
         "artist_slug": a.slug if a else None, "open": via != "none", "reason": None}
    if via == "email":
        d["email"] = u.email
    if via != "none":
        since = _day_ago()
        if await _new_contacts(db, since, recipient=u.id) >= _limit(u):
            d["open"], d["reason"] = False, "busy"
        elif user and await _new_contacts(db, since, sender=user.id, recipient=u.id) >= PAIR_DAILY:
            d["open"], d["reason"] = False, "sent_today"
    return d


@router.post("/members/{user_id}/message", status_code=202)
async def message_member(user_id: str, req: MemberMessageIn, me: User = Depends(get_current_user),
                         db: AsyncSession = Depends(get_db)):
    """Start a conversation with someone credited on a song. Bazzy delivers it; neither email is shown."""
    u = await _member(db, user_id)
    who = u.display_name or "This member"
    if u.id == me.id:
        raise HTTPException(400, "That's you.")
    if u.contact_pref == "none":
        raise HTTPException(403, f"{who} isn't taking messages right now.")
    since = _day_ago()
    if await _new_contacts(db, since, sender=me.id, recipient=u.id) >= PAIR_DAILY:
        raise HTTPException(429, f"You've already written to {who} today. If they reply, you can keep talking.")
    if await _new_contacts(db, since, recipient=u.id) >= _limit(u):
        raise HTTPException(429, f"{who} has had all the messages they take today. Try again tomorrow.")
    if await _new_contacts(db, since, sender=me.id) >= SENDER_DAILY:
        raise HTTPException(429, f"You can start {SENDER_DAILY} conversations a day. Try again tomorrow.")
    about = ""
    t = await db.get(MusicTrack, req.track_id) if req.track_id else None
    if t:
        about = f" about “{t.title}”"
    m = MusicMessage(id=str(uuid.uuid4()), sender_id=me.id, recipient_id=u.id, track_id=t.id if t else None,
                     kind=req.kind, subject=req.subject.strip() or None, text=req.text.strip())
    db.add(m)
    await db.commit()
    await _deliver(db, m, me, u, about, is_reply=False)
    return {"status": "sent", "to": u.display_name or "Bazzy member"}


async def _from_reply_token(db: AsyncSession, token: str) -> tuple[MusicMessage, User, User]:
    """The message a reply link answers, who is answering (it was sent to them) and who gets the reply."""
    try:
        p = jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
    except JWTError:
        raise HTTPException(400, "This reply link has expired. Ask them to write again.")
    if p.get("typ") != REPLY_TYP or not p.get("mid"):
        raise HTTPException(400, "This reply link isn't valid.")
    m = await db.get(MusicMessage, p["mid"])
    if not m or m.recipient_id != p.get("sub"):
        raise HTTPException(404, "This conversation is gone.")
    me, them = await db.get(User, m.recipient_id), await db.get(User, m.sender_id)
    if not me or not them or not me.is_active or not them.is_active:
        raise HTTPException(404, "That person isn't on Bazzy anymore.")
    return m, me, them


@router.get("/reply")
async def reply_view(t: str, db: AsyncSession = Depends(get_db)):
    """What the reply page shows: who wrote, what they said, and the song it's about."""
    m, me, them = await _from_reply_token(db, t)
    track = await db.get(MusicTrack, m.track_id) if m.track_id else None
    return {"from_name": them.display_name or "A Bazzy member", "to_name": me.display_name or "", "text": m.text,
            "track_title": track.title if track else None,
            "sent_at": m.created_at.isoformat() if m.created_at else None}


@router.post("/reply", status_code=202)
async def reply_send(t: str, req: ReplyIn, db: AsyncSession = Depends(get_db)):
    """Answer a message from its reply link. Replies aren't new contacts, so the daily limits don't apply;
    a short burst limit keeps a leaked link from being used to flood someone."""
    m, me, them = await _from_reply_token(db, t)
    recent = (await db.execute(select(func.count()).select_from(MusicMessage).where(
        MusicMessage.sender_id == me.id, MusicMessage.recipient_id == them.id,
        MusicMessage.created_at >= datetime.now(timezone.utc) - timedelta(hours=1)))).scalar_one()
    if recent >= 20:
        raise HTTPException(429, "That's a lot of messages in an hour. Give it a little time.")
    track = await db.get(MusicTrack, m.track_id) if m.track_id else None
    r = MusicMessage(id=str(uuid.uuid4()), sender_id=me.id, recipient_id=them.id, track_id=m.track_id,
                     reply_to_id=m.id, kind=m.kind, subject=m.subject, text=req.text.strip())
    db.add(r)
    await db.commit()
    await _deliver(db, r, me, them, f" about “{track.title}”" if track else "", is_reply=True)
    return {"status": "sent", "to": them.display_name or "Bazzy member"}


# ── Inbox (like LinkedIn messages) ────────────────────────────────────────────────────────────────────────
# Every message also lives here, grouped into one conversation per person. Writing back in a conversation
# the other person started is a reply (no daily limits); writing first goes through the same limits as the
# credit link.

class InboxSendIn(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000)
    kind: Literal["message", "hire"] = "message"
    subject: str = Field("", max_length=150)
    track_id: Optional[str] = Field(None, max_length=36)


def _person(u: User, slugs: dict[str, str]) -> dict:
    return {"member_id": u.id, "name": u.display_name or "Bazzy member", "artist_slug": slugs.get(u.id),
            "demo": u.email.lower().endswith(DEMO_MAIL_DOMAIN)}


async def _artist_slugs(db: AsyncSession, ids: set[str]) -> dict[str, str]:
    if not ids:
        return {}
    rows = (await db.execute(select(MusicArtist.user_id, MusicArtist.slug).where(
        MusicArtist.user_id.in_(ids), MusicArtist.is_published.is_(True)))).all()
    return {uid: slug for uid, slug in rows}


def _msg_out(m: MusicMessage, me_id: str, titles: dict[str, str]) -> dict:
    return {"id": m.id, "from_me": m.sender_id == me_id, "text": m.text, "kind": m.kind or "message", "blast_id": m.blast_id,
            "subject": m.subject, "track_id": m.track_id, "track_title": titles.get(m.track_id or ""),
            "at": m.created_at.isoformat() if m.created_at else None, "read": bool(m.read_at) or m.sender_id == me_id}


async def _my_vip_artist(db: AsyncSession, my_id: str, their_user_id: str) -> Optional[MusicArtist]:
    """Their artist page, if I'm one of their VIPs."""
    from app.models.models import MusicVip
    return (await db.execute(select(MusicArtist).join(MusicVip, MusicVip.artist_id == MusicArtist.id).where(
        MusicArtist.user_id == their_user_id, MusicVip.user_id == my_id, MusicVip.status == "active"))).scalar_one_or_none()


@router.get("/inbox")
async def inbox(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """My conversations, newest first: who, the last message, how many I haven't read, and whether any of it
    is a work inquiry."""
    # An artist's messages to their listeners (one per fan) aren't conversations: they'd bury the artist's inbox.
    # They show in the studio under Fans & tours instead; the fans see them here.
    mine_out = (MusicMessage.sender_id == me.id) & (MusicMessage.kind != "fans")
    msgs = (await db.execute(select(MusicMessage).where(or_(mine_out, MusicMessage.recipient_id == me.id))
                             .order_by(MusicMessage.created_at.desc()).limit(2000))).scalars().all()
    convos: dict[str, dict] = {}
    for m in msgs:
        other = m.recipient_id if m.sender_id == me.id else m.sender_id
        c = convos.setdefault(other, {"last": m, "unread": 0, "hire": False, "track_id": None, "vip": False})
        c["vip"] = c["vip"] or m.kind == "vip"
        if m.recipient_id == me.id and not m.read_at:
            c["unread"] += 1
        c["hire"] = c["hire"] or m.kind == "hire"
        c["track_id"] = c["track_id"] or m.track_id
    people = {u.id: u for u in (await db.execute(select(User).where(User.id.in_(list(convos))))).scalars().all()} if convos else {}
    slugs = await _artist_slugs(db, set(people))
    tids = {c["track_id"] for c in convos.values() if c["track_id"]}
    titles = dict((await db.execute(select(MusicTrack.id, MusicTrack.title).where(MusicTrack.id.in_(tids)))).all()) if tids else {}
    return [{"with": _person(people[o], slugs), "last": _msg_out(c["last"], me.id, titles), "unread": c["unread"],
             "hire": c["hire"], "vip": c["vip"], "track_title": titles.get(c["track_id"] or "")}
            for o, c in convos.items() if o in people]


@router.get("/inbox/unread")
async def inbox_unread(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    n = (await db.execute(select(func.count()).select_from(MusicMessage).where(
        MusicMessage.recipient_id == me.id, MusicMessage.read_at.is_(None)))).scalar_one()
    return {"unread": n}


@router.get("/inbox/{member_id}")
async def conversation(member_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """One conversation, oldest first. Opening it marks their messages read."""
    other = await db.get(User, member_id)
    if not other:
        raise HTTPException(404, "No such conversation")
    msgs = (await db.execute(select(MusicMessage).where(or_(
        (MusicMessage.sender_id == me.id) & (MusicMessage.recipient_id == member_id),
        (MusicMessage.sender_id == member_id) & (MusicMessage.recipient_id == me.id)))
        .order_by(MusicMessage.created_at))).scalars().all()
    tids = {m.track_id for m in msgs if m.track_id}
    titles = dict((await db.execute(select(MusicTrack.id, MusicTrack.title).where(MusicTrack.id.in_(tids)))).all()) if tids else {}
    out = [_msg_out(m, me.id, titles) for m in msgs]
    now = datetime.now(timezone.utc)
    for m in msgs:
        if m.recipient_id == me.id and not m.read_at:
            m.read_at = now
    await db.commit()
    contact = await member_contact(member_id, me, db) if other.is_active else None
    # A broadcast from an artist is one-way: it doesn't open a conversation (react or reply on the message)
    started_by_them = any(m.sender_id == member_id and m.kind != "fans" for m in msgs)
    vip_of_them = await _my_vip_artist(db, me.id, member_id)
    return {"with": _person(other, await _artist_slugs(db, {other.id})), "messages": out,
            "can_reply": bool((started_by_them or vip_of_them) and other.is_active), "vip": bool(vip_of_them),
            "contact": contact}


@router.post("/inbox/{member_id}", status_code=201)
async def send_in_inbox(member_id: str, req: InboxSendIn, me: User = Depends(get_current_user),
                        db: AsyncSession = Depends(get_db)):
    """Write in a conversation. If they've written to me, it's a reply (no daily limits); otherwise it's a
    new contact and the usual limits apply."""
    them = await _member(db, member_id)
    if them.id == me.id:
        raise HTTPException(400, "That's you.")
    # Their messages to all their listeners don't count: writing back to one goes through the usual limits
    last_theirs = (await db.execute(select(MusicMessage).where(
        MusicMessage.sender_id == them.id, MusicMessage.recipient_id == me.id, MusicMessage.kind != "fans")
        .order_by(MusicMessage.created_at.desc()).limit(1))).scalar_one_or_none()
    vip_artist = await _my_vip_artist(db, me.id, them.id)
    if vip_artist:
        # I'm one of their VIPs: a direct line, within my daily limit and while they take VIP messages
        from app.api.routes.music_vip import guard_vip_message
        await guard_vip_message(db, them.id, me)
        vm = MusicMessage(id=str(uuid.uuid4()), sender_id=me.id, recipient_id=them.id, kind="vip", subject="VIP",
                          reply_to_id=last_theirs.id if last_theirs else None, text=req.text.strip())
        db.add(vm)
        await db.commit()
        if _is_demo_person(them) and not _is_demo_person(me):
            _demo_answer(me.id, them.id, vm.id, "vip", "VIP", None, "", first=True)
        return {"status": "sent"}
    if not last_theirs:
        await message_member(member_id, MemberMessageIn(text=req.text, track_id=req.track_id, kind=req.kind, subject=req.subject), me, db)
        return {"status": "sent"}
    recent = (await db.execute(select(func.count()).select_from(MusicMessage).where(
        MusicMessage.sender_id == me.id, MusicMessage.recipient_id == them.id,
        MusicMessage.created_at >= datetime.now(timezone.utc) - timedelta(hours=1)))).scalar_one()
    if recent >= 20:
        raise HTTPException(429, "That's a lot of messages in an hour. Give it a little time.")
    track = await db.get(MusicTrack, last_theirs.track_id) if last_theirs.track_id else None
    r = MusicMessage(id=str(uuid.uuid4()), sender_id=me.id, recipient_id=them.id, track_id=last_theirs.track_id,
                     reply_to_id=last_theirs.id, kind=last_theirs.kind, subject=last_theirs.subject, text=req.text.strip())
    db.add(r)
    await db.commit()
    await _deliver(db, r, me, them, f" about “{track.title}”" if track else "", is_reply=True)
    return {"status": "sent"}


# ── Listener playlists ─────────────────────────────────────────────────────────────────────────────────
# Anyone signed in can make playlists of published songs. A playlist only collects songs: each listen is
# still charged and paid to the artist exactly as anywhere else on Bazzy Music.

MAX_PLAYLISTS = 200
MAX_PLAYLIST_SONGS = 1000


class PlaylistIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    description: str = Field("", max_length=1000)
    is_public: bool = False
    track_ids: list[str] = Field(default_factory=list, max_length=MAX_PLAYLIST_SONGS)


class PlaylistEdit(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=120)
    description: Optional[str] = Field(None, max_length=1000)
    is_public: Optional[bool] = None
    track_order: Optional[list[str]] = Field(None, max_length=MAX_PLAYLIST_SONGS)   # every song id, in the new order


class PlaylistAdd(BaseModel):
    track_id: str = Field(..., min_length=1, max_length=36)


async def _published_tracks(db: AsyncSession, ids: list[str]) -> dict[str, tuple[MusicTrack, MusicRelease, MusicArtist]]:
    """The songs among `ids` a listener can add or see: on a published release by a published artist."""
    if not ids:
        return {}
    rows = (await db.execute(
        select(MusicTrack, MusicRelease, MusicArtist)
        .join(MusicRelease, MusicTrack.release_id == MusicRelease.id)
        .join(MusicArtist, MusicTrack.artist_id == MusicArtist.id)
        .where(MusicTrack.id.in_(ids), MusicRelease.status == "published", MusicArtist.is_published.is_(True)))).all()
    return {t.id: (t, r, a) for t, r, a in rows}


async def _playlist(db: AsyncSession, pid: str, me: Optional[User], need_owner: bool = False) -> MusicPlaylist:
    p = await db.get(MusicPlaylist, pid)
    mine = bool(p and me and p.user_id == me.id)
    if not p or not (mine or (p.is_public and not need_owner)):
        raise HTTPException(404, "No such playlist")
    return p


def _playlist_card(p: MusicPlaylist, covers: list[Optional[str]], owner_name: Optional[str] = None, mine: bool = False) -> dict:
    return {"id": p.id, "name": p.name, "description": p.description or "", "is_public": p.is_public,
            "song_count": len(p.items), "covers": [c for c in covers if c][:4], "mine": mine,
            "owner_name": owner_name, "updated_at": p.updated_at.isoformat() if p.updated_at else None}


async def _playlist_full(db: AsyncSession, p: MusicPlaylist, me: Optional[User]) -> dict:
    ids = [i.track_id for i in p.items]
    found = await _published_tracks(db, ids)
    live = [tid for tid in ids if tid in found]          # songs later unpublished just drop out of view
    acc = await _access(db, me, live)
    owner = await db.get(User, p.user_id)
    items = []
    for tid in live:
        t, r, a = found[tid]
        mine = bool(me and a.user_id == me.id)
        items.append({"track": track_out(t, access=acc.get(tid), owner=mine), "artist": artist_card(a),
                      "release": {"id": r.id, "title": r.title, "artwork_url": file_url(r.artwork_key)}})
    covers = list(dict.fromkeys(i["release"]["artwork_url"] for i in items if i["release"]["artwork_url"]))
    mine = bool(me and p.user_id == me.id)
    return _playlist_card(p, covers, owner.display_name if owner else None, mine) | {
        "song_count": len(items), "items": items,
        "minutes": round(sum((i["track"]["duration_sec"] or 0) for i in items) / 60)}


@router.get("/playlists")
async def my_playlists(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """My playlists, newest change first, each with up to four covers. `has` lists which hold a song."""
    ps = (await db.execute(select(MusicPlaylist).where(MusicPlaylist.user_id == me.id)
                           .order_by(MusicPlaylist.updated_at.desc()))).scalars().all()
    first = {p.id: [i.track_id for i in p.items[:8]] for p in ps}
    found = await _published_tracks(db, [t for ids in first.values() for t in ids])
    out = []
    for p in ps:
        covers = list(dict.fromkeys(file_url(found[t][1].artwork_key) for t in first[p.id] if t in found))
        out.append(_playlist_card(p, covers, me.display_name, True) | {"track_ids": [i.track_id for i in p.items]})
    return out


@router.post("/playlists", status_code=201)
async def create_playlist(req: PlaylistIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    n = (await db.execute(select(func.count()).select_from(MusicPlaylist).where(MusicPlaylist.user_id == me.id))).scalar_one()
    if n >= MAX_PLAYLISTS:
        raise HTTPException(400, f"You have {MAX_PLAYLISTS} playlists. Delete one to make another.")
    ids = list(dict.fromkeys(req.track_ids))
    found = await _published_tracks(db, ids)
    p = MusicPlaylist(id=str(uuid.uuid4()), user_id=me.id, name=req.name.strip(),
                      description=req.description.strip() or None, is_public=req.is_public)
    p.items = [MusicPlaylistItem(track_id=t, position=i) for i, t in enumerate(x for x in ids if x in found)]
    db.add(p)
    await db.commit()
    await db.refresh(p)
    return await _playlist_full(db, p, me)


@router.get("/playlists/{playlist_id}")
async def get_playlist(playlist_id: str, user: Optional[User] = Depends(optional_user), db: AsyncSession = Depends(get_db)):
    """A playlist: its owner always sees it; anyone can open it once it's shared."""
    return await _playlist_full(db, await _playlist(db, playlist_id, user), user)


@router.patch("/playlists/{playlist_id}")
async def edit_playlist(playlist_id: str, req: PlaylistEdit, me: User = Depends(get_current_user),
                        db: AsyncSession = Depends(get_db)):
    p = await _playlist(db, playlist_id, me, need_owner=True)
    if req.name is not None:
        p.name = req.name.strip()
    if req.description is not None:
        p.description = req.description.strip() or None
    if req.is_public is not None:
        p.is_public = req.is_public
    if req.track_order is not None:
        have = {i.track_id: i for i in p.items}
        if sorted(req.track_order) != sorted(have):
            raise HTTPException(400, "Send every song on the playlist, in the new order.")
        for pos, tid in enumerate(req.track_order):
            have[tid].position = pos
    p.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(p)
    return await _playlist_full(db, p, me)


@router.delete("/playlists/{playlist_id}", status_code=204)
async def delete_playlist(playlist_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    p = await _playlist(db, playlist_id, me, need_owner=True)
    await db.delete(p)
    await db.commit()


@router.post("/playlists/{playlist_id}/tracks", status_code=201)
async def add_to_playlist(playlist_id: str, req: PlaylistAdd, me: User = Depends(get_current_user),
                          db: AsyncSession = Depends(get_db)):
    """Add a song at the end. Adding a song that's already there changes nothing."""
    p = await _playlist(db, playlist_id, me, need_owner=True)
    if any(i.track_id == req.track_id for i in p.items):
        return {"status": "already_there", "song_count": len(p.items)}
    if len(p.items) >= MAX_PLAYLIST_SONGS:
        raise HTTPException(400, f"A playlist holds up to {MAX_PLAYLIST_SONGS} songs.")
    if req.track_id not in await _published_tracks(db, [req.track_id]):
        raise HTTPException(404, "No such song")
    pos = max((i.position for i in p.items), default=-1) + 1
    db.add(MusicPlaylistItem(playlist_id=p.id, track_id=req.track_id, position=pos))
    p.updated_at = datetime.now(timezone.utc)
    await db.commit()
    return {"status": "added", "song_count": len(p.items) + 1}


@router.delete("/playlists/{playlist_id}/tracks/{track_id}", status_code=204)
async def remove_from_playlist(playlist_id: str, track_id: str, me: User = Depends(get_current_user),
                               db: AsyncSession = Depends(get_db)):
    p = await _playlist(db, playlist_id, me, need_owner=True)
    item = next((i for i in p.items if i.track_id == track_id), None)
    if item:
        await db.delete(item)
        p.updated_at = datetime.now(timezone.utc)
        await db.commit()


# ── Matching credits to members by name ────────────────────────────────────────────────────────────────
# A credit saved without an email can still become a link: when someone with that name is on Bazzy, the
# artist sees them as a suggestion and confirms it's the same person. Names alone are never linked
# automatically (two people can share a name). Once linked, the link stands in for their email.

def _norm(name: str) -> str:
    return re.sub(r"\s+", " ", (name or "").strip().lower())


class CreditMatchIn(BaseModel):
    track_id: str = Field(..., max_length=36)
    name: str = Field(..., min_length=1, max_length=200)
    member_id: str = Field(..., max_length=36)


@router.get("/credit-matches")
async def credit_matches(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """People on Bazzy whose name matches an unlinked credit on my songs: one entry per name, with the
    songs it's on and who it might be (a verified member, or the member behind a published artist page)."""
    a = (await db.execute(select(MusicArtist).where(MusicArtist.user_id == me.id))).scalar_one_or_none()
    if not a:
        return []
    tracks = (await db.execute(select(MusicTrack).where(MusicTrack.artist_id == a.id))).scalars().all()
    wanted: dict[str, dict] = {}
    for t in tracks:
        for c in t.credits or []:
            n = _norm(c.get("name"))
            if n and not c.get("user_id") and not c.get("email") and n != _norm(a.name):
                w = wanted.setdefault(n, {"name": c["name"].strip(), "songs": []})
                if not any(s["track_id"] == t.id for s in w["songs"]):
                    w["songs"].append({"track_id": t.id, "title": t.title, "role": c.get("role", "")})
    if not wanted:
        return []
    names = list(wanted)
    people: dict[str, dict[str, dict]] = {n: {} for n in names}
    users = (await db.execute(select(User).where(func.lower(func.trim(User.display_name)).in_(names),
                                                 User.is_active.is_(True), User.is_verified.is_(True),
                                                 User.id != me.id))).scalars().all()
    for u in users:
        people[_norm(u.display_name)][u.id] = {"member_id": u.id, "name": u.display_name, "artist_slug": None}
    arts = (await db.execute(select(MusicArtist, User).join(User, MusicArtist.user_id == User.id)
                             .where(func.lower(func.trim(MusicArtist.name)).in_(names), MusicArtist.is_published.is_(True),
                                    User.is_active.is_(True), User.id != me.id))).all()
    for art, u in arts:
        people[_norm(art.name)].setdefault(u.id, {"member_id": u.id, "name": art.name, "artist_slug": None})["artist_slug"] = art.slug
    return [wanted[n] | {"candidates": list(people[n].values())} for n in names if people[n]]


@router.post("/credit-matches")
async def link_credit_match(req: CreditMatchIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """The artist confirms a match: every unlinked credit with this name on that song links to the member."""
    from sqlalchemy.orm.attributes import flag_modified
    a, t = await _own_track(db, me, req.track_id)
    u = await db.get(User, req.member_id)
    if not u or not u.is_active or u.id == me.id:
        raise HTTPException(404, "That person isn't on Bazzy.")
    n, credits, linked = _norm(req.name), [], 0
    for c in t.credits or []:
        c = dict(c)
        if _norm(c.get("name")) == n and not c.get("user_id"):
            c["user_id"] = u.id
            linked += 1
        credits.append(c)
    if not linked:
        raise HTTPException(404, f"No unlinked credit named {req.name.strip()} on this song.")
    t.credits = credits
    flag_modified(t, "credits")
    await db.commit()
    return {"linked": linked, "credits": _credits_view(t.credits, owner=True)}
