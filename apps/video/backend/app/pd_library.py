"""Bazzy TV — public-domain classics importer.

Finds each film below on the Internet Archive, downloads the best copy to the Mac mini, adds it to the
Bazzy TV library under the Bazzy Classics account and queues it for transcoding to B2 (HLS), like any
filmmaker upload. Run it through deploy/mac-mini/import-classics.sh, which calls:

    python -m app.pd_library                 # preview: shows the copy it would take for each film
    python -m app.pd_library --go            # download + add the next 5 films (--limit N to change)
    python -m app.pd_library --publish       # put imported films that finished processing live
    python -m app.pd_library --status        # what's been imported and where each one is

    python -m app.pd_library --remove "Title"  # take an imported film out (DB + B2) so it can be redone
    python -m app.pd_library --retry           # restart films whose conversion stopped or failed
    python -m app.pd_library --rehost          # preview: demo films still streaming from archive.org
    python -m app.pd_library --rehost --go     # copy them onto B2 (they stay live while converting)
    python -m app.pd_library --export-classics F / --import-classics F   # carry the imported films across a
                                                 database swap (docs/MOVE-TO-AI-MINI.md)

Options: --include-medium (adds titles whose public-domain status is likely but not certain),
--rent N (charge N credits to rent instead of free), --pick "Title=archive-identifier" (use a specific
Internet Archive item for a film; repeatable), --only "Title" (just that film; repeatable).

Every film here is public domain in the United States only, so each is tagged "us-only" and plays
only to US viewers (see api/routes/stream.py). Titles published in 1931 unlock on Jan 1, 2027.
"""
import argparse
import asyncio
import fcntl
import hashlib
import json
import re
import secrets
import shutil
import sys
import time
import uuid
from datetime import date, datetime, timezone
from pathlib import Path
from urllib.parse import quote

import httpx
from sqlalchemy import select

from app.core.config import settings
from app.core.security import hash_password
from app.db.database import AsyncSessionLocal
from app.models.models import (
    ContentCategory, ContentStatus, FilmmakerProfile, Title, User, UserRole,
)

IA_SEARCH = "https://archive.org/advancedsearch.php"
IA_META = "https://archive.org/metadata"
IA_DL = "https://archive.org/download"
IA_IMG = "https://archive.org/services/img"
HOUSE_EMAIL = "classics@bazzy.tv"
TAG = "pd-import"
JAN_2027 = date(2027, 1, 1)
MAX_BYTES = 8 * 1024 ** 3
VIDEO_EXT = (".mp4", ".m4v", ".mkv", ".mov", ".avi", ".mpeg", ".mpg", ".ogv", ".webm")
BAD_WORDS = ("trailer", "colorized", "colourized", "clip", "excerpt", "scene from", "preview", "remix",
             "mst3k", "rifftrax", "commentary", "reaction")

