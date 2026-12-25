"""Bazzy Music: artist pages, releases, credits/publishing/splits, and fans paying credits to listen."""
import io
from decimal import ROUND_DOWN, Decimal
import os
import shutil
import struct
import tempfile
import uuid
from datetime import datetime, timedelta, timezone

_tmp = tempfile.mkdtemp()
os.environ.update({
    "DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/music.db",
    "SECRET_KEY": "test-secret-" + "m" * 40,
    "SEED_DEMO": "false",
    "UPLOAD_DIR": f"{_tmp}/uploads",
    "MUSIC_LOCAL_DIR": f"{_tmp}/music",
    "MUSIC_SITE_URL": "https://music.bazzy.tv",
})

import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402
from fastapi import HTTPException  # noqa: E402
from sqlalchemy import select  # noqa: E402

from app.api.routes.music import LISTENING_TERMS, mazzy_base, _title_from  # noqa: E402
from app.core.security import create_access_token  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import FilmmakerEarning, FilmmakerProfile, MusicTrack, User  # noqa: E402
from app.services.credit_service import creator_share  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
ARTIST, FAN, POOR, PRODUCER = (str(uuid.uuid4()) for _ in range(4))
state: dict = {}


from app.api.routes.music import SONGWRITING_TERMS


async def own_songs(c, rid):
    """Answer "who wrote these songs" so the release can go out."""
    songs = next(r for r in (await c.get("/api/v1/music/me")).json()["artist"]["releases"] if r["id"] == rid)["tracks"]
    r = await c.put(f"/api/v1/music/releases/{rid}/songwriting", json={"track_ids": [t["id"] for t in songs], "answer": "own", "terms": SONGWRITING_TERMS})
    assert r.status_code == 200, r.text


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        db.add(User(id=ARTIST, email="band@example.com", hashed_password="x", display_name="Tuba Skinny", is_verified=True))
        db.add(User(id=FAN, email="fan@example.com", hashed_password="x", display_name="Fan", credit_balance=1000))
        db.add(User(id=POOR, email="poor@example.com", hashed_password="x", display_name="Poor", credit_balance=1))
        db.add(User(id=PRODUCER, email="prod@example.com", hashed_password="x", display_name="Prod", is_verified=True))
        await db.commit()
    yield


def client(uid=None):
    headers = {"Authorization": f"Bearer {create_access_token({'sub': uid, 'role': 'x'})}"} if uid else {}
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://music.bazzy.tv", headers=headers)


def wav(seconds=1) -> bytes:
    rate, n = 8000, 8000 * seconds
    data = b"\x00\x00" * n
    return (b"RIFF" + struct.pack("<I", 36 + len(data)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, rate, rate * 2, 2, 16)
            + b"data" + struct.pack("<I", len(data)) + data)


PNG = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000"
                    "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082")


async def earnings(uid):
    async with AsyncSessionLocal() as db:
        fm = (await db.execute(select(FilmmakerProfile).where(FilmmakerProfile.user_id == uid))).scalar_one_or_none()
        if not fm:
            return 0
        rows = (await db.execute(select(FilmmakerEarning).where(FilmmakerEarning.filmmaker_id == fm.id))).scalars().all()
        return sum(r.credits_earned for r in rows)


async def balance(uid):
    async with AsyncSessionLocal() as db:
        return (await db.get(User, uid)).credit_balance


def test_helpers():
    assert _title_from("02 - Night Drive (mix 3).wav") == "Night Drive (mix 3)"
    assert mazzy_base("https://box.bazzy.tv/p/abcdEFGH1234")[1] == "abcdEFGH1234"
    for bad in ["http://box.bazzy.tv/p/abcdEFGH1234", "https://evil.example/p/abcdEFGH1234",
                "https://box.bazzy.tv/files/x", "https://169.254.169.254/p/abcdEFGH1234"]:
        with pytest.raises(HTTPException):
            mazzy_base(bad)


async def test_artist_page_setup():
    async with client(ARTIST) as c:
        r = await c.get("/api/v1/music/me")
        assert r.json()["artist"] is None
        r = await c.put("/api/v1/music/me", json={
            "name": "Tuba Skinny", "tagline": "Brass from the Marigny", "hometown": "New Orleans", "genres": ["Jazz"],
            "socials": {"instagram": "instagram.com/tubaskinny", "nope": "x", "website": ""},
            "representation": [{"role": "Booking agent", "name": "Ana Ruiz", "company": "Crescent Booking", "email": "ana@cb.example"},
                               {"role": "Lawyer", "name": "D. Hale", "company": "Hale LLP"}],
            "is_published": True})
        assert r.status_code == 200, r.text
        a = r.json()["artist"]
        assert a["slug"] == "tuba-skinny"
        assert a["socials"] == {"instagram": "https://instagram.com/tubaskinny"}
        assert [x["role"] for x in a["representation"]] == ["Booking agent", "Lawyer"]
        assert (await c.post("/api/v1/music/me/photo", files={"file": ("me.png", PNG, "image/png")})).status_code == 200


