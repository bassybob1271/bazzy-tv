"""Copying videos over from a BazzyBox share link, one at a time, and what happens to a show cut up by song.

A copy streams from BazzyBox into the upload folder, then goes to the transcode worker. The API restarts on every
update, so each title keeps where its copy comes from (import_source) until it's converted:
  import_state "copying"    → a restart picks it up again
               "converting" → handed to the worker
               "stopped"    → BazzyBox couldn't be reached after a few tries; "Try again" on the dashboard
"""
from __future__ import annotations

import asyncio
import glob
import os
import re

import structlog
from sqlalchemy import func, or_, select, update

from app.core.config import settings
from app.db.database import AsyncSessionLocal
from app.models.models import ContentStatus, Title
from app.services import replay_service as locks

logger = structlog.get_logger()

VIDEO_EXT = {".mp4", ".m4v", ".mov", ".webm", ".ogv"}
MAX_VIDEO_BYTES = 60 * 1024 ** 3   # 60 GB: a long concert master in ProRes still fits
COPYING, CONVERTING, STOPPED = "copying", "converting", "stopped"
TRIES, WAIT_S = 4, 45              # BazzyBox restarts itself on updates; it's back within a couple of minutes

_ISO = re.compile(r"(?<![a-z])isos?(?![a-z])", re.I)
_NUMBER = re.compile(r"^\s*(?:track\s*)?\d{1,3}\s*[-._)\s]\s*(?=\S)", re.I)
_EDIT_WORDS = re.compile(r"[\s_\-.(\[]+(?:final|edit|edited|colou?red|graded|master|v\d+|1080p|4k)[)\]]*\s*$", re.I)


def is_iso(name: str) -> bool:
    """A single camera's unedited recording ("CAM 3 ISO", "show_iso2.mp4"). Those are never published."""
    return bool(_ISO.search(name))


def song_title(name: str) -> str:
    """"03 - Night_Drive FINAL.mp4" → "Night Drive" (the publish form lets people change it)."""
    s = os.path.splitext(name)[0].replace("_", " ")
    s = _NUMBER.sub("", s, count=1)
    while (cut := _EDIT_WORDS.sub("", s)) != s and cut.strip():
        s = cut
    return re.sub(r"\s+", " ", s).strip(" -.") or os.path.splitext(name)[0]


# ── Copying ───────────────────────────────────────────────────────────────────

async def _copy(title_id: str, source: str) -> None:
    """Stream one video into the upload folder (never into memory), then hand it to the transcode worker."""
    import httpx
    ext = os.path.splitext(source)[1].lower()
    path = os.path.join(settings.UPLOAD_DIR, f"{title_id}-box{ext if ext in VIDEO_EXT else '.mp4'}")
    os.makedirs(settings.UPLOAD_DIR, exist_ok=True)
    try:
        size = 0
        async with httpx.AsyncClient(timeout=httpx.Timeout(60, read=600), follow_redirects=False) as c:
            async with c.stream("GET", source) as resp:
                if resp.status_code != 200:
                    raise ValueError(f"BazzyBox answered {resp.status_code}")
                with open(path, "wb") as out:
                    async for chunk in resp.aiter_bytes(8 * 1024 * 1024):
                        size += len(chunk)
                        if size > MAX_VIDEO_BYTES:
                            raise ValueError("video is too large")
                        out.write(chunk)
    except BaseException:
        for leftover in glob.glob(os.path.join(glob.escape(settings.UPLOAD_DIR), f"{title_id}-box*")):
            os.unlink(leftover)
        raise
    async with AsyncSessionLocal() as db:
        await db.execute(update(Title).where(Title.id == title_id).values(import_state=CONVERTING))
        await db.commit()
    from app.workers.transcode_worker import transcode_title
    transcode_title.delay(title_id, path)


