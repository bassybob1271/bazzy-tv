"""Bazzy for Labels: a label or distributor's own back end.

Someone applies, Bazzy's team approves them, and then they build a roster by offering artists a deal: the split, and
what it covers. Nothing about the money changes until the artist accepts, and only the artist's own confirmed account
can. For an artist who isn't on Bazzy yet the label can prepare a page of drafts; it goes to the artist when they accept.
The rules live in services/labels.py.
"""
from __future__ import annotations

import html
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Literal, Optional
from urllib.parse import urlencode

import structlog
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.music import (DEMO_MAIL_DOMAIN, EMAIL_RE, _clean_url, _slugify, artist_card, is_demo, is_staff,
                                  rebuild_publishing_sheet, release_out, track_out)
from app.core.config import settings
from app.core.security import get_current_user
from app.db.database import get_db
from app.models.models import (MusicArtist, MusicLabel, MusicLabelDeal, MusicLabelEarning, MusicLabelMember, MusicLabelRelease,
                               MusicMessage, MusicRelease, MusicTrack, User)
from app.services import labels
from app.services.money import num

log = structlog.get_logger()
router = APIRouter(prefix="/music/labels", tags=["music-labels"])

OPEN_OFFERS = 200        # waiting for an answer at once
MAX_STAFF = 50
SCOPES = {"label": "Everything the label releases for them", "release": "One release", "track": "One song"}


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _confirmed(me: User):
    if not me.is_verified and not me.email.lower().endswith(DEMO_MAIL_DOMAIN):
        raise HTTPException(403, "Confirm your email address first. The link is in your inbox.")


def _site(path: str) -> str:
    return settings.MUSIC_SITE_URL.rstrip("/") + path


async def _tell(db: AsyncSession, sender_id: str, to: Optional[User], email: str, subject: str, text: str, path: str, cta: str):
    """A note in their Bazzy inbox if they're a member, and an email either way. Committed by the caller."""
    from app.services import mailer
    if to:
        db.add(MusicMessage(id=str(uuid.uuid4()), sender_id=sender_id, recipient_id=to.id, kind="message",
                            subject=subject[:150], text=f"{text}\n\n{_site(path)}"))
    if email.lower().endswith(DEMO_MAIL_DOMAIN):
        return
    url = _site(path) if to else _site("/auth/register?" + urlencode({"email": email, "redirect": path}))
    try:
        await mailer.send(email, subject, f"{text}\n\n{url}", mailer.button_html(html.escape(subject), html.escape(text), cta, html.escape(url)))
    except Exception:   # mail that can't go out never blocks the deal
        pass


async def _member(db: AsyncSession, email: str) -> Optional[User]:
    return (await db.execute(select(User).where(func.lower(User.email) == email.lower(), User.is_active.is_(True)))).scalar_one_or_none()


async def _labels_of(db: AsyncSession, me: User) -> list[tuple[MusicLabel, str]]:
    """The labels this person owns or works for. A staff invite links itself here, once their email is confirmed."""
    if me.is_verified:
        await db.execute(update(MusicLabelMember).where(MusicLabelMember.email == me.email.lower(), MusicLabelMember.user_id.is_(None))
                         .values(user_id=me.id))
        await db.commit()
    own = (await db.execute(select(MusicLabel).where(MusicLabel.owner_id == me.id))).scalars().all()
    works = (await db.execute(select(MusicLabel, MusicLabelMember.access).join(MusicLabelMember, MusicLabelMember.label_id == MusicLabel.id)
                              .where(MusicLabelMember.user_id == me.id).order_by(MusicLabel.name))).all()
    return [(x, "owner") for x in own] + [(x, a) for x, a in works if x.owner_id != me.id]


NEEDS = {"see": ("owner", "admin", "catalog", "accounting"), "music": ("owner", "admin", "catalog"),
         "money": ("owner", "admin", "accounting"), "deals": ("owner", "admin"), "staff": ("owner",)}


async def _label(db: AsyncSession, me: User, need: str, active: bool = True) -> MusicLabel:
    """The label this person is working for, if they may do this there. `active`: only while Bazzy has it approved."""
    mine = await _labels_of(db, me)
    want = labels.acting_label.get()
    lb, access = next(((x, a) for x, a in mine if x.id == want), (None, None)) if want else (mine[0] if mine else (None, None))
    if not lb:
        raise HTTPException(404, "You don't have a label on Bazzy yet.")
    if access not in NEEDS[need]:
        raise HTTPException(403, "Your access at the label doesn't cover this. Ask the owner.")
    if active and lb.status != "approved":
        raise HTTPException(403, "Bazzy is still checking your label." if lb.status == "pending" else "This label isn't active on Bazzy right now.")
    return lb


