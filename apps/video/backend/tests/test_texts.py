"""Bazzy's own texts: who can be texted, what arrives, STOP, no doubles, staff only, Twilio's signature. Nothing real is sent."""
import os
import tempfile
import uuid
from datetime import datetime, timedelta, timezone

_tmp = tempfile.mkdtemp()
os.environ.update({"DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/texts.db", "SECRET_KEY": "test-secret-" + "s" * 40, "SEED_DEMO": "false",
                   "UPLOAD_DIR": f"{_tmp}/uploads", "MUSIC_LOCAL_DIR": f"{_tmp}/music", "MUSIC_SITE_URL": "https://music.bazzy.tv", "SMTP_HOST": "",
                   "BAZZY_STAFF_EMAILS": "staff@example.com"})

import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402
from sqlalchemy import select  # noqa: E402

from app.api.routes import waitlist  # noqa: E402
from app.core.config import settings  # noqa: E402
from app.core.security import create_access_token  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import TextCampaign, TextMessage, TextSubscriber, User, WaitlistEntry  # noqa: E402
from app.services import texts  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
STAFF, FAN = str(uuid.uuid4()), str(uuid.uuid4())
P = "/api/v1/texts"
REAL_POST, REAL_HOURS = texts._post, texts.in_hours


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        db.add(User(id=STAFF, email="staff@example.com", hashed_password="x", display_name="S", is_verified=True, mobile="+12125550100"))
        db.add(User(id=FAN, email="fan@example.com", hashed_password="x", display_name="F", is_verified=True))
        await db.commit()
    yield


@pytest.fixture
def twilio(monkeypatch):
    """Texts on, daytime, and a stand-in for Twilio."""
    out, answer = [], {}

    async def post(mobile, body):
        out.append((mobile, body))
        return answer.get(mobile) or ("sent", "SM" + uuid.uuid4().hex, None)
    for k, v in (("TEXTS_ON", True), ("TWILIO_ACCOUNT_SID", "ACx"), ("TWILIO_AUTH_TOKEN", "12345"), ("TWILIO_MESSAGING_SERVICE_SID", "MGx")):
        monkeypatch.setattr(settings, k, v)
    monkeypatch.setattr(texts, "_post", post)
    monkeypatch.setattr(texts, "in_hours", lambda at=None: True)
    out_ns = type("T", (), {"out": out, "answer": answer})
    return out_ns


def client(uid=None):
    h = {"Authorization": f"Bearer {create_access_token({'sub': uid, 'role': 'x'})}"} if uid else {}
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://music.bazzy.tv", headers=h)


async def hook(name, **form):
    async with client() as c:
        return await c.post(f"{P}/{name}", data=form, headers={"X-Twilio-Signature": texts.signature(texts.hook_url(name), form)})


async def reply(mobile, body, **more):
    r = await hook("incoming", MessageSid="SM" + uuid.uuid4().hex, From=mobile, Body=body, **more)
    assert r.status_code == 200 and "Message" not in r.text       # never texts back
    return r


async def sub(mobile):
    async with AsyncSessionLocal() as db:
        return await db.get(TextSubscriber, mobile)


async def settle():
    import asyncio
    while texts._running:
        await asyncio.gather(*list(texts._running))


async def join(email, mobile, ok=True):
    waitlist._joins.clear()
    async with client() as c:
        assert (await c.post("/api/v1/waitlist", json={"email": email, "mobile": mobile, "text_ok": ok, "source": "dm"})).status_code == 202


