"""Bazzy Music: turning credits into links to the people in them.

A credit saved with an email links to the member who owns that (verified) address, including when they join
Bazzy after the song came out: signing up and confirming the email links every credit saved with it. The link
stands in for their email: fans reach them through Bazzy without ever seeing the address.
"""
from sqlalchemy import Text, cast, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.models.models import MusicTrack, User


async def link_member_credits(db: AsyncSession, user: User) -> int:
    """Link every credit saved with this member's email to them. Returns how many credits were linked."""
    if not user or not user.is_verified or not user.email:
        return 0
    email = user.email.strip().lower()
    tracks = (await db.execute(
        select(MusicTrack).where(cast(MusicTrack.credits, Text).ilike(f"%{email}%")))).scalars().all()
    n = 0
    for t in tracks:
        changed = False
        credits = []
        for c in t.credits or []:
            c = dict(c)
            if (c.get("email") or "").lower() == email and c.get("user_id") != user.id:
                c["user_id"] = user.id
                changed = True
                n += 1
            credits.append(c)
        if changed:
            t.credits = credits
            flag_modified(t, "credits")
    if n:
        await db.commit()
    return n