C, D, H, R = "classics", "documentary", "horror", "romance"
# (title, year, minutes, category, director, confidence, synopsis)
FILMS = [
    # ── Famous directors ────────────────────────────────────────────────────
    ("Meet John Doe", 1941, 122, C, "Frank Capra", "high",
     "A columnist invents a man who will jump off city hall in protest, then hires a drifter to play him. "
     "Gary Cooper and Barbara Stanwyck in Capra's populist classic."),
    ("The Strong Man", 1926, 75, C, "Frank Capra", "high",
     "A Belgian war veteran tours America with a circus strongman, searching for his pen pal. Harry Langdon's best."),
    ("Long Pants", 1927, 61, C, "Frank Capra", "high",
     "A sheltered small-town boy finally gets long pants and falls for a big-city femme fatale. Harry Langdon."),
    ("The Matinee Idol", 1928, 56, C, "Frank Capra", "high",
     "A Broadway star hides out in a corny touring troupe and falls for its leading lady."),
    ("Submarine", 1928, 93, C, "Frank Capra", "high",
     "Two Navy buddies split over a woman, until one is trapped on the sea floor."),
    ("Flight", 1929, 110, C, "Frank Capra", "high",
     "Marine pilots fly into Nicaragua in Capra's early talkie, with remarkable aerial photography."),
    ("The Younger Generation", 1929, 75, C, "Frank Capra", "high",
     "A Lower East Side son gets rich uptown and leaves his family behind. Part silent, part talkie."),
    ("Ladies of Leisure", 1930, 99, C, "Frank Capra", "high",
     "A painter hires a party girl as his model, and both get more than they bargained for. Barbara Stanwyck."),
    ("Rain or Shine", 1930, 87, C, "Frank Capra", "high",
     "A fast-talking ringmaster tries to save a bankrupt circus. Joe Cook's vaudeville routines on film."),
    ("Dirigible", 1931, 100, C, "Frank Capra", "high",
     "Navy airship crews race to the South Pole. Big 1931 adventure. Public domain from Jan 1, 2027."),
    ("Platinum Blonde", 1931, 90, C, "Frank Capra", "high",
     "A wisecracking reporter marries an heiress and hates every minute of high society. Jean Harlow."),
    ("The Miracle Woman", 1931, 90, C, "Frank Capra", "high",
     "A preacher's daughter turns fake evangelist, until a blind listener believes in her. Barbara Stanwyck."),
    ("The Big Parade", 1925, 151, C, "King Vidor", "high",
     "A rich idler enlists for World War I, finds love in France and then the front. One of the great silents."),
    ("The Crowd", 1928, 98, C, "King Vidor", "high",
     "An ordinary man comes to New York sure he'll be somebody, and the city swallows him. Vidor's masterpiece."),
    ("Show People", 1928, 83, C, "King Vidor", "high",
     "A Georgia girl goes to Hollywood to be a dramatic star and becomes a slapstick queen. Marion Davies."),
    ("The Patsy", 1928, 78, C, "King Vidor", "high",
     "The overlooked younger sister fakes a personality to win her sister's beau. Marion Davies."),
    ("Hallelujah", 1929, 109, C, "King Vidor", "high",
     "A sharecropper falls from grace and turns preacher, in one of the first all-Black-cast musicals, "
     "full of spirituals, blues and work songs."),
    ("Billy the Kid", 1930, 98, C, "King Vidor", "high",
     "The outlaw's story, shot in early widescreen in the real New Mexico landscape."),
    ("Not So Dumb", 1930, 76, C, "King Vidor", "high",
     "A scatterbrained hostess throws a party for her fiance's boss and everything goes wrong. Marion Davies."),
    ("Street Scene", 1931, 80, C, "King Vidor", "high",
     "One hot day on one New York tenement block, from Elmer Rice's play."),
    ("The Champ", 1931, 87, C, "King Vidor", "high",
     "A washed-up boxer and his devoted son in Tijuana. Wallace Beery won the Oscar."),
    ("Our Daily Bread", 1934, 74, C, "King Vidor", "medium",
     "Depression couple John and Mary Sims start a farm co-op with other jobless families."),
    ("Bird of Paradise", 1932, 80, C, "King Vidor", "medium",
     "A sailor falls for an island woman in Vidor's lush South Seas romance."),
    ("The General", 1926, 79, C, "Buster Keaton", "high",
     "A Confederate engineer chases his stolen locomotive across enemy lines. Keaton's greatest stunt film."),
    ("All Quiet on the Western Front", 1930, 152, C, "Lewis Milestone", "high",
     "German schoolboys march off to World War I. Best Picture winner."),
    ("Morocco", 1930, 92, R, "Josef von Sternberg", "high",
     "A cabaret singer and a Foreign Legionnaire in North Africa. Marlene Dietrich and Gary Cooper."),
    ("City Lights", 1931, 87, C, "Charlie Chaplin", "high",
     "The Tramp falls for a blind flower girl. Public domain from Jan 1, 2027."),
    ("Dr. Jekyll and Mr. Hyde", 1931, 98, H, "Rouben Mamoulian", "high",
     "Fredric March's Oscar-winning double role in the boldest pre-Code horror film."),
    ("The Man with the Golden Arm", 1955, 119, C, "Otto Preminger", "medium",
     "A card dealer back from rehab wants to be a jazz drummer. Frank Sinatra, Elmer Bernstein's jazz score."),
    # ── Music films and documentaries ───────────────────────────────────────
    ("Berlin: Symphony of a Metropolis", 1927, 65, D, "Walter Ruttmann", "high",
     "A day in the life of 1920s Berlin, cut like a piece of music. Silent."),
    ("The Battle of Midway", 1942, 18, D, "John Ford", "high",
     "John Ford filmed the battle himself, under fire. Oscar winner, made for the US Navy."),
    ("The Memphis Belle", 1944, 41, D, "William Wyler", "high",
     "William Wyler flew with a B-17 crew on their last mission over Germany. In color."),
    ("Let There Be Light", 1946, 58, D, "John Huston", "high",
     "John Huston's Army film on soldiers treated for combat trauma, kept from the public for decades."),
    ("Prelude to War", 1942, 52, D, "Frank Capra", "high", "Why We Fight, part 1: how the war began."),
    ("The Nazis Strike", 1943, 41, D, "Frank Capra", "high", "Why We Fight, part 2."),
    ("Divide and Conquer", 1943, 58, D, "Frank Capra", "high", "Why We Fight, part 3: the fall of France."),
    ("The Battle of Britain", 1943, 54, D, "Frank Capra", "high", "Why We Fight, part 4."),
    ("The Battle of Russia", 1943, 83, D, "Frank Capra", "high", "Why We Fight, part 5."),
    ("The Battle of China", 1944, 65, D, "Frank Capra", "high", "Why We Fight, part 6."),
    ("War Comes to America", 1945, 67, D, "Frank Capra", "high", "Why We Fight, part 7."),
    ("The Negro Soldier", 1944, 40, D, "Stuart Heisler", "high",
     "Army film on Black Americans' service, produced by Frank Capra's unit."),
    ("The River", 1938, 31, D, "Pare Lorentz", "medium",
     "The Mississippi from source to Gulf, with Virgil Thomson's score."),
    # ── Horror ──────────────────────────────────────────────────────────────
    ("White Zombie", 1932, 69, H, "Victor Halperin", "high",
     "Bela Lugosi runs a sugar mill worked by the living dead in Haiti. The first zombie feature."),
    ("The Most Dangerous Game", 1932, 63, H, "Ernest B. Schoedsack", "high",
     "Shipwrecked on an island, a big-game hunter becomes the prey. Made by the King Kong team."),
    ("The Devil Bat", 1940, 68, H, "Jean Yarbrough", "high",
     "A cosmetics chemist breeds giant bats trained to kill anyone wearing his aftershave. Bela Lugosi."),
    ("Invisible Ghost", 1941, 64, H, "Joseph H. Lewis", "high",
     "A gentle widower commits murders he can't remember. Bela Lugosi."),
    ("The Corpse Vanishes", 1942, 64, H, "Wallace Fox", "high",
     "Brides drop dead at the altar and their bodies disappear. Bela Lugosi."),
    ("The Ape Man", 1943, 64, H, "William Beaudine", "high",
     "A scientist turns half ape and needs human spinal fluid to change back. Bela Lugosi at his campiest."),
    ("House on Haunted Hill", 1959, 75, H, "William Castle", "high",
     "A millionaire pays five guests to survive one night in a murder house. Vincent Price."),
    ("A Bucket of Blood", 1959, 66, H, "Roger Corman", "high",
     "A busboy at a beatnik jazz cafe becomes a celebrated sculptor. Don't ask what's inside the clay."),
    ("Dementia 13", 1963, 75, H, "Francis Ford Coppola", "high",
     "An heiress-in-law, an Irish castle, a drowned sister and an axe. Coppola's first feature."),
    ("The Terror", 1963, 81, H, "Roger Corman", "high",
     "A lost French officer follows a ghostly woman to a baron's castle. Boris Karloff, young Jack Nicholson."),
    ("The Vampire Bat", 1933, 63, H, "Frank R. Strayer", "medium",
     "A village blames vampires for its bloodless corpses. Lionel Atwill, Fay Wray."),
    ("Revolt of the Zombies", 1936, 65, H, "Victor Halperin", "medium",
     "An expedition finds the secret of zombie soldiers in Cambodia."),
    ("The Ape", 1940, 62, H, "William Nigh", "medium",
     "A doctor hunts for a cure, and an escaped circus ape helps him get it. Boris Karloff."),
    ("Bowery at Midnight", 1942, 61, H, "Wallace Fox", "medium",
     "A professor runs a Bowery soup kitchen as a front for murder. Bela Lugosi."),
    ("Dead Men Walk", 1943, 64, H, "Sam Newfield", "medium", "Twin brothers, one of them a vampire. George Zucco."),
    ("Voodoo Man", 1944, 62, H, "William Beaudine", "medium",
     "Lugosi kidnaps young women to revive his wife. With John Carradine."),
    ("Bluebeard", 1944, 72, H, "Edgar G. Ulmer", "medium", "A Paris puppeteer strangles his models. John Carradine."),
    ("Strangler of the Swamp", 1946, 59, H, "Frank Wisbar", "medium",
     "A wrongly hanged ferryman haunts the swamp crossing."),
    ("Dementia", 1955, 56, H, "John Parker", "medium",
     "A young woman's night in a nightmare city, told with no dialogue, carried by jazz. Shorty Rogers on screen."),
    ("I Bury the Living", 1958, 77, H, "Albert Band", "medium",
     "Every plot a cemetery manager marks on his map, the owner dies."),
    ("The Screaming Skull", 1958, 68, H, "Alex Nicol", "medium", "A new bride, a dead first wife, and a skull that won't stay put."),
    ("The Bat", 1959, 80, H, "Crane Wilbur", "medium", "A mystery writer's rented house hides a killer and a fortune. Vincent Price."),
    ("The Wasp Woman", 1959, 61, H, "Roger Corman", "medium", "A cosmetics boss tries wasp-jelly youth serum."),
    ("Attack of the Giant Leeches", 1959, 62, H, "Bernard L. Kowalski", "medium",
     "Something in the swamp drags people down to its cave."),
    ("The Killer Shrews", 1959, 69, H, "Ray Kellogg", "medium", "A hurricane strands visitors on an island of giant shrews."),
    # ── More horror (Dec 2026): silent landmarks (published before 1929) and films whose copyright lapsed ──
    ("Nosferatu", 1922, 94, H, "F. W. Murnau", "high",
     "Count Orlok leaves the Carpathians for a plague ship and a German port town. The first great vampire film."),
    ("The Cabinet of Dr. Caligari", 1920, 76, H, "Robert Wiene", "high",
     "A carnival hypnotist and his sleepwalker, and a string of murders, in painted, crooked sets. Expressionism's touchstone."),
    ("The Golem", 1920, 85, H, "Paul Wegener and Carl Boese", "high",
     "A rabbi in Prague's ghetto brings a clay giant to life to protect his people, and loses control of it."),
    ("The Phantom of the Opera", 1925, 93, H, "Rupert Julian", "high",
     "Lon Chaney as the masked genius haunting the Paris Opera, and the unmasking that made audiences faint."),
    ("The Hunchback of Notre Dame", 1923, 100, H, "Wallace Worsley", "high",
     "Lon Chaney's Quasimodo, bell-ringer of Notre Dame, in Universal's first great monster spectacle."),
    ("The Last Man on Earth", 1964, 86, H, "Ubaldo Ragona and Sidney Salkow", "high",
     "Vincent Price, the lone survivor of a plague that turns the dead into vampires. The film behind Night of the Living Dead."),
    ("The Brain That Wouldn't Die", 1962, 82, H, "Joseph Green", "high",
     "A surgeon keeps his fiancée's head alive in a tray while he hunts for a new body. Pure drive-in."),
    ("Plan 9 from Outer Space", 1957, 79, H, "Ed Wood", "medium",
     "Aliens raise the dead to stop humanity's doomsday weapon. Bela Lugosi's last appearance."),
    ("Horror Express", 1972, 88, H, "Eugenio Martín", "medium",
     "Christopher Lee and Peter Cushing on the Trans-Siberian Express with a thawed monster aboard."),
    ("Indestructible Man", 1956, 70, H, "Jack Pollexfen", "medium",
     "Lon Chaney Jr. as an executed killer brought back, bulletproof, for revenge on the men who double-crossed him."),
    ("The Hideous Sun Demon", 1958, 74, H, "Robert Clarke", "medium",
     "A scientist exposed to radiation turns into a lizard-man in sunlight."),
    ("Beast from Haunted Cave", 1959, 75, H, "Monte Hellman", "medium",
     "Gold robbers hiding in a ski lodge wake something living in the mine."),
    ("Creature from the Haunted Sea", 1961, 63, H, "Roger Corman", "medium",
     "Gangsters smuggling Cuban gold blame their murders on a sea monster, until the monster turns out to be real."),
    ("Night Tide", 1961, 84, H, "Curtis Harrington", "medium",
     "A young sailor (Dennis Hopper) falls for a carnival 'mermaid' who may be the real thing."),

    # ── Romance ─────────────────────────────────────────────────────────────
    ("Sunrise: A Song of Two Humans", 1927, 94, R, "F. W. Murnau", "high",
     "A farmer, tempted by a woman from the city, falls back in love with his wife over one day in the city. "
     "Murnau's silent masterpiece won the first Oscar for Unique and Artistic Production."),
    ("7th Heaven", 1927, 110, R, "Frank Borzage", "high",
     "A Paris sewer worker takes in a mistreated girl, and love blooms in his seventh-floor garret until the war comes. "
     "Janet Gaynor won the first Best Actress Oscar."),
    ("Lonesome", 1928, 69, R, "Paul Fejos", "high",
     "Two lonely New York workers meet at Coney Island on the Fourth of July, then lose each other in the crowd."),
    ("Jane Eyre", 1934, 70, R, "Christy Cabanne", "medium",
     "Virginia Bruce as the governess and Colin Clive as Rochester in Charlotte Brontë's gothic romance."),
    ("My Man Godfrey", 1936, 94, R, "Gregory La Cava", "high",
     "A scatterbrained heiress (Carole Lombard) hires a 'forgotten man' (William Powell) as the family butler. "
     "Six Oscar nominations."),
    ("Nothing Sacred", 1937, 77, R, "William A. Wellman", "high",
     "A newspaper turns a small-town woman (Carole Lombard) dying of radium poisoning into a national sensation, "
     "except she isn't dying. Fredric March co-stars, in Technicolor."),
    ("Love Affair", 1939, 88, R, "Leo McCarey", "high",
     "Two strangers fall in love on an ocean liner and agree to meet atop the Empire State Building in six months. "
     "Irene Dunne and Charles Boyer in the original of An Affair to Remember."),
    ("Made for Each Other", 1939, 92, R, "John Cromwell", "high",
     "A young lawyer (James Stewart) and his bride (Carole Lombard) face money troubles, a meddling mother and a desperate night flight."),
]


