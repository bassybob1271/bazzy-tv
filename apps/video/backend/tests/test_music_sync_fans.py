"""Bazzy Music: rights holders paid first, sync licensing, the listener heat map, fan messages and tour presales."""
import os
import struct
import tempfile
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal

_tmp = tempfile.mkdtemp()
os.environ.update({
    "DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/musicsync.db",
    "SECRET_KEY": "test-secret-" + "s" * 40,
    "SEED_DEMO": "false",
    "MUSIC_MAP_MIN_LISTENERS": "1",   # a handful of listeners here; the hiding is tested in test_music_contacts.py
    "UPLOAD_DIR": f"{_tmp}/uploads",
    "MUSIC_LOCAL_DIR": f"{_tmp}/music",
    "MUSIC_SITE_URL": "https://music.bazzy.tv",
})

import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402
from sqlalchemy import select  # noqa: E402

from app.core.security import create_access_token  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import (FilmmakerEarning, FilmmakerProfile, MusicMessage, MusicTourPresale, SplitPayment,  # noqa: E402
                               User)
from app.services.credit_service import creator_share  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
ARTIST, WRITER, SUPERVISOR, FAN_NOLA, FAN_BR, FAN_NYC, QUIET = (str(uuid.uuid4()) for _ in range(7))
state: dict = {}

NOLA = {"cf-ipcity": "New Orleans", "cf-region": "Louisiana", "cf-ipcountry": "US", "cf-iplatitude": "29.95", "cf-iplongitude": "-90.07"}
BATON_ROUGE = {"cf-ipcity": "Baton Rouge", "cf-region": "Louisiana", "cf-ipcountry": "US", "cf-iplatitude": "30.45", "cf-iplongitude": "-91.15"}
NYC = {"cf-ipcity": "Brooklyn", "cf-region": "New York", "cf-ipcountry": "US", "cf-iplatitude": "40.65", "cf-iplongitude": "-73.95"}


async def own_songs(c, rid):
    """Answer "who wrote these songs" so the release can go out."""
    from app.api.routes.music import SONGWRITING_TERMS
    songs = next(r for r in (await c.get("/api/v1/music/me")).json()["artist"]["releases"] if r["id"] == rid)["tracks"]
    r = await c.put(f"/api/v1/music/releases/{rid}/songwriting", json={"track_ids": [t["id"] for t in songs], "answer": "own", "terms": SONGWRITING_TERMS})
    assert r.status_code == 200, r.text


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        db.add(User(id=ARTIST, email="band@example.com", hashed_password="x", display_name="Rebirth Brass", is_verified=True))
        db.add(User(id=WRITER, email="cowriter@example.com", hashed_password="x", display_name="Co-writer", is_verified=True))
        db.add(User(id=SUPERVISOR, email="sup@example.com", hashed_password="x", display_name="Music Sup", credit_balance=500_000, is_verified=True))
        for uid, mail in ((FAN_NOLA, "nola"), (FAN_BR, "br"), (FAN_NYC, "nyc"), (QUIET, "quiet")):
            db.add(User(id=uid, email=f"{mail}@example.com", hashed_password="x", display_name=mail, credit_balance=10_000,
                        artist_messages=uid != QUIET))
        await db.commit()
    yield


def client(uid=None, headers=None):
    h = {"Authorization": f"Bearer {create_access_token({'sub': uid, 'role': 'x'})}"} if uid else {}
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://music.bazzy.tv", headers=h | (headers or {}))


def wav() -> bytes:
    data = b"\x00\x00" * 8000
    return (b"RIFF" + struct.pack("<I", 36 + len(data)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, 8000, 16000, 2, 16)
            + b"data" + struct.pack("<I", len(data)) + data)


PNG = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000"
                    "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082")


async def earnings(uid):
    async with AsyncSessionLocal() as db:
        fm = (await db.execute(select(FilmmakerProfile).where(FilmmakerProfile.user_id == uid))).scalar_one_or_none()
        if not fm:
            return Decimal(0)
        return sum((r.credits_earned for r in (await db.execute(select(FilmmakerEarning).where(FilmmakerEarning.filmmaker_id == fm.id))).scalars()), Decimal(0))


async def balance(uid):
    async with AsyncSessionLocal() as db:
        return (await db.get(User, uid)).credit_balance


