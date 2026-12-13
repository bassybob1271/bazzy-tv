"""Sponsor boards: staff place them; visitors get their city's boards plus national ones; views and taps counted."""
import os
import tempfile
import uuid

_tmp = tempfile.mkdtemp()
os.environ.update({
    "DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/sponsors.db",
    "SECRET_KEY": "test-secret-" + "s" * 40,
    "SEED_DEMO": "false",
    "UPLOAD_DIR": f"{_tmp}/uploads",
    "MUSIC_LOCAL_DIR": f"{_tmp}/music",
    "BAZZY_STAFF_EMAILS": "boss@example.com",
})

import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402

from app.core.security import create_access_token  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import User  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
BOSS, FAN = str(uuid.uuid4()), str(uuid.uuid4())
NOLA = {"cf-ipcity": "New Orleans", "cf-ipcountry": "US", "cf-iplatitude": "29.95", "cf-iplongitude": "-90.07", "cf-connecting-ip": "1.1.1.1"}
PHILLY = {"cf-ipcity": "Philadelphia", "cf-ipcountry": "US", "cf-iplatitude": "39.95", "cf-iplongitude": "-75.17", "cf-connecting-ip": "2.2.2.2"}
PNG = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000"
                    "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082")


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        db.add(User(id=BOSS, email="boss@example.com", hashed_password="x", display_name="Boss", is_verified=True))
        db.add(User(id=FAN, email="fan@example.com", hashed_password="x", display_name="Fan", is_verified=True))
        await db.commit()
    yield


def client(uid=None, headers=None):
    h = {"Authorization": f"Bearer {create_access_token({'sub': uid, 'role': 'x'})}"} if uid else {}
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://music.bazzy.tv", headers=h | (headers or {}))


async def test_sponsor_boards():
    async with client(FAN) as c:
        assert (await c.post("/api/v1/sponsors", json={"name": "Nope"})).status_code == 403
        assert (await c.get("/api/v1/sponsors")).status_code == 403
    async with client(BOSS) as c:
        assert (await c.post("/api/v1/sponsors", json={"name": "X", "scope": "cities"})).status_code == 400
        joe = (await c.post("/api/v1/sponsors", json={"name": "Joe's Records", "line": "Vinyl on Frenchmen St.", "link": "https://joes.example",
                                                      "scope": "cities", "cities": [{"city": "New Orleans", "country": "us"}]})).json()
        nat = (await c.post("/api/v1/sponsors", json={"name": "Big Brand", "sites": ["music", "video"]})).json()
        old = (await c.post("/api/v1/sponsors", json={"name": "Expired", "ends_on": "2020-01-01"})).json()
        off = (await c.post("/api/v1/sponsors", json={"name": "Paused", "active": False})).json()
        assert joe["cities"] == [{"city": "New Orleans", "country": "US"}] and not old["running"] and not off["running"]
        r = await c.post(f"/api/v1/sponsors/{joe['id']}/logo", files={"file": ("logo.png", PNG, "image/png")})
        assert r.status_code == 200 and r.json()["logo"]

    async with client(headers=NOLA) as c:
        b = (await c.get("/api/v1/sponsors/boards?site=music")).json()["boards"]
        assert [x["name"] for x in b] == ["Joe's Records", "Big Brand"] and b[0]["local"] and b[0]["logo"]
        live = [x["name"] for x in (await c.get("/api/v1/sponsors/boards?site=live")).json()["boards"]]
        assert live == ["Joe's Records"]                     # Big Brand bought music and films only
        assert (await c.post("/api/v1/sponsors/seen", json={"ids": [joe["id"], nat["id"], "nope"], "site": "music"})).status_code == 204
        await c.post("/api/v1/sponsors/seen", json={"ids": [joe["id"]], "site": "music"})   # within 20 s: not counted again
        assert (await c.post(f"/api/v1/sponsors/{joe['id']}/tap")).status_code == 204
    async with client(headers=PHILLY) as c:
        assert [x["name"] for x in (await c.get("/api/v1/sponsors/boards")).json()["boards"]] == ["Big Brand"]
        await c.post("/api/v1/sponsors/seen", json={"ids": [nat["id"]]})
    async with client() as c:   # no location (local dev): national only
        assert [x["name"] for x in (await c.get("/api/v1/sponsors/boards")).json()["boards"]] == ["Big Brand"]

    async with client(BOSS) as c:
        s = (await c.get(f"/api/v1/sponsors/{joe['id']}/stats")).json()
        assert s["totals"] == {"shows": 1, "taps": 1, "cities": 1} and s["cities"][0]["city"] == "New Orleans" and s["cities"][0]["lat"] == 29.9
        n = (await c.get(f"/api/v1/sponsors/{nat['id']}/stats")).json()
        assert n["totals"]["shows"] == 2 and n["totals"]["cities"] == 2
        rows = {x["name"]: x for x in (await c.get("/api/v1/sponsors")).json()}
        assert rows["Big Brand"]["shows"] == 2 and rows["Joe's Records"]["taps"] == 1
        upd = (await c.put(f"/api/v1/sponsors/{joe['id']}", json={"name": "Joe's Records", "scope": "cities", "cities": [{"city": "Philadelphia"}]})).json()
        assert upd["cities"][0]["city"] == "Philadelphia"
        assert (await c.delete(f"/api/v1/sponsors/{off['id']}")).status_code == 204
    async with client(headers=PHILLY) as c:
        assert {x["name"] for x in (await c.get("/api/v1/sponsors/boards")).json()["boards"]} == {"Joe's Records", "Big Brand"}