# ── helpers ────────────────────────────────────────────────────────────────

def norm(s: str) -> str:
    s = s.lower().replace("&", "and")
    s = re.sub(r"^(the|a|an)\s+", "", s)
    return re.sub(r"[^a-z0-9]+", "", s)


def slugify(s: str) -> str:
    return "".join(c if c.isalnum() else "-" for c in s.lower().replace("'", "")).strip("-").replace("--", "-")


def seconds(length) -> float:
    if length is None:
        return 0.0
    s = str(length)
    if ":" in s:
        parts = [float(p) for p in s.split(":")]
        while len(parts) < 3:
            parts.insert(0, 0.0)
        return parts[0] * 3600 + parts[1] * 60 + parts[2]
    try:
        return float(s)
    except ValueError:
        return 0.0


def gb(n: int) -> str:
    return f"{n / 1024 ** 3:.1f} GB"


def is_open(year: int) -> bool:
    return year != 1931 or date.today() >= JAN_2027


def wanted(args):
    films = [f for f in FILMS if args.include_medium or f[5] == "high"]
    if args.category:
        films = [f for f in films if f[3] == args.category]
    if args.only:
        keep = {norm(t) for t in args.only}
        films = [f for f in films if norm(f[0]) in keep]
    return films


# ── Internet Archive ───────────────────────────────────────────────────────