async def test_setup_song():
    async with client(ARTIST) as c:
        assert (await c.put("/api/v1/music/me", json={"name": "Rebirth Brass", "is_published": True})).status_code == 200
        rid = (await c.post("/api/v1/music/releases", json={"title": "Do Whatcha Wanna", "kind": "single"})).json()["id"]
        t = (await c.post(f"/api/v1/music/releases/{rid}/tracks", files={"file": ("Do Whatcha Wanna.wav", wav(), "audio/wav")})).json()
        await c.post(f"/api/v1/music/releases/{rid}/artwork", files={"file": ("c.png", PNG, "image/png")})
        await own_songs(c, rid)
        assert (await c.post(f"/api/v1/music/releases/{rid}/publish")).json()["status"] == "published"
        state["track"] = t["id"]
        assert t["sync_ready"] is False and "master owner" in t["sync_missing"]


async def test_publishers_are_paid_first_then_the_artist():
    """60/40 co-written, 15% publishing side: the co-writer's cut comes off before the artist's."""
    async with client(ARTIST) as c:
        r = await c.patch(f"/api/v1/music/tracks/{state['track']}", json={
            "isrc": "USRB12600001",
            "credits": [{"name": "Phil Frazier", "role": "Writer"}, {"name": "Co Writer", "role": "Writer"}],
            "publishing": [{"publisher": "Rebirth Music", "pro": "BMI", "percent": 60, "email": "band@example.com"},
                           {"publisher": "Co-writer Songs", "pro": "ASCAP", "percent": 40, "email": "cowriter@example.com"}]})
        assert r.status_code == 200, r.text
        assert r.json()["publishers_paid"] is True and r.json()["publishing_share"] == 15
        assert r.json()["publishing"][1]["email"] == "cowriter@example.com"   # the artist sees it
    async with client() as c:   # fans don't
        page = (await c.get("/api/v1/music/artists/rebirth-brass")).json()
        assert all("email" not in p for p in page["releases"][0]["tracks"][0]["publishing"])
    async with client(FAN_NOLA, NOLA) as c:
        assert (await c.post(f"/api/v1/music/tracks/{state['track']}/play")).json()["charged"] == 3
    share = creator_share(3)                     # 2.16
    pub = Decimal("0.324")                       # 15% of it
    assert await earnings(WRITER) == Decimal("0.129")          # 40% of 0.324, rounded down
    assert await earnings(ARTIST) == share - Decimal("0.129")  # their 60% of publishing plus the whole master side
    assert pub * Decimal("0.4") >= Decimal("0.129")


async def test_sync_button_needs_master_rights():
    async with client(SUPERVISOR) as c:
        r = await c.post(f"/api/v1/music/sync/tracks/{state['track']}", json={"project": "Treme S5E3", "use_type": "tv"})
        assert r.status_code == 409
    async with client(ARTIST) as c:
        r = await c.patch(f"/api/v1/music/tracks/{state['track']}", json={"master": {"owner": "Rebirth Brass Band"}})
        assert r.json()["sync_ready"] is True and r.json()["sync_missing"] == []
    async with client() as c:
        page = (await c.get("/api/v1/music/artists/rebirth-brass")).json()
        assert page["releases"][0]["tracks"][0]["sync_ready"] is True
        assert page["releases"][0]["tracks"][0]["master"] == {"owner": "Rebirth Brass Band", "percent": 50}