async def test_words():
    t = texts.compose("“Lugo” is live tonight — don’t miss it: https://live.bazzy.tv")
    assert t == 'Bazzy: "Lugo" is live tonight - don\'t miss it: https://live.bazzy.tv Reply STOP to opt out.' and texts.parts(t) == 1
    assert texts.compose("Bazzy: hello there. Reply STOP to opt out.") == "Bazzy: hello there. Reply STOP to opt out."
    assert texts.parts("a" * 160) == 1 and texts.parts("a" * 161) == 2 and texts.parts("🎶" * 35) == 1 and texts.parts("🎶" * 36) == 2
    assert texts.parts(texts.WELCOME) == 1 or len(texts.WELCOME) <= 306
    for bad in ("", "see https://bit.ly/x", "go to bazzy.tv.evil.com/x", "at notbazzy.tv", "x" * 600):
        with pytest.raises(texts.BadText):
            texts.compose(bad)
    texts.compose("Doors 8 p.m. at bazzy.tv/list, see you.")
    assert texts.can_text("+15045552777") and not any(map(texts.can_text, ("+18765550123", "+14165550123", "+447700900123", None, "")))
    for h, ok in ((12, False), (13, True), (19, True), (20, False)):
        assert REAL_HOURS(datetime(2027, 1, 15, 0, 30, tzinfo=timezone.utc) + timedelta(hours=h + 5)) is ok       # winter
        assert REAL_HOURS(datetime(2027, 7, 15, 0, 30, tzinfo=timezone.utc) + timedelta(hours=h + 4)) is ok       # summer
    m = texts.reply_means
    assert [m("Stop."), m("STOP ALL"), m("please don’t text me"), m("remove me pls"), m("x", "STOP")] == ["stop"] * 5
    assert [m("START"), m("unstop"), m("Yes!")] == ["start"] * 3 and m("What time?") is None and m("HELP") is None
    settings.TWILIO_AUTH_TOKEN, was = "12345", settings.TWILIO_AUTH_TOKEN      # a published Twilio example
    try:
        assert texts.signature("https://mycompany.com/myapp.php?foo=1&bar=2", {
            "CallSid": "CA1234567890ABCDE", "Caller": "+14158675309", "Digits": "1234", "From": "+14158675309", "To": "+18005551212"}) == "RSOYDt4T1cUTdK1PDd93/VVr8B8="
    finally:
        settings.TWILIO_AUTH_TOKEN = was


async def test_off_sends_nothing(monkeypatch):
    async def never(*a):
        raise AssertionError("sent while off")
    monkeypatch.setattr(texts, "_post", never)
    await join("off@example.com", "504 555 2001")
    assert (await sub("+15045552001")).welcomed_at is None
    async with client(STAFF) as c:
        o = (await c.get(P)).json()
        assert o["on"] is False and o["people"] == 1
        assert (await c.post(f"{P}/preview", json={"message": "Hello all"})).json()["people"] == 1
        assert (await c.post(f"{P}/test", json={"message": "Hello all"})).status_code == 409
        assert (await c.post(f"{P}/send", json={"message": "Hello all", "id": str(uuid.uuid4()), "people": 1})).status_code == 409
    async with client() as c:          # no keys yet: Twilio's addresses answer nobody
        assert (await c.post(f"{P}/incoming", data={"From": "+15045552001", "Body": "STOP"})).status_code == 403


async def test_staff_only(twilio):
    calls = [("GET", P, None), ("POST", f"{P}/preview", {"message": "Hello"}), ("POST", f"{P}/test", {"message": "Hello"}),
             ("POST", f"{P}/send", {"message": "Hello", "id": str(uuid.uuid4()), "people": 1}), ("POST", f"{P}/opt-out", {"mobile": "+15045552001"}),
             ("POST", f"{P}/{uuid.uuid4()}/stop", None), ("POST", f"{P}/{uuid.uuid4()}/resume", None)]
    for uid, code in ((None, 401), (FAN, 403)):
        async with client(uid) as c:
            for m, u, j in calls:
                assert (await c.request(m, u, json=j)).status_code == code, u
    assert not twilio.out