async def search(client: httpx.AsyncClient, title: str, year: int) -> list:
    q = f'title:("{title}") AND mediatype:(movies)'
    r = await client.get(IA_SEARCH, params={
        "q": q, "fl[]": ["identifier", "title", "year", "date", "downloads", "description"],
        "rows": 40, "output": "json", "sort[]": "downloads desc"})
    r.raise_for_status()
    docs = r.json().get("response", {}).get("docs", [])
    want = norm(title)
    scored = []
    for d in docs:
        t = d.get("title") or ""
        t = t if isinstance(t, str) else " ".join(t)
        desc = d.get("description") or ""
        desc = (desc if isinstance(desc, str) else " ".join(desc)).lower()
        low = t.lower()
        if any(w in low for w in BAD_WORDS) or "colorized" in desc or "colourized" in desc:
            continue
        nt = norm(re.sub(r"\(?\b(18|19|20)\d\d\b\)?", "", t))
        if want not in nt:
            continue
        score = 0
        if nt == want:
            score += 50
        yrs = re.findall(r"\b(18\d\d|19\d\d|20\d\d)\b", f"{d.get('year', '')} {d.get('date', '')} {t}")
        if any(abs(int(y) - year) <= 1 for y in yrs):
            score += 30
        elif yrs and all(abs(int(y) - year) > 1 for y in yrs if int(y) < 1990):
            score -= 40          # a different film with the same name
        score += min(20, (d.get("downloads") or 0) // 5000)
        scored.append((score, d["identifier"]))
    scored.sort(reverse=True)
    return [i for _, i in scored[:6]]


async def best_file(client: httpx.AsyncClient, ident: str, minutes: int):
    r = await client.get(f"{IA_META}/{ident}")
    r.raise_for_status()
    meta = r.json()
    if meta.get("is_dark") or not meta.get("files"):
        return None
    m = meta.get("metadata", {})
    blob = f"{m.get('title', '')} {m.get('description', '')}".lower()
    if "colorized" in blob or "colourized" in blob:
        return None
    vids = []
    for f in meta["files"]:
        name = f.get("name", "")
        if not name.lower().endswith(VIDEO_EXT) or "512kb" in name.lower() or "trailer" in name.lower():
            continue
        size = int(f.get("size") or 0)
        if not size or size > MAX_BYTES:
            continue
        secs = seconds(f.get("length"))
        if secs and secs < minutes * 60 * 0.6:
            continue        # a clip, a reel or one part of the film
        # Prefer the uploaded original, then the biggest (best quality) copy.
        vids.append((f.get("source") == "original", size, name, secs))
    if not vids:
        return None
    vids.sort(reverse=True)
    _, size, name, secs = vids[0]
    md5 = next((f.get("md5") for f in meta["files"] if f.get("name") == name), None)
    return {"ident": ident, "name": name, "size": size, "secs": secs, "md5": md5,
            "url": f"{IA_DL}/{quote(ident)}/{quote(name)}"}


async def find(client, film, picks):
    title, year, minutes = film[0], film[1], film[2]
    idents = [picks[norm(title)]] if norm(title) in picks else await search(client, title, year)
    for ident in idents:
        try:
            got = await best_file(client, ident, minutes)
        except httpx.HTTPError:
            got = None
        if got:
            return got
    return None


def file_md5(path: Path) -> str:
    h = hashlib.md5()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(8 * 1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


async def download(client: httpx.AsyncClient, url: str, dest: Path, size: int, md5: str | None = None):
    part = dest.with_suffix(dest.suffix + ".part")
    for attempt in range(1, 5):
        have = part.stat().st_size if part.exists() else 0
        headers = {"Range": f"bytes={have}-"} if have else {}
        try:
            async with client.stream("GET", url, headers=headers, timeout=httpx.Timeout(60, read=300)) as r:
                if r.status_code == 416:
                    break
                r.raise_for_status()
                if have and r.status_code != 206:
                    have = 0
                mode = "ab" if have else "wb"
                done, shown, t0 = have, -1, time.time()
                with open(part, mode) as out:
                    async for chunk in r.aiter_bytes(8 * 1024 * 1024):
                        out.write(chunk)
                        done += len(chunk)
                        pct = int(done * 100 / size) if size else 0
                        if pct // 10 != shown:
                            shown = pct // 10
                            rate = (done - have) / max(1, time.time() - t0) / 1024 ** 2
                            print(f"      {pct:3d}%  {gb(done)} of {gb(size)}  {rate:.1f} MB/s", flush=True)
            break
        except (httpx.HTTPError, OSError) as e:
            print(f"      connection dropped ({e.__class__.__name__}), retry {attempt}/4…", flush=True)
            await asyncio.sleep(10 * attempt)
    if not part.exists():
        raise RuntimeError("download incomplete (the partial file disappeared)")
    got = part.stat().st_size
    if size and got != size:
        if got > size:
            part.unlink()     # corrupt; start fresh next run
        raise RuntimeError(f"download incomplete ({gb(got)} of {gb(size)})")
    if md5:
        print("      checking the file against the Internet Archive's checksum…", flush=True)
        if await asyncio.to_thread(file_md5, part) != md5:
            part.unlink()
            raise RuntimeError("checksum mismatch, file was damaged; it will download fresh next run")
    part.rename(dest)


# ── library ────────────────────────────────────────────────────────────────

async def house_profile(db) -> FilmmakerProfile:
    u = (await db.execute(select(User).where(User.email == HOUSE_EMAIL))).scalar_one_or_none()
    if not u:
        u = User(id=str(uuid.uuid4()), email=HOUSE_EMAIL, hashed_password=hash_password(secrets.token_urlsafe(24)),
                 display_name="Bazzy Classics", role=UserRole.FILMMAKER, credit_balance=0)
        db.add(u)
        await db.flush()
    fm = (await db.execute(select(FilmmakerProfile).where(FilmmakerProfile.user_id == u.id))).scalar_one_or_none()
    if not fm:
        fm = FilmmakerProfile(id=str(uuid.uuid4()), user_id=u.id,
                              bio="Public-domain classics, restored to the Bazzy TV library.")
        db.add(fm)
        await db.flush()
    return fm


async def library_index(db) -> dict:
    rows = (await db.execute(select(Title.title, Title.year, Title.status, Title.tags))).all()
    return {(norm(t), y): (s, tags or []) for t, y, s, tags in rows}


async def run_preview_or_import(args):
    films = wanted(args)
    picks = {}
    for p in args.pick or []:
        if "=" in p:
            t, i = p.split("=", 1)
            picks[norm(t)] = i.strip()
    upload_dir = Path(settings.UPLOAD_DIR)
    upload_dir.mkdir(parents=True, exist_ok=True)

    async with AsyncSessionLocal() as db:
        have = await library_index(db)
    todo, added, missing = [], 0, []
    async with httpx.AsyncClient(follow_redirects=True, timeout=60,
                                 headers={"User-Agent": "BazzyTV-classics-importer/1.0 (admin@bazzy.tv)"}) as client:
        print(f"\n{'IMPORT' if args.go else 'PREVIEW'} — {len(films)} films on the list\n")
        for film in films:
            title, year = film[0], film[1]
            if (norm(title), year) in have:
                print(f"  ✓ {title} ({year}) — already in the library")
                continue
            if not is_open(year):
                print(f"  ⏳ {title} ({year}) — public domain on Jan 1, 2027; skipped until then")
                continue
            got = await find(client, film, picks)
            if not got:
                missing.append(title)
                print(f"  ✗ {title} ({year}) — no good full-length copy found on the Internet Archive")
                continue
            mins = f"{got['secs'] / 60:.0f} min" if got["secs"] else "length unknown"
            print(f"  → {title} ({year}) — archive.org/details/{got['ident']}  ·  {got['name']}  ·  "
                  f"{gb(got['size'])}  ·  {mins}")
            todo.append((film, got))

        if not args.go:
            print(f"\n{len(todo)} ready to import, {len(missing)} not found."
                  "\nCheck any link above that looks wrong; to use a different copy run with "
                  "--pick \"Title=archive-identifier\".\nWhen it looks right, run again with --go.\n")
            return

        todo = todo[: args.limit]
        for film, got in todo:
            title, year, minutes, cat, director, conf, synopsis = film
            free = shutil.disk_usage(upload_dir).free
            if free < got["size"] * 3 + 5 * 1024 ** 3:
                print(f"\n  ✋ Stopping: only {gb(free)} free for Docker. Let the transcodes finish "
                      "(--status), then run again.")
                break
            # Same name every run, so an interrupted download resumes where it stopped.
            dest = upload_dir / f"classic-{slugify(title)[:60]}-{year}{Path(got['name']).suffix.lower()}"
            print(f"\n  ↓ {title} ({year})")
            try:
                await download(client, got["url"], dest, got["size"], got.get("md5"))
            except Exception as e:
                print(f"    ✗ download failed: {e}. Run again later to resume the rest.")
                continue
            async with AsyncSessionLocal() as db:
                fm = await house_profile(db)
                t = Title(
                    id=str(uuid.uuid4()), filmmaker_id=fm.id, title=title,
                    slug=f"{slugify(title)[:90]}-{year}", synopsis=f"{synopsis} Directed by {director}. Public domain in the US.",
                    category=ContentCategory(cat), year=year, runtime_minutes=minutes, language="en", country="US",
                    rating="NR", tags=[cat, "classic", "public domain", director, TAG, "us-only", f"ia:{got['ident']}"],
                    is_free=args.rent == 0, rent_credits=args.rent, buy_credits=0 if args.rent == 0 else args.rent * 4,
                    poster_url=f"{IA_IMG}/{got['ident']}", drm_enabled=False, status=ContentStatus.PENDING,
                )
                if (await db.execute(select(Title.id).where(Title.slug == t.slug))).first():
                    t.slug = f"{t.slug}-{uuid.uuid4().hex[:4]}"
                db.add(t)
                await db.commit()
                from app.workers.transcode_worker import transcode_title
                transcode_title.delay(t.id, str(dest))
            added += 1
            print(f"    ✓ added and queued for transcoding to B2")

    print(f"\n{added} film(s) added. Transcoding runs in the background; check with --status, "
          "then --publish to put finished ones live.\n")


# ── re-host the demo films ─────────────────────────────────────────────────
# The first demo catalog (seed.py: Night of the Living Dead, Carnival of Souls, the Vintage TV episodes…)
# plays straight from archive.org. Long films stall that way, worst over AirPlay, where the TV fetches
# the file itself. --rehost downloads each one and converts it to B2 like an import. The film stays live
# on its archive.org link the whole time and switches to the B2 copy the moment it's ready.

def ia_ident(url: str | None) -> str | None:
    if not url or not url.startswith(IA_DL + "/"):
        return None
    return url[len(IA_DL) + 1:].split("/", 1)[0] or None


async def run_rehost(args):
    from app.workers.transcode_worker import transcode_title
    upload_dir = Path(settings.UPLOAD_DIR)
    upload_dir.mkdir(parents=True, exist_ok=True)
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(select(Title).order_by(Title.runtime_minutes.desc().nulls_last()))).scalars().all()
    rows = [t for t in rows if ia_ident(t.hls_manifest_url)]
    if args.only:
        keep = {norm(x) for x in args.only}
        rows = [t for t in rows if norm(t.title) in keep]
    if not rows:
        print("Nothing left on archive.org: every film plays from Bazzy's own storage (B2).")
        return
    busy = busy_ids() or ""
    print(f"\n{'RE-HOST' if args.go else 'PREVIEW'} — {len(rows)} film(s) still streaming from archive.org "
          "(longest first)\n")
    for t in rows:
        state = "converting now" if t.id in busy else f"{t.runtime_minutes or '?'} min"
        print(f"  · {t.title} ({t.year or '—'})  ·  {state}")
    if not args.go:
        print("\nRun again with --go to copy them onto B2 (--limit N per run, default 5; --only \"Title\"). "
              "Each one keeps playing from archive.org until its B2 copy is ready.\n")
        return

    todo = [t for t in rows if t.id not in busy][: args.limit]
    queued = 0
    async with httpx.AsyncClient(follow_redirects=True, timeout=60,
                                 headers={"User-Agent": "BazzyTV-classics-importer/1.0 (admin@bazzy.tv)"}) as client:
        for t in todo:
            ident = ia_ident(t.hls_manifest_url)
            print(f"\n  ↓ {t.title} ({t.year or '—'})  ·  archive.org/details/{ident}")
            try:
                got = await best_file(client, ident, max(1, int((t.runtime_minutes or 1) * 0.5)))
            except httpx.HTTPError as e:
                print(f"    ✗ couldn't read the archive.org item ({e.__class__.__name__}); try again later")
                continue
            if not got:
                print("    ✗ no full-length file in that archive.org item; left as it is")
                continue
            free = shutil.disk_usage(upload_dir).free
            if free < got["size"] * 3 + 5 * 1024 ** 3:
                print(f"\n  ✋ Stopping: only {gb(free)} free for Docker. Let the conversions finish, then run again.")
                break
            dest = upload_dir / f"rehost-{t.id}{Path(got['name']).suffix.lower()}"
            try:
                await download(client, got["url"], dest, got["size"], got.get("md5"))
            except Exception as e:
                print(f"    ✗ download failed: {e}. Run again later to resume.")
                continue
            transcode_title.delay(t.id, str(dest), keep_live=True)
            queued += 1
            print("    ✓ queued for conversion to B2; it stays live on archive.org until then")
    print(f"\n{queued} film(s) queued. Run --rehost again to see what's still on archive.org.\n")


def local_masters(title: str, year: int) -> list:
    """The downloaded originals for a film that are still on the Mac mini (not partial downloads)."""
    d = Path(settings.UPLOAD_DIR)
    return [f for f in d.glob(f"classic-{slugify(title)[:60]}-{year}.*") if not f.name.endswith(".part")]


def busy_ids() -> str | None:
    """Every argument of transcode jobs queued, waiting to retry or running, as one string to search.
    None if the workers can't be asked (then nothing is treated as stuck)."""
    from app.workers.transcode_worker import celery_app
    seen = []
    try:
        insp = celery_app.control.inspect(timeout=3)
        replies = [insp.active(), insp.reserved(), insp.scheduled()]
        if all(r is None for r in replies):
            return None
        for group in replies:
            for tasks in (group or {}).values():
                for t in tasks:
                    req = t.get("request", t)
                    seen.append(json.dumps(req.get("args")) + str(req.get("argsrepr", "")))
        import redis
        r = redis.from_url(settings.REDIS_URL)
        for q in ("default", "transcode", "celery"):
            for raw in r.lrange(q, 0, -1):
                try:
                    msg = json.loads(raw)
                    seen.append(str(msg.get("headers", {}).get("argsrepr", "")) + str(msg.get("body", "")))
                except ValueError:
                    seen.append(str(raw))
    except Exception:
        return None
    return " ".join(seen)


def is_stuck(t: Title, busy: str | None) -> bool:
    s = t.status.value if hasattr(t.status, "value") else str(t.status)
    return s in ("pending", "processing") and not t.hls_manifest_url and busy is not None and t.id not in busy


async def run_retry():
    from app.services import storage
    from app.workers.transcode_worker import transcode_title
    busy = busy_ids()
    if busy is None:
        print("Can't reach the conversion workers right now. Check that Docker is running, then try again.")
        return
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(select(Title).order_by(Title.created_at))).scalars().all()
        rows = [t for t in rows if TAG in (t.tags or []) and is_stuck(t, busy)]
        if not rows:
            print("Nothing stuck: every imported film is converting, queued, ready or live.")
            return
        for t in rows:
            files = local_masters(t.title, t.year)
            if files:
                t.status = ContentStatus.PENDING
                await db.commit()
                transcode_title.delay(t.id, str(files[0]))
                print(f"  ↻ {t.title} ({t.year}) — queued for conversion again")
            else:
                if storage.b2_configured():
                    for prefix in (f"titles/{t.id}/", f"masters/{t.id}/"):
                        storage.delete_prefix(prefix)
                await db.delete(t)
                await db.commit()
                print(f"  ↓ {t.title} ({t.year}) — its download is gone; the next --go downloads it again")


