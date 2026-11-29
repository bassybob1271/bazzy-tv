#!/bin/bash
# Make an account a creator and move Bazzy Live shows to it from another account (default: the
# Greenhouse BK demo artist), so they're on its Live dashboard and in its Splits show list.
# Films are not moved. Run on the Mac mini:
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/take-shows.sh"
export PATH="/usr/local/bin:/opt/homebrew/bin:/Applications/Docker.app/Contents/Resources/bin:$PATH"
cd "$HOME/Bazzy TV/bazzy-tv/apps/video" || { echo "Can't find ~/Bazzy TV/bazzy-tv/apps/video"; exit 1; }

read -r -p "Your account email: " EMAIL
read -r -p "Take the shows of (Enter for greenhouse-demo@bazzy.tv): " FROM
FROM="${FROM:-greenhouse-demo@bazzy.tv}"

PY='
import asyncio, sys, uuid
from sqlalchemy import select, func, update
from sqlalchemy.orm import selectinload
from app.db.database import AsyncSessionLocal
from app.models.models import User, UserRole, FilmmakerProfile, Title
email, src = [l.strip().lower() for l in sys.stdin.readlines()[:2]]
async def user(db, e):
    return (await db.execute(select(User).options(selectinload(User.filmmaker_profile)).where(func.lower(User.email) == e))).scalar_one_or_none()
async def main():
    async with AsyncSessionLocal() as db:
        me, them = await user(db, email), await user(db, src)
        if not me:
            print("✗ No Bazzy TV account with that email. Sign up at https://video.bazzy.tv first."); return
        if not them or not them.filmmaker_profile:
            print(f"✗ {src} has no shows to move."); return
        if me.id == them.id:
            print("✗ That is the same account."); return
        fm = me.filmmaker_profile
        if not fm:
            fm = FilmmakerProfile(id=str(uuid.uuid4()), user_id=me.id, bio="")
            db.add(fm); await db.flush()
        if me.role not in (UserRole.ADMIN, UserRole.FILMMAKER):
            me.role = UserRole.FILMMAKER
        shows = (await db.execute(select(Title.title).where(Title.filmmaker_id == them.filmmaker_profile.id, Title.live_state.is_not(None)))).scalars().all()
        await db.execute(update(Title).where(Title.filmmaker_id == them.filmmaker_profile.id, Title.live_state.is_not(None)).values(filmmaker_id=fm.id))
        await db.commit()
        print(f"✓ {me.email} is a creator account and now owns {len(shows)} show(s) from {src}:")
        for t in shows: print("   •", t)
        print("Reload the Splits page (or sign out and in again) to see them in the show list.")
asyncio.run(main())
'
printf '%s\n%s\n' "$EMAIL" "$FROM" | docker compose -p bazzy-video exec -T api python -c "$PY"
