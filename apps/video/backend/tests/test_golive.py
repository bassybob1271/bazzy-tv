"""Go live now: an instant show with its server and key; trusted creators skip review."""
import os
import tempfile
import uuid

_tmp = tempfile.mkdtemp()
os.environ.update({
    "DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/golive.db",
    "SECRET_KEY": "test-secret-" + "x" * 40,
    "SEED_DEMO": "false",
    "UPLOAD_DIR": f"{_tmp}/uploads",
    "PUBLIC_URL": "https://video.bazzy.tv",
    "MEDIAMTX_HOOK_SECRET": "hook-secret",
    "INGEST_RTMP_URL": "rtmp://192.168.1.20/live",
    "INGEST_RTMP_ALT_URLS": "rtmp://Greens-Mac-mini-9.local/live",
})

import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402

from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import User, UserRole  # noqa: E402
from app.core.security import create_access_token  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
ADMIN, NEWBIE = str(uuid.uuid4()), str(uuid.uuid4())


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        db.add(User(id=ADMIN, email="boss@example.com", hashed_password="x", display_name="Bassy Bob", role=UserRole.ADMIN, credit_balance=0))
        db.add(User(id=NEWBIE, email="new@example.com", hashed_password="x", display_name="New Band", credit_balance=0))
        await db.commit()
    yield


def client(uid: str):
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://video.bazzy.tv",
        headers={"Authorization": f"Bearer {create_access_token({'sub': uid, 'role': 'x'})}"},
    )


async def test_admin_goes_live_at_once_and_the_key_publishes():
    async with client(ADMIN) as c:
        r = await c.post("/api/v1/live/now", json={})
        assert r.status_code == 201, r.text
        body = r.json()
        assert body["status"] == "live"
        ing = body["ingest"]
        assert ing["server_url"] == "rtmp://192.168.1.20/live"
        assert ing["other_servers"] == ["rtmp://Greens-Mac-mini-9.local/live"]
        path, key = ing["stream_key"].split("?key=")
        auth = await c.post("/api/v1/live/ingest/auth?secret=hook-secret",
                            json={"action": "publish", "path": f"live/{path}", "query": f"key={key}", "ip": "192.168.1.30", "protocol": "rtmp"})
        assert auth.status_code == 200
        bad = await c.post("/api/v1/live/ingest/auth?secret=hook-secret",
                           json={"action": "publish", "path": f"live/{path}", "query": "key=nope", "ip": "192.168.1.30", "protocol": "rtmp"})
        assert bad.status_code == 401
        mine = (await c.get("/api/v1/live/mine")).json()
        assert any(s["title"] == "Bassy Bob — live now" for s in mine)


async def test_a_new_creator_waits_for_review():
    async with client(NEWBIE) as c:
        r = await c.post("/api/v1/live/now", json={"title": "Garage set", "is_free": False, "rent_credits": 1500})
        assert r.status_code == 201, r.text
        assert r.json()["status"] == "review"
        path, key = r.json()["ingest"]["stream_key"].split("?key=")
        auth = await c.post("/api/v1/live/ingest/auth?secret=hook-secret",
                            json={"action": "publish", "path": f"live/{path}", "query": f"key={key}", "ip": "10.0.0.5", "protocol": "rtmp"})
        assert auth.status_code == 401  # not approved yet


async def test_loopback_alone_is_no_pass():
    """A studio relay through the tunnel arrives from 127.0.0.1: it can't watch or take over the reel."""
    async with client(ADMIN) as c:
        r = (await c.post("/api/v1/live/now", json={})).json()
        pid = r["ingest"]["playback_id"]
        async def auth(action, path, query=""):
            return (await c.post("/api/v1/live/ingest/auth?secret=hook-secret",
                                 json={"action": action, "path": path, "query": query, "ip": "127.0.0.1", "protocol": "rtmp"})).status_code
        assert await auth("read", f"live/{pid}") == 401
        assert await auth("publish", "reel") == 401
        assert await auth("read", f"live/{pid}", "internal=hook-secret") == 200
        assert await auth("publish", "reel", "internal=hook-secret") == 200
        assert await auth("publish", f"live/{pid}_preview", "internal=hook-secret") == 200


