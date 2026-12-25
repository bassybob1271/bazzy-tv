"""Bazzy for Labels: approval, deals the artist accepts, who may change what, and who is paid."""
import os
import tempfile
import uuid
from decimal import Decimal

_tmp = tempfile.mkdtemp()
os.environ.update({
    "DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/labels.db", "SECRET_KEY": "test-secret-" + "k" * 40, "SEED_DEMO": "false",
    "UPLOAD_DIR": f"{_tmp}/uploads", "MUSIC_LOCAL_DIR": f"{_tmp}/music", "MUSIC_SITE_URL": "https://music.bazzy.tv",
    "BAZZY_STAFF_EMAILS": "staff@example.com",
})

import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402
from sqlalchemy import func, select  # noqa: E402

from app.api.routes.music import LISTENING_TERMS, SONGWRITING_TERMS, _pay_artist  # noqa: E402
from app.core.security import create_access_token  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import (FilmmakerEarning, FilmmakerProfile, MusicArtist, MusicRelease, MusicTrack, User)  # noqa: E402
from app.services import mailer  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
API = "/api/v1/music"


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def tables():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async def quiet(*a, **k):
        return True
    mailer.send = quiet
    yield


def client(uid, label=None, artist=None):
    h = {"Authorization": f"Bearer {create_access_token({'sub': uid, 'role': 'x'})}"}
    if label:
        h["X-Bazzy-Label"] = label
    if artist:
        h["X-Bazzy-Artist"] = artist
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://music.bazzy.tv", headers=h, timeout=60)


async def person(name, email=None, verified=True, credits=100_000):
    uid = str(uuid.uuid4())
    async with AsyncSessionLocal() as db:
        if not (await db.execute(select(User.id).where(User.email == "staff@example.com"))).first():
            db.add(User(id="staff", email="staff@example.com", hashed_password="x", display_name="Staff", is_verified=True))
        db.add(User(id=uid, email=email or f"{uid[:8]}@example.com", hashed_password="x", display_name=name, is_verified=verified, credit_balance=credits))
        await db.commit()
    return uid


def own(*tracks, answer="own"):
    return {"track_ids": list(tracks), "answer": answer, "terms": SONGWRITING_TERMS}


async def email_of(uid):
    async with AsyncSessionLocal() as db:
        return (await db.get(User, uid)).email


async def artist(name, songs=1, status="published"):
    """An artist with a public page and one release. Returns (user, artist id, slug, release id, track ids)."""
    uid = await person(name)
    async with client(uid) as c:
        assert (await c.put(f"{API}/me", json={"name": name, "is_published": True})).status_code == 200
    async with AsyncSessionLocal() as db:
        a = (await db.execute(select(MusicArtist).where(MusicArtist.user_id == uid))).scalar_one()
        rid, tids = await release(db, a.id, "Own Album", songs, status)
        return uid, a.id, a.slug, rid, tids


async def release(db, artist_id, title, songs=1, status="published"):
    r = MusicRelease(id=str(uuid.uuid4()), artist_id=artist_id, title=title, status=status, artwork_key="https://x.test/a.jpg")
    db.add(r)
    tids = [str(uuid.uuid4()) for _ in range(songs)]
    for i, t in enumerate(tids):
        db.add(MusicTrack(id=t, release_id=r.id, artist_id=artist_id, title=f"Song {i + 1}", position=i, play_credits=100, buy_credits=1000,
                          audio_key="https://x.test/a.mp3", credits=[], publishing=[]))
    await db.commit()
    return r.id, tids


async def label(name="Night Owl Records", kind="label"):
    uid = await person(name)
    async with client(uid) as c, client("staff") as s:
        r = await c.post(f"{API}/labels", json={"name": name, "kind": kind, "about": "We put out records in Brooklyn."})
        assert r.status_code == 201, r.text
        assert (await s.post(f"{API}/labels/review/{r.json()['id']}", json={"status": "approved"})).status_code == 200
    return uid, r.json()["id"]


