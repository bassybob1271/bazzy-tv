"""Texts: off means nothing, consent, quiet hours, two a month, STOP and START, codes, and only Twilio can post reports."""
import base64
import hashlib
import hmac
import os
import tempfile
import uuid
from datetime import datetime, timedelta, timezone

_tmp = tempfile.mkdtemp()
os.environ.update({"DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/t.db", "SECRET_KEY": "test-secret-" + "s" * 40, "SEED_DEMO": "false", "UPLOAD_DIR": f"{_tmp}/u",
                   "MUSIC_LOCAL_DIR": f"{_tmp}/m", "MUSIC_SITE_URL": "https://music.bazzy.tv", "SMTP_HOST": "", "BAZZY_STAFF_EMAILS": "staff@example.com",
                   "TEXTS_ENABLED": "false"})
import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402
from sqlalchemy import delete, select  # noqa: E402

from app.api.routes.waitlist import TEXT_WORDING, _joins  # noqa: E402
from app.core.config import settings  # noqa: E402
from app.core.security import create_access_token  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import MusicArtist, MusicFanConsent, TextMessage, TextStop, User, WaitlistEntry  # noqa: E402
from app.services import mailer, texts  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
STAFF, FAN, ART = (str(uuid.uuid4()) for _ in range(3))
NOON_ET = datetime(2026, 12, 28, 18, 0, tzinfo=timezone.utc)      # 1pm New York, 10am Los Angeles
calls = []


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    async with engine.begin() as c:
        await c.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        db.add(User(id=STAFF, email="staff@example.com", hashed_password="x", display_name="S", is_verified=True, mobile="+12125552001", mobile_confirmed=True))
        db.add(User(id=FAN, email="fan@example.com", hashed_password="x", display_name="F", is_verified=True, mobile="+15045552002"))
        await db.flush()
        db.add(MusicArtist(id=ART, user_id=STAFF, name="A", slug="a", is_published=True))
        await db.commit()
    yield


@pytest_asyncio.fixture(loop_scope="session", autouse=True)
async def clean(monkeypatch):
    async with AsyncSessionLocal() as db:
        for t in (TextMessage, TextStop, WaitlistEntry, MusicFanConsent):
            await db.execute(delete(t))
        await db.commit()
    calls.clear()
    _joins.clear()
    reply = {"status": 201, "json": {}}

    async def post(url, data):
        calls.append((url, data))
        return httpx.Response(reply["status"], json=reply["json"] or {"sid": f"SM{uuid.uuid4().hex}"})
    monkeypatch.setattr(texts, "_post", post)
    monkeypatch.setattr(texts, "_now", lambda: NOON_ET)
    for k, v in (("TEXTS_ENABLED", True), ("TWILIO_ACCOUNT_SID", "AC1"), ("TWILIO_AUTH_TOKEN", "tok"), ("TWILIO_MESSAGING_SERVICE_SID", "MG1"), ("TWILIO_VERIFY_SERVICE_SID", "VA1")):
        monkeypatch.setattr(settings, k, v)
    yield reply


def client(uid=None):
    h = {"Authorization": f"Bearer {create_access_token({'sub': uid, 'role': 'x'})}"} if uid else {}
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://api", headers=h)


async def join(email, mobile, ok=True):
    async with client() as c:
        assert (await c.post("/api/v1/waitlist", json={"email": email, "mobile": mobile, "text_ok": ok})).status_code == 202


async def from_twilio(path, form, token="tok"):
    payload = f"https://music.bazzy.tv/api/v1/texts/{path}" + "".join(k + form[k] for k in sorted(form))
    sig = base64.b64encode(hmac.new(token.encode(), payload.encode(), hashlib.sha1).digest()).decode()
    async with client() as c:
        return await c.post(f"/api/v1/texts/{path}", data=form, headers={"X-Twilio-Signature": sig})


async def rows():
    async with AsyncSessionLocal() as db:
        return (await db.execute(select(TextMessage).order_by(TextMessage.created_at))).scalars().all()


