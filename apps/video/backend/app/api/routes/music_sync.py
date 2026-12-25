"""Bazzy Music sync licensing: "Sync this song".

A music supervisor, filmmaker, agency or brand asks to use a song in their project:

  1. query      the client tells the artist what it's for (project, use, media, territory, term). No price yet.
  2. open       the artist answers: interested (the client can now make an offer) or passes.
  3. offered    the client offers a fee in credits. The fee is held from their wallet straight away.
     countered  the artist can counter; the client can accept the counter or offer again.
  4. accepted   the artist agrees to the price. Everyone holding rights in the song (the master owner and each
                publisher) is asked to approve. A holder who is the artist is approved already.
  5. licensed   when the last holder approves, the fee is paid out (master side by the song's split, publishing
                side by the publishing shares), and the client gets the license, the cue sheet and the master.

Instant licenses skip all of that: for songs whose rights holders have pre-cleared them, anyone can license
the song on the spot at a fixed price — $250 for a campaign, $500 for an indie film — and gets the license,
cue sheet and master straight away. Paid out exactly like a negotiated deal.

Either side can walk away before it's licensed (declined / withdrawn / passed); held credits go straight back.
The button only shows on songs whose master and publishing rights are filled in (see music.sync_missing).
Everything happens in the Bazzy inbox: no one sees anyone's email address.
"""
from __future__ import annotations

import hashlib
import hmac
import html
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.api.routes.music import (_charge, _publishing_view, file_url, instant_tiers, my_artist, sync_missing,
                                  team_access, DEMO_MAIL_DOMAIN)
from app.core.config import settings
from app.core.security import get_current_user
from app.db.database import get_db
from app.models.models import (CreditTransaction, MusicArtist, MusicLabel, MusicLabelEarning, MusicMessage, MusicRelease, MusicSyncDeal, MusicTrack,
                               SplitShare, SplitSheet, TransactionType, User)
from app.services.credit_service import creator_share
from app.services.money import from_milli, num, to_milli
from app.services import labels
from app.services.splits import FULL, pay_sale, sheet_for

router = APIRouter(prefix="/music/sync", tags=["music-sync"])

USE_TYPES = ("film", "tv", "ad", "trailer", "game", "web", "podcast", "live", "other")
USE_LABELS = {"film": "Film", "tv": "TV", "ad": "Advertising", "trailer": "Trailer / promo", "game": "Video game",
              "web": "Online / social", "podcast": "Podcast", "live": "Live event", "other": "Other"}
OPEN = ("query", "open", "offered", "countered", "accepted")
QUERIES_A_DAY = 10
MAX_FEE = Decimal("100000000")   # $1M in credits


# ── Shapes ─────────────────────────────────────────────────────────────────────────────────────────────

class QueryIn(BaseModel):
    project: str = Field(..., min_length=2, max_length=300)
    company: str = Field("", max_length=200)
    use_type: Literal[USE_TYPES] = "film"  # type: ignore[valid-type]
    use_detail: str = Field("", max_length=2000)
    media: str = Field("", max_length=300)
    territory: str = Field("Worldwide", min_length=2, max_length=120)
    term: str = Field("Perpetuity", min_length=2, max_length=60)
    note: str = Field("", max_length=2000)


class RespondIn(BaseModel):
    interested: bool
    note: str = Field("", max_length=2000)


class FeeIn(BaseModel):
    fee_credits: Decimal = Field(..., gt=0, le=MAX_FEE, decimal_places=3)
    note: str = Field("", max_length=2000)


class NoteIn(BaseModel):
    note: str = Field("", max_length=2000)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _log(d: MusicSyncDeal, by: str, event: str, fee=None, note: str = ""):
    entry = {"at": _now().isoformat(), "by": by, "event": event}
    if fee is not None:
        entry["fee"] = num(fee)
    if note.strip():
        entry["note"] = note.strip()
    d.history = list(d.history or []) + [entry]


def _role(d: MusicSyncDeal, me: User, artist: MusicArtist, team: Optional[str] = None) -> str:
    """team: this person's team access to the artist (from team_access). Full or sync access acts as the artist."""
    if artist.user_id == me.id or team in ("full", "sync", "staff"):
        return "artist"
    if d.client_id == me.id:
        return "client"
    if any(a.get("user_id") == me.id or a.get("email") == me.email.lower() for a in d.approvals or []):
        return "approver"
    return ""