async def deal(owner, lid, artist_user, accept=True, **body):
    async with client(owner, lid) as c:
        r = await c.post(f"{API}/labels/deals", json={"label_percent": 50} | body)
        assert r.status_code == 201, r.text
    if accept:
        async with client(artist_user) as c:
            x = await c.post(f"{API}/labels/offers/{r.json()['id']}/accept")
            assert x.status_code == 200, x.text
    return r.json()["id"]


async def earned(uid) -> Decimal:
    async with AsyncSessionLocal() as db:
        v = (await db.execute(select(func.coalesce(func.sum(FilmmakerEarning.credits_earned), 0)).join(
            FilmmakerProfile, FilmmakerProfile.id == FilmmakerEarning.filmmaker_id).where(FilmmakerProfile.user_id == uid))).scalar()
        return Decimal(str(v)).quantize(Decimal("0.001"))


async def sell(track_id, credits=1000, ref=None):
    """A sale straight through the payment code: 1000 credits leaves creators 720."""
    async with AsyncSessionLocal() as db:
        t = await db.get(MusicTrack, track_id)
        await _pay_artist(db, t, await db.get(MusicArtist, t.artist_id), Decimal(credits), ref or f"music:buy:{uuid.uuid4().hex}")
        await db.commit()


async def test_only_bazzy_approves_a_label():
    uid = await person("Impostor")
    async with client(uid) as c:
        r = await c.post(f"{API}/labels", json={"name": "Big Famous Records", "about": "Trust me, it's really us."})
        assert r.json()["status"] == "pending"
        lid = r.json()["id"]
        assert (await c.get(f"{API}/labels/review")).status_code == 403
        assert (await c.post(f"{API}/labels/review/{lid}", json={"status": "approved"})).status_code == 403
        assert (await c.post(f"{API}/labels/deals", json={"name": "X", "email": "x@example.com", "label_percent": 50})).status_code == 403
        assert (await c.get(f"{API}/labels/artists?q=ab")).status_code == 403
    unconfirmed = await person("New", verified=False)
    async with client(unconfirmed) as c:
        assert (await c.post(f"{API}/labels", json={"name": "Nope Records", "about": "Not confirmed yet."})).status_code == 403
    async with client("staff") as s:
        assert (await s.post(f"{API}/labels/review/{lid}", json={"status": "declined"})).status_code == 200


async def test_nothing_changes_until_the_artist_accepts():
    au, aid, slug, rid, (tid,) = await artist("Quiet Hours")
    lu, lid = await label("Pending Records")
    did = await deal(lu, lid, au, accept=False, artist_id=aid, existing=[rid])
    await sell(tid)
    assert (await earned(au), await earned(lu)) == (Decimal("720"), 0)
    other = await person("Nosy")
    async with client(other) as c:
        assert (await c.post(f"{API}/labels/offers/{did}/accept")).status_code == 404
    async with client(lu, lid, slug) as c:       # the label can't accept its own offer, or touch the page meanwhile
        assert (await c.post(f"{API}/labels/offers/{did}/accept")).status_code == 404
        assert (await c.post(f"{API}/releases", json={"title": "Sneaky"})).status_code == 403
        assert (await c.patch(f"{API}/tracks/{tid}", json={"title": "Mine now"})).status_code == 403
    async with client(au) as c:
        x = (await c.get(f"{API}/labels/offers")).json()["deals"][0]
        assert (x["label_percent"], x["artist_percent"], x["publishing_percent"], x["existing"][0]["title"]) == (50, 50, 15, "Own Album")
        assert (await c.post(f"{API}/labels/offers/{did}/decline")).status_code == 200
        assert (await c.post(f"{API}/labels/offers/{did}/accept")).status_code == 409