async def test_release_tracks_and_publish():
    async with client(ARTIST) as c:
        r = await c.post("/api/v1/music/releases", json={"title": "Some Kind-a-Shake", "kind": "album"})
        assert r.status_code == 201
        rid = r.json()["id"]
        state["release"] = rid
        # Can't release without artwork and a song
        assert (await c.post(f"/api/v1/music/releases/{rid}/publish")).status_code == 400
        r = await c.post(f"/api/v1/music/releases/{rid}/tracks", files={"file": ("01 - Jubilee Stomp.wav", wav(), "audio/wav")})
        assert r.status_code == 201, r.text
        t = r.json()
        assert t["title"] == "Jubilee Stomp" and t["play_credits"] == 3 and t["has_audio"]
        state["track"] = t["id"]
        assert (await c.post(f"/api/v1/music/releases/{rid}/tracks", files={"file": ("x.exe", b"MZ", "application/octet-stream")})).status_code == 400
        assert (await c.post(f"/api/v1/music/releases/{rid}/artwork", files={"file": ("cover.png", PNG, "image/png")})).status_code == 200
        r = await c.patch(f"/api/v1/music/tracks/{t['id']}", json={
            "isrc": "US-AB1-26-00001", "iswc": "T-123.456.789-0",
            "p_line": "℗ 2026 Tuba Skinny", "c_line": "2026 Skinny Songs (BMI)",
            "credits": [{"name": "Erika Lewis", "role": "Vocals"}, {"name": "Shaye Cohn", "role": "Cornet"},
                        {"name": "Bassy Bob", "role": "Mix engineer"}],
            "publishing": [{"publisher": "Erika Lewis", "company": "Skinny Songs", "pro": "BMI", "ipi": "00123456789", "percent": 100}]})
        assert r.status_code == 200, r.text
        assert r.json()["isrc"] == "USAB12600001"
        assert r.json()["iswc"] == "T-123.456.789-0"
        assert r.json()["p_line"] == "2026 Tuba Skinny" and r.json()["c_line"] == "2026 Skinny Songs (BMI)"
        bad = await c.patch(f"/api/v1/music/tracks/{t['id']}", json={"publishing": [
            {"publisher": "A", "percent": 60}, {"publisher": "B", "percent": 60}]})
        assert bad.status_code == 400
        await own_songs(c, rid)
        assert (await c.post(f"/api/v1/music/releases/{rid}/publish")).json()["status"] == "published"


async def test_public_page_and_preview():
    async with client() as c:
        page = (await c.get("/api/v1/music/artists/tuba-skinny")).json()
        assert page["owner"] is False
        assert page["releases"][0]["tracks"][0]["publishing"][0]["pro"] == "BMI"
        assert page["representation"][0]["company"] == "Crescent Booking"
        home = (await c.get("/api/v1/music/home")).json()
        assert home["artists"][0]["slug"] == "tuba-skinny" and home["releases"][0]["track_count"] == 1
        p = (await c.get(f"/api/v1/music/tracks/{state['track']}/preview")).json()
        assert p["preview_seconds"] == 30
        f = await c.get(p["url"])
        assert f.status_code == 200 and f.content[4:8] == b"ftyp"   # the cut copy, not the WAV master
        assert (await c.get(p["url"].replace("sig=", "sig=0"))).status_code == 404
        # Playing the whole song needs an account
        assert (await c.post(f"/api/v1/music/tracks/{state['track']}/play")).status_code == 401


async def test_listen_charges_fan_and_pays_artist_at_once():
    async with client(FAN) as c:
        r = await c.post(f"/api/v1/music/tracks/{state['track']}/play")
        assert r.status_code == 200, r.text
        assert r.json()["charged"] == 3 and r.json()["credits"] == 997
        # Replays within 24 hours are free
        assert (await c.post(f"/api/v1/music/tracks/{state['track']}/play")).json()["charged"] == 0
    assert await balance(FAN) == 997
    assert await earnings(ARTIST) == creator_share(3) == Decimal("2.16")
    # Paid to the millicredit: a 3-credit listen pays the artist 2.16
    async with AsyncSessionLocal() as db:
        t = await db.get(MusicTrack, state["track"])
        assert t.gross_credits == 3 and t.paid_credits == creator_share(3) and t.plays == 2


