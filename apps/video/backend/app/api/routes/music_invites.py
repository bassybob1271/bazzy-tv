"""Bazzy Music credit invitations: "You're credited on Slow Sunday. Claim your credit."

People credited on a released song who aren't on Bazzy yet show as plain names. The artist can invite each of
them, one press at a time; nothing is ever sent on its own. When they join with that email and confirm it, their
name becomes a link on every song it's saved on (services/music_links.py).

Kept polite: one invitation per person from each artist, ever; a daily limit; only from accounts with a confirmed
email; and every email has a link that stops all credit invitations to that address.
"""
import html
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, HTTPException
from jose import JWTError, jwt
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.api.routes.music import EMAIL_RE, _norm, my_artist
from app.core.config import settings
from app.core.security import get_current_user
from app.db.database import get_db
from app.models.models import MusicArtist, MusicCreditInvite, MusicInviteStop, MusicRelease, MusicTrack, User
from app.services import mailer
from app.services.demo_people import is_demo

router = APIRouter(prefix="/music/credit-invites", tags=["music-invites"])
A_DAY = 25
STOP_TYP = "invite-stop"


async def _songs(db: AsyncSession, a: MusicArtist) -> list[tuple[MusicTrack, MusicRelease]]:
    return list((await db.execute(select(MusicTrack, MusicRelease).join(MusicRelease, MusicRelease.id == MusicTrack.release_id)
                                  .where(MusicTrack.artist_id == a.id, MusicRelease.status == "published")
                                  .order_by(MusicRelease.created_at.desc(), MusicTrack.position))).all())


def _open(c: dict, a: MusicArtist) -> bool:
    return bool(_norm(c.get("name"))) and not c.get("user_id") and _norm(c.get("name")) != _norm(a.name)


