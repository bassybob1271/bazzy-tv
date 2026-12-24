"""Bazzy Video — Celery transcode worker"""
from celery import Celery
from app.core.config import settings

celery_app = Celery("bazzy_video", broker=settings.REDIS_URL, backend=settings.REDIS_URL)
celery_app.conf.update(
    task_serializer="json",
    result_serializer="json",
    accept_content=["json"],
    timezone="UTC",
    task_track_started=True,
    task_default_queue="default",   # worker listens on transcode,default
    # A feature film on the Mac mini's 2-core workers takes hours, not minutes.
    task_soft_time_limit=8 * 3600,
    task_time_limit=9 * 3600,
    # If a worker restarts mid-job (auto-update), the job goes back on the queue instead of being lost.
    task_acks_late=True,
    task_reject_on_worker_lost=True,
    worker_prefetch_multiplier=1,
    # Must outlast the longest job, or Redis hands a running job to the second worker too.
    broker_transport_options={"visibility_timeout": 10 * 3600},
)


@celery_app.task(bind=True, name="transcode_title", max_retries=3)
def transcode_title(self, title_id: str, master_path: str, keep_live: bool = False):
    """Async transcode task. Runs on OCI GPU compute worker.
    keep_live: re-host a film that's already live from an outside link (the demo films on the
    Internet Archive): it keeps playing from there until the B2 copy is ready, then switches."""
    import asyncio
    from app.services.transcode_service import TranscodeService
    from app.db.database import AsyncSessionLocal

    async def _run():
        from pathlib import Path
        from app.models.models import Title
        async with AsyncSessionLocal() as db:
            title = await db.get(Title, title_id)
            # A job can be delivered twice (a worker restarted mid-job is re-sent hours later).
            # Never redo or undo finished work, and don't fail on a file that's already been cleared.
            if title is None:
                return None                       # title was removed
            url = title.hls_manifest_url or ""
            external = url.startswith(("http://", "https://"))
            if url and not (keep_live and external):
                return url                        # already converted (or already re-hosted)
            if not Path(master_path).exists():
                return None                       # nothing to convert; --retry re-downloads it
            svc = TranscodeService()
            hls_url = await svc.ingest_and_transcode(db, title_id, master_path, keep_live=keep_live)
            return hls_url

    try:
        loop = asyncio.get_event_loop()
        hls_url = loop.run_until_complete(_run())
        return {"title_id": title_id, "hls_url": hls_url, "status": "complete"}
    except Exception as exc:
        if self.request.retries >= self.max_retries:
            loop.run_until_complete(_mark_stopped(title_id))
        raise self.retry(exc=exc, countdown=60)


async def _mark_stopped(title_id: str):
    """Out of tries on a video from BazzyBox: the dashboard then offers "Try again"."""
    from sqlalchemy import update
    from app.db.database import AsyncSessionLocal
    from app.models.models import Title
    from app.services.box_import import STOPPED
    async with AsyncSessionLocal() as db:
        await db.execute(update(Title).where(Title.id == title_id, Title.import_source.is_not(None)).values(import_state=STOPPED))
        await db.commit()


@celery_app.task(name="compute_algo_scores")
def compute_algo_scores():
    """Nightly job: recompute completion rates + revenue velocity for all titles."""
    import asyncio
    from app.db.database import AsyncSessionLocal
    from app.models.models import Title, ViewingHistory
    from sqlalchemy import select, update, func
    from datetime import datetime, timedelta

    async def _run():
        async with AsyncSessionLocal() as db:
            result = await db.execute(select(Title).where(Title.status == "live"))
            titles = result.scalars().all()

            week_ago = datetime.utcnow() - timedelta(days=7)

            for title in titles:
                # Completion rate: avg of (watch_position / runtime)
                view_result = await db.execute(
                    select(func.avg(ViewingHistory.watch_position_s))
                    .where(ViewingHistory.title_id == title.id)
                )
                avg_watch_s = view_result.scalar() or 0
                runtime_s = (title.runtime_minutes or 1) * 60
                completion = min(1.0, avg_watch_s / runtime_s)

                # Revenue velocity: credits in last 7 days
                from app.models.models import CreditTransaction
                vel_result = await db.execute(
                    select(func.sum(func.abs(CreditTransaction.credits_delta)))
                    .where(
                        CreditTransaction.title_id == title.id,
                        CreditTransaction.created_at >= week_ago,
                    )
                )
                velocity = vel_result.scalar() or 0

                await db.execute(
                    update(Title).where(Title.id == title.id)
                    .values(completion_rate=completion, revenue_velocity=float(velocity))
                )
            await db.commit()

    asyncio.get_event_loop().run_until_complete(_run())


@celery_app.task(name="requeue_stuck_classics")
def requeue_stuck_classics():
    """Every 15 minutes: a reboot or Docker restart drops queued conversions; put imported classics
    whose download is still here back on the queue, so nobody has to run --retry by hand."""
    import asyncio
    from app.pd_library import requeue_stuck
    try:
        loop = asyncio.get_event_loop()
    except RuntimeError:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
    from app.services.box_import import requeue_dropped
    titles = loop.run_until_complete(requeue_stuck()) + loop.run_until_complete(requeue_dropped())
    if titles:
        print(f"requeued stuck classics: {', '.join(titles)}")
    return titles


# Schedule nightly score computation, and the classics safety net
celery_app.conf.beat_schedule = {
    "nightly-algo-scores": {
        "task": "compute_algo_scores",
        "schedule": 86400,  # 24 hours
    },
    "requeue-stuck-classics": {
        "task": "requeue_stuck_classics",
        "schedule": 900,    # 15 minutes
    },
}
