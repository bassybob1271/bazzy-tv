"""An artist's team: managers, tour managers, booking agents, lawyers, assistants with admin access.

The artist invites someone by email with a role and an access level:
  • full   everything the artist does in the back end (releases, profile, fans, VIP, stage, sync), but not the
           team itself, splits or payouts, which stay the artist's
  • shows  the heat map, fan messages, tour presales, VIP and the stage screen
  • sync   the heat map and sync deals
The invite is part of signing in: when they sign up or sign in with that email confirmed (Google and Apple
sign-ins are), the invite links itself and the Admin link appears in their menu. Someone already on Bazzy is
linked straight away.
"""
from __future__ import annotations

import html
import uuid
from typing import Literal, Optional
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.music import DEMO_MAIL_DOMAIN, EMAIL_RE, artist_card, is_staff
from app.core.config import settings
from app.core.security import get_current_user
from app.db.database import get_db
from app.models.models import (MusicArtist, MusicListen, MusicMessage, MusicSyncDeal, MusicTeamMember, MusicTrack, MusicVip,
                               User)
from app.services.money import num

router = APIRouter(prefix="/music/team", tags=["music-team"])

ROLES = ["Manager", "Tour manager", "Booking agent", "Lawyer", "Business manager", "Publicist", "Assistant", "Label", "Producer"]
ACCESS_LABELS = {"full": "Full admin", "shows": "Shows & fans", "sync": "Sync"}
ROLE_DEFAULT_ACCESS = {"Manager": "full", "Business manager": "full", "Lawyer": "sync", "Label": "full"}
MAX_TEAM = 30


def _confirmed(u: User) -> bool:
    return bool(u.is_verified) or u.email.lower().endswith(DEMO_MAIL_DOMAIN)


async def claim_invites(db: AsyncSession, me: User) -> int:
    """Link any team invites sent to this person's email. Called on sign-in (the menu's role check) and when
    the studio opens. Needs the email confirmed, so nobody can take an invite by typing someone else's address."""
    if not _confirmed(me):
        return 0
    rows = (await db.execute(select(MusicTeamMember).where(func.lower(MusicTeamMember.email) == me.email.lower(),
                                                           MusicTeamMember.user_id.is_(None)))).scalars().all()
    for m in rows:
        m.user_id, m.status = me.id, "active"
    if rows:
        await db.commit()
    return len(rows)


async def my_teams(db: AsyncSession, me: User) -> list[dict]:
    """The artists this person works for, with their role and access."""
    rows = (await db.execute(select(MusicTeamMember, MusicArtist).join(MusicArtist, MusicArtist.id == MusicTeamMember.artist_id)
                             .where(MusicTeamMember.user_id == me.id, MusicTeamMember.status == "active")
                             .order_by(MusicArtist.name))).all()
    return [{"artist": artist_card(a), "role": m.role, "access": m.access, "access_label": ACCESS_LABELS.get(m.access, m.access)} for m, a in rows]


async def _owner_artist(db: AsyncSession, me: User) -> MusicArtist:
    a = (await db.execute(select(MusicArtist).where(MusicArtist.user_id == me.id))).scalar_one_or_none()
    if not a:
        raise HTTPException(403, "Only the artist can manage their team.")
    return a


def _out(m: MusicTeamMember, name: Optional[str] = None) -> dict:
    return {"id": m.id, "email": m.email, "name": m.name or name, "role": m.role, "access": m.access,
            "access_label": ACCESS_LABELS.get(m.access, m.access), "status": m.status}


class InviteIn(BaseModel):
    email: str = Field(..., max_length=255)
    name: str = Field("", max_length=200)
    role: str = Field(..., min_length=2, max_length=60)
    access: Optional[Literal["full", "shows", "sync"]] = None


class EditIn(BaseModel):
    role: Optional[str] = Field(None, min_length=2, max_length=60)
    access: Optional[Literal["full", "shows", "sync"]] = None


