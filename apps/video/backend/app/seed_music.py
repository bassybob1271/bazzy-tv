"""Bazzy Music demo catalog: 10 artists with releases, deep credits, publishing, 10+ person splits and teams.

Everyone here is invented: the artists, players, producers, engineers, writers, agencies and press outlets.
No real person is credited on a record they didn't make. Every email is @demo.bazzy.tv, so split invites
reach no one, and those cuts are simply held. Songs are generated placeholder audio (a few chords) and the
artwork is generated colour, so the pages play end to end before real artists arrive.

Runs in the background after startup when SEED_DEMO=true (the films/Live demo switch) and SEED_MUSIC_DEMO
isn't false. Adds any demo artist that's missing (by page address); never touches anything else. To take
the demo down, set SEED_MUSIC_DEMO=false and hide the pages (is_published=false) from the admin, or ask Claude.
"""
from __future__ import annotations

import asyncio
import hashlib
from datetime import datetime, timezone
import re
import os
import subprocess
import tempfile
import uuid
from pathlib import Path

import structlog
from sqlalchemy import select, text

from app.core.config import settings
from app.core.security import hash_password
from app.db.database import AsyncSessionLocal, engine
from app.models.models import (MusicArtist, MusicRelease, MusicReview, MusicTrack, SplitShare, SplitSheet, User,
                               UserRole)

logger = structlog.get_logger()

DEMO_DOMAIN = "demo.bazzy.tv"
DEMO_NOTE = "Demo artist: invented for the Bazzy Music preview."


def _e(name: str) -> str:
    return name.lower().replace(" ", ".").replace("'", "").replace("é", "e") + "@" + DEMO_DOMAIN