async def test_off_queues_and_sends_nothing(monkeypatch):
    monkeypatch.setattr(settings, "TEXTS_ENABLED", False)
    await join("a@example.com", "212 555 2100")
    async with client(STAFF) as c:
        assert (await c.post("/api/v1/texts/news", json={"text": "Hello"})).status_code == 409
        assert (await c.get("/api/v1/texts/status")).json()["on"] is False
    assert await rows() == [] and await texts.send_due() == 0 and calls == []


async def test_only_people_who_ticked_the_box():
    await join("a@example.com", "212 555 2101")
    await join("b@example.com", "212 555 2102", ok=False)
    await join("c@example.com", "+44 7700 900123")
    async with AsyncSessionLocal() as db:       # agreed to the older words: the beta opening only
        db.add(WaitlistEntry(email="old@example.com", mobile="+12125552103", text_ok=True, text_wording="Text me when the beta opens. Msg", token="t", created_at=NOON_ET))
        await db.commit()
        assert await texts.news_audience(db) == ["+12125552101"]
    await join("a2@example.com", "212 555 2101")        # same number again: no second confirmation
    assert [(m.kind, m.mobile) for m in await rows()] == [("confirm", "+12125552101")]
    assert await texts.send_due() == 1
    assert calls[0][1]["To"] == "+12125552101" and "STOP to opt out" in calls[0][1]["Body"] and calls[0][1]["MessagingServiceSid"] == "MG1"
    assert await texts.send_due() == 0          # never twice


async def test_quiet_hours(monkeypatch):
    late = datetime(2026, 12, 29, 1, 30, tzinfo=timezone.utc)      # 8:30pm New York, 5:30pm Los Angeles
    ny, la = "+12125552104", "+12135552105"
    assert texts.next_open(la, late) == late and texts.next_open(ny, late) == datetime(2026, 12, 29, 15, 0, tzinfo=timezone.utc)
    await join("n@example.com", ny)
    await join("l@example.com", la)
    await texts.send_due()
    calls.clear()
    monkeypatch.setattr(texts, "_now", lambda: late)
    async with client(STAFF) as c:
        assert (await c.post("/api/v1/texts/news", json={"text": "New videos"})).json()["queued"] == 2
    await texts.send_due()
    assert [d["To"] for _, d in calls] == [la]
    monkeypatch.setattr(texts, "_now", lambda: late + timedelta(hours=14))
    await texts.send_due()
    assert [d["To"] for _, d in calls] == [la, ny]


async def test_two_a_month_and_the_wrapper():
    await join("a@example.com", "212 555 2106")
    async with client(FAN) as c:
        assert (await c.post("/api/v1/texts/news", json={"text": "hey"})).status_code == 403
    async with client(STAFF) as c:
        assert (await c.post("/api/v1/texts/news", json={"text": "win at free-tickets.com"})).status_code == 400
        assert (await c.post("/api/v1/texts/news", json={"text": "It\u2019s here"})).status_code == 202
        assert (await c.post("/api/v1/texts/news", json={"text": "It\u2019s here"})).status_code == 409      # double tap
        assert (await c.post("/api/v1/texts/news", json={"text": "Two"})).status_code == 202
        assert (await c.post("/api/v1/texts/news", json={"text": "Three"})).status_code == 400
        assert (await c.get("/api/v1/texts/status")).json()["audience"] == 0
        batch = (await c.get("/api/v1/texts/status")).json()["sent"][0]["id"]
        assert (await c.post(f"/api/v1/texts/{batch}/cancel")).json()["cancelled"] == 1
    bodies = [m.body for m in await rows() if m.kind == "news"]
    assert "Bazzy: It's here Reply STOP to opt out" in bodies
    assert texts.segments("a" * 160) == 1 and texts.segments("a" * 161) == 2 and texts.segments("\U0001f525" * 36) == 2


