"""What people hear is never the master.

Each song has three files:
  master    what the artist uploaded. Only the artist, and a client with a sync license, ever get a link to it.
  listen    a 256 kbps AAC copy: what a paid listen or a purchase streams.
  preview   the first MUSIC_PREVIEW_SEC seconds, really cut, so the link behind the free preview holds no more.

Copies are made when a song is uploaded. Songs from before this existed get theirs the first time someone
presses play. If a copy can't be made the song doesn't play: the master is never sent in its place.
"""
import asyncio
import shutil
import subprocess
import tempfile
import uuid
from pathlib import Path

import structlog
from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.models import MusicTrack
from app.services import storage

logger = structlog.get_logger()
COPY_TYPE = "audio/mp4"
NOTICE = "Personal, noncommercial listening only. Sync licenses: music.bazzy.tv"
_locks: dict[str, asyncio.Lock] = {}


def _encode(src: Path, dest: Path, preview: bool):
    cmd = ["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(src), "-map", "0:a:0", "-vn", "-map_metadata", "-1",
           "-metadata", f"comment={NOTICE}", "-c:a", "aac", "-b:a", "160k" if preview else "256k"]
    if preview:
        cmd += ["-t", str(settings.MUSIC_PREVIEW_SEC)]
    subprocess.run([*cmd, "-movflags", "+faststart", str(dest)], check=True, capture_output=True, timeout=900)


def _make(master_key: str, local: Path | None) -> tuple[str, str]:
    """Encode and store both copies. `local` is the master when it's already on this disk."""
    from app.api.routes.music import _local_root, _store
    with tempfile.TemporaryDirectory() as tmp:
        src = local
        if src is None:
            src = Path(tmp) / f"master{Path(master_key).suffix}"
            if storage.b2_configured():
                storage.download_file(master_key, src)
            else:
                shutil.copyfile(_local_root() / master_key, src)
        keys = []
        for preview in (False, True):
            out = Path(tmp) / ("preview.m4a" if preview else "listen.m4a")
            _encode(src, out, preview)
            # Its own random name: nothing in a copy's link points at the master.
            keys.append(_store(out, f"music/copies/{uuid.uuid4().hex}.m4a"))
        return keys[0], keys[1]


async def make_copies(t: MusicTrack, local: Path | None = None) -> bool:
    """Fill in the song's listen and preview copies. Doesn't commit."""
    try:
        t.listen_key, t.preview_key = await asyncio.to_thread(_make, t.audio_key, local)
        return True
    except Exception as e:
        logger.warning("music.copies_failed", track=t.id, error=f"{type(e).__name__}: {e}")
        return False


async def ensure_copies(db: AsyncSession, t: MusicTrack):
    """For a song without copies yet: make them now, or refuse to play it."""
    if t.listen_key and t.preview_key:
        return
    async with _locks.setdefault(t.id, asyncio.Lock()):
        await db.refresh(t)
        if not (t.listen_key and t.preview_key):
            if not await make_copies(t):
                raise HTTPException(503, "This song isn't ready to play yet. Try again in a few minutes.")
            await db.commit()
            await db.refresh(t)
    _locks.pop(t.id, None)
