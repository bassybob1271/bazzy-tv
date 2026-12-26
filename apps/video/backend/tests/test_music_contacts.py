"""Stay in touch: consent per artist and channel, My fans, mutes and reports, small cities hidden, sign-up with an
optional mobile, the welcome email and the waitlist."""
import csv
import io
import os
import tempfile
import uuid
from datetime import datetime, timezone

_tmp = tempfile.mkdtemp()
os.environ.update({
    "DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/contacts.db", "SECRET_KEY": "test-secret-" + "s" * 40, "SEED_DEMO": "false",
    "UPLOAD_DIR": f"{_tmp}/uploads", "MUSIC_LOCAL_DIR": f"{_tmp}/music", "MUSIC_SITE_URL": "https://music.bazzy.tv", "SMTP_HOST": "",
    "BAZZY_STAFF_EMAILS": "staff@example.com", "MUSIC_MAP_MIN_LISTENERS": "10",
})

import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402
from fastapi import HTTPException  # noqa: E402
from sqlalchemy import select  # noqa: E402

from app.api.routes.music_fans import unknown_link  # noqa: E402
from app.core.config import settings  # noqa: E402
from app.core.security import create_access_token  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import (MusicAccess, MusicArtist, MusicFanBlast, MusicFanConsent, MusicListen, MusicRelease,  # noqa: E402
                               MusicTeamMember, MusicTrack, User, WaitlistEntry)
from app.services import mailer  # noqa: E402
from app.services.contact import clean_mobile  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
ARTIST, MANAGER, CREW, STAFF, FAN, UNCONFIRMED, DEMO, OTHER = (str(uuid.uuid4()) for _ in range(8))
CROWD = [str(uuid.uuid4()) for _ in range(12)]
A, A2, AD, TRACK = (str(uuid.uuid4()) for _ in range(4))
P = "/api/v1/music"


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    now = datetime.now(timezone.utc)
    async with AsyncSessionLocal() as db:
        for uid, mail, ok in ((ARTIST, "band@example.com", True), (MANAGER, "mgr@example.com", True), (CREW, "crew@example.com", True),
                              (STAFF, "staff@example.com", True), (FAN, "fan@example.com", True), (UNCONFIRMED, "new@example.com", False),
                              (DEMO, "kilo.ray@demo.bazzy.tv", True), (OTHER, "other@example.com", True),
                              *((u, f"c{i}@example.com", True) for i, u in enumerate(CROWD))):
            db.add(User(id=uid, email=mail, hashed_password="x", display_name="=HYPERLINK(1)" if uid == FAN else mail.split("@")[0], is_verified=ok,
                        credit_balance=1000))
        await db.flush()
        for aid, uid, slug in ((A, ARTIST, "rebirth"), (A2, OTHER, "other-band"), (AD, DEMO, "kilo-ray")):
            db.add(MusicArtist(id=aid, user_id=uid, name=slug.title(), slug=slug, is_published=True))
        await db.flush()
        for uid, acc in ((MANAGER, "full"), (CREW, "shows")):
            db.add(MusicTeamMember(artist_id=A, email=f"{acc}@x.com", role="Manager", access=acc, user_id=uid, status="active"))
        rel = MusicRelease(id=str(uuid.uuid4()), artist_id=A, title="R", kind="single", status="published")
        db.add(rel)
        await db.flush()
        db.add(MusicTrack(id=TRACK, release_id=rel.id, artist_id=A, title="Do Whatcha Wanna", position=1))
        await db.flush()
        db.add(MusicAccess(user_id=FAN, track_id=TRACK, kind="buy", credits=99))
        nola = dict(city="New Orleans", region="Louisiana", country="US", lat=29.9, lng=-90.1)
        for uid in CROWD:
            db.add(MusicListen(track_id=TRACK, artist_id=A, user_id=uid, created_at=now, **nola))
        db.add(MusicListen(track_id=TRACK, artist_id=A, user_id=FAN, city="Marfa", region="Texas", country="US", lat=30.3, lng=-104.0, created_at=now))
        await db.commit()
    yield


