"""Underwriting: sponsor boards in a thin strip along the bottom of Bazzy, like the boards around a pitch.
No sound, never in the way: a logo and a line that slide to the next every 15 seconds, like a chiron. Local businesses show only to
people in their cities (by the city Cloudflare reports, as for listens); national sponsors show everywhere.

  GET  /sponsors/boards?site=music      the boards for whoever's looking (public)
  POST /sponsors/seen                   which boards were on screen (public; counted per day and city)
  POST /sponsors/{id}/tap               someone tapped a board
  staff: GET/POST /sponsors, PUT/DELETE /sponsors/{id}, POST /sponsors/{id}/logo, GET /sponsors/{id}/stats
"""
from __future__ import annotations

import random
import time
from datetime import datetime, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.music import IMAGE_EXT, MAX_IMAGE_BYTES, _save_upload, _store, file_url, is_staff, listen_place
from app.core.security import get_current_user
from app.db.database import get_db
from app.models.models import Sponsor, SponsorShow, User

router = APIRouter(prefix="/sponsors", tags=["sponsors"])
Site = Literal["music", "video", "live"]
MAX_BOARDS = 8


def _today() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def _fold(s: Optional[str]) -> str:
    return (s or "").strip().lower()


def _running(s: Sponsor, site: str, day: str) -> bool:
    if not s.active or (s.starts_on and s.starts_on > day) or (s.ends_on and s.ends_on < day):
        return False
    return not s.sites or site in s.sites


def _here(s: Sponsor, place: dict) -> bool:
    """A city sponsor shows to people in one of its cities (same city name; same country when both are known)."""
    city, country = _fold(place.get("city")), _fold(place.get("country"))
    if not city:
        return False
    for c in s.cities or []:
        if _fold(c.get("city")) == city and (not c.get("country") or not country or _fold(c.get("country")) == country):
            return True
    return False


def board(s: Sponsor, local: bool = False) -> dict:
    return {"id": s.id, "name": s.name, "line": s.line, "link": s.link, "logo": file_url(s.logo_key, 24 * 3600), "local": local}


@router.get("/boards")
async def boards(site: Site = "music", request: Request = None, db: AsyncSession = Depends(get_db)):
    """The boards for this visitor: their city's sponsors first, then national ones, shuffled within each."""
    place, day = listen_place(request), _today()
    local, national = [], []
    for s in (await db.execute(select(Sponsor).where(Sponsor.active.is_(True)))).scalars():
        if not _running(s, site, day):
            continue
        if s.scope == "cities":
            if _here(s, place):
                local.append(board(s, True))
        else:
            national.append(board(s))
    random.shuffle(local)
    random.shuffle(national)
    return {"boards": (local + national)[:MAX_BOARDS], "turn_seconds": 15}


# One count per board per visitor every 20 seconds, so a page left open (or a script) can't run up the numbers
_recent: dict[tuple[str, str], float] = {}


def _ip(request: Request) -> str:
    return request.headers.get("cf-connecting-ip") or (request.client.host if request.client else "") or "?"


async def _count(db: AsyncSession, sponsor_id: str, site: str, place: dict, field: str):
    day, city, country = _today(), (place.get("city") or "")[:120], (place.get("country") or "")[:2]
    row = (await db.execute(select(SponsorShow).where(SponsorShow.sponsor_id == sponsor_id, SponsorShow.day == day,
                                                      SponsorShow.site == site, SponsorShow.city == city,
                                                      SponsorShow.country == country))).scalar_one_or_none()
    if not row:
        row = SponsorShow(sponsor_id=sponsor_id, day=day, site=site, city=city, country=country,
                          lat=place.get("lat"), lng=place.get("lng"), shows=0, clicks=0)
        db.add(row)
    setattr(row, field, (getattr(row, field) or 0) + 1)


class SeenIn(BaseModel):
    ids: list[str] = Field(..., max_length=MAX_BOARDS)
    site: Site = "music"


@router.post("/seen", status_code=204)
async def seen(body: SeenIn, request: Request, db: AsyncSession = Depends(get_db)):
    now, ip, place = time.time(), _ip(request), listen_place(request)
    if len(_recent) > 50_000:
        for k in [k for k, t in _recent.items() if now - t > 60]:
            _recent.pop(k, None)
    known = set((await db.execute(select(Sponsor.id).where(Sponsor.id.in_(body.ids)))).scalars())
    for sid in dict.fromkeys(body.ids):
        if sid not in known or now - _recent.get((ip, sid), 0) < 20:
            continue
        _recent[(ip, sid)] = now
        await _count(db, sid, body.site, place, "shows")
    await db.commit()


@router.post("/{sponsor_id}/tap", status_code=204)
async def tap(sponsor_id: str, request: Request, site: Site = "music", db: AsyncSession = Depends(get_db)):
    if not await db.get(Sponsor, sponsor_id):
        raise HTTPException(404, "No such sponsor.")
    await _count(db, sponsor_id, site, listen_place(request), "clicks")
    await db.commit()


# ── Staff: placing sponsors ────────────────────────────────────────────────────────────────────────────

def _staff(me: User):
    if not is_staff(me):
        raise HTTPException(403, "For the Bazzy team only.")


class CityIn(BaseModel):
    city: str = Field(..., min_length=1, max_length=120)
    country: str = Field("", max_length=2)


class SponsorIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    line: str = Field("", max_length=160)
    link: str = Field("", max_length=500, pattern=r"^(https?://\S+)?$")
    scope: Literal["national", "cities"] = "national"
    cities: list[CityIn] = Field(default_factory=list, max_length=50)
    sites: list[Site] = Field(default_factory=list)
    starts_on: str = Field("", pattern=r"^(\d{4}-\d{2}-\d{2})?$")
    ends_on: str = Field("", pattern=r"^(\d{4}-\d{2}-\d{2})?$")
    active: bool = True


def _apply(s: Sponsor, b: SponsorIn):
    if b.scope == "cities" and not b.cities:
        raise HTTPException(400, "Pick at least one city, or make it national.")
    if b.starts_on and b.ends_on and b.ends_on < b.starts_on:
        raise HTTPException(400, "The end date is before the start date.")
    s.name, s.line, s.link, s.scope = b.name.strip(), b.line.strip(), b.link or None, b.scope
    s.cities = [{"city": c.city.strip(), "country": c.country.strip().upper()} for c in b.cities] if b.scope == "cities" else []
    s.sites = list(dict.fromkeys(b.sites))
    s.starts_on, s.ends_on, s.active = b.starts_on or None, b.ends_on or None, b.active


async def _totals(db: AsyncSession) -> dict:
    return {sid: (int(sh or 0), int(cl or 0)) for sid, sh, cl in (await db.execute(
        select(SponsorShow.sponsor_id, func.sum(SponsorShow.shows), func.sum(SponsorShow.clicks)).group_by(SponsorShow.sponsor_id))).all()}


def _out(s: Sponsor, totals: dict) -> dict:
    sh, cl = totals.get(s.id, (0, 0))
    return board(s) | {"scope": s.scope, "cities": s.cities or [], "sites": s.sites or [], "starts_on": s.starts_on or "",
                       "ends_on": s.ends_on or "", "active": s.active, "running": any(_running(s, x, _today()) for x in ("music", "video", "live")),
                       "shows": sh, "taps": cl}


@router.get("")
async def list_sponsors(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    _staff(me)
    totals = await _totals(db)
    rows = (await db.execute(select(Sponsor).order_by(Sponsor.created_at.desc()))).scalars().all()
    return [_out(s, totals) for s in rows]


@router.post("", status_code=201)
async def create(b: SponsorIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    _staff(me)
    s = Sponsor()
    _apply(s, b)
    db.add(s)
    await db.commit()
    return _out(s, {})


@router.put("/{sponsor_id}")
async def edit(sponsor_id: str, b: SponsorIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    _staff(me)
    s = await db.get(Sponsor, sponsor_id)
    if not s:
        raise HTTPException(404, "No such sponsor.")
    _apply(s, b)
    await db.commit()
    return _out(s, await _totals(db))


@router.delete("/{sponsor_id}", status_code=204)
async def remove(sponsor_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    _staff(me)
    s = await db.get(Sponsor, sponsor_id)
    if s:
        await db.delete(s)
        await db.commit()


@router.post("/{sponsor_id}/logo")
async def logo(sponsor_id: str, file: UploadFile = File(...), me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    _staff(me)
    s = await db.get(Sponsor, sponsor_id)
    if not s:
        raise HTTPException(404, "No such sponsor.")
    tmp, ext = await _save_upload(file, IMAGE_EXT, MAX_IMAGE_BYTES)
    try:
        s.logo_key = _store(tmp, f"sponsors/{s.id}/logo-{int(time.time())}{ext}")
    finally:
        tmp.unlink(missing_ok=True)
    await db.commit()
    return {"logo": file_url(s.logo_key, 24 * 3600)}


@router.get("/{sponsor_id}/stats")
async def stats(sponsor_id: str, days: int = 30, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Where and how often the board was on screen: by city (with a point for the map) and by day."""
    _staff(me)
    s = await db.get(Sponsor, sponsor_id)
    if not s:
        raise HTTPException(404, "No such sponsor.")
    from datetime import timedelta
    since = (datetime.now(timezone.utc) - timedelta(days=max(1, min(days, 3650)))).strftime("%Y-%m-%d")
    rows = (await db.execute(select(SponsorShow).where(SponsorShow.sponsor_id == s.id, SponsorShow.day >= since))).scalars().all()
    cities: dict[tuple, dict] = {}
    by_day: dict[str, dict] = {}
    by_site: dict[str, int] = {}
    for r in rows:
        c = cities.setdefault((r.city, r.country), {"city": r.city or "Unknown", "country": r.country or None, "lat": r.lat, "lng": r.lng, "shows": 0, "taps": 0})
        c["shows"] += r.shows; c["taps"] += r.clicks
        if c["lat"] is None and r.lat is not None:
            c["lat"], c["lng"] = r.lat, r.lng
        d = by_day.setdefault(r.day, {"day": r.day, "shows": 0, "taps": 0})
        d["shows"] += r.shows; d["taps"] += r.clicks
        by_site[r.site] = by_site.get(r.site, 0) + r.shows
    return {"sponsor": _out(s, await _totals(db)), "days": days,
            "cities": sorted(cities.values(), key=lambda c: -c["shows"]),
            "by_day": sorted(by_day.values(), key=lambda d: d["day"]), "by_site": by_site,
            "totals": {"shows": sum(c["shows"] for c in cities.values()), "taps": sum(c["taps"] for c in cities.values()), "cities": len(cities)}}
