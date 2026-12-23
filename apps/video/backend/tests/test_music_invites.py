"""Credit invitations: one per person, only when the artist asks, and joining turns the credit into a link."""
import os
import re
import tempfile

_tmp = tempfile.mkdtemp()
os.environ.update({"DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/inv.db", "SECRET_KEY": "test-secret-" + "i" * 40,
                   "SEED_DEMO": "false", "MUSIC_SITE_URL": "https://music.bazzy.tv"})

import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402

from app.core.security import create_access_token  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import MusicArtist, MusicRelease, MusicTrack, User  # noqa: E402
from app.services import mailer  # noqa: E402
from app.services.music_links import link_member_credits  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
URL = "/api/v1/music/credit-invites"


def client(uid=None):
    h = {"Authorization": f"Bearer {create_access_token({'sub': uid, 'role': 'x'})}"} if uid else {}
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://music.bazzy.tv", headers=h)


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        for uid, ok in (("ivy", True), ("new", False), ("here", True)):
            db.add(User(id=uid, email=f"{uid}@example.com", hashed_password="x", display_name=uid, is_verified=ok))
        await db.flush()
        for uid, name in (("ivy", "Ivy"), ("new", "Newbie")):
            db.add(MusicArtist(id=f"a-{uid}", user_id=uid, slug=uid, name=name, is_published=True))
            await db.flush()
            db.add(MusicRelease(id=f"r-{uid}", artist_id=f"a-{uid}", title="Lamplight", status="published"))
        db.add(MusicRelease(id="draft", artist_id="a-ivy", title="Secret", status="draft"))
        await db.flush()
        db.add(MusicTrack(id="t1", release_id="r-ivy", artist_id="a-ivy", title="Slow\nSunday", credits=[
            {"name": "Ivy", "role": "Vocals"}, {"name": "Kwame", "role": "Bass"}, {"name": "Kwame", "role": "Songwriter"},
            {"name": "Lee", "role": "Drums", "email": "lee@example.com"}, {"name": "Lee", "role": "Trumpet", "email": "other-lee@example.com"},
            {"name": "Here", "role": "Guitar"}]))
        db.add(MusicTrack(id="t2", release_id="r-ivy", artist_id="a-ivy", title="Rooftop", position=1, credits=[{"name": "kwame ", "role": "Bass"}]))
        db.add(MusicTrack(id="t3", release_id="draft", artist_id="a-ivy", title="Unreleased", credits=[{"name": "Shh", "role": "Harp"}]))
        db.add(MusicTrack(id="t4", release_id="r-new", artist_id="a-new", title="X", credits=[{"name": "Kwame", "role": "Bass"}]))
        await db.commit()
    yield


async def test_list_groups_people_and_keeps_drafts_quiet():
    async with client("ivy") as c:
        got = (await c.get(URL)).json()
    assert {(p["name"], p["email"]) for p in got} == {("Kwame", None), ("Lee", "lee@example.com"), ("Lee", "other-lee@example.com"), ("Here", None)}
    assert next(p for p in got if p["name"] == "Kwame")["songs"][0]["role"] == "Bass, Songwriter"
    assert not mailer.OUTBOX                                             # looking sends nothing


async def test_invite_once_then_joining_links_every_song():
    async with client("ivy") as c:
        assert (await c.post(URL, json={"name": "Kwame", "email": " KWAME@example.com "})).json() == {"status": "sent"}
        assert (await c.post(URL, json={"name": "Kwame", "email": "kwame@example.com"})).status_code == 409
        assert (await c.post(URL, json={"name": "Shh", "email": "s@example.com"})).status_code == 404     # unreleased
        assert (await c.post(URL, json={"name": "Stranger", "email": "x@example.com"})).status_code == 404 # not in my credits
        assert next(p for p in (await c.get(URL)).json() if p["name"] == "Kwame")["invited_at"]
    assert len(mailer.OUTBOX) == 1
    m = mailer.OUTBOX[0]
    text = m.get_body(("plain",)).get_content()
    assert m["To"] == "kwame@example.com" and m["Subject"] == "Ivy credited you on “Slow Sunday”"
    assert "and 1 more song" in text and "Bass, Songwriter" in text and "/auth/register?email=kwame%40example.com" in text
    assert "ivy@example.com" not in text
    async with client() as c:                                            # still a plain name to fans, no address
        cr = (await c.get("/api/v1/music/releases/r-ivy")).json()["tracks"][0]["credits"]
        assert all("email" not in x for x in cr)
    async with AsyncSessionLocal() as db:
        u = User(id="kwame", email="kwame@example.com", hashed_password="x", is_verified=True)
        db.add(u)
        await db.commit()
        assert await link_member_credits(db, u) == 3
    async with client("ivy") as c:
        assert "Kwame" not in [p["name"] for p in (await c.get(URL)).json()]


async def test_someone_already_here_is_linked_without_an_email():
    n = len(mailer.OUTBOX)
    async with client("ivy") as c:
        assert (await c.post(URL, json={"name": "Here", "email": "here@example.com"})).json() == {"status": "linked"}
    assert len(mailer.OUTBOX) == n


async def test_same_name_different_people_and_stop():
    async with client("ivy") as c:
        assert (await c.post(URL, json={"name": "Lee", "email": "lee@example.com"})).status_code == 201
    text = mailer.OUTBOX[-1].get_body(("plain",)).get_content()
    assert "Drums" in text and "Trumpet" not in text
    token = re.search(r"/invites/stop#t=(\S+)", text).group(1)
    async with client() as c:
        assert (await c.post(f"{URL}/stop", json={"token": "nope"})).status_code == 400
        assert (await c.post(f"{URL}/stop", json={"token": token})).json() == {"stopped": True}
        assert (await c.post(f"{URL}/stop", json={"token": token})).status_code == 200
        assert (await c.get(URL, headers={"Authorization": f"Bearer {token}"})).status_code == 401        # not a login
    async with AsyncSessionLocal() as db:
        (await db.get(User, "new")).is_verified = True
        (await db.get(MusicTrack, "t4")).credits = [{"name": "Lee", "role": "Drums"}]
        await db.commit()
    async with client("new") as c:                                       # stopped for every artist
        assert (await c.post(URL, json={"name": "Lee", "email": "lee@example.com"})).status_code == 409


async def test_unconfirmed_accounts_cannot_send():
    async with AsyncSessionLocal() as db:
        (await db.get(User, "new")).is_verified = False
        await db.commit()
    async with client("new") as c:
        assert (await c.post(URL, json={"name": "Lee", "email": "z@example.com"})).status_code == 403


async def test_a_failed_send_can_be_tried_again(monkeypatch):
    from app.core.config import settings

    async def broken(*a, **k):
        return False
    monkeypatch.setattr(settings, "SMTP_HOST", "smtp.example.com")
    real = mailer.send
    monkeypatch.setattr(mailer, "send", broken)
    async with client("ivy") as c:
        assert (await c.post(URL, json={"name": "Lee", "email": "other-lee@example.com"})).status_code == 502
    monkeypatch.setattr(settings, "SMTP_HOST", "")
    monkeypatch.setattr(mailer, "send", real)
    async with client("ivy") as c:
        assert (await c.post(URL, json={"name": "Lee", "email": "other-lee@example.com"})).status_code == 201
