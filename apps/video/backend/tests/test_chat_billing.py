"""Bazzy Chat pricing: 30 free minutes, the host keeps going with wallet credits, Chat Pass removes the limit."""
import os
import tempfile
import uuid
from datetime import datetime, timedelta, timezone

_tmp = tempfile.mkdtemp()
os.environ.update({
    "DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/chatbill.db",
    "SECRET_KEY": "test-secret-" + "x" * 40,
    "SEED_DEMO": "false",
    "CHAT_SITE_URL": "https://chat.bazzy.tv",
    "LIVEKIT_URL": "wss://meet.bazzy.tv",
    "LIVEKIT_API_KEY": "lk-key",
    "LIVEKIT_API_SECRET": "lk-secret-" + "y" * 30,
})

import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402
from sqlalchemy import select  # noqa: E402

from app.api.routes import chat as chat_routes  # noqa: E402
from app.api.routes.chat import extend_price  # noqa: E402
from app.core.security import create_access_token  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import ChatMeeting, CreditTransaction, User  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
HOST, POOR, OTHER = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
calls: list[str] = []


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        db.add(User(id=HOST, email="h@example.com", hashed_password="x", display_name="Host", credit_balance=1000))
        db.add(User(id=POOR, email="p@example.com", hashed_password="x", display_name="Poor", credit_balance=10))
        db.add(User(id=OTHER, email="o@example.com", hashed_password="x", display_name="Other", credit_balance=1300))
        await db.commit()
    yield


@pytest.fixture(autouse=True)
def fake_livekit(monkeypatch):
    async def people(room):
        return 7
    async def call(method, room, body):
        calls.append(method)
        return True
    monkeypatch.setattr(chat_routes, "livekit_people", people)
    monkeypatch.setattr(chat_routes, "livekit_call", call)


def client(uid=None):
    headers = {"Authorization": f"Bearer {create_access_token({'sub': uid, 'role': 'x'})}"} if uid else {}
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://chat.bazzy.tv", headers=headers)


async def shift(code: str, minutes: int):
    """Move the meeting's clock back, as if `minutes` had passed."""
    async with AsyncSessionLocal() as db:
        m = (await db.execute(select(ChatMeeting).where(ChatMeeting.code == code))).scalar_one()
        m.paid_until = m.paid_until.replace(tzinfo=m.paid_until.tzinfo or timezone.utc) - timedelta(minutes=minutes)
        await db.commit()


async def balance(uid):
    async with AsyncSessionLocal() as db:
        return (await db.get(User, uid)).credit_balance


def test_price_bands():
    assert extend_price(2, 60) == 25       # $0.25/hour one-to-one
    assert extend_price(1, 15) == 7        # rounded up to whole credits
    assert extend_price(5, 60) == 75
    assert extend_price(7, 15) == 38       # 10 people band: $1.50/hour
    assert extend_price(25, 60) == 300
    assert extend_price(50, 30) == 300
    assert extend_price(80, 60) == 1200


async def test_free_session_then_keep_going():
    async with client(HOST) as host, client(OTHER) as other, client() as guest:
        code = (await host.post("/api/v1/chat/meetings", json={"title": "Band call"})).json()["code"]
        j = (await host.post(f"/api/v1/chat/meetings/{code}/join", json={})).json()
        t = j["time"]
        assert t["unlimited"] is False and 29 * 60 < t["seconds_left"] <= 30 * 60

        q = (await guest.get(f"/api/v1/chat/meetings/{code}/extend")).json()
        assert q["people"] == 7 and q["options"][0] == {"minutes": 15, "credits": 38}

        assert (await other.post(f"/api/v1/chat/meetings/{code}/extend", json={"minutes": 15})).status_code == 403
        assert (await host.post(f"/api/v1/chat/meetings/{code}/extend", json={"minutes": 20})).status_code == 400

        r = await host.post(f"/api/v1/chat/meetings/{code}/extend", json={"minutes": 30})
        assert r.status_code == 200, r.text
        assert r.json()["charged"] == 75 and r.json()["credit_balance"] == 925
        assert 59 * 60 < r.json()["time"]["seconds_left"] <= 60 * 60
        async with AsyncSessionLocal() as db:
            txns = (await db.execute(select(CreditTransaction).where(CreditTransaction.user_id == HOST))).scalars().all()
            assert [t.credits_delta for t in txns] == [-75] and "30 more minutes" in txns[0].description

        # time runs out; the grace minutes pass; the next check closes the room
        await shift(code, 63)
        calls.clear()
        t = (await guest.get(f"/api/v1/chat/meetings/{code}/time")).json()
        assert t.get("closed") is True and "DeleteRoom" in calls
        assert (await host.post(f"/api/v1/chat/meetings/{code}/extend", json={"minutes": 15})).status_code == 409

        # today's free meeting is used: a guest can't reopen it; the host gets a few minutes to add time
        r = await guest.post(f"/api/v1/chat/meetings/{code}/join", json={"name": "Sam"})
        assert r.status_code == 402 and "today's free meeting" in r.json()["detail"]
        code2 = (await host.post("/api/v1/chat/meetings", json={})).json()["code"]
        assert (await guest.post(f"/api/v1/chat/meetings/{code2}/join", json={"name": "Sam"})).status_code == 402
        j = (await host.post(f"/api/v1/chat/meetings/{code2}/join", json={})).json()
        assert j["time"]["free_session"] is False and j["time"]["seconds_left"] <= 60
        assert (await host.get("/api/v1/chat/pass")).json()["free_today_available"] is False
        r = await host.post(f"/api/v1/chat/meetings/{code2}/extend", json={"minutes": 60})
        assert r.json()["charged"] == 150 and r.json()["time"]["seconds_left"] > 60 * 60
        # with paid time running, guests get in
        assert (await guest.post(f"/api/v1/chat/meetings/{code2}/join", json={"name": "Sam"})).status_code == 200


async def test_not_enough_credits():
    async with client(POOR) as poor:
        code = (await poor.post("/api/v1/chat/meetings", json={})).json()["code"]
        await poor.post(f"/api/v1/chat/meetings/{code}/join", json={})
        r = await poor.post(f"/api/v1/chat/meetings/{code}/extend", json={"minutes": 60})
        assert r.status_code == 402 and "150 credits" in r.json()["detail"]
        assert await balance(POOR) == 10
        assert (await poor.post("/api/v1/chat/pass")).status_code == 402


async def test_chat_pass_removes_limit():
    async with client(OTHER) as other, client() as guest:
        assert (await other.get("/api/v1/chat/pass")).json()["active"] is False
        r = await other.post("/api/v1/chat/pass")
        assert r.status_code == 200 and r.json()["credit_balance"] == 701
        first_end = datetime.fromisoformat(r.json()["expires_at"])
        # buying again stacks 30 more days after the first pass
        r2 = await other.post("/api/v1/chat/pass")
        assert datetime.fromisoformat(r2.json()["expires_at"]) - first_end == timedelta(days=30)
        assert (await other.get("/api/v1/chat/pass")).json()["active"] is True

        code = (await other.post("/api/v1/chat/meetings", json={})).json()["code"]
        j = (await guest.post(f"/api/v1/chat/meetings/{code}/join", json={"name": "Kim"})).json()
        assert j["time"]["unlimited"] is True
        await shift(code, 45)
        calls.clear()
        t = (await guest.get(f"/api/v1/chat/meetings/{code}/time")).json()
        assert t["unlimited"] is True and not t.get("closed") and "DeleteRoom" not in calls
        r = await other.post(f"/api/v1/chat/meetings/{code}/extend", json={"minutes": 15})
        assert r.json()["charged"] == 0