async def test_sync_query_offer_counter_approve_license():
    t = state["track"]
    async with client(SUPERVISOR) as c:
        r = await c.post(f"/api/v1/music/sync/tracks/{t}", json={
            "project": "Treme S5E3", "company": "HBO", "use_type": "tv", "use_detail": "Second line, 45s background",
            "media": "Streaming", "territory": "Worldwide", "term": "Perpetuity", "note": "Love this one"})
        assert r.status_code == 201, r.text
        d = r.json()
        state["deal"] = d["id"]
        assert d["status"] == "query" and d["number"].startswith("BZS-") and d["actions"] == ["withdraw"]
        assert (await c.post(f"/api/v1/music/sync/tracks/{t}", json={"project": "Again", "use_type": "tv"})).status_code == 409
        # No offers before the artist answers
        assert (await c.post(f"/api/v1/music/sync/deals/{d['id']}/offer", json={"fee_credits": 100000})).status_code == 409
    deal = state["deal"]
    async with AsyncSessionLocal() as db:   # the artist got it in their inbox
        m = (await db.execute(select(MusicMessage).where(MusicMessage.recipient_id == ARTIST, MusicMessage.kind == "sync"))).scalars().all()
        assert m and "Treme S5E3" in m[0].text
    async with client(ARTIST) as c:
        assert (await c.get(f"/api/v1/music/sync/deals/{deal}")).json()["actions"] == ["respond"]
        assert (await c.post(f"/api/v1/music/sync/deals/{deal}/respond", json={"interested": True})).json()["status"] == "open"
    async with client(SUPERVISOR) as c:
        r = await c.post(f"/api/v1/music/sync/deals/{deal}/offer", json={"fee_credits": 150000, "note": "$1,500"})
        assert r.json()["status"] == "offered" and r.json()["held_credits"] == 150000
    assert await balance(SUPERVISOR) == 350_000
    async with client(ARTIST) as c:
        r = await c.post(f"/api/v1/music/sync/deals/{deal}/counter", json={"fee_credits": 250000})
        assert r.json()["status"] == "countered"
        assert (await c.post(f"/api/v1/music/sync/deals/{deal}/accept", json={})).status_code == 409   # not their own counter
    w_before, a_before = await earnings(WRITER), await earnings(ARTIST)
    async with client(SUPERVISOR) as c:
        r = await c.post(f"/api/v1/music/sync/deals/{deal}/accept", json={})
        assert r.json()["status"] == "accepted"
        assert {(x["side"], x["state"]) for x in r.json()["approvals"]} == {("master", "approved"), ("publishing", "waiting")}
    assert await balance(SUPERVISOR) == 250_000          # topped up to the agreed fee
    async with client(SUPERVISOR) as c:
        assert (await c.post(f"/api/v1/music/sync/deals/{deal}/approve", json={})).status_code == 409   # the client, not a rights holder
    async with client(WRITER) as c:
        mine = (await c.get("/api/v1/music/sync/deals")).json()
        assert mine[0]["id"] == deal and mine[0]["actions"] == ["approve", "decline"]
        r = await c.post(f"/api/v1/music/sync/deals/{deal}/approve", json={})
        assert r.json()["status"] == "licensed", r.text
    share = creator_share(250000)
    # 50% master side to the artist; publishing side 60/40
    assert await earnings(WRITER) - w_before == share / 2 * Decimal("0.4")
    assert await earnings(ARTIST) - a_before == share - share / 2 * Decimal("0.4")
    async with client(SUPERVISOR) as c:
        d = (await c.get(f"/api/v1/music/sync/deals/{deal}")).json()
        lic = d["license"]
        assert lic["song"]["isrc"] == "USRB12600001" and lic["licensor"]["master_owner"] == "Rebirth Brass Band"
        assert [p["publisher"] for p in lic["licensor"]["publishers"]] == ["Rebirth Music", "Co-writer Songs"]
        assert "email" not in str(lic["licensor"])
        assert d["actions"] == ["download"]
        dl = (await c.get(f"/api/v1/music/sync/deals/{deal}/download")).json()
        assert (await c.get(dl["url"])).content[:4] == b"RIFF"
    async with client(FAN_NYC) as c:
        assert (await c.get(f"/api/v1/music/sync/deals/{deal}")).status_code == 404


async def test_sync_decline_gives_credits_back():
    async with client(SUPERVISOR) as c:
        d = (await c.post(f"/api/v1/music/sync/tracks/{state['track']}", json={"project": "Ad spot", "use_type": "ad"})).json()
    async with client(ARTIST) as c:
        await c.post(f"/api/v1/music/sync/deals/{d['id']}/respond", json={"interested": True})
    before = await balance(SUPERVISOR)
    async with client(SUPERVISOR) as c:
        await c.post(f"/api/v1/music/sync/deals/{d['id']}/offer", json={"fee_credits": 1000})
    assert await balance(SUPERVISOR) == before - 1000
    async with client(ARTIST) as c:
        assert (await c.post(f"/api/v1/music/sync/deals/{d['id']}/decline", json={"note": "Not for ads"})).json()["status"] == "declined"
    assert await balance(SUPERVISOR) == before


async def test_heat_map_and_live_counter():
    async with client(FAN_BR, BATON_ROUGE) as c:
        await c.post(f"/api/v1/music/tracks/{state['track']}/play")
    async with client(FAN_NYC, NYC) as c:
        await c.post(f"/api/v1/music/tracks/{state['track']}/play")
    async with client(QUIET, NOLA) as c:
        await c.post(f"/api/v1/music/tracks/{state['track']}/play")
    async with client(ARTIST) as c:
        m = (await c.get("/api/v1/music/fans/map", params={"lat": 29.95, "lng": -90.07, "miles": 100})).json()
        cities = {x["city"]: x for x in m["cities"]}
        assert cities["New Orleans"]["listeners"] == 2 and cities["Brooklyn"]["listeners"] == 1
        assert m["totals"]["listeners"] == 4
        assert m["area"]["listeners"] == 3          # NOLA + Baton Rouge (~70 mi), not Brooklyn
        assert m["area"]["reachable"] == 2          # QUIET turned artist messages off
        live = (await c.get("/api/v1/music/fans/live")).json()
        assert live["today"]["listens"] == 4 and live["listening_now"] == 4 and live["gross_credits"] > 0
    async with client(FAN_NYC) as c:
        assert (await c.get("/api/v1/music/fans/map")).status_code == 404      # not an artist


