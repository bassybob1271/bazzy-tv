"""Publish to Bazzy TV from BazzyBox.

BazzyBox's Publish button shares the video as a one-track Mazzy link and opens /filmmaker/upload here with it.
This takes that link, makes the title and copies the video over in the background, then queues the normal
transcode. Like any upload, the title goes to review before it's live.

Two destinations:
  • live_concerts: a recorded concert, in Bazzy TV's Live Concerts row. Any member can publish one; the first
    gives them a creator profile, the same way their first Bazzy Live show does.
  • films: the regular film catalog, for filmmaker accounts.
"""
from __future__ import annotations

import os
import re
import uuid
from datetime import date, datetime, time, timezone
from typing import Literal, Optional
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.music import mazzy_base
from app.core.config import settings
from app.core.security import get_current_user
from app.db.database import AsyncSessionLocal, get_db
from app.models.models import LIVE_CATEGORIES, ContentCategory, ContentStatus, FilmmakerProfile, Title, User

router = APIRouter(prefix="/titles", tags=["titles"])

VIDEO_EXT = {".mp4", ".m4v", ".mov", ".webm", ".ogv"}
MAX_VIDEO_BYTES = 60 * 1024 ** 3   # 60 GB: a long concert master in ProRes still fits
IMPORT_FAILED_TAG = "box-import-failed"


class BoxPublishIn(BaseModel):
    url: str = Field(..., min_length=10, max_length=500)          # https://box.bazzy.tv/p/<token>
    title: str = Field(..., min_length=1, max_length=300)
    synopsis: str = Field("", max_length=4000)
    destination: Literal["live_concerts", "films"] = "live_concerts"
    category: Optional[ContentCategory] = None                     # films only; default New Releases
    performer_name: str = Field("", max_length=300)                # concerts: who's on the bill
    venue: str = Field("", max_length=300)
    show_date: Optional[date] = None
    rent_credits: int = Field(200, ge=0, le=100_000)
    buy_credits: int = Field(800, ge=0, le=100_000)
    is_free: bool = False


async def _fetch_video_row(base: str, token: str) -> tuple[int, str, int]:
    """(index, file name, size) of the first video in the shared link."""
    import httpx
    async with httpx.AsyncClient(timeout=30, follow_redirects=False) as c:
        r = await c.get(f"{base}/p/{token}/tracks.tsv")
    if r.status_code != 200:
        raise HTTPException(400, "That BazzyBox link isn't shared any more. Publish again from BazzyBox.")
    for line in r.text.splitlines():
        parts = line.split("\t")
        if len(parts) >= 4 and parts[1] == "video" and parts[0].isdigit():
            size = int(parts[2]) if parts[2].isdigit() else 0
            if size > MAX_VIDEO_BYTES:
                raise HTTPException(400, f"That video is over {MAX_VIDEO_BYTES // 1024 ** 3} GB.")
            return int(parts[0]), parts[3], size
    raise HTTPException(400, "That link has no video in it. Songs go to Bazzy Music.")


def _slug(title: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:100] or "title"
    return f"{s}-{uuid.uuid4().hex[:8]}"


async def _profile(db: AsyncSession, user: User) -> FilmmakerProfile:
    if user.filmmaker_profile:
        return user.filmmaker_profile
    fm = FilmmakerProfile(id=str(uuid.uuid4()), user_id=user.id)
    db.add(fm)
    await db.flush()
    return fm


@router.post("/import/box", status_code=202)
async def publish_from_box(req: BoxPublishIn, bg: BackgroundTasks,
                           me: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    concert = req.destination == "live_concerts"
    if not concert and me.role not in ("filmmaker", "admin"):
        raise HTTPException(403, "Films need a filmmaker account. Concerts can go to Live Concerts from any account.")
    if concert:
        category = ContentCategory.CONCERTS
    else:
        category = req.category or ContentCategory.NEW_RELEASES
        if category.name in LIVE_CATEGORIES:
            raise HTTPException(400, "Pick a film category, or publish this to Live Concerts.")

    base, token = mazzy_base(req.url)
    index, name, _size = await _fetch_video_row(base, token)
    fm = await _profile(db, me)
    performer = (req.performer_name.strip() or me.display_name or "") if concert else None
    t = Title(
        id=str(uuid.uuid4()), filmmaker_id=fm.id, title=req.title.strip(), slug=_slug(req.title),
        synopsis=req.synopsis.strip(), category=category, tags=["from-bazzybox"],
        year=req.show_date.year if req.show_date else None,
        # Dates and sorts the show on Bazzy Live. Noon in New York, so the day is right across the US.
        starts_at=datetime.combine(req.show_date, time(17), timezone.utc) if concert and req.show_date else None,
        performer_name=performer or None, venue=(req.venue.strip() or None) if concert else None,
        rent_credits=req.rent_credits, buy_credits=req.buy_credits, is_free=req.is_free,
        status=ContentStatus.PENDING,
    )
    db.add(t)
    await db.commit()
    bg.add_task(_copy_and_queue, t.id, base, token, index, name)
    return {"title_id": t.id, "slug": t.slug, "status": "importing",
            "destination": req.destination, "category": category.value}


async def _copy_and_queue(title_id: str, base: str, token: str, index: int, name: str):
    """Stream the video into the upload folder (never into memory), then hand it to the transcode worker."""
    import httpx
    ext = os.path.splitext(name)[1].lower()
    if ext not in VIDEO_EXT:
        ext = ".mp4"
    os.makedirs(settings.UPLOAD_DIR, exist_ok=True)
    path = os.path.join(settings.UPLOAD_DIR, f"{title_id}-box-{uuid.uuid4().hex[:8]}{ext}")
    try:
        size = 0
        async with httpx.AsyncClient(timeout=httpx.Timeout(60, read=600), follow_redirects=False) as c:
            async with c.stream("GET", f"{base}/p/{token}/t/{index}/{quote(name)}") as resp:
                if resp.status_code != 200:
                    raise ValueError(f"BazzyBox answered {resp.status_code}")
                with open(path, "wb") as out:
                    async for chunk in resp.aiter_bytes(8 * 1024 * 1024):
                        size += len(chunk)
                        if size > MAX_VIDEO_BYTES:
                            raise ValueError("video is too large")
                        out.write(chunk)
        from app.workers.transcode_worker import transcode_title
        transcode_title.delay(title_id, path)
    except Exception as e:
        if os.path.exists(path):
            os.unlink(path)
        async with AsyncSessionLocal() as db:
            t = await db.get(Title, title_id)
            if t:
                t.tags = [*(t.tags or []), IMPORT_FAILED_TAG]
                t.synopsis = ((t.synopsis or "") + f"\n[BazzyBox import stopped: {type(e).__name__}. Publish again from BazzyBox.]").strip()
                await db.commit()