async def test_broke_fan_is_told_how_much():
    async with client(POOR) as c:
        r = await c.post(f"/api/v1/music/tracks/{state['track']}/play")
        assert r.status_code == 402
        assert r.json()["detail"]["needed"] == 3
    assert await balance(POOR) == 1


async def test_split_sheet_divides_a_purchase():
    async with client(PRODUCER) as c:  # not the owner
        r = await c.post("/api/v1/splits", json={"name": "x", "app": "music", "source_ref": state["track"],
                                                  "shares": [{"email": "prod@example.com", "role": "producer", "percent": 100}]})
        assert r.status_code == 403
    async with client(ARTIST) as c:
        r = await c.post("/api/v1/splits", json={"name": "Jubilee Stomp", "app": "music", "source_ref": state["track"],
                                                  "shares": [{"email": "band@example.com", "role": "band", "percent": 75},
                                                             {"email": "prod@example.com", "name": "Prod", "role": "producer", "percent": 25}]})
        assert r.status_code == 201, r.text
    before_band = await earnings(ARTIST)
    async with client(FAN) as c:
        assert (await c.post(f"/api/v1/music/tracks/{state['track']}/buy")).status_code == 409   # terms not accepted
        r = await c.post(f"/api/v1/music/tracks/{state['track']}/buy", json={"terms": LISTENING_TERMS})
        assert r.json()["status"] == "bought" and r.json()["charged"] == 99
        assert (await c.post(f"/api/v1/music/tracks/{state['track']}/buy")).json()["status"] == "already_owned"
        lib = (await c.get("/api/v1/music/library")).json()
        assert lib[0]["track"]["access"]["kind"] == "buy"
    owed = creator_share(3 + 99) - creator_share(3)
    prod = await earnings(PRODUCER)
    assert prod == (owed * 2500 / 10000).quantize(Decimal("0.001"), rounding=ROUND_DOWN)
    assert (await earnings(ARTIST)) - before_band + prod == owed
    async with client() as c:  # splits show names and roles, never emails
        page = (await c.get("/api/v1/music/artists/tuba-skinny")).json()
        sp = page["releases"][0]["tracks"][0]["splits"]
        assert {s["role"] for s in sp} == {"band", "producer"}
        assert "email" not in sp[0] and "example.com" not in str(sp)


async def test_reviews_videos_and_drafts():
    async with client(ARTIST) as c:
        r = await c.post("/api/v1/music/reviews", json={"outlet": "OffBeat", "headline": "Brass that swings",
                                                         "excerpt": "A joyful record.", "url": "offbeat.com/review",
                                                         "rating": "4/5", "published_on": "2026-11-30", "release_id": state["release"]})
        assert r.status_code == 201 and r.json()["url"] == "https://offbeat.com/review"
        assert (await c.post("/api/v1/music/videos", json={"title": "Jubilee Stomp (live)", "kind": "concert",
                                                            "url": "https://www.youtube.com/watch?v=abc"})).status_code == 201
        d = await c.post("/api/v1/music/releases", json={"title": "Unfinished demos"})
        draft = d.json()["id"]
        mine = (await c.get("/api/v1/music/artists/tuba-skinny")).json()
        assert mine["owner"] and any(x["id"] == draft for x in mine["releases"])
        # Released songs that fans paid for can't be deleted
        assert (await c.delete(f"/api/v1/music/releases/{state['release']}")).status_code == 409
        assert (await c.delete(f"/api/v1/music/releases/{draft}")).status_code == 204
    async with client() as c:
        page = (await c.get("/api/v1/music/artists/tuba-skinny")).json()
        assert all(x["status"] == "published" for x in page["releases"])
        assert page["reviews"][0]["outlet"] == "OffBeat"
        assert page["videos"][0]["kind"] == "concert"


