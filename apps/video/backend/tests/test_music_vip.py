"""Bazzy Music VIP: codes, superfans, the VIP line to the artist, song requests and the one-night meet pass."""
import os
import struct
import tempfile
import uuid

_tmp = tempfile.mkdtemp()
os.environ.update({
    "DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/musicvip.db",
    "SECRET_KEY": "test-secret-" + "v" * 40,
    "SEED_DEMO": "false",
    "UPLOAD_DIR": f"{_tmp}/uploads",
    "MUSIC_LOCAL_DIR": f"{_tmp}/music",
    "MUSIC_SITE_URL": "https://music.bazzy.tv",
})

import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402
from sqlalchemy import select  # noqa: E402

from app.core.security import create_access_token  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import MusicListen, MusicMessage, User  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
ARTIST, KIRA, MO, RANDO, SUPER = (str(uuid.uuid4()) for _ in range(5))
state: dict = {}


async def own_songs(c, rid):
    """Answer "who wrote these songs" so the release can go out."""
    from app.api.routes.music import SONGWRITING_TERMS
    songs = next(r for r in (await c.get("/api/v1/music/me")).json()["artist"]["releases"] if r["id"] == rid)["tracks"]
    r = await c.put(f"/api/v1/music/releases/{rid}/songwriting", json={"track_ids": [t["id"] for t in songs], "answer": "own", "terms": SONGWRITING_TERMS})
    assert r.status_code == 200, r.text


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        db.add(User(id=ARTIST, email="artist@example.com", hashed_password="x", display_name="Tank Ball", is_verified=True))
        for uid, n in ((KIRA, "Kira Jones"), (MO, "Mo"), (RANDO, "Rando"), (SUPER, "Sasha Big")):
            db.add(User(id=uid, email=f"{n.split()[0].lower()}@example.com", hashed_password="x", display_name=n, credit_balance=1000))
        await db.commit()
    yield


def client(uid=None):
    h = {"Authorization": f"Bearer {create_access_token({'sub': uid, 'role': 'x'})}"} if uid else {}
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://music.bazzy.tv", headers=h)


def wav() -> bytes:
    data = b"\x00\x00" * 8000
    return (b"RIFF" + struct.pack("<I", 36 + len(data)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, 8000, 16000, 2, 16)
            + b"data" + struct.pack("<I", len(data)) + data)


PNG = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000"
                    "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082")


async def test_setup():
    async with client(ARTIST) as c:
        await c.put("/api/v1/music/me", json={"name": "Tank and the Bangas", "is_published": True})
        rid = (await c.post("/api/v1/music/releases", json={"title": "Green Balloon", "kind": "album"})).json()["id"]
        t = (await c.post(f"/api/v1/music/releases/{rid}/tracks", files={"file": ("Spaceship.wav", wav(), "audio/wav")})).json()
        await c.post(f"/api/v1/music/releases/{rid}/artwork", files={"file": ("c.png", PNG, "image/png")})
        await own_songs(c, rid)
        await c.post(f"/api/v1/music/releases/{rid}/publish")
        state["track"], state["artist_id"] = t["id"], (await c.get("/api/v1/music/me")).json()["artist"]["id"]


async def test_codes_personal_and_shared():
    async with client(ARTIST) as c:
        personal = (await c.post("/api/v1/music/vip/codes", json={"kind": "personal", "label": "Kira", "count": 2})).json()
        assert len(personal) == 2 and personal[0]["code"].startswith("VIP-") and personal[0]["max_uses"] == 1
        shared = (await c.post("/api/v1/music/vip/codes", json={"kind": "shared", "label": "Greenhouse show", "code": "greenhouse",
                                                               "max_uses": 2, "days": 7})).json()[0]
        assert shared["code"].startswith("GREENHOUSE-") and shared["expires_at"]
        state["personal"], state["shared"] = personal[0]["code"], shared["code"]
    async with client(KIRA) as c:
        assert (await c.post("/api/v1/music/vip/redeem", json={"code": state["personal"].lower()})).json()["vip"] is True
    async with client(RANDO) as c:   # personal codes work once
        assert (await c.post("/api/v1/music/vip/redeem", json={"code": state["personal"]})).status_code == 404
        assert (await c.post("/api/v1/music/vip/redeem", json={"code": "NOPE-1234"})).status_code == 404
    async with client(MO) as c:
        assert (await c.post("/api/v1/music/vip/redeem", json={"code": state["shared"]})).json()["vip"] is True
    async with client(ARTIST) as c:
        assert (await c.post("/api/v1/music/vip/redeem", json={"code": state["shared"]})).status_code == 400


