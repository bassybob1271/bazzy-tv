"""Ticket prices for live shows: free, or $10 and up; joining late costs the same as the ticket."""
import os
import tempfile
import uuid
from datetime import datetime, timezone

_tmp = tempfile.mkdtemp()
os.environ.update({
    "DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/tickets.db",
    "SECRET_KEY": "test-secret-" + "x" * 40,
    "SEED_DEMO": "false",
    "UPLOAD_DIR": f"{_tmp}/uploads",
    "PUBLIC_URL": "https://video.bazzy.tv",
})

import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402

from app.core.security import create_access_token  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import LiveState, Title, User, UserRole  # noqa: E402
from app.services.credit_service import creator_share  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
ADMIN, FAN = str(uuid.uuid4()), str(uuid.uuid4())
WHEN = "2027-02-10T01:00:00Z"


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        db.add(User(id=ADMIN, email="boss@example.com", hashed_password="x", display_name="Boss", role=UserRole.ADMIN, credit_balance=0))
        db.add(User(id=FAN, email="fan@example.com", hashed_password="x", display_name="Fan", credit_balance=5000))
        await db.commit()
    yield


def client(uid: str):
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://video.bazzy.tv",
        headers={"Authorization": f"Bearer {create_access_token({'sub': uid, 'role': 'x'})}"},
    )


async def stored(tid: str) -> Title:
    async with AsyncSessionLocal() as db:
        return await db.get(Title, tid)


async def change(tid: str, **values):
    async with AsyncSessionLocal() as db:
        t = await db.get(Title, tid)
        for k, v in values.items():
            setattr(t, k, v)
        await db.commit()


async def test_a_ticket_is_free_or_ten_dollars_and_up():
    async with client(ADMIN) as c:
        for path, body in (("/api/v1/live/", {"title": "Low", "starts_at": WHEN}), ("/api/v1/live/now", {"title": "Low", "is_free": False})):
            for price in (0, 200, 999):
                r = await c.post(path, json={**body, "rent_credits": price})
                assert r.status_code == 400 and "$10" in r.json()["detail"], r.text
            default = await stored((await c.post(path, json=body)).json()["title_id"])
            assert (default.rent_credits, default.buy_credits) == (1000, 1000)
            free = await stored((await c.post(path, json={**body, "is_free": True, "rent_credits": 0})).json()["title_id"])
            assert (free.rent_credits, free.buy_credits, free.is_free, free.join_credits) == (0, 0, True, 0)
            high = await stored((await c.post(path, json={**body, "rent_credits": 2500})).json()["title_id"])
            assert (high.rent_credits, high.buy_credits) == (2500, 2500)


async def test_an_older_cheaper_show_keeps_its_price_until_it_changes():
    async with client(ADMIN) as c:
        tid = (await c.post("/api/v1/live/", json={"title": "Old", "starts_at": WHEN})).json()["title_id"]
        await change(tid, rent_credits=200, buy_credits=800)
        assert (await c.patch(f"/api/v1/live/{tid}", json={"venue": "Greenhouse BK", "rent_credits": 200})).status_code == 200
        assert (await stored(tid)).rent_credits == 200
        assert (await c.patch(f"/api/v1/live/{tid}", json={"rent_credits": 300})).status_code == 400
        assert (await c.patch(f"/api/v1/live/{tid}", json={"rent_credits": 1200})).status_code == 200
        t = await stored(tid)
        assert (t.rent_credits, t.buy_credits) == (1200, 1200)


async def test_joining_late_costs_the_ticket_and_pays_the_artist():
    async with client(ADMIN) as c:
        tid = (await c.post("/api/v1/live/now", json={"title": "On air", "is_free": False})).json()["title_id"]
    await change(tid, live_state=LiveState.ON_AIR, starts_at=datetime.now(timezone.utc))
    async with client(FAN) as c:
        r = await c.post(f"/api/v1/live/{tid}/join")
        assert r.status_code == 200 and r.json()["credits"] == 1000, r.text
        again = await c.post(f"/api/v1/live/{tid}/join")
        assert again.status_code == 200 and again.json()["credits"] == 0  # a ticket holder never pays twice
    async with AsyncSessionLocal() as db:
        assert (await db.get(User, FAN)).credit_balance == 4000
    assert creator_share(1000) == 720


async def test_the_replay_is_cheaper_once_the_show_has_ended():
    other = str(uuid.uuid4())
    async with AsyncSessionLocal() as db:
        db.add(User(id=other, email="late@example.com", hashed_password="x", display_name="Late", credit_balance=5000))
        await db.commit()
    async with client(ADMIN) as c:
        made = (await c.post("/api/v1/live/now", json={"title": "Encore", "is_free": False, "rent_credits": 1500})).json()
    tid, slug = made["title_id"], made["slug"]
    async with client(other) as c:
        for state, price in ((LiveState.SCHEDULED, 1500), (LiveState.ON_AIR, 1500), (LiveState.ENDED, 500)):
            await change(tid, live_state=state)
            shown = await c.get(f"/api/v1/titles/{slug}")
            assert shown.status_code == 200 and shown.json()["rent_credits"] == price, shown.text
        r = await c.post(f"/api/v1/titles/{tid}/rent")
        assert r.status_code == 200 and r.json()["charged"], r.text
    async with AsyncSessionLocal() as db:
        assert (await db.get(User, other)).credit_balance == 4500
    assert (await stored(tid)).rent_credits == 1500      # the artist's own ticket price isn't touched
    await change(tid, rent_credits=200)
    assert (await stored(tid)).price_now == 500          # an older $2 show: the replay is still $5
    await change(tid, live_state=None, rent_credits=2000)
    assert (await stored(tid)).price_now == 2000         # not a streamed show: the price that was set


async def test_a_show_can_switch_between_free_and_ticket():
    async with client(ADMIN) as c:
        tid = (await c.post("/api/v1/live/", json={"title": "Switch", "starts_at": WHEN, "is_free": True})).json()["title_id"]
        url = f"/api/v1/live/{tid}"
        assert (await c.patch(url, json={"is_free": False, "rent_credits": 200})).status_code == 400
        assert (await stored(tid)).is_free is True
        assert (await c.patch(url, json={"is_free": True, "rent_credits": 1000, "venue": "Greenhouse BK"})).status_code == 200
        assert (await stored(tid)).rent_credits == 0          # still free: the unused price is ignored
        assert (await c.patch(url, json={"is_free": False, "rent_credits": 1200})).status_code == 200
        t = await stored(tid)
        assert (t.is_free, t.rent_credits, t.buy_credits) == (False, 1200, 1200)
        assert (await c.patch(url, json={"is_free": True})).status_code == 200
        t = await stored(tid)
        assert (t.is_free, t.rent_credits, t.buy_credits) == (True, 0, 0)
        # Once a ticket has sold, it can't turn free under the people who paid.
        sold = (await c.post("/api/v1/live/now", json={"title": "Sold", "is_free": False})).json()["title_id"]
        buyer = str(uuid.uuid4())
        async with AsyncSessionLocal() as db:
            db.add(User(id=buyer, email="buyer@example.com", hashed_password="x", display_name="Buyer", credit_balance=2000))
            await db.commit()
        async with client(buyer) as b:
            assert (await b.post(f"/api/v1/titles/{sold}/rent")).status_code == 200
        assert (await c.patch(f"/api/v1/live/{sold}", json={"is_free": True})).status_code == 409