async def requeue_stuck(min_age_minutes: int = 10) -> list:
    """For the 15-minute safety net (workers/transcode_worker.py): put imported films whose conversion
    was dropped (a reboot or Docker restart empties the queue) back on the queue, if their download is
    still on the Mac. Only requeues; a film whose download is gone is left for --retry. Returns titles."""
    from datetime import timedelta
    from app.workers.transcode_worker import transcode_title
    busy = busy_ids()
    if busy is None:
        return []
    cutoff = datetime.now(timezone.utc) - timedelta(minutes=min_age_minutes)
    done = []
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(select(Title))).scalars().all()
        for t in rows:
            if TAG not in (t.tags or []) or not is_stuck(t, busy):
                continue
            made = t.created_at
            if made is not None and made.tzinfo is None:
                made = made.replace(tzinfo=timezone.utc)
            if made is not None and made > cutoff:
                continue          # just imported; its job may be on its way to the queue
            files = local_masters(t.title, t.year)
            if files:
                transcode_title.delay(t.id, str(files[0]))
                done.append(t.title)
    return done


async def run_status():
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(select(Title).order_by(Title.created_at))).scalars().all()
    rows = [t for t in rows if TAG in (t.tags or [])]
    if not rows:
        print("No imported classics yet.")
        return
    names = {"pending": "waiting for transcode", "processing": "transcoding", "review": "ready — run --publish",
             "live": "live", "rejected": "rejected", "takedown": "taken down"}
    busy = busy_ids()
    stuck = 0
    for t in rows:
        s = t.status.value if hasattr(t.status, "value") else str(t.status)
        label = names.get(s, s)
        if is_stuck(t, busy):
            label, stuck = "stuck — run --retry", stuck + 1
        print(f"  {label:24s} {t.title} ({t.year})")
    if stuck:
        print(f"\n{stuck} film(s) stopped converting. Run --retry to restart them.")