async def test_superfans_are_suggested_and_approved():
    async with AsyncSessionLocal() as db:
        db.add(MusicListen(track_id=state["track"], artist_id=state["artist_id"], user_id=SUPER, city="Houston", credits=150, earned=0))
        db.add(MusicListen(track_id=state["track"], artist_id=state["artist_id"], user_id=RANDO, city="Austin", credits=3, earned=0))
        await db.commit()
    async with client(ARTIST) as c:
        sug = (await c.get("/api/v1/music/vip/suggestions")).json()
        assert [s["first_name"] for s in sug] == ["Sasha"] and sug[0]["city"] == "Houston"   # Rando hasn't spent enough
        assert (await c.post("/api/v1/music/vip/suggestions/approve", json={"member_id": SUPER})).status_code == 201
        assert (await c.post("/api/v1/music/vip/suggestions/approve", json={"member_id": RANDO})).status_code == 404
        members = (await c.get("/api/v1/music/vip/members")).json()["members"]
        assert {m["first_name"]: m["source"] for m in members} == {"Kira": "code", "Mo": "code", "Sasha": "superfan"}
        assert "email" not in str(members)


async def test_vip_line_to_the_artist():
    async with client(RANDO) as c:   # not a VIP
        assert (await c.post("/api/v1/music/vip/artists/tank-and-the-bangas/message", json={"text": "hi"})).status_code == 403
    async with client(KIRA) as c:
        me = (await c.get("/api/v1/music/vip/artists/tank-and-the-bangas")).json()
        assert me["vip"] and me["show"] is None
        assert (await c.post("/api/v1/music/vip/artists/tank-and-the-bangas/message", json={"text": "Love you Tank!"})).status_code == 201
    async with client(ARTIST) as c:
        inbox = (await c.get("/api/v1/music/inbox")).json()
        kira = next(x for x in inbox if x["with"]["member_id"] == KIRA)
        assert kira["vip"] is True and kira["last"]["kind"] == "vip"
        assert (await c.post(f"/api/v1/music/inbox/{KIRA}", json={"text": "Thank you Kira!"})).status_code == 201
    async with client(KIRA) as c:   # the inbox works both ways, within the daily limit
        convo = (await c.get(f"/api/v1/music/inbox/{ARTIST}")).json()
        assert convo["can_reply"] and convo["vip"]
        for i in range(4):
            assert (await c.post(f"/api/v1/music/inbox/{ARTIST}", json={"text": f"msg {i}"})).status_code == 201, i
        assert (await c.post(f"/api/v1/music/inbox/{ARTIST}", json={"text": "one too many"})).status_code == 429
    async with client(ARTIST) as c:
        assert (await c.put("/api/v1/music/vip/pause", json={"paused": True})).json()["paused"]
    async with client(MO) as c:
        assert (await c.post("/api/v1/music/vip/artists/tank-and-the-bangas/message", json={"text": "hey"})).status_code == 423
    async with client(ARTIST) as c:
        await c.put("/api/v1/music/vip/pause", json={"paused": False})