async def test_welcome_once_and_older_yes(twilio):
    await join("a@example.com", "504 555 2002")
    assert twilio.out == [("+15045552002", texts.WELCOME)]
    await join("b@example.com", "504 555 2002")                    # same number, other email
    await join("c@example.com", "504 555 2003", ok=False)          # no tick
    await join("ca@example.com", "416 555 2003")                   # Canada
    assert len(twilio.out) == 1 and not await sub("+15045552003") and not await sub("+14165552003")
    await join("c@example.com", "504 555 2003")                    # already on the list, now ticks texts
    assert len(twilio.out) == 2 and await sub("+15045552003")
    async with AsyncSessionLocal() as db:
        for mail, mob, words in (("old1@example.com", "+15045552004", "Text me about Bazzy: older words"), ("old2@example.com", "+15045552005", "Text me when the beta opens")):
            db.add(WaitlistEntry(id=str(uuid.uuid4()), email=mail, mobile=mob, text_ok=True, text_wording=words, token=uuid.uuid4().hex, created_at=texts.now()))
        await db.commit()
        await texts.sync_from_waitlist(db)
        await texts.sync_from_waitlist(db)
    assert await sub("+15045552004") and not await sub("+15045552005") and len(twilio.out) == 2
    settings.TEXT_WELCOMES_A_DAY, was = 2, settings.TEXT_WELCOMES_A_DAY
    try:
        await join("flood@example.com", "504 555 2006")
        assert len(twilio.out) == 2
    finally:
        settings.TEXT_WELCOMES_A_DAY = was


async def test_stop_and_start(twilio):
    await reply("+15045552002", "STOP", OptOutType="STOP")
    assert (await sub("+15045552002")).stopped_at
    twilio.out.clear()
    await join("again@example.com", "504 555 2002")                # a web form can't undo a STOP
    assert (await sub("+15045552002")).stopped_at and not twilio.out
    async with client(STAFF) as c:
        rows = (await c.get("/api/v1/waitlist/export.csv")).text.splitlines()
        assert ",no," in next(r for r in rows if "a@example.com" in r and "5552002" in r)
    await reply("+15045552002", "start")
    assert not (await sub("+15045552002")).stopped_at
    await reply("+15045552009", "Stop")                            # never signed up: remembered, and START can't sign them up
    await reply("+15045552009", "START")
    assert (await sub("+15045552009")).stopped_at
    f = {"MessageSid": "SMfake", "From": "+15045552002", "Body": "STOP"}
    async with client() as c:
        assert (await c.post(f"{P}/incoming", data=f, headers={"X-Twilio-Signature": "nope"})).status_code == 403
        assert (await c.post(f"{P}/incoming", data=f | {"Body": "x"}, headers={"X-Twilio-Signature": texts.signature(texts.hook_url("incoming"), f)})).status_code == 403
    assert not (await sub("+15045552002")).stopped_at


async def test_campaign(twilio):
    async with client(STAFF) as c:
        n = (await c.get(P)).json()["people"]
        assert n == 5                                             # 2001 2002 2003 2004 2006
        body = {"message": "New show Friday: https://live.bazzy.tv", "id": str(uuid.uuid4()), "people": n}
        assert (await c.post(f"{P}/test", json=body)).json() == {"sent": True} and twilio.out[-1][0] == "+12125550100"
        twilio.out.clear()
        assert (await c.post(f"{P}/send", json=body | {"people": n - 1})).status_code == 409 and not twilio.out
        twilio.answer["+15045552003"] = ("failed", None, "21610")          # Twilio knew they'd stopped
        twilio.answer["+15045552004"] = ("unknown", None, "timeout")
        assert (await c.post(f"{P}/send", json=body)).status_code == 202
        assert (await c.post(f"{P}/send", json=body)).status_code == 202   # double tap
        await settle()
        assert sorted(m for m, _ in twilio.out) == [f"+1504555200{i}" for i in (1, 2, 3, 4, 6)]
        assert {b for _, b in twilio.out} == {"Bazzy: New show Friday: https://live.bazzy.tv Reply STOP to opt out."}
        o = (await c.get(P)).json()
        assert o["campaigns"][0]["status"] == "done" and o["campaigns"][0]["counts"] == {"sent": 3, "failed": 1, "unknown": 1} and o["people"] == 4
        assert o["replies"] and (await sub("+15045552003")).stop_source == "twilio"
    async with AsyncSessionLocal() as db:
        sid = (await db.execute(select(TextMessage.twilio_sid).where(TextMessage.campaign_id == body["id"], TextMessage.mobile == "+15045552001"))).scalar_one()
    for st in ("delivered", "sent"):                              # the late "sent" doesn't undo it
        assert (await hook("status", MessageSid=sid, MessageStatus=st)).status_code == 204
    async with AsyncSessionLocal() as db:
        assert (await db.execute(select(TextMessage.status).where(TextMessage.twilio_sid == sid))).scalar_one() == "delivered"


