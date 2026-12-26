"""Bazzy Video — FastAPI Application Entry Point"""
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from contextlib import asynccontextmanager
from app.core.config import settings
from app.db.database import engine, Base
from app.seed import seed_demo_catalog
from app.seed_live import seed_live_shows, hide_placeholder_replays
from app.api.routes import auth, titles, wallet, filmmaker, admin, social, provider, stream, app_wallet, splits, live, chat, switcher, vault, music, music_catalog, music_labels, music_sync, music_fans, music_vip, music_team, music_invites, music_contacts, waitlist, texts, sponsors, prizes, box_publish, team
import structlog, os

logger = structlog.get_logger()


# Never print shared secrets: MediaMTX passes its secret in the query string (?secret=, ?internal=),
# and the access log would otherwise write it on every request.
import logging as _logging
import re as _re

_SECRET_QS = _re.compile(r"((?:^|[?&])(?:secret|internal|token|key|sig)=)[^&\s\"]+", _re.I)


class _RedactSecrets(_logging.Filter):
    def filter(self, record: _logging.LogRecord) -> bool:
        if isinstance(record.args, tuple):
            record.args = tuple(_SECRET_QS.sub(r"\1***", a) if isinstance(a, str) else a for a in record.args)
        return True


_logging.getLogger("uvicorn.access").addFilter(_RedactSecrets())