async def test_the_split_covers_only_the_labels_music():
    au, aid, slug, rid, (own,) = await artist("Half Moon")
    lu, lid = await label("Harbor Records")
    await deal(lu, lid, au, artist_id=aid, label_percent=60)
    async with client(lu, lid, slug) as c:
        made = (await c.post(f"{API}/releases", json={"title": "Label Album"})).json()
        assert made["label"] == "Harbor Records"
        assert (await c.patch(f"{API}/releases/{rid}", json={"title": "Hijacked"})).status_code == 404      # the artist's own music
        assert (await c.patch(f"{API}/tracks/{own}", json={"title": "Hijacked"})).status_code == 404
        assert (await c.get(f"{API}/labels/artists/{aid}/music")).json()["releases"][0]["title"] == "Label Album"
        for path, body in (("/reviews", {"outlet": "x"}), ("/videos", {"title": "x", "url": "https://x.test"})):
            assert (await c.post(API + path, json=body)).status_code == 403
        assert (await c.put(f"{API}/me/pick", json={})).status_code == 403
    async with AsyncSessionLocal() as db:
        t = MusicTrack(id=str(uuid.uuid4()), release_id=made["id"], artist_id=aid, title="Signed", play_credits=100, buy_credits=1000, credits=[], publishing=[])
        db.add(t)
        await db.commit()
        signed = t.id
    await sell(own)
    assert (await earned(au), await earned(lu)) == (Decimal("720"), 0)
    await sell(signed)
    assert (await earned(au), await earned(lu)) == (Decimal("720") + Decimal("288"), Decimal("432"))


async def test_publishers_first_and_the_artists_own_split_divides_the_artists_part():
    au, aid, slug, rid, (tid,) = await artist("Four Piece")
    lu, lid = await label("Split Records")
    writer, drummer = await person("Writer", "writer@example.com"), await person("Drummer", "drummer@example.com")
    async with client(au) as c:
        r = await c.patch(f"{API}/tracks/{tid}", json={"publishing": [{"publisher": "Writer", "percent": 100, "email": "writer@example.com"}]})
        assert r.status_code == 200, r.text
        me = await email_of(au)
        r = await c.post("/api/v1/splits", json={"name": "Song 1", "app": "music", "source_ref": tid, "shares": [
            {"email": me, "role": "band", "percent": 75}, {"email": "drummer@example.com", "role": "drums", "percent": 25}]})
        assert r.status_code == 201, r.text
    await deal(lu, lid, au, artist_id=aid, scope="release", scope_id=rid, label_percent=50, publishing_percent=10)
    await sell(tid)
    # 720: 72 to the writer, then 648 in half; the band's 324 is divided 75/25
    assert [await earned(x) for x in (writer, lu, au, drummer)] == [Decimal("72"), Decimal("324"), Decimal("243"), Decimal("81")]
    async with client(lu, lid) as c:
        s = (await c.get(f"{API}/labels/statement")).json()
        assert (s["label_credits"], s["artist_credits"], s["lines"][0]["sales"], s["lines"][0]["artist"]) == (324, 324, 1, "Four Piece")
    async with client(au) as c:
        s = (await c.get(f"{API}/labels/offers/statement")).json()
        assert (s["label_credits"], s["artist_credits"]) == (324, 324) and "waiting_credits" not in s


async def test_neither_side_can_move_the_money_after_the_deal():
    au, aid, slug, rid, (tid,) = await artist("Locked In")
    lu, lid = await label("Fair Records")
    await deal(lu, lid, au, artist_id=aid, existing=[rid])
    async with client(au) as c:
        for body in ({"play_credits": 0}, {"buy_credits": 1}, {"publishing_share": 100}, {"master": {"owner": "Locked In", "percent": 50}}):
            r = await c.patch(f"{API}/tracks/{tid}", json=body)
            assert r.status_code == 403, (body, r.text)
        assert (await c.delete(f"{API}/tracks/{tid}")).status_code == 403
        assert (await c.delete(f"{API}/releases/{rid}")).status_code == 403
        assert (await c.post(f"{API}/releases/{rid}/publish?on=false")).status_code == 403
        r = (await c.get(f"{API}/me")).json()["artist"]["releases"][0]
        t = r["tracks"][0]
        assert r["label_release"] == "Fair Records" and t["deal"]["artist_percent"] == 50 and t["master"]["owner"] == "Fair Records"
        # saving the song with everything unchanged, as the editor does, still works
        ok = await c.patch(f"{API}/tracks/{tid}", json={"title": "New Title", "play_credits": t["play_credits"], "buy_credits": t["buy_credits"],
                                                       "publishing_share": t["publishing_share"], "master": t["master"],
                                                       "publishing": [{"publisher": "Writer", "percent": 100, "email": "w2@example.com"}]})
        assert ok.status_code == 200, ok.text
    async with client(lu, lid, slug) as c:
        assert (await c.patch(f"{API}/tracks/{tid}", json={"play_credits": 5})).status_code == 200      # the label sets the price
        assert (await c.patch(f"{API}/tracks/{tid}", json={"publishing_share": 100})).status_code == 403
        r = await c.patch(f"{API}/tracks/{tid}", json={"publishing": [{"publisher": "Fair Publishing", "percent": 100, "email": "label@example.com"}]})
        assert r.status_code == 403                                                                     # the writers' money isn't the label's to move