def _label_out(lb: MusicLabel, access: Optional[str] = None) -> dict:
    return {"id": lb.id, "name": lb.name, "kind": lb.kind, "website": lb.website or "", "about": lb.about or "", "status": lb.status} | (
        {"access": access} if access else {})


def _covers(d: MusicLabelDeal, titles: dict[str, str]) -> str:
    if d.scope == "label":
        return SCOPES["label"]
    return titles.get(d.scope_id) or ("A release" if d.scope == "release" else "A song")


async def _titles(db: AsyncSession, deals: list[MusicLabelDeal]) -> dict[str, str]:
    rel = {d.scope_id for d in deals if d.scope == "release"} | {x for d in deals for x in d.existing or []}
    trk = {d.scope_id for d in deals if d.scope == "track"}
    out = dict((await db.execute(select(MusicRelease.id, MusicRelease.title).where(MusicRelease.id.in_(rel)))).all()) if rel else {}
    if trk:
        out |= dict((await db.execute(select(MusicTrack.id, MusicTrack.title).where(MusicTrack.id.in_(trk)))).all())
    return out


def _deal_out(d: MusicLabelDeal, titles: dict[str, str], old: Optional[MusicLabelDeal] = None) -> dict:
    iso = lambda x: x.isoformat() if x else None  # noqa: E731
    return {"id": d.id, "scope": d.scope, "scope_id": d.scope_id, "covers": _covers(d, titles), "status": d.status, "note": d.note or "",
            "existing": [{"id": x, "title": titles[x]} for x in d.existing or [] if x in titles],
            "label_percent": d.label_bp / 100, "artist_percent": (labels.FULL - d.label_bp) / 100, "publishing_percent": d.pub_bp / 100,
            "before": {"label_percent": old.label_bp / 100, "artist_percent": (labels.FULL - old.label_bp) / 100, "publishing_percent": old.pub_bp / 100} if old else None,
            "created_at": iso(d.created_at), "answered_at": iso(d.answered_at), "ended_at": iso(d.ended_at)}


# ── Applying ──────────────────────────────────────────────────────────────────────────────────────────

class ApplyIn(BaseModel):
    name: str = Field(..., min_length=2, max_length=200)
    kind: Literal["label", "distributor"] = "label"
    website: str = Field("", max_length=500)
    about: str = Field(..., min_length=10, max_length=3000)