async def test_pause_stop_resume(twilio, monkeypatch):
    async with client(STAFF) as c:
        n = (await c.get(P)).json()["people"]
        first = {"message": "Second message", "id": str(uuid.uuid4()), "people": n}
        for m in ("+15045552001", "+15045552002", "+15045552004", "+15045552006"):
            twilio.answer[m] = ("halt", None, "20003")
        await c.post(f"{P}/send", json=first)
        await settle()
        o = (await c.get(P)).json()["campaigns"][0]
        assert o["status"] == "paused" and "20003" in o["note"] and o["counts"] == {"queued": n} and len(twilio.out) == 1
        assert (await c.post(f"{P}/send", json=first | {"id": str(uuid.uuid4())})).status_code == 409      # one at a time
        twilio.answer.clear()
        twilio.out.clear()
        await reply("+15045552004", "Take me off this list")          # opts out while it's paused
        monkeypatch.setattr(texts, "in_hours", lambda at=None: False)
        assert (await c.post(f"{P}/{first['id']}/resume")).status_code == 409
        monkeypatch.setattr(texts, "in_hours", lambda at=None: True)
        assert (await c.post(f"{P}/{first['id']}/resume")).json() == {"resumed": True}
        await settle()
        assert sorted(m for m, _ in twilio.out) == ["+15045552001", "+15045552002", "+15045552006"]
        # A restart: the row that may have gone out is left alone, the rest carry on, several processes don't double up.
        cid, old = str(uuid.uuid4()), texts.now() - timedelta(minutes=10)
        async with AsyncSessionLocal() as db:
            db.add(TextCampaign(id=cid, body="Bazzy: hi", parts=1, status="sending", created_at=old))
            await db.flush()
            for i, st in ((1, "sending"), (2, "queued"), (6, "queued")):
                db.add(TextMessage(id=str(uuid.uuid4()), campaign_id=cid, kind="campaign", mobile=f"+1504555200{i}", status=st, created_at=old, claimed_at=old))
            await db.commit()
        twilio.out.clear()
        await texts.resume_campaigns()
        texts.start_campaign(cid)
        texts.start_campaign(cid)
        await settle()
        assert sorted(m for m, _ in twilio.out) == ["+15045552002", "+15045552006"]
        assert (await c.post(f"{P}/{cid}/stop")).json() == {"stopped": False}          # already done
        assert (await c.post(f"{P}/opt-out", json={"mobile": "(504) 555-2006"})).status_code == 200
        assert (await sub("+15045552006")).stop_source == "staff"


async def test_what_twilio_is_sent(monkeypatch):
    seen = {}

    def handler(req):
        seen.update(url=str(req.url), body=req.content.decode())
        return httpx.Response(seen["code"], json=seen["json"])
    real = httpx.AsyncClient
    monkeypatch.setattr(texts.httpx, "AsyncClient", lambda **k: real(transport=httpx.MockTransport(handler), **k))
    for code, j, want in ((201, {"sid": "SM1"}, "sent"), (400, {"code": 21211}, "failed"), (401, {"code": 20003}, "halt"), (429, {}, "halt"), (500, {}, "unknown")):
        seen.update(code=code, json=j)
        assert (await REAL_POST("+15045552001", "hi"))[0] == want
    assert "MessagingServiceSid" in seen["body"] and "texts%2Fstatus" in seen["body"]