async def test_new_terms_need_a_new_yes_and_only_touch_new_sales():
    au, aid, slug, rid, (tid,) = await artist("Second Round")
    lu, lid = await label("Terms Records")
    first = await deal(lu, lid, au, artist_id=aid, existing=[rid], label_percent=50)
    await sell(tid)
    second = await deal(lu, lid, au, accept=False, artist_id=aid, label_percent=80)
    await sell(tid)
    assert (await earned(au), await earned(lu)) == (Decimal("720"), Decimal("720"))      # still 50/50
    async with client(au) as c:
        x = next(d for d in (await c.get(f"{API}/labels/offers")).json()["deals"] if d["id"] == second)
        assert x["before"]["label_percent"] == 50 and x["label_percent"] == 80
        assert (await c.post(f"{API}/labels/offers/{second}/accept")).status_code == 200
        assert [d["id"] for d in (await c.get(f"{API}/labels/offers")).json()["deals"]] == [second] != [first]
    await sell(tid)
    assert (await earned(au), await earned(lu)) == (Decimal("864"), Decimal("1296"))


async def test_a_page_prepared_for_an_artist_who_joins_later():
    lu, lid = await label("Scout Records")
    did = await deal(lu, lid, None, accept=False, name="Rosa Vale", email="Rosa@Example.com")
    async with client(lu, lid) as c:
        row = (await c.get(f"{API}/labels/me")).json()["roster"][0]
        assert (row["joined"], row["can_add"], row["active"]) == (False, True, False)
        slug, aid = row["artist"]["slug"], row["artist"]["id"]
    async with client(lu, lid, slug) as c:
        made = (await c.post(f"{API}/releases", json={"title": "Debut"})).json()
        async with AsyncSessionLocal() as db:
            r = await db.get(MusicRelease, made["id"])
            r.artwork_key = "https://x.test/a.jpg"
            tid = str(uuid.uuid4())
            db.add(MusicTrack(id=tid, release_id=r.id, artist_id=aid, title="First", audio_key="https://x.test/a.mp3", play_credits=100, buy_credits=1000, credits=[], publishing=[]))
            await db.commit()
        # songwriters can be filled in, and corrected, before the artist joins
        for name in ("Rosa Vlae", "Rosa Vale"):
            r = await c.patch(f"{API}/tracks/{tid}", json={"publishing": [{"publisher": name, "percent": 100, "email": "rosa@example.com"}]})
            assert r.status_code == 200, r.text
        r = await c.post(f"{API}/releases/{made['id']}/publish")
        assert r.status_code == 400 and "accept" in r.json()["detail"]
    async with client(lu) as c:
        assert (await c.get(f"{API}/artists/{slug}")).status_code == 404                 # nobody can see it
        assert (await c.post(f"{API}/labels/deals", json={"name": "Me", "email": await email_of(lu), "label_percent": 50})).status_code == 400
    fake = await person("Not Rosa", "rosa2@example.com")
    unconfirmed = await person("Rosa", "rosa@example.com", verified=False)
    async with client(fake) as c:
        assert (await c.get(f"{API}/labels/offers")).json()["deals"] == []
        assert (await c.post(f"{API}/labels/offers/{did}/accept")).status_code == 404
    async with client(unconfirmed) as c:
        assert (await c.get(f"{API}/labels/offers")).json()["deals"] == []
        assert (await c.post(f"{API}/labels/offers/{did}/accept")).status_code == 403
    async with AsyncSessionLocal() as db:
        (await db.get(User, unconfirmed)).is_verified = True
        await db.commit()
    async with client(unconfirmed) as c:
        assert (await c.get(f"{API}/labels/offers")).json()["deals"][0]["new_page"] is True
        assert (await c.post(f"{API}/labels/offers/{did}/accept")).status_code == 200
        page = (await c.get(f"{API}/me")).json()
        assert page["access"] == "owner" and page["artist"]["name"] == "Rosa Vale" and page["artist"]["releases"][0]["title"] == "Debut"
        assert page["artist"]["slug"] == "rosa-vale" != slug
        slug = "rosa-vale"
    async with client(lu, lid, slug) as c:
        r = await c.post(f"{API}/releases/{made['id']}/publish")
        assert r.status_code == 400 and "who wrote" in r.json()["detail"]
        assert (await c.put(f"{API}/releases/{made['id']}/songwriting", json=own(tid))).status_code == 200
        assert (await c.post(f"{API}/releases/{made['id']}/publish")).status_code == 200
    await sell(tid)
    # Rosa is the songwriter too: 108 first, then half of 612
    assert (await earned(unconfirmed), await earned(lu)) == (Decimal("414"), Decimal("306"))


