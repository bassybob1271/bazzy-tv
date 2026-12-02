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

    # True crime: films and TV drawn from real cases
    ("The Hitch-Hiker", "crime", 1953, 71, 0.88, 0.87, 10480,
     "Two friends on a fishing trip pick up a hitchhiker who turns out to be a killer on the run, and he "
     "forces them across Mexico at gunpoint. Based on Billy Cook's real 1950 murder spree. Ida Lupino "
     "directed it, the first American noir directed by a woman. Public domain.",
     f"{IA}/Hitch_Hiker/Hitch-Hiker.mp4", "Hitch_Hiker"),
    ("He Walked by Night", "crime", 1948, 79, 0.82, 0.84, 7215,
     "Los Angeles detectives hunt a cop killer who knows police methods better than they do, all the way "
     "into the city's storm drains. Based on the real Erwin Walker case. It inspired Jack Webb to "
     "create Dragnet. Public domain.",
     f"{IA}/He_Walked_By_Night.avi/He_Walked_By_Night.mp4", "He_Walked_By_Night.avi"),
    ("The St. Louis Bank Robbery", "crime", 1959, 89, 0.72, 0.78, 5390,
     "A young Steve McQueen plays the getaway driver for a crew planning a bank job that goes wrong. "
     "Based on a real 1953 holdup and shot on location in St. Louis. Public domain.",
     f"{IA}/Saint_Louis_Bank_Robbery/Saint_Louis_Bank_Robbery.mp4", "Saint_Louis_Bank_Robbery"),
    ("Dragnet: The Human Bomb", "crime", 1951, 26, 0.76, 0.81, 6044,
     "Sgt. Joe Friday and the LAPD have a bomb threat on their hands, and time is short. The first TV "
     "episode of Dragnet, the show that adapted real cases from LAPD files. Public domain.",
     f"{IA}/Dragnet1951/Dragnet/Season%201/Dragnet%20%281951%29%20-%20S01E01%20-%20The%20Human%20Bomb.mp4",
     "Dragnet1951"),
    ("Racket Squad: The Salted Mine", "crime", 1951, 25, 0.68, 0.76, 3870,
     "Capt. John Braddock helps an old friend who was swindled by the owners of a fake mine. A 1950s TV "
     "series built from real fraud cases, a con-artist casebook. Public domain.",
     f"{IA}/RacketSquadTheSaltedMine1951/RacketSquad-TheSaltedMine.mp4", "RacketSquadTheSaltedMine1951"),

    # Mystery and noir
    ("Charade", "crime", 1963, 113, 0.92, 0.93, 19860,
     "After her husband is murdered, Audrey Hepburn is chased across Paris by men after his stolen "
     "fortune, and she can't tell whether Cary Grant is on her side. Stanley Donen's thriller with a "
     "Henry Mancini score. Public domain.",
     f"{IA}/charade_202604/Charade.ia.mp4", "charade_202604"),
    ("The Lodger", "crime", 1927, 71, 0.80, 0.80, 6630,
     "A killer called the Avenger is stalking blonde women in fog-bound London, and a family starts to "
     "suspect their strange new lodger. Hitchcock's first thriller, inspired by Jack the Ripper. "
     "Silent. Public domain.",
     f"{IA}/TheLodgerAStoryOfTheLondonFog_579/TheLodger-AStoryOfTheLondonFog1927AlfredHitchcock_512kb.mp4",
     "TheLodgerAStoryOfTheLondonFog_579"),
    ("Sherlock Holmes: The Red-Headed League", "crime", 1954, 26, 0.74, 0.82, 5120,
     "A pawnbroker is paid to copy out the encyclopedia for a league of red-haired men. Holmes knows "
     "nobody pays for that. With Ronald Howard as Holmes in the 1954 TV series. Public domain.",
     f"{IA}/SherlockHolmes1954/Sherlock%20Holmes%2011%20Red%20Headed%20League.mp4", "SherlockHolmes1954"),
    ("Scarlet Street", "crime", 1945, 103, 0.88, 0.85, 8770,
     "A meek cashier and Sunday painter, played by Edward G. Robinson, falls for a con woman and her "
     "boyfriend, and they take him for everything. Fritz Lang at his darkest. Public domain.",
     f"{IA}/ScarletStreet/Scarlet_Street.mp4", "ScarletStreet"),
    ("The Stranger", "crime", 1946, 95, 0.85, 0.84, 9310,
     "A war-crimes investigator tracks a Nazi fugitive to a quiet Connecticut town, where he is living as "
     "a schoolteacher. Orson Welles directs and plays the fugitive. Public domain.",
     f"{IA}/TheStranger_0/The_Stranger.mp4", "TheStranger_0"),
    ("Kansas City Confidential", "crime", 1952, 99, 0.80, 0.83, 7480,
     "An ex-con delivery driver is framed for an armored-car robbery and follows the masked crew to "
     "Mexico to clear his name. Public domain.",
     f"{IA}/Kansas_City_Confidential_1952/Kansas_City_Confidential_1952.mp4", "Kansas_City_Confidential_1952"),
    ("Quicksand", "crime", 1950, 79, 0.70, 0.77, 4960,
     "A mechanic borrows $20 from the till to take a girl out, and one cover-up leads to the next. "
     "With Mickey Rooney and Peter Lorre. Public domain.",
     f"{IA}/Quicksand_clear/Quicksand.mp4", "Quicksand_clear"),
    ("Suddenly", "crime", 1954, 75, 0.74, 0.79, 6210,
     "Hired gunmen take a family hostage in a small town on the route the President's train will "
     "take. Frank Sinatra plays against type as their leader. Public domain.",
     f"{IA}/suddenly/suddenly.mp4", "suddenly"),
    ("The Strange Love of Martha Ivers", "crime", 1946, 116, 0.82, 0.83, 6880,
     "A death the three of them shared as children comes back to haunt them as adults. With Barbara "
     "Stanwyck and Van Heflin, and Kirk Douglas in his first film. Public domain.",
     f"{IA}/Martha_Ivers_movie/Strange_Love_Martha_Ivers.mp4", "Martha_Ivers_movie"),
    ("The Big Combo", "crime", 1955, 87, 0.80, 0.81, 5730,
     "A detective's obsession with bringing down a mob boss nearly destroys him. John Alton's "
     "cinematography makes it one of the best-looking noirs ever shot. Public domain.",
     f"{IA}/The_Big_Combo_1955/Big_Combo_1955.mp4", "The_Big_Combo_1955"),

    # Documentaries
    ("Nanook of the North", "documentary", 1922, 78, 0.85, 0.80, 7020,
     "A year with an Inuit family in the Canadian Arctic: hunting, fishing and building an igloo. "
     "Robert Flaherty's film is often called the first feature-length documentary. Public domain.",
     f"{IA}/nanookOfTheNorth1922/NanookOfTheNorth1922.mp4", "nanookOfTheNorth1922"),
    ("Häxan", "documentary", 1922, 105, 0.82, 0.83, 8140,
     "Witchcraft through the ages: part history lecture, part staged nightmare. Benjamin Christensen's "
     "Swedish-Danish docu-horror, in a tinted, subtitled print. Public domain.",
     f"{IA}/Haxan_tinted_and_subtitled/Haxan_512kb.mp4", "Haxan_tinted_and_subtitled"),
    ("The Battle of San Pietro", "documentary", 1945, 38, 0.80, 0.79, 4380,
     "John Huston's combat footage of the fight for an Italian village. The Army hesitated to show it "
     "because it was too honest about the cost. A US government film. Public domain.",
     f"{IA}/battle_of_san_pietro/battle_of_san_pietro_512kb.mp4", "battle_of_san_pietro"),
    ("Man with a Movie Camera", "documentary", 1929, 68, 0.88, 0.82, 6590,
     "One day in a Soviet city, from dawn to dusk, cut like a piece of music with no title cards and no "
     "story. Dziga Vertov's experiment still looks modern. Public domain.",
     f"{IA}/ChelovekskinoapparatomManWithAMovieCamera/Chelovek_s_kino-apparatom_512kb.mp4",
     "ChelovekskinoapparatomManWithAMovieCamera"),
    ("The Plow That Broke the Plains", "documentary", 1936, 25, 0.72, 0.74, 3310,
     "How the Great Plains were farmed into the Dust Bowl. Pare Lorentz's US government film, with a "
     "score by Virgil Thomson. Public domain.",
     f"{IA}/plow_that_broke_the_plains/plow_that_broke_the_plains.mp4", "plow_that_broke_the_plains"),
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
