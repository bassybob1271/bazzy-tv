"""Bazzy Video — demo catalog seed.

Runs at API startup when SEED_DEMO=true (or by default in SQLite preview mode)
and any demo title (matched by slug) is missing. Safe to leave on: it adds missing
demo titles, and takes the old made-up demo titles off the site (status takedown,
nothing deleted) while they still point at the test streams. Nothing else changes.

Demo logins (password for all: bazzydemo):
  demo@bazzy.tv       viewer, 5,000 credits
  classics@bazzy.tv   filmmaker account that "owns" the demo catalog (public-domain / CC films)
  admin@bazzy.tv      admin
"""
import os
import uuid
from datetime import datetime, timedelta, timezone

import structlog
from sqlalchemy import select, text

from app.core.security import hash_password
from app.db.database import AsyncSessionLocal, engine
from app.models.models import (
    Title, User, UserRole, FilmmakerProfile, ContentCategory, ContentStatus,
)

logger = structlog.get_logger()

DEMO_PASSWORD = "bazzydemo"

STREAM_A = "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8"
STREAM_B = "https://devstreaming-cdn.apple.com/videos/streaming/examples/img_bipbop_adv_example_fmp4/master.m3u8"

IA = "https://archive.org/download"
IA_IMG = "https://archive.org/services/img"

# Real films that are free to stream: public domain in the US, or Creative Commons (Blender's open
# movies, credited in the synopsis). They play straight from the Internet Archive's copies: nothing is
# downloaded or stored on B2. Columns:
# (title, category, year, minutes, editorial, fan, views, synopsis, video URL, archive.org item for the poster)
CATALOG = [
    ("Night of the Living Dead", "horror", 1968, 96, 0.95, 0.92, 18420,
     "Seven strangers barricade themselves in a Pennsylvania farmhouse as the dead begin to walk. "
     "George A. Romero's first film, and the one that invented the modern zombie. Public domain.",
     f"{IA}/Night.Of.The.Living.Dead_1080p/NightOfTheLivingDead_iPhone.mp4", "Night.Of.The.Living.Dead_1080p"),
    ("Carnival of Souls", "horror", 1962, 78, 0.85, 0.86, 9875,
     "After surviving a car crash, a church organist moves to a new town and keeps seeing a pale man "
     "no one else can see. Herk Harvey's eerie one-off, scored entirely on organ. Public domain.",
     f"{IA}/CarnivalOfSouls_823/MoviePowderPresentsCarnivalOfSouls.mp4", "CarnivalOfSouls_823"),
    ("Detour", "crime", 1945, 68, 0.90, 0.88, 12310,
     "A nightclub pianist hitchhikes to Los Angeles to reach his girl, and one bad break leads to the next. "
     "Edgar G. Ulmer's six-day poverty-row noir. Public domain.",
     f"{IA}/Detour/Detour.mp4", "Detour"),
    ("D.O.A.", "crime", 1950, 83, 0.80, 0.86, 11204,
     "An accountant walks into a police station to report a murder: his own. He's been poisoned and has "
     "days to find out who did it. With a jazz club scene that swings. Public domain.",
     f"{IA}/doa-1950_202506/DOA%201950.ia.mp4", "doa-1950_202506"),
    ("His Girl Friday", "comedy", 1940, 92, 0.90, 0.90, 21033,
     "A newspaper editor will do anything to stop his star reporter, who is also his ex-wife, from "
     "remarrying. Cary Grant and Rosalind Russell at full speed. Public domain.",
     f"{IA}/HisGirlFriday-1940/CaryGrant-1940-HisGirlFriday.mp4", "HisGirlFriday-1940"),
    ("The Little Shop of Horrors", "comedy", 1960, 72, 0.70, 0.79, 6120,
     "A clumsy flower-shop clerk raises a plant with a taste for blood. Roger Corman's two-day cult comedy, "
     "with a young Jack Nicholson. Public domain.",
     f"{IA}/the-little-shop-of-horrors/The%20Little%20Shop%20Of%20Horrors.mp4", "the-little-shop-of-horrors"),
    ("St. Louis Blues", "documentary", 1929, 16, 0.75, 0.84, 8930,
     "Bessie Smith, the Empress of the Blues, in her only film: a speakeasy, a heartbreak and W. C. Handy's "
     "song. This print is colorized. Public domain.",
     f"{IA}/st-louis-blues-1929/st-louis-blues-1929.ia.mp4", "st-louis-blues-1929"),
    ("Black and Tan", "documentary", 1929, 19, 0.70, 0.82, 7788,
     "Duke Ellington and his Cotton Club Orchestra in their first film, playing Black and Tan Fantasy for "
     "a dancer, Fredi Washington. Public domain.",
     f"{IA}/black-and-tan_1929/black-and-tan_1929.ia.mp4", "black-and-tan_1929"),
    ("Tears of Steel", "new_releases", 2012, 12, 0.60, 0.74, 4310,
     "In a ruined Amsterdam, a group of scientists try to save the world by replaying one broken-up "
     "relationship. Live action and effects from the Blender Foundation. "
     "(CC) Blender Foundation | mango.blender.org, licensed CC BY 3.0.",
     f"{IA}/Tears-of-Steel/tears_of_steel_720p.mp4", "Tears-of-Steel"),
    ("Sintel", "new_releases", 2010, 15, 0.55, 0.80, 5402,
     "A girl searches a hostile world for the baby dragon she raised. An animated short from the Blender "
     "Foundation. (CC) Blender Foundation | durian.blender.org, licensed CC BY 3.0.",
     f"{IA}/sintel-open-movie-by-blender/Sintel%20-%20Open%20Movie%20by%20Blender~1.ia.mp4",
     "sintel-open-movie-by-blender"),
]