async def test_a_prepared_page_joins_the_page_the_artist_already_has():
    au, aid, slug, rid, _ = await artist("Already Here")
    email = await email_of(au)
    lu, lid = await label("Merge Records")
    did = await deal(lu, lid, None, accept=False, name="Already Here", email=email)
    async with client(lu, lid) as c:
        s2 = (await c.get(f"{API}/labels/me")).json()["roster"][0]["artist"]["slug"]
    async with client(lu, lid, s2) as c:
        await c.post(f"{API}/releases", json={"title": "From the label"})
    async with client(au) as c:
        assert (await c.post(f"{API}/labels/offers/{did}/accept")).status_code == 200
        me = (await c.get(f"{API}/me")).json()["artist"]
        assert me["slug"] == slug and {r["title"] for r in me["releases"]} == {"Own Album", "From the label"}
    async with AsyncSessionLocal() as db:
        assert (await db.execute(select(MusicArtist).where(MusicArtist.slug == s2))).scalar_one_or_none() is None


async def test_two_labels_cant_hold_the_same_music():
    au, aid, slug, rid, (tid,) = await artist("In Demand")
    l1, i1 = await label("First Records")
    l2, i2 = await label("Late Records")
    await deal(l1, i1, au, artist_id=aid, scope="release", scope_id=rid)
    for body in ({"existing": [rid]}, {"scope": "release", "scope_id": rid}, {"scope": "track", "scope_id": tid}):
        did = await deal(l2, i2, au, accept=False, artist_id=aid, **body)
        async with client(au) as c:
            r = await c.post(f"{API}/labels/offers/{did}/accept")
            assert r.status_code == 409 and "First Records" in r.json()["detail"], r.text
    await sell(tid)
    assert await earned(l2) == 0


async def test_a_one_song_deal_stays_one_song():
    au, aid, slug, rid, (a, b) = await artist("Single Minded", songs=2)
    lu, lid = await label("Single Records")
    await deal(lu, lid, au, artist_id=aid, scope="track", scope_id=a, label_percent=25)
    async with client(lu, lid, slug) as c:
        assert (await c.patch(f"{API}/tracks/{a}", json={"isrc": "USABC2600001"})).status_code == 200
        assert (await c.patch(f"{API}/tracks/{b}", json={"title": "x"})).status_code == 404
        assert (await c.patch(f"{API}/releases/{rid}", json={"title": "x"})).status_code == 404
        assert (await c.post(f"{API}/releases", json={"title": "x"})).status_code == 403
    await sell(b)
    assert await earned(lu) == 0
    await sell(a)
    assert await earned(lu) == Decimal("180")


