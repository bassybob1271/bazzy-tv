"""Bazzy Video — Admin Backend routes"""
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, update, func, desc
from pydantic import BaseModel
from typing import Optional
from app.db.database import get_db
from app.models.models import (
    Title, ContentStatus, LiveState, User, FilmmakerProfile,
    CreditTransaction, FilmmakerEarning, ViewingHistory
)
from app.core.security import get_admin_user
from app.services.box_import import with_songs

router = APIRouter(prefix="/admin", tags=["admin"])


# ── Content queue ─────────────────────────────────────────────────────────────

@router.get("/content/queue")
async def content_queue(
    status: Optional[ContentStatus] = ContentStatus.REVIEW,
    limit: int = 50,
    current_user=Depends(get_admin_user),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Title).where(Title.status == status, Title.standalone())   # songs are approved with their show
        .order_by(Title.created_at)
        .limit(limit)
    )
    return result.scalars().all()


@router.post("/content/{title_id}/approve")
async def approve_title(
    title_id: str,
    editorial_score: float = 0.0,
    current_user=Depends(get_admin_user),
    db: AsyncSession = Depends(get_db),
):
    from datetime import datetime
    await db.execute(
        update(Title).where(Title.id == title_id).values(
            status=ContentStatus.LIVE,
            editorial_score=editorial_score,
            published_at=datetime.utcnow(),
        )
    )
    await with_songs(db, title_id, ContentStatus.LIVE)
    await db.commit()
    return {"approved": title_id}


@router.post("/content/{title_id}/reject")
async def reject_title(
    title_id: str,
    reason: str = "",
    current_user=Depends(get_admin_user),
    db: AsyncSession = Depends(get_db),
):
    await db.execute(
        update(Title).where(Title.id == title_id)
        .values(status=ContentStatus.REJECTED)
    )
    await with_songs(db, title_id, ContentStatus.REJECTED)
    await db.commit()
    return {"rejected": title_id, "reason": reason}


# ── Old clips: past livestreams (replays) ─────────────────────────────────────
# "Remove" takes a replay off every page (home, Discover, search, watch) by setting it to TAKEDOWN.
# Nothing is erased: tickets, payouts and the recording stay, and "Restore" puts it back.

class IdList(BaseModel):
    ids: list[str]


@router.get("/replays")
async def list_replays(
    removed: bool = False,
    current_user=Depends(get_admin_user),
    db: AsyncSession = Depends(get_db),
):
    """Every past livestream, oldest first: the ones showing, or (removed=true) the ones taken down."""
    want = ContentStatus.TAKEDOWN if removed else ContentStatus.LIVE
    rows = (await db.execute(
        select(Title).where(Title.live_state == LiveState.ENDED, Title.status == want)
        .order_by(Title.starts_at.asc().nulls_first(), Title.created_at.asc())
    )).scalars().all()
    return [{
        "id": t.id, "title": t.title, "slug": t.slug, "performer_name": t.performer_name,
        "poster_url": t.poster_url, "starts_at": t.starts_at, "ended_at": t.ended_at,
        "minutes": (round((t.ended_at - t.starts_at).total_seconds() / 60)
                    if t.ended_at and t.starts_at else t.runtime_minutes),
        "views": t.view_count or 0, "status": t.status,
    } for t in rows]


async def _set_replay_status(db: AsyncSession, ids: list[str], status: ContentStatus) -> int:
    if not ids:
        return 0
    res = await db.execute(
        update(Title).where(Title.id.in_(ids), Title.live_state == LiveState.ENDED).values(status=status)
    )
    await db.commit()
    return res.rowcount or 0


@router.post("/replays/remove")
async def remove_replays(body: IdList, current_user=Depends(get_admin_user), db: AsyncSession = Depends(get_db)):
    """Take these past livestreams off the site (reversible with /replays/restore)."""
    return {"removed": await _set_replay_status(db, body.ids, ContentStatus.TAKEDOWN)}