# Members: (name, roles on the record). Team: (role, name, company, territory).
# Releases: (title, kind, date, label, [(song, bpm, writers (name, PRO, publisher co.), producer, extras)]).
ARTISTS = [
    {
        "name": "The Marigny Brass Revival", "slug": "marigny-brass-revival", "genres": ["Brass band", "Second line"],
        "hometown": "New Orleans, LA", "tagline": "Ten horns, two drums, every Sunday in the Seventh Ward.",
        "bio": "A ten-piece brass band raised on second lines and Monday-night club gigs. They play traditional hymns, "
               "street beats and their own funk, all loud enough to fill a block.",
        "colors": ("0x5b1a2e", "0xf2a541"),
        "members": [("Dorian Batiste", "Trumpet"), ("Lyle Robichaux", "Trumpet"), ("Andre 'Big Easy' Fontenot", "Sousaphone"),
                    ("Celeste Arceneaux", "Trombone"), ("Marcus Dupre", "Tenor saxophone"), ("Jules Thibodeaux", "Snare drum"),
                    ("Remy Guidry", "Bass drum")],
        "team": [("Booking agent", "Nadine Ricard", "Crescent Live Agency", "North America"),
                 ("Management", "Theo Landry", "Faubourg Artist Mgmt", ""),
                 ("Lawyer", "Simone Achee", "Achee & Batiste LLP", ""),
                 ("Touring agent", "Pieter Vos", "Lowlands Touring", "Europe")],
        "releases": [
            ("Sunday Parade", "album", "2026-10-03", "Bazzy Records", [
                ("Second Line Sunday", 104, [("Dorian Batiste", "BMI", "Seventh Ward Songs"), ("Jules Thibodeaux", "BMI", "Seventh Ward Songs")], "Odette Prejean", []),
                ("Esplanade Strut", 112, [("Andre 'Big Easy' Fontenot", "ASCAP", "Big Easy Publishing")], "Odette Prejean", [("Tambourine", "Nia Broussard")]),
                ("Hymn for Tremé", 72, [("Celeste Arceneaux", "BMI", "Arceneaux Music")], "Odette Prejean", [("Vocals", "Mother Ruthie Jean")]),
                ("Claiborne Overpass", 98, [("Marcus Dupre", "ASCAP", "Dupre Tunes"), ("Dorian Batiste", "BMI", "Seventh Ward Songs")], "Odette Prejean", []),
            ]),
            ("Club Night (Live)", "ep", "2026-11-20", "Bazzy Records", [
                ("Monday at the Maple Leaf", 116, [("Lyle Robichaux", "BMI", "Seventh Ward Songs")], "Odette Prejean", [("Keys", "Felix Sonnier")]),
                ("Blow Out the Candles", 120, [("Remy Guidry", "BMI", "Seventh Ward Songs"), ("Marcus Dupre", "ASCAP", "Dupre Tunes")], "Odette Prejean", []),
            ]),
        ],
        "reviews": [("Gulf Coast Sound (demo)", "A record you can march to and dance to in the same breath.", "4.5/5")],
    },
    {
        "name": "Ivy Okafor", "slug": "ivy-okafor", "genres": ["Neo-soul", "R&B"], "hometown": "Brooklyn, NY",
        "tagline": "Late-night soul from Bed-Stuy, written at the piano.",
        "bio": "Singer, pianist and songwriter. Ivy writes slow-burning soul songs about city love and family, and records "
               "them live with a small band at Greenhouse BK.",
        "colors": ("0x1d1a3b", "0xd96aa8"),
        "members": [("Ivy Okafor", "Lead vocals"), ("Ivy Okafor", "Piano"), ("Kwame Ansah", "Bass"), ("Delphine Moreau", "Drums"),
                    ("Rafael Quintero", "Guitar")],
        "team": [("Management", "Ama Boateng", "Northside Artists", ""), ("Booking agent", "Jesse Whitfield", "Atlantic Ave Booking", "US East"),
                 ("Lawyer", "Priya Raman", "Raman Entertainment Law", ""), ("Publicist", "Colette Hart", "Hart PR", "")],
        "releases": [
            ("Lamplight", "album", "2026-09-12", "Greenhouse Recordings", [
                ("Fulton Street Lullaby", 68, [("Ivy Okafor", "ASCAP", "Okafor Songs")], "Marcel Ducasse", [("Background vocals", "Tasha Greene"), ("Strings", "Brooklyn Night Quartet")]),
                ("Slow Sunday", 74, [("Ivy Okafor", "ASCAP", "Okafor Songs"), ("Kwame Ansah", "BMI", "Ansah Music")], "Marcel Ducasse", []),
                ("Rooftop in July", 82, [("Ivy Okafor", "ASCAP", "Okafor Songs"), ("Marcel Ducasse", "SESAC", "Ducasse Works")], "Marcel Ducasse", [("Flugelhorn", "Benny Castille")]),
                ("Mama's Kitchen", 66, [("Ivy Okafor", "ASCAP", "Okafor Songs")], "Marcel Ducasse", []),
                ("Last Train to Utica", 90, [("Ivy Okafor", "ASCAP", "Okafor Songs"), ("Rafael Quintero", "BMI", "Quintero Songs")], "Marcel Ducasse", []),
            ]),
        ],
        "reviews": [("The Brooklyn Ledger (demo)", "Okafor sings like she's leaning across a small table toward you.", "8.6/10"),
                    ("Soul Notes Weekly (demo)", "Warm, patient and beautifully played.", "")],
    },
    {
        "name": "Bayou Static", "slug": "bayou-static", "genres": ["Swamp rock", "Blues"], "hometown": "Lafayette, LA",
        "tagline": "Fuzz guitar, accordion and a washboard that won't quit.",
        "bio": "Three cousins and a friend from Acadiana who plug zydeco into a fuzz pedal. Loud, muddy and a lot of fun.",
        "colors": ("0x14301f", "0xb8c94a"),
        "members": [("Beau Hebert", "Vocals"), ("Beau Hebert", "Guitar"), ("Clovis Hebert", "Accordion"), ("Ruby Hebert", "Washboard"),
                    ("Tom Vidrine", "Drums")],
        "team": [("Booking agent", "Gus Melancon", "Acadiana Talent", "South"), ("Management", "Rae Domingue", "Swampland Mgmt", ""),
                 ("Lawyer", "Henri Comeaux", "Comeaux Law", ""), ("Touring agent", "Mia Lindqvist", "Nordlys Tours", "Scandinavia")],
        "releases": [
            ("Mudbug Fuzz", "album", "2026-08-22", "Static Records", [
                ("Atchafalaya Burn", 128, [("Beau Hebert", "BMI", "Bayou Static Music")], "Lou Savoie", []),
                ("Two-Step Overdrive", 140, [("Clovis Hebert", "BMI", "Bayou Static Music"), ("Beau Hebert", "BMI", "Bayou Static Music")], "Lou Savoie", [("Fiddle", "Odile Breaux")]),
                ("Crawfish Moon", 96, [("Ruby Hebert", "BMI", "Bayou Static Music")], "Lou Savoie", []),
                ("Levee Wall", 118, [("Beau Hebert", "BMI", "Bayou Static Music"), ("Tom Vidrine", "ASCAP", "Vidrine Tunes")], "Lou Savoie", [("Harmonica", "Willie Fusilier")]),
            ]),
        ],
        "reviews": [("Delta Wire (demo)", "The most fun a washboard has had in years.", "4/5")],
    },
    {
        "name": "Nadia Velez Quartet", "slug": "nadia-velez-quartet", "genres": ["Jazz", "Latin jazz"], "hometown": "Queens, NY",
        "tagline": "Modern jazz with a clave underneath.",
        "bio": "Pianist and composer Nadia Velez leads a quartet that moves between post-bop and Afro-Cuban rhythm.",
        "colors": ("0x0f2a44", "0x46c2b6"),
        "members": [("Nadia Velez", "Piano"), ("Omar Reyes", "Upright bass"), ("Lucia Ferrer", "Drums"), ("Samuel Okoye", "Alto saxophone")],
        "team": [("Booking agent", "Elena Marsh", "Blue Room Agency", "Worldwide"), ("Management", "Carlos Ibáñez", "Clave Artists", ""),
                 ("Lawyer", "Grace Liu", "Liu & Park", ""), ("Label", "Harbor Jazz", "Harbor Jazz Records", "")],
        "releases": [
            ("Roosevelt Avenue", "album", "2026-07-18", "Harbor Jazz Records", [
                ("74th Street Clave", 176, [("Nadia Velez", "ASCAP", "Velez Compositions")], "Nadia Velez", [("Congas", "Ramón Ortiz")]),
                ("Afterglow", 84, [("Nadia Velez", "ASCAP", "Velez Compositions")], "Nadia Velez", []),
                ("Flushing Bay", 132, [("Nadia Velez", "ASCAP", "Velez Compositions"), ("Samuel Okoye", "BMI", "Okoye Music")], "Nadia Velez", []),
                ("Para Abuela", 70, [("Nadia Velez", "ASCAP", "Velez Compositions")], "Nadia Velez", [("Cello", "Ines Carvalho")]),
            ]),
        ],
        "reviews": [("JazzLine Review (demo)", "Velez writes melodies that stay with you long after the solos.", "★★★★½")],
    },
    {
        "name": "Kilo Ray", "slug": "kilo-ray", "genres": ["Hip-hop"], "hometown": "Brownsville, Brooklyn",
        "tagline": "Block stories over dusty drums.",
        "bio": "Rapper and producer Kilo Ray makes boom-bap records about growing up in Brownsville, sampling his own band's live takes.",
        "colors": ("0x111111", "0xe63946"),
        "members": [("Kilo Ray", "Rap vocals"), ("DJ Pressplay", "Turntables"), ("Monique Ellis", "Keys"), ("Andre Coles", "Bass")],
        "team": [("Management", "Vanessa Price", "Pitkin Ave Mgmt", ""), ("Booking agent", "Dre Holloway", "Five Boroughs Booking", "US"),
                 ("Lawyer", "Isaac Feld", "Feld Music Law", ""), ("Business manager", "Joy Asante", "Asante Business Mgmt", "")],
        "releases": [
            ("Pitkin Avenue", "album", "2026-06-06", "Bazzy Records", [
                ("Brownsville Morning", 90, [("Kilo Ray", "BMI", "Kilo Ray Music"), ("Monique Ellis", "ASCAP", "Ellis Keys Publishing")], "Kilo Ray", [("Hook vocals", "Sasha Bell")]),
                ("Rockaway Line", 94, [("Kilo Ray", "BMI", "Kilo Ray Music")], "Kilo Ray", []),
                ("Grandma's Stoop", 86, [("Kilo Ray", "BMI", "Kilo Ray Music"), ("Andre Coles", "BMI", "Coles Music")], "Kilo Ray", [("Featured artist", "Lena Starr")]),
                ("Pressure", 98, [("Kilo Ray", "BMI", "Kilo Ray Music"), ("DJ Pressplay", "BMI", "Pressplay Beats")], "DJ Pressplay", []),
            ]),
            ("Stoop Tapes", "single", "2026-11-14", "Bazzy Records", [
                ("Stoop Tapes", 88, [("Kilo Ray", "BMI", "Kilo Ray Music")], "Kilo Ray", []),
            ]),
        ],
        "reviews": [("Five Borough Beat (demo)", "Ray's verses read like a neighborhood photo album.", "8/10")],
    },
    {
        "name": "Saint Claude Strings", "slug": "saint-claude-strings", "genres": ["Chamber pop", "Strings"], "hometown": "New Orleans, LA",
        "tagline": "A string quartet that plays like a rock band.",
        "bio": "Four classically trained players who write their own songs and arrange everyone else's. Regulars on film soundtracks.",
        "colors": ("0x2b2140", "0xe9c46a"),
        "members": [("Margaux Pellerin", "Violin"), ("Henry Abadie", "Violin"), ("Josie Lacour", "Viola"), ("Amos Delacroix", "Cello")],
        "team": [("Management", "Lise Fontaine", "Bywater Artists", ""), ("Booking agent", "Martin Cole", "Chamber Circuit", "North America"),
                 ("Lawyer", "Renée Toups", "Toups Law", ""), ("Publisher", "Pellerin Music", "Pellerin Music", "")],
        "releases": [
            ("Bywater Suite", "album", "2026-05-30", "Saint Claude Records", [
                ("Overture for St. Roch", 88, [("Margaux Pellerin", "ASCAP", "Pellerin Music")], "Amos Delacroix", []),
                ("Rain on Royal", 62, [("Josie Lacour", "ASCAP", "Pellerin Music")], "Amos Delacroix", [("Harp", "Clementine Roy")]),
                ("Piety Wharf", 96, [("Henry Abadie", "BMI", "Abadie Songs"), ("Margaux Pellerin", "ASCAP", "Pellerin Music")], "Amos Delacroix", []),
            ]),
        ],
        "reviews": [("Strings Quarterly (demo)", "Precise and full of swagger.", "")],
    },
    {
        "name": "Lowtide Collective", "slug": "lowtide-collective", "genres": ["Electronic", "House"], "hometown": "Bushwick, Brooklyn",
        "tagline": "Live house music: synths, drums and a horn section.",
        "bio": "A live-electronic collective that plays house music with real horns and percussion. Their shows run until sunrise.",
        "colors": ("0x07203a", "0x2ec4b6"),
        "members": [("Yuki Tanaka", "Synths"), ("Ben Adler", "Drum machines"), ("Femi Adeyemi", "Percussion"), ("Rosa Lindgren", "Trumpet"),
                    ("Leo Marchetti", "Bass synth")],
        "team": [("Booking agent", "Ola Kowalski", "Night Shift Agency", "Worldwide"), ("Management", "Dana Rhee", "Lowtide Mgmt", ""),
                 ("Lawyer", "Mark Stein", "Stein & Ortiz", ""), ("Touring agent", "Felix Braun", "Berlin Route", "Europe")],
        "releases": [
            ("Sunrise on Flushing", "ep", "2026-10-24", "Lowtide", [
                ("Jefferson Stop", 124, [("Yuki Tanaka", "BMI", "Lowtide Music"), ("Ben Adler", "BMI", "Lowtide Music")], "Ben Adler", []),
                ("Morgan Ave 5AM", 122, [("Yuki Tanaka", "BMI", "Lowtide Music"), ("Rosa Lindgren", "STIM", "Lindgren Songs")], "Ben Adler", [("Vocals", "Imani Brooks")]),
                ("Warehouse Light", 126, [("Femi Adeyemi", "PRS", "Adeyemi Rhythm"), ("Leo Marchetti", "SIAE", "Marchetti Edizioni")], "Ben Adler", []),
            ]),
        ],
        "reviews": [("Bassline Monthly (demo)", "House music that breathes like a band.", "4/5")],
    },
    {
        "name": "June Hollister", "slug": "june-hollister", "genres": ["Americana", "Folk"], "hometown": "Nashville, TN",
        "tagline": "Front-porch songs with a pedal steel.",
        "bio": "Songwriter June Hollister writes plainspoken story songs and cuts them live to tape with her road band.",
        "colors": ("0x3d2a1e", "0xe07a5f"),
        "members": [("June Hollister", "Vocals"), ("June Hollister", "Acoustic guitar"), ("Wade Pruitt", "Pedal steel"), ("Ellie Marsh", "Fiddle"),
                    ("Cody Barnes", "Upright bass")],
        "team": [("Management", "Lorna Gale", "Porchlight Mgmt", ""), ("Booking agent", "Hank Tilley", "Music Row Agency", "US"),
                 ("Lawyer", "Abby Kincaid", "Kincaid Law", ""), ("Publicist", "Rose Whitman", "Whitman Media", "")],
        "releases": [
            ("Gravel Road Hymns", "album", "2026-04-17", "Porchlight Records", [
                ("Gravel Road Hymn", 78, [("June Hollister", "BMI", "Hollister Songs")], "Dale Tucker", []),
                ("Daddy's Truck", 92, [("June Hollister", "BMI", "Hollister Songs"), ("Wade Pruitt", "SESAC", "Pruitt Music")], "Dale Tucker", [("Harmony vocals", "Carrie Lynn")]),
                ("Kentucky Rain Again", 70, [("June Hollister", "BMI", "Hollister Songs")], "Dale Tucker", []),
                ("Last Light in Lebanon", 84, [("June Hollister", "BMI", "Hollister Songs"), ("Ellie Marsh", "ASCAP", "Marsh Fiddle Tunes")], "Dale Tucker", []),
            ]),
        ],
        "reviews": [("Porch & Pine (demo)", "Hollister makes small stories feel enormous.", "9/10")],
    },
    {
        "name": "Ayo Mensah", "slug": "ayo-mensah", "genres": ["Afrobeats", "Highlife"], "hometown": "Accra / Harlem",
        "tagline": "Highlife guitars meet Harlem horns.",
        "bio": "Ghanaian-American singer and guitarist Ayo Mensah blends palm-wine highlife with Afrobeats and New York brass.",
        "colors": ("0x1b4332", "0xffb703"),
        "members": [("Ayo Mensah", "Lead vocals"), ("Ayo Mensah", "Guitar"), ("Kofi Asamoah", "Talking drum"), ("Abena Owusu", "Background vocals"),
                    ("Daniel Cruz", "Trumpet"), ("Chidi Nwosu", "Bass")],
        "team": [("Management", "Efua Mensah", "Palmwine Artists", ""), ("Booking agent", "Yaw Darko", "Gold Coast Live", "Africa"),
                 ("Booking agent", "Sarah Klein", "Uptown Booking", "North America"), ("Lawyer", "Nnamdi Eze", "Eze Legal", "")],
        "releases": [
            ("Palmwine Uptown", "album", "2026-03-27", "Bazzy Records", [
                ("Accra to 125th", 108, [("Ayo Mensah", "ASCAP", "Mensah Music"), ("Kofi Asamoah", "GHAMRO", "Asamoah Rhythms")], "Kwesi Boateng", []),
                ("Sweet Mother Line", 100, [("Ayo Mensah", "ASCAP", "Mensah Music")], "Kwesi Boateng", [("Saxophone", "Duke Amponsah")]),
                ("Lagos Taxi", 112, [("Ayo Mensah", "ASCAP", "Mensah Music"), ("Chidi Nwosu", "COSON", "Nwosu Music")], "Kwesi Boateng", [("Featured artist", "Zainab Bello")]),
                ("Harmattan", 94, [("Ayo Mensah", "ASCAP", "Mensah Music"), ("Abena Owusu", "GHAMRO", "Owusu Songs")], "Kwesi Boateng", []),
            ]),
        ],
        "reviews": [("Diaspora Sound (demo)", "Joyful, bright and impossible to sit still to.", "4.5/5")],
    },
    {
        "name": "The Velvet Exits", "slug": "velvet-exits", "genres": ["Indie rock"], "hometown": "Greenpoint, Brooklyn",
        "tagline": "Jangle guitars and big choruses.",
        "bio": "A four-piece indie band that grew up in Greenpoint DIY venues. Big hooks, two guitars, lots of harmonies.",
        "colors": ("0x22223b", "0xc9ada7"),
        "members": [("Nora Klimek", "Vocals"), ("Nora Klimek", "Guitar"), ("Theo Barros", "Guitar"), ("Wes Danner", "Bass"), ("Pia Novak", "Drums")],
        "team": [("Management", "Grant Ellison", "Kent Ave Mgmt", ""), ("Booking agent", "Maya Ortiz", "Small Rooms Agency", "US"),
                 ("Lawyer", "Ben Hollis", "Hollis & Grey", ""), ("Touring agent", "Iris Walsh", "Tidewater Touring", "UK & Ireland")],
        "releases": [
            ("Manhattan Avenue", "ep", "2026-09-26", "Exit Records", [
                ("Manhattan Avenue", 136, [("Nora Klimek", "ASCAP", "Velvet Exits Music"), ("Theo Barros", "ASCAP", "Velvet Exits Music")], "Ruth Calder", []),
                ("McCarren Summer", 142, [("Nora Klimek", "ASCAP", "Velvet Exits Music")], "Ruth Calder", [("Keys", "Owen Pratt")]),
                ("Last Call at Saint Vitus", 128, [("Wes Danner", "BMI", "Danner Songs"), ("Nora Klimek", "ASCAP", "Velvet Exits Music")], "Ruth Calder", []),
            ]),
        ],
        "reviews": [("Northside Noise (demo)", "Every chorus lands like an old favorite.", "8.1/10")],
    },
]