async def test_ending_a_deal():
    au, aid, slug, rid, (tid,) = await artist("Moving On")
    lu, lid = await label("Goodbye Records")
    did = await deal(lu, lid, au, artist_id=aid, existing=[rid])
    async with client(au) as c:
        assert (await c.post(f"{API}/labels/deals/{did}/end", json={})).status_code == 404         # not the artist's to end alone
    async with client(lu, lid, slug) as c:
        made = (await c.post(f"{API}/releases", json={"title": "Label's own"})).json()["id"]
        r = await c.post(f"{API}/labels/deals/{did}/end", json={"music": "down"})
        assert r.json()["taken_down"] == 1, r.text
        assert (await c.patch(f"{API}/tracks/{tid}", json={"title": "x"})).status_code == 403
    await sell(tid)
    assert (await earned(au), await earned(lu)) == (Decimal("720"), 0)
    async with client(au) as c:
        me = {r["id"]: r for r in (await c.get(f"{API}/me")).json()["artist"]["releases"]}
        assert me[rid]["status"] == "published" and me[rid]["tracks"][0]["master"]["owner"] == "Moving On" and "deal" not in me[rid]["tracks"][0]
        async with AsyncSessionLocal() as db:
            r = await db.get(MusicRelease, made)
            r.artwork_key = "https://x.test/a.jpg"
            db.add(MusicTrack(release_id=made, artist_id=aid, title="T", audio_key="https://x.test/a.mp3", credits=[], publishing=[]))
            await db.commit()
        assert (await c.post(f"{API}/releases/{made}/publish")).status_code == 403


async def test_a_suspended_label_waits_for_its_money_and_the_artist_doesnt():
    au, aid, slug, rid, (tid,) = await artist("Steady Pay")
    lu, lid = await label("Trouble Records")
    await deal(lu, lid, au, artist_id=aid, existing=[rid])
    async with client("staff") as s:
        assert (await s.post(f"{API}/labels/review/{lid}", json={"status": "suspended"})).status_code == 200
        await sell(tid)
        assert (await earned(au), await earned(lu)) == (Decimal("360"), 0)
        async with client(lu, lid, slug) as c:
            assert (await c.get(f"{API}/labels/statement")).json()["waiting_credits"] == 360
            assert (await c.patch(f"{API}/tracks/{tid}", json={"title": "x"})).status_code == 403
        assert (await s.post(f"{API}/labels/review/{lid}", json={"status": "approved"})).status_code == 200
        assert await earned(lu) == Decimal("360")
        await s.post(f"{API}/labels/review/{lid}", json={"status": "suspended"})
        await s.post(f"{API}/labels/review/{lid}", json={"status": "approved"})
        assert await earned(lu) == Decimal("360")                                                  # paid once


async def test_staff_access_at_the_label():
    au, aid, slug, rid, (tid,) = await artist("Roster Act")
    lu, lid = await label("Office Records")
    await deal(lu, lid, au, artist_id=aid, existing=[rid])
    books, ar, out = await person("Books", "books@example.com"), await person("A&R", "ar@example.com"), await person("Outsider")
    async with client(lu, lid) as c:
        assert (await c.post(f"{API}/labels/staff", json={"email": "books@example.com", "access": "accounting"})).status_code == 201
        m = (await c.post(f"{API}/labels/staff", json={"email": "ar@example.com", "access": "catalog"})).json()
    async with client(books, lid, slug) as c:
        assert (await c.get(f"{API}/labels/statement")).status_code == 200
        assert (await c.patch(f"{API}/tracks/{tid}", json={"title": "x"})).status_code == 403
        assert (await c.get(f"{API}/labels/artists/{aid}/music")).status_code == 403
    async with client(ar, lid, slug) as c:
        assert (await c.get(f"{API}/me/role")).json()["label"] is True
        assert (await c.patch(f"{API}/tracks/{tid}", json={"title": "Remaster"})).status_code == 200
        assert (await c.get(f"{API}/labels/statement")).status_code == 403
        assert (await c.post(f"{API}/labels/deals", json={"artist_id": aid, "label_percent": 90})).status_code == 403
        assert (await c.post(f"{API}/labels/staff", json={"email": "friend@example.com"})).status_code == 403
    async with client(lu, lid) as c:
        assert (await c.delete(f"{API}/labels/staff/{m['id']}")).status_code == 204
    for who in (ar, out):
        async with client(who, lid, slug) as c:
            assert (await c.patch(f"{API}/tracks/{tid}", json={"title": "x"})).status_code == 403
            assert (await c.get(f"{API}/labels/statement")).status_code == 404


