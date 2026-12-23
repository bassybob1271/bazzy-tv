"""Bazzy Music team access: managers and crew get Admin, linked at sign-in, with the access the artist gives."""
import os
import struct
import tempfile
import uuid

_tmp = tempfile.mkdtemp()
os.environ.update({
    "DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/musicteam.db",
    "SECRET_KEY": "test-secret-" + "t" * 40,
    "SEED_DEMO": "false",
    "MUSIC_MAP_MIN_LISTENERS": "1",   # a handful of listeners here; the hiding is tested in test_music_contacts.py
    "UPLOAD_DIR": f"{_tmp}/uploads",
    "MUSIC_LOCAL_DIR": f"{_tmp}/music",
    "MUSIC_SITE_URL": "https://music.bazzy.tv",
})

import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402

from app.core.security import create_access_token  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import User  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
ARTIST, ARTIST2, MANAGER, TM, LAWYER, FAKE, FAN = (str(uuid.uuid4()) for _ in range(7))
state: dict = {}


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        db.add(User(id=ARTIST, email="band@example.com", hashed_password="x", display_name="Galactic", is_verified=True))
        db.add(User(id=ARTIST2, email="other@example.com", hashed_password="x", display_name="Other", is_verified=True))
        db.add(User(id=TM, email="tm@example.com", hashed_password="x", display_name="Tour Manager", is_verified=True))
        db.add(User(id=FAN, email="fan@example.com", hashed_password="x", display_name="Fan", is_verified=True))
        await db.commit()
    yield


def client(uid=None, artist=None):
    h = {"Authorization": f"Bearer {create_access_token({'sub': uid, 'role': 'x'})}"} if uid else {}
    if artist:
        h["X-Bazzy-Artist"] = artist
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://music.bazzy.tv", headers=h)


def wav() -> bytes:
    data = b"\x00\x00" * 8000
    return (b"RIFF" + struct.pack("<I", 36 + len(data)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, 8000, 16000, 2, 16)
            + b"data" + struct.pack("<I", len(data)) + data)


async def test_setup_and_invites():
    async with client(ARTIST) as c:
        await c.put("/api/v1/music/me", json={"name": "Galactic", "is_published": True})
        rid = (await c.post("/api/v1/music/releases", json={"title": "Ya-Ka-May", "kind": "album"})).json()["id"]
        t = (await c.post(f"/api/v1/music/releases/{rid}/tracks", files={"file": ("Heart of Steel.wav", wav(), "audio/wav")})).json()
        state["track"] = t["id"]
        r = await c.post("/api/v1/music/team", json={"email": "Manager@Example.com", "name": "Mia", "role": "Manager"})
        assert r.status_code == 201 and r.json()["access"] == "full" and r.json()["status"] == "invited"
        r = await c.post("/api/v1/music/team", json={"email": "tm@example.com", "role": "Tour manager"})
        assert r.json()["access"] == "shows" and r.json()["status"] == "active"   # already on Bazzy: linked now
        assert (await c.post("/api/v1/music/team", json={"email": "lawyer@example.com", "role": "Lawyer"})).json()["access"] == "sync"
        assert (await c.post("/api/v1/music/team", json={"email": "tm@example.com", "role": "Assistant"})).status_code == 409
    async with client(ARTIST2) as c:
        await c.put("/api/v1/music/me", json={"name": "Other Band", "is_published": True})
        await c.post("/api/v1/music/team", json={"email": "manager@example.com", "role": "Manager", "access": "shows"})


async def test_invite_links_at_sign_in_only_with_a_confirmed_email():
    async with AsyncSessionLocal() as db:   # someone signs up with the manager's address but hasn't confirmed it
        db.add(User(id=FAKE, email="manager@example.com", hashed_password="x", display_name="Not Mia", is_verified=False))
        await db.commit()
    async with client(FAKE) as c:
        assert (await c.get("/api/v1/music/me/role")).json()["industry"] is False
        assert (await c.get("/api/v1/music/fans/map")).status_code == 404
    async with AsyncSessionLocal() as db:   # they confirm it: now it's really Mia
        u = await db.get(User, FAKE)
        u.is_verified, u.display_name = True, "Mia"
        await db.commit()
    state["manager"] = FAKE
    async with client(FAKE) as c:
        role = (await c.get("/api/v1/music/me/role")).json()
        assert role["industry"] is True and {t["artist"]["name"] for t in role["teams"]} == {"Galactic", "Other Band"}


async def test_manager_full_access():
    async with client(state["manager"], artist="galactic") as c:
        me = (await c.get("/api/v1/music/me")).json()
        assert me["artist"]["name"] == "Galactic" and me["access"] == "full" and me["artist"]["owner"] is True
        assert (await c.patch(f"/api/v1/music/tracks/{state['track']}", json={"isrc": "USGA12600001"})).status_code == 200
        assert (await c.get("/api/v1/music/fans/map")).status_code == 200
        assert (await c.get("/api/v1/music/team")).status_code == 403          # the team stays the artist's
    async with client(state["manager"], artist="other-band") as c:           # shows-only for the other band
        assert (await c.get("/api/v1/music/fans/map")).json()["artist"]["name"] == "Other Band"
        r = await c.post("/api/v1/music/releases", json={"title": "Nope", "kind": "single"})
        assert r.status_code == 403