ENGINEERS = ["Gabriel Okonjo", "Tess Marlow", "Victor Agbaje", "Hana Sato"]       # recording
MIXERS = ["Rico Valdez", "Annika Holm", "Desmond Fair"]
MASTERING = ["Ellis Ward", "Imogen Price"]
ASSISTANTS = ["Kai Morales", "Bree Talley", "Jonah Weiss"]

# Every song's split, in basis points (10000 = 100%): at least ten people on each.
SPLIT_BP = {"band": 3500, "songwriter": 1500, "producer": 1200, "recording engineer": 500, "mix engineer": 600,
            "mastering engineer": 300, "assistant engineer": 200, "studio": 700, "manager": 1000, "guest": 500}
STUDIO = ("Greenhouse BK", "greenhouse@" + DEMO_DOMAIN)


def _ipi(name: str) -> str:
    return str(int(hashlib.sha1(name.encode()).hexdigest(), 16))[:11].zfill(11)


def _iswc(seed: str) -> str:
    d = str(int(hashlib.sha1(seed.encode()).hexdigest(), 16))[:10]
    return f"T-{d[:3]}.{d[3:6]}.{d[6:9]}-{d[9]}"


def _ffmpeg(*args: str) -> bool:
    try:
        return subprocess.run(["ffmpeg", "-loglevel", "error", "-y", *args], capture_output=True, timeout=120).returncode == 0
    except Exception:
        return False