@router.get("/config")
async def team_config():
    return {"roles": ROLES, "access": [{"value": k, "label": v} for k, v in ACCESS_LABELS.items()],
            "defaults": ROLE_DEFAULT_ACCESS}


@router.get("")
async def list_team(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await _owner_artist(db, me)
    rows = (await db.execute(select(MusicTeamMember, User.display_name).outerjoin(User, User.id == MusicTeamMember.user_id)
                             .where(MusicTeamMember.artist_id == a.id).order_by(MusicTeamMember.created_at))).all()
    return [_out(m, n) for m, n in rows]


@router.post("", status_code=201)
async def invite(req: InviteIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await _owner_artist(db, me)
    email = req.email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(400, "That isn't an email address.")
    if email == me.email.lower():
        raise HTTPException(400, "That's you.")
    if (await db.execute(select(func.count()).select_from(MusicTeamMember).where(MusicTeamMember.artist_id == a.id))).scalar_one() >= MAX_TEAM:
        raise HTTPException(400, f"A team can have up to {MAX_TEAM} people.")
    if (await db.execute(select(MusicTeamMember.id).where(MusicTeamMember.artist_id == a.id, MusicTeamMember.email == email))).first():
        raise HTTPException(409, "They're already on your team.")
    role = req.role.strip()
    m = MusicTeamMember(id=str(uuid.uuid4()), artist_id=a.id, email=email, name=req.name.strip() or None, role=role,
                        access=req.access or ROLE_DEFAULT_ACCESS.get(role, "shows"))
    db.add(m)
    member = (await db.execute(select(User).where(func.lower(User.email) == email, User.is_active.is_(True)))).scalar_one_or_none()
    if member and _confirmed(member):
        m.user_id, m.status = member.id, "active"
        db.add(MusicMessage(id=str(uuid.uuid4()), sender_id=a.user_id, recipient_id=member.id, kind="message",
                            subject=f"You're on {a.name}'s team",
                            text=f"{a.name} added you to their team as {role} ({ACCESS_LABELS[m.access]}). "
                                 f"You'll find Admin in your Bazzy Music menu.\n\n{settings.MUSIC_SITE_URL.rstrip('/')}/studio"))
    await db.commit()
    await _email_invite(a, m, member)
    return _out(m, member.display_name if member else None)


async def _email_invite(a: MusicArtist, m: MusicTeamMember, member: Optional[User]):
    from app.services import mailer
    if m.email.endswith(DEMO_MAIL_DOMAIN):
        return
    site = settings.MUSIC_SITE_URL.rstrip("/")
    if m.status == "active":
        url, cta = f"{site}/studio", "Open Admin"
        body = f"{a.name} added you to their team on Bazzy Music as {m.role} ({ACCESS_LABELS[m.access]}). Admin is in your menu."
    else:
        url = f"{site}/auth/register?" + urlencode({"email": m.email, "redirect": "/studio"})
        cta = "Join and open Admin"
        body = (f"{a.name} added you to their team on Bazzy Music as {m.role} ({ACCESS_LABELS[m.access]}). "
                f"Sign up or sign in with {m.email} (confirm it, or use Google or Apple) and Admin shows up in your menu.")
    subject = f"You're on {a.name}'s team"
    try:
        await mailer.send(m.email, subject, f"{body}\n\n{url}", mailer.button_html(html.escape(subject), html.escape(body), cta, html.escape(url)))
    except Exception:
        pass


@router.patch("/{member_id}")
async def edit_member(member_id: str, req: EditIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await _owner_artist(db, me)
    m = await db.get(MusicTeamMember, member_id)
    if not m or m.artist_id != a.id:
        raise HTTPException(404, "Not on your team")
    if req.role:
        m.role = req.role.strip()
    if req.access:
        m.access = req.access
    await db.commit()
    return _out(m)


@router.delete("/{member_id}", status_code=204)
async def remove_member(member_id: str, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await _owner_artist(db, me)
    m = await db.get(MusicTeamMember, member_id)
    if not m or m.artist_id != a.id:
        raise HTTPException(404, "Not on your team")
    await db.delete(m)
    await db.commit()


# ── Platform overview, for Bazzy staff ─────────────────────────────────────────────────────────────────

@router.get("/platform")
async def platform(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Every artist on Bazzy Music with their numbers, and the platform's totals. Staff only; staff can open any
    artist's back end from here."""
    if not is_staff(me):
        raise HTTPException(403, "For the Bazzy team only.")
    from datetime import datetime, timezone
    per = {aid: (g, p, pl) for aid, g, p, pl in (await db.execute(
        select(MusicTrack.artist_id, func.coalesce(func.sum(MusicTrack.gross_credits), 0), func.coalesce(func.sum(MusicTrack.paid_credits), 0),
               func.coalesce(func.sum(MusicTrack.plays), 0)).group_by(MusicTrack.artist_id))).all()}
    listeners = dict((await db.execute(select(MusicListen.artist_id, func.count(func.distinct(MusicListen.user_id)))
                                       .group_by(MusicListen.artist_id))).all())
    vips = dict((await db.execute(select(MusicVip.artist_id, func.count()).where(MusicVip.status == "active").group_by(MusicVip.artist_id))).all())
    sync = dict((await db.execute(select(MusicSyncDeal.artist_id, func.coalesce(func.sum(MusicSyncDeal.fee_credits), 0))
                                  .where(MusicSyncDeal.status == "licensed").group_by(MusicSyncDeal.artist_id))).all())
    artists = (await db.execute(select(MusicArtist).order_by(MusicArtist.name))).scalars().all()
    rows = []
    for a in artists:
        g, p, pl = per.get(a.id, (0, 0, 0))
        rows.append({"artist": artist_card(a), "published": a.is_published, "gross_credits": num(g), "paid_credits": num(p),
                     "plays": int(pl), "listeners": listeners.get(a.id, 0), "vips": vips.get(a.id, 0), "sync_credits": num(sync.get(a.id, 0))})
    rows.sort(key=lambda r: -r["gross_credits"])
    day = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    today = (await db.execute(select(func.count(), func.coalesce(func.sum(MusicListen.credits), 0)).where(MusicListen.created_at >= day))).one()
    return {"artists": rows, "totals": {
        "artists": len(artists), "published": sum(1 for a in artists if a.is_published),
        "gross_credits": num(sum((r["gross_credits"] for r in rows), 0)), "paid_credits": num(sum((r["paid_credits"] for r in rows), 0)),
        "plays": sum(r["plays"] for r in rows), "sync_credits": num(sum((r["sync_credits"] for r in rows), 0)),
        "today_listens": today[0], "today_credits": num(today[1])}}


@router.get("/platform/map")
async def platform_map(days: int = 30, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Every artist's listeners on one global map: cities with listeners, listens, what fans spent and what it
    paid out, and the artist with the most listeners there. Staff only."""
    if not is_staff(me):
        raise HTTPException(403, "For the Bazzy team only.")
    from datetime import datetime, timedelta, timezone
    since = datetime.now(timezone.utc) - timedelta(days=max(1, min(days, 3650)))
    rows = (await db.execute(
        select(MusicListen.city, MusicListen.region, MusicListen.country, func.avg(MusicListen.lat), func.avg(MusicListen.lng),
               func.count(func.distinct(MusicListen.user_id)), func.count(), func.coalesce(func.sum(MusicListen.credits), 0),
               func.coalesce(func.sum(MusicListen.earned), 0), func.count(func.distinct(MusicListen.artist_id)))
        .where(MusicListen.created_at >= since, MusicListen.city.is_not(None))
        .group_by(MusicListen.city, MusicListen.region, MusicListen.country))).all()
    top = {}
    for city, country, aid, n in (await db.execute(
            select(MusicListen.city, MusicListen.country, MusicListen.artist_id, func.count(func.distinct(MusicListen.user_id)))
            .where(MusicListen.created_at >= since, MusicListen.city.is_not(None))
            .group_by(MusicListen.city, MusicListen.country, MusicListen.artist_id))).all():
        if (city, country) not in top or n > top[(city, country)][1]:
            top[(city, country)] = (aid, n)
    names = dict((await db.execute(select(MusicArtist.id, MusicArtist.name))).all())
    cities = [{"city": c, "region": r, "country": co, "lat": round(float(la), 2), "lng": round(float(ln), 2), "listeners": p, "listens": n,
               "credits": num(cr), "earned": num(ea), "artists": na, "top_artist": names.get(top.get((c, co), (None,))[0])}
              for c, r, co, la, ln, p, n, cr, ea, na in rows]
    cities.sort(key=lambda x: -x["listeners"])
    countries: dict[str, dict] = {}
    for c in cities:
        k = c["country"] or "??"
        x = countries.setdefault(k, {"country": k, "listeners": 0, "listens": 0, "credits": 0})
        x["listeners"] += c["listeners"]
        x["listens"] += c["listens"]
        x["credits"] = num(float(x["credits"]) + float(c["credits"]))
    return {"days": days, "cities": cities, "countries": sorted(countries.values(), key=lambda x: -x["listeners"]),
            "totals": {"cities": len(cities), "countries": len(countries), "listeners": sum(c["listeners"] for c in cities),
                       "listens": sum(c["listens"] for c in cities), "credits": num(sum(float(c["credits"]) for c in cities)),
                       "earned": num(sum(float(c["earned"]) for c in cities))}}


@router.get("/platform/live")
async def platform_live(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """What's playing right now across Bazzy Music (the last 10 minutes: song, artist, city) and all revenue,
    live. The site polls it every few seconds. Staff only. Listeners are never named."""
    if not is_staff(me):
        raise HTTPException(403, "For the Bazzy team only.")
    from datetime import datetime, timedelta, timezone
    now = datetime.now(timezone.utc)
    gross, paid, plays = (await db.execute(select(func.coalesce(func.sum(MusicTrack.gross_credits), 0),
                                                  func.coalesce(func.sum(MusicTrack.paid_credits), 0),
                                                  func.coalesce(func.sum(MusicTrack.plays), 0)))).one()
    day = now.replace(hour=0, minute=0, second=0, microsecond=0)
    t_cr, t_ea, t_n = (await db.execute(select(func.coalesce(func.sum(MusicListen.credits), 0), func.coalesce(func.sum(MusicListen.earned), 0),
                                               func.count()).where(MusicListen.created_at >= day))).one()
    sync_today = (await db.execute(select(func.coalesce(func.sum(MusicSyncDeal.fee_credits), 0)).where(
        MusicSyncDeal.status == "licensed", MusicSyncDeal.licensed_at >= day))).scalar_one()
    recent = (await db.execute(select(MusicListen, MusicTrack.title, MusicArtist.name, MusicArtist.slug)
                               .join(MusicTrack, MusicTrack.id == MusicListen.track_id).join(MusicArtist, MusicArtist.id == MusicListen.artist_id)
                               .where(MusicListen.created_at >= now - timedelta(minutes=10))
                               .order_by(MusicListen.created_at.desc()).limit(60))).all()
    now_playing = [{"song": title, "artist": name, "artist_slug": slug, "city": l.city, "country": l.country,
                    "lat": l.lat, "lng": l.lng, "credits": num(l.credits),
                    "at": (l.created_at if l.created_at.tzinfo else l.created_at.replace(tzinfo=timezone.utc)).isoformat()}
                   for l, title, name, slug in recent]
    return {"gross_credits": num(gross), "paid_credits": num(paid), "plays": int(plays),
            "today": {"credits": num(t_cr), "earned": num(t_ea), "listens": t_n, "sync_credits": num(sync_today)},
            "listening_now": len({(p["song"], p["city"]) for p in now_playing if p["at"] >= (now - timedelta(minutes=5)).isoformat()}),
            "now_playing": now_playing[:30], "at": now.isoformat()}