@router.get("")
async def people(me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Everyone credited on my released songs who isn't on Bazzy yet, and when I invited them."""
    a = await my_artist(db, me)
    out: dict[tuple, dict] = {}
    for t, _ in await _songs(db, a):
        for c in t.credits or []:
            if not _open(c, a) or is_demo(c.get("email")):
                continue
            p = out.setdefault((_norm(c["name"]), c.get("email") or ""), {"name": c["name"].strip(), "email": c.get("email"), "songs": [], "invited_at": None})
            song = next((s for s in p["songs"] if s["track_id"] == t.id), None)
            if song:
                song["role"] += f", {c.get('role', '')}"
            else:
                p["songs"].append({"track_id": t.id, "title": t.title, "role": c.get("role", "")})
    sent = {i.email: i.created_at for i in (await db.execute(select(MusicCreditInvite).where(MusicCreditInvite.artist_id == a.id))).scalars()}
    for p in out.values():
        if p["email"] in sent:
            p["invited_at"] = sent[p["email"]].isoformat()
    return sorted(out.values(), key=lambda p: (bool(p["invited_at"]), -len(p["songs"]), p["name"].lower()))


class InviteIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    email: str = Field(..., min_length=3, max_length=255)


@router.post("", status_code=201)
async def invite(req: InviteIn, me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    a = await my_artist(db, me)
    if not me.is_verified or is_demo(me.email):
        raise HTTPException(403, "Confirm your own email first, then you can invite people.")
    email, n = req.email.strip().lower(), _norm(req.name)
    if not EMAIL_RE.match(email) or is_demo(email):
        raise HTTPException(400, "That isn't an email address we can write to.")

    # Their credits: saved with this email, or with none yet (a different email is a different person).
    mine = []
    for t, r in await _songs(db, a):
        roles = [c.get("role", "") for c in t.credits or [] if _open(c, a) and _norm(c["name"]) == n and (c.get("email") or email) == email]
        if roles:
            mine.append((t, r, roles))
    if not mine:
        raise HTTPException(404, f"No open credit for {req.name.strip()} on your released songs.")

    member = (await db.execute(select(User).where(func.lower(User.email) == email, User.is_active.is_(True),
                                                  User.is_verified.is_(True)))).scalar_one_or_none()
    if not member:
        if await db.get(MusicInviteStop, email):
            raise HTTPException(409, f"{req.name.strip()} asked not to get invitations from Bazzy. Tell them yourself if you're in touch.")
        if (await db.execute(select(MusicCreditInvite.id).where(MusicCreditInvite.artist_id == a.id, MusicCreditInvite.email == email))).first():
            raise HTTPException(409, "You've already invited them. Each person gets one invitation from you.")
        today = (await db.execute(select(func.count(MusicCreditInvite.id)).where(
            MusicCreditInvite.artist_id == a.id, MusicCreditInvite.created_at > datetime.now(timezone.utc) - timedelta(days=1)))).scalar()
        if today >= A_DAY:
            raise HTTPException(429, f"That's {A_DAY} invitations today. Send the rest tomorrow.")

    for t, _, _ in mine:   # the email is what turns the credit into a link when they join
        t.credits = [{**c, "email": email, **({"user_id": member.id} if member else {})}
                     if _open(c, a) and _norm(c["name"]) == n and (c.get("email") or email) == email else c for c in t.credits]
        flag_modified(t, "credits")
    if member:
        await db.commit()
        return {"status": "linked"}

    row = MusicCreditInvite(artist_id=a.id, email=email, name=req.name.strip(), sent_by=me.id)
    db.add(row)
    try:
        await db.commit()
    except IntegrityError:   # a double tap
        await db.rollback()
        raise HTTPException(409, "You've already invited them. Each person gets one invitation from you.")
    if not await _send(a, req.name, email, mine) and settings.SMTP_HOST:
        await db.delete(row)
        await db.commit()
        raise HTTPException(502, "The invitation didn't send. Try again in a few minutes.")
    return {"status": "sent"}


async def _send(a: MusicArtist, name: str, email: str, mine: list) -> bool:
    site = settings.MUSIC_SITE_URL.rstrip("/")
    clean = lambda s: " ".join((s or "").split())   # noqa: E731  (no line breaks in a subject)
    artist, (t, r, roles) = clean(a.name), mine[0]
    more = len(mine) - 1
    songs = f"“{clean(t.title)}”" + (f" and {more} more song{'s' if more > 1 else ''}" if more else "")
    join = f"{site}/auth/register?" + urlencode({"email": email, "redirect": f"/r/{r.id}/credits"})
    token = jwt.encode({"sub": email, "typ": STOP_TYP}, settings.SECRET_KEY, algorithm=settings.ALGORITHM)
    stop = f"{site}/invites/stop#t={token}"
    hi = f"Hi {clean(name)},"
    body = (f"{artist} credited you on {songs} on Bazzy Music ({clean(', '.join(dict.fromkeys(roles)))}). Join free with this email and your name "
            "becomes a link, so people who like your work can message or hire you. Your email address stays private.")
    text = f"{hi}\n\n{body}\n\nClaim your credit: {join}\nSee the credits: {site}/r/{r.id}/credits\n\n{artist} asked Bazzy to send you this once. To stop credit invitations to this address: {stop}"
    e = html.escape
    page = mailer.button_html(e(f"{artist} credited you"), f"{e(hi)}<br><br>{e(body)}", "Claim your credit", e(join)).replace(
        "</div></div>", f'<p style="color:#7A7F96;font-size:12px">{e(artist)} asked Bazzy to send you this once. '
                        f'<a href="{e(stop)}" style="color:#A0A8C0">Stop credit invitations</a></p></div></div>')
    return await mailer.send(email, f"{artist} credited you on “{clean(t.title)}”"[:180], text, page)


class StopIn(BaseModel):
    token: str = Field(..., max_length=2000)


@router.post("/stop")
async def stop(req: StopIn, db: AsyncSession = Depends(get_db)):
    try:
        claims = jwt.decode(req.token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
        if claims.get("typ") != STOP_TYP:
            raise JWTError()
    except JWTError:
        raise HTTPException(400, "This link isn't complete. Open it again from the email.")
    if not await db.get(MusicInviteStop, claims["sub"]):
        db.add(MusicInviteStop(email=claims["sub"]))
        await db.commit()
    return {"stopped": True}