# A few chords, in the song's key and tempo: just enough to hear the player work.
CHORDS = [(0, 4, 7), (9, 12, 16), (5, 9, 12), (7, 11, 14)]


def _audio(path: Path, root_hz: float, bpm: int, seconds: int) -> bool:
    beat = 60.0 / bpm
    bar = beat * 4
    terms = []
    for i, ch in enumerate(CHORDS):
        on = f"between(mod(t,{bar * 4:.4f}),{bar * i:.4f},{bar * (i + 1):.4f})"
        env = f"exp(-2.2*mod(t,{beat:.4f}))"
        for semi in ch:
            f = root_hz * 2 ** (semi / 12)
            terms.append(f"{on}*{env}*0.09*sin(2*PI*{f:.3f}*t)")
        terms.append(f"{on}*0.12*sin(2*PI*{root_hz / 2 * 2 ** (ch[0] / 12):.3f}*t)")
    expr = "+".join(terms).replace(",", "\\,")  # commas inside a filter option must be escaped
    # Render one four-bar chord cycle (mono, 22 kHz: the expression is evaluated per sample), then loop it
    loop = path.with_suffix(".loop.wav")
    if not _ffmpeg("-f", "lavfi", "-i", f"aevalsrc={expr}:s=22050:d={bar * 4:.4f}", str(loop)):
        return False
    fade = max(1, seconds - 3)
    ok = _ffmpeg("-stream_loop", "-1", "-i", str(loop), "-t", str(seconds),
                 "-af", f"afade=t=in:d=1,afade=t=out:st={fade}:d=3", "-ac", "2", "-ar", "44100",
                 "-c:a", "libmp3lame", "-b:a", "96k", str(path))
    loop.unlink(missing_ok=True)
    return ok