async def test_a_label_never_sees_an_artists_drafts():
    au, aid, slug, rid, _ = await artist("Secret Songs", status="draft")
    lu, lid = await label("Curious Records")
    async with client(lu, lid) as c:
        assert (await c.get(f"{API}/labels/artists", params={"q": "secret"})).json()[0]["releases"] == []
        assert (await c.post(f"{API}/labels/deals", json={"artist_id": aid, "label_percent": 50, "existing": [rid]})).status_code == 404
        assert (await c.get(f"{API}/labels/artists/{aid}/music")).status_code == 404


async def test_a_distributor_shares_sales_but_doesnt_own_the_master():
    au, aid, slug, rid, (tid,) = await artist("Indie Forever")
    lu, lid = await label("Move It Distribution", "distributor")
    async with AsyncSessionLocal() as db:
        (await db.get(MusicTrack, tid)).master = {"owner": "Indie Forever", "percent": 50}
        await db.commit()
    await deal(lu, lid, au, artist_id=aid, existing=[rid], label_percent=15)
    await sell(tid)
    assert (await earned(au), await earned(lu)) == (Decimal("612"), Decimal("108"))
    async with AsyncSessionLocal() as db:
        assert (await db.get(MusicTrack, tid)).master["owner"] == "Indie Forever"


async def test_a_sync_license_needs_the_label_and_pays_it():
    from app.models.models import MusicSyncDeal
    from app.api.routes.music_sync import _maybe_close
    au, aid, slug, rid, (tid,) = await artist("Film Ready")
    lu, lid = await label("Sync Records")
    client_ = await person("Supervisor")
    async with client(au) as c:
        r = await c.patch(f"{API}/tracks/{tid}", json={"isrc": "USABC2600009", "publishing": [{"publisher": "P", "percent": 100, "email": "pub9@example.com"}],
                                                      "master": {"owner": "Film Ready", "percent": 50}})
        assert r.json()["sync_ready"]
        assert (await c.put(f"{API}/sync/tracks/{tid}/instant", json={"tiers": ["campaign"], "confirm": True, "direct": True})).status_code == 200
    pub = await person("P", "pub9@example.com")
    await deal(lu, lid, au, artist_id=aid, existing=[rid], label_percent=50)
    async with client(au) as c:
        assert (await c.put(f"{API}/sync/tracks/{tid}/instant", json={"tiers": ["campaign"], "confirm": True, "direct": True})).status_code == 403
    async with client(client_) as c:
        assert (await c.post(f"{API}/sync/tracks/{tid}/instant", json={"tier": "campaign", "project": "Ad", "agree": True})).status_code == 409
    async with AsyncSessionLocal() as db:
        from app.api.routes.music_sync import _holders
        t, a = await db.get(MusicTrack, tid), await db.get(MusicArtist, aid)
        holders = await _holders(db, t, await db.get(User, au))
        assert {h["user_id"]: h["state"] for h in holders} == {lu: "waiting", pub: "waiting"}
        d = MusicSyncDeal(id=str(uuid.uuid4()), number="BZS-T-1", track_id=tid, artist_id=aid, client_id=client_, status="accepted", project="Film",
                          use_type="film", media="All", territory="World", term="Forever", fee_credits=10_000, held_credits=10_000, offer_by="client",
                          approvals=[h | {"state": "approved"} for h in holders], history=[])
        db.add(d)
        await _maybe_close(db, d, t, a)
        await db.commit()
        assert d.status == "licensed"
    # 7200: half to publishing, the master half shared 50/50
    assert [await earned(x) for x in (pub, lu, au)] == [Decimal("3600"), Decimal("1800"), Decimal("1800")]
    async with client(lu, lid) as c:
        s = (await c.get(f"{API}/labels/statement")).json()
        assert (s["label_credits"], s["artist_credits"], s["lines"][0]["licenses"]) == (1800, 1800, 1)


