"""A show published from BazzyBox is one title that both Bazzy TV and Bazzy Live list and play."""
import os
import tempfile
import uuid
from datetime import datetime, timedelta, timezone

_tmp = tempfile.mkdtemp()
os.environ.update({"DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/shared.db", "SECRET_KEY": "test-secret-" + "s" * 40, "SEED_DEMO": "false"})

import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402

from app.core.security import create_access_token  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import ContentCategory, ContentStatus, FilmmakerProfile, LiveState, Title, User  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
FAN, BAND, FM = (str(uuid.uuid4()) for _ in range(3))
NOW = datetime.now(timezone.utc)


def show(slug, **kw):
    tid = f"id-{slug}"
    d = dict(id=tid, slug=slug, title=slug, filmmaker_id=FM, category=ContentCategory.CONCERTS, status=ContentStatus.LIVE,
             hls_manifest_url=f"titles/{tid}/master.m3u8", is_free=True, rent_credits=0, buy_credits=0)
    return Title(**{**d, **kw})


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        db.add_all([User(id=FAN, email="fan@example.com", hashed_password="x", display_name="Fan"),
                    User(id=BAND, email="band@example.com", hashed_password="x", display_name="LEW")])
        await db.flush()
        db.add(FilmmakerProfile(id=FM, user_id=BAND))
        await db.flush()
        db.add_all([
            show("streamed", live_state=LiveState.ENDED, starts_at=NOW - timedelta(days=9)),
            show("published", starts_at=NOW - timedelta(days=3)),
            show("undated", published_at=NOW),                              # published before shows had dates
            show("converting", hls_manifest_url=None),
            show("in-review", status=ContentStatus.REVIEW),
            show("paid", is_free=False, rent_credits=200, starts_at=NOW - timedelta(days=5)),
            show("a-film", category=ContentCategory.ROMANCE),
        ])
        await db.commit()
    yield


def client(uid=FAN):
    h = {"Authorization": f"Bearer {create_access_token({'sub': uid, 'role': 'x'})}"} if uid else {}
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://live.bazzy.tv", headers=h)


async def test_live_lists_published_shows_with_its_replays_newest_first():
    async with client() as c:
        prev = (await c.get("/api/v1/titles/discover?previous=true&limit=48")).json()
        rails = (await c.get("/api/v1/live/home-rails")).json()
        shows = (await c.get("/api/v1/titles/discover?category=concerts&shows=true")).json()
    assert [t["slug"] for t in prev] == ["undated", "published", "paid", "streamed"]
    assert [t["slug"] for t in rails["concerts"]] == [t["slug"] for t in prev]
    assert {t["slug"] for t in shows} == {t["slug"] for t in prev}


async def test_bazzy_tv_lists_the_same_title():
    async with client() as c:
        row = (await c.get("/api/v1/titles/home-rails")).json()["live_concerts"]
    slugs = {t["slug"] for t in row}
    assert {"published", "undated", "paid"} <= slugs and "streamed" not in slugs
    assert next(t for t in row if t["slug"] == "published")["id"] == "id-published"


async def test_live_plays_the_same_files_and_keeps_the_rules():
    async with client() as c:
        r = await c.get("/api/v1/live/id-published/playback")
        assert r.status_code == 200 and r.json()["live_state"] == "ended"
        assert r.json()["hls_url"].startswith("/api/v1/stream/id-published/master.m3u8?t=")
        assert (await c.get("/api/v1/live/id-paid/playback")).status_code == 402      # still needs a rental
        assert (await c.get("/api/v1/live/id-a-film/playback")).status_code == 404    # films stay on Bazzy TV
        assert (await c.get("/api/v1/live/id-in-review/playback")).status_code == 404
    async with client(None) as c:
        assert (await c.get("/api/v1/live/id-published/playback")).status_code == 401  # replays need a login


async def test_removing_it_takes_it_off_both():
    async with client(BAND) as c:
        assert (await c.post("/api/v1/live/id-undated/remove")).status_code == 200
        assert "undated" not in {t["slug"] for t in (await c.get("/api/v1/titles/discover?previous=true")).json()}
        assert "undated" not in {t["slug"] for t in (await c.get("/api/v1/titles/home-rails")).json()["live_concerts"]}