def _art(path: Path, c0: str, c1: str, n: int, size: int = 1000, rings: str | None = None) -> bool:
    """Record-sleeve square like the preview: colour c0 fading 55% toward c1, with concentric groove rings in c1."""
    rgb0 = [int(c0[2:][i:i + 2], 16) for i in (0, 2, 4)]
    rgb1 = [int(c1[2:][i:i + 2], 16) for i in (0, 2, 4)]
    u = size / 100
    t = f"(X+Y)/{2 * size}" if n % 2 else f"Y/{size}"
    if rings:
        cx, cy = (50 + (n % 3 - 1) * 12) * u, (50 + (n % 2) * 8) * u
        d = f"hypot(X-{cx:.1f}\\,Y-{cy:.1f})"
        ring = "+".join(f"{0.9 - i * 0.11:.2f}*lt(abs({d}-{(8 + i * 9) * u:.1f})\\,{(2.2 - i * 0.2) * u / 2:.2f})" for i in range(7))
        amt = f"min(1\\,{ring})"
    else:
        amt = "0"
    ch = []
    for k, name in enumerate("rgb"):
        base = f"({rgb0[k]}+{(rgb1[k] - rgb0[k]) * 0.55:.2f}*{t})"
        ch.append(f"{name}='{base}+({rgb1[k]}-{base})*{amt}'")
    graph = f"color=c=black:s={size}x{size}:d=1,format=rgb24,geq={':'.join(ch)}"
    return _ffmpeg("-f", "lavfi", "-i", graph, "-frames:v", "1", "-q:v", "3", str(path))


DEMO_ART_V = "v2"
DEMO_MEDIA = Path(__file__).parent / "demo_media" / "banners"
DEMO_COVERS = Path(__file__).parent / "demo_media" / "covers"  # <artist-slug>--<release-title-slug>.jpg  # <slug>.mp4 (muted loop) or <slug>.jpg, from the owner


async def _demo_songs(store, gone) -> int:
    """Make the generated demo songs again when their files are gone. Never touches a song an artist uploaded."""
    done = 0
    for n, spec in enumerate(ARTISTS):
        songs = {(title, song): (bpm, pos) for title, _, _, _, tracks in spec["releases"]
                 for pos, (song, bpm, *_) in enumerate(tracks)}
        async with AsyncSessionLocal() as db:
            rows = (await db.execute(select(MusicTrack.title, MusicTrack.audio_key, MusicRelease.title)
                                     .join(MusicRelease, MusicRelease.id == MusicTrack.release_id)
                                     .join(MusicArtist, MusicArtist.id == MusicTrack.artist_id)
                                     .where(MusicArtist.slug == spec["slug"]))).all()
        for song, key, release in rows:
            bpm, pos = songs.get((release, song), (None, None))
            if bpm is None or not (key or "").endswith(f"/demo-{pos}.mp3") or not gone(key):
                continue
            with tempfile.TemporaryDirectory() as tmp:
                f = Path(tmp) / "song.mp3"
                if await asyncio.to_thread(_audio, f, _demo_root(n, pos), bpm, _demo_seconds(n, pos)):
                    await asyncio.to_thread(store, f, key)
                    done += 1
    return done


def _demo_seconds(n: int, pos: int) -> int:
    return 45 + (pos * 13 + n * 7) % 50


def _demo_root(n: int, pos: int) -> float:
    return 196.0 * 2 ** (((n * 5 + pos * 2) % 12) / 12)


async def _demo_banners(store, gone=lambda key: False) -> int:
    """Put the owner's Greenhouse BK media on the demo artists: <slug>.mp4/.jpg behind the header and
    <slug>-thumb.jpg as the artist photo. Only replaces empty or demo media, never what a real artist set."""
    if not DEMO_MEDIA.is_dir():
        return 0
    done = 0
    for spec in ARTISTS:
        slug = spec["slug"]
        banner = next((f for f in (DEMO_MEDIA / f"{slug}.mp4", DEMO_MEDIA / f"{slug}.jpg") if f.is_file()), None)
        thumb = DEMO_MEDIA / f"{slug}-thumb.jpg"
        async with AsyncSessionLocal() as db:
            a = (await db.execute(select(MusicArtist).where(MusicArtist.slug == slug))).scalar_one_or_none()
            if not a:
                continue
            changed = False
            if banner and (not a.banner_key or "banner-demo" in a.banner_key):
                tag = hashlib.sha1(banner.read_bytes()).hexdigest()[:8]
                if not (a.banner_key or "").endswith(f"{tag}{banner.suffix}") or gone(a.banner_key):
                    a.banner_key = store(banner, f"music/{a.id}/banner-demo-{tag}{banner.suffix}")
                    changed = True
            if thumb.is_file() and (not a.photo_key or "photo-demo" in a.photo_key):
                tag = hashlib.sha1(thumb.read_bytes()).hexdigest()[:8]
                if not (a.photo_key or "").endswith(f"photo-demo-gh-{tag}.jpg") or gone(a.photo_key):
                    a.photo_key = store(thumb, f"music/{a.id}/photo-demo-gh-{tag}.jpg")
                    changed = True
            # Release covers: covers/<artist-slug>--<release-title-slug>.jpg
            for rel in (await db.execute(select(MusicRelease).where(MusicRelease.artist_id == a.id))).scalars().all():
                cover = DEMO_COVERS / f"{slug}--{re.sub(r'[^a-z0-9]+', '-', rel.title.lower()).strip('-')}.jpg"
                if not cover.is_file() or (rel.artwork_key and "artwork-demo" not in rel.artwork_key):
                    continue
                tag = hashlib.sha1(cover.read_bytes()).hexdigest()[:8]
                if not (rel.artwork_key or "").endswith(f"artwork-demo-gh-{tag}.jpg") or gone(rel.artwork_key):
                    rel.artwork_key = store(cover, f"music/{a.id}/{rel.id}/artwork-demo-gh-{tag}.jpg")
                    changed = True
            if changed:
                await db.commit()
                done += 1
    return done


