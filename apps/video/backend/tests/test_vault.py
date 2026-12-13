"""bazzy.tv/vault: only listed accounts can list or open the files; names can't escape the folder."""
import os, tempfile, uuid
_tmp = tempfile.mkdtemp()
os.makedirs(f"{_tmp}/vault")
open(f"{_tmp}/vault/vault.json", "w").write('{"ok": true}')
open(f"{_tmp}/secret.txt", "w").write("nope")
os.environ.update({"DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/v.db", "SECRET_KEY": "test-secret-" + "x" * 40, "SEED_DEMO": "false",
                   "REDIS_URL": "redis://127.0.0.1:1/0", "VAULT_DIR": f"{_tmp}/vault", "VAULT_EMAILS": "Boss@Example.com", "UPLOAD_DIR": f"{_tmp}/uploads"})
import httpx, pytest, pytest_asyncio  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import User, UserRole  # noqa: E402
from app.core.security import create_access_token  # noqa: E402
pytestmark = pytest.mark.asyncio(loop_scope="session")
BOSS, OTHER = str(uuid.uuid4()), str(uuid.uuid4())

@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        db.add(User(id=BOSS, email="boss@example.com", hashed_password="x", display_name="B", role=UserRole.VIEWER, credit_balance=0))
        db.add(User(id=OTHER, email="fan@example.com", hashed_password="x", display_name="F", role=UserRole.ADMIN, credit_balance=0))
        await db.commit()
    yield

def c(uid=None):
    h = {"Authorization": f"Bearer {create_access_token({'sub': uid, 'role': 'x'})}"} if uid else {}
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://bazzy.tv", headers=h)

async def test_only_the_listed_account_gets_in():
    async with c() as anon:
        assert (await anon.get("/api/v1/vault/files")).status_code == 401
    async with c(OTHER) as other:   # even an admin who isn't on the list
        assert (await other.get("/api/v1/vault/files")).status_code == 403
        assert (await other.get("/api/v1/vault/files/vault.json")).status_code == 403
    async with c(BOSS) as boss:
        r = await boss.get("/api/v1/vault/files")
        assert r.status_code == 200 and [f["name"] for f in r.json()] == ["vault.json"]
        r = await boss.get("/api/v1/vault/files/vault.json")
        assert r.status_code == 200 and r.json() == {"ok": True} and "no-store" in r.headers["cache-control"]
        for bad in ["..%2Fsecret.txt", ".env", "%2E%2E%2Fsecret.txt", "missing.pdf"]:
            assert (await boss.get(f"/api/v1/vault/files/{bad}")).status_code == 404


async def test_last_good_vault_json_while_files_are_swapped():
    path = f"{_tmp}/vault/vault.json"
    async with c(BOSS) as boss:
        assert (await boss.get("/api/v1/vault/files/vault.json")).json() == {"ok": True}   # remembered as last good
        os.remove(path)                                                                       # moved out mid-swap
        assert (await boss.get("/api/v1/vault/files/vault.json")).json() == {"ok": True}
        open(path, "w").write('{"half": ')                                                   # half-written
        assert (await boss.get("/api/v1/vault/files/vault.json")).json() == {"ok": True}
        open(path, "w").write('{"v": 13}')                                                   # the new one lands
        assert (await boss.get("/api/v1/vault/files/vault.json")).json() == {"v": 13}
        os.remove(path)
        assert (await boss.get("/api/v1/vault/files/vault.json")).json() == {"v": 13}
