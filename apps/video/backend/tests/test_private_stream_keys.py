"""Public listings never carry a show's stream key: whoever has it can broadcast on that show."""
import os
import tempfile

os.environ.update({"DATABASE_URL": f"sqlite+aiosqlite:///{tempfile.mkdtemp()}/keys.db", "SECRET_KEY": "test-secret-" + "k" * 40, "SEED_DEMO": "false"})

import httpx  # noqa: E402
import pytest  # noqa: E402

from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import ContentCategory, ContentStatus, LiveState, Title  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")


async def test_listings_leave_the_stream_key_out():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    base = dict(category=ContentCategory.CONCERTS, status=ContentStatus.LIVE, stream_key="PRIVATE-KEY")
    async with AsyncSessionLocal() as db:
        db.add_all([Title(id="on", title="On", slug="on", live_state=LiveState.ON_AIR, playback_id="p1", **base),
                    Title(id="over", title="Over", slug="over", live_state=LiveState.ENDED, playback_id="p2", **base),
                    Title(id="film", title="Film", slug="film", **base), Title(id="film2", title="Film 2", slug="film2", **base)])
        await db.commit()
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://live.bazzy.tv") as c:
        for path in ("discover?shows=true", "discover?previous=true", "discover?category=concerts&shows=true", "discover?mood=on&shows=true",
                     "discover", "home-rails", "film/because-you-watched", "on", ""):
            r = await c.get(f"/api/v1/titles/{path}")
            assert r.status_code == 200 and '"title"' in r.text, path
            assert "PRIVATE-KEY" not in r.text and "stream_key" not in r.text, path