async def run_publish():
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(select(Title).where(Title.status == ContentStatus.REVIEW))).scalars().all()
        n = 0
        for t in rows:
            if TAG in (t.tags or []) and t.hls_manifest_url:
                t.status = ContentStatus.LIVE
                t.published_at = datetime.now(timezone.utc)
                n += 1
                print(f"  ✓ live: {t.title} ({t.year})")
        await db.commit()
    print(f"{n} film(s) published." if n else "Nothing finished transcoding yet (see --status).")


def single_run_lock(upload_dir: Path):
    """Only one importer at a time: two runs writing the same file corrupt it."""
    upload_dir.mkdir(parents=True, exist_ok=True)
    fh = open(upload_dir / ".classics-import.lock", "w")
    try:
        fcntl.flock(fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print("✋ Another classics import is already running. Let it finish, or stop it with Ctrl+C in "
              "its Terminal window, then run this again.")
        sys.exit(1)
    return fh


async def run_remove(names):
    from app.services import storage
    want = {norm(n) for n in names}
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(select(Title))).scalars().all()
        rows = [t for t in rows if TAG in (t.tags or []) and norm(t.title) in want]
        if not rows:
            print("No imported classic with that title.")
            return
        for t in rows:
            n = 0
            if storage.b2_configured():
                for prefix in (f"titles/{t.id}/", f"masters/{t.id}/"):
                    n += storage.delete_prefix(prefix)
            for f in local_masters(t.title, t.year):
                f.unlink(missing_ok=True)
            try:
                await db.delete(t)
                await db.commit()
                print(f"  ✓ removed {t.title} ({t.year}) and {n} file(s) on B2. The next --go imports it fresh.")
            except Exception:
                await db.rollback()
                t.status = ContentStatus.TAKEDOWN
                await db.commit()
                print(f"  ✓ {t.title} ({t.year}) has views or rentals, so it was taken down instead of deleted.")


