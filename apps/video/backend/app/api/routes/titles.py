"""Bazzy Video — Title / Content routes"""
from fastapi import APIRouter, Depends, HTTPException, Query, UploadFile, File
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, update, desc
from pydantic import AliasChoices, BaseModel, Field
from datetime import datetime
from typing import Dict, Optional, List
from app.db.database import get_db
from app.models.models import (
    Title, ContentCategory, ContentStatus, User,
    ViewingHistory, Watchlist, ContentAccess, AccessType, UserRole
)
from app.core.security import get_current_user, get_filmmaker_user, get_optional_user
from app.services.discovery_service import DiscoveryService
from app.services.credit_service import CreditService
import uuid

router = APIRouter(prefix="/titles", tags=["titles"])
discovery = DiscoveryService()
credits_svc = CreditService()


class TitleCreate(BaseModel):
    title: str
    synopsis: str
    category: ContentCategory
    tags: List[str] = []
    year: Optional[int] = None
    runtime_minutes: Optional[int] = None
    language: str = "en"
    country: Optional[str] = None
    rating: str = "PG"
    rent_credits: int = 200
    buy_credits: int = 800
    is_free: bool = False
    is_svod_included: bool = True
    geo_restrictions: List[str] = []


class TitleOut(BaseModel):
    id: str
    title: str
    slug: str
    synopsis: Optional[str]
    category: str
    year: Optional[int]
    runtime_minutes: Optional[int]
    poster_url: Optional[str]
    trailer_url: Optional[str]
    hls_manifest_url: Optional[str]
    # What it costs today: an ended show's replay is cheaper than its ticket was (Title.price_now)
    rent_credits: int = Field(validation_alias=AliasChoices("price_now", "rent_credits"))
    buy_credits: int
    is_free: bool
    view_count: int
    completion_rate: float
    fan_vote_score: float
    status: str
    # Bazzy Live shows (empty for films)
    performer_name: Optional[str] = None
    venue: Optional[str] = None
    starts_at: Optional[datetime] = None
    ended_at: Optional[datetime] = None
    live_state: Optional[str] = None
    preview_hls_url: Optional[str] = None   # only while on air
    join_credits: int = 0                    # price to join while on air
    replay_state: Optional[str] = None       # after the show: waiting|building|ready|failed|none
    track_count: Optional[int] = None        # a show cut up by song: how many songs
    collection_id: Optional[str] = None      # a song: the show it's in
    track_no: Optional[int] = None
    tags: Optional[List[str]] = None         # Vintage TV episodes carry show / season-N / ep-NNN

    class Config:
        from_attributes = True


# ── Public endpoints ──────────────────────────────────────────────────────────

@router.get("/", response_model=List[TitleOut])
async def list_titles(
    category: Optional[ContentCategory] = None,
    limit: int = Query(20, le=100),
    offset: int = 0,
    db: AsyncSession = Depends(get_db),
):
    stmt = select(Title).where(Title.status == ContentStatus.LIVE, Title.standalone(), Title.live_state.is_(None))  # films only
    if category:
        stmt = stmt.where(Title.category == category)
    stmt = stmt.order_by(desc(Title.completion_rate)).offset(offset).limit(limit)
    result = await db.execute(stmt)
    return result.scalars().all()


# These three name their response on purpose: without it FastAPI sends every column, stream_key included.
@router.get("/home-rails", response_model=Dict[str, List[TitleOut]])
async def home_rails(db: AsyncSession = Depends(get_db)):
    """All home page rails in one call."""
    return await discovery.get_home_rails(db)


@router.get("/discover", response_model=List[TitleOut])
async def discover(
    mood: Optional[str] = None,
    category: Optional[ContentCategory] = None,
    min_runtime: Optional[int] = None,
    max_runtime: Optional[int] = None,
    limit: int = Query(20, le=100),
    shows: bool = False,  # Bazzy Live: shows instead of films
    previous: bool = False,  # Bazzy Live: shows that have ended (replays), newest first
    db: AsyncSession = Depends(get_db),
):
    if previous:
        return await discovery.get_previous(db, limit, category=category)
    if mood:
        titles = await discovery.mood_query(db, mood, limit, shows=shows)
    elif category:
        titles = await discovery.get_by_category(db, category, limit, shows=shows)
    else:
        titles = await discovery.get_trending(db, limit, shows=shows)
    return titles