def client(uid=None, artist=None):
    h = {"Authorization": f"Bearer {create_access_token({'sub': uid, 'role': 'x'})}"} if uid else {}
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://music.bazzy.tv", headers=h | ({"X-Bazzy-Artist": artist} if artist else {}))


async def version():
    async with client() as c:
        return (await c.get(f"{P}/stay/rebirth")).json()["version"]


async def test_mobile_numbers():
    for raw in ("504-555-0123".replace("555-0", "555-2"), "(504) 555 2123", "+1 504.555.2123", "15045552123"):
        assert clean_mobile(raw) == "+15045552123"
    assert clean_mobile("+44 7700 900123") == "+447700900123" and clean_mobile("  ") is None
    for bad in ("12345", "0445552123", "call me", "+1 504 555", "504555212x"):
        with pytest.raises(HTTPException):
            clean_mobile(bad)


async def test_nothing_is_shared_until_the_fan_says_yes():
    async with client(ARTIST) as c:
        assert (await c.get(f"{P}/fans/contacts")).json()["total"] == 0
    async with client(FAN) as c:
        s = (await c.get(f"{P}/stay/rebirth")).json()
        assert s["email"] is False and s["text"] is False and "Msg & data rates may apply" in s["wording"]["text"]
        assert (await c.put(f"{P}/stay/rebirth", json={"email": True, "version": "old"})).status_code == 409
        assert (await c.put(f"{P}/stay/rebirth", json={"text": True, "version": s["version"]})).status_code == 400     # no mobile
        r = await c.put(f"{P}/stay/rebirth", json={"email": True, "text": False, "source": "purchase", "version": s["version"]})
        assert r.status_code == 200, r.text
    async with client(ARTIST) as c:
        d = (await c.get(f"{P}/fans/contacts")).json()
        f = d["fans"][0]
        assert d["total"] == 1 and f["email"] == "fan@example.com" and f["texts"] is False
        assert f["city"] == "Marfa" and f["bought"] == ["Do Whatcha Wanna"]
    async with client(OTHER) as c:      # one artist's yes isn't another's
        assert (await c.get(f"{P}/fans/contacts")).json()["total"] == 0


async def test_consent_record_keeps_words_time_and_opt_out():
    v = await version()
    async with client(FAN) as c:
        assert (await c.put(f"{P}/stay/rebirth", json={"email": True, "text": True, "mobile": "504 555 2123", "version": v})).status_code == 200
        assert (await c.put(f"{P}/stay/rebirth", json={"email": False, "text": True, "version": v})).status_code == 200
        assert (await c.put(f"{P}/stay/rebirth", json={"email": True, "text": True, "version": v})).status_code == 200
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(select(MusicFanConsent).where(MusicFanConsent.user_id == FAN).order_by(MusicFanConsent.opted_in_at))).scalars().all()
    async with client(ARTIST) as c:       # the artist learns that they get texts, never the number
        for url in ("contacts", "contacts?q=5552123", "contacts?channel=text", "contacts.csv"):
            r = await c.get(f"{P}/fans/{url}")
            assert r.status_code == 200 and "555212" not in r.text and "mobile" not in r.text.lower(), url
        assert (await c.get(f"{P}/fans/contacts?channel=text")).json()["fans"][0]["texts"] is True
        assert (await c.get(f"{P}/fans/contacts?q=5552123")).json()["matching"] == 0
    emails, texts = [r for r in rows if r.channel == "email"], [r for r in rows if r.channel == "text"]
    assert len(emails) == 2 and emails[0].opted_out_at and emails[0].opt_out_source == "settings" and not emails[1].opted_out_at
    assert len(texts) == 1 and texts[0].contact == "+15045552123" and "STOP to opt out" in texts[0].wording