@router.post("/replays/restore")
async def restore_replays(body: IdList, current_user=Depends(get_admin_user), db: AsyncSession = Depends(get_db)):
    """Put removed past livestreams back on the site."""
    return {"restored": await _set_replay_status(db, body.ids, ContentStatus.LIVE)}


@router.post("/content/{title_id}/editorial-score")
async def set_editorial_score(
    title_id: str,
    score: float,
    current_user=Depends(get_admin_user),
    db: AsyncSession = Depends(get_db),
):
    if not 0 <= score <= 1:
        raise HTTPException(400, "Score must be 0.0 – 1.0")
    await db.execute(
        update(Title).where(Title.id == title_id).values(editorial_score=score)
    )
    await db.commit()
    return {"title_id": title_id, "editorial_score": score}


# ── Platform metrics ──────────────────────────────────────────────────────────

@router.get("/metrics")
async def platform_metrics(
    current_user=Depends(get_admin_user),
    db: AsyncSession = Depends(get_db),
):
    total_users  = await db.execute(select(func.count(User.id)))
    total_titles = await db.execute(select(func.count(Title.id)).where(Title.status == ContentStatus.LIVE, Title.standalone()))
    total_txns   = await db.execute(select(func.count(CreditTransaction.id)))
    total_credits_sold = await db.execute(
        select(func.sum(CreditTransaction.credits_delta))
        .where(CreditTransaction.transaction_type == "credit_purchase")
    )
    total_fm_paid = await db.execute(select(func.sum(FilmmakerEarning.usd_equivalent)))

    return {
        "total_users":          total_users.scalar(),
        "live_titles":          total_titles.scalar(),
        "total_transactions":   total_txns.scalar(),
        "total_credits_sold":   total_credits_sold.scalar() or 0,
        "total_filmmaker_paid_usd": round(total_fm_paid.scalar() or 0, 2),
    }


@router.get("/ledger")
async def credit_ledger(
    limit: int = 100,
    current_user=Depends(get_admin_user),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(CreditTransaction)
        .order_by(desc(CreditTransaction.created_at))
        .limit(limit)
    )
    return result.scalars().all()


# ── User management ───────────────────────────────────────────────────────────

@router.get("/users")
async def list_users(
    limit: int = 50,
    current_user=Depends(get_admin_user),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(User).order_by(desc(User.created_at)).limit(limit)
    )
    return result.scalars().all()


@router.post("/users/{user_id}/grant-credits")
async def grant_credits(
    user_id: str,
    credits: int,
    reason: str = "promo",
    current_user=Depends(get_admin_user),
    db: AsyncSession = Depends(get_db),
):
    import uuid
    from app.models.models import CreditTransaction, TransactionType
    await db.execute(
        update(User).where(User.id == user_id)
        .values(credit_balance=User.credit_balance + credits,
                lifetime_credits=User.lifetime_credits + credits)
    )
    txn = CreditTransaction(
        id=str(uuid.uuid4()), user_id=user_id,
        transaction_type=TransactionType.PROMO_GRANT,
        credits_delta=credits,
        description=f"Admin grant: {reason}",
    )
    db.add(txn)
    await db.commit()
    return {"granted": credits, "user_id": user_id}


# ── Storage (Backblaze B2) ────────────────────────────────────────────────────

@router.get("/storage/health")
async def storage_health(current_user=Depends(get_admin_user)):
    """Round-trip test against the B2 bucket: write, read, presign, delete."""
    from app.services import storage
    return storage.health()


@router.post("/storage/cors")
async def storage_cors(current_user=Depends(get_admin_user)):
    """Let the website's origins fetch video segments straight from B2."""
    from app.core.config import settings
    from app.services import storage
    origins = sorted({o for o in settings.ALLOWED_ORIGINS} | {"http://localhost:3000"})
    storage.set_cors(origins)
    return {"bucket": settings.B2_BUCKET, "allowed_origins": origins}