def deal_out(d: MusicSyncDeal, t: MusicTrack, a: MusicArtist, r: Optional[MusicRelease], client: Optional[User], role: str) -> dict:
    out = {"id": d.id, "number": d.number, "status": d.status, "role": role,
           "song": {"id": t.id, "title": t.title, "isrc": t.isrc, "artwork_url": file_url(r.artwork_key) if r else None,
                    "release_title": r.title if r else None},
           "artist": {"name": a.name, "slug": a.slug},
           "client": {"name": (client.display_name if client else None) or "A Bazzy member", "company": d.company},
           "project": d.project, "use_type": d.use_type, "use_label": USE_LABELS.get(d.use_type, d.use_type),
           "use_detail": d.use_detail, "media": d.media, "territory": d.territory, "term": d.term,
           "fee_credits": num(d.fee_credits) if d.fee_credits is not None else None, "offer_by": d.offer_by,
           "approvals": [{"side": x["side"], "name": x["name"], "state": x["state"],
                          "mine": role == "approver" and x.get("state") == "waiting"} for x in d.approvals or []],
           "history": d.history or [],
           "created_at": d.created_at.isoformat() if d.created_at else None,
           "licensed_at": d.licensed_at.isoformat() if d.licensed_at else None}
    if role == "client":
        out["held_credits"] = num(d.held_credits)
    if d.status == "licensed" and role in ("client", "artist"):
        out["license"] = d.license
    out["actions"] = _actions(d, role)
    return out


def _actions(d: MusicSyncDeal, role: str) -> list[str]:
    s = d.status
    if role == "artist":
        return {"query": ["respond"], "offered": ["accept", "counter", "decline"],
                "countered": ["decline"], "open": ["decline"]}.get(s, [])
    if role == "client":
        return {"query": ["withdraw"], "open": ["offer", "withdraw"], "offered": ["offer", "withdraw"],
                "countered": ["accept", "offer", "withdraw"], "licensed": ["download"]}.get(s, [])
    if role == "approver" and s == "accepted":
        return ["approve", "decline"]
    return []


async def _load(db: AsyncSession, deal_id: str, me: User) -> tuple[MusicSyncDeal, MusicTrack, MusicArtist, str]:
    d = await db.get(MusicSyncDeal, deal_id)
    if not d:
        raise HTTPException(404, "No such sync request")
    t, a = await db.get(MusicTrack, d.track_id), await db.get(MusicArtist, d.artist_id)
    role = _role(d, me, a, await team_access(db, me, a))
    if not role:
        raise HTTPException(404, "No such sync request")
    return d, t, a, role


async def _full(db: AsyncSession, d: MusicSyncDeal, t: MusicTrack, a: MusicArtist, role: str) -> dict:
    return deal_out(d, t, a, await db.get(MusicRelease, t.release_id), await db.get(User, d.client_id), role)


def _deal_url(d: MusicSyncDeal) -> str:
    return f"{settings.MUSIC_SITE_URL.rstrip('/')}/sync/{d.id}"


async def _tell(db: AsyncSession, d: MusicSyncDeal, t: MusicTrack, sender_id: str, to: Optional[User], text: str,
                email: Optional[str] = None):
    """Leave a note in the recipient's Bazzy inbox (kind "sync") and email them a link to the deal. Someone
    not on Bazzy yet (a publisher) only gets the email, with a link to join and approve."""
    from app.services import mailer
    url = _deal_url(d)
    subject = f"Sync: “{t.title}” · {d.project}"[:150]
    if to:
        db.add(MusicMessage(id=str(uuid.uuid4()), sender_id=sender_id, recipient_id=to.id, track_id=t.id,
                            kind="sync", subject=subject, text=f"{text}\n\n{url}"))
        email = to.email
    if not email or email.lower().endswith(DEMO_MAIL_DOMAIN):
        return
    if not to:
        from urllib.parse import urlencode
        url = f"{settings.MUSIC_SITE_URL.rstrip('/')}/auth/register?" + urlencode({"email": email, "redirect": f"/sync/{d.id}"})
    try:
        await mailer.send(email, subject, f"{text}\n\n{url}",
                          mailer.button_html(html.escape(subject), html.escape(text).replace("\n", "<br>"),
                                             "Open the sync request" if to else "Join Bazzy to approve", html.escape(url)))
    except Exception:  # an email that can't go out never blocks the deal; it's in their inbox
        pass


# ── Holding the client's credits ──────────────────────────────────────────────────────────────────────

async def _hold_to(db: AsyncSession, d: MusicSyncDeal, client: User, amount: Decimal, t: MusicTrack):
    """Make the credits held for this deal equal `amount`: take more from the client's wallet, or give some back."""
    diff = Decimal(str(amount)) - Decimal(str(d.held_credits or 0))
    if diff > 0:
        await _charge(db, client, diff, f"Sync offer held · {t.title} ({d.number})", f"music:sync:{d.id}")
    elif diff < 0:
        await _refund(db, client.id, -diff, d, t)
    d.held_credits = amount


async def _refund(db: AsyncSession, user_id: str, credits: Decimal, d: MusicSyncDeal, t: MusicTrack):
    await db.execute(update(User).where(User.id == user_id).values(credit_balance=User.credit_balance + credits))
    db.add(CreditTransaction(id=str(uuid.uuid4()), user_id=user_id, transaction_type=TransactionType.APP_CREDIT,
                             credits_delta=credits, description=f"Bazzy Music · sync hold returned · {t.title} ({d.number})",
                             extra_data={"app": "music", "ref": f"music:sync:{d.id}"}))