async def test_changing_mobile_ends_texts():
    async with client(FAN) as c:
        r = (await c.put("/api/v1/auth/me/mobile", json={"mobile": "504 555 2999"})).json()
        assert r["mobile"] == "+15045552999" and r["texts_ended"] == 1
        s = (await c.get(f"{P}/stay/rebirth")).json()
        assert s["text"] is False and s["email"] is True
        assert (await c.put("/api/v1/auth/me/mobile", json={"mobile": "nope"})).status_code == 400


async def test_only_confirmed_emails_are_shared():
    async with client(UNCONFIRMED) as c:
        assert (await c.put(f"{P}/stay/rebirth", json={"email": True, "version": await version()})).status_code == 403


async def test_demo_artists_never_get_a_real_contact():
    async with client(FAN) as c:
        assert (await c.get(f"{P}/stay/kilo-ray")).json()["demo"] is True
        r = (await c.put(f"{P}/stay/kilo-ray", json={"email": True, "text": True, "mobile": "504 555 2999", "version": await version()})).json()
        assert r["demo"] is True
    async with AsyncSessionLocal() as db:
        assert not (await db.execute(select(MusicFanConsent).where(MusicFanConsent.artist_id == AD))).first()


async def test_who_can_open_the_list():
    async with client(MANAGER, "rebirth") as c:
        assert (await c.get(f"{P}/fans/contacts")).json()["total"] == 1
    for uid in (CREW, STAFF):          # shows-only team, and Bazzy staff
        async with client(uid, "rebirth") as c:
            assert (await c.get(f"{P}/fans/contacts")).status_code == 403
            assert (await c.get(f"{P}/fans/contacts.csv")).status_code == 403
    async with client(FAN) as c:
        assert (await c.get(f"{P}/fans/contacts")).status_code == 404
    async with client() as c:
        assert (await c.get(f"{P}/fans/contacts.csv")).status_code == 401


async def test_csv_export():
    async with client(ARTIST) as c:
        r = await c.get(f"{P}/fans/contacts.csv")
        rows = list(csv.reader(io.StringIO(r.text.lstrip("\ufeff"))))
        assert "attachment" in r.headers["content-disposition"] and len(rows) == 2
        assert rows[1][0] == "'=HYPERLINK(1)" and rows[1][1] == "fan@example.com"     # can't run as a formula


async def test_small_cities_are_hidden():
    async with client(ARTIST) as c:
        m = (await c.get(f"{P}/fans/map")).json()
        assert [x["city"] for x in m["cities"]] == ["New Orleans"] and m["totals"]["listeners"] == 13 and m["hidden"] == {"cities": 1, "under": 10}
        assert "Marfa" not in (await c.get(f"{P}/fans/map")).text and "Marfa" not in (await c.get(f"{P}/fans/live")).text
        a = (await c.get(f"{P}/fans/map", params={"lat": 30.3, "lng": -104.0, "miles": 100})).json()["area"]
        assert a["reachable"] == 0 and a["reachable_few"] is True
        q = (await c.get(f"{P}/fans/audience", params={"lat": 30.3, "lng": -104.0, "miles": 100})).json()
        assert q["listeners"] == 0 and q["few"] is True


async def test_links():
    for ok in ("See you Friday! 8pm.", "music.bazzy.tv/a/x", "https://open.spotify.com/x", "Thanks N.O. e.g. you"):
        assert unknown_link(ok) is None, ok
    for bad in ("http://evil.example/x", "go to free-tickets.com now", "https://spotify.com.evil.ru/a", "https://spotify.com@evil.com", "www.notspotify.com"):
        assert unknown_link(bad), bad
    async with client(ARTIST) as c:
        assert (await c.post(f"{P}/fans/message", json={"text": "win at free-tickets.com"})).status_code == 400