async def test_stop_and_start():
    m = "+15045552002"
    await join("a@example.com", m)
    async with AsyncSessionLocal() as db:
        db.add(MusicFanConsent(artist_id=ART, user_id=FAN, channel="text", contact=m, wording="w", wording_version="1", source="show", opted_in_at=NOON_ET))
        await db.commit()
    async with client(STAFF) as c:
        await c.post("/api/v1/texts/news", json={"text": "Hi"})
    assert (await from_twilio("inbound", {"From": m, "Body": "stop"}, token="wrong")).status_code == 403
    assert (await from_twilio("inbound", {"From": m, "Body": " Stop. "})).status_code == 200
    assert await texts.send_due() == 0 and calls == [] and {r.status for r in await rows()} == {"skipped"}
    async with AsyncSessionLocal() as db:
        assert (await db.execute(select(MusicFanConsent))).scalar_one().opt_out_source == "stop"
        assert await texts.news_audience(db) == []
    await join("again@example.com", m)
    assert len(await rows()) == 2                 # still stopped
    await from_twilio("inbound", {"From": m, "Body": "START"})
    async with AsyncSessionLocal() as db:
        assert await texts.news_audience(db) == [m]
        assert (await db.execute(select(MusicFanConsent))).scalar_one().opted_out_at is not None


async def test_reports_and_twilio_block(clean):
    await join("a@example.com", "212 555 2107")
    await texts.send_due()
    sid = (await rows())[0].sid
    assert (await from_twilio("status", {"MessageSid": sid, "MessageStatus": "delivered", "To": "+12125552107"})).status_code == 204
    assert (await rows())[0].status == "delivered"
    clean.update(status=400, json={"code": 21610})
    await join("b@example.com", "212 555 2108")
    await texts.send_due()
    async with AsyncSessionLocal() as db:
        assert await db.get(TextStop, "+12125552108")
    clean.update(status=429, json={"code": 20429})
    await join("c@example.com", "212 555 2109")
    await texts.send_due()
    assert [m.status for m in await rows() if m.mobile == "+12125552109"] == ["queued"]     # busy: try again


async def test_invite_welcome_and_changed_number(monkeypatch):
    async def ok(*a, **k):
        return True
    monkeypatch.setattr(mailer, "send", ok)
    await join("new@example.com", "212 555 2110")
    async with client(STAFF) as c:
        assert (await c.post("/api/v1/waitlist/invite", json={"count": 5})).json()["sent"] == 1
    async with AsyncSessionLocal() as db:
        w = (await db.execute(select(WaitlistEntry))).scalar_one()
        assert w.text_wording == TEXT_WORDING
    async with client() as c:
        r = await c.post("/api/v1/auth/register", json={"email": "new@example.com", "password": "longenough", "display_name": "N", "mobile": "2125552110", "invite": w.token})
        assert r.status_code == 201, r.text
    assert sorted(m.kind for m in await rows()) == ["confirm", "invite", "welcome"]
    async with client(r.json()["user_id"]) as c:
        await c.put("/api/v1/auth/me/mobile", json={"mobile": "212 555 2111"})
    await texts.send_due()
    assert calls == []                              # the old number may be someone else's now


async def test_codes(clean):
    async with client(FAN) as c:
        assert (await c.get("/api/v1/texts/me")).json() == {"mobile": "+15045552002", "confirmed": False, "can_confirm": True}
        for _ in range(3):
            assert (await c.post("/api/v1/texts/me/code")).status_code == 200
        assert (await c.post("/api/v1/texts/me/code")).status_code == 429
        clean.update(status=200, json={"status": "pending"})
        assert (await c.post("/api/v1/texts/me/confirm", json={"code": "000000"})).status_code == 400
        clean.update(status=200, json={"status": "approved"})
        assert (await c.post("/api/v1/texts/me/confirm", json={"code": "123456"})).json()["confirmed"]
        assert (await c.get("/api/v1/texts/me")).json()["confirmed"] is True
    assert not texts.reachable("+18765551234")      # Jamaica shares +1
    async with client(STAFF) as c:
        assert (await c.post("/api/v1/texts/test", json={"text": "Look"})).json()["queued"] == 1