async def test_fan_message_and_tour_vote():
    async with client(ARTIST) as c:
        assert (await c.post("/api/v1/music/fans/message", json={"text": "hi", "lat": 29.95, "lng": -90.07, "miles": 50})).status_code == 422
        r = await c.post("/api/v1/music/fans/message", json={
            "text": "Thanks for listening, Louisiana!", "lat": 29.95, "lng": -90.07, "miles": 100,
            "area": "around New Orleans", "ask_tour": True})
        assert r.status_code == 201, r.text
        assert r.json()["recipients"] == 2
        state["blast"] = r.json()["id"]
    async with AsyncSessionLocal() as db:
        got = {m.recipient_id for m in (await db.execute(select(MusicMessage).where(MusicMessage.kind == "fans"))).scalars()}
        assert got == {FAN_NOLA, FAN_BR}
    async with client(FAN_BR, BATON_ROUGE) as c:
        page = (await c.get(f"/api/v1/music/tour/{state['blast']}")).json()
        assert page["voted"] is False
        assert (await c.post(f"/api/v1/music/tour/{state['blast']}/vote")).json()["city"] == "Baton Rouge"
        assert (await c.post(f"/api/v1/music/tour/{state['blast']}/vote")).json()["voted"]   # once per fan
    async with client(ARTIST) as c:
        m = (await c.get("/api/v1/music/fans/map")).json()
        assert {x["city"]: x["votes"] for x in m["cities"]}["Baton Rouge"] == 1 and m["totals"]["votes"] == 1


async def test_presale_goal_met_pays_artist():
    async with client(ARTIST) as c:
        p = (await c.post("/api/v1/music/fans/presales", json={
            "city": "Baton Rouge, LA", "venue": "Varsity Theatre", "lat": 30.45, "lng": -91.15, "price_credits": 2500,
            "goal": 3, "capacity": 4, "days": 14})).json()
        assert p["status"] == "open" and p["committed"] == 0
    before = await earnings(ARTIST)
    async with client(FAN_BR) as c:
        r = await c.post(f"/api/v1/music/presales/{p['id']}/commit", json={"tickets": 2})
        assert r.json()["charged"] == 5000 and r.json()["my_tickets"] == 2
    async with client(ARTIST) as c:
        assert (await c.post(f"/api/v1/music/fans/presales/{p['id']}/confirm")).status_code == 409   # goal not met
    async with client(FAN_NOLA) as c:
        assert (await c.post(f"/api/v1/music/presales/{p['id']}/commit", json={"tickets": 3})).status_code == 409   # over capacity
        assert (await c.post(f"/api/v1/music/presales/{p['id']}/commit", json={"tickets": 1})).status_code == 200
    async with client(ARTIST) as c:
        assert (await c.post(f"/api/v1/music/fans/presales/{p['id']}/confirm")).json()["status"] == "confirmed"
    assert await earnings(ARTIST) - before == creator_share(7500)
    async with AsyncSessionLocal() as db:   # pledges became tickets, fans told
        assert (await db.execute(select(MusicMessage).where(MusicMessage.recipient_id == FAN_BR, MusicMessage.text.like("It's on!%")))).first()


async def test_presale_goal_missed_refunds_everyone():
    async with client(ARTIST) as c:
        p = (await c.post("/api/v1/music/fans/presales", json={
            "city": "Brooklyn, NY", "lat": 40.65, "lng": -73.95, "price_credits": 3000, "goal": 50, "days": 3})).json()
    start = await balance(FAN_NYC)
    async with client(FAN_NYC) as c:
        await c.post(f"/api/v1/music/presales/{p['id']}/commit", json={"tickets": 1})
    assert await balance(FAN_NYC) == start - 3000
    async with AsyncSessionLocal() as db:   # the deadline passes
        ps = await db.get(MusicTourPresale, p["id"])
        ps.deadline = datetime.now(timezone.utc) - timedelta(minutes=1)
        await db.commit()
    async with client() as c:
        assert (await c.get(f"/api/v1/music/presales/{p['id']}")).json()["status"] == "refunded"
    assert await balance(FAN_NYC) == start
    async with client(FAN_NYC) as c:
        assert (await c.post(f"/api/v1/music/presales/{p['id']}/commit", json={"tickets": 1})).status_code == 409