async def test_mute_report_and_pause():
    async with client(FAN) as c:
        assert (await c.post(f"{P}/stay/rebirth/mute", json={"on": True})).json()["muted"]
        assert (await c.get(f"{P}/stay")).json()[0]["muted"] is True
    async with client(ARTIST) as c:
        assert (await c.get(f"{P}/fans/audience")).json()["listeners"] == 12     # the crowd, not the fan who muted
        r = await c.post(f"{P}/fans/message", json={"text": "Hello!"})
        assert r.json()["recipients"] == 12
        blast = r.json()["id"]
    for stranger in (UNCONFIRMED, STAFF, MANAGER, CREW):       # never got a message: can't silence the artist
        async with client(stranger) as c:
            await c.post(f"{P}/stay/rebirth/mute", json={"report": True})
    async with client(ARTIST) as c:
        assert (await c.get(f"{P}/fans/audience")).json()["paused"] is False
    for u in CROWD[:3]:
        async with client(u) as c:
            assert (await c.get(f"{P}/fans/blasts/{blast}/mine")).json()["artist"]["slug"] == "rebirth"
            await c.post(f"{P}/stay/rebirth/mute", json={"report": True})
    async with client(ARTIST) as c:
        assert (await c.get(f"{P}/fans/audience")).json()["paused"] is True
        assert (await c.post(f"{P}/fans/message", json={"text": "Hello again"})).status_code == 403
        assert (await c.post(f"{P}/fans/unpause")).status_code == 403
    async with client(STAFF, "rebirth") as c:
        assert (await c.post(f"{P}/fans/unpause")).json()["paused"] is False
    async with client(CROWD[4]) as c:          # counting started over
        await c.post(f"{P}/stay/rebirth/mute", json={"on": True})
    async with client(ARTIST) as c:
        assert (await c.get(f"{P}/fans/audience")).json()["paused"] is False
    async with client(FAN) as c:
        assert (await c.post(f"{P}/stay/rebirth/mute", json={"on": False})).json()["muted"] is False


async def test_sign_up_with_optional_mobile_then_welcome():
    mailer.OUTBOX.clear()
    async with client() as c:
        bad = await c.post("/api/v1/auth/register", json={"email": "z@example.com", "password": "longenough", "display_name": "Z", "mobile": "12"})
        assert bad.status_code == 400
        for mail, mob, saved in (("a1@example.com", "", None), ("a2@example.com", "504-555-2000", "+15045552000")):
            r = await c.post("/api/v1/auth/register", json={"email": mail, "password": "longenough", "display_name": "Z", "mobile": mob, "site": "music"})
            assert r.status_code == 201, r.text
            async with client(r.json()["user_id"]) as u:
                m = (await u.get("/api/v1/auth/me/mobile")).json()
                assert m["mobile"] == saved and m["ask"] is False       # asked at sign-up, not again
        assert not [m for m in mailer.OUTBOX if "revolution" in m["Subject"]]
        token = [m for m in mailer.OUTBOX if m["To"] == "a1@example.com"][0].get_body(("plain",)).get_content().split("token=")[1].split()[0]
        for _ in range(2):
            assert (await c.post("/api/v1/auth/verify-email", json={"token": token})).status_code == 200
    assert len([m for m in mailer.OUTBOX if "revolution" in m["Subject"]]) == 1      # once
    assert [m["Reply-To"] for m in mailer.OUTBOX if "revolution" in m["Subject"]] == ["hello@bazzy.tv"]   # not the no-reply sender


async def test_google_sign_up_is_asked_for_a_mobile_once():
    from app.api.routes.social import link_or_create
    async with AsyncSessionLocal() as db:
        u = await link_or_create(db, "google", "sub-1", "goog@example.com", True, "Goog", None, "music")
        assert u.just_joined
        await db.commit()
        again = await link_or_create(db, "google", "sub-1", "goog@example.com", True, "Goog", None, "music")
        assert again.id == u.id
    async with client(u.id) as c:
        assert (await c.get("/api/v1/auth/me/mobile")).json()["ask"] is True
        assert (await c.put("/api/v1/auth/me/mobile", json={"mobile": ""})).json()["ask"] is False