# Made-up demo titles from earlier versions. They are taken off the site (not deleted) when they
# still point at the two test streams, so a real upload that reused a name is never touched.
RETIRED = [
    "Second Line Sunday", "Frenchmen Street", "Bayou After Dark", "The Ninth Ward Ledger",
    "Sound of the Crescent", "Last Call at Tipitina's", "Magnolia & Mercy", "Cold Case Carnival",
    "The Lantern Keeper", "Studio Rats", "Streetcar Nights", "Paper Krewe", "Second Liners Anonymous",
    "Beignets for Breakfast",
]


def _slug(s: str) -> str:
    return "".join(c if c.isalnum() else "-" for c in s.lower().replace("'", "")).strip("-").replace("--", "-")


async def seed_demo_catalog() -> None:
    # Seed by default in SQLite (preview) mode, or when SEED_DEMO=true
    is_sqlite = str(engine.url).startswith("sqlite")
    seed_env = os.getenv("SEED_DEMO", "").lower()
    if not is_sqlite and seed_env not in ("1", "true", "yes"):
        return

    async with AsyncSessionLocal() as db:
        if not is_sqlite:
            # Several API workers start at once: let one seed at a time.
            # Held until this session's transaction commits or rolls back.
            await db.execute(text("SELECT pg_advisory_xact_lock(4242002)"))
        # Add any demo titles that are missing (by slug), so titles added to
        # CATALOG later also reach databases seeded by an earlier version.
        retired = (await db.execute(
            select(Title).where(
                Title.slug.in_([_slug(n) for n in RETIRED]),
                Title.hls_manifest_url.in_([STREAM_A, STREAM_B]),
                Title.status == ContentStatus.LIVE,
            )
        )).scalars().all()
        for t in retired:
            t.status = ContentStatus.TAKEDOWN
        if retired:
            logger.info("bazzy_video.demo_retired", titles=len(retired))

        existing_slugs = set((await db.execute(select(Title.slug))).scalars())
        if all(_slug(row[0]) in existing_slugs for row in CATALOG):
            await db.commit()
            return  # already seeded

        now = datetime.now(timezone.utc)

        async def get_or_create_user(email, name, role, credits=0):
            existing = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
            if existing:
                return existing
            u = User(id=str(uuid.uuid4()), email=email,
                     hashed_password=hash_password(DEMO_PASSWORD),
                     display_name=name, role=role, credit_balance=credits)
            db.add(u)
            return u

        await get_or_create_user("demo@bazzy.tv", "Demo Viewer", UserRole.VIEWER, credits=5000)
        await get_or_create_user("admin@bazzy.tv", "Bazzy Admin", UserRole.ADMIN)
        fm_user = await get_or_create_user("classics@bazzy.tv", "Bazzy Classics", UserRole.FILMMAKER)
        await db.flush()

        fm = (await db.execute(
            select(FilmmakerProfile).where(FilmmakerProfile.user_id == fm_user.id)
        )).scalar_one_or_none()
        if not fm:
            fm = FilmmakerProfile(id=str(uuid.uuid4()), user_id=fm_user.id,
                                  bio="Public-domain and Creative Commons films, streamed from the Internet Archive (demo account).")
            db.add(fm)
            await db.flush()

        for i, (name, cat, year, runtime, editorial, fan, views, synopsis, video, ia_item) in enumerate(CATALOG):
            slug = _slug(name)
            if slug in existing_slugs:
                continue
            db.add(Title(
                id=str(uuid.uuid4()), filmmaker_id=fm.id,
                title=name, slug=slug, synopsis=synopsis,
                category=ContentCategory(cat), year=year,
                runtime_minutes=runtime, rating="NR",
                tags=[cat, "classic" if year < 2000 else "open movie"], is_free=True,
                rent_credits=0, buy_credits=0,
                poster_url=f"{IA_IMG}/{ia_item}",
                hls_manifest_url=video,
                drm_enabled=False, status=ContentStatus.LIVE,
                published_at=now - timedelta(days=i * 3),
                view_count=views,
                completion_rate=round(0.55 + fan * 0.4, 3),
                fan_vote_score=fan, editorial_score=editorial,
                revenue_velocity=float(views // 10),
            ))
        await db.commit()
        logger.info("bazzy_video.demo_seeded",
                    titles=sum(_slug(r[0]) not in existing_slugs for r in CATALOG))
