"""bazzy.tv/team: only Bazzy staff can read or save the studio network map; it's checked before it's saved."""
import os, tempfile, uuid
_tmp = tempfile.mkdtemp()
os.environ.update({"DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/t.db", "SECRET_KEY": "test-secret-" + "x" * 40, "SEED_DEMO": "false",
                   "REDIS_URL": "redis://127.0.0.1:1/0", "UPLOAD_DIR": f"{_tmp}/uploads", "BAZZY_STAFF_EMAILS": "crew@example.com"})
import httpx, pytest, pytest_asyncio  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import User, UserRole  # noqa: E402
from app.core.security import create_access_token  # noqa: E402
pytestmark = pytest.mark.asyncio(loop_scope="session")
ADMIN, CREW, FAN = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
MAP = {"devices": [
    {"ip": "192.168.0.66", "name": "bazzy-ai", "role": "Bazzy AI mini", "mac": "bc:74:ea:b0:ee:18", "floor": "roof"},
    {"ip": "192.168.0.24", "name": "LosBackup", "role": "NAS", "mac": "98-6E-E8-2F-91-76", "floor": "down"}]}

@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        db.add(User(id=ADMIN, email="boss@example.com", hashed_password="x", display_name="B", role=UserRole.ADMIN, credit_balance=0))
        db.add(User(id=CREW, email="crew@example.com", hashed_password="x", display_name="C", role=UserRole.VIEWER, credit_balance=0, is_verified=True))
        db.add(User(id=FAN, email="fan@example.com", hashed_password="x", display_name="F", role=UserRole.VIEWER, credit_balance=0))
        await db.commit()
    yield

def c(uid=None):
    h = {"Authorization": f"Bearer {create_access_token({'sub': uid, 'role': 'x'})}"} if uid else {}
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://bazzy.tv", headers=h)

async def test_only_staff_get_in():
    async with c() as anon:
        assert (await anon.get("/api/v1/team/network")).status_code == 401
    async with c(FAN) as fan:
        assert (await fan.get("/api/v1/team/network")).status_code == 403
        assert (await fan.put("/api/v1/team/network", json=MAP)).status_code == 403
    async with c(ADMIN) as boss:
        assert (await boss.get("/api/v1/team/network")).status_code == 404   # nothing saved yet

async def test_save_and_read_back():
    async with c(ADMIN) as boss:
        r = await boss.put("/api/v1/team/network", json=MAP)
        assert r.status_code == 200
        d = r.json()
        assert [x["ip"] for x in d["devices"]] == ["192.168.0.24", "192.168.0.66"]   # sorted by address
        assert d["devices"][1]["mac"] == "BC-74-EA-B0-EE-18" and d["updated_by"] == "boss@example.com"
    async with c(CREW) as crew:   # staff by email
        r = await crew.get("/api/v1/team/network")
        assert r.status_code == 200 and "no-store" in r.headers["cache-control"] and len(r.json()["devices"]) == 2

async def test_bad_maps_are_refused():
    async with c(ADMIN) as boss:
        for bad in [{"devices": [{"ip": "192.168.0.300", "role": "x"}]},
                    {"devices": [{"ip": "192.168.0.5", "role": "x", "mac": "nope"}]},
                    {"devices": [{"ip": "192.168.0.5", "role": "x"}, {"ip": "192.168.0.5", "role": "y"}]}]:
            assert (await boss.put("/api/v1/team/network", json=bad)).status_code == 422
        assert len((await boss.get("/api/v1/team/network")).json()["devices"]) == 2   # the good one is still there
