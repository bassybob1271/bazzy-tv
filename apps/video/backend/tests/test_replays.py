"""Ending a show turns its recording into the replay on the show's page; admins can take it down."""
import asyncio
import os
import subprocess
import tempfile
import time
import uuid
from pathlib import Path

_tmp = tempfile.mkdtemp()
os.environ.update({
    "DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/replays.db",
    "SECRET_KEY": "test-secret-" + "x" * 40,
    "SEED_DEMO": "false",
    "REDIS_URL": "redis://127.0.0.1:1/0",       # no Redis: the worker builds it itself
    "MEDIAMTX_HOOK_SECRET": "hook-secret",
    "INGEST_RTMP_URL": "rtmp://192.168.1.7/live",
    "LIVE_RECORDINGS_DIR": f"{_tmp}/recordings",
    "LIVE_REPLAYS_DIR": f"{_tmp}/replays",
    "B2_KEY_ID": "", "B2_APP_KEY": "", "B2_ENDPOINT": "",
})

import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402

from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import Title, User, UserRole  # noqa: E402
from app.core.security import create_access_token  # noqa: E402
from app.services import replay_service  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
ADMIN = str(uuid.uuid4())


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        db.add(User(id=ADMIN, email="boss@example.com", hashed_password="x", display_name="Bassy Bob",
                    role=UserRole.ADMIN, credit_balance=0))
        await db.commit()
    yield


def client():
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://live.bazzy.io",
        headers={"Authorization": f"Bearer {create_access_token({'sub': ADMIN, 'role': 'x'})}"},
    )


def _clip(path: Path, seconds: int, ended_at: float):
    path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["ffmpeg", "-nostdin", "-y", "-loglevel", "error",
                    "-f", "lavfi", "-i", f"testsrc=size=320x180:rate=30:duration={seconds}",
                    "-f", "lavfi", "-i", f"sine=frequency=440:duration={seconds}",
                    "-c:v", "libx264", "-preset", "ultrafast", "-g", "30", "-c:a", "aac", "-shortest",
                    "-movflags", "+frag_keyframe+empty_moov", str(path)], check=True)
    os.utime(path, (ended_at, ended_at))


def test_last_run_drops_earlier_test_runs():
    a, b, c = Path("a"), Path("b"), Path("c")
    spans = [(a, 0, 100), (b, 5000, 8600), (c, 8700, 9000)]   # a: a test hours earlier
    assert replay_service.last_run(spans) == [b, c]
    assert replay_service.last_run([]) == []


async def test_ending_a_show_builds_its_replay(monkeypatch):
    monkeypatch.setattr(replay_service, "SETTLE_S", 0)
    async with client() as c:
        r = await c.post("/api/v1/live/now", json={"title": "Phones night"})
        assert r.status_code == 201, r.text
        show = r.json()
        async with AsyncSessionLocal() as db:
            pid = (await db.get(Title, show["title_id"])).playback_id

        d = replay_service.rec_dir(pid)
        now = time.time()
        _clip(d / "2026-12-03_10-00-00-000000.mp4", 3, now - 6 * 3600)   # a soundcheck that morning
        _clip(d / "2026-12-04_20-00-00-000000.mp4", 8, now - 120)          # the show, hour one
        _clip(d / "2026-12-04_21-00-00-000000.mp4", 6, now - 60)           # …and after a short drop

        end = await c.post(f"/api/v1/live/{show["title_id"]}/end")
        assert end.status_code == 200, end.text
        assert end.json()["replay_state"] == "waiting"
        for _ in range(120):
            await asyncio.sleep(0.25)
            async with AsyncSessionLocal() as db:
                t = await db.get(Title, show["title_id"])
                if t.replay_state in ("ready", "failed", "none"):
                    break
        assert t.replay_state == "ready"
        assert t.hls_manifest_url == f"replay:{show["title_id"]}"

        pb = (await c.get(f"/api/v1/live/{show["title_id"]}/playback")).json()
        assert pb["live_state"] == "ended"
        assert pb["hls_url"].startswith(f"/api/v1/live/{show["title_id"]}/replay/master.m3u8?t=")

        pl = await c.get(pb["hls_url"])
        assert pl.status_code == 200
        segs = [ln for ln in pl.text.splitlines() if ln and not ln.startswith("#")]
        assert segs and all("?t=" in s for s in segs)
        dur = sum(float(ln.split(":")[1].rstrip(",")) for ln in pl.text.splitlines() if ln.startswith("#EXTINF"))
        assert 12 < dur < 16          # the two show files, not the soundcheck

        seg = await c.get(f"/api/v1/live/{show["title_id"]}/replay/{segs[0]}")
        assert seg.status_code == 200 and len(seg.content) > 1000

        bad = await c.get(f"/api/v1/live/{show["title_id"]}/replay/{segs[0].split('?')[0]}?t=nope")
        assert bad.status_code == 401
        sneaky = await c.get(f"/api/v1/live/{show["title_id"]}/replay/..%2Fx.ts?t={segs[0].split('t=')[1]}")
        assert sneaky.status_code == 404

        # Previous Shows lists it; the admin takes it down and it's gone from the list
        prev = (await c.get("/api/v1/titles/discover?previous=true")).json()
        assert any(x["id"] == show["title_id"] for x in prev)
        assert (await c.post(f"/api/v1/live/{show["title_id"]}/remove")).status_code == 200
        prev = (await c.get("/api/v1/titles/discover?previous=true")).json()
        assert not any(x["id"] == show["title_id"] for x in prev)


async def test_a_show_with_no_recording_says_so(monkeypatch):
    monkeypatch.setattr(replay_service, "SETTLE_S", 0)
    async with client() as c:
        show = (await c.post("/api/v1/live/now", json={"title": "Never went live"})).json()
        await c.post(f"/api/v1/live/{show["title_id"]}/end")
        for _ in range(40):
            await asyncio.sleep(0.25)
            async with AsyncSessionLocal() as db:
                t = await db.get(Title, show["title_id"])
                if t.replay_state not in ("waiting", "building"):
                    break
        assert t.replay_state == "none"