async def _release_hold(db: AsyncSession, d: MusicSyncDeal, t: MusicTrack):
    if d.held_credits and d.held_credits > 0:
        await _refund(db, d.client_id, Decimal(str(d.held_credits)), d, t)
        d.held_credits = 0


# ── The client: ask, offer, accept, walk away ──────────────────────────────────────────────────────────

@router.get("/config")
async def sync_config():
    return {"use_types": [{"value": u, "label": USE_LABELS[u]} for u in USE_TYPES],
            "instant": [{"key": k, **{f: v[f] for f in ("name", "usd", "credits", "for", "use", "media", "territory", "term", "not_covered")}}
                        for k, v in INSTANT.items()]}


@router.post("/tracks/{track_id}", status_code=201)
async def ask(track_id: str, req: QueryIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """“Sync this song”: send the artist a query about using it. No price yet; that comes once they answer."""
    t = await db.get(MusicTrack, track_id)
    a = await db.get(MusicArtist, t.artist_id) if t else None
    r = await db.get(MusicRelease, t.release_id) if t else None
    if not t or not a or not a.is_published or not r or r.status != "published":
        raise HTTPException(404, "No such song")
    if a.user_id == me.id:
        raise HTTPException(400, "That's your song.")
    if sync_missing(t):
        raise HTTPException(409, "This song isn't open for sync yet.")
    dupe = (await db.execute(select(MusicSyncDeal.id).where(
        MusicSyncDeal.track_id == t.id, MusicSyncDeal.client_id == me.id, MusicSyncDeal.status.in_(OPEN)))).first()
    if dupe:
        raise HTTPException(409, detail={"error": "You already have a sync request open for this song.", "deal_id": dupe[0]})
    today = (await db.execute(select(func.count()).select_from(MusicSyncDeal).where(
        MusicSyncDeal.client_id == me.id, MusicSyncDeal.created_at >= _now() - timedelta(days=1)))).scalar_one()
    if today >= QUERIES_A_DAY:
        raise HTTPException(429, f"You can send {QUERIES_A_DAY} sync requests a day. Try again tomorrow.")
    year = _now().year
    n = (await db.execute(select(func.count()).select_from(MusicSyncDeal))).scalar_one() + 1
    d = MusicSyncDeal(id=str(uuid.uuid4()), number=f"BZS-{year}-{n:04d}", track_id=t.id, artist_id=a.id, client_id=me.id,
                      status="query", project=req.project.strip(), company=req.company.strip() or None,
                      use_type=req.use_type, use_detail=req.use_detail.strip() or None, media=req.media.strip() or None,
                      territory=req.territory.strip(), term=req.term.strip(), held_credits=0, approvals=[], history=[])
    _log(d, "client", "query", note=req.note)
    db.add(d)
    who = me.display_name or "A Bazzy member"
    text = (f"{who}{' (' + d.company + ')' if d.company else ''} would like to license “{t.title}” for sync.\n"
            f"Project: {d.project}\nUse: {USE_LABELS[d.use_type]}{' · ' + d.use_detail if d.use_detail else ''}\n"
            f"Media: {d.media or 'not said'} · Territory: {d.territory} · Term: {d.term}"
            + (f"\n\n{req.note.strip()}" if req.note.strip() else "")
            + "\n\nLet them know if you're interested; they'll make an offer.")
    await _tell(db, d, t, me.id, await db.get(User, a.user_id), text)
    await db.commit()
    return await _full(db, d, t, a, "client")


@router.post("/deals/{deal_id}/offer")
async def offer(deal_id: str, req: FeeIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Put a fee on the table (or a new one). The fee is held from the client's wallet until the deal closes."""
    d, t, a, role = await _load(db, deal_id, me)
    if role != "client" or d.status not in ("open", "offered", "countered"):
        raise HTTPException(409, "You can make an offer once the artist says they're interested.")
    fee = req.fee_credits
    await _hold_to(db, d, me, fee, t)
    d.fee_credits, d.offer_by, d.status = fee, "client", "offered"
    _log(d, "client", "offer", fee, req.note)
    await _tell(db, d, t, me.id, await db.get(User, a.user_id),
                f"New offer for “{t.title}” in {d.project}: ◈ {num(fee):,} credits (${num(fee) / 100:,.2f}). "
                f"The credits are held and paid the moment everyone approves."
                + (f"\n\n{req.note.strip()}" if req.note.strip() else ""))
    await db.commit()
    return await _full(db, d, t, a, role)


@router.post("/deals/{deal_id}/withdraw")
async def withdraw(deal_id: str, req: NoteIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    d, t, a, role = await _load(db, deal_id, me)
    if role != "client" or d.status not in OPEN:
        raise HTTPException(409, "This request can't be withdrawn now.")
    await _release_hold(db, d, t)
    d.status = "withdrawn"
    _log(d, "client", "withdrawn", note=req.note)
    await _tell(db, d, t, me.id, await db.get(User, a.user_id), f"The sync request for “{t.title}” ({d.project}) was withdrawn.")
    await db.commit()
    return await _full(db, d, t, a, role)


# ── The artist: answer, counter, accept, decline ───────────────────────────────────────────────────────

@router.post("/deals/{deal_id}/respond")
async def respond(deal_id: str, req: RespondIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    d, t, a, role = await _load(db, deal_id, me)
    if role != "artist" or d.status != "query":
        raise HTTPException(409, "This request has already been answered.")
    d.status = "open" if req.interested else "passed"
    _log(d, "artist", "interested" if req.interested else "passed", note=req.note)
    msg = (f"{a.name} is interested in “{t.title}” for {d.project}. Make an offer when you're ready."
           if req.interested else f"{a.name} is passing on the sync request for “{t.title}” ({d.project}).")
    await _tell(db, d, t, me.id, await db.get(User, d.client_id), msg + (f"\n\n{req.note.strip()}" if req.note.strip() else ""))
    await db.commit()
    return await _full(db, d, t, a, role)


@router.post("/deals/{deal_id}/counter")
async def counter(deal_id: str, req: FeeIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    d, t, a, role = await _load(db, deal_id, me)
    if role != "artist" or d.status != "offered":
        raise HTTPException(409, "You can counter once there's an offer on the table.")
    d.fee_credits, d.offer_by, d.status = req.fee_credits, "artist", "countered"
    _log(d, "artist", "counter", req.fee_credits, req.note)
    await _tell(db, d, t, me.id, await db.get(User, d.client_id),
                f"{a.name} countered for “{t.title}” in {d.project}: ◈ {num(req.fee_credits):,} credits "
                f"(${num(req.fee_credits) / 100:,.2f})." + (f"\n\n{req.note.strip()}" if req.note.strip() else ""))
    await db.commit()
    return await _full(db, d, t, a, role)


@router.post("/deals/{deal_id}/accept")
async def accept(deal_id: str, req: NoteIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """The artist accepts the client's offer, or the client accepts the artist's counter. Then every rights
    holder approves; the deal closes when the last one does."""
    d, t, a, role = await _load(db, deal_id, me)
    if role == "artist" and d.status == "offered":
        pass
    elif role == "client" and d.status == "countered":
        await _hold_to(db, d, me, Decimal(str(d.fee_credits)), t)   # top up (or give back) to the agreed fee
    else:
        raise HTTPException(409, "There's no offer for you to accept.")
    if sync_missing(t):
        raise HTTPException(409, "The song's rights aren't complete anymore. The artist needs to fill them in first.")
    d.status = "accepted"
    _log(d, role, "accepted", d.fee_credits, req.note)
    artist_user = await db.get(User, a.user_id)
    d.approvals = await _holders(db, t, artist_user)
    other = await db.get(User, d.client_id if role == "artist" else a.user_id)
    await _tell(db, d, t, me.id, other, f"Agreed: “{t.title}” for {d.project} at ◈ {num(d.fee_credits):,} credits. "
                                        "Waiting on the rights holders to approve.")
    for h in d.approvals:
        if h["state"] == "waiting":
            u = await db.get(User, h["user_id"]) if h.get("user_id") else None
            await _tell(db, d, t, a.user_id, u,
                        f"{a.name} has agreed a sync license for “{t.title}” and needs your approval as "
                        f"{'master owner' if h['side'] == 'master' else 'publisher'} ({h['name']}).\n"
                        f"Project: {d.project} · {USE_LABELS[d.use_type]} · {d.territory} · {d.term}\n"
                        f"Fee: ◈ {num(d.fee_credits):,} credits (${num(d.fee_credits) / 100:,.2f}), "
                        f"your share is paid the moment everyone approves.", email=h["email"])
    await _maybe_close(db, d, t, a)
    await db.commit()
    return await _full(db, d, t, a, role)


@router.post("/deals/{deal_id}/decline")
async def decline(deal_id: str, req: NoteIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """The artist turns down the deal, or a rights holder won't approve it. The client's credits go back."""
    d, t, a, role = await _load(db, deal_id, me)
    if role == "artist" and d.status in ("open", "offered", "countered"):
        pass
    elif role == "approver" and d.status == "accepted":
        for h in d.approvals or []:
            if h.get("email") == me.email.lower() and h["state"] == "waiting":
                h["state"], h["at"] = "declined", _now().isoformat()
        flag_modified(d, "approvals")
    else:
        raise HTTPException(409, "This request can't be declined now.")
    await _release_hold(db, d, t)
    d.status = "declined"
    _log(d, role, "declined", note=req.note)
    who = a.name if role == "artist" else "A rights holder"
    text = f"{who} declined the sync license for “{t.title}” ({d.project}). Any credits held have gone back to your wallet." + (
        f"\n\n{req.note.strip()}" if req.note.strip() else "")
    await _tell(db, d, t, me.id, await db.get(User, d.client_id), text)
    if role == "approver":
        await _tell(db, d, t, me.id, await db.get(User, a.user_id), text.replace(" Any credits held have gone back to your wallet.", ""))
    await db.commit()
    return await _full(db, d, t, a, role)


# ── Rights holders approve ─────────────────────────────────────────────────────────────────────────────

async def _holders(db: AsyncSession, t: MusicTrack, artist_user: User) -> list[dict]:
    """Everyone who has to say yes: the master owner (the artist's own account unless another email is set)
    and each publisher. One line per email; the artist has approved by accepting."""
    m = t.master or {}
    rows = [("master", m.get("owner") or "Master", (m.get("email") or artist_user.email).lower())]
    rows += [("publishing", p.get("publisher") or "Publisher", (p.get("email") or "").lower()) for p in t.publishing or []]
    emails = {e for _, _, e in rows if e}
    members = {u.email.lower(): u for u in (await db.execute(select(User).where(func.lower(User.email).in_(emails)))).scalars()} if emails else {}
    out, seen = [], set()
    for side, name, email in rows:
        if not email or email in seen:
            continue
        seen.add(email)
        u = members.get(email)
        me_too = email == artist_user.email.lower()
        out.append({"side": side, "name": name, "email": email, "user_id": u.id if u else None,
                    "state": "approved" if me_too else "waiting", "at": _now().isoformat() if me_too else None})
    return out


@router.post("/deals/{deal_id}/approve")
async def approve(deal_id: str, req: NoteIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    d, t, a, role = await _load(db, deal_id, me)
    if role != "approver" or d.status != "accepted":
        raise HTTPException(409, "There's nothing for you to approve here.")
    if not me.is_verified and not me.email.lower().endswith(DEMO_MAIL_DOMAIN):
        raise HTTPException(403, "Confirm your email address first, then approve.")
    changed = False
    for h in d.approvals or []:
        if h.get("email") == me.email.lower() and h["state"] == "waiting":
            h["state"], h["at"], h["user_id"] = "approved", _now().isoformat(), me.id
            changed = True
    if not changed:
        raise HTTPException(409, "You've already answered.")
    flag_modified(d, "approvals")
    _log(d, "approver", "approved", note=req.note)
    await _maybe_close(db, d, t, a)
    await db.commit()
    return await _full(db, d, t, a, role)


async def _maybe_close(db: AsyncSession, d: MusicSyncDeal, t: MusicTrack, a: MusicArtist):
    if d.status != "accepted" or any(h["state"] != "approved" for h in d.approvals or []):
        return
    fee = Decimal(str(d.fee_credits))
    if Decimal(str(d.held_credits or 0)) != fee:
        raise HTTPException(409, "The held credits don't match the agreed fee.")
    artist_user = await db.get(User, a.user_id)
    lb = await _master_label(db, t)
    if lb and lb.status != "approved":
        raise HTTPException(409, f"{lb.name}, the label on this song, isn't active on Bazzy right now, so it can't be licensed.")
    sheet = await _sync_sheet(db, t, artist_user)
    paid = await pay_sale(db, sheet, creator_share(fee), f"music:sync:{d.id}")
    if lb:
        await _label_statement(db, d, t, lb, creator_share(fee))
    d.held_credits = 0
    d.status, d.licensed_at = "licensed", _now()
    r = await db.get(MusicRelease, t.release_id)
    client = await db.get(User, d.client_id)
    d.license = _license(d, t, a, r, client, paid)
    _log(d, "bazzy", "licensed", fee)
    await _tell(db, d, t, a.user_id, client,
                f"Licensed. “{t.title}” is cleared for {d.project}. Your license ({d.number}), the cue sheet and the "
                "master are ready to download.")
    await _tell(db, d, t, d.client_id, artist_user,
                f"Licensed. “{t.title}” for {d.project}: ◈ {num(fee):,} credits, with everyone's share paid to their earnings.")


async def _master_label(db: AsyncSession, t: MusicTrack) -> Optional[MusicLabel]:
    """The label that owns this recording under an accepted deal. A distributor doesn't: it only shares listens and sales."""
    deal = await labels.deal_for(db, t)
    lb = await db.get(MusicLabel, deal.label_id) if deal else None
    return lb if lb and lb.kind == "label" else None


async def _label_statement(db: AsyncSession, d: MusicSyncDeal, t: MusicTrack, lb: MusicLabel, share):
    """The master side of a sync license on the label's and artist's statements."""
    deal = await labels.deal_for(db, t)
    r = await db.get(MusicRelease, t.release_id)
    master_bp = int(round(float((t.master or {}).get("percent", 50)) * 100))
    label_bp = master_bp * deal.label_bp // FULL
    label = from_milli(to_milli(share) * label_bp // FULL)
    artist = from_milli(to_milli(share) * (master_bp - label_bp) // FULL)
    db.add(MusicLabelEarning(id=str(uuid.uuid4()), label_id=lb.id, deal_id=deal.id, artist_id=t.artist_id, release_id=r.id, track_id=t.id,
                             release_title=r.title, track_title=t.title, kind="sync", sale_ref=f"music:sync:{d.id}",
                             label_credits=label, artist_credits=artist))


async def _sync_sheet(db: AsyncSession, t: MusicTrack, artist_user: User) -> SplitSheet:
    """Who's paid from a sync fee, rebuilt from the song's rights each time a deal closes: the master side
    (default 50%) by the song's own split sheet if it has one, otherwise to the master owner; the publishing
    side by each publisher's share."""
    m = t.master or {}
    master_bp = int(round(float(m.get("percent", 50)) * 100))
    pub_bp = FULL - master_bp
    weights: dict[str, list] = {}

    def add(email: str, name: str, role: str, bp: int):
        if bp <= 0 or not email:
            return
        w = weights.setdefault(email.lower(), [name, role, 0])
        w[2] += bp
    lb = await _master_label(db, t)
    if lb:   # the label's part of the master side, then the artist's
        cut = master_bp * (await labels.deal_for(db, t)).label_bp // FULL
        add((await db.get(User, lb.owner_id)).email, lb.name, "master · label", cut)
        master_bp -= cut
        m = {"owner": artist_user.display_name}
    song_sheet = await sheet_for(db, artist_user.id, "music", t.id)
    if song_sheet and song_sheet.shares:
        for s in song_sheet.shares:
            add(s.email, s.name or s.email, f"master · {s.role}", master_bp * s.bp // FULL)
    else:
        add(m.get("email") or artist_user.email, m.get("owner") or artist_user.display_name or "Master", "master", master_bp)
    pubs = t.publishing or []
    total_pct = sum(float(p.get("percent") or 0) for p in pubs) or 100
    for p in pubs:
        add(p.get("email") or "", p.get("publisher") or "Publisher", "publishing", int(pub_bp * float(p.get("percent") or 0) / total_pct))
    items = list(weights.items())
    # rounding: the last basis points go to the first line, so the sheet is exactly 100%
    gap = FULL - sum(w[2] for _, w in items)
    items[0][1][2] += gap
    sheet = await sheet_for(db, artist_user.id, "music-sync", t.id)
    if not sheet:
        sheet = SplitSheet(id=str(uuid.uuid4()), owner_id=artist_user.id, name=f"Sync · {t.title}", app="music-sync", source_ref=t.id)
        db.add(sheet)
        await db.flush()
        await db.refresh(sheet, ["shares"])
    sheet.shares = [SplitShare(id=str(uuid.uuid4()), sheet_id=sheet.id, position=i, email=e, name=w[0], role=w[1][:60], bp=w[2])
                    for i, (e, w) in enumerate(items)]
    await db.flush()
    return sheet


def _license(d: MusicSyncDeal, t: MusicTrack, a: MusicArtist, r: Optional[MusicRelease], client: Optional[User], paid: list[dict]) -> dict:
    """The terms, frozen the moment it's licensed. The site prints it as the license and the cue sheet."""
    writers = [c for c in (t.credits or []) if "writ" in (c.get("role") or "").lower() or "compos" in (c.get("role") or "").lower()]
    return {
        "number": d.number, "date": _now().date().isoformat(),
        "licensor": {"artist": a.name, "master_owner": (t.master or {}).get("owner"),
                     "publishers": [{k: p.get(k) for k in ("publisher", "company", "pro", "ipi", "percent")} for p in t.publishing or []]},
        "licensee": {"name": (client.display_name if client else None) or "Bazzy member", "company": d.company},
        "song": {"title": t.title, "artist": a.name, "release": r.title if r else None, "isrc": t.isrc, "iswc": t.iswc,
                 "p_line": t.p_line, "c_line": t.c_line, "duration_sec": t.duration_sec,
                 "writers": [{"name": c.get("name"), "role": c.get("role")} for c in writers]},
        "grant": {"project": d.project, "use": USE_LABELS.get(d.use_type, d.use_type), "use_detail": d.use_detail,
                  "media": d.media, "territory": d.territory, "term": d.term},
        "fee_credits": num(d.fee_credits), "fee_usd": round(num(d.fee_credits) / 100, 2),
        "rights": "Synchronization of the musical work and use of the master recording, both sides cleared and approved "
                  "by every rights holder listed, for the project, media, territory and term above. Performance royalties "
                  "stay with the writers and publishers through their PROs; report the use on your cue sheet. This license "
                  "covers only the project, media, territory and term stated; all other uses require a separate license.",
        "approved_by": [{"side": h["side"], "name": h["name"], "at": h.get("at")} for h in d.approvals or []],
        "paid_to": len(paid),
    }


# ── Instant licenses: pre-cleared, fixed price, no back and forth ───────────────────────────────────────

INSTANT = {
    "campaign": {
        "name": "Campaign", "usd": 250, "credits": Decimal("25000"), "use_type": "ad",
        "for": "Small businesses, brands, influencers and creators",
        "use": "One campaign for one brand or creator: social posts, reels, online ads, a website or YouTube video",
        "media": "Online and social media, including paid social and online video ads",
        "territory": "Worldwide", "term": "1 year from the license date",
        "not_covered": "TV or radio broadcast, cinema, and re-selling or re-licensing the music",
    },
    "indie_film": {
        "name": "Indie film", "usd": 500, "credits": Decimal("50000"), "use_type": "film",
        "for": "Independent films, shorts and documentaries",
        "use": "One independent film (production budget under $1M), including its trailer and festival promotion",
        "media": "Festivals, online, streaming and video on demand",
        "territory": "Worldwide", "term": "Perpetuity",
        "not_covered": "TV broadcast advertising, use in another production, and re-selling or re-licensing the music",
    },
}


class InstantIn(BaseModel):
    tier: Literal["campaign", "indie_film"]
    project: str = Field(min_length=2, max_length=300)
    company: str = Field("", max_length=200)
    agree: bool = False


class InstantSetIn(BaseModel):
    tiers: list[Literal["campaign", "indie_film"]] = []
    confirm: bool = False   # "every rights holder on this song agrees to these instant licenses"
    direct: bool = False    # "we can license this directly: no performance royalties are owed by the buyer"


def clearance_code(d: MusicSyncDeal) -> str:
    """A code the licensee quotes to clear a Content ID claim, checked at music.bazzy.tv/license/<code>.
    The license number plus a signature, so codes can't be guessed or made up."""
    sig = hmac.new(settings.SECRET_KEY.encode(), f"bazzy-license:{d.id}".encode(), hashlib.sha256).hexdigest()[:8].upper()
    return f"{d.number}-{sig}"


@router.put("/tracks/{track_id}/instant")
async def set_instant(track_id: str, req: InstantSetIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """The artist (or their team with sync access) turns instant licenses on or off for a song."""
    a = await my_artist(db, me, "sync")
    t = await db.get(MusicTrack, track_id)
    if not t or t.artist_id != a.id:
        raise HTTPException(404, "No such song")
    tiers = sorted(set(req.tiers))
    if tiers:
        if lb := await _master_label(db, t):
            raise HTTPException(403, f"{lb.name} owns this recording, so each sync license needs their yes. Instant licenses stay off.")
        if sync_missing(t):
            raise HTTPException(409, "Fill in the master and publishing rights first.")
        if not req.confirm:
            raise HTTPException(400, "Confirm that every rights holder on this song agrees to instant licenses.")
        if not req.direct:
            raise HTTPException(400, "Confirm the song can be licensed directly, with no performance royalties owed by the buyer.")
        t.instant = {"tiers": tiers, "by": me.id, "at": _now().isoformat(), "direct": True}
    else:
        t.instant = None
    flag_modified(t, "instant")
    await db.commit()
    return {"instant": instant_tiers(t)}


@router.post("/tracks/{track_id}/instant", status_code=201)
async def buy_instant(track_id: str, req: InstantIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """License a song on the spot at the tier's fixed price. Paid from the wallet, paid out at once to the
    master and publishing sides, and the license, cue sheet and master are ready straight away."""
    if not req.agree:
        raise HTTPException(400, "Agree to the license terms first.")
    tier = INSTANT[req.tier]
    t = await db.get(MusicTrack, track_id)
    a = await db.get(MusicArtist, t.artist_id) if t else None
    r = await db.get(MusicRelease, t.release_id) if t else None
    if not t or not a or not a.is_published or not r or r.status != "published":
        raise HTTPException(404, "No such song")
    if a.user_id == me.id:
        raise HTTPException(400, "That's your song.")
    if req.tier not in instant_tiers(t):
        raise HTTPException(409, "This song isn't offered with that instant license.")
    fee = tier["credits"]
    n = (await db.execute(select(func.count()).select_from(MusicSyncDeal))).scalar_one() + 1
    d = MusicSyncDeal(id=str(uuid.uuid4()), number=f"BZS-{_now().year}-{n:04d}", track_id=t.id, artist_id=a.id,
                      client_id=me.id, status="accepted", project=req.project.strip(), company=req.company.strip() or None,
                      use_type=tier["use_type"], use_detail=f"Instant license · {tier['name']}: {tier['use']}",
                      media=tier["media"], territory=tier["territory"], term=tier["term"], fee_credits=fee,
                      held_credits=0, offer_by="client", approvals=[], history=[])
    db.add(d)
    await _charge(db, me, fee, f"Instant license · {tier['name']} · {t.title} ({d.number})", f"music:sync:{d.id}")
    d.held_credits = fee
    artist_user = await db.get(User, a.user_id)
    cleared = (t.instant or {}).get("at")
    d.approvals = [{**h, "state": "approved", "at": cleared, "pre_cleared": True} for h in await _holders(db, t, artist_user)]
    _log(d, "client", "instant", fee, tier["name"])
    await _maybe_close(db, d, t, a)
    code = clearance_code(d)
    d.license["grant"]["instant"] = {"tier": tier["name"], "not_covered": tier["not_covered"]}
    d.license["royalty_free"] = True
    d.license["clearance"] = {"code": code, "verify_url": f"{settings.MUSIC_SITE_URL.rstrip('/')}/license/{code}"}
    d.license["rights"] = (
        "Paid in full. Royalty-free for the licensee: no further royalties, fees, reporting or cue sheets are owed for "
        "the use described above. Pre-cleared by every rights holder listed, who license it directly. Covers "
        "synchronization of the musical work and use of the master recording for the project, media, territory and "
        f"term above. Not covered: {tier['not_covered']}. If a platform claims the music (YouTube Content ID, "
        f"Instagram, TikTok), dispute it with clearance code {code}; anyone can check it at "
        f"{d.license['clearance']['verify_url']}. This license covers only the project, media, territory and term stated; "
        "all other uses require a separate license.")
    flag_modified(d, "license")
    await db.commit()
    return await _full(db, d, t, a, "client")


@router.get("/verify/{code}")
async def verify(code: str, db: AsyncSession = Depends(get_db)):
    """Public check of a license, for platforms and claim disputes: is this clearance code real, and what
    does it cover? Shows no money and no one's contact details."""
    code = code.strip().upper()
    number = code.rsplit("-", 1)[0] if code.count("-") >= 3 else ""
    d = (await db.execute(select(MusicSyncDeal).where(MusicSyncDeal.number == number))).scalar_one_or_none() if number else None
    if not d or d.status != "licensed" or not d.license or not hmac.compare_digest(clearance_code(d), code):
        raise HTTPException(404, "No license with that clearance code.")
    L = d.license
    return {"valid": True, "code": code, "number": d.number, "date": L.get("date"), "royalty_free": bool(L.get("royalty_free")),
            "song": {k: L["song"].get(k) for k in ("title", "artist", "isrc")},
            "licensee": L["licensee"], "grant": {k: L["grant"].get(k) for k in ("project", "use", "media", "territory", "term")},
            "tier": (L["grant"].get("instant") or {}).get("tier")}


# ── Reading ─────────────────────────────────────────────────────────────────────────────────────────────

@router.get("/deals")
async def my_deals(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Every sync request I'm part of: ones I asked for, ones about my songs, and ones waiting on my approval."""
    from app.models.models import MusicTeamMember
    mine = [i for (i,) in (await db.execute(select(MusicArtist.id).where(MusicArtist.user_id == me.id))).all()]
    mine += [i for (i,) in (await db.execute(select(MusicTeamMember.artist_id).where(
        MusicTeamMember.user_id == me.id, MusicTeamMember.status == "active", MusicTeamMember.access.in_(("full", "sync"))))).all()]
    conds = [MusicSyncDeal.client_id == me.id]
    if mine:
        conds.append(MusicSyncDeal.artist_id.in_(mine))
    deals = list((await db.execute(select(MusicSyncDeal).where(or_(*conds)).order_by(MusicSyncDeal.updated_at.desc()).limit(300))).scalars())
    # deals waiting on my approval (JSON search kept simple: recent accepted/licensed deals, filtered here)
    extra = (await db.execute(select(MusicSyncDeal).where(MusicSyncDeal.status.in_(("accepted", "licensed", "declined")))
                              .order_by(MusicSyncDeal.updated_at.desc()).limit(500))).scalars()
    have = {d.id for d in deals}
    deals += [d for d in extra if d.id not in have and any(h.get("email") == me.email.lower() for h in d.approvals or [])]
    out = []
    for d in deals:
        t, a = await db.get(MusicTrack, d.track_id), await db.get(MusicArtist, d.artist_id)
        if t and a:
            out.append(await _full(db, d, t, a, _role(d, me, a, await team_access(db, me, a))))
    return out


@router.get("/deals/{deal_id}")
async def get_deal(deal_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    d, t, a, role = await _load(db, deal_id, me)
    out = await _full(db, d, t, a, role)
    if role == "artist":
        out["publishing"] = _publishing_view(t.publishing, True)
    return out


@router.get("/deals/{deal_id}/download")
async def download(deal_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """The licensed master, for the client (and the artist)."""
    d, t, a, role = await _load(db, deal_id, me)
    if d.status != "licensed" or role not in ("client", "artist") or not t.audio_key:
        raise HTTPException(404, "Nothing to download yet")
    return {"url": file_url(t.audio_key, 24 * 3600), "type": t.audio_type, "filename": f"{a.name} - {t.title}"}
