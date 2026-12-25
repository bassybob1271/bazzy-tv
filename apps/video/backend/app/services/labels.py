"""Labels and distributors: which deal covers a song, who may change it, and how a sale is divided.

A deal only counts once the artist has accepted it. It covers a song when it names that song, names its release, or
is the label's general deal and the release belongs to the label (the label added it, or the artist agreed to bring it
in). The closest one wins. Music the artist released themselves is never touched by a general deal.

A sale's creator share pays the song's publishers first, then the label's part of the rest, then the artist. If the
artist has a split sheet on the song (band members, producers), it divides the artist's part.
"""
from __future__ import annotations

import contextvars
import uuid
from decimal import Decimal
from typing import Iterable, Optional

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.models import (MusicArtist, MusicLabel, MusicLabelDeal, MusicLabelEarning, MusicLabelMember, MusicLabelRelease,
                               MusicRelease, MusicTrack, User)
from app.services.credit_service import CreditService
from app.services.money import from_milli, to_milli

FULL = 10_000
CLOSENESS = {"track": 2, "release": 1, "label": 0}
# The label someone is working for, from the X-Bazzy-Label header. Only the label pages send it.
acting_label: contextvars.ContextVar[Optional[str]] = contextvars.ContextVar("acting_label", default=None)


async def deals_for(db: AsyncSession, tracks: Iterable[MusicTrack]) -> dict[str, MusicLabelDeal]:
    """The accepted deal covering each song, by song id. Songs without one aren't in the answer."""
    tracks = list(tracks)
    if not tracks:
        return {}
    deals = (await db.execute(select(MusicLabelDeal).where(
        MusicLabelDeal.artist_id.in_({t.artist_id for t in tracks}), MusicLabelDeal.status == "active")
        .order_by(MusicLabelDeal.created_at, MusicLabelDeal.id))).scalars().all()
    if not deals:
        return {}
    owners = dict((await db.execute(select(MusicLabelRelease.release_id, MusicLabelRelease.label_id).where(
        MusicLabelRelease.release_id.in_({t.release_id for t in tracks})))).all())
    out = {}
    for t in tracks:
        fits = [d for d in deals if d.artist_id == t.artist_id and (
            (d.scope == "track" and d.scope_id == t.id) or (d.scope == "release" and d.scope_id == t.release_id)
            or (d.scope == "label" and owners.get(t.release_id) == d.label_id))]
        if fits:
            out[t.id] = max(fits, key=lambda d: CLOSENESS[d.scope])
    return out


async def deal_for(db: AsyncSession, t: MusicTrack) -> Optional[MusicLabelDeal]:
    return (await deals_for(db, [t])).get(t.id)


async def release_label(db: AsyncSession, release_id: str) -> Optional[str]:
    return (await db.execute(select(MusicLabelRelease.label_id).where(MusicLabelRelease.release_id == release_id))).scalar_one_or_none()


async def release_deal(db: AsyncSession, r: MusicRelease) -> Optional[MusicLabelDeal]:
    """The accepted deal covering a whole release."""
    lid = await release_label(db, r.id)
    if not lid:
        return None
    rows = (await db.execute(select(MusicLabelDeal).where(
        MusicLabelDeal.artist_id == r.artist_id, MusicLabelDeal.label_id == lid, MusicLabelDeal.status == "active"))).scalars().all()
    return next((d for d in rows if d.scope == "release" and d.scope_id == r.id), None) or next((d for d in rows if d.scope == "label"), None)