def _plain(v):
    if hasattr(v, "value"):
        return v.value
    if isinstance(v, (datetime, date)):
        return v.isoformat()
    from decimal import Decimal
    if isinstance(v, Decimal):
        return str(v)
    return v


async def run_export(path: str):
    """Save every imported classic's library entry to a JSON file (the films themselves are on B2)."""
    cols = [c.name for c in Title.__table__.columns]
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(select(Title))).scalars().all()
    rows = [t for t in rows if TAG in (t.tags or [])]
    data = [{c: _plain(getattr(t, c)) for c in cols} for t in rows]
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_text(json.dumps(data, indent=1))
    print(f"Saved {len(data)} imported classic(s) to {path}")


async def run_import(path: str):
    """Put imported classics back after a database swap, under this database's Bazzy Classics account."""
    from sqlalchemy import Enum as SAEnum, DateTime, Date
    data = json.loads(Path(path).read_text())
    table = Title.__table__
    added = skipped = 0
    async with AsyncSessionLocal() as db:
        fm = await house_profile(db)
        have = await library_index(db)
        ids = {r for (r,) in (await db.execute(select(Title.id))).all()}
        slugs = {r for (r,) in (await db.execute(select(Title.slug))).all()}
        for row in data:
            if row["id"] in ids or (norm(row["title"]), row.get("year")) in have:
                skipped += 1
                continue
            vals = {}
            for c in table.columns:
                if c.name not in row:
                    continue
                v = row[c.name]
                if v is not None and isinstance(c.type, SAEnum) and c.type.enum_class:
                    v = c.type.enum_class(v)
                elif v is not None and isinstance(c.type, DateTime):
                    v = datetime.fromisoformat(v)
                elif v is not None and isinstance(c.type, Date):
                    v = date.fromisoformat(v)
                vals[c.name] = v
            vals["filmmaker_id"] = fm.id
            if vals.get("slug") in slugs:
                vals["slug"] = f"{vals['slug']}-{uuid.uuid4().hex[:4]}"
            db.add(Title(**vals))
            added += 1
        await db.commit()
    print(f"Put back {added} imported classic(s); {skipped} were already there.")
    if added:
        print("Run --retry next: any film that was mid-conversion during the move restarts.")


