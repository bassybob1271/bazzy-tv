"""City Prizes. When a city passes 100,000 streams in a year it unlocks its prize: the city anoints one artist
and one filmmaker, $1,000 each, by the votes of people there.

  1. Unlocked automatically (counted from listens with a city, this calendar year).
  2. Entries: artists and filmmakers from that city enter (one each per round); the Bazzy team approves them.
  3. Voting: the team opens the vote. Anyone signed in whose connection is in that city (Cloudflare's city,
     the same as the listen map) gets one music vote and one film vote. Voting is free.
  4. The team closes the vote: the most votes win (a tie goes to the earlier entry). The team pays each
     winner with one tap: $1,000 (100,000 credits) to their Bazzy earnings, cashed out like any earnings.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.music import is_staff, listen_place, optional_user
from app.core.security import get_current_user
from app.db.database import get_db
from app.models.models import CityPrize, CityPrizeEntry, CityPrizeVote, MusicListen, User
from app.services.credit_service import CreditService

router = APIRouter(prefix="/prizes", tags=["prizes"])
UNLOCK_STREAMS = 100_000
PRIZE_CREDITS = 100_000          # $1,000
Kind = Literal["music", "film"]


def _year() -> int:
    return datetime.now(timezone.utc).year


def _fold(s: Optional[str]) -> str:
    return (s or "").strip().lower()


def _in_city(place: dict, p: CityPrize) -> bool:
    return bool(place.get("city")) and _fold(place.get("city")) == _fold(p.city) and \
        (not p.country or not place.get("country") or _fold(place.get("country")) == _fold(p.country))


async def city_streams(db: AsyncSession, year: int) -> list[tuple[str, str, int]]:
    start = datetime(year, 1, 1, tzinfo=timezone.utc)
    rows = (await db.execute(select(MusicListen.city, MusicListen.country, func.count())
                             .where(MusicListen.city.isnot(None), MusicListen.created_at >= start)
                             .group_by(MusicListen.city, MusicListen.country)
                             .order_by(func.count().desc()))).all()
    return [(c, k or "", int(n)) for c, k, n in rows]


async def _unlock(db: AsyncSession) -> list[tuple[str, str, int]]:
    """Open a prize round for every city that has passed the mark this year (once per city per year)."""
    year = _year()
    streams = await city_streams(db, year)
    have = {(_fold(p.city), _fold(p.country)) for p in (await db.execute(select(CityPrize).where(CityPrize.year == year))).scalars()}
    added = False
    for city, country, n in streams:
        if n >= UNLOCK_STREAMS and (_fold(city), _fold(country)) not in have:
            db.add(CityPrize(city=city, country=country, year=year, streams=n))
            have.add((_fold(city), _fold(country)))
            added = True
    if added:
        try:
            await db.commit()
        except IntegrityError:   # another request opened it first
            await db.rollback()
    return streams


def _entry(e: CityPrizeEntry, staff: bool, mine: bool, show_votes: bool) -> dict:
    d = {"id": e.id, "kind": e.kind, "name": e.name, "title": e.title, "link": e.link, "about": e.about,
         "winner": e.winner, "paid": bool(e.paid_at), "mine": mine}
    if show_votes or staff:
        d["votes"] = e.votes
    if staff or mine:
        d["status"] = e.status
    return d


async def _round(db: AsyncSession, p: CityPrize, me: Optional[User], place: dict) -> dict:
    staff = is_staff(me)
    entries = (await db.execute(select(CityPrizeEntry).where(CityPrizeEntry.prize_id == p.id)
                                .order_by(CityPrizeEntry.created_at))).scalars().all()
    voted = {}
    if me:
        voted = dict((await db.execute(select(CityPrizeVote.kind, CityPrizeVote.entry_id)
                                       .where(CityPrizeVote.prize_id == p.id, CityPrizeVote.user_id == me.id))).all())
    out = {"music": [], "film": []}
    for e in entries:
        mine = bool(me and e.user_id == me.id)
        if e.status == "approved" or staff or mine:
            out[e.kind].append(_entry(e, staff, mine, p.status == "decided"))
    return {"id": p.id, "city": p.city, "country": p.country or None, "year": p.year, "streams": p.streams,
            "status": p.status, "presented_by": p.presented_by, "entries": out, "my_votes": voted,
            "here": _in_city(place, p), "prize_usd": PRIZE_CREDITS // 100}


@router.get("")
async def prizes(request: Request, me: Optional[User] = Depends(optional_user), db: AsyncSession = Depends(get_db)):
    """The rounds (newest first), the race to the next unlocks, and where the visitor is."""
    streams = await _unlock(db)
    place = listen_place(request)
    rounds = (await db.execute(select(CityPrize).order_by(CityPrize.year.desc(), CityPrize.created_at.desc()))).scalars().all()
    open_cities = {(_fold(p.city), _fold(p.country)) for p in rounds if p.year == _year()}
    race = [{"city": c, "country": k or None, "streams": n} for c, k, n in streams if (_fold(c), _fold(k)) not in open_cities][:10]
    return {"unlock_streams": UNLOCK_STREAMS, "prize_usd": PRIZE_CREDITS // 100, "year": _year(),
            "rounds": [await _round(db, p, me, place) for p in rounds], "race": race,
            "you": {"city": place.get("city"), "country": place.get("country")}, "staff": is_staff(me)}


async def _prize(db: AsyncSession, prize_id: str) -> CityPrize:
    p = await db.get(CityPrize, prize_id)
    if not p:
        raise HTTPException(404, "No such prize.")
    return p


class EntryIn(BaseModel):
    kind: Kind
    name: str = Field(..., min_length=1, max_length=120)
    title: str = Field(..., min_length=1, max_length=200)
    link: str = Field("", max_length=500, pattern=r"^(https?://\S+)?$")
    about: str = Field("", max_length=600)
    local: bool = False


@router.post("/{prize_id}/enter", status_code=201)
async def enter(prize_id: str, body: EntryIn, request: Request, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    p = await _prize(db, prize_id)
    if p.status != "entries":
        raise HTTPException(409, "Entries are closed for this prize.")
    if not body.local:
        raise HTTPException(400, f"This prize is for artists and filmmakers from {p.city}.")
    city = p.city   # read before a rollback expires it
    e = CityPrizeEntry(prize_id=p.id, kind=body.kind, user_id=me.id, name=body.name.strip(), title=body.title.strip(),
                       link=body.link or None, about=body.about.strip())
    db.add(e)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, f"You've already entered the {body.kind} prize for {city}.")
    return _entry(e, False, True, False)


class VoteIn(BaseModel):
    entry_id: str


@router.post("/{prize_id}/vote")
async def vote(prize_id: str, body: VoteIn, request: Request, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    p = await _prize(db, prize_id)
    if p.status != "voting":
        raise HTTPException(409, "Voting isn't open for this prize.")
    if not _in_city(listen_place(request), p):
        raise HTTPException(403, f"Only people in {p.city} can vote for {p.city}'s prize.")
    e = await db.get(CityPrizeEntry, body.entry_id)
    if not e or e.prize_id != p.id or e.status != "approved":
        raise HTTPException(404, "No such entry.")
    if e.user_id == me.id:
        raise HTTPException(400, "You can't vote for your own entry.")
    kind, eid = e.kind, e.id
    db.add(CityPrizeVote(prize_id=p.id, kind=kind, entry_id=eid, user_id=me.id))
    try:
        await db.flush()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, f"You've already voted for the {kind} prize.")
    await db.execute(update(CityPrizeEntry).where(CityPrizeEntry.id == eid).values(votes=CityPrizeEntry.votes + 1))
    await db.commit()
    return {"ok": True, "kind": kind, "entry_id": eid}


# ── The Bazzy team runs the rounds ──────────────────────────────────────────────────────────────────────

def _staff(me: User):
    if not is_staff(me):
        raise HTTPException(403, "For the Bazzy team only.")


class ReviewIn(BaseModel):
    status: Literal["approved", "declined", "pending"]


@router.post("/{prize_id}/entries/{entry_id}/review")
async def review(prize_id: str, entry_id: str, body: ReviewIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    _staff(me)
    p = await _prize(db, prize_id)
    e = await db.get(CityPrizeEntry, entry_id)
    if not e or e.prize_id != p.id:
        raise HTTPException(404, "No such entry.")
    if p.status == "decided":
        raise HTTPException(409, "This prize is decided.")
    e.status = body.status
    await db.commit()
    return _entry(e, True, False, False)


class RoundIn(BaseModel):
    status: Optional[Literal["entries", "voting", "decided"]] = None
    presented_by: Optional[str] = Field(None, max_length=120)


@router.post("/{prize_id}")
async def run_round(prize_id: str, body: RoundIn, request: Request, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Open the vote, close it (the winners are the most votes), or set who presents it."""
    _staff(me)
    p = await _prize(db, prize_id)
    if body.presented_by is not None:
        p.presented_by = body.presented_by.strip() or None
    if body.status and body.status != p.status:
        if p.status == "decided":
            raise HTTPException(409, "This prize is already decided.")
        if body.status == "entries" and p.status == "voting" and \
                (await db.execute(select(func.count()).select_from(CityPrizeVote).where(CityPrizeVote.prize_id == p.id))).scalar():
            raise HTTPException(409, "Votes are in: the round can't go back to entries.")
        if body.status == "voting":
            ok = (await db.execute(select(func.count()).select_from(CityPrizeEntry)
                                   .where(CityPrizeEntry.prize_id == p.id, CityPrizeEntry.status == "approved"))).scalar()
            if not ok:
                raise HTTPException(400, "Approve at least one entry before opening the vote.")
        if body.status == "decided":
            if p.status != "voting":
                raise HTTPException(409, "Open the vote first.")
            for kind in ("music", "film"):
                top = (await db.execute(select(CityPrizeEntry).where(CityPrizeEntry.prize_id == p.id, CityPrizeEntry.kind == kind,
                                                                     CityPrizeEntry.status == "approved")
                                        .order_by(CityPrizeEntry.votes.desc(), CityPrizeEntry.created_at).limit(1))).scalar_one_or_none()
                if top:
                    top.winner = True
            p.decided_at = datetime.now(timezone.utc)
        p.status = body.status
    await db.commit()
    return await _round(db, p, me, listen_place(request))


@router.post("/{prize_id}/entries/{entry_id}/pay")
async def pay(prize_id: str, entry_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Pay a winner their $1,000: to their Bazzy earnings (cashed out like any earnings). Once only."""
    _staff(me)
    e = await db.get(CityPrizeEntry, entry_id)
    if not e or e.prize_id != prize_id or not e.winner:
        raise HTTPException(404, "That's not a winner of this prize.")
    paid = (await db.execute(update(CityPrizeEntry).where(CityPrizeEntry.id == e.id, CityPrizeEntry.paid_at.is_(None))
                             .values(paid_at=datetime.now(timezone.utc)).returning(CityPrizeEntry.id))).scalar_one_or_none()
    if not paid:
        raise HTTPException(409, "Already paid.")
    await CreditService().add_earning(db, e.user_id, PRIZE_CREDITS)
    await db.commit()
    return {"ok": True, "paid_credits": PRIZE_CREDITS}
