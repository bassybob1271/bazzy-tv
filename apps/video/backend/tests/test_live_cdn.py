"""Bazzy Live through Bunny: signed per-show URLs for ticket holders, Bunny's origin reads allowed, no one else."""
import os
import tempfile
import uuid
from urllib.parse import unquote

_tmp = tempfile.mkdtemp()
os.environ.update({
    "DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/cdn.db",
    "SECRET_KEY": "test-secret-" + "x" * 40,
    "SEED_DEMO": "false",
    "UPLOAD_DIR": f"{_tmp}/uploads",
    "MEDIAMTX_HOOK_SECRET": "hook-secret",
    "INGEST_RTMP_URL": "rtmp://192.168.0.76/live",
    "LIVE_CDN_URL": "https://cdn-live.bazzy.tv",
    "LIVE_CDN_TOKEN_KEY": "bunny-key",
    "LIVE_CDN_ORIGIN_SECRET": "origin-secret-" + "y" * 20,
})

import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402
from sqlalchemy import select  # noqa: E402

from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import LiveState, Title, User, UserRole  # noqa: E402
from app.core.security import create_access_token  # noqa: E402
from app.services import live_cdn  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
ADMIN, FAN = str(uuid.uuid4()), str(uuid.uuid4())
SHOW = {}


def test_token_matches_bunnys_reference_vector():
    # BunnyWay/BunnyCDN.TokenAuthentication e2e vector "path_only": key SecurityKey, path /abc, expires 1598024587
    assert live_cdn._token("SecurityKey", "/abc", 1598024587) == "HS256-uVZvT3SbEoVKYJyDJgbcsDmSFf73cv-uNUVaJiKWpbQ"


def test_signed_url_is_path_style_for_the_whole_show_folder():
    u = live_cdn.sign_dir("https://cdn-live.bazzy.tv/", "k", "live/abc", "index.m3u8", 1700000000)
    assert u.startswith("https://cdn-live.bazzy.tv/bcdn_token=HS256-")
    assert u.endswith("&expires=1700000000/live/abc/index.m3u8")
    assert "&token_path=%2Flive%2Fabc%2F&" in u
    assert live_cdn._token("k", "/live/abc/", 1700000000) in u


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        db.add(User(id=ADMIN, email="boss@example.com", hashed_password="x", display_name="Greenhouse", role=UserRole.ADMIN, credit_balance=0))
        db.add(User(id=FAN, email="fan@example.com", hashed_password="x", display_name="Fan", credit_balance=0))
        await db.commit()
    async with client(ADMIN) as c:
        r = await c.post("/api/v1/live/now", json={})
        assert r.status_code == 201, r.text
        SHOW["id"] = r.json()["title_id"]
    async with AsyncSessionLocal() as db:
        t = (await db.execute(select(Title).where(Title.id == SHOW["id"]))).scalar_one()
        t.live_state, t.is_free = LiveState.ON_AIR, True
        SHOW["pid"] = t.playback_id
        await db.commit()
    yield


def client(uid=None):
    h = {"Authorization": f"Bearer {create_access_token({'sub': uid, 'role': 'x'})}"} if uid else {}
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://live.bazzy.tv", headers=h)


async def auth(c, token, path=None):
    return await c.post("/api/v1/live/ingest/auth?secret=hook-secret", json={
        "action": "read", "path": path or f"live/{SHOW['pid']}", "query": "", "token": token, "ip": "127.0.0.1", "protocol": "hls"})


async def test_viewers_get_a_bunny_url_signed_for_this_show_only():
    async with client(FAN) as c:
        pb = (await c.get(f"/api/v1/live/{SHOW['id']}/playback")).json()
    assert pb["live_state"] == "on_air" and pb["token"] is None
    u = pb["hls_url"]
    assert u.startswith("https://cdn-live.bazzy.tv/bcdn_token=HS256-")
    assert u.endswith(f"/live/{SHOW['pid']}/index.m3u8")
    assert f"token_path={unquote('%2F')}live" not in u and f"%2Flive%2F{SHOW['pid']}%2F" in u


def test_preview_goes_through_bunny_unsigned():
    t = Title(live_state=LiveState.ON_AIR, playback_id="abc123")
    assert t.preview_hls_url == "https://cdn-live.bazzy.tv/live/abc123_preview/index.m3u8"


async def test_bunny_origin_can_read_the_show_and_nobody_else_without_a_pass():
    async with client() as c:
        assert (await auth(c, live_cdn.settings.LIVE_CDN_ORIGIN_SECRET)).status_code == 200
        assert (await auth(c, "origin-secret-wrong")).status_code == 401
        assert (await auth(c, "")).status_code == 401