async def _copy_all(root_id: str) -> None:
    """A single video, or a show's songs in set order."""
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(
            select(Title.id, Title.import_source)
            .where(or_(Title.id == root_id, Title.collection_id == root_id), Title.import_source.is_not(None),
                   Title.import_state == COPYING)
            .order_by(Title.track_no))).all()
    for title_id, source in rows:
        for attempt in range(1, TRIES + 1):
            try:
                await _copy(title_id, source)
                break
            except Exception as e:
                logger.warning("box_import.failed", title_id=title_id, attempt=attempt, err=type(e).__name__)
                if attempt < TRIES:
                    await asyncio.sleep(WAIT_S)
                    continue
                async with AsyncSessionLocal() as db:
                    await db.execute(update(Title).where(Title.id == title_id).values(import_state=STOPPED))
                    await db.commit()


async def _job(root_id: str, patience: int) -> None:
    key, waited = f"box-{root_id}", 0
    while not await locks._claim(key):       # another of the API's workers has it
        if waited >= patience:
            return
        await asyncio.sleep(30)
        waited += 30
    beat = asyncio.create_task(locks._heartbeat(key))
    try:
        await _copy_all(root_id)
    finally:
        beat.cancel()
        await locks._release(key)


_tasks: set[asyncio.Task] = set()


def start(root_id: str, patience: int = 0) -> None:
    task = asyncio.get_running_loop().create_task(_job(root_id, patience))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


async def resume_imports() -> None:
    """After a restart: carry on with copies it cut off. The old process's lock runs out by itself."""
    async with AsyncSessionLocal() as db:
        roots = (await db.execute(
            select(func.coalesce(Title.collection_id, Title.id)).distinct()
            .where(Title.import_state == COPYING, Title.import_source.is_not(None)))).scalars().all()
    for root in roots:
        start(root, patience=locks.LOCK_TTL_S + 60)


async def requeue_dropped() -> list[str]:
    """Every 15 minutes, with the classics' safety net: a reboot can empty the conversion queue. Put videos that
    were waiting back on it. A second job for the same video does nothing once the first has finished."""
    from app.pd_library import busy_ids
    from app.workers.transcode_worker import transcode_title
    busy = busy_ids()
    if busy is None:
        return []
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(select(Title).where(
            Title.import_state == CONVERTING, Title.hls_manifest_url.is_(None)))).scalars().all()
    done = []
    for t in rows:
        files = glob.glob(os.path.join(glob.escape(settings.UPLOAD_DIR), f"{t.id}-box*"))
        if t.id not in busy and files:
            transcode_title.delay(t.id, files[0])
            done.append(t.title)
    return done


# ── Shows cut up by song ──────────────────────────────────────────────────────

async def with_songs(db, show_id: str, status: ContentStatus) -> None:
    """A show's songs follow it: approved, removed or restored together. The caller commits."""
    q = update(Title).where(Title.collection_id == show_id)
    if status == ContentStatus.LIVE:
        q = q.where(Title.hls_manifest_url.is_not(None))
    await db.execute(q.values(status=status))


async def converted(db, title_id: str) -> None:
    """A video finished converting: its BazzyBox link isn't needed any more. When it's the last song of a show,
    the show goes to review as one item."""
    t = await db.get(Title, title_id, populate_existing=True)
    if not t:
        return
    t.import_source = t.import_state = None
    await db.commit()
    if not t.collection_id:
        return
    show = await db.get(Title, t.collection_id, populate_existing=True)
    if not show:
        return
    if show.status in (ContentStatus.LIVE, ContentStatus.TAKEDOWN, ContentStatus.REJECTED):
        t.status = show.status       # finished after the show was decided on
    songs = (await db.execute(select(Title).where(Title.collection_id == show.id).order_by(Title.track_no))).scalars().all()
    done = [s for s in songs if s.hls_manifest_url]
    show.runtime_minutes = sum(s.runtime_minutes or 0 for s in done) or None
    if not show.poster_url:
        show.poster_url = next((s.poster_url for s in done if s.poster_url), None)
    if len(done) == len(songs) and show.status == ContentStatus.PENDING:
        show.status = ContentStatus.REVIEW
    await db.commit()
