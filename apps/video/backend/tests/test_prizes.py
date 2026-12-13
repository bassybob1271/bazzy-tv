"""City Prizes: a city unlocks at the stream mark; locals enter; the team approves and opens the vote; people in
the city vote once per category; the team closes it and pays each winner once."""
import os
import tempfile
import uuid

_tmp = tempfile.mkdtemp()
os.environ.update({
    "DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/prizes.db",
    "SECRET_KEY": "test-secret-" + "p" * 40,
    "SEED_DEMO": "false",
    "UPLOAD_DIR": f"{_tmp}/uploads",
    "MUSIC_LOCAL_DIR": f"{_tmp}/music",
    "BAZZY_STAFF_EMAILS": "boss@example.com",
})

import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402
from sqlalchemy import select  # noqa: E402

from app.api.routes import prizes as prizes_mod  # noqa: E402
from app.core.security import create_access_token  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import FilmmakerProfile, MusicListen, User  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
BOSS, RAPPER, DIRECTOR, FAN1, FAN2, FAR = (str(uuid.uuid4()) for _ in range(6))
PHILLY = {"cf-ipcity": "Philadelphia", "cf-ipcountry": "US", "cf-iplatitude": "39.95", "cf-iplongitude": "-75.17"}
NOLA = {"cf-ipcity": "New Orleans", "cf-ipcountry": "US", "cf-iplatitude": "29.95", "cf-iplongitude": "-90.07"}


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    prizes_mod.UNLOCK_STREAMS = 5
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        for uid, mail in ((BOSS, "boss"), (RAPPER, "rapper"), (DIRECTOR, "director"), (FAN1, "fan1"), (FAN2, "fan2"), (FAR, "far")):
            db.add(User(id=uid, email=f"{mail}@example.com", hashed_password="x", display_name=mail, is_verified=True))
        for _ in range(6):
            db.add(MusicListen(track_id="t", artist_id="a", city="Philadelphia", country="US", lat=39.9, lng=-75.2))
        for _ in range(3):
            db.add(MusicListen(track_id="t", artist_id="a", city="New Orleans", country="US", lat=29.9, lng=-90.1))
        await db.commit()
    yield


def client(uid=None, headers=None):
    h = {"Authorization": f"Bearer {create_access_token({'sub': uid, 'role': 'x'})}"} if uid else {}
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://music.bazzy.tv", headers=h | (headers or {}))


async def test_city_prize_round():
    async with client(headers=PHILLY) as c:
        d = (await c.get("/api/v1/prizes")).json()
        assert [r["city"] for r in d["rounds"]] == ["Philadelphia"] and d["rounds"][0]["status"] == "entries"
        assert d["race"] == [{"city": "New Orleans", "country": "US", "streams": 3}] and d["prize_usd"] == 1000
        pid = d["rounds"][0]["id"]
        assert len((await c.get("/api/v1/prizes")).json()["rounds"]) == 1      # unlocks once

    async with client(RAPPER) as c:
        assert (await c.post(f"/api/v1/prizes/{pid}/enter", json={"kind": "music", "name": "Lil P", "title": "Broad St."})).status_code == 400
        r = await c.post(f"/api/v1/prizes/{pid}/enter", json={"kind": "music", "name": "Lil P", "title": "Broad St.", "link": "https://music.bazzy.tv/a/lilp", "local": True})
        assert r.status_code == 201 and r.json()["status"] == "pending"
        music = r.json()["id"]
        assert (await c.post(f"/api/v1/prizes/{pid}/enter", json={"kind": "music", "name": "Again", "title": "x", "local": True})).status_code == 409
    async with client(FAN2) as c:
        other = (await c.post(f"/api/v1/prizes/{pid}/enter", json={"kind": "music", "name": "Fan Two", "title": "Song", "local": True})).json()["id"]
    async with client(DIRECTOR) as c:
        film = (await c.post(f"/api/v1/prizes/{pid}/enter", json={"kind": "film", "name": "Dee", "title": "Kensington", "local": True})).json()["id"]

    async with client(FAN1, PHILLY) as c:
        r = (await c.get("/api/v1/prizes")).json()["rounds"][0]
        assert r["entries"] == {"music": [], "film": []} and r["here"]             # not approved yet: not shown
        assert (await c.post(f"/api/v1/prizes/{pid}", json={"status": "voting"})).status_code == 403
    async with client(BOSS) as c:
        assert (await c.post(f"/api/v1/prizes/{pid}", json={"status": "voting"})).status_code == 400   # nothing approved
        for e in (music, other, film):
            assert (await c.post(f"/api/v1/prizes/{pid}/entries/{e}/review", json={"status": "approved"})).status_code == 200
        r = (await c.post(f"/api/v1/prizes/{pid}", json={"status": "voting", "presented_by": "Philly Sound Co."})).json()
        assert r["status"] == "voting" and r["presented_by"] == "Philly Sound Co."

    async with client(FAR, NOLA) as c:
        assert (await c.post(f"/api/v1/prizes/{pid}/vote", json={"entry_id": music})).status_code == 403
    async with client(FAN1, PHILLY) as c:
        assert (await c.post(f"/api/v1/prizes/{pid}/vote", json={"entry_id": music})).status_code == 200
        assert (await c.post(f"/api/v1/prizes/{pid}/vote", json={"entry_id": other})).status_code == 409
        assert (await c.post(f"/api/v1/prizes/{pid}/vote", json={"entry_id": film})).status_code == 200
        r = (await c.get("/api/v1/prizes")).json()["rounds"][0]
        assert r["my_votes"] == {"music": music, "film": film} and "votes" not in r["entries"]["music"][0]   # counts hidden until decided
    async with client(FAN2, PHILLY) as c:
        assert (await c.post(f"/api/v1/prizes/{pid}/vote", json={"entry_id": other})).status_code == 400   # own entry
        assert (await c.post(f"/api/v1/prizes/{pid}/vote", json={"entry_id": music})).status_code == 200

    async with client(BOSS) as c:
        assert (await c.post(f"/api/v1/prizes/{pid}/entries/{music}/pay")).status_code == 404   # not decided yet
        r = (await c.post(f"/api/v1/prizes/{pid}", json={"status": "decided"})).json()
        win = {k: [e["name"] for e in v if e["winner"]] for k, v in r["entries"].items()}
        assert win == {"music": ["Lil P"], "film": ["Dee"]}
        assert (await c.post(f"/api/v1/prizes/{pid}/entries/{music}/pay")).json()["paid_credits"] == 100_000
        assert (await c.post(f"/api/v1/prizes/{pid}/entries/{music}/pay")).status_code == 409
        assert (await c.post(f"/api/v1/prizes/{pid}/entries/{other}/pay")).status_code == 404
    async with AsyncSessionLocal() as db:
        fm = (await db.execute(select(FilmmakerProfile).where(FilmmakerProfile.user_id == RAPPER))).scalar_one()
        assert float(fm.total_earned_credits) == 100_000
    async with client() as c:
        m = (await c.get("/api/v1/prizes")).json()["rounds"][0]["entries"]["music"]
        assert {e["name"]: e["votes"] for e in m} == {"Lil P": 2, "Fan Two": 0}
