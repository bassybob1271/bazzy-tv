"""Bazzy Chat: hosts create meetings, members and guests get LiveKit passes, hosts lock and end them."""
import os
import tempfile
import uuid

_tmp = tempfile.mkdtemp()
os.environ.update({
    "DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/chat.db",
    "SECRET_KEY": "test-secret-" + "x" * 40,
    "SEED_DEMO": "false",
    "PUBLIC_URL": "https://video.bazzy.tv",
    "CHAT_SITE_URL": "https://chat.bazzy.tv",
    "LIVEKIT_URL": "wss://meet.bazzy.tv",
    "LIVEKIT_API_KEY": "lk-key",
    "LIVEKIT_API_SECRET": "lk-secret-" + "y" * 30,
})

import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402
from jose import jwt  # noqa: E402

from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import User  # noqa: E402
from app.core.security import create_access_token  # noqa: E402
from app.core.config import settings  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
HOST, MEMBER = str(uuid.uuid4()), str(uuid.uuid4())


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        db.add(User(id=HOST, email="bob@example.com", hashed_password="x", display_name="Bassy Bob", credit_balance=0))
        db.add(User(id=MEMBER, email="fan@example.com", hashed_password="x", display_name="Fan", credit_balance=0))
        await db.commit()
    yield


def client(uid: str | None = None):
    headers = {"Authorization": f"Bearer {create_access_token({'sub': uid, 'role': 'x'})}"} if uid else {}
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://chat.bazzy.tv", headers=headers)


async def give_free_meeting_back():
    """These tests open many meetings for one host; pricing (one free meeting a day) has its own tests."""
    from sqlalchemy import delete
    from app.models.models import ChatFreeDay
    async with AsyncSessionLocal() as db:
        await db.execute(delete(ChatFreeDay))
        await db.commit()


def lk_claims(token: str) -> dict:
    return jwt.decode(token, settings.LIVEKIT_API_SECRET, algorithms=["HS256"])


async def test_config_reports_enabled():
    async with client() as c:
        assert (await c.get("/api/v1/chat/config")).json()["enabled"] is True


async def test_full_meeting_flow():
    async with client(HOST) as host, client(MEMBER) as member, client() as guest:
        r = await host.post("/api/v1/chat/meetings", json={"title": "Mix notes"})
        assert r.status_code == 201, r.text
        m = r.json()
        code = m["code"]
        assert m["is_host"] and m["link"] == f"https://chat.bazzy.tv/m/{code}"
        assert any(x["code"] == code for x in (await host.get("/api/v1/chat/meetings/mine")).json())

        # Host pass is a room admin; a member's isn't
        h = (await host.post(f"/api/v1/chat/meetings/{code}/join", json={})).json()
        assert h["is_host"] and h["url"] == "wss://meet.bazzy.tv"
        hc = lk_claims(h["token"])
        assert hc["iss"] == "lk-key" and hc["video"]["roomAdmin"] is True and hc["video"]["room"].startswith("chat-")
        mc = lk_claims((await member.post(f"/api/v1/chat/meetings/{code}/join", json={})).json()["token"])
        assert mc["name"] == "Fan" and mc["video"]["roomAdmin"] is False and mc["video"]["room"] == hc["video"]["room"]

        # Guests need a name, and only get in while guests are allowed
        assert (await guest.post(f"/api/v1/chat/meetings/{code}/join", json={})).status_code == 400
        g = await guest.post(f"/api/v1/chat/meetings/{code}/join", json={"name": "Engineer"})
        assert g.status_code == 200 and g.json()["name"] == "Engineer (guest)"
        assert (await member.patch(f"/api/v1/chat/meetings/{code}", json={"guests_allowed": False})).status_code == 403
        assert (await host.patch(f"/api/v1/chat/meetings/{code}", json={"guests_allowed": False})).status_code == 200
        assert (await guest.post(f"/api/v1/chat/meetings/{code}/join", json={"name": "Engineer"})).status_code == 401

        # Lock keeps everyone but the host out
        await host.patch(f"/api/v1/chat/meetings/{code}", json={"locked": True})
        assert (await member.post(f"/api/v1/chat/meetings/{code}/join", json={})).status_code == 423
        assert (await host.post(f"/api/v1/chat/meetings/{code}/join", json={})).status_code == 200

        # Only the host ends it; then nobody joins
        assert (await member.post(f"/api/v1/chat/meetings/{code}/end")).status_code == 403
        assert (await host.post(f"/api/v1/chat/meetings/{code}/end")).json()["ended"] is True
        assert (await host.post(f"/api/v1/chat/meetings/{code}/join", json={})).status_code == 410
        assert (await guest.get(f"/api/v1/chat/meetings/{code}")).json()["ended"] is True


async def test_unknown_code_and_signed_out_create():
    async with client() as c:
        assert (await c.get("/api/v1/chat/meetings/nope-nope-nop")).status_code == 404
        assert (await c.post("/api/v1/chat/meetings", json={})).status_code == 401


async def test_scheduled_time_round_trips_as_utc():
    async with client(HOST) as host:
        m = (await host.post("/api/v1/chat/meetings", json={"title": "Later", "starts_at": "2026-12-04T19:30:00.000Z"})).json()
        assert m["starts_at"] == "2026-12-04T19:30:00+00:00"
        again = (await host.get(f"/api/v1/chat/meetings/{m['code']}")).json()
        assert again["starts_at"] == "2026-12-04T19:30:00+00:00"
        # a time sent with another offset is stored and returned as the same moment in UTC
        n = (await host.post("/api/v1/chat/meetings", json={"title": "NY", "starts_at": "2026-12-04T14:30:00-05:00"})).json()
        assert n["starts_at"] == "2026-12-04T19:30:00+00:00"