async def test_show_requests_and_meet_pass():
    async with client(KIRA) as c:   # no show on yet
        assert (await c.post("/api/v1/music/vip/artists/tank-and-the-bangas/request", json={"track_id": state["track"]})).status_code == 409
    async with client(ARTIST) as c:
        show = (await c.post("/api/v1/music/vip/show", json={"title": "The Greenhouse, Brooklyn"})).json()
        assert len(show["door_code"]) == 4
        state["door"] = show["door_code"]
    async with client(KIRA) as c:
        me = (await c.get("/api/v1/music/vip/artists/tank-and-the-bangas")).json()
        assert me["show"]["songs"][0]["title"] == "Spaceship"
        assert (await c.post("/api/v1/music/vip/artists/tank-and-the-bangas/request", json={"track_id": state["track"], "note": "for my mom"})).status_code == 201
        assert (await c.post("/api/v1/music/vip/artists/tank-and-the-bangas/request", json={"track_id": state["track"]})).status_code == 409
        assert (await c.post("/api/v1/music/vip/artists/tank-and-the-bangas/request", json={"title": "Rollercoasters"})).status_code == 201
        assert (await c.post("/api/v1/music/vip/artists/tank-and-the-bangas/meet", json={"note": "first show!"})).status_code == 201
    async with client(MO) as c:
        await c.post("/api/v1/music/vip/artists/tank-and-the-bangas/request", json={"track_id": state["track"]})
    async with client(RANDO) as c:
        assert (await c.post("/api/v1/music/vip/artists/tank-and-the-bangas/request", json={"track_id": state["track"]})).status_code == 403
    async with client(ARTIST) as c:
        st = (await c.get("/api/v1/music/vip/stage")).json()
        assert [(r["title"], r["count"]) for r in st["requests"]] == [("Spaceship", 2), ("Rollercoasters", 1)]
        assert st["requests"][0]["first"]["first_name"] == "Kira" and st["requests"][0]["notes"] == ["Kira: for my mom"]
        assert st["meet"][0]["first_name"] == "Kira" and st["vips"] == 3
        assert (await c.post("/api/v1/music/vip/stage/song", json={"song_key": state["track"], "state": "played"})).json()["updated"] == 2
        assert [r["title"] for r in (await c.get("/api/v1/music/vip/stage")).json()["requests"]] == ["Rollercoasters"]
        assert (await c.post(f"/api/v1/music/vip/stage/meet/{st['meet'][0]['id']}", json={"accept": True})).json()["state"] == "accepted"
    async with AsyncSessionLocal() as db:
        notes = [m.text for m in (await db.execute(select(MusicMessage).where(MusicMessage.recipient_id == KIRA, MusicMessage.kind == "vip"))).scalars()]
        assert any("played “Spaceship”" in t for t in notes)
        pass_url = next(t for t in notes if "/pass/" in t).split()[-1]
    token = pass_url.rsplit("/", 1)[1]
    async with client(KIRA) as c:
        assert (await c.get("/api/v1/music/vip/artists/tank-and-the-bangas")).json()["show"]["meet"]["pass_url"] == pass_url
    async with client() as door:   # the door scans it: no account needed, just tonight's code
        p = (await door.get(f"/api/v1/music/vip/pass/{token}")).json()
        assert p["valid"] and p["first_name"] == "Kira" and "email" not in str(p)
        assert (await door.post(f"/api/v1/music/vip/pass/{token}/admit", json={"door_code": "0000" if state["door"] != "0000" else "1111"})).status_code == 403
        assert (await door.post(f"/api/v1/music/vip/pass/{token}/admit", json={"door_code": state["door"]})).json()["state"] == "admitted"
        assert (await door.post(f"/api/v1/music/vip/pass/{token}/admit", json={"door_code": state["door"]})).status_code == 409
    async with client(ARTIST) as c:
        await c.patch("/api/v1/music/vip/show", json={"end": True})
    async with client() as door:
        assert (await door.get(f"/api/v1/music/vip/pass/{token}")).json()["valid"] is False


async def test_removed_vip_loses_the_line():
    async with client(ARTIST) as c:
        mo = next(m for m in (await c.get("/api/v1/music/vip/members")).json()["members"] if m["first_name"] == "Mo")
        assert (await c.patch(f"/api/v1/music/vip/members/{mo['id']}", json={"remove": True})).json()["status"] == "removed"
    async with client(MO) as c:
        assert (await c.post("/api/v1/music/vip/artists/tank-and-the-bangas/message", json={"text": "?"})).status_code == 403
        assert (await c.post("/api/v1/music/vip/redeem", json={"code": state["shared"]})).status_code == 403   # can't come back by code


async def test_menu_role_industry_or_fan():
    async with client(ARTIST) as c:
        r = (await c.get("/api/v1/music/me/role")).json()
        assert r["industry"] is True and r["artist_slug"] == "tank-and-the-bangas"
    async with client(KIRA) as c:
        assert (await c.get("/api/v1/music/me/role")).json()["industry"] is False
