"""Bazzy Music for artists: where the listeners are, talking to them, and touring to them.

  • Heat map: every listen carries the city it came from (Cloudflare's visitor location, rounded to the city;
    never GPS, never an address). The artist sees cities with listener counts and what they've earned there,
    plus a live counter of credits coming in.
  • Fan messages: the artist picks an area (100 miles and up, or everywhere) or one song's listeners and sends
    a hello to their inbox. Listeners can mute one artist or turn them all off in My music. Two a week, links only to
    known sites, and too many mutes or reports stop an artist sending until Bazzy staff have looked.
  • "Should I tour your city?": a message can carry a one-tap "Come to my city" vote; votes show on the map.
  • Tour presales: the artist offers a show to the fans around a city. Fans commit credits (held). If enough
    commit by the deadline the show is on and the artist is paid; if not, every fan gets their credits back.
"""
from __future__ import annotations

import math
import re
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Optional
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.music import _charge, artist_card, listen_place, my_artist, optional_user
from app.core.config import settings
from app.core.security import get_current_user
from app.db.database import get_db
from app.models.models import (CreditTransaction, MusicArtist, MusicArtistMute, MusicFanBlast, MusicFanReaction, MusicFanReply, MusicListen, MusicMessage, MusicTourPledge,
                               MusicTourPresale, MusicTourVote, MusicTrack, TransactionType, User)
from app.services.credit_service import CreditService, creator_share
from app.services.money import num

router = APIRouter(prefix="/music", tags=["music-fans"])