async def _refresh_demo_art(store) -> int:
    """Redraw older demo artwork as ring sleeves and drop the demo banners so the drawn concert scene shows instead."""
    done = 0
    for n, spec in enumerate(ARTISTS):
        async with AsyncSessionLocal() as db:
            a = (await db.execute(select(MusicArtist).where(MusicArtist.slug == spec["slug"]))).scalar_one_or_none()
            if not a or not a.photo_key or not a.photo_key.endswith("photo-demo.jpg"):
                continue  # not ours, already redrawn, or the artist replaced it with a real photo
            c0, c1 = spec["colors"]
            with tempfile.TemporaryDirectory() as tmp:
                tmp = Path(tmp)
                if _art(tmp / "p.jpg", c0, c1, n, rings=c1):
                    a.photo_key = store(tmp / "p.jpg", f"music/{a.id}/photo-demo-{DEMO_ART_V}.jpg")
                if a.banner_key and a.banner_key.endswith("banner-demo.jpg"):
                    a.banner_key = None
                order = {r[0]: i for i, r in enumerate(spec["releases"])}
                for rel in (await db.execute(select(MusicRelease).where(MusicRelease.artist_id == a.id))).scalars().all():
                    r_i = order.get(rel.title, 0)
                    if rel.artwork_key and rel.artwork_key.endswith("artwork-demo.jpg") and _art(tmp / "a.jpg", c0, c1, n + r_i + 1, rings=c1):
                        rel.artwork_key = store(tmp / "a.jpg", f"music/{a.id}/{rel.id}/artwork-demo-{DEMO_ART_V}.jpg")
            await db.commit()
            done += 1
    return done


def seed_wanted() -> bool:
    if os.getenv("SEED_MUSIC_DEMO", "").lower() in ("0", "false", "no"):
        return False
    return str(engine.url).startswith("sqlite") or os.getenv("SEED_DEMO", "").lower() in ("1", "true", "yes")


async def seed_music_demo() -> None:
    """Background task: never blocks startup, never raises."""
    from app.media_check import rescue
    try:
        await rescue()  # files still in the local folder go to B2 before the demo ones are made again
    except Exception as e:
        logger.warning("media.rescue_failed", error=f"{type(e).__name__}: {e}")
    try:
        await _seed()
    except Exception as e:  # a demo must never take the site down
        logger.warning("bazzy_music.demo_seed_failed", error=f"{type(e).__name__}: {e}")
    try:
        ready = await _demo_sync_ready()
        if ready:
            logger.info("bazzy_music.demo_sync_ready", songs=ready)
    except Exception as e:
        logger.warning("bazzy_music.demo_sync_ready_failed", error=f"{type(e).__name__}: {e}")


async def _demo_sync_ready() -> int:
    """Every demo artist's songs open for sync, with both instant licenses on: the master owned by the release's label (or the artist), with the
    artist's account approving, and an @demo.bazzy.tv email on each publisher. Only touches demo artists (their
    account is @demo.bazzy.tv), fills in only what's missing, and runs on every start (nothing to do the 2nd time)."""
    from sqlalchemy.orm.attributes import flag_modified
    from app.api.routes.music import rebuild_publishing_sheet, sync_missing
    done = 0
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(
            select(MusicTrack, MusicArtist, MusicRelease)
            .join(MusicArtist, MusicArtist.id == MusicTrack.artist_id)
            .join(MusicRelease, MusicRelease.id == MusicTrack.release_id)
            .join(User, User.id == MusicArtist.user_id)
            .where(User.email.like(f"%@{DEMO_DOMAIN}"))
        )).all()
        for t, a, rel in rows:
            if not (t.instant or {}).get("direct"):   # demo songs offer both instant licenses, royalty-free
                t.instant = {"tiers": ["campaign", "indie_film"], "by": a.user_id, "at": datetime.now(timezone.utc).isoformat(),
                             "direct": True}
                flag_modified(t, "instant")
            if not sync_missing(t):
                continue
            if not (t.master or {}).get("owner"):
                t.master = {"owner": rel.label or a.name, "email": None, "percent": 50}
                flag_modified(t, "master")
            if not t.isrc:
                t.isrc = f"ZZBZY27{int(hashlib.sha1(t.id.encode()).hexdigest(), 16) % 100000:05d}"
            pub = [dict(p) for p in (t.publishing or [])]
            if not pub or round(sum(float(p.get("percent") or 0) for p in pub), 2) != 100:
                pub = [{"publisher": a.name, "company": f"{a.name} Publishing", "pro": "BMI", "percent": 100}]
            for p in pub:
                if not p.get("email"):
                    p["email"] = _e(p.get("publisher") or a.name)
            t.publishing = pub
            flag_modified(t, "publishing")
            await rebuild_publishing_sheet(db, t, a.user_id)   # publishers get paid first, as on any song
            done += 1
        await db.commit()
    return done