# ── Vintage TV Series: browse by show and season ─────────────────────────────

SHOWS = {
    "dragnet": {"name": "Dragnet", "years": "1951–59",
                "blurb": "Sgt. Joe Friday and the LAPD work cases adapted from real police files."},
    "sherlock-holmes": {"name": "Sherlock Holmes", "years": "1954–55",
                        "blurb": "Ronald Howard as Holmes and H. Marion Crawford as Watson, filmed in France."},
    "racket-squad": {"name": "Racket Squad", "years": "1950–53",
                     "blurb": "Capt. John Braddock exposes con games drawn from real fraud cases."},
    "one-step-beyond": {"name": "One Step Beyond", "years": "1959–61",
                        "blurb": "John Newland's tales of the unexplained, each presented as a documented case."},
}


def _episode_info(tags):
    """(show, season, episode) from a title's tags, or None if it isn't a TV episode."""
    tags = tags or []
    show = next((t for t in tags if t in SHOWS), None)
    season = next((t for t in tags if t.startswith("season-")), None)
    ep = next((t for t in tags if t.startswith("ep-")), None)
    if not (show and season and ep):
        return None
    return show, int(season[7:]), int(ep[3:])


async def _vintage_episodes(db: AsyncSession):
    rows = (await db.execute(
        select(Title).where(Title.category == ContentCategory.VINTAGE_TV, Title.status == ContentStatus.LIVE)
    )).scalars().all()
    return [(t, info) for t in rows if (info := _episode_info(t.tags))]


@router.get("/series")
async def list_series(db: AsyncSession = Depends(get_db)):
    """Every Vintage TV show with its episode and season counts."""
    eps = await _vintage_episodes(db)
    out = []
    for key, meta in SHOWS.items():
        mine = sorted([(info, t) for t, info in eps if info[0] == key], key=lambda x: (x[0][1], x[0][2]))
        if not mine:
            continue
        out.append({"show": key, **meta, "episodes": len(mine),
                    "seasons": len({info[1] for info, _ in mine}),
                    "poster_url": mine[0][1].poster_url})
    return out


@router.get("/series/{show}")
async def get_series(show: str, db: AsyncSession = Depends(get_db)):
    """One show's episodes, grouped by season in airing order."""
    if show not in SHOWS:
        raise HTTPException(404, "Show not found")
    seasons: dict = {}
    for t, (s_show, season, ep) in await _vintage_episodes(db):
        if s_show == show:
            seasons.setdefault(season, []).append((ep, t))
    if not seasons:
        raise HTTPException(404, "Show not found")
    return {
        "show": show, **SHOWS[show],
        "seasons": [
            {"season": n,
             "label": f"Season {n}" if n else "All episodes",
             "episodes": [{**TitleOut.model_validate(t).model_dump(), "episode": ep}
                          for ep, t in sorted(seasons[n], key=lambda x: x[0])]}
            for n in sorted(seasons)
        ],
    }


# ── Shows cut up by song ──────────────────────────────────────────────────────

class CollectionOut(BaseModel):
    show: TitleOut
    tracks: List[TitleOut]


async def _tracks(db: AsyncSession, show_id: str) -> list[Title]:
    return list((await db.execute(
        select(Title).where(Title.collection_id == show_id, Title.status == ContentStatus.LIVE).order_by(Title.track_no)
    )).scalars().all())


@router.get("/collections/{show_id}", response_model=CollectionOut)
async def get_collection(show_id: str, db: AsyncSession = Depends(get_db)):
    """A show and its songs in set order."""
    show = await db.get(Title, show_id)
    if not show or not show.track_count or show.status != ContentStatus.LIVE:
        raise HTTPException(404, "Show not found")
    return {"show": show, "tracks": await _tracks(db, show.id)}


