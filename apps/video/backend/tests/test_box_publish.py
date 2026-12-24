"""Publish to Bazzy TV from BazzyBox: a shared video becomes a pending title and is queued for transcoding."""
import asyncio
import os
import tempfile
import uuid

_tmp = tempfile.mkdtemp()
os.environ.update({
    "DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/boxpub.db",
    "SECRET_KEY": "test-secret-" + "b" * 40,
    "SEED_DEMO": "false",
    "UPLOAD_DIR": f"{_tmp}/uploads",
})

import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402

from app.core.security import create_access_token  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import ContentCategory, ContentStatus, Title, User  # noqa: E402
from app.services import box_import  # noqa: E402
from app.services.discovery_service import DiscoveryService  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
BAND, FILMMAKER = str(uuid.uuid4()), str(uuid.uuid4())
LINK = "https://box.bazzy.tv/p/AbCdEfGh1234"
VIDEO = b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 1000


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        db.add(User(id=BAND, email="band@example.com", hashed_password="x", display_name="Tuba Skinny", is_verified=True))
        db.add(User(id=FILMMAKER, email="fm@example.com", hashed_password="x", display_name="Ava", role="filmmaker", is_verified=True))
        await db.commit()
    yield


def client(uid):
    headers = {"Authorization": f"Bearer {create_access_token({'sub': uid, 'role': 'x'})}"}
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://video.bazzy.tv", headers=headers)


@pytest.fixture
def box(monkeypatch):
    """Fake BazzyBox: one shared link with a song and a concert video. Captures queued transcodes."""
    real = httpx.AsyncClient
    tsv = {"value": "0\taudio\t100\tintro.wav\n1\tvideo\t1016\tGreenhouse 12-17.mp4\n"}
    queued = []

    def handler(req: httpx.Request):
        assert req.url.host == "box.bazzy.tv"
        if req.url.path.endswith("/tracks.tsv"):
            return httpx.Response(200, text=tsv["value"])
        if req.url.path.startswith("/p/AbCdEfGh1234/t/1/"):
            return httpx.Response(200, content=VIDEO)
        return httpx.Response(404)

    def fake(*a, **kw):
        if kw.get("transport") is not None:      # the test's own ASGI client
            return real(*a, **kw)
        return real(transport=httpx.MockTransport(handler), **{k: v for k, v in kw.items() if k == "timeout"})

    from app.workers import transcode_worker
    monkeypatch.setattr(transcode_worker.transcode_title, "delay", lambda tid, path: queued.append((tid, path)))
    monkeypatch.setattr(httpx, "AsyncClient", fake)
    return {"tsv": tsv, "queued": queued}


async def test_concert_goes_to_live_concerts(box):
    async with client(BAND) as c:
        r = await c.post("/api/v1/titles/import/box", json={
            "url": LINK, "title": "Live at the Greenhouse", "destination": "live_concerts",
            "venue": "The Greenhouse", "show_date": "2026-12-17"})
    assert r.status_code == 202, r.text
    body = r.json()
    assert body["category"] == "concerts"
    async with AsyncSessionLocal() as db:
        t = await db.get(Title, body["title_id"])
        assert t.category == ContentCategory.CONCERTS and t.status == ContentStatus.PENDING
        assert t.live_state is None and t.performer_name == "Tuba Skinny" and t.venue == "The Greenhouse" and t.year == 2026
        assert t.filmmaker_id  # the band got a creator profile
    await asyncio.gather(*box_import._tasks)
    (tid, path), = box["queued"]
    assert tid == body["title_id"] and open(path, "rb").read() == VIDEO
    # Once approved it shows in Bazzy TV's Live Concerts row (not on Bazzy Live)
    async with AsyncSessionLocal() as db:
        t = await db.get(Title, tid)
        t.status = ContentStatus.LIVE
        await db.commit()
        rails = await DiscoveryService().get_home_rails(db)
        assert [x.id for x in rails["live_concerts"]] == [tid]


async def test_films_need_a_filmmaker_account(box):
    async with client(BAND) as c:
        r = await c.post("/api/v1/titles/import/box", json={"url": LINK, "title": "My Film", "destination": "films"})
    assert r.status_code == 403
    async with client(FILMMAKER) as c:
        r = await c.post("/api/v1/titles/import/box", json={"url": LINK, "title": "My Film", "destination": "films", "category": "documentary"})
        assert r.status_code == 202, r.text
        assert r.json()["category"] == "documentary"
        # A live category isn't a film category
        r = await c.post("/api/v1/titles/import/box", json={"url": LINK, "title": "X", "destination": "films", "category": "sound_baths"})
        assert r.status_code == 400


async def test_only_bazzybox_links_with_a_video(box):
    async with client(BAND) as c:
        r = await c.post("/api/v1/titles/import/box", json={"url": "https://evil.example/p/AbCdEfGh1234", "title": "X"})
        assert r.status_code == 400
        box["tsv"]["value"] = "0\taudio\t100\tintro.wav\n"
        r = await c.post("/api/v1/titles/import/box", json={"url": LINK, "title": "X"})
        assert r.status_code == 400 and "Bazzy Music" in r.json()["detail"]