async def test_mazzy_playlist_becomes_a_draft_release(monkeypatch):
    """A Mazzy share link: songs come over in order (videos skipped), the cover becomes the artwork."""
    real = httpx.AsyncClient
    tsv = "0\taudio\t100\t01 - Basin Street.wav\n1\tvideo\t100\tdailies.mp4\n2\taudio\t100\t02 - Panama.wav\n"

    def handler(req: httpx.Request):
        assert req.url.host == "box.bazzy.tv"
        if req.url.path.endswith("/tracks.tsv"):
            return httpx.Response(200, text=tsv)
        if req.url.path.endswith("/cover"):
            return httpx.Response(200, content=PNG, headers={"content-type": "image/png"})
        if "/t/" in req.url.path:
            return httpx.Response(200, content=wav())
        return httpx.Response(404)

    def fake(*a, **kw):
        kw.pop("follow_redirects", None)
        return real(transport=httpx.MockTransport(handler), **{k: v for k, v in kw.items() if k == "timeout"})

    async with client(ARTIST) as c:  # build the client before patching
        monkeypatch.setattr(httpx, "AsyncClient", fake)
        r = await c.post("/api/v1/music/import/mazzy", json={"url": "https://box.bazzy.tv/p/AbCdEfGh1234", "title": "Live at Greenhouse", "kind": "ep"})
        assert r.status_code == 202, r.text
        assert r.json()["songs"] == 2
        monkeypatch.setattr(httpx, "AsyncClient", real)
        page = (await c.get("/api/v1/music/artists/tuba-skinny")).json()
    rel = next(x for x in page["releases"] if x["title"] == "Live at Greenhouse")
    assert rel["status"] == "draft" and rel["artwork_url"]
    assert [t["title"] for t in rel["tracks"]] == ["Basin Street", "Panama"]


def test_millicredits():
    from app.services.money import mc, num
    from app.services.splits import allocate

    class S:  # a split line
        def __init__(self, bp): self.bp = bp
    # A 3-credit listen split ten ways: exactly 0.216 each of the 2.16 creator share
    cuts = allocate(creator_share(3), [S(1000)] * 10)
    assert cuts == [Decimal("0.216")] * 10 and sum(cuts) == Decimal("2.16")
    # Thirds: leftovers go to the first line, total is exact
    cuts = allocate(Decimal("1"), [S(3334), S(3333), S(3333)])
    assert cuts == [Decimal("0.334"), Decimal("0.333"), Decimal("0.333")]
    assert mc(0.1) == Decimal("0.100") and num(Decimal("5.000")) == 5 and num(Decimal("2.160")) == 2.16


async def test_fractional_price_and_payout_keeps_the_fraction(monkeypatch):
    from app.services import credit_service as cs
    from app.models.models import FilmmakerEarning, Payout

    async with client(ARTIST) as c:
        page = (await c.get("/api/v1/music/me")).json()["artist"]
        tid = page["releases"][0]["tracks"][0]["id"]
        r = await c.patch(f"/api/v1/music/tracks/{tid}", json={"play_credits": 1.5})
        assert r.status_code == 200 and r.json()["play_credits"] == 1.5

    # Earnings of 12.345 credits pay out 12¢ by bank; 0.345 stays payable.
    async with AsyncSessionLocal() as db:
        fm = (await db.execute(select(FilmmakerProfile).where(FilmmakerProfile.user_id == PRODUCER))).scalar_one()
        for e in (await db.execute(select(FilmmakerEarning).where(FilmmakerEarning.filmmaker_id == fm.id))).scalars():
            e.settled = True
        db.add(FilmmakerEarning(filmmaker_id=fm.id, credits_earned=Decimal("12.345"), usd_equivalent=0.12345, settled=False,
                                created_at=datetime.now(timezone.utc) - timedelta(days=8)))
        fm.stripe_connect_id = "acct_test"
        await db.commit()
        fid = fm.id
    sent = {}

    class FakeStripe:
        class StripeError(Exception): ...
        class Transfer:
            @staticmethod
            def create(**kw):
                sent.update(kw)
                return type("T", (), {"id": "tr_1"})()
    monkeypatch.setattr(cs, "stripe", FakeStripe)
    monkeypatch.setattr(cs.settings, "MIN_PAYOUT_USD", 0.10)
    import app.services.stripe_connect as sc
    monkeypatch.setattr(sc, "transfers_status", lambda acct: "active")
    async with AsyncSessionLocal() as db:
        out = await cs.CreditService().trigger_payout(db, fid)
    assert sent["amount"] == 12 and out["amount_usd"] == 0.12
    async with AsyncSessionLocal() as db:
        left = (await db.execute(select(FilmmakerEarning).where(FilmmakerEarning.filmmaker_id == fid,
                                                                FilmmakerEarning.settled == False))).scalars().all()  # noqa: E712
        assert [e.credits_earned for e in left] == [Decimal("0.345")]