async def test_waitlist(monkeypatch):
    sent = []

    async def fake(to, subject, text, html=None):
        sent.append((to, text))
        return to != "bounce@example.com"
    monkeypatch.setattr(mailer, "send", fake)
    monkeypatch.setattr(settings, "MUSIC_WAITLIST_ONLY", True)
    async with client() as c:
        assert (await c.post("/api/v1/waitlist", json={"email": "Early@Example.com", "mobile": "504 555 2777", "text_ok": True,
                                                       "name": " =Early  Bird ", "source": "Story<b>"})).status_code == 202
        assert (await c.post("/api/v1/waitlist", json={"email": "early@example.com", "mobile": "504 555 2666"})).status_code == 202   # no overwrite
        assert (await c.post("/api/v1/waitlist", json={"email": "x@example.com", "text_ok": True})).status_code == 400
        await c.post("/api/v1/waitlist", json={"email": "bounce@example.com"})
        reg = {"email": "early@example.com", "password": "longenough", "display_name": "Early", "site": "music", "mobile": ""}
        assert (await c.post("/api/v1/auth/register", json=reg)).status_code == 403
        assert (await c.post("/api/v1/waitlist/invite", json={})).status_code == 401
    async with client(FAN) as c:
        assert (await c.post("/api/v1/waitlist/invite", json={})).status_code == 403
        assert (await c.get("/api/v1/waitlist/stats")).status_code == 403
        assert (await c.get("/api/v1/waitlist/export.csv")).status_code == 403
    async with client(STAFF) as c:
        assert (await c.post("/api/v1/waitlist/invite", json={"count": 10})).json() == {"sent": 1, "failed": 1}
        s = (await c.get("/api/v1/waitlist/stats")).json()
        assert s == {"total": 2, "waiting": 1, "invited": 1, "joined": 0, "want_text": 1}
        rows = list(csv.reader(io.StringIO((await c.get("/api/v1/waitlist/export.csv")).text.lstrip("\ufeff"))))
        by = {r[1]: r for r in rows[1:]}
        early, other = by["early@example.com"], by["bounce@example.com"]
        assert early[0].endswith("=Early Bird") and not early[0].startswith("=")      # a name can't run as a formula
        assert "15045552777" in early[2] and early[3] == "yes" and "STOP" in early[4] and early[5] == "storyb" and early[7] == "invited"
        assert other[3] == "no" and other[4] == "" and other[7] == "waiting"
    token = [t for to, t in sent if to == "early@example.com"][0].split("invite=")[1].split()[0]
    async with client() as c:
        i = (await c.get(f"/api/v1/waitlist/invite/{token}")).json()
        assert i == {"email": "early@example.com", "mobile": "+15045552777"}
        assert (await c.post("/api/v1/auth/register", json=reg | {"email": "thief@example.com", "invite": token})).status_code == 403
        assert (await c.post("/api/v1/auth/register", json=reg | {"invite": token, "mobile": i["mobile"]})).status_code == 201
        assert (await c.get(f"/api/v1/waitlist/invite/{token}")).status_code == 404       # used
    async with AsyncSessionLocal() as db:
        u = (await db.execute(select(User).where(User.email == "early@example.com"))).scalar_one()
        w = (await db.execute(select(WaitlistEntry).where(WaitlistEntry.email == "early@example.com"))).scalar_one()
        assert u.is_verified and w.user_id == u.id and "Msg & data rates" in w.text_wording
    from app.api.routes.social import link_or_create
    async with AsyncSessionLocal() as db:
        with pytest.raises(HTTPException):
            await link_or_create(db, "google", "sub-9", "walkin@example.com", True, "W", None, "music")
        assert await link_or_create(db, "google", "sub-8", "films@example.com", True, "F", None, "tv")     # other sites still open