def main():
    ap = argparse.ArgumentParser(description="Import public-domain classics into the Bazzy TV library.")
    ap.add_argument("--go", action="store_true", help="download and add (default is a preview)")
    ap.add_argument("--limit", type=int, default=5, help="films to download this run (default 5)")
    ap.add_argument("--include-medium", action="store_true", help="also titles marked medium confidence")
    ap.add_argument("--rent", type=int, default=0, help="rent price in credits (0 = free)")
    ap.add_argument("--pick", action="append", help='use a specific archive.org item: "Title=identifier"')
    ap.add_argument("--only", action="append", help="just this title (repeatable)")
    ap.add_argument("--category", choices=[C, D, H, R], help="just one kind: classics, documentary, horror or romance")
    ap.add_argument("--status", action="store_true")
    ap.add_argument("--publish", action="store_true")
    ap.add_argument("--remove", action="append", help="take an imported film out (repeatable)")
    ap.add_argument("--retry", action="store_true", help="restart films whose conversion stopped or failed")
    ap.add_argument("--rehost", action="store_true",
                    help="copy the demo films that stream from archive.org onto B2 (preview; add --go)")
    ap.add_argument("--export-classics", metavar="FILE", help="save imported classics' library entries")
    ap.add_argument("--import-classics", metavar="FILE", help="put saved classics back after a database swap")
    args = ap.parse_args()
    if args.export_classics:
        return asyncio.run(run_export(args.export_classics))
    if args.import_classics:
        return asyncio.run(run_import(args.import_classics))
    # --retry only re-queues files already downloaded, so it can run beside a download in progress.
    if (args.go or args.remove) and not args.retry:
        _lock = single_run_lock(Path(settings.UPLOAD_DIR))  # noqa: F841 (held until exit)
    if args.rehost:
        asyncio.run(run_rehost(args))
    elif args.remove:
        asyncio.run(run_remove(args.remove))
    elif args.retry:
        asyncio.run(run_retry())
    elif args.status:
        asyncio.run(run_status())
    elif args.publish:
        asyncio.run(run_publish())
    else:
        asyncio.run(run_preview_or_import(args))


if __name__ == "__main__":
    sys.exit(main())