async def test_listener_can_turn_off_artist_messages():
    async with client(FAN_NOLA) as c:
        assert (await c.get("/api/v1/music/contact/me")).json()["artist_messages"] is True
        assert (await c.put("/api/v1/music/contact/me", json={"artist_messages": False})).json()["artist_messages"] is False
    async with client(ARTIST) as c:
        a = (await c.get("/api/v1/music/fans/audience", params={"lat": 29.95, "lng": -90.07, "miles": 100})).json()
        assert a["listeners"] == 1 and a["left_this_week"] == 1


async def test_fan_messages_are_one_way_and_replies_stay_out_of_the_inbox():
    from app.models.models import MusicListen
    async with AsyncSessionLocal() as db:   # Brooklyn is a superfan
        a = (await db.execute(select(MusicListen.artist_id).limit(1))).scalar_one()
        db.add(MusicListen(track_id=state["track"], artist_id=a, user_id=FAN_NYC, city="Brooklyn", country="US", lat=40.65, lng=-73.95,
                           credits=250, earned=0))
        await db.commit()
    async with client(ARTIST) as c:
        r = await c.post("/api/v1/music/fans/message", json={"text": "What should we open with?", "allow_replies": True})
        assert r.status_code == 201, r.text
        blast = r.json()["id"]
        # The artist's own inbox isn't filled with one conversation per fan
        assert all(x["last"]["kind"] != "fans" for x in (await c.get("/api/v1/music/inbox")).json())
    async with client(FAN_BR) as c:
        convo = (await c.get(f"/api/v1/music/inbox/{ARTIST}")).json()
        assert convo["can_reply"] is False and convo["messages"][-1]["blast_id"] == blast
        mine = (await c.get(f"/api/v1/music/fans/blasts/{blast}/mine")).json()
        assert mine["allow_replies"] and mine["my_reaction"] is None
        assert (await c.post(f"/api/v1/music/fans/blasts/{blast}/react", json={"emoji": "🔥"})).json()["my_reaction"] == "🔥"
        assert (await c.post(f"/api/v1/music/fans/blasts/{blast}/react", json={"emoji": "💩"})).status_code == 400
        assert (await c.post(f"/api/v1/music/fans/blasts/{blast}/reply", json={"text": "Do Whatcha Wanna!"})).status_code == 201
        assert (await c.post(f"/api/v1/music/fans/blasts/{blast}/reply", json={"text": "again"})).status_code == 409
    async with client(FAN_NYC) as c:
        await c.post(f"/api/v1/music/fans/blasts/{blast}/react", json={"emoji": "❤️"})
        await c.post(f"/api/v1/music/fans/blasts/{blast}/reply", json={"text": "Feel Like Funkin' It Up"})
    async with client(QUIET) as c:   # never got it
        assert (await c.post(f"/api/v1/music/fans/blasts/{blast}/react", json={"emoji": "❤️"})).status_code == 404
    async with client(ARTIST) as c:
        lst = {b["id"]: b for b in (await c.get("/api/v1/music/fans/blasts")).json()}
        assert lst[blast]["reactions"] == {"❤️": 1, "🔥": 1, "🙌": 0} and lst[blast]["replies"] == 2
        reps = (await c.get(f"/api/v1/music/fans/blasts/{blast}/replies")).json()
        assert [r["text"] for r in reps["replies"]] == ["Feel Like Funkin' It Up", "Do Whatcha Wanna!"]   # superfan first
        assert reps["replies"][0]["fan"]["superfan"] and reps["replies"][0]["fan"]["city"] == "Brooklyn"
        assert "email" not in str(reps)
        assert (await c.post(f"/api/v1/music/fans/replies/{reps['replies'][1]['id']}/star")).json()["starred"]
        assert len((await c.get(f"/api/v1/music/fans/blasts/{blast}/replies", params={"starred": True})).json()["replies"]) == 1
        assert all(x["last"]["kind"] != "fans" for x in (await c.get("/api/v1/music/inbox")).json())