@router.get("/{slug}", response_model=TitleOut)
async def get_title(slug: str, db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(Title).where(Title.slug == slug, Title.status == ContentStatus.LIVE)
    )
    title = result.scalar_one_or_none()
    if not title:
        raise HTTPException(404, "Title not found")
    return title


@router.get("/{title_id}/up-next", response_model=Optional[TitleOut])
async def up_next(title_id: str, me: Optional[User] = Depends(get_optional_user), db: AsyncSession = Depends(get_db)):
    """What autoplay plays after this title: the next episode of a Vintage TV show in airing
    order, otherwise the next film in the same category (wrapping round, so play never runs
    out). Only free titles, so autoplay never stops at a rental screen. None if there is none.
    Inside a show it's the next song this viewer can watch, and the show ends after the last one."""
    current = (await db.execute(select(Title).where(Title.id == title_id))).scalar_one_or_none()
    if not current:
        raise HTTPException(404, "Title not found")

    if current.collection_id:
        nxt = next((t for t in await _tracks(db, current.collection_id) if t.track_no > current.track_no), None)
        if nxt and not nxt.is_free:
            from app.api.routes.stream import _has_access
            if me is None or not await _has_access(db, me, nxt):
                return None
        return nxt

    info = _episode_info(current.tags)
    if info:
        show, season, ep = info
        later = sorted(
            ((i[1], i[2]), t) for t, i in await _vintage_episodes(db)
            if i[0] == show and (i[1], i[2]) > (season, ep) and t.is_free
        )
        if later:
            return later[0][1]

    rows = (await db.execute(
        select(Title)
        .where(Title.status == ContentStatus.LIVE, Title.category == current.category,
               Title.standalone(), Title.track_count.is_(None), Title.live_state.is_(None))
        .order_by(desc(Title.completion_rate), desc(Title.fan_vote_score), Title.id)
    )).scalars().all()
    if info:
        # End of a show: start the next show in the shelf from its first episode
        firsts = {}
        for t, i in await _vintage_episodes(db):
            if t.is_free and (i[0] not in firsts or (i[1], i[2]) < firsts[i[0]][0]):
                firsts[i[0]] = ((i[1], i[2]), t)
        order = [k for k in SHOWS if k in firsts]
        if len(order) > 1:
            nxt = order[(order.index(info[0]) + 1) % len(order)] if info[0] in order else order[0]
            return firsts[nxt][1]
    ids = [t.id for t in rows]
    start = ids.index(current.id) + 1 if current.id in ids else 0
    for t in rows[start:] + rows[:start]:
        if t.id != current.id and t.is_free:
            return t
    return None


@router.get("/{title_id}/because-you-watched", response_model=List[TitleOut])
async def because_you_watched(title_id: str, db: AsyncSession = Depends(get_db)):
    return await discovery.because_you_watched(db, title_id)


# ── Filmmaker: create + upload ─────────────────────────────────────────────────

@router.post("/", status_code=201)
async def create_title(
    req: TitleCreate,
    current_user: User = Depends(get_filmmaker_user),
    db: AsyncSession = Depends(get_db),
):
    slug = req.title.lower().replace(" ", "-").replace("'", "")[:100] + "-" + str(uuid.uuid4())[:8]
    title = Title(
        id=str(uuid.uuid4()),
        filmmaker_id=current_user.filmmaker_profile.id if current_user.filmmaker_profile else None,
        title=req.title,
        slug=slug,
        synopsis=req.synopsis,
        category=req.category,
        tags=req.tags,
        year=req.year,
        runtime_minutes=req.runtime_minutes,
        language=req.language,
        country=req.country,
        rating=req.rating,
        rent_credits=req.rent_credits,
        buy_credits=req.buy_credits,
        is_free=req.is_free,
        is_svod_included=req.is_svod_included,
        geo_restrictions=req.geo_restrictions,
        status=ContentStatus.PENDING,
    )
    db.add(title)
    await db.commit()
    return {"title_id": title.id, "slug": title.slug, "status": "pending"}


