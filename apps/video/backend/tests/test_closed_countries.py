"""No new accounts and no credit purchases from the EU or UK for now; everyone already in keeps their access."""
import os
import tempfile

os.environ.update({"DATABASE_URL": f"sqlite+aiosqlite:///{tempfile.mkdtemp()}/r.db", "SECRET_KEY": "test-secret-" + "r" * 40, "SEED_DEMO": "false"})

import httpx  # noqa: E402
import pytest  # noqa: E402
from fastapi import HTTPException  # noqa: E402
from sqlalchemy import func, select  # noqa: E402

from app.api.routes import social  # noqa: E402
from app.core.config import settings  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import User  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")


async def test_closed_countries(monkeypatch):
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    async def post(path, country, body, token=None):
        h = {"cf-ipcountry": country} if country else {}
        if token:
            h["Authorization"] = f"Bearer {token}"
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://video.bazzy.tv", headers=h) as c:
            return await c.post(f"/api/v1{path}", **({"data": body} if path.endswith("/token") else {"json": body}))

    who = lambda n: {"email": f"{n}@example.com", "password": "longenough1", "display_name": n}  # noqa: E731
    for country in ("FR", "DE", "GB", "NO", "RE", "ie"):
        r = await post("/auth/register", country, who("eu"))
        assert r.status_code == 451 and "isn't open" in r.json()["detail"], country
        assert (await post("/waitlist", country, {"email": "eu@example.com"})).status_code == 451
    async with AsyncSessionLocal() as db:
        assert (await db.execute(select(func.count(User.id)).where(User.email == "eu@example.com"))).scalar() == 0

    token = (await post("/auth/register", "US", who("us"))).json()["access_token"]
    assert (await post("/auth/register", None, who("local"))).status_code == 201
    assert (await post("/auth/register", "CA", who("ca"))).status_code == 201
    # a member travelling: signs in as usual, can't top up from there
    assert (await post("/auth/token", "FR", {"username": "us@example.com", "password": "longenough1"})).status_code == 200
    assert (await post("/wallet/checkout", "FR", {"tier": "starter"}, token)).status_code == 451
    assert (await post("/wallet/checkout", "US", {"tier": "starter"}, token)).status_code != 451

    # Google and Apple: existing members in, no new accounts
    async with AsyncSessionLocal() as db:
        with pytest.raises(HTTPException) as e:
            await social.link_or_create(db, "google", "g1", "new@example.com", True, "New", None, can_join=False)
        assert e.value.status_code == 451
        u = await social.link_or_create(db, "google", "g2", "us@example.com", True, "Us", None, can_join=False)
        assert u.email == "us@example.com"

    monkeypatch.setattr(settings, "CLOSED_COUNTRIES", "")
    assert (await post("/auth/register", "FR", who("later"))).status_code == 201