MIN_MILES = 100
MAX_MILES = 12_500          # the whole planet
BLASTS_A_WEEK = 2
MAX_RECIPIENTS = 20_000
MAX_TICKETS = 8


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(d: datetime) -> datetime:
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def miles_between(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lng2 - lng1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 3958.8 * 2 * math.asin(min(1.0, math.sqrt(h)))


def _inside(lat, lng, c_lat, c_lng, miles) -> bool:
    if c_lat is None or c_lng is None or not miles:
        return True
    if lat is None or lng is None:
        return False
    return miles_between(lat, lng, c_lat, c_lng) <= miles


def few(n: int) -> bool:
    """Too few people in a place to show a number without pointing at someone."""
    return 0 < n < settings.MUSIC_MAP_MIN_LISTENERS


async def _big_enough(db: AsyncSession, a: MusicArtist, days: int = 90) -> set[tuple]:
    """Cities with enough of this artist's listeners to show."""
    rows = (await db.execute(select(MusicListen.city, MusicListen.region, MusicListen.country)
                             .where(MusicListen.artist_id == a.id, MusicListen.city.is_not(None),
                                    MusicListen.created_at >= _now() - timedelta(days=days))
                             .group_by(MusicListen.city, MusicListen.region, MusicListen.country)
                             .having(func.count(func.distinct(MusicListen.user_id)) >= settings.MUSIC_MAP_MIN_LISTENERS))).all()
    return {tuple(r) for r in rows}


# ── Heat map ───────────────────────────────────────────────────────────────────────────────────────────

@router.get("/fans/map")
async def heat_map(days: int = 90, track_id: Optional[str] = None, lat: Optional[float] = None, lng: Optional[float] = None,
                   miles: Optional[int] = None, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """My listeners by city: how many people, how many listens, what they paid and what it paid me, and how
    many asked me to come play. With a center and a radius, also the totals inside it."""
    a = await my_artist(db, me, "insights")
    since = _now() - timedelta(days=max(1, min(days, 3650)))
    q = (select(MusicListen.city, MusicListen.region, MusicListen.country,
                func.avg(MusicListen.lat), func.avg(MusicListen.lng),
                func.count(func.distinct(MusicListen.user_id)), func.count(),
                func.coalesce(func.sum(MusicListen.credits), 0), func.coalesce(func.sum(MusicListen.earned), 0))
         .where(MusicListen.artist_id == a.id, MusicListen.created_at >= since, MusicListen.city.is_not(None))
         .group_by(MusicListen.city, MusicListen.region, MusicListen.country))
    if track_id:
        q = q.where(MusicListen.track_id == track_id)
    votes = dict((await db.execute(select(MusicTourVote.city, func.count()).where(MusicTourVote.artist_id == a.id)
                                   .group_by(MusicTourVote.city))).all())
    cities = []
    for city, region, country, clat, clng, people, listens, paid, earned in (await db.execute(q)).all():
        cities.append({"city": city, "region": region, "country": country, "lat": round(float(clat), 2), "lng": round(float(clng), 2),
                       "listeners": people, "listens": listens, "credits": num(paid), "earned": num(earned),
                       "votes": votes.get(city, 0)})
    cities.sort(key=lambda c: -c["listeners"])
    everywhere = cities
    cities = [c for c in everywhere if not few(c["listeners"])]

    def total(rows):
        return {"cities": len(rows), "listeners": sum(c["listeners"] for c in rows), "listens": sum(c["listens"] for c in rows),
                "credits": num(sum(Decimal(str(c["credits"])) for c in rows)),
                "earned": num(sum(Decimal(str(c["earned"])) for c in rows)), "votes": sum(c["votes"] for c in rows)}
    out = {"artist": artist_card(a), "days": days, "cities": cities, "totals": total(everywhere),
           "hidden": {"cities": len(everywhere) - len(cities), "under": settings.MUSIC_MAP_MIN_LISTENERS}}
    if lat is not None and lng is not None and miles:
        inside = [c for c in cities if _inside(c["lat"], c["lng"], lat, lng, miles)]
        n = await _audience(db, a, None, lat, lng, miles, count_only=True)
        out["area"] = total(inside) | {"lat": lat, "lng": lng, "miles": miles,
                                       "reachable": 0 if few(n) else n, "reachable_few": few(n)}
    out["presales"] = [await _presale_out(db, p, a) for p in (await db.execute(
        select(MusicTourPresale).where(MusicTourPresale.artist_id == a.id).order_by(MusicTourPresale.created_at.desc()).limit(20))).scalars()]
    return out


@router.get("/fans/live")
async def live_counter(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """The live counter under the map: credits fans have spent on my music and what it has paid out, all time
    and today, and how many listens in the last five minutes. The site polls it every few seconds."""
    a = await my_artist(db, me, "insights")
    gross, paid, plays = (await db.execute(select(func.coalesce(func.sum(MusicTrack.gross_credits), 0),
                                                  func.coalesce(func.sum(MusicTrack.paid_credits), 0),
                                                  func.coalesce(func.sum(MusicTrack.plays), 0))
                                           .where(MusicTrack.artist_id == a.id))).one()
    day = _now().replace(hour=0, minute=0, second=0, microsecond=0)
    t_credits, t_earned, t_listens = (await db.execute(select(func.coalesce(func.sum(MusicListen.credits), 0),
                                                             func.coalesce(func.sum(MusicListen.earned), 0), func.count())
                                                      .where(MusicListen.artist_id == a.id, MusicListen.created_at >= day))).one()
    now_listens = (await db.execute(select(func.count()).select_from(MusicListen).where(
        MusicListen.artist_id == a.id, MusicListen.created_at >= _now() - timedelta(minutes=5)))).scalar_one()
    shown = await _big_enough(db, a)
    last = (await db.execute(select(MusicListen.city, MusicListen.region, MusicListen.country, MusicListen.created_at).where(MusicListen.artist_id == a.id)
                             .order_by(MusicListen.created_at.desc()).limit(1))).first()
    # Playing now: the last 10 minutes of listens, by song and city (never who), for the pulses on the map
    recent = (await db.execute(select(MusicListen.city, MusicListen.region, MusicListen.country, MusicListen.lat, MusicListen.lng, MusicListen.credits,
                                      MusicListen.created_at, MusicTrack.title)
                               .join(MusicTrack, MusicTrack.id == MusicListen.track_id)
                               .where(MusicListen.artist_id == a.id, MusicListen.created_at >= _now() - timedelta(minutes=10))
                               .order_by(MusicListen.created_at.desc()).limit(40))).all()
    return {"gross_credits": num(gross), "paid_credits": num(paid), "plays": int(plays),
            "today": {"credits": num(t_credits), "earned": num(t_earned), "listens": t_listens},
            "listening_now": now_listens,
            "last": {"city": last[0] if tuple(last[:3]) in shown else None, "at": _aware(last[3]).isoformat()} if last else None,
            "now_playing": [{"song": t, "city": c, "country": co, "lat": la, "lng": ln, "credits": num(cr), "at": _aware(at).isoformat()}
                            for c, reg, co, la, ln, cr, at, t in recent if (c, reg, co) in shown],
            "at": _now().isoformat()}


# ── Fan messages and "Come to my city" ─────────────────────────────────────────────────────────────────

class BlastIn(BaseModel):
    text: str = Field(..., min_length=2, max_length=2000)
    track_id: Optional[str] = Field(None, max_length=36)    # only this song's listeners
    lat: Optional[float] = Field(None, ge=-90, le=90)
    lng: Optional[float] = Field(None, ge=-180, le=180)
    miles: Optional[int] = Field(None, ge=MIN_MILES, le=MAX_MILES)
    area: str = Field("", max_length=200)                  # how the artist names it: "around New Orleans"
    ask_tour: bool = False
    allow_replies: bool = False                            # one short reply per fan, to the Fan replies folder


async def _audience(db: AsyncSession, a: MusicArtist, track_id: Optional[str], lat, lng, miles, count_only=False):
    """Listeners an artist can write to: anyone who has paid to listen to them (or this song), whose last
    listen was inside the area, who hasn't turned artist messages off."""
    q = (select(MusicListen.user_id, MusicListen.lat, MusicListen.lng, MusicListen.created_at)
         .join(User, User.id == MusicListen.user_id)
         .where(MusicListen.artist_id == a.id, MusicListen.user_id.is_not(None), MusicListen.user_id != a.user_id,
                User.is_active.is_(True), User.artist_messages.is_not(False),
                MusicListen.user_id.not_in(select(MusicArtistMute.user_id).where(MusicArtistMute.artist_id == a.id))))
    if track_id:
        q = q.where(MusicListen.track_id == track_id)
    latest: dict[str, tuple] = {}
    for uid, ulat, ulng, at in (await db.execute(q)).all():
        if uid not in latest or _aware(at) > _aware(latest[uid][2]):
            latest[uid] = (ulat, ulng, at)
    ids = [u for u, (ulat, ulng, _) in latest.items() if _inside(ulat, ulng, lat, lng, miles)]
    return len(ids) if count_only else ids


@router.get("/fans/audience")
async def audience(track_id: Optional[str] = None, lat: Optional[float] = None, lng: Optional[float] = None,
                   miles: Optional[int] = None, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await my_artist(db, me, "shows")
    sent = await _blasts_this_week(db, a)
    n = await _audience(db, a, track_id, lat, lng, miles, count_only=True)
    hide = miles is not None and few(n)
    return {"listeners": 0 if hide else n, "few": hide, "paused": a.messages_paused_at is not None, "a_week": BLASTS_A_WEEK,
            "sent_this_week": sent, "left_this_week": max(0, BLASTS_A_WEEK - sent)}


async def _blasts_this_week(db: AsyncSession, a: MusicArtist) -> int:
    return (await db.execute(select(func.count()).select_from(MusicFanBlast).where(
        MusicFanBlast.artist_id == a.id, MusicFanBlast.created_at >= _now() - timedelta(days=7)))).scalar_one()


LINK_HOSTS = ("bazzy.tv", "bazzy.io", "spotify.com", "apple.com", "youtube.com", "youtu.be", "instagram.com", "tiktok.com",
              "facebook.com", "threads.net", "x.com", "twitter.com", "bandcamp.com", "soundcloud.com", "tidal.com", "deezer.com",
              "ticketmaster.com", "eventbrite.com", "dice.fm", "seetickets.us", "axs.com", "bandsintown.com", "songkick.com")
_LINK = re.compile(r"(?:https?://|www\.)[^\s<>\"']+|(?<![\w.])(?:[a-z0-9-]+\.)+(?:com|net|org|info|biz|io|co|tv|fm|me|ly|gg|xyz|app|dev|link|site|"
                   r"online|shop|store|live|club|top|ru|cn|uk|us|to|gl|be)(?![\w-])(?:/[^\s<>\"']*)?", re.I)


def unknown_link(text: str) -> Optional[str]:
    """The first site linked in a message that isn't on the list, or None."""
    allowed = LINK_HOSTS + tuple(h.strip().lower() for h in settings.MUSIC_LINK_HOSTS.split(",") if h.strip())
    for m in _LINK.finditer(text):
        raw = m.group(0)
        try:
            host = (urlsplit(raw if "://" in raw else "https://" + raw).hostname or "").lower().rstrip(".")
        except ValueError:
            return raw[:60]
        if not any(host == h or host.endswith("." + h) for h in allowed):
            return host or raw[:60]
    return None


def tour_url(blast_id: str) -> str:
    return f"{settings.MUSIC_SITE_URL.rstrip('/')}/tour/{blast_id}"


@router.post("/fans/message", status_code=201)
async def message_fans(req: BlastIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Say hello to my listeners in an area (or everywhere, or one song's listeners). It lands in their Bazzy
    inbox; it isn't emailed. Two a week."""
    a = await my_artist(db, me, "shows")
    if (req.lat is None) != (req.lng is None) or (req.miles and req.lat is None):
        raise HTTPException(400, "Pick a center on the map for the area, or send to everyone.")
    if a.messages_paused_at:
        raise HTTPException(403, "Messages to your listeners are paused because several fans muted or reported them. Write to Bazzy and we'll take a look.")
    bad = unknown_link(req.text)
    if bad:
        raise HTTPException(400, f"Fan messages can only link to Bazzy and well-known music and social sites, and {bad} isn't one of them.")
    if await _blasts_this_week(db, a) >= BLASTS_A_WEEK:
        raise HTTPException(429, f"You can message your listeners {BLASTS_A_WEEK} times a week. Try again in a few days.")
    if req.track_id:
        t = await db.get(MusicTrack, req.track_id)
        if not t or t.artist_id != a.id:
            raise HTTPException(404, "No such song")
    ids = await _audience(db, a, req.track_id, req.lat, req.lng, req.miles)
    if not ids:
        raise HTTPException(400, "No one to send to there yet.")
    ids = ids[:MAX_RECIPIENTS]
    b = MusicFanBlast(id=str(uuid.uuid4()), artist_id=a.id, track_id=req.track_id, area=req.area.strip() or None,
                      lat=req.lat, lng=req.lng, miles=req.miles, text=req.text.strip(), ask_tour=req.ask_tour, allow_replies=req.allow_replies,
                      recipients=len(ids))
    db.add(b)
    await db.flush()
    text = b.text + (f"\n\nWant {a.name} to play your city? Tap here: {tour_url(b.id)}" if b.ask_tour else "")
    subject = (f"{a.name}: should I tour your city?" if b.ask_tour else f"A hello from {a.name}")[:150]
    for uid in ids:
        db.add(MusicMessage(id=str(uuid.uuid4()), sender_id=a.user_id, recipient_id=uid, track_id=req.track_id,
                            kind="fans", subject=subject, text=text, blast_id=b.id))
    await db.commit()
    hide = req.miles is not None and few(len(ids))
    return {"id": b.id, "recipients": 0 if hide else len(ids), "few": hide, "tour_url": tour_url(b.id) if b.ask_tour else None}


@router.get("/tour/{blast_id}")
async def tour_page(blast_id: str, user: Optional[User] = Depends(optional_user), db: AsyncSession = Depends(get_db)):
    """What a fan sees from "Should I tour your city?": the artist, their message, whether they've voted, and
    any presales open near them."""
    b = await db.get(MusicFanBlast, blast_id)
    if not b or not b.ask_tour:
        raise HTTPException(404, "Not found")
    a = await db.get(MusicArtist, b.artist_id)
    voted = None
    if user:
        v = (await db.execute(select(MusicTourVote).where(MusicTourVote.artist_id == a.id, MusicTourVote.user_id == user.id))).scalar_one_or_none()
        voted = v.city if v else None
    votes = (await db.execute(select(func.count()).select_from(MusicTourVote).where(MusicTourVote.artist_id == a.id))).scalar_one()
    presales = (await db.execute(select(MusicTourPresale).where(MusicTourPresale.artist_id == a.id, MusicTourPresale.status == "open")
                                 .order_by(MusicTourPresale.deadline))).scalars().all()
    return {"artist": artist_card(a), "text": b.text, "area": b.area, "voted": voted is not None, "voted_city": voted,
            "votes": votes, "presales": [await _presale_out(db, p, a, user) for p in presales]}


@router.post("/tour/{blast_id}/vote")
async def vote(blast_id: str, request: Request, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """"Come to my city": counted once per fan per artist, at the city they listen from."""
    b = await db.get(MusicFanBlast, blast_id)
    if not b or not b.ask_tour:
        raise HTTPException(404, "Not found")
    place = listen_place(request)
    if not place.get("city"):
        last = (await db.execute(select(MusicListen).where(MusicListen.artist_id == b.artist_id, MusicListen.user_id == me.id,
                                                           MusicListen.city.is_not(None))
                                 .order_by(MusicListen.created_at.desc()).limit(1))).scalar_one_or_none()
        if last:
            place = {"city": last.city, "country": last.country, "lat": last.lat, "lng": last.lng}
    v = (await db.execute(select(MusicTourVote).where(MusicTourVote.artist_id == b.artist_id, MusicTourVote.user_id == me.id))).scalar_one_or_none()
    if not v:
        v = MusicTourVote(id=str(uuid.uuid4()), artist_id=b.artist_id, user_id=me.id)
        db.add(v)
    v.blast_id, v.city, v.country, v.lat, v.lng = b.id, place.get("city"), place.get("country"), place.get("lat"), place.get("lng")
    await db.commit()
    return {"voted": True, "city": v.city}


# ── Fans answering: reactions, one short reply, superfans first ──────────────────────────────────────────
# An artist's message to their listeners is one-way, like a broadcast channel: fans tap a reaction (the artist
# sees totals) and, only if the artist allowed it on that message, send one short reply. Replies go to the
# artist's Fan replies folder, never their inbox, sorted by how much each fan has supported them.

REACTIONS = ("❤️", "🔥", "🙌")
REPLY_MAX = 300


class ReactIn(BaseModel):
    emoji: str = Field(..., max_length=8)


class FanReplyIn(BaseModel):
    text: str = Field(..., min_length=1, max_length=REPLY_MAX)


async def _received(db: AsyncSession, blast_id: str, me: User) -> MusicFanBlast:
    """The broadcast, if it was sent to me."""
    b = await db.get(MusicFanBlast, blast_id)
    got = b and (await db.execute(select(MusicMessage.id).where(MusicMessage.blast_id == b.id, MusicMessage.recipient_id == me.id)
                                  .limit(1))).first()
    if not got:
        raise HTTPException(404, "Not found")
    return b


async def _counts(db: AsyncSession, blast_ids: list[str]) -> dict[str, dict]:
    out = {i: {"reactions": {e: 0 for e in REACTIONS}, "replies": 0, "votes": 0} for i in blast_ids}
    if not blast_ids:
        return out
    for bid, emoji, n in (await db.execute(select(MusicFanReaction.blast_id, MusicFanReaction.emoji, func.count())
                                           .where(MusicFanReaction.blast_id.in_(blast_ids))
                                           .group_by(MusicFanReaction.blast_id, MusicFanReaction.emoji))).all():
        out[bid]["reactions"][emoji] = n
    for bid, n in (await db.execute(select(MusicFanReply.blast_id, func.count()).where(MusicFanReply.blast_id.in_(blast_ids))
                                    .group_by(MusicFanReply.blast_id))).all():
        out[bid]["replies"] = n
    for bid, n in (await db.execute(select(MusicTourVote.blast_id, func.count()).where(MusicTourVote.blast_id.in_(blast_ids))
                                    .group_by(MusicTourVote.blast_id))).all():
        out[bid]["votes"] = n
    return out


@router.get("/fans/blasts/{blast_id}/mine")
async def my_side(blast_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """For the fan reading it: what they can do with this message and what they've done."""
    b = await _received(db, blast_id, me)
    r = (await db.execute(select(MusicFanReaction.emoji).where(MusicFanReaction.blast_id == b.id, MusicFanReaction.user_id == me.id))).scalar_one_or_none()
    rep = (await db.execute(select(MusicFanReply.text).where(MusicFanReply.blast_id == b.id, MusicFanReply.user_id == me.id))).scalar_one_or_none()
    return {"blast_id": b.id, "reactions": list(REACTIONS), "my_reaction": r, "allow_replies": b.allow_replies,
            "my_reply": rep, "reply_max": REPLY_MAX, "ask_tour": b.ask_tour, "tour_url": tour_url(b.id) if b.ask_tour else None,
            "artist": artist_card(await db.get(MusicArtist, b.artist_id)),
            "muted": (await db.execute(select(MusicArtistMute.id).where(MusicArtistMute.artist_id == b.artist_id,
                                                                       MusicArtistMute.user_id == me.id))).first() is not None}


@router.post("/fans/blasts/{blast_id}/react")
async def react(blast_id: str, req: ReactIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """One reaction per fan per message; tapping another one changes it, tapping the same one takes it back."""
    b = await _received(db, blast_id, me)
    if req.emoji not in REACTIONS:
        raise HTTPException(400, "Pick one of " + " ".join(REACTIONS))
    r = (await db.execute(select(MusicFanReaction).where(MusicFanReaction.blast_id == b.id, MusicFanReaction.user_id == me.id))).scalar_one_or_none()
    if r and r.emoji == req.emoji:
        await db.delete(r)
        mine = None
    else:
        if not r:
            r = MusicFanReaction(id=str(uuid.uuid4()), blast_id=b.id, user_id=me.id, emoji=req.emoji)
            db.add(r)
        r.emoji = req.emoji
        mine = req.emoji
    await db.commit()
    return {"my_reaction": mine, "counts": (await _counts(db, [b.id]))[b.id]["reactions"]}


@router.post("/fans/blasts/{blast_id}/reply", status_code=201)
async def fan_reply(blast_id: str, req: FanReplyIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """One short reply, only on messages where the artist asked for replies."""
    b = await _received(db, blast_id, me)
    if not b.allow_replies:
        raise HTTPException(403, "This message doesn't take replies. Send a reaction instead.")
    if (await db.execute(select(MusicFanReply.id).where(MusicFanReply.blast_id == b.id, MusicFanReply.user_id == me.id))).first():
        raise HTTPException(409, "You've already replied to this one.")
    db.add(MusicFanReply(id=str(uuid.uuid4()), blast_id=b.id, artist_id=b.artist_id, user_id=me.id, text=req.text.strip()))
    await db.commit()
    return {"my_reply": req.text.strip()}


@router.get("/fans/blasts")
async def my_blasts(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """My messages to my listeners, newest first, with how fans answered: reaction totals, replies, show votes."""
    a = await my_artist(db, me, "shows")
    rows = (await db.execute(select(MusicFanBlast).where(MusicFanBlast.artist_id == a.id)
                             .order_by(MusicFanBlast.created_at.desc()).limit(50))).scalars().all()
    counts = await _counts(db, [b.id for b in rows])
    unread = dict((await db.execute(select(MusicFanReply.blast_id, func.count()).where(
        MusicFanReply.artist_id == a.id, MusicFanReply.starred.is_(False)).group_by(MusicFanReply.blast_id))).all())
    return [{"id": b.id, "text": b.text, "area": b.area, "miles": b.miles, "ask_tour": b.ask_tour, "allow_replies": b.allow_replies,
             "recipients": 0 if b.miles and few(b.recipients) else b.recipients, "few": bool(b.miles and few(b.recipients)), "at": _aware(b.created_at).isoformat() if b.created_at else None,
             **counts[b.id], "unstarred_replies": unread.get(b.id, 0)} for b in rows]


@router.get("/fans/blasts/{blast_id}/replies")
async def blast_replies(blast_id: str, offset: int = 0, limit: int = 100, starred: bool = False,
                        me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Fan replies to one message, superfans first: the fans who've spent the most on my music lead the list.
    Each shows a first name and a city, never an email."""
    a = await my_artist(db, me, "shows")
    b = await db.get(MusicFanBlast, blast_id)
    if not b or b.artist_id != a.id:
        raise HTTPException(404, "Not found")
    spent = (select(MusicListen.user_id.label("uid"), func.coalesce(func.sum(MusicListen.credits), 0).label("spent"),
                    func.count().label("listens"))
             .where(MusicListen.artist_id == a.id).group_by(MusicListen.user_id).subquery())
    q = (select(MusicFanReply, User.display_name, spent.c.spent, spent.c.listens)
         .join(User, User.id == MusicFanReply.user_id)
         .outerjoin(spent, spent.c.uid == MusicFanReply.user_id)
         .where(MusicFanReply.blast_id == b.id))
    if starred:
        q = q.where(MusicFanReply.starred.is_(True))
    total = (await db.execute(select(func.count()).select_from(MusicFanReply).where(MusicFanReply.blast_id == b.id))).scalar_one()
    rows = (await db.execute(q.order_by(func.coalesce(spent.c.spent, 0).desc(), MusicFanReply.created_at)
                             .offset(max(0, offset)).limit(max(1, min(limit, 200))))).all()
    cities = {}
    uids = [r[0].user_id for r in rows]
    if uids:
        for uid, city, at in (await db.execute(select(MusicListen.user_id, MusicListen.city, MusicListen.created_at)
                                               .where(MusicListen.artist_id == a.id, MusicListen.user_id.in_(uids), MusicListen.city.is_not(None)))).all():
            if uid not in cities or _aware(at) > cities[uid][1]:
                cities[uid] = (city, _aware(at))
    return {"total": total, "offset": offset, "replies": [
        {"id": r.id, "text": r.text, "starred": r.starred, "at": _aware(r.created_at).isoformat() if r.created_at else None,
         "fan": {"first_name": ((name or "A fan").split() or ["A fan"])[0], "city": cities.get(r.user_id, (None,))[0],
                 "spent": num(sp or 0), "listens": ls or 0, "superfan": bool(sp and Decimal(str(sp)) >= 100)}}
        for r, name, sp, ls in rows]}


@router.post("/fans/replies/{reply_id}/star")
async def star_reply(reply_id: str, on: bool = True, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Mark a reply worth answering (or done)."""
    a = await my_artist(db, me, "shows")
    r = await db.get(MusicFanReply, reply_id)
    if not r or r.artist_id != a.id:
        raise HTTPException(404, "Not found")
    r.starred = on
    await db.commit()
    return {"starred": r.starred}


# ── Tour presales ──────────────────────────────────────────────────────────────────────────────────────

class PresaleIn(BaseModel):
    city: str = Field(..., min_length=2, max_length=200)
    venue: str = Field("", max_length=200)
    show_date: str = Field("", pattern=r"^(\d{4}-\d{2}-\d{2})?$")
    lat: float = Field(..., ge=-90, le=90)
    lng: float = Field(..., ge=-180, le=180)
    miles: int = Field(100, ge=MIN_MILES, le=MAX_MILES)
    price_credits: Decimal = Field(..., gt=0, le=100_000, decimal_places=3)
    goal: int = Field(..., ge=1, le=100_000)
    capacity: Optional[int] = Field(None, ge=1, le=200_000)
    days: int = Field(30, ge=3, le=120)           # how long fans have to commit
    note: str = Field("", max_length=2000)


class PledgeIn(BaseModel):
    tickets: int = Field(1, ge=1, le=MAX_TICKETS)


async def _committed(db: AsyncSession, p: MusicTourPresale) -> int:
    return (await db.execute(select(func.coalesce(func.sum(MusicTourPledge.tickets), 0)).where(
        MusicTourPledge.presale_id == p.id, MusicTourPledge.state.in_(("held", "paid"))))).scalar_one()


async def _presale_out(db: AsyncSession, p: MusicTourPresale, a: MusicArtist, user: Optional[User] = None) -> dict:
    await _settle(db, p, a)
    sold = await _committed(db, p)
    d = {"id": p.id, "city": p.city, "venue": p.venue, "show_date": p.show_date, "lat": p.lat, "lng": p.lng, "miles": p.miles,
         "price_credits": num(p.price_credits), "goal": p.goal, "capacity": p.capacity, "committed": sold,
         "deadline": _aware(p.deadline).isoformat(), "status": p.status, "note": p.note, "artist": artist_card(a),
         "url": f"{settings.MUSIC_SITE_URL.rstrip('/')}/presale/{p.id}"}
    if user:
        mine = (await db.execute(select(func.coalesce(func.sum(MusicTourPledge.tickets), 0)).where(
            MusicTourPledge.presale_id == p.id, MusicTourPledge.user_id == user.id,
            MusicTourPledge.state.in_(("held", "paid"))))).scalar_one()
        d["my_tickets"] = mine
    return d


async def _refund_pledge(db: AsyncSession, g: MusicTourPledge, p: MusicTourPresale, why: str):
    await db.execute(update(User).where(User.id == g.user_id).values(credit_balance=User.credit_balance + g.credits))
    db.add(CreditTransaction(id=str(uuid.uuid4()), user_id=g.user_id, transaction_type=TransactionType.APP_CREDIT,
                             credits_delta=g.credits, description=f"Bazzy Music · presale returned · {p.city} ({why})",
                             extra_data={"app": "music", "ref": f"music:presale:{p.id}"}))
    g.state = "refunded"


async def _tell_fans(db: AsyncSession, p: MusicTourPresale, a: MusicArtist, text: str):
    ids = {uid for (uid,) in (await db.execute(select(MusicTourPledge.user_id).where(MusicTourPledge.presale_id == p.id))).all()}
    for uid in ids:
        db.add(MusicMessage(id=str(uuid.uuid4()), sender_id=a.user_id, recipient_id=uid, kind="fans",
                            subject=f"{a.name} · {p.city}"[:150], text=f"{text}\n\n{settings.MUSIC_SITE_URL.rstrip('/')}/presale/{p.id}"))


async def _confirm(db: AsyncSession, p: MusicTourPresale, a: MusicArtist):
    """The show is on: every held pledge becomes a ticket and the artist is paid the creator share."""
    pledges = (await db.execute(select(MusicTourPledge).where(MusicTourPledge.presale_id == p.id, MusicTourPledge.state == "held"))).scalars().all()
    total = sum((Decimal(str(g.credits)) for g in pledges), Decimal(0))
    for g in pledges:
        g.state = "paid"
    if total > 0:
        await CreditService().add_earning(db, a.user_id, creator_share(total))
    p.status, p.settled_at = "confirmed", _now()
    await _tell_fans(db, p, a, f"It's on! {a.name} is coming to {p.city}{' at ' + p.venue if p.venue else ''}"
                               f"{' on ' + p.show_date if p.show_date else ''}. Your ticket is confirmed.")


async def _refund_all(db: AsyncSession, p: MusicTourPresale, a: MusicArtist, status: str, why: str):
    pledges = (await db.execute(select(MusicTourPledge).where(MusicTourPledge.presale_id == p.id, MusicTourPledge.state == "held"))).scalars().all()
    for g in pledges:
        await _refund_pledge(db, g, p, why)
    p.status, p.settled_at = status, _now()
    msg = (f"Not enough fans committed for {a.name} in {p.city} this time, so your credits are back in your wallet. Thanks for voting with your ears."
           if status == "refunded" else f"{a.name} called off the {p.city} presale. Your credits are back in your wallet.")
    await _tell_fans(db, p, a, msg)


async def _settle(db: AsyncSession, p: MusicTourPresale, a: MusicArtist):
    """At the deadline an open presale settles itself: on if the goal was met, everyone refunded if not.
    Done whenever anyone looks at it, so no background job is needed."""
    if p.status != "open" or _aware(p.deadline) > _now():
        return
    if await _committed(db, p) >= p.goal:
        await _confirm(db, p, a)
    else:
        await _refund_all(db, p, a, "refunded", "goal not met")
    await db.commit()


@router.post("/fans/presales", status_code=201)
async def create_presale(req: PresaleIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await my_artist(db, me, "shows")
    if req.capacity and req.capacity < req.goal:
        raise HTTPException(400, "Capacity can't be less than the goal.")
    p = MusicTourPresale(id=str(uuid.uuid4()), artist_id=a.id, city=req.city.strip(), venue=req.venue.strip() or None,
                         show_date=req.show_date or None, lat=req.lat, lng=req.lng, miles=req.miles, price_credits=req.price_credits,
                         goal=req.goal, capacity=req.capacity, deadline=_now() + timedelta(days=req.days), note=req.note.strip() or None)
    db.add(p)
    await db.commit()
    return await _presale_out(db, p, a)


@router.get("/presales/{presale_id}")
async def get_presale(presale_id: str, user: Optional[User] = Depends(optional_user), db: AsyncSession = Depends(get_db)):
    p = await db.get(MusicTourPresale, presale_id)
    if not p:
        raise HTTPException(404, "No such presale")
    return await _presale_out(db, p, await db.get(MusicArtist, p.artist_id), user)


@router.get("/artists/{slug}/presales")
async def artist_presales(slug: str, user: Optional[User] = Depends(optional_user), db: AsyncSession = Depends(get_db)):
    a = (await db.execute(select(MusicArtist).where(MusicArtist.slug == slug, MusicArtist.is_published.is_(True)))).scalar_one_or_none()
    if not a:
        raise HTTPException(404, "No such artist")
    rows = (await db.execute(select(MusicTourPresale).where(MusicTourPresale.artist_id == a.id, MusicTourPresale.status.in_(("open", "confirmed")))
                             .order_by(MusicTourPresale.deadline))).scalars().all()
    return [await _presale_out(db, p, a, user) for p in rows]


@router.post("/presales/{presale_id}/commit")
async def commit(presale_id: str, req: PledgeIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Commit to tickets. The credits are held now; paid to the artist if the show goes ahead, back to you if not."""
    p = await db.get(MusicTourPresale, presale_id)
    if not p:
        raise HTTPException(404, "No such presale")
    a = await db.get(MusicArtist, p.artist_id)
    await _settle(db, p, a)
    if p.status != "open":
        raise HTTPException(409, "This presale has closed.")
    if a.user_id == me.id:
        raise HTTPException(400, "That's your show.")
    mine = (await db.execute(select(func.coalesce(func.sum(MusicTourPledge.tickets), 0)).where(
        MusicTourPledge.presale_id == p.id, MusicTourPledge.user_id == me.id, MusicTourPledge.state == "held"))).scalar_one()
    if mine + req.tickets > MAX_TICKETS:
        raise HTTPException(400, f"Up to {MAX_TICKETS} tickets each.")
    if p.capacity and await _committed(db, p) + req.tickets > p.capacity:
        raise HTTPException(409, "Not that many tickets left.")
    cost = Decimal(str(p.price_credits)) * req.tickets
    bal = await _charge(db, me, cost, f"Presale held · {a.name} in {p.city}", f"music:presale:{p.id}")
    db.add(MusicTourPledge(id=str(uuid.uuid4()), presale_id=p.id, user_id=me.id, tickets=req.tickets, credits=cost))
    await db.commit()
    return await _presale_out(db, p, a, me) | {"charged": num(cost), "credits": num(bal)}


@router.post("/presales/{presale_id}/release")
async def release(presale_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Change your mind while it's still open: your held credits come back."""
    p = await db.get(MusicTourPresale, presale_id)
    if not p:
        raise HTTPException(404, "No such presale")
    a = await db.get(MusicArtist, p.artist_id)
    await _settle(db, p, a)
    if p.status != "open":
        raise HTTPException(409, "This presale has closed.")
    for g in (await db.execute(select(MusicTourPledge).where(MusicTourPledge.presale_id == p.id, MusicTourPledge.user_id == me.id,
                                                             MusicTourPledge.state == "held"))).scalars():
        await _refund_pledge(db, g, p, "you let it go")
    await db.commit()
    return await _presale_out(db, p, a, me)


@router.post("/fans/presales/{presale_id}/confirm")
async def confirm(presale_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Call the show on early, once the goal is met."""
    a = await my_artist(db, me, "shows")
    p = await db.get(MusicTourPresale, presale_id)
    if not p or p.artist_id != a.id:
        raise HTTPException(404, "No such presale")
    await _settle(db, p, a)
    if p.status != "open":
        raise HTTPException(409, "This presale has already closed.")
    if await _committed(db, p) < p.goal:
        raise HTTPException(409, "The goal isn't met yet.")
    await _confirm(db, p, a)
    await db.commit()
    return await _presale_out(db, p, a)


@router.post("/fans/presales/{presale_id}/cancel")
async def cancel(presale_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await my_artist(db, me, "shows")
    p = await db.get(MusicTourPresale, presale_id)
    if not p or p.artist_id != a.id:
        raise HTTPException(404, "No such presale")
    if p.status != "open":
        raise HTTPException(409, "This presale has already closed.")
    await _refund_all(db, p, a, "cancelled", "cancelled")
    await db.commit()
    return await _presale_out(db, p, a)