@asynccontextmanager
async def lifespan(app: FastAPI):
    async with engine.begin() as conn:
        # pg_advisory_xact_lock is PostgreSQL-only; skip on SQLite
        if str(engine.url).startswith("postgresql"):
            from sqlalchemy import text
            await conn.execute(text("SELECT pg_advisory_xact_lock(4242001)"))
            # create_all doesn't alter existing enum types: add categories
            # introduced after the database was first created.
            await conn.execute(text("""
                DO $$ BEGIN
                  IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'contentcategory') THEN
                    ALTER TYPE contentcategory ADD VALUE IF NOT EXISTS 'COMEDY';
                    ALTER TYPE contentcategory ADD VALUE IF NOT EXISTS 'VINTAGE_TV';
                    ALTER TYPE contentcategory ADD VALUE IF NOT EXISTS 'CLASSICS';
                    ALTER TYPE contentcategory ADD VALUE IF NOT EXISTS 'ANIME';
                  END IF;
                  IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'contentcategory') THEN
                    ALTER TYPE contentcategory ADD VALUE IF NOT EXISTS 'CONCERTS';
                    ALTER TYPE contentcategory ADD VALUE IF NOT EXISTS 'ALBUM_RELEASES';
                    ALTER TYPE contentcategory ADD VALUE IF NOT EXISTS 'LISTENING';
                    ALTER TYPE contentcategory ADD VALUE IF NOT EXISTS 'SCREENINGS';
                    ALTER TYPE contentcategory ADD VALUE IF NOT EXISTS 'SOUND_BATHS';
                  END IF;
                  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'livestate') THEN
                    CREATE TYPE livestate AS ENUM ('SCHEDULED', 'ON_AIR', 'ENDED');
                  END IF;
                  IF EXISTS (SELECT 1 FROM pg_tables WHERE tablename = 'titles') THEN
                    ALTER TABLE titles ADD COLUMN IF NOT EXISTS performer_name VARCHAR(300);
                    ALTER TABLE titles ADD COLUMN IF NOT EXISTS venue VARCHAR(300);
                    ALTER TABLE titles ADD COLUMN IF NOT EXISTS starts_at TIMESTAMPTZ;
                    ALTER TABLE titles ADD COLUMN IF NOT EXISTS ended_at TIMESTAMPTZ;
                    ALTER TABLE titles ADD COLUMN IF NOT EXISTS live_state livestate;
                    ALTER TABLE titles ADD COLUMN IF NOT EXISTS playback_id VARCHAR(32);
                    ALTER TABLE titles ADD COLUMN IF NOT EXISTS stream_key VARCHAR(64);
                    ALTER TABLE titles ADD COLUMN IF NOT EXISTS on_slider BOOLEAN NOT NULL DEFAULT false;
                    ALTER TABLE titles ADD COLUMN IF NOT EXISTS preroll_on BOOLEAN NOT NULL DEFAULT false;
                    ALTER TABLE titles ADD COLUMN IF NOT EXISTS preroll_message VARCHAR(120);
                    ALTER TABLE titles ADD COLUMN IF NOT EXISTS postroll_message VARCHAR(120);
                    ALTER TABLE titles ADD COLUMN IF NOT EXISTS replay_state VARCHAR(16);
                    ALTER TABLE titles ADD COLUMN IF NOT EXISTS track_count INTEGER;
                    ALTER TABLE titles ADD COLUMN IF NOT EXISTS collection_id VARCHAR(36);
                    ALTER TABLE titles ADD COLUMN IF NOT EXISTS track_no INTEGER;
                    ALTER TABLE titles ADD COLUMN IF NOT EXISTS import_source VARCHAR(1000);
                    ALTER TABLE titles ADD COLUMN IF NOT EXISTS import_state VARCHAR(16);
                    CREATE INDEX IF NOT EXISTS ix_titles_collection_id ON titles (collection_id);
                    CREATE UNIQUE INDEX IF NOT EXISTS ix_titles_playback_id ON titles (playback_id);
                    CREATE INDEX IF NOT EXISTS ix_titles_starts_at ON titles (starts_at);
                    CREATE INDEX IF NOT EXISTS ix_titles_live_state ON titles (live_state);
                  END IF;
                  IF EXISTS (SELECT 1 FROM pg_tables WHERE tablename = 'users') THEN
                    ALTER TABLE users ADD COLUMN IF NOT EXISTS contact_pref VARCHAR(16) NOT NULL DEFAULT 'message';
                    ALTER TABLE users ADD COLUMN IF NOT EXISTS contact_daily_limit INTEGER NOT NULL DEFAULT 10;
                    ALTER TABLE users ADD COLUMN IF NOT EXISTS artist_messages BOOLEAN NOT NULL DEFAULT true;
                    ALTER TABLE users ADD COLUMN IF NOT EXISTS mobile VARCHAR(20);
                    ALTER TABLE users ADD COLUMN IF NOT EXISTS mobile_confirmed BOOLEAN NOT NULL DEFAULT false;
                    ALTER TABLE users ADD COLUMN IF NOT EXISTS mobile_asked_at TIMESTAMPTZ;
                  END IF;
                  IF EXISTS (SELECT 1 FROM pg_tables WHERE tablename = 'music_tracks') THEN
                    ALTER TABLE music_tracks ADD COLUMN IF NOT EXISTS master JSON;
                    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema()
                                   AND table_name = 'music_tracks' AND column_name = 'songwriting') THEN
                      ALTER TABLE music_tracks ADD COLUMN songwriting JSON;
                      UPDATE music_tracks t SET songwriting = '{"answer": "earlier"}' FROM music_releases r
                        WHERE r.id = t.release_id AND r.status = 'published';
                    END IF;
                    ALTER TABLE music_tracks ADD COLUMN IF NOT EXISTS listen_key VARCHAR(500);
                    ALTER TABLE music_tracks ADD COLUMN IF NOT EXISTS preview_key VARCHAR(500);
                    ALTER TABLE music_access ADD COLUMN IF NOT EXISTS terms_version VARCHAR(20);
                    ALTER TABLE music_tracks ADD COLUMN IF NOT EXISTS pub_share_bp INTEGER NOT NULL DEFAULT 1500;
                    ALTER TABLE music_tracks ADD COLUMN IF NOT EXISTS instant JSON;
                    ALTER TABLE music_artists ADD COLUMN IF NOT EXISTS pick JSON;
                  END IF;
                  IF EXISTS (SELECT 1 FROM pg_tables WHERE tablename = 'music_messages') THEN
                    ALTER TABLE music_messages ADD COLUMN IF NOT EXISTS kind VARCHAR(12) NOT NULL DEFAULT 'message';
                    ALTER TABLE music_messages ADD COLUMN IF NOT EXISTS subject VARCHAR(150);
                    ALTER TABLE music_messages ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ;
                    ALTER TABLE music_messages ADD COLUMN IF NOT EXISTS blast_id VARCHAR(36);
                    CREATE INDEX IF NOT EXISTS ix_music_messages_blast_id ON music_messages (blast_id);
                  END IF;
                  IF EXISTS (SELECT 1 FROM pg_tables WHERE tablename = 'music_artists') THEN
                    ALTER TABLE music_artists ALTER COLUMN user_id DROP NOT NULL;
                    ALTER TABLE music_artists ADD COLUMN IF NOT EXISTS vip_paused BOOLEAN NOT NULL DEFAULT false;
                    ALTER TABLE music_artists ADD COLUMN IF NOT EXISTS messages_paused_at TIMESTAMPTZ;
                    ALTER TABLE music_artists ADD COLUMN IF NOT EXISTS messages_cleared_at TIMESTAMPTZ;
                  END IF;
                  IF EXISTS (SELECT 1 FROM pg_tables WHERE tablename = 'waitlist_entries') THEN
                    ALTER TABLE waitlist_entries ADD COLUMN IF NOT EXISTS name VARCHAR(80);
                    ALTER TABLE waitlist_entries ADD COLUMN IF NOT EXISTS source VARCHAR(40);
                  END IF;
                  IF EXISTS (SELECT 1 FROM pg_tables WHERE tablename = 'music_fan_blasts') THEN
                    ALTER TABLE music_fan_blasts ADD COLUMN IF NOT EXISTS allow_replies BOOLEAN NOT NULL DEFAULT false;
                  END IF;
                  IF EXISTS (SELECT 1 FROM pg_tables WHERE tablename = 'chat_meetings') THEN
                    ALTER TABLE chat_meetings ADD COLUMN IF NOT EXISTS session_started_at TIMESTAMPTZ;
                    ALTER TABLE chat_meetings ADD COLUMN IF NOT EXISTS paid_until TIMESTAMPTZ;
                    ALTER TABLE chat_meetings ADD COLUMN IF NOT EXISTS credits_spent INTEGER NOT NULL DEFAULT 0;
                    ALTER TABLE chat_meetings ADD COLUMN IF NOT EXISTS session_free BOOLEAN NOT NULL DEFAULT true;
                  END IF;
                  IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'transactiontype') THEN
                    ALTER TYPE transactiontype ADD VALUE IF NOT EXISTS 'APP_DEBIT';
                    ALTER TYPE transactiontype ADD VALUE IF NOT EXISTS 'APP_CREDIT';
                  END IF;
                END $$;
            """))
            # Credits to the millicredit: whole-credit integer columns become NUMERIC(20,3). Values are kept
            # exactly (1000 stays 1000.000); runs once, then finds every column already numeric.
            await conn.execute(text("""
                DO $$ DECLARE c record; BEGIN
                  FOR c IN SELECT table_name, column_name FROM information_schema.columns
                           WHERE table_schema = current_schema() AND data_type IN ('integer', 'bigint') AND (table_name, column_name) IN (
                             ('users','credit_balance'), ('users','lifetime_credits'),
                             ('filmmaker_profiles','total_earned_credits'), ('credit_transactions','credits_delta'),
                             ('filmmaker_earnings','credits_earned'), ('viewing_history','credits_debited'),
                             ('app_wallet_entries','credits'), ('split_payments','credits'),
                             ('music_tracks','play_credits'), ('music_tracks','buy_credits'),
                             ('music_tracks','gross_credits'), ('music_tracks','paid_credits'), ('music_access','credits'))
                  LOOP
                    EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE NUMERIC(20,3)', c.table_name, c.column_name);
                  END LOOP;
                END $$;
            """))
        await conn.run_sync(Base.metadata.create_all)
    await seed_demo_catalog()
    await seed_live_shows()
    await hide_placeholder_replays()
    from app.services.replay_service import resume_replays
    await resume_replays()
    from app.services.box_import import resume_imports
    await resume_imports()
    from app.services.texts import resume_campaigns
    await resume_campaigns()
    # Bazzy Music demo artists: generated audio and artwork upload in the background, so startup doesn't wait.
    import asyncio
    from app.seed_music import seed_music_demo
    _music_seed = asyncio.create_task(seed_music_demo())  # noqa: F841 (kept alive by the event loop)
    logger.info("bazzy_video.startup", version=settings.APP_VERSION)
    yield
    await engine.dispose()
    logger.info("bazzy_video.shutdown")