async def test_credits_link_bazzy_members():
    """A credit with a member's email becomes a contact link; the email itself never reaches fans."""
    from app.services import mailer
    tid = state["track"]
    async with client(ARTIST) as c:
        bad = await c.patch(f"/api/v1/music/tracks/{tid}", json={"credits": [{"name": "X", "role": "Bass", "email": "nope"}]})
        assert bad.status_code == 400
        r = await c.patch(f"/api/v1/music/tracks/{tid}", json={"credits": [
            {"name": "Erika Lewis", "role": "Vocals"},
            {"name": "Prod", "role": "Producer", "email": "PROD@example.com"},
            {"name": "Not On Bazzy", "role": "Drums", "email": "someone@else.com"}]})
        assert r.status_code == 200, r.text
        cr = r.json()["credits"]
        assert cr[1] == {"name": "Prod", "role": "Producer", "member_id": PRODUCER, "email": "prod@example.com"}
        assert "member_id" not in cr[2] and cr[2]["email"] == "someone@else.com"   # artist still sees it
    async with client() as c:
        cr = (await c.get("/api/v1/music/artists/tuba-skinny")).json()["releases"][0]["tracks"][0]["credits"]
        assert cr[1] == {"name": "Prod", "role": "Producer", "member_id": PRODUCER}
        assert all("email" not in x for x in cr)
        info = (await c.get(f"/api/v1/music/members/{PRODUCER}/contact")).json()
        assert info["via"] == "message" and "email" not in info
        assert (await c.post(f"/api/v1/music/members/{PRODUCER}/message", json={"text": "hi"})).status_code == 401
    async with client(FAN) as c:
        n = len(mailer.OUTBOX)
        r = await c.post(f"/api/v1/music/members/{PRODUCER}/message", json={"text": "Loved the horns.", "track_id": tid})
        assert r.status_code == 202
        msg = mailer.OUTBOX[n]
        body = msg.get_body(("plain",)).get_content()
        assert msg["To"] == "prod@example.com" and "Loved the horns." in body
        assert "fan@example.com" not in body and "/reply?t=" in body        # anonymous both ways
    async with client(PRODUCER) as c:
        assert (await c.put("/api/v1/music/contact/me", json={"contact_pref": "email"})).json()["contact_pref"] == "email"
        assert (await c.get(f"/api/v1/music/members/{PRODUCER}/contact")).json()["email"] == "prod@example.com"
        await c.put("/api/v1/music/contact/me", json={"contact_pref": "none"})
    async with client(FAN) as c:
        assert (await c.post(f"/api/v1/music/members/{PRODUCER}/message", json={"text": "hi"})).status_code == 403
    async with client(PRODUCER) as c:
        await c.put("/api/v1/music/contact/me", json={"contact_pref": "message"})


async def test_listener_playlists():
    tid = state["track"]
    async with client() as c:
        assert (await c.post("/api/v1/music/playlists", json={"name": "x"})).status_code == 401
    async with client(FAN) as c:
        r = await c.post("/api/v1/music/playlists", json={"name": " Sunday Stomp ", "track_ids": [tid, tid, "nope"]})
        assert r.status_code == 201, r.text
        p = r.json()
        assert p["name"] == "Sunday Stomp" and p["song_count"] == 1 and p["is_public"] is False and p["mine"]
        assert p["items"][0]["track"]["id"] == tid and p["items"][0]["artist"]["slug"] == "tuba-skinny"
        pid = p["id"]
        assert (await c.post(f"/api/v1/music/playlists/{pid}/tracks", json={"track_id": tid})).json()["status"] == "already_there"
        assert (await c.post(f"/api/v1/music/playlists/{pid}/tracks", json={"track_id": "nope"})).status_code == 404
        mine = (await c.get("/api/v1/music/playlists")).json()
        assert [x["id"] for x in mine] == [pid] and mine[0]["track_ids"] == [tid] and mine[0]["covers"]
        assert (await c.patch(f"/api/v1/music/playlists/{pid}", json={"track_order": []})).status_code == 400
    # Private: nobody else can open or change it
    async with client(POOR) as c:
        assert (await c.get(f"/api/v1/music/playlists/{pid}")).status_code == 404
        assert (await c.post(f"/api/v1/music/playlists/{pid}/tracks", json={"track_id": tid})).status_code == 404
    async with client(FAN) as c:
        r = await c.patch(f"/api/v1/music/playlists/{pid}", json={"is_public": True, "description": "For the porch"})
        assert r.json()["is_public"] and r.json()["description"] == "For the porch"
    async with client() as c:
        shared = (await c.get(f"/api/v1/music/playlists/{pid}")).json()
        assert shared["owner_name"] == "Fan" and shared["mine"] is False and shared["song_count"] == 1
        assert all("email" not in x for x in shared["items"][0]["track"]["credits"])
    async with client(POOR) as c:
        assert (await c.delete(f"/api/v1/music/playlists/{pid}")).status_code == 404
    async with client(FAN) as c:
        assert (await c.delete(f"/api/v1/music/playlists/{pid}/tracks/{tid}")).status_code == 204
        assert (await c.get(f"/api/v1/music/playlists/{pid}")).json()["song_count"] == 0
        assert (await c.delete(f"/api/v1/music/playlists/{pid}")).status_code == 204
        assert (await c.get("/api/v1/music/playlists")).json() == []