async def test_delete_takes_a_show_off_the_site_and_the_dashboard():
    async with client(ADMIN) as c:
        r = (await c.post("/api/v1/live/now", json={"title": "Old night"})).json()
        tid, slug = r["title_id"], r["slug"]
        assert (await c.post(f"/api/v1/live/{tid}/remove")).status_code == 200
        mine = {s["id"]: s for s in (await c.get("/api/v1/live/mine")).json()}
        assert tid not in mine          # gone from the dashboard: deleting is final for the artist
        # The record stays (ticket and payout history); an admin can still bring it back
        assert (await c.post(f"/api/v1/live/{tid}/restore")).status_code == 200
        mine = {s["id"]: s for s in (await c.get("/api/v1/live/mine")).json()}
        assert mine[tid]["status"] == "live"
    async with client(NEWBIE) as c:
        assert (await c.post(f"/api/v1/live/{tid}/remove")).status_code == 404  # not theirs


async def test_add_to_slider_limits_the_slider_to_promoted_shows():
    async with client(ADMIN) as c:
        a = (await c.post("/api/v1/live/now", json={"title": "Promo A"})).json()["title_id"]
        b = (await c.post("/api/v1/live/now", json={"title": "Plain B"})).json()["title_id"]
        def names(rails): return {t["title"] for t in rails["upcoming"]}
        before = names((await c.get("/api/v1/live/home-rails")).json())
        assert {"Promo A", "Plain B"} <= before
        assert (await c.post(f"/api/v1/live/{a}/slider", json={"on": True})).json() == {"on_slider": True}
        after = names((await c.get("/api/v1/live/home-rails")).json())
        assert "Promo A" in after and "Plain B" not in after
        await c.post(f"/api/v1/live/{a}/slider", json={"on": False})
        assert "Plain B" in names((await c.get("/api/v1/live/home-rails")).json())


async def test_a_show_that_never_went_on_air_leaves_the_show_lists():
    """Discover and "More livestreams" drop it 6 hours after its start, like the slider does."""
    from datetime import datetime, timedelta, timezone
    from sqlalchemy import update
    from app.db.database import AsyncSessionLocal
    from app.models.models import LiveState, Title
    now = datetime.now(timezone.utc)
    async with client(ADMIN) as c:
        async def show(name, hours, state):
            tid = (await c.post("/api/v1/live/now", json={"title": name})).json()["title_id"]
            async with AsyncSessionLocal() as db:
                await db.execute(update(Title).where(Title.id == tid)
                                 .values(starts_at=now + timedelta(hours=hours), live_state=state))
                await db.commit()
        await show("List stale", -24, LiveState.SCHEDULED)
        await show("List late", -2, LiveState.SCHEDULED)
        await show("List soon", 48, LiveState.SCHEDULED)
        await show("List long show", -24, LiveState.ON_AIR)
        await show("List ended", -24, LiveState.ENDED)
        for q in ("category=concerts", "mood=List", ""):
            r = await c.get(f"/api/v1/titles/discover?shows=true&limit=100&{q}")
            names = {t["title"] for t in r.json() if t["title"].startswith("List ")}
            assert names == {"List late", "List soon", "List long show", "List ended"}, q


JPEG = b"\xff\xd8\xff\xe0" + b"0" * 200


