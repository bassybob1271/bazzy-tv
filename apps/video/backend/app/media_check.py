"""Bazzy Music and sponsor files: which ones does the database point at that storage doesn't have?

Artist photos, banners, covers, songs and sponsor logos live on B2 when it's configured, otherwise in
MUSIC_LOCAL_DIR. Files saved before B2 was switched on (or on another Mac) stay in that Mac's local folder while
the site asks B2 for them, so the pictures break. rescue() copies what the local folder still has to B2. It runs at
startup, only adds missing files, and never deletes or replaces anything.

  docker compose -p bazzy-video exec -T api python -m app.media_check     rescue, then list what's still missing
"""
from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Callable

import structlog
from sqlalchemy import select

from app.core.config import settings
from app.db.database import AsyncSessionLocal
from app.models.models import MusicArtist, MusicRelease, MusicTrack, Sponsor
from app.services import storage

logger = structlog.get_logger()


async def gone_check() -> Callable[[str | None], bool]:
    """A test for "this file isn't in storage". If B2 can't be read, nothing counts as gone."""
    if storage.b2_configured():
        try:
            have = await asyncio.to_thread(lambda: storage.list_keys("music/") | storage.list_keys("sponsors/"))
        except Exception as e:
            logger.warning("media.b2_list_failed", error=f"{type(e).__name__}: {e}")
            return lambda key: False
        return lambda key: bool(key) and not key.startswith(("http://", "https://")) and key not in have
    root = Path(settings.MUSIC_LOCAL_DIR)
    return lambda key: bool(key) and not key.startswith(("http://", "https://")) and not (root / key).is_file()


async def _files() -> list[tuple[str, str]]:
    """(what it is, storage key) for every file the database points at."""
    async with AsyncSessionLocal() as db:
        out = []
        for name, photo, banner in (await db.execute(select(MusicArtist.name, MusicArtist.photo_key, MusicArtist.banner_key))).all():
            out += [(f"photo: {name}", photo), (f"banner: {name}", banner)]
        out += [(f"cover: {t}", k) for t, k in (await db.execute(select(MusicRelease.title, MusicRelease.artwork_key))).all()]
        out += [(f"song: {t}", k) for t, k in (await db.execute(select(MusicTrack.title, MusicTrack.audio_key))).all()]
        for t, listen, prev in (await db.execute(select(MusicTrack.title, MusicTrack.listen_key, MusicTrack.preview_key))).all():
            out += [(f"listening copy: {t}", listen), (f"preview: {t}", prev)]
        out += [(f"sponsor logo: {n}", k) for n, k in (await db.execute(select(Sponsor.name, Sponsor.logo_key))).all()]
    return [(what, key) for what, key in out if key]


async def rescue() -> int:
    """Copy files B2 lacks from the local folder to B2. Returns how many."""
    if not storage.b2_configured():
        return 0
    gone, root, done = await gone_check(), Path(settings.MUSIC_LOCAL_DIR), 0
    for _, key in await _files():
        if gone(key) and (root / key).is_file():
            await asyncio.to_thread(storage.upload_file, root / key, key, "private, max-age=31536000")
            done += 1
    if done:
        logger.info("media.rescued_to_b2", files=done)
    return done


async def _main():
    print(f"Copied from this Mac to Backblaze: {await rescue()}")
    files, gone = await _files(), await gone_check()
    missing = [(what, key) for what, key in files if gone(key)]
    for what, key in missing:
        print(f"MISSING  {what}  ({key})")
    print(f"{len(files) - len(missing)} of {len(files)} files are there.")


if __name__ == "__main__":
    asyncio.run(_main())