async def test_credit_links_when_colleague_joins_later():
    """Credited by email before joining: signing up and confirming the email turns the credit into a link."""
    from urllib.parse import parse_qs, urlparse
    from app.api.routes.auth import verify_link
    from app.services.music_links import link_member_credits
    tid = state["track"]
    async with client(ARTIST) as c:
        r = await c.patch(f"/api/v1/music/tracks/{tid}", json={"credits": [
            {"name": "Max Bien-Kahn", "role": "Guitar", "email": "Max@Later.com"},
            {"name": "Barnabus Johnson", "role": "Trombone"}]})
        assert "member_id" not in r.json()["credits"][0]
    # Joins Bazzy, but hasn't confirmed the address yet: no link
    async with client() as c:
        r = await c.post("/api/v1/auth/register", json={"email": "max@later.com", "password": "pw-12345678", "display_name": "Max"})
        assert r.status_code == 201, r.text
        max_id = r.json()["user_id"]
        page = (await c.get("/api/v1/music/artists/tuba-skinny")).json()
        assert "member_id" not in page["releases"][0]["tracks"][0]["credits"][0]
        async with AsyncSessionLocal() as db:
            u = await db.get(User, max_id)
            assert await link_member_credits(db, u) == 0
            token = parse_qs(urlparse(verify_link(u)).query)["token"][0]
        r = await c.post("/api/v1/auth/verify-email", json={"token": token})
        assert r.json()["linked_credits"] == 1
        cr = (await c.get("/api/v1/music/artists/tuba-skinny")).json()["releases"][0]["tracks"][0]["credits"]
        assert cr[0] == {"name": "Max Bien-Kahn", "role": "Guitar", "member_id": max_id}
        assert (await c.get(f"/api/v1/music/members/{max_id}/contact")).json()["via"] == "message"


async def test_credit_name_matches_are_confirmed_by_the_artist():
    tid = state["track"]
    async with AsyncSessionLocal() as db:
        db.add(User(id=(bj := str(uuid.uuid4())), email="bj@example.com", hashed_password="x", display_name=" barnabus johnson", is_verified=True))
        db.add(User(email="bj2@example.com", hashed_password="x", display_name="Barnabus Johnson", is_verified=False))  # unconfirmed: never suggested
        await db.commit()
    async with client(FAN) as c:
        assert (await c.get("/api/v1/music/credit-matches")).json() == []          # not an artist
    async with client(ARTIST) as c:
        m = (await c.get("/api/v1/music/credit-matches")).json()
        assert len(m) == 1 and m[0]["name"] == "Barnabus Johnson" and m[0]["songs"][0]["track_id"] == tid
        assert [x["member_id"] for x in m[0]["candidates"]] == [bj]
        # Nothing is linked until the artist confirms
        cr = (await c.get("/api/v1/music/artists/tuba-skinny")).json()["releases"][0]["tracks"][0]["credits"]
        assert "member_id" not in cr[1]
        r = await c.post("/api/v1/music/credit-matches", json={"track_id": tid, "name": "barnabus johnson", "member_id": bj})
        assert r.status_code == 200 and r.json()["linked"] == 1
        assert (await c.get("/api/v1/music/credit-matches")).json() == []
        # Saving the song again (the studio sends the link back) keeps it; renaming the credit drops it
        cr = (await c.patch(f"/api/v1/music/tracks/{tid}", json={"credits": [
            {"name": "Max Bien-Kahn", "role": "Guitar", "email": "max@later.com"},
            {"name": "Barnabus Johnson", "role": "Trombone", "member_id": bj}]})).json()["credits"]
        assert cr[1]["member_id"] == bj
        cr = (await c.patch(f"/api/v1/music/tracks/{tid}", json={"credits": [
            {"name": "Someone Else", "role": "Trombone", "member_id": bj}]})).json()["credits"]
        assert "member_id" not in cr[0]
    async with client(FAN) as c:
        assert (await c.post("/api/v1/music/credit-matches", json={"track_id": tid, "name": "x", "member_id": bj})).status_code == 404