async def test_a_fan_buying_a_song_pays_both(monkeypatch):
    au, aid, slug, rid, (tid,) = await artist("Real Sale")
    lu, lid = await label("Checkout Records")
    await deal(lu, lid, au, artist_id=aid, existing=[rid])
    fan = await person("Fan", credits=2000)
    async with client(fan) as c:
        r = await c.post(f"{API}/tracks/{tid}/buy", json={"terms": LISTENING_TERMS})
        assert r.status_code == 200 and r.json()["credits"] == 1000, r.text
        page = (await c.get(f"{API}/artists/{slug}")).json()
        assert "deal" not in page["releases"][0]["tracks"][0] and "email" not in page["releases"][0]["tracks"][0]["master"]   # terms and addresses stay private
    assert (await earned(au), await earned(lu)) == (Decimal("360"), Decimal("360"))


async def test_only_fully_owned_songs_can_be_released():
    au, aid, slug, rid, (a, b) = await artist("Sole Writer", songs=2, status="draft")
    other = (await artist("Someone Else"))[4][0]
    async with client(au) as c:
        async def go(on="true"):
            return await c.post(f"{API}/releases/{rid}/publish?on={on}")
        r = await go()
        assert r.status_code == 400 and "who wrote" in r.json()["detail"]
        assert (await c.put(f"{API}/releases/{rid}/songwriting", json=own(a) | {"terms": "old"})).status_code == 409
        assert (await c.put(f"{API}/releases/{rid}/songwriting", json=own(a, other))).status_code == 404
        await c.put(f"{API}/releases/{rid}/songwriting", json=own(a))
        assert (await go()).status_code == 400                                  # one song still unanswered
        await c.put(f"{API}/releases/{rid}/songwriting", json=own(b, answer="others"))
        r = await go()
        assert r.status_code == 400 and "someone else" in r.json()["detail"]
        await c.put(f"{API}/releases/{rid}/songwriting", json=own(b))
        assert (await go()).status_code == 200
        # a song can't slip onto a release that's already out
        r = await c.post(f"{API}/releases/{rid}/tracks", files={"file": ("x.mp3", b"x", "audio/mpeg")})
        assert r.status_code == 400 and "who wrote" in r.json()["detail"]
        # changing the answer takes it down
        r = await c.put(f"{API}/releases/{rid}/songwriting", json=own(b, answer="others"))
        assert r.json() == {"status": "draft", "taken_down": True}
        assert (await go()).status_code == 400
        page = (await c.get(f"{API}/me")).json()["artist"]["releases"][0]["tracks"]
        assert [t["songwriting"] for t in page] == [{"answer": "own", "side": "artist"}, {"answer": "others", "side": "artist"}]
    fan = await person("Fan2")
    async with client(fan) as c:
        assert (await c.put(f"{API}/releases/{rid}/songwriting", json=own(a))).status_code == 404


async def test_a_label_cant_overrule_the_artist_about_who_wrote_it():
    au, aid, slug, rid, (tid,) = await artist("Honest Act")
    lu, lid = await label("Pushy Records")
    await deal(lu, lid, au, artist_id=aid, existing=[rid])
    async with client(au) as c:
        assert (await c.put(f"{API}/releases/{rid}/songwriting", json=own(tid, answer="others"))).json()["taken_down"] is True
    async with client(lu, lid, slug) as c:
        assert (await c.put(f"{API}/releases/{rid}/songwriting", json=own(tid))).status_code == 403
        assert (await c.post(f"{API}/releases/{rid}/publish")).status_code == 400
    async with client(au) as c:
        assert (await c.put(f"{API}/releases/{rid}/songwriting", json=own(tid))).status_code == 200
    async with client(lu, lid, slug) as c:
        assert (await c.post(f"{API}/releases/{rid}/publish")).status_code == 200
    async with client(fan := await person("Reader")) as c:
        assert "songwriting" not in (await c.get(f"{API}/artists/{slug}")).json()["releases"][0]["tracks"][0]