async def pay_label(db: AsyncSession, t: MusicTrack, deal: MusicLabelDeal, owed, sale_ref: str) -> Decimal:
    """Take the label's part out of what's left after the publishers, pay it, and write the statement line. Returns the
    label's credits; the caller pays the artist the rest. Doesn't commit."""
    label = await db.get(MusicLabel, deal.label_id)
    cut = from_milli(to_milli(owed) * deal.label_bp // FULL)
    paid = label.status == "approved"
    if cut > 0 and paid:
        await CreditService().add_earning(db, label.owner_id, cut)
    r = await db.get(MusicRelease, t.release_id)
    kind = sale_ref.split(":")[1] if sale_ref.startswith("music:") else "play"
    db.add(MusicLabelEarning(id=str(uuid.uuid4()), label_id=label.id, deal_id=deal.id, artist_id=t.artist_id, release_id=r.id, track_id=t.id,
                             release_title=r.title, track_title=t.title, kind=kind[:8], sale_ref=sale_ref,
                             label_credits=cut, artist_credits=Decimal(str(owed)) - Decimal(str(cut)), paid=paid))
    return cut


async def pay_waiting(db: AsyncSession, label: MusicLabel) -> Decimal:
    """What built up while the label was suspended, paid when it's reinstated."""
    rows = (await db.execute(select(MusicLabelEarning).where(
        MusicLabelEarning.label_id == label.id, MusicLabelEarning.paid.is_(False)).with_for_update())).scalars().all()
    total = sum((Decimal(str(x.label_credits)) for x in rows), Decimal(0))
    if total > 0:
        await CreditService().add_earning(db, label.owner_id, total)
    for x in rows:
        x.paid = True
    return total


async def stamp(db: AsyncSession, tracks: Iterable[MusicTrack], deal: Optional[MusicLabelDeal] = None):
    """Put a deal's terms on the songs it covers: the publishing share, and for a label the master owner, which is also
    who approves sync licenses. Instant licenses switch off, because the label hasn't agreed to them."""
    await db.flush()     # a new song has its id after this
    tracks = list(tracks)
    by = {t.id: deal for t in tracks} if deal else await deals_for(db, tracks)
    names: dict[str, tuple[MusicLabel, str]] = {}
    for t in tracks:
        d = by.get(t.id)
        if not d:
            continue
        if d.label_id not in names:
            lb = await db.get(MusicLabel, d.label_id)
            names[d.label_id] = lb, (await db.get(User, lb.owner_id)).email.lower()
        lb, email = names[d.label_id]
        t.pub_share_bp, t.instant = d.pub_bp, None
        if lb.kind == "label":
            t.master = {"owner": lb.name, "email": email, "percent": (t.master or {}).get("percent", 50)}


def unstamp(tracks: Iterable[MusicTrack], label: MusicLabel, artist: MusicArtist):
    """The songs are the artist's again."""
    for t in tracks:
        if (t.master or {}).get("owner") == label.name:
            t.master = {"owner": artist.name, "percent": t.master.get("percent", 50)}


# ── Who may do what ───────────────────────────────────────────────────────────────────────────────────

async def label_access(db: AsyncSession, me: User, label: MusicLabel) -> Optional[str]:
    """owner, admin, catalog, accounting, or None."""
    if label.owner_id == me.id:
        return "owner"
    return (await db.execute(select(MusicLabelMember.access).where(
        MusicLabelMember.label_id == label.id, MusicLabelMember.user_id == me.id))).scalar_one_or_none()


async def working_label(db: AsyncSession, me: User, artist: Optional[MusicArtist]) -> MusicLabel:
    """The label this request is made for, once it's clear this person may handle this artist's label music."""
    label = await db.get(MusicLabel, acting_label.get() or "")
    if not label or not artist or await label_access(db, me, label) not in ("owner", "admin", "catalog"):
        raise HTTPException(403, "You don't have access to this artist's music.")
    if label.status != "approved":
        raise HTTPException(403, "This label isn't active on Bazzy right now.")
    ok = ("active",) if artist.user_id else ("active", "offered")    # a page the label prepared can be filled while the artist decides
    if not (await db.execute(select(MusicLabelDeal.id).where(MusicLabelDeal.label_id == label.id, MusicLabelDeal.artist_id == artist.id,
                                                             MusicLabelDeal.status.in_(ok)).limit(1))).first():
        raise HTTPException(403, "You don't have a deal with this artist.")
    return label


async def may_add(db: AsyncSession, label: MusicLabel, artist: MusicArtist):
    """New releases need the general deal. A deal for one album or song doesn't open the artist's page to more."""
    if artist.user_id and not (await db.execute(select(MusicLabelDeal.id).where(
            MusicLabelDeal.label_id == label.id, MusicLabelDeal.artist_id == artist.id, MusicLabelDeal.status == "active",
            MusicLabelDeal.scope == "label").limit(1))).first():
        raise HTTPException(403, "Your deal with this artist covers specific music, so you can't add new releases. Offer a deal for everything you release for them.")


async def claim(db: AsyncSession, r: MusicRelease):
    """A release added while working for a label belongs to it."""
    if lid := acting_label.get():
        db.add(MusicLabelRelease(release_id=r.id, label_id=lid, added_by="label"))
        lb = await db.get(MusicLabel, lid)
        if lb.kind == "label" and not r.label:
            r.label = lb.name


async def guard(db: AsyncSession, r: Optional[MusicRelease] = None, tracks: Iterable[MusicTrack] = (), doing: str = "change this"):
    """Stop anyone but the label from doing something the deal gives to the label."""
    if acting_label.get():
        return
    d = await release_deal(db, r) if r else None
    if not d:
        d = next(iter((await deals_for(db, tracks)).values()), None)
    if d:
        lb = await db.get(MusicLabel, d.label_id)
        raise HTTPException(403, f"This music is under your deal with {lb.name}, so only they can {doing}.")


async def label_invited(db: AsyncSession, email: str) -> bool:
    """A label offered this address a deal or a place on its staff, so it may join while Bazzy Music is invite-only."""
    e = email.strip().lower()
    return bool((await db.execute(select(MusicLabelDeal.id).where(MusicLabelDeal.email == e, MusicLabelDeal.status == "offered").limit(1))).first()
                or (await db.execute(select(MusicLabelMember.id).where(MusicLabelMember.email == e).limit(1))).first())