async def test_remove_clear_and_auto_tidy():
    from datetime import datetime, timedelta, timezone
    from app.models.models import ChatMeeting
    async with client(HOST) as host:
        a = (await host.post("/api/v1/chat/meetings", json={"title": "Keep"})).json()["code"]
        b = (await host.post("/api/v1/chat/meetings", json={"title": "Remove me"})).json()["code"]
        # old ones made directly in the database: a scheduled one from 2 days ago and a 3-day-old instant one
        async with AsyncSessionLocal() as db:
            db.add(ChatMeeting(code="old-sche-dul", title="Old scheduled", host_id=HOST,
                               starts_at=datetime.now(timezone.utc) - timedelta(days=2)))
            db.add(ChatMeeting(code="old-inst-ant", title="Old instant", host_id=HOST,
                               created_at=datetime.now(timezone.utc) - timedelta(days=3)))
            await db.commit()
        codes = [m["code"] for m in (await host.get("/api/v1/chat/meetings/mine")).json()]
        assert a in codes and b in codes and "old-sche-dul" not in codes and "old-inst-ant" not in codes

        assert (await host.post(f"/api/v1/chat/meetings/{b}/end")).status_code == 200      # Remove
        codes = [m["code"] for m in (await host.get("/api/v1/chat/meetings/mine")).json()]
        assert b not in codes and a in codes

        assert (await host.post("/api/v1/chat/meetings/clear")).json()["cleared"] >= 1      # Clear all
        assert (await host.get("/api/v1/chat/meetings/mine")).json() == []


async def test_calendar_file():
    async with client(HOST) as host, client() as anyone:
        code = (await host.post("/api/v1/chat/meetings", json={"title": "Mix, notes; v2", "starts_at": "2026-12-04T19:30:00Z"})).json()["code"]
        r = await anyone.get(f"/api/v1/chat/meetings/{code}/calendar.ics")
        assert r.status_code == 200 and r.headers["content-type"].startswith("text/calendar")
        body = r.text
        assert "DTSTART:20261204T193000Z" in body and "DTEND:20261204T203000Z" in body
        assert "SUMMARY:Mix\\, notes\\; v2" in body and f"/m/{code}" in body and "\r\n" in body
        instant = (await host.post("/api/v1/chat/meetings", json={})).json()["code"]
        assert (await anyone.get(f"/api/v1/chat/meetings/{instant}/calendar.ics")).status_code == 404


async def test_scheduled_meeting_waits_for_its_time():
    from datetime import datetime, timedelta, timezone
    later = (datetime.now(timezone.utc) + timedelta(hours=3)).isoformat()
    soon = (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat()
    async with client(HOST) as host, client(MEMBER) as member, client() as guest:
        m = (await host.post("/api/v1/chat/meetings", json={"title": "Later", "starts_at": later})).json()
        assert m["opens_at"] and m["opens_at"] < m["starts_at"]
        assert (await member.post(f"/api/v1/chat/meetings/{m['code']}/join", json={})).status_code == 425
        assert (await guest.post(f"/api/v1/chat/meetings/{m['code']}/join", json={"name": "Early"})).status_code == 425
        assert (await host.post(f"/api/v1/chat/meetings/{m['code']}/join", json={})).status_code == 200   # host may start early
        s = (await host.post("/api/v1/chat/meetings", json={"title": "Soon", "starts_at": soon})).json()
        await give_free_meeting_back()
        assert (await member.post(f"/api/v1/chat/meetings/{s['code']}/join", json={})).status_code == 200  # doors open
        i = (await host.post("/api/v1/chat/meetings", json={"title": "Now"})).json()
        assert i["opens_at"] is None
        await give_free_meeting_back()
        assert (await member.post(f"/api/v1/chat/meetings/{i['code']}/join", json={})).status_code == 200


async def test_host_edits_title_time_and_guests():
    from datetime import datetime, timedelta, timezone
    t1 = (datetime.now(timezone.utc) + timedelta(days=1)).replace(microsecond=0)
    t2 = t1 + timedelta(days=1, hours=2)
    async with client(HOST) as host, client(MEMBER) as member:
        code = (await host.post("/api/v1/chat/meetings", json={"title": "Draft", "starts_at": t1.isoformat()})).json()["code"]
        r = await host.patch(f"/api/v1/chat/meetings/{code}", json={"title": "Final mix", "starts_at": t2.isoformat(), "guests_allowed": False})
        assert r.status_code == 200, r.text
        m = r.json()
        assert m["title"] == "Final mix" and m["guests_allowed"] is False
        assert datetime.fromisoformat(m["starts_at"]) == t2
        assert (await host.patch(f"/api/v1/chat/meetings/{code}", json={"starts_at": (t1 - timedelta(days=3)).isoformat()})).status_code == 400
        assert (await member.patch(f"/api/v1/chat/meetings/{code}", json={"title": "Hijack"})).status_code == 403
        # an instant meeting can be given a time
        inst = (await host.post("/api/v1/chat/meetings", json={})).json()["code"]
        assert (await host.patch(f"/api/v1/chat/meetings/{inst}", json={"starts_at": t1.isoformat()})).json()["starts_at"]