async def _seed() -> None:
    if not seed_wanted():
        return
    from app.api.routes.music import _store  # B2 when configured, otherwise the local music folder
    added = 0
    for n, spec in enumerate(ARTISTS):
        async with AsyncSessionLocal() as db:
            if not str(engine.url).startswith("sqlite"):
                await db.execute(text("SELECT pg_advisory_xact_lock(4242003)"))
            if (await db.execute(select(MusicArtist.id).where(MusicArtist.slug == spec["slug"]))).first():
                continue
            email = f"{spec['slug']}@{DEMO_DOMAIN}"
            user = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
            if not user:
                user = User(id=str(uuid.uuid4()), email=email, hashed_password=hash_password(uuid.uuid4().hex),
                            display_name=spec["name"], role=UserRole.VIEWER, is_active=True, is_verified=True)
                db.add(user)
                await db.flush()
            c0, c1 = spec["colors"]
            a = MusicArtist(user_id=user.id, name=spec["name"], slug=spec["slug"], tagline=spec["tagline"],
                            bio=f"{spec['bio']}\n\n{DEMO_NOTE}", hometown=spec["hometown"], genres=spec["genres"],
                            socials={"website": f"https://music.bazzy.tv/a/{spec['slug']}"},
                            representation=[{"role": r, "name": nm, "company": co, "email": _e(nm), "phone": "555-01" + str(10 + i),
                                             "territory": terr} for i, (r, nm, co, terr) in enumerate(spec["team"])],
                            is_published=True)
            db.add(a)
            await db.flush()

            with tempfile.TemporaryDirectory() as tmp:
                tmp = Path(tmp)
                if _art(tmp / "photo.jpg", c0, c1, n, rings=c1):
                    a.photo_key = _store(tmp / "photo.jpg", f"music/{a.id}/photo-demo-{DEMO_ART_V}.jpg")
                # no banner: the artist page draws a concert scene behind the header instead

                for r_i, (title, kind, date, label, songs) in enumerate(spec["releases"]):
                    rel = MusicRelease(artist_id=a.id, title=title, kind=kind, release_date=date, label=label, status="published",
                                       description=f"Recorded at Greenhouse BK. {DEMO_NOTE}", source="demo",
                                       upc="0" + str(int(hashlib.sha1(title.encode()).hexdigest(), 16))[:11])
                    db.add(rel)
                    await db.flush()
                    if _art(tmp / "art.jpg", c0, c1, n + r_i + 1, rings=c1):
                        rel.artwork_key = _store(tmp / "art.jpg", f"music/{a.id}/{rel.id}/artwork-demo-{DEMO_ART_V}.jpg")

                    for pos, (song, bpm, writers, producer, extras) in enumerate(songs):
                        year = date[:4]
                        eng = ENGINEERS[(n + pos) % len(ENGINEERS)]
                        mixer = MIXERS[(n + pos) % len(MIXERS)]
                        master = MASTERING[(n + pos) % len(MASTERING)]
                        assistant = ASSISTANTS[(n + pos) % len(ASSISTANTS)]
                        manager = next(nm for role, nm, _, _ in spec["team"] if role == "Management")
                        credits = [{"name": spec["name"], "role": "Primary artist"}]
                        credits += [{"name": nm, "role": role} for nm, role in spec["members"]]
                        credits += [{"name": nm, "role": role} for role, nm in extras]
                        credits += [{"name": producer, "role": "Producer"}, {"name": eng, "role": "Recording engineer"},
                                    {"name": mixer, "role": "Mix engineer"}, {"name": master, "role": "Mastering engineer"},
                                    {"name": assistant, "role": "Assistant engineer"}, {"name": "Greenhouse BK", "role": "Recording studio"}]
                        credits += [{"name": w, "role": "Songwriter"} for w, _, _ in writers]
                        share = round(100 / len(writers), 2)
                        publishing = [{"publisher": w, "company": co, "pro": pro, "ipi": _ipi(w),
                                       "percent": share if i else round(100 - share * (len(writers) - 1), 2)}
                                      for i, (w, pro, co) in enumerate(writers)]
                        t = MusicTrack(release_id=rel.id, artist_id=a.id, position=pos, title=song, duration_sec=None,
                                       isrc=f"ZZBZY26{(n * 100 + r_i * 10 + pos):05d}", iswc=_iswc(song + spec["slug"]),
                                       p_line=f"{year} {spec['name']}", c_line=f"{year} " + ", ".join(sorted({co for _, _, co in writers})),
                                       credits=credits, publishing=publishing)
                        seconds, root = _demo_seconds(n, pos), _demo_root(n, pos)
                        if _audio(tmp / "song.mp3", root, bpm, seconds):
                            t.audio_key = _store(tmp / "song.mp3", f"music/{a.id}/{rel.id}/demo-{pos}.mp3")
                            t.audio_type, t.duration_sec = "audio/mpeg", seconds
                        db.add(t)
                        await db.flush()

                        # The split (SPLIT_BP): band 35%, songwriters 15%, producer 12%, recording 5%, mix 6%,
                        # mastering 3% and assistant 2% engineers, Greenhouse BK 7%, the manager 10%, guest players 5%
                        # (to the band when there are none). Someone with two jobs gets one line with both. Exactly 100%.
                        people: dict[str, list] = {}

                        def give(nm: str, role: str, bp: int, email: str | None = None):
                            row = people.setdefault(nm, [email or _e(nm), [], 0])
                            if role not in row[1]:
                                row[1].append(role)
                            row[2] += bp

                        def pool(names: list[str], role: str, bp: int):
                            for i, nm in enumerate(names):
                                give(nm, role, bp // len(names) + (bp % len(names) if i == 0 else 0))

                        band = list(dict.fromkeys(nm for nm, _ in spec["members"]))
                        guests = list(dict.fromkeys(nm for _, nm in extras))
                        pool(band, "band", SPLIT_BP["band"] + (0 if guests else SPLIT_BP["guest"]))
                        pool([w for w, _, _ in writers], "songwriter", SPLIT_BP["songwriter"])
                        give(producer, "producer", SPLIT_BP["producer"])
                        give(eng, "recording engineer", SPLIT_BP["recording engineer"])
                        give(mixer, "mix engineer", SPLIT_BP["mix engineer"])
                        give(master, "mastering engineer", SPLIT_BP["mastering engineer"])
                        give(assistant, "assistant engineer", SPLIT_BP["assistant engineer"])
                        give(STUDIO[0], "studio", SPLIT_BP["studio"], STUDIO[1])
                        give(manager, "manager", SPLIT_BP["manager"])
                        if guests:
                            pool(guests, "guest", SPLIT_BP["guest"])
                        assert sum(bp for _, _, bp in people.values()) == 10000 and len(people) >= 10, (song, len(people))
                        sheet = SplitSheet(owner_id=user.id, name=song, app="music", source_ref=t.id)
                        sheet.shares = [SplitShare(position=i, email=em, name=nm, role=", ".join(roles)[:60], bp=bp)
                                        for i, (nm, (em, roles, bp)) in enumerate(people.items())]
                        db.add(sheet)

                    for outlet, excerpt, rating in spec["reviews"]:
                        if r_i == 0:
                            db.add(MusicReview(artist_id=a.id, release_id=rel.id, outlet=outlet, excerpt=excerpt, rating=rating,
                                               headline=f"{title}: sample review", published_on=date, author="Demo writer"))
            await db.commit()
            added += 1
        await asyncio.sleep(0)
    if added:
        logger.info("bazzy_music.demo_seeded", artists=added)
    members = await _demo_members()
    if members:
        logger.info("bazzy_music.demo_members", **members)
    redrawn = await _refresh_demo_art(_store)
    if redrawn:
        logger.info("bazzy_music.demo_art_redrawn", artists=redrawn)
    from app.media_check import gone_check
    gone = await gone_check()
    banners = await _demo_banners(_store, gone)
    if banners:
        logger.info("bazzy_music.demo_banners", artists=banners)
    songs = await _demo_songs(_store, gone)
    if songs:
        logger.info("bazzy_music.demo_songs_restored", songs=songs)


# ── Demo members: everyone in the demo credits can be messaged or hired ─────────────────────────────────
# Each invented player, producer, engineer and writer gets a Bazzy account (email @demo.bazzy.tv, password
# bazzydemo, so you can sign in as them and see their inbox) and their credits link to it. Messages to them
# are never emailed; they wait in the Bazzy inbox. A mix of settings shows every case:
#   • most take private messages, 10 new ones a day;
#   • the in-demand producers and mastering engineers take 3 a day (try messaging one from two accounts);
#   • a few show their email, and a few take no messages at all.
# Plus a sample work inquiry with a reply in demo@bazzy.tv's inbox.

DEMO_MEMBER_PASSWORD = "bazzydemo"
SHOW_EMAIL = {"Nia Broussard", "Tess Marlow", "Kai Morales"}
NO_CONTACT = {"Imogen Price", "Remy Guidry"}


async def _demo_members() -> dict:
    from sqlalchemy.orm.attributes import flag_modified
    from app.models.models import MusicMessage
    async with AsyncSessionLocal() as db:
        if not str(engine.url).startswith("sqlite"):
            await db.execute(text("SELECT pg_advisory_xact_lock(4242004)"))
        artists = (await db.execute(select(MusicArtist).where(MusicArtist.slug.in_([a["slug"] for a in ARTISTS])))).scalars().all()
        if not artists:
            return {}
        band_names = {a.name for a in artists} | {STUDIO[0]}
        tracks = (await db.execute(select(MusicTrack).where(MusicTrack.artist_id.in_([a.id for a in artists])))).scalars().all()
        roles: dict[str, set[str]] = {}
        for t in tracks:
            for c in t.credits or []:
                if c.get("name") and c["name"] not in band_names and c.get("role") != "Primary artist":
                    roles.setdefault(c["name"], set()).add(c.get("role", ""))
        emails = {nm: _e(nm) for nm in roles}
        have = {u.email: u for u in (await db.execute(select(User).where(User.email.in_(list(emails.values()))))).scalars().all()}
        created, pw = 0, hash_password(DEMO_MEMBER_PASSWORD)   # one hash for all: bcrypt is slow on purpose
        for nm, em in emails.items():
            if em in have:
                continue
            busy = any(r in ("Producer", "Mastering engineer") for r in roles[nm])
            u = User(id=str(uuid.uuid4()), email=em, hashed_password=pw,
                     display_name=nm.replace("'", "’"), role=UserRole.VIEWER, is_active=True, is_verified=True,
                     contact_pref="none" if nm in NO_CONTACT else "email" if nm in SHOW_EMAIL else "message",
                     contact_daily_limit=3 if busy else 10)
            db.add(u)
            have[em] = u
            created += 1
        await db.flush()
        linked = 0
        for t in tracks:
            changed, out = False, []
            for c in t.credits or []:
                c = dict(c)
                u = have.get(emails.get(c.get("name", ""), ""))
                if u and c.get("user_id") != u.id:
                    c["email"], c["user_id"] = u.email, u.id
                    changed = True
                    linked += 1
                out.append(c)
            if changed:
                t.credits = out
                flag_modified(t, "credits")

        # A sample work inquiry, answered, in the demo viewer's inbox
        viewer = (await db.execute(select(User).where(User.email == "demo@bazzy.tv"))).scalar_one_or_none()
        producer_name = next((nm for nm, r in sorted(roles.items()) if "Producer" in r and nm not in NO_CONTACT), None)
        p = have.get(emails.get(producer_name or "", ""))
        sample = 0
        if viewer and p:
            exists = (await db.execute(select(MusicMessage.id).where(
                MusicMessage.sender_id == viewer.id, MusicMessage.recipient_id == p.id).limit(1))).first()
            if not exists:
                t = next((t for t in tracks if any(c.get("user_id") == p.id for c in t.credits or [])), None)
                from datetime import datetime, timedelta, timezone
                now = datetime.now(timezone.utc)
                ask = MusicMessage(id=str(uuid.uuid4()), sender_id=viewer.id, recipient_id=p.id, track_id=t.id if t else None,
                                   created_at=now - timedelta(hours=3),
                                   kind="hire", subject="Producer for a four-song EP?",
                                   text="Loved your work on this one. I'm making a four-song EP in Brooklyn this spring. "
                                        "Are you taking on projects? Happy to talk budget and dates.")
                db.add(ask)
                await db.flush()
                db.add(MusicMessage(id=str(uuid.uuid4()), sender_id=p.id, recipient_id=viewer.id, track_id=ask.track_id,
                                    created_at=now - timedelta(hours=1),
                                    reply_to_id=ask.id, kind="hire", subject=ask.subject,
                                    text="Thanks for reaching out! I have time in April. Send me two or three demos and "
                                         "your dates and I'll put together a quote. (Demo reply: invented for the preview.)"))
                sample = 1
        await db.commit()
        return {"created": created, "linked": linked, "sample_conversations": sample} if (created or linked or sample) else {}