async def test_contact_limits_and_anonymous_replies():
    """Well-known people aren't swamped: a daily cap they choose, one new message a day per sender, and
    replies (anonymous, from the email's link) always get through."""
    from urllib.parse import parse_qs, urlparse
    from app.services import mailer
    star = str(uuid.uuid4())
    fans = [str(uuid.uuid4()) for _ in range(4)]
    async with AsyncSessionLocal() as db:
        db.add(User(id=star, email="star@example.com", hashed_password="x", display_name="Star", is_verified=True))
        for i, f in enumerate(fans):
            db.add(User(id=f, email=f"f{i}@example.com", hashed_password="x", display_name=f"Fan {i}"))
        await db.commit()
    async with client(star) as c:
        assert (await c.put("/api/v1/music/contact/me", json={"contact_daily_limit": 7})).status_code == 422
        r = (await c.put("/api/v1/music/contact/me", json={"contact_daily_limit": 3})).json()
        assert r["contact_daily_limit"] == 3 and r["contact_pref"] == "message"
    async with client(fans[0]) as c:
        assert (await c.post(f"/api/v1/music/members/{star}/message", json={"text": "one"})).status_code == 202
        r = await c.post(f"/api/v1/music/members/{star}/message", json={"text": "two"})
        assert r.status_code == 429 and "already written" in r.json()["detail"]
        assert (await c.get(f"/api/v1/music/members/{star}/contact")).json()["reason"] == "sent_today"
        token = parse_qs(urlparse(mailer.OUTBOX[-1].get_body(("plain",)).get_content().split("Reply here (your email stays private): ")[1].split()[0]).query)["t"][0]
    for f in fans[1:3]:
        async with client(f) as c:
            assert (await c.post(f"/api/v1/music/members/{star}/message", json={"text": "hey"})).status_code == 202
    async with client(fans[3]) as c:
        info = (await c.get(f"/api/v1/music/members/{star}/contact")).json()
        assert info["open"] is False and info["reason"] == "busy"
        r = await c.post(f"/api/v1/music/members/{star}/message", json={"text": "hey"})
        assert r.status_code == 429 and "Try again tomorrow" in r.json()["detail"]
    # The star answers from the email's link (no sign-in), even though their inbox is "full"
    async with client() as c:
        v = (await c.get(f"/api/v1/music/reply?t={token}")).json()
        assert v["from_name"] == "Fan 0" and v["text"] == "one" and "email" not in str(v)
        assert (await c.post(f"/api/v1/music/reply?t={token}", json={"text": "thanks!"})).status_code == 202
        out = mailer.OUTBOX[-1]
        body = out.get_body(("plain",)).get_content()
        assert out["To"] == "f0@example.com" and "Star replied" in out["Subject"] and "star@example.com" not in body
        # …and the fan can answer back the same way
        t2 = parse_qs(urlparse(body.split("Reply here (your email stays private): ")[1].split()[0]).query)["t"][0]
        assert (await c.post(f"/api/v1/music/reply?t={t2}", json={"text": "anytime"})).status_code == 202
        assert mailer.OUTBOX[-1]["To"] == "star@example.com"
        assert (await c.get("/api/v1/music/reply?t=bogus")).status_code == 400
        # A reply link isn't a sign-in
        assert (await c.get("/api/v1/music/playlists", headers={"Authorization": f"Bearer {token}"})).status_code == 401


async def test_artist_pick():
    async with client(ARTIST) as c:
        slug = (await c.get("/api/v1/music/me")).json()["artist"]["slug"]
        assert (await c.put("/api/v1/music/me/pick", json={"kind": "release", "id": "nope"})).status_code == 404
        r = await c.put("/api/v1/music/me/pick", json={"kind": "release", "id": state["release"], "note": "New one!"})
        assert r.json()["pick"] == {"kind": "release", "id": state["release"], "note": "New one!"}
        assert (await c.get(f"/api/v1/music/artists/{slug}")).json()["pick"]["id"] == state["release"]
        assert (await c.put("/api/v1/music/me/pick", json={})).json()["pick"] is None
    async with client(FAN) as c:
        assert (await c.put("/api/v1/music/me/pick", json={"kind": "release", "id": state["release"]})).status_code in (403, 404)