async def test_edit_a_scheduled_show_and_add_its_photo():
    async with client(ADMIN) as c:
        r = await c.post("/api/v1/live/", json={"title": "Winter night", "starts_at": "2027-01-10T01:00:00Z", "rent_credits": 1000})
        assert r.status_code == 201, r.text
        tid, slug = r.json()["title_id"], r.json()["slug"]
        key = r.json()["ingest"]["stream_key"]
        e = await c.patch(f"/api/v1/live/{tid}", json={"title": " Winter night II ", "venue": "Greenhouse BK",
                                                      "starts_at": "2027-01-11T01:00:00Z", "rent_credits": 1500})
        assert e.status_code == 200, e.text
        assert e.json()["slug"] == slug  # links already shared keep working
        s = {x["id"]: x for x in (await c.get("/api/v1/live/mine")).json()}[tid]
        assert (s["title"], s["venue"], s["rent_credits"]) == ("Winter night II", "Greenhouse BK", 1500)
        assert s["starts_at"].startswith("2027-01-11T01:00") and s["ingest"]["stream_key"] == key
        assert (await c.patch(f"/api/v1/live/{tid}", json={"title": "   "})).status_code == 400
        assert (await c.patch(f"/api/v1/live/{tid}", json={"rent_credits": -5})).status_code == 422
        assert (await c.patch(f"/api/v1/live/{tid}", json={"category": "horror"})).status_code in (400, 422)

        p = await c.post(f"/api/v1/live/{tid}/poster", files={"file": ("IMG_1.HEIC", JPEG, "image/heic")})
        assert p.status_code == 200, p.text
        url = p.json()["poster_url"]
        assert url.endswith(".jpg")
        assert {x["id"]: x for x in (await c.get("/api/v1/live/mine")).json()}[tid]["poster_url"] == url
        bad = await c.post(f"/api/v1/live/{tid}/poster", files={"file": ("x.jpg", b"<svg onload=1>", "image/jpeg")})
        assert bad.status_code == 400
        big = await c.post(f"/api/v1/live/{tid}/poster", files={"file": ("x.jpg", JPEG + b"0" * (15 * 1024 * 1024), "image/jpeg")})
        assert big.status_code == 413
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://video.bazzy.tv") as anyone:
        img = await anyone.get(url)
        assert img.status_code == 200 and img.content == JPEG and img.headers["content-type"] == "image/jpeg"
        assert (await anyone.get(f"/api/v1/live/posters/{tid}/..%2F..%2Fgolive.db")).status_code == 404
        assert (await anyone.patch(f"/api/v1/live/{tid}", json={"title": "x"})).status_code == 401
    async with client(NEWBIE) as c:
        assert (await c.patch(f"/api/v1/live/{tid}", json={"title": "mine now"})).status_code == 404
        assert (await c.post(f"/api/v1/live/{tid}/poster", files={"file": ("x.jpg", JPEG, "image/jpeg")})).status_code == 404


async def test_a_started_show_keeps_its_time_but_can_be_renamed():
    async with client(ADMIN) as c:
        r = (await c.post("/api/v1/live/now", json={"title": "Tonight"})).json()
        tid, path = r["title_id"], r["ingest"]["playback_id"]
        assert (await c.post(f"/api/v1/live/ingest/hook?secret=hook-secret&event=ready&path=live/{path}")).status_code == 200
        assert (await c.patch(f"/api/v1/live/{tid}", json={"starts_at": "2027-02-01T01:00:00Z"})).status_code == 409
        assert (await c.patch(f"/api/v1/live/{tid}", json={"title": "Tonight, live"})).status_code == 200


async def test_srt_publishes_with_the_same_key(monkeypatch):
    from app.core.config import settings
    monkeypatch.setattr(settings, "INGEST_SRT_URL", "srt://srt.bazzy.tv:8890")
    async with client(ADMIN) as c:
        r = await c.post("/api/v1/live/now", json={"title": "SRT set"})
        assert r.status_code == 201, r.text
        srt = r.json()["ingest"]["srt"]
        assert srt["host"] == "srt.bazzy.tv" and srt["port"] == 8890 and srt["latency_ms"] == 2000
        _, path, user, key = srt["streamid"].split(":", 3)
        assert srt["url"].startswith("srt://srt.bazzy.tv:8890?streamid=publish:live/")
        ok = await c.post("/api/v1/live/ingest/auth?secret=hook-secret",
                          json={"action": "publish", "path": path, "user": user, "password": key, "ip": "203.0.113.9", "protocol": "srt"})
        assert ok.status_code == 200
        bad = await c.post("/api/v1/live/ingest/auth?secret=hook-secret",
                           json={"action": "publish", "path": path, "user": user, "password": "nope", "ip": "203.0.113.9", "protocol": "srt"})
        assert bad.status_code == 401


async def test_viewers_get_the_quality_ladder_only_while_it_runs(monkeypatch):
    import app.api.routes.live as live
    async with client(ADMIN) as c:
        r = await c.post("/api/v1/live/now", json={"title": "Ladder set", "is_free": True})
        tid = r.json()["title_id"]
        pid = r.json()["ingest"]["playback_id"]
        auth = await c.post("/api/v1/live/ingest/hook?event=ready&path=live/" + pid + "&secret=hook-secret")
        assert auth.status_code in (200, 204), auth.text
        plain = (await c.get(f"/api/v1/live/{tid}/playback")).json()
        assert plain["hls_url"].endswith(f"/live/{pid}/index.m3u8")   # no ladder set up: the single stream

        async def running(_pid):
            return True
        monkeypatch.setattr(live, "_abr_ready", running)
        abr = (await c.get(f"/api/v1/live/{tid}/playback")).json()
        assert abr["hls_url"].endswith(f"/abr/live/{pid}/master.m3u8") and abr["token"]
