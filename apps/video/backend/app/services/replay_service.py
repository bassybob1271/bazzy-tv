"""Bazzy Live — replays.

MediaMTX records every show's program feed to <recordings>/live/<playback_id>/<date>.mp4
(a new file each hour, and each time the feed drops and comes back). When the artist ends
the show, this turns the last continuous run of those files into a VOD HLS replay:

  <replays>/<title_id>/master.m3u8 + segNNNNN.ts   (stream copy, no re-encode when it can)

and points the show at it ("replay:<title_id>"; or the B2 key when Backblaze is set up, after
uploading the same tree to titles/<title_id>/). Earlier test runs (gap > SESSION_GAP_S before
the show's run) are left out.

The job waits until the feed has stopped (newest file unchanged for SETTLE_S), so ending the
show while a phones-mode mix or the ATEM is still pushing just delays the replay.
"""
from __future__ import annotations

import asyncio
import json
import shutil
import time
from pathlib import Path
from typing import Optional

import structlog
from sqlalchemy import select, update

from app.core.config import settings
from app.db.database import AsyncSessionLocal
from app.models.models import Title, LiveState
from app.services import storage

logger = structlog.get_logger()

VIDEO_EXT = {".mp4", ".ts", ".mkv", ".mov"}
SESSION_GAP_S = 15 * 60       # files further apart than this belong to different runs
SETTLE_S = 30                 # the feed is over once the newest file is this old
WAIT_MAX_S = 8 * 3600         # give up waiting for the feed to stop after this
LOCAL_PREFIX = "replay:"

_running: set[str] = set()    # titles this worker is building


def rec_dir(playback_id: str) -> Path:
    return Path(settings.LIVE_RECORDINGS_DIR) / "live" / playback_id


def replay_dir(title_id: str) -> Path:
    return Path(settings.LIVE_REPLAYS_DIR) / title_id


def is_local(hls_manifest_url: Optional[str]) -> bool:
    return bool(hls_manifest_url) and hls_manifest_url.startswith(LOCAL_PREFIX)