async def test_fans_never_get_the_master(tmp_path):
    """The preview file really is 30 seconds, a listen streams the copy, and a song from before copies existed
    gets them on first play. If they can't be made, nothing plays and nothing is charged."""
    import subprocess
    from app.api.routes.music import _local_root
    from app.models.models import MusicAccess

    def seconds(content):
        f = tmp_path / "x.m4a"
        f.write_bytes(content)
        return float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(f)],
                                    capture_output=True, text=True, check=True).stdout)

    async with client(ARTIST) as c:
        t = (await c.post(f"/api/v1/music/releases/{state['release']}/tracks", data={"songwriting": SONGWRITING_TERMS}, files={"file": ("Long One.wav", wav(45), "audio/wav")})).json()
        assert "listen_key" not in t and "preview_key" not in t
        mine = (await c.post(f"/api/v1/music/tracks/{t['id']}/play")).json()
        assert (await c.get(mine["url"])).content[:4] == b"RIFF"      # the artist hears their own master
    async with AsyncSessionLocal() as db:                               # as if uploaded before copies existed
        row = await db.get(MusicTrack, t["id"])
        master, row.listen_key, row.preview_key = row.audio_key, None, None
        await db.commit()
    async with client() as c:
        p = (await c.get(f"/api/v1/music/tracks/{t['id']}/preview")).json()
        assert master not in p["url"] and abs(seconds((await c.get(p["url"])).content) - 30) < 0.2
    async with client(FAN) as c:
        r = (await c.post(f"/api/v1/music/tracks/{t['id']}/play")).json()
        assert r["charged"] and master not in r["url"] and r["type"] == "audio/mp4"
        assert abs(seconds((await c.get(r["url"])).content) - 45) < 0.2
    async with AsyncSessionLocal() as db:
        got = (await db.execute(select(MusicAccess).where(MusicAccess.user_id == FAN, MusicAccess.kind == "buy"))).scalars().all()
        assert got and all(g.terms_version == LISTENING_TERMS and g.created_at for g in got)
        row = await db.get(MusicTrack, t["id"])
        row.listen_key = row.preview_key = None
        await db.execute(MusicAccess.__table__.delete().where(MusicAccess.track_id == t["id"]))
        await db.commit()
    (_local_root() / master).write_bytes(b"not audio")
    async with client(FAN) as c:
        before = (await c.get("/api/v1/wallet/")).json()["credit_balance"]
        assert (await c.post(f"/api/v1/music/tracks/{t['id']}/play")).status_code == 503
        assert (await c.get("/api/v1/wallet/")).json()["credit_balance"] == before
    assert (await client().get(f"/api/v1/music/tracks/{t['id']}/preview")).status_code == 503


def _qta(codec: str) -> bytes:
    import subprocess
    out = f"{_tmp}/memo-{codec}.mov"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=440:d=2", "-c:a", codec, "-f", "mov", out], check=True)
    return open(out, "rb").read()


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="needs ffmpeg")
async def test_iphone_voice_memos_become_m4a():
    async with client(ARTIST) as c:
        rid = (await c.post("/api/v1/music/releases", json={"title": "Memos", "kind": "single"})).json()["id"]
        for codec in ("aac", "pcm_s16le"):
            r = await c.post(f"/api/v1/music/releases/{rid}/tracks", files={"file": ("New Recording 7.qta", _qta(codec), "application/octet-stream")})
            assert r.status_code == 201, r.text
            assert r.json()["title"] == "New Recording 7"
            async with AsyncSessionLocal() as db:
                t = await db.get(MusicTrack, r.json()["id"])
                assert t.audio_key.endswith(".m4a") and t.audio_type == "audio/mp4" and t.duration_sec == 2
        r = await c.post(f"/api/v1/music/releases/{rid}/tracks", files={"file": ("broken.qta", b"nope", "application/octet-stream")})
        assert r.status_code == 400 and "voice memo" in r.json()["detail"]
        assert (await c.delete(f"/api/v1/music/releases/{rid}")).status_code in (200, 204)


def test_show_posters_use_the_full_bazzy_live_address(monkeypatch):
    from app.api.routes import music
    from app.models.models import Title
    monkeypatch.setattr(music.settings, "LIVE_SITE_URL", "https://live.test/")
    assert music.live_poster(Title(poster_url="/posters/a.jpg")) == "https://live.test/posters/a.jpg"
    assert music.live_poster(Title(poster_url="https://cdn.test/a.jpg")) == "https://cdn.test/a.jpg"
    assert music.live_poster(Title(poster_url=None)) is None