@router.post("/{title_id}/upload-master")
async def upload_master(
    title_id: str,
    file: UploadFile = File(...),
    current_user: User = Depends(get_filmmaker_user),
    db: AsyncSession = Depends(get_db),
):
    """Accept master video upload. Queues transcode job via Celery."""
    import os, shutil, uuid as _uuid
    from app.core.config import settings
    title = await db.get(Title, title_id)
    if not title:
        raise HTTPException(404, "Title not found")
    fm = current_user.filmmaker_profile
    if current_user.role != UserRole.ADMIN and (not fm or fm.id != title.filmmaker_id):
        raise HTTPException(403, "You can only upload masters for your own titles")

    # Stream to the volume shared with the worker (never load the whole file in memory)
    os.makedirs(settings.UPLOAD_DIR, exist_ok=True)
    ext = os.path.splitext(file.filename or "")[1].lower() or ".mp4"
    tmp_path = os.path.join(settings.UPLOAD_DIR, f"{title_id}-{_uuid.uuid4().hex[:8]}{ext}")
    with open(tmp_path, "wb") as out:
        shutil.copyfileobj(file.file, out, length=8 * 1024 * 1024)

    # Queue async transcode (Celery task)
    from app.workers.transcode_worker import transcode_title
    transcode_title.delay(title_id, tmp_path)
    return {"status": "queued", "title_id": title_id}


# ── Viewer: access + streaming ────────────────────────────────────────────────

@router.post("/{title_id}/rent")
async def rent_title(
    title_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    charged, grant = await credits_svc.purchase_access(db, current_user.id, title_id, AccessType.RENT)
    if not charged:
        if grant.access_type == AccessType.BUY:
            return {"status": "already_owned", "permanent": True, "charged": False}
        return {"status": "already_rented", "expires_at": grant.expires_at, "charged": False}
    return {"status": "rented", "expires_days": 30, "expires_at": grant.expires_at, "charged": True}


@router.post("/{title_id}/buy")
async def buy_title(
    title_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    charged, _ = await credits_svc.purchase_access(db, current_user.id, title_id, AccessType.BUY)
    if not charged:
        return {"status": "already_owned", "permanent": True, "charged": False}
    return {"status": "purchased", "permanent": True, "charged": True}


@router.get("/{title_id}/access")
async def my_access(
    title_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Whether the signed-in viewer can watch this title (free, rented or bought)."""
    title = (await db.execute(select(Title).where(Title.id == title_id))).scalar_one_or_none()
    if not title:
        raise HTTPException(404, "Title not found")
    if title.is_free:
        return {"has_access": True, "access_type": "free", "expires_at": None}
    grant = await credits_svc.active_access(db, current_user.id, title_id)
    if not grant:
        return {"has_access": False, "access_type": None, "expires_at": None}
    return {
        "has_access": True,
        "access_type": "buy" if grant.access_type == AccessType.BUY else "rent",
        "expires_at": grant.expires_at,
    }


@router.post("/{title_id}/stream-ping")
async def stream_ping(
    title_id: str,
    minutes: int = 1,
    session_id: str = "",
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Called every minute by player. Debits 1 credit/min."""
    remaining = await credits_svc.debit_stream(db, current_user.id, title_id, minutes, session_id)
    return {"credits_remaining": remaining}


@router.post("/{title_id}/vote")
async def vote(
    title_id: str,
    stars: int,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await discovery.submit_fan_vote(db, current_user.id, title_id, stars)
    return {"voted": stars}


# ── Watchlist ─────────────────────────────────────────────────────────────────

@router.post("/{title_id}/watchlist")
async def add_watchlist(
    title_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    db.add(Watchlist(id=str(uuid.uuid4()), user_id=current_user.id, title_id=title_id))
    await db.commit()
    return {"added": True}