async def test_messages_without_replies_take_reactions_only():
    from app.models.models import MusicFanBlast
    async with client(ARTIST) as c:   # two a week
        assert (await c.post("/api/v1/music/fans/message", json={"text": "a third"})).status_code == 429
    async with AsyncSessionLocal() as db:
        for b in (await db.execute(select(MusicFanBlast))).scalars():
            b.created_at = datetime.now(timezone.utc) - timedelta(days=8)
        await db.commit()
    async with client(ARTIST) as c:
        r = await c.post("/api/v1/music/fans/message", json={"text": "New single Friday"})
        assert r.status_code == 201, r.text
        blast = r.json()["id"]
    async with client(FAN_BR) as c:
        assert (await c.post(f"/api/v1/music/fans/blasts/{blast}/reply", json={"text": "yay"})).status_code == 403
        assert (await c.post(f"/api/v1/music/fans/blasts/{blast}/react", json={"emoji": "🙌"})).status_code == 200


async def test_instant_license_pre_cleared_fixed_price():
    t = state["track"]
    async with client(SUPERVISOR) as c:
        cfg = (await c.get("/api/v1/music/sync/config")).json()["instant"]
        assert {x["key"]: x["usd"] for x in cfg} == {"campaign": 250, "indie_film": 500}
        # not offered until the artist turns it on
        r = await c.post(f"/api/v1/music/sync/tracks/{t}/instant", json={"tier": "campaign", "project": "Cafe reel", "agree": True})
        assert r.status_code == 409
    async with client(ARTIST) as c:
        assert (await c.put(f"/api/v1/music/sync/tracks/{t}/instant", json={"tiers": ["campaign"]})).status_code == 400  # must confirm
        r = await c.put(f"/api/v1/music/sync/tracks/{t}/instant", json={"tiers": ["campaign", "indie_film"], "confirm": True})
        assert r.status_code == 400                                 # must confirm it can be licensed directly
        r = await c.put(f"/api/v1/music/sync/tracks/{t}/instant", json={"tiers": ["campaign", "indie_film"], "confirm": True, "direct": True})
        assert r.json()["instant"] == ["campaign", "indie_film"]
        page = (await c.get("/api/v1/music/artists/rebirth-brass")).json()
        assert any(tr.get("instant") == ["campaign", "indie_film"] for rel in page["releases"] for tr in rel["tracks"])
    before = await balance(SUPERVISOR)
    earned_before = await earnings(ARTIST)
    async with client(SUPERVISOR) as c:
        assert (await c.post(f"/api/v1/music/sync/tracks/{t}/instant", json={"tier": "campaign", "project": "Cafe reel"})).status_code == 400
        r = await c.post(f"/api/v1/music/sync/tracks/{t}/instant",
                         json={"tier": "indie_film", "project": "Bayou Doc", "company": "Swamp Pictures", "agree": True})
        assert r.status_code == 201, r.text
        d = r.json()
        assert d["status"] == "licensed" and d["license"]["fee_usd"] == 500
        assert d["license"]["grant"]["term"] == "Perpetuity" and d["license"]["grant"]["instant"]["tier"] == "Indie film"
        assert d["license"]["royalty_free"] and "no further royalties" in d["license"]["rights"]
        code = d["license"]["clearance"]["code"]
        assert d["license"]["clearance"]["verify_url"].endswith(f"/license/{code}")
    async with client() as c:                                  # anyone can check a clearance code; fakes fail
        v = (await c.get(f"/api/v1/music/sync/verify/{code}")).json()
        assert v["valid"] and v["royalty_free"] and v["song"]["title"] and v["grant"]["project"] == "Bayou Doc"
        assert "fee_credits" not in v
        assert (await c.get(f"/api/v1/music/sync/verify/{code[:-1]}X")).status_code == 404
        assert (await c.get("/api/v1/music/sync/verify/nonsense")).status_code == 404
    async with client(SUPERVISOR) as c:
        assert (await c.get(f"/api/v1/music/sync/deals/{d['id']}/download")).status_code in (200, 302)
    assert before - await balance(SUPERVISOR) == 50_000
    assert await earnings(ARTIST) > earned_before          # the master side is paid straight away
    async with client(ARTIST) as c:                           # turning it off takes it off sale
        assert (await c.put(f"/api/v1/music/sync/tracks/{t}/instant", json={"tiers": []})).json()["instant"] == []
    async with client(SUPERVISOR) as c:
        r = await c.post(f"/api/v1/music/sync/tracks/{t}/instant", json={"tier": "campaign", "project": "Ad run", "agree": True})
        assert r.status_code == 409