async def test_tour_manager_runs_the_show_but_not_the_releases():
    async with client(TM) as c:
        assert (await c.get("/api/v1/music/me")).json()["access"] == "shows"
        assert (await c.post("/api/v1/music/vip/show", json={"title": "Tipitina's"})).status_code == 201
        assert (await c.get("/api/v1/music/vip/stage")).json()["show"]["title"] == "Tipitina's"
        assert (await c.patch(f"/api/v1/music/tracks/{state['track']}", json={"title": "x"})).status_code == 403


async def test_fans_get_no_admin_and_removal_takes_it_away():
    async with client(FAN) as c:
        assert (await c.get("/api/v1/music/me/role")).json()["industry"] is False
        assert (await c.get("/api/v1/music/vip/stage")).status_code == 404
    async with client(ARTIST) as c:
        tm = next(m for m in (await c.get("/api/v1/music/team")).json() if m["email"] == "tm@example.com")
        assert (await c.delete(f"/api/v1/music/team/{tm['id']}")).status_code == 204
    async with client(TM) as c:
        assert (await c.get("/api/v1/music/me/role")).json()["industry"] is False
        assert (await c.get("/api/v1/music/vip/stage")).status_code == 404


async def test_bazzy_staff_get_admin_on_every_artist():
    from app.core.config import settings
    settings.BAZZY_STAFF_EMAILS = "fan@example.com"   # in production: set on the server
    try:
        async with client(FAN) as c:
            role = (await c.get("/api/v1/music/me/role")).json()
            assert role["industry"] and role["staff"]
            plat = (await c.get("/api/v1/music/team/platform")).json()
            assert {r["artist"]["name"] for r in plat["artists"]} == {"Galactic", "Other Band"} and plat["totals"]["artists"] == 2
        async with client(FAN, artist="galactic") as c:
            me = (await c.get("/api/v1/music/me")).json()
            assert me["access"] == "staff" and me["artist"]["owner"] is True
            assert (await c.get("/api/v1/music/fans/map")).status_code == 200
            assert (await c.get("/api/v1/music/team")).status_code == 403     # the team list stays the artist's
    finally:
        settings.BAZZY_STAFF_EMAILS = ""
    async with client(ARTIST2) as c:
        assert (await c.get("/api/v1/music/team/platform")).status_code == 403


async def test_platform_map_and_live_for_staff():
    from app.core.config import settings
    from app.models.models import MusicArtist, MusicListen
    from sqlalchemy import select
    async with AsyncSessionLocal() as db:
        a = (await db.execute(select(MusicArtist).where(MusicArtist.slug == "galactic"))).scalar_one()
        for city, lat, lng, cc in (("Tokyo", 35.68, 139.69, "JP"), ("Tokyo", 35.68, 139.69, "JP"), ("Lagos", 6.52, 3.38, "NG")):
            db.add(MusicListen(track_id=state["track"], artist_id=a.id, user_id=str(uuid.uuid4()), city=city, country=cc, lat=lat, lng=lng, credits=3, earned=2))
        await db.commit()
    settings.BAZZY_STAFF_EMAILS = "fan@example.com"
    try:
        async with client(FAN) as c:
            m = (await c.get("/api/v1/music/team/platform/map")).json()
            assert {x["city"]: x["listeners"] for x in m["cities"]} == {"Tokyo": 2, "Lagos": 1}
            assert m["cities"][0]["top_artist"] == "Galactic" and m["totals"]["countries"] == 2
            live = (await c.get("/api/v1/music/team/platform/live")).json()
            assert live["now_playing"][0]["song"] == "Heart of Steel" and live["today"]["listens"] == 3
            assert "user" not in str(live["now_playing"])
    finally:
        settings.BAZZY_STAFF_EMAILS = ""
    async with client(ARTIST) as c:
        assert (await c.get("/api/v1/music/team/platform/map")).status_code == 403
        assert (await c.get("/api/v1/music/team/platform/live")).status_code == 403


async def test_demo_login_sees_demo_artists_only_and_only_looks():
    from app.models.models import MusicArtist
    demo_owner, demo_viewer = str(uuid.uuid4()), str(uuid.uuid4())
    async with AsyncSessionLocal() as db:
        db.add(User(id=demo_owner, email="brass-band@demo.bazzy.tv", hashed_password="x", display_name="Demo Brass"))
        db.add(User(id=demo_viewer, email="demo@bazzy.tv", hashed_password="x", display_name="Demo"))
        db.add(MusicArtist(user_id=demo_owner, name="Demo Brass", slug="demo-brass", is_published=True))
        await db.commit()
    async with client(demo_viewer) as c:
        role = (await c.get("/api/v1/music/me/role")).json()
        assert role["industry"] and role["demo"] and [t["artist"]["slug"] for t in role["teams"]] == ["demo-brass"]
        me = (await c.get("/api/v1/music/me")).json()
        assert me["access"] == "demo" and me["artist"]["slug"] == "demo-brass"
        assert (await c.get("/api/v1/music/fans/map")).status_code == 200
        assert (await c.post("/api/v1/music/fans/message", json={"text": "hi there"})).status_code == 403
        assert (await c.get("/api/v1/music/team/platform")).status_code == 403
    async with client(demo_viewer, artist="galactic") as c:   # a real artist: nothing
        assert (await c.get("/api/v1/music/fans/map")).json()["artist"]["slug"] == "demo-brass"