@router.post("", status_code=201)
async def apply(req: ApplyIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Ask Bazzy for a label account. Again after a no, it goes back in the queue."""
    _confirmed(me)
    if is_demo(me):
        raise HTTPException(403, "The demo login can only look.")
    lb = (await db.execute(select(MusicLabel).where(MusicLabel.owner_id == me.id))).scalar_one_or_none()
    if lb and lb.status not in ("pending", "declined"):
        raise HTTPException(409, "You already have a label on Bazzy.")
    if not lb:
        lb = MusicLabel(id=str(uuid.uuid4()), owner_id=me.id, name="")
        db.add(lb)
    lb.name, lb.kind, lb.website, lb.about, lb.status = req.name.strip(), req.kind, _clean_url(req.website), req.about.strip(), "pending"
    await db.commit()
    from app.services import mailer
    for e in {x.strip().lower() for x in (settings.BAZZY_STAFF_EMAILS or "").split(",") if x.strip()}:
        try:
            await mailer.send(e, f"New {lb.kind} application: {lb.name}", f"{lb.name} asked for a {lb.kind} account.\n\nReview it: {_site('/studio')} (Platform)")
        except Exception:
            pass
    return _label_out(lb, "owner")


class ReviewIn(BaseModel):
    status: Literal["approved", "declined", "suspended"]


@router.get("/review")
async def to_review(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Bazzy's team: every label, the ones waiting first."""
    if not is_staff(me):
        raise HTTPException(403, "For the Bazzy team only.")
    rows = (await db.execute(select(MusicLabel, User).join(User, User.id == MusicLabel.owner_id).order_by(MusicLabel.created_at))).all()
    artists = dict((await db.execute(select(MusicLabelDeal.label_id, func.count(func.distinct(MusicLabelDeal.artist_id)))
                                     .where(MusicLabelDeal.status == "active").group_by(MusicLabelDeal.label_id))).all())
    out = [_label_out(x) | {"owner": {"name": u.display_name, "email": u.email}, "artists": artists.get(x.id, 0),
                            "created_at": x.created_at.isoformat() if x.created_at else None} for x, u in rows]
    return sorted(out, key=lambda x: x["status"] != "pending")


@router.post("/review/{label_id}")
async def review(label_id: str, req: ReviewIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Approve, decline or suspend. While suspended, artists are still paid; the label's part waits, and is paid if it's reinstated."""
    if not is_staff(me):
        raise HTTPException(403, "For the Bazzy team only.")
    lb = (await db.execute(select(MusicLabel).where(MusicLabel.id == label_id).with_for_update())).scalar_one_or_none()
    if not lb:
        raise HTTPException(404, "No such label")
    ok = {"approved": ("pending", "declined", "suspended"), "declined": ("pending",), "suspended": ("approved",)}
    if lb.status not in ok[req.status]:
        raise HTTPException(409, f"This label is {lb.status}.")
    was, lb.status, lb.reviewed_by, lb.reviewed_at = lb.status, req.status, me.id, _now()
    paid = await labels.pay_waiting(db, lb) if req.status == "approved" else Decimal(0)
    owner = await db.get(User, lb.owner_id)
    text = {"approved": f"{lb.name} is approved. You can offer deals to artists and bring your catalog in.",
            "declined": f"We couldn't confirm {lb.name} from what you sent. Update your application with more about who you are and send it again.",
            "suspended": f"{lb.name} is on hold while we look into something. Your artists are still paid. Your share of new sales is kept aside until this is settled."}[req.status]
    await _tell(db, me.id, owner, owner.email, f"{lb.name} on Bazzy", text, "/label", "Open Bazzy for Labels")
    await db.commit()
    log.info("music.label_review", label=lb.id, was=was, now=lb.status, by=me.id, paid=str(paid))
    return _label_out(lb)


# ── The label's roster and deals ──────────────────────────────────────────────────────────────────────

@router.get("/me")
async def my_labels(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Everything the label page needs. `label` is null until they apply."""
    mine = await _labels_of(db, me)
    want = labels.acting_label.get()
    lb, access = next(((x, a) for x, a in mine if x.id == want), mine[0] if mine else (None, None))
    if not lb:
        return {"label": None, "labels": [], "roster": [], "staff": [], "name": me.display_name or ""}
    staff = []
    if access == "owner":
        staff = [{"id": m.id, "email": m.email, "name": m.name or "", "access": m.access, "joined": m.user_id is not None} for m in (await db.execute(
            select(MusicLabelMember).where(MusicLabelMember.label_id == lb.id).order_by(MusicLabelMember.created_at))).scalars()]
    return {"label": _label_out(lb, access), "labels": [{"id": x.id, "name": x.name} for x, _ in mine],
            "roster": await _roster(db, lb), "staff": staff, "name": me.display_name or ""}


async def _roster(db: AsyncSession, lb: MusicLabel) -> list[dict]:
    deals = (await db.execute(select(MusicLabelDeal).where(MusicLabelDeal.label_id == lb.id)
                              .order_by(MusicLabelDeal.created_at.desc()))).scalars().all()
    if not deals:
        return []
    artists = {a.id: a for a in (await db.execute(select(MusicArtist).where(MusicArtist.id.in_({d.artist_id for d in deals})))).scalars()}
    titles, by_id = await _titles(db, deals), {d.id: d for d in deals}
    count = dict((await db.execute(select(MusicRelease.artist_id, func.count()).join(MusicLabelRelease, MusicLabelRelease.release_id == MusicRelease.id)
                                   .where(MusicLabelRelease.label_id == lb.id).group_by(MusicRelease.artist_id))).all())
    earned = {a: (x, y) for a, x, y in (await db.execute(select(
        MusicLabelEarning.artist_id, func.sum(MusicLabelEarning.label_credits), func.sum(MusicLabelEarning.artist_credits))
        .where(MusicLabelEarning.label_id == lb.id).group_by(MusicLabelEarning.artist_id))).all()}
    out = []
    for aid, a in artists.items():
        mine = [d for d in deals if d.artist_id == aid]
        live = [d for d in mine if d.status in ("active", "offered")]
        out.append({"artist": artist_card(a) | {"id": a.id}, "joined": a.user_id is not None, "email": next((d.email for d in mine if d.email), "") or "",
                    "deals": [_deal_out(d, titles, by_id.get(d.replaces_id)) for d in (live or mine[:1])],
                    "active": any(d.status == "active" for d in mine), "can_add": any(d.scope == "label" and d.status == "active" for d in mine)
                    or (not a.user_id and any(d.status == "offered" for d in mine)),
                    "releases": count.get(aid, 0), "label_credits": num(earned.get(aid, (0, 0))[0] or 0), "artist_credits": num(earned.get(aid, (0, 0))[1] or 0)})
    return sorted(out, key=lambda r: r["artist"]["name"].lower())


@router.get("/artists")
async def find_artists(q: str = Query("", max_length=100), me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Artists already on Bazzy, by name, with the music fans can see: what a deal could cover."""
    lb = await _label(db, me, "deals")
    if len(q.strip()) < 2:
        return []
    like = "%" + q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
    rows = (await db.execute(select(MusicArtist).where(MusicArtist.name.ilike(like, escape="\\"), MusicArtist.is_published.is_(True),
                                                       MusicArtist.user_id.is_not(None)).order_by(MusicArtist.name).limit(12))).scalars().all()
    return [artist_card(a) | {"id": a.id, "releases": await _public_releases(db, a.id, lb)} for a in rows]


async def _public_releases(db: AsyncSession, artist_id: str, lb: MusicLabel) -> list[dict]:
    rows = (await db.execute(select(MusicRelease).where(MusicRelease.artist_id == artist_id, MusicRelease.status == "published")
                             .order_by(MusicRelease.release_date.desc()))).scalars().all()
    ours = set((await db.execute(select(MusicLabelRelease.release_id).where(MusicLabelRelease.label_id == lb.id))).scalars())
    return [{"id": r.id, "title": r.title, "ours": r.id in ours, "tracks": [{"id": t.id, "title": t.title} for t in r.tracks]} for r in rows]


@router.get("/artists/{artist_id}/covers")
async def coverable(artist_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    lb = await _label(db, me, "deals")
    await _on_roster(db, lb, artist_id)
    return await _public_releases(db, artist_id, lb)


class OfferIn(BaseModel):
    artist_id: Optional[str] = None                         # someone on Bazzy, or already on the roster
    name: str = Field("", max_length=200)                   # or someone new, by name and email
    email: str = Field("", max_length=255)
    scope: Literal["label", "release", "track"] = "label"
    scope_id: Optional[str] = None
    existing: list[str] = Field(default_factory=list, max_length=200)
    label_percent: Decimal = Field(..., gt=0, le=95, decimal_places=2)
    publishing_percent: Decimal = Field(Decimal(15), ge=0, le=50, decimal_places=2)
    note: str = Field("", max_length=2000)


async def _on_roster(db: AsyncSession, lb: MusicLabel, artist_id: str) -> bool:
    if not (await db.execute(select(MusicLabelDeal.id).where(MusicLabelDeal.label_id == lb.id, MusicLabelDeal.artist_id == artist_id).limit(1))).first():
        raise HTTPException(404, "That artist isn't on your roster.")
    return True


@router.post("/deals", status_code=201)
async def offer(req: OfferIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Offer an artist a deal, or new terms on one they have. Nothing changes until they accept."""
    lb = await _label(db, me, "deals")
    if (await db.execute(select(func.count()).select_from(MusicLabelDeal).where(
            MusicLabelDeal.label_id == lb.id, MusicLabelDeal.status == "offered"))).scalar_one() >= OPEN_OFFERS:
        raise HTTPException(429, f"You have {OPEN_OFFERS} offers waiting for an answer. Withdraw some first.")
    email = req.email.strip().lower()
    if req.artist_id:
        a = await db.get(MusicArtist, req.artist_id)
        if not a or not a.user_id or not a.is_published:
            await _on_roster(db, lb, req.artist_id)
        if not a.user_id:    # a page this label prepared: the same address, unless they correct it
            email = email or (await db.execute(select(MusicLabelDeal.email).where(MusicLabelDeal.artist_id == a.id)
                                               .order_by(MusicLabelDeal.created_at.desc()).limit(1))).scalar_one()
        to = await db.get(User, a.user_id) if a.user_id else await _member(db, email)
    else:
        if not req.name.strip():
            raise HTTPException(400, "Add the artist's name.")
        if req.scope != "label":
            raise HTTPException(400, "Start with a deal for everything you release for them.")
        a, to = None, await _member(db, email)
    if not a or not a.user_id:
        if not EMAIL_RE.match(email):
            raise HTTPException(400, "Add the artist's own email address. The offer goes there, and only they can accept it.")
        if email in {me.email.lower(), (await db.get(User, lb.owner_id)).email.lower()}:
            raise HTTPException(400, "That's the label's own address. The artist has to accept from theirs.")
        if (await db.execute(select(MusicLabelMember.id).where(MusicLabelMember.label_id == lb.id, MusicLabelMember.email == email))).first():
            raise HTTPException(400, "That person works at your label. The artist has to accept from their own address.")
    if not a:
        a = MusicArtist(id=str(uuid.uuid4()), user_id=None, name=req.name.strip(), slug=f"{_slugify(req.name)}-{uuid.uuid4().hex[:6]}", is_published=False)
        db.add(a)
        await db.flush()
    scope_id = None
    if req.scope == "release":
        r = await db.get(MusicRelease, req.scope_id or "")
        if not r or r.artist_id != a.id or not await _may_name(db, lb, r):
            raise HTTPException(404, "Pick one of their releases.")
        scope_id = r.id
    if req.scope == "track":
        t = await db.get(MusicTrack, req.scope_id or "")
        if not t or t.artist_id != a.id or not await _may_name(db, lb, await db.get(MusicRelease, t.release_id)):
            raise HTTPException(404, "Pick one of their songs.")
        scope_id = t.id
    existing = []
    if req.scope == "label":
        for rid in dict.fromkeys(req.existing):
            r = await db.get(MusicRelease, rid)
            if not r or r.artist_id != a.id or not await _may_name(db, lb, r):
                raise HTTPException(404, "One of those releases isn't theirs any more. Check the list and try again.")
            existing.append(rid)
    same = [MusicLabelDeal.label_id == lb.id, MusicLabelDeal.artist_id == a.id, MusicLabelDeal.scope == req.scope,
            MusicLabelDeal.scope_id == scope_id if scope_id else MusicLabelDeal.scope_id.is_(None)]
    await db.execute(update(MusicLabelDeal).where(*same, MusicLabelDeal.status == "offered").values(status="withdrawn", answered_at=_now()))
    old = (await db.execute(select(MusicLabelDeal).where(*same, MusicLabelDeal.status == "active"))).scalar_one_or_none()
    d = MusicLabelDeal(id=str(uuid.uuid4()), label_id=lb.id, artist_id=a.id, email=None if a.user_id else email, scope=req.scope, scope_id=scope_id,
                       existing=existing, label_bp=int(req.label_percent * 100), pub_bp=int(req.publishing_percent * 100), note=req.note.strip() or None,
                       status="offered", replaces_id=old.id if old else None, offered_by=me.id)
    db.add(d)
    await db.flush()
    titles = await _titles(db, [d])
    subject = f"New terms from {lb.name}" if old else f"{lb.name} sent you a deal on Bazzy"
    text = (f"{lb.name} is offering you {(labels.FULL - d.label_bp) / 100:g}% and keeping {d.label_bp / 100:g}%. It covers: {_covers(d, titles)}. "
            "Nothing changes unless you accept. You'll see every term first.")
    await _tell(db, me.id, to, to.email if to else email, subject, text, "/label/offers", "See the offer" if to else "Join Bazzy to see the offer")
    await db.commit()
    return _deal_out(d, titles, old)


async def _may_name(db: AsyncSession, lb: MusicLabel, r: Optional[MusicRelease]) -> bool:
    """A label can name music fans can see, or its own. Someone's unreleased drafts stay unseen."""
    return bool(r and (r.status == "published" or await labels.release_label(db, r.id) == lb.id))


async def _own_deal(db: AsyncSession, me: User, deal_id: str) -> tuple[MusicLabel, MusicLabelDeal]:
    lb = None if is_staff(me) and not labels.acting_label.get() else await _label(db, me, "deals")
    d = (await db.execute(select(MusicLabelDeal).where(MusicLabelDeal.id == deal_id).with_for_update())).scalar_one_or_none()
    if not d or (lb and d.label_id != lb.id):
        raise HTTPException(404, "No such deal")
    return lb or await db.get(MusicLabel, d.label_id), d


@router.post("/deals/{deal_id}/withdraw")
async def withdraw(deal_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    _, d = await _own_deal(db, me, deal_id)
    if d.status != "offered":
        raise HTTPException(409, "They've already answered this offer.")
    d.status, d.answered_at = "withdrawn", _now()
    await db.commit()
    return {"status": d.status}


class EndIn(BaseModel):
    music: Literal["artist", "down"] = "artist"      # the music goes to the artist, or what the label added comes down


@router.post("/deals/{deal_id}/end")
async def end(deal_id: str, req: EndIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """End a deal. Sales already made keep the split they were paid under. The label ends it, or Bazzy's team can."""
    lb, d = await _own_deal(db, me, deal_id)
    if d.status != "active":
        raise HTTPException(409, "This deal isn't running.")
    d.status, d.ended_at = "ended", _now()
    await db.execute(update(MusicLabelDeal).where(MusicLabelDeal.replaces_id == d.id, MusicLabelDeal.status == "offered")
                     .values(status="withdrawn", answered_at=_now()))
    await db.flush()
    a = await db.get(MusicArtist, d.artist_id)
    marks = (await db.execute(select(MusicLabelRelease).join(MusicRelease, MusicRelease.id == MusicLabelRelease.release_id)
                              .where(MusicLabelRelease.label_id == lb.id, MusicRelease.artist_id == a.id))).scalars().all()
    down, freed = 0, []
    for m in marks:
        r = await db.get(MusicRelease, m.release_id)
        if await labels.release_deal(db, r):     # another deal still covers it
            continue
        if req.music == "down" and m.added_by == "label":
            r.status, down = "draft", down + 1
            continue
        await db.delete(m)
        freed += r.tracks
    if d.scope == "track" and (t := await db.get(MusicTrack, d.scope_id)):
        freed.append(t)
    await db.flush()
    still = await labels.deals_for(db, freed)
    labels.unstamp([t for t in freed if t.id not in still], lb, a)
    owner = await db.get(User, a.user_id)
    text = f"Your deal with {lb.name} has ended. " + ("The music the label added has come down. Anything else is yours again, and new sales pay you in full."
                                                      if down else "The music is yours, and new sales pay you in full.")
    await _tell(db, me.id, owner, owner.email, f"Your deal with {lb.name} has ended", text, "/label/offers", "See your deals")
    await db.commit()
    return {"status": d.status, "taken_down": down}


# ── The artist: see and answer offers ─────────────────────────────────────────────────────────────────

async def _artist_of(db: AsyncSession, me: User) -> Optional[MusicArtist]:
    return (await db.execute(select(MusicArtist).where(MusicArtist.user_id == me.id))).scalar_one_or_none()


@router.get("/offers")
async def offers(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Deals offered to this person, and the ones they have. Offers sent to their email show once it's confirmed."""
    a = await _artist_of(db, me)
    who = [MusicLabelDeal.artist_id == a.id] if a else []
    if me.is_verified:
        who.append((MusicLabelDeal.email == me.email.lower()) & (MusicLabelDeal.status == "offered"))
    rows = (await db.execute(select(MusicLabelDeal, MusicLabel, MusicArtist).join(MusicLabel, MusicLabel.id == MusicLabelDeal.label_id)
                             .join(MusicArtist, MusicArtist.id == MusicLabelDeal.artist_id)
                             .where(or_(*who), MusicLabelDeal.status.in_(("offered", "active")))
                             .order_by(MusicLabelDeal.created_at.desc()))).all() if who else []
    rows = [x for x in rows if x[0].status == "active" or (x[1].status == "approved" and x[2].user_id in (None, me.id))]
    deals = [d for d, _, _ in rows]
    old = {d.id: d for d in (await db.execute(select(MusicLabelDeal).where(
        MusicLabelDeal.id.in_([d.replaces_id for d in deals if d.replaces_id])))).scalars()} if deals else {}
    titles = await _titles(db, deals)
    return {"email": me.email, "confirmed": bool(me.is_verified), "deals": [
        _deal_out(d, titles, old.get(d.replaces_id) if d.status == "offered" else None) | {
            "label": {"name": lb.name, "kind": lb.kind, "website": lb.website or ""}, "artist_name": art.name, "new_page": art.user_id is None and a is None,
            "joins_page": a.name if a and art.user_id is None else None} for d, lb, art in rows]}


async def _my_offer(db: AsyncSession, me: User, deal_id: str) -> tuple[MusicLabelDeal, MusicArtist]:
    _confirmed(me)
    d = (await db.execute(select(MusicLabelDeal).where(MusicLabelDeal.id == deal_id).with_for_update())).scalar_one_or_none()
    a = await db.get(MusicArtist, d.artist_id) if d else None
    if not a or not (a.user_id == me.id if a.user_id else d.email == me.email.lower()):
        raise HTTPException(404, "No such offer")       # an artist's team can't answer for them
    if d.status != "offered":
        raise HTTPException(409, "This offer isn't open any more." if d.status == "withdrawn" else "You've already answered this offer.")
    return d, a


@router.post("/offers/{deal_id}/accept")
async def accept(deal_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    d, a = await _my_offer(db, me, deal_id)
    lb = await db.get(MusicLabel, d.label_id)
    if lb.status != "approved":
        raise HTTPException(409, "This label isn't active on Bazzy right now.")
    if not a.user_id:
        a = await _take_page(db, me, a)
    # What the deal brings in can't already be under someone else's
    bring = [d.scope_id] if d.scope == "release" else list(d.existing or []) if d.scope == "label" else []
    songs: list[MusicTrack] = []
    for rid in bring:
        r = await db.get(MusicRelease, rid)
        if not r or r.artist_id != a.id:
            if d.scope == "release":
                raise HTTPException(409, "That release isn't on your page any more. Ask the label for a new offer.")
            continue
        for x in (await labels.deals_for(db, r.tracks)).values():
            if x.label_id != lb.id:
                raise HTTPException(409, f"“{r.title}” is already under a deal with {(await db.get(MusicLabel, x.label_id)).name}.")
        mark = await db.get(MusicLabelRelease, rid)
        if mark and mark.label_id != lb.id:
            mark.label_id, mark.added_by = lb.id, "deal"
        elif not mark:
            db.add(MusicLabelRelease(release_id=rid, label_id=lb.id, added_by="deal"))
    if d.scope == "track":
        t = await db.get(MusicTrack, d.scope_id)
        if not t or t.artist_id != a.id:
            raise HTTPException(409, "That song isn't on your page any more. Ask the label for a new offer.")
        x = await labels.deal_for(db, t)
        if x and x.label_id != lb.id:
            raise HTTPException(409, f"“{t.title}” is already under a deal with {(await db.get(MusicLabel, x.label_id)).name}.")
    # New terms replace whatever is running for the same music
    await db.execute(update(MusicLabelDeal).where(
        MusicLabelDeal.label_id == lb.id, MusicLabelDeal.artist_id == a.id, MusicLabelDeal.scope == d.scope, MusicLabelDeal.status == "active",
        MusicLabelDeal.scope_id == d.scope_id if d.scope_id else MusicLabelDeal.scope_id.is_(None)).values(status="ended", ended_at=_now()))
    d.status, d.answered_by, d.answered_at = "active", me.id, _now()
    await db.flush()
    songs = list((await db.execute(select(MusicTrack).where(MusicTrack.artist_id == a.id))).scalars())
    under = await labels.deals_for(db, songs)
    await labels.stamp(db, [t for t in songs if t.id in under and under[t.id].id == d.id])
    by = await db.get(User, d.offered_by or lb.owner_id)
    await _tell(db, me.id, by, by.email, f"{a.name} accepted your deal", f"{a.name} accepted: {d.label_bp / 100:g}% to {lb.name}, "
                f"{(labels.FULL - d.label_bp) / 100:g}% to the artist, on every sale from now on.", "/label", "Open your roster")
    await db.commit()
    log.info("music.label_deal", deal=d.id, label=lb.id, artist=a.id, by=me.id)
    return {"status": d.status, "artist_slug": a.slug, "page_public": a.is_published}


@router.post("/offers/{deal_id}/decline")
async def decline(deal_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    d, a = await _my_offer(db, me, deal_id)
    d.status, d.answered_by, d.answered_at = "declined", me.id, _now()
    by = await db.get(User, d.offered_by)
    await _tell(db, me.id, by, by.email, f"{a.name} declined your offer", f"{a.name} said no to these terms. "
                + ("The deal you have now carries on." if d.replaces_id else "Nothing has changed."), "/label", "Open your roster")
    await db.commit()
    return {"status": d.status}


async def _take_page(db: AsyncSession, me: User, page: MusicArtist) -> MusicArtist:
    """Hand a page the label prepared to the artist: it becomes theirs, or its music joins the page they already have."""
    mine = await _artist_of(db, me)
    if not mine:
        page.user_id = me.id
        plain = _slugify(page.name)     # nobody has seen the page yet, so it can have the clean address if that's free
        if not (await db.execute(select(MusicArtist.id).where(MusicArtist.slug == plain))).first():
            page.slug = plain
        mine = page
        await db.flush()
    else:
        for m in (MusicRelease, MusicTrack, MusicLabelDeal):
            await db.execute(update(m).where(m.artist_id == page.id).values(artist_id=mine.id).execution_options(synchronize_session="fetch"))
        await db.flush()
        await db.delete(page)
        await db.flush()
    for t in (await db.execute(select(MusicTrack).where(MusicTrack.artist_id == mine.id))).scalars().all():
        await rebuild_publishing_sheet(db, t, me.id)
    return mine


# ── The label's music and statements ──────────────────────────────────────────────────────────────────

@router.get("/artists/{artist_id}/music")
async def music(artist_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """The label's own releases for one artist, in the shape the release editor uses. Their other music isn't here."""
    lb = await _label(db, me, "music")
    await _on_roster(db, lb, artist_id)
    a = await db.get(MusicArtist, artist_id)
    rows = (await db.execute(select(MusicRelease).join(MusicLabelRelease, MusicLabelRelease.release_id == MusicRelease.id)
                             .where(MusicRelease.artist_id == a.id, MusicLabelRelease.label_id == lb.id)
                             .order_by(MusicRelease.release_date.desc(), MusicRelease.created_at.desc()))).scalars().all()
    return artist_card(a) | {"id": a.id, "pick": None, "public": a.is_published, "joined": a.user_id is not None,
                             "releases": [release_out(r, [track_out(t, owner=True) for t in r.tracks]) for r in rows]}


def _lines(rows, names: dict[str, str]) -> dict:
    """Statement lines by artist, release and song, biggest first."""
    out: dict[tuple, dict] = {}
    for e in rows:
        x = out.setdefault((e.artist_id, e.release_id, e.track_id), {"artist": names.get(e.artist_id, ""), "release": e.release_title, "song": e.track_title,
                           "plays": 0, "sales": 0, "licenses": 0, "label_credits": Decimal(0), "artist_credits": Decimal(0)})
        x["plays" if e.kind == "play" else "sales" if e.kind == "buy" else "licenses"] += 1
        x["label_credits"] += Decimal(str(e.label_credits))
        x["artist_credits"] += Decimal(str(e.artist_credits))
    rows_ = sorted(out.values(), key=lambda x: -(x["label_credits"] + x["artist_credits"]))
    total = {k: sum((x[k] for x in rows_), Decimal(0)) for k in ("label_credits", "artist_credits")}
    waiting = sum((Decimal(str(e.label_credits)) for e in rows if not e.paid), Decimal(0))
    return {"lines": [x | {k: num(x[k]) for k in total} for x in rows_], **{k: num(v) for k, v in total.items()}, "waiting_credits": num(waiting)}


def _month(month: Optional[str]) -> tuple[datetime, datetime]:
    start = datetime.strptime(month, "%Y-%m").replace(tzinfo=timezone.utc) if month else _now().replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    return start, (start + timedelta(days=32)).replace(day=1)


MONTH = Query(None, pattern=r"^20\d{2}-(0[1-9]|1[0-2])$")


@router.get("/statement")
async def statement(month: Optional[str] = MONTH, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """One month (UTC) of the label's sales, by artist, release and song."""
    lb = await _label(db, me, "money", active=False)
    start, stop = _month(month)
    rows = (await db.execute(select(MusicLabelEarning).where(MusicLabelEarning.label_id == lb.id, MusicLabelEarning.created_at >= start,
                                                             MusicLabelEarning.created_at < stop))).scalars().all()
    names = dict((await db.execute(select(MusicArtist.id, MusicArtist.name).where(MusicArtist.id.in_({e.artist_id for e in rows})))).all()) if rows else {}
    return {"month": start.strftime("%Y-%m")} | _lines(rows, names)


@router.get("/offers/statement")
async def artist_statement(month: Optional[str] = MONTH, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """The artist's side of the same sales, from every label they have a deal with."""
    a = await _artist_of(db, me)
    start, stop = _month(month)
    rows = (await db.execute(select(MusicLabelEarning).where(MusicLabelEarning.artist_id == a.id, MusicLabelEarning.created_at >= start,
                                                             MusicLabelEarning.created_at < stop))).scalars().all() if a else []
    out = {"month": start.strftime("%Y-%m")} | _lines(rows, {a.id: a.name} if a else {})
    out.pop("waiting_credits")
    return out


# ── The label's staff ─────────────────────────────────────────────────────────────────────────────────

class StaffIn(BaseModel):
    email: str = Field(..., max_length=255)
    name: str = Field("", max_length=200)
    access: Literal["admin", "catalog", "accounting"] = "catalog"


@router.post("/staff", status_code=201)
async def add_staff(req: StaffIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    lb = await _label(db, me, "staff")
    email = req.email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(400, "That isn't an email address.")
    if email == me.email.lower():
        raise HTTPException(400, "That's you.")
    have = (await db.execute(select(MusicLabelMember).where(MusicLabelMember.label_id == lb.id))).scalars().all()
    if any(m.email == email for m in have):
        raise HTTPException(409, "They already work at your label.")
    if len(have) >= MAX_STAFF:
        raise HTTPException(400, f"A label can have up to {MAX_STAFF} people.")
    u = await _member(db, email)
    m = MusicLabelMember(id=str(uuid.uuid4()), label_id=lb.id, email=email, name=req.name.strip() or None, access=req.access,
                         user_id=u.id if u and u.is_verified else None)
    db.add(m)
    await _tell(db, me.id, u, email, f"You're on the team at {lb.name}", f"{lb.name} gave you access to its label account on Bazzy Music. "
                f"Sign in with {email} to open it.", "/label", "Open Bazzy for Labels" if u else "Join and open it")
    await db.commit()
    return {"id": m.id, "email": m.email, "name": m.name or "", "access": m.access, "joined": m.user_id is not None}


@router.delete("/staff/{member_id}", status_code=204)
async def remove_staff(member_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    lb = await _label(db, me, "staff", active=False)
    m = await db.get(MusicLabelMember, member_id)
    if not m or m.label_id != lb.id:
        raise HTTPException(404, "Not on your team")
    await db.delete(m)
    await db.commit()