app = FastAPI(
    title="Bazzy Video API",
    description="Full-stack cooperative video distribution platform API",
    version=settings.APP_VERSION,
    lifespan=lifespan,
    docs_url="/api/docs",
    redoc_url="/api/redoc",
)

@app.middleware("http")
async def acting_artist(request, call_next):
    """Bazzy Music: which artist a team member is working for (their slug), from the X-Bazzy-Artist header, and
    which label they're doing it for, from X-Bazzy-Label."""
    from app.api.routes.music import acting_artist_slug
    from app.services.labels import acting_label
    lab = acting_label.set((request.headers.get("x-bazzy-label") or "").strip()[:36] or None)
    tok = acting_artist_slug.set((request.headers.get("x-bazzy-artist") or "").strip()[:120] or None)
    try:
        return await call_next(request)
    finally:
        acting_artist_slug.reset(tok)
        acting_label.reset(lab)


app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(GZipMiddleware, minimum_size=1000)

app.include_router(auth.router,       prefix="/api/v1")
app.include_router(social.router,     prefix="/api/v1")
app.include_router(provider.router,   prefix="/api/v1")
app.include_router(box_publish.router, prefix="/api/v1")
app.include_router(titles.router,     prefix="/api/v1")
app.include_router(wallet.router,     prefix="/api/v1")
app.include_router(app_wallet.router, prefix="/api/v1")
app.include_router(splits.router,     prefix="/api/v1")
app.include_router(live.router,       prefix="/api/v1")
app.include_router(chat.router,       prefix="/api/v1")
app.include_router(switcher.router,   prefix="/api/v1")
app.include_router(filmmaker.router,  prefix="/api/v1")
app.include_router(admin.router,      prefix="/api/v1")
app.include_router(stream.router,     prefix="/api/v1")
app.include_router(vault.router,      prefix="/api/v1")
app.include_router(team.router,       prefix="/api/v1")
app.include_router(music.router,      prefix="/api/v1")
app.include_router(music_catalog.router, prefix="/api/v1")
app.include_router(music_labels.router, prefix="/api/v1")
app.include_router(music_sync.router, prefix="/api/v1")
app.include_router(music_fans.router, prefix="/api/v1")
app.include_router(music_vip.router,  prefix="/api/v1")
app.include_router(music_team.router, prefix="/api/v1")
app.include_router(music_invites.router, prefix="/api/v1")
app.include_router(music_contacts.router, prefix="/api/v1")
app.include_router(waitlist.router,   prefix="/api/v1")
app.include_router(texts.router,      prefix="/api/v1")
app.include_router(sponsors.router,   prefix="/api/v1")
app.include_router(prizes.router,     prefix="/api/v1")


@app.get("/health")
async def health():
    return {"status": "ok", "app": settings.APP_NAME, "version": settings.APP_VERSION}