# ── picking the files ─────────────────────────────────────────────────────────
async def _run(*cmd: str) -> tuple[int, str, str]:
    p = await asyncio.create_subprocess_exec(*cmd, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    out, err = await p.communicate()
    return p.returncode, (out or b"").decode(errors="replace"), (err or b"").decode(errors="replace")[-2000:]


async def _duration(f: Path) -> float:
    _, out, _ = await _run("ffprobe", "-v", "quiet", "-print_format", "json", "-show_format", str(f))
    try:
        return float(json.loads(out)["format"]["duration"])
    except Exception:
        return 0.0


def recording_files(playback_id: str) -> list[Path]:
    d = rec_dir(playback_id)
    if not d.is_dir():
        return []
    return sorted((f for f in d.iterdir() if f.is_file() and f.suffix.lower() in VIDEO_EXT and f.stat().st_size > 50_000),
                  key=lambda f: f.stat().st_mtime)


def last_run(spans: list[tuple[Path, float, float]], gap_s: float = SESSION_GAP_S) -> list[Path]:
    """spans: (file, start, end) sorted by end. Walk back from the newest file while the gap
    between one file's end and the next one's start stays under gap_s."""
    if not spans:
        return []
    keep = [spans[-1]]
    for f, start, end in reversed(spans[:-1]):
        if keep[0][1] - end <= gap_s:
            keep.insert(0, (f, start, end))
        else:
            break
    return [f for f, _, _ in keep]


async def pick_files(playback_id: str) -> list[Path]:
    spans = []
    for f in recording_files(playback_id):
        end = f.stat().st_mtime
        spans.append((f, end - await _duration(f), end))
    return last_run(spans)


async def wait_for_feed_to_stop(playback_id: str) -> bool:
    """True once the newest recording hasn't changed for SETTLE_S (or there isn't one)."""
    deadline = time.time() + WAIT_MAX_S
    while time.time() < deadline:
        files = recording_files(playback_id)
        if not files or time.time() - files[-1].stat().st_mtime >= SETTLE_S:
            return True
        await asyncio.sleep(10)
    return False


# ── building ──────────────────────────────────────────────────────────────────
async def _to_hls(files: list[Path], out: Path) -> None:
    listing = out.parent / f"{out.name}.txt"
    listing.write_text("".join(f"file '{str(f).replace(chr(39), chr(39) + chr(92) + chr(39) + chr(39))}'\n" for f in files))
    hls = ["-f", "hls", "-hls_time", "6", "-hls_playlist_type", "vod",
           "-hls_segment_filename", str(out / "seg%05d.ts"), str(out / "master.m3u8")]
    base = ["ffmpeg", "-nostdin", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(listing)]
    try:
        code, _, err = await _run(*base, "-map", "0:v:0", "-map", "0:a:0?", "-c", "copy", *hls)
        if code != 0:   # odd codec or broken timestamps: re-encode instead
            logger.warning("replay.copy_failed", out=str(out), err=err[-400:])
            for f in out.glob("*"):
                f.unlink()
            code, _, err = await _run(*base, "-map", "0:v:0", "-map", "0:a:0?",
                                   "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-g", "60",
                                   "-c:a", "aac", "-b:a", "192k", "-ac", "2", *hls)
            if code != 0:
                raise RuntimeError(err[-400:])
    finally:
        listing.unlink(missing_ok=True)


async def _set(title_id: str, **values) -> None:
    async with AsyncSessionLocal() as db:
        await db.execute(update(Title).where(Title.id == title_id).values(**values))
        await db.commit()


async def build_replay(title_id: str) -> str:
    """Wait for the feed to stop, then build and publish the replay. Returns the final replay_state."""
    async with AsyncSessionLocal() as db:
        t = await db.get(Title, title_id)
        pid = t.playback_id if t else None
    if not pid:
        return "none"

    await _set(title_id, replay_state="waiting")
    if not await wait_for_feed_to_stop(pid):
        await _set(title_id, replay_state="failed")
        return "failed"

    files = await pick_files(pid)
    if not files:
        await _set(title_id, replay_state="none")
        logger.info("replay.no_recording", title_id=title_id, playback_id=pid)
        return "none"

    await _set(title_id, replay_state="building")
    final = replay_dir(title_id)
    tmp = final.parent / f".{title_id}.building"
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True)
    try:
        await _to_hls(files, tmp)
        seconds = sum([await _duration(f) for f in files])
        shutil.rmtree(final, ignore_errors=True)
        tmp.rename(final)

        url = f"{LOCAL_PREFIX}{title_id}"
        if storage.b2_configured():   # off the Mac: CDN / presigned playback through /stream
            try:
                await asyncio.to_thread(storage.upload_dir, final, f"titles/{title_id}")
                url = f"titles/{title_id}/master.m3u8"
            except Exception as e:  # the local copy still plays
                logger.warning("replay.b2_upload_failed", title_id=title_id, err=str(e))

        await _set(title_id, replay_state="ready", hls_manifest_url=url,
                   runtime_minutes=max(1, int(seconds) // 60) if seconds else None)
        logger.info("replay.ready", title_id=title_id, files=len(files), minutes=int(seconds) // 60, url=url)
        return "ready"
    except Exception as e:
        shutil.rmtree(tmp, ignore_errors=True)
        await _set(title_id, replay_state="failed")
        logger.error("replay.failed", title_id=title_id, err=str(e))
        return "failed"


async def _guarded(title_id: str) -> None:
    if title_id in _running:
        return
    _running.add(title_id)
    try:
        await build_replay(title_id)
    except Exception as e:
        logger.error("replay.crashed", title_id=title_id, err=str(e))
    finally:
        _running.discard(title_id)


LOCK_TTL_S = 180   # renewed every minute while a build runs; a crashed worker's lock just runs out


async def _redis():
    import redis.asyncio as aioredis
    return aioredis.from_url(settings.REDIS_URL, socket_connect_timeout=1)


async def _claim(title_id: str) -> bool:
    """One build per show across the API's workers."""
    try:
        r = await _redis()
        try:
            return bool(await r.set(f"replay:lock:{title_id}", "1", nx=True, ex=LOCK_TTL_S))
        finally:
            await r.aclose()
    except Exception:
        return True   # no Redis (tests, single worker): this worker builds it


async def _heartbeat(title_id: str) -> None:
    while True:
        await asyncio.sleep(60)
        try:
            r = await _redis()
            try:
                await r.expire(f"replay:lock:{title_id}", LOCK_TTL_S)
            finally:
                await r.aclose()
        except Exception:
            pass


async def _release(title_id: str) -> None:
    try:
        r = await _redis()
        try:
            await r.delete(f"replay:lock:{title_id}")
        finally:
            await r.aclose()
    except Exception:
        pass


async def _job(title_id: str, patience_s: int = 0) -> None:
    deadline = time.time() + patience_s
    while not await _claim(title_id):
        if time.time() >= deadline:
            return            # another worker has it
        await asyncio.sleep(30)
    if patience_s:   # a resume: another worker may have finished it while we waited
        async with AsyncSessionLocal() as db:
            t = await db.get(Title, title_id)
        if not t or t.replay_state not in ("waiting", "building"):
            await _release(title_id)
            return
    hb = asyncio.get_running_loop().create_task(_heartbeat(title_id))
    try:
        await _guarded(title_id)
    finally:
        hb.cancel()
        await _release(title_id)


_tasks: set[asyncio.Task] = set()


def start(title_id: str, patience_s: int = 0) -> None:
    """Fire and forget (keeps a reference so the task isn't garbage-collected)."""
    task = asyncio.get_running_loop().create_task(_job(title_id, patience_s))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


async def resume_replays() -> None:
    """After a restart: pick up shows that ended while their replay was waiting or building.
    The dead process's lock runs out within LOCK_TTL_S; whichever worker claims it first builds."""
    try:
        async with AsyncSessionLocal() as db:
            ids = (await db.execute(select(Title.id).where(
                Title.live_state == LiveState.ENDED, Title.replay_state.in_(["waiting", "building"])
            ))).scalars().all()
        for tid in ids:
            start(tid, patience_s=LOCK_TTL_S + 60)
    except Exception as e:
        logger.warning("replay.resume_failed", err=str(e))
