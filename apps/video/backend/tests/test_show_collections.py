"""A show cut up by song: published as one item, reviewed once, one ticket, a track list on both sites."""
import asyncio
import os
import tempfile
import uuid

_tmp = tempfile.mkdtemp()
os.environ.update({"DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/coll.db", "SECRET_KEY": "test-secret-" + "c" * 40,
                   "SEED_DEMO": "false", "UPLOAD_DIR": f"{_tmp}/uploads", "REDIS_URL": "redis://127.0.0.1:1/0"})

import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402
from sqlalchemy import select  # noqa: E402

from app.core.security import create_access_token  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import ContentStatus, CreditTransaction, FilmmakerEarning, Title, User  # noqa: E402
from app.services import box_import  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
BAND, FAN, OTHER, ADMIN = (str(uuid.uuid4()) for _ in range(4))
LINK = "https://box.bazzy.tv/p/AbCdEfGh1234"
FILES = ["01 - Opening_Jam FINAL.mp4", "02 Night Drive.mp4", "CAM 3 ISO.mp4", "03 Encore.mov"]
S = {}


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        for uid, name, role in ((BAND, "Chris Rob", "viewer"), (FAN, "Fan", "viewer"), (OTHER, "Other", "viewer"), (ADMIN, "Admin", "admin")):
            db.add(User(id=uid, email=f"{name.split()[0].lower()}@example.com", hashed_password="x", display_name=name, role=role,
                        is_verified=True, credit_balance=1000))
        await db.commit()
    yield


def client(uid=None):
    h = {"Authorization": f"Bearer {create_access_token({'sub': uid, 'role': 'x'})}"} if uid else {}
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://video.bazzy.tv", headers=h)


@pytest.fixture
def box(monkeypatch):
    real, state = httpx.AsyncClient, {"down": set(), "queued": []}

    def handler(req):
        if req.url.path.endswith("/tracks.tsv"):
            return httpx.Response(200, text="".join(f"{i}\tvideo\t{1000 + i}\t{n}\n" for i, n in enumerate(FILES)))
        i = int(req.url.path.split("/t/")[1].split("/")[0])
        return httpx.Response(503) if i in state["down"] else httpx.Response(200, content=b"v%d" % i)

    def fake(*a, **kw):
        if kw.get("transport") is not None:
            return real(*a, **kw)
        return real(transport=httpx.MockTransport(handler), **{k: v for k, v in kw.items() if k == "timeout"})

    from app.workers import transcode_worker
    monkeypatch.setattr(transcode_worker.transcode_title, "delay", lambda tid, path: state["queued"].append((tid, path)))
    monkeypatch.setattr(httpx, "AsyncClient", fake)
    monkeypatch.setattr(box_import, "WAIT_S", 0)
    return state


async def settle():
    await asyncio.gather(*list(box_import._tasks))


async def finish(tid):
    """What the worker does when a conversion ends."""
    async with AsyncSessionLocal() as db:
        t = await db.get(Title, tid)
        t.hls_manifest_url, t.runtime_minutes, t.status = f"titles/{tid}/master.m3u8", 5, ContentStatus.REVIEW
        await db.commit()
        await box_import.converted(db, tid)


def body(indexes, **kw):
    return {"url": LINK, "title": "Chris Rob at the Greenhouse", "performer_name": "Chris Rob", "venue": "The Greenhouse",
            "show_date": "2026-05-02", "rent_credits": 500, "buy_credits": 800, "songs": [{"index": i} for i in indexes], **kw}


async def songs():
    async with AsyncSessionLocal() as db:
        return (await db.execute(select(Title).where(Title.collection_id == S["id"]).order_by(Title.track_no))).scalars().all()


async def test_names():
    assert box_import.song_title("01 - Opening_Jam FINAL.mp4") == "Opening Jam"
    assert box_import.song_title("FOUND MYSELF.mp4") == "FOUND MYSELF"
    assert box_import.song_title("1999.mp4") == "1999" and box_import.song_title("7 Rings (Edit).mov") == "Rings"
    assert box_import.song_title("Final.mp4") == "Final"
    for iso in ("CAM 3 ISO.mp4", "show_iso2.mov", "ISO-1.mp4", "Greenhouse Isos.mp4", "9_25ShowGH CAM 2 01.mp4", "Camera_5.mov"):
        assert box_import.is_iso(iso), iso
    for fine in ("Isolation.mp4", "Paradiso.mp4", "LEW edit colored.mp4", "9_25ShowGH 01.mp4", "Camp Song 2.mp4", "Camera Shy.mp4"):
        assert not box_import.is_iso(fine), fine


async def test_form_lists_songs_and_isos_are_refused(box):
    async with client(BAND) as c:
        rows = (await c.post("/api/v1/titles/import/box/videos", json={"url": LINK})).json()
        assert [(r["title"], r["iso"]) for r in rows] == [("Opening Jam", False), ("Night Drive", False), ("CAM 3 ISO", True), ("Encore", False)]
        assert (await c.post("/api/v1/titles/import/box", json=body([0, 2]))).status_code == 400
        assert (await c.post("/api/v1/titles/import/box", json=body([0, 9]))).status_code == 400
        assert (await c.post("/api/v1/titles/import/box", json=body([]))).status_code == 400
        assert (await c.post("/api/v1/titles/import/box", json=body([0], destination="films"))).status_code == 403


async def test_songs_copy_in_order_and_one_can_be_tried_again(box):
    box["down"] = {1}
    async with client(BAND) as c:
        r = await c.post("/api/v1/titles/import/box", json=body([0, 1, 3]))
        assert r.status_code == 202, r.text
        S.update(id=r.json()["title_id"], slug=r.json()["slug"])
        await settle()
        one, two, three = await songs()
        assert [q[0] for q in box["queued"]] == [one.id, three.id] and two.import_state == "stopped"
        dash = (await c.get("/api/v1/filmmaker/dashboard")).json()["titles"]
        assert len(dash) == 1 and dash[0]["track_count"] == 3 and dash[0]["import_stopped"]
        async with client(OTHER) as o:
            assert (await o.post(f"/api/v1/titles/{S['id']}/import/retry")).status_code == 404
        box["down"] = set()
        assert (await c.post(f"/api/v1/titles/{S['id']}/import/retry")).json() == {"restarted": 1}
        await settle()
    assert [q[0] for q in box["queued"]] == [one.id, three.id, two.id]
    assert [s.title for s in await songs()] == ["Opening Jam", "Night Drive", "Encore"]
    assert [s.is_free for s in await songs()] == [True, False, False]


async def test_a_restart_carries_on(box):
    async with AsyncSessionLocal() as db:
        (await db.get(Title, (await songs())[2].id)).import_state = "copying"
        await db.commit()
    await box_import.resume_imports()
    await settle()
    assert [q[0] for q in box["queued"]] == [(await songs())[2].id]


async def test_a_dropped_copy_carries_on_from_where_it_was(monkeypatch, tmp_path):
    data, asked = bytes(range(256)) * 40, []

    class Dropping(httpx.AsyncByteStream):
        def __init__(self, body, drop): self.body, self.drop = body, drop
        async def __aiter__(self):
            yield self.body[:4000] if self.drop else self.body
            if self.drop:
                raise httpx.ReadError("dropped")

    def handler(req):
        rng = req.headers.get("range")
        asked.append(rng)
        start = int(rng[6:-1]) if rng else 0
        h = {"content-range": f"bytes {start}-{len(data) - 1}/{len(data)}"} if rng else {}
        return httpx.Response(206 if rng else 200, headers=h, stream=Dropping(data[start:], len(asked) < 3))

    real, queued = httpx.AsyncClient, []
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(handler)))
    from app.workers import transcode_worker
    monkeypatch.setattr(transcode_worker.transcode_title, "delay", lambda tid, path: queued.append(path))
    monkeypatch.setattr(box_import, "WAIT_S", 0)
    monkeypatch.setattr(box_import, "TRIES", 2)
    monkeypatch.setattr(box_import, "CHUNK", 1000)
    monkeypatch.setattr(box_import.settings, "UPLOAD_DIR", str(tmp_path))
    async with AsyncSessionLocal() as db:
        db.add(Title(id="lew", title="LEW", slug="lew", category="CONCERTS", status=ContentStatus.PENDING,
                     import_source=LINK + "/t/0/lew.mp4", import_state="copying"))
        await db.commit()
    await box_import._copy_all("lew")
    assert open(queued[0], "rb").read() == data and asked == [None, "bytes=4000-", "bytes=8000-"]
    assert len(list(tmp_path.iterdir())) == 1
    async with AsyncSessionLocal() as db:
        t = await db.get(Title, "lew")
        assert t.import_state == "converting"
        await db.delete(t)
        await db.commit()


async def test_reviewed_once_when_every_song_is_ready():
    ids = [s.id for s in await songs()]
    async with client(ADMIN) as c:
        for tid in (ids[2], ids[0]):
            await finish(tid)
        assert (await c.get("/api/v1/admin/content/queue")).json() == []
        await finish(ids[1])
        q = (await c.get("/api/v1/admin/content/queue")).json()
        assert [t["id"] for t in q] == [S["id"]] and q[0]["runtime_minutes"] == 15
        async with client() as anon:
            assert (await anon.get(f"/api/v1/titles/collections/{S['id']}")).status_code == 404
        await c.post(f"/api/v1/admin/content/{S['id']}/approve")


async def test_one_card_on_both_sites():
    async with client() as c:
        for path in ("home-rails", "discover?previous=true", "discover?category=concerts", "discover?mood=night drive", ""):
            text = (await c.get(f"/api/v1/titles/{path}")).text
            assert S["id"] in text, path
            assert not any(s.id in text for s in await songs()), path
            assert "import_source" not in text and "AbCdEfGh1234" not in text, path
        live = (await c.get("/api/v1/live/home-rails")).json()
        assert [t["id"] for t in live["previous"]] == [S["id"]] and live["previous"][0]["track_count"] == 3
        r = (await c.get(f"/api/v1/titles/collections/{S['id']}")).json()
        assert [t["title"] for t in r["tracks"]] == ["Opening Jam", "Night Drive", "Encore"]
        assert (await c.get(f"/api/v1/titles/{r['tracks'][1]['slug']}")).json()["collection_id"] == S["id"]


async def test_one_ticket_for_the_whole_show():
    a, b, c3 = [s.id for s in await songs()]
    async with client(FAN) as c:
        assert (await c.get(f"/api/v1/titles/{a}/play")).status_code == 200          # song 1 is the free preview
        assert (await c.get(f"/api/v1/titles/{b}/play")).status_code == 402
        assert (await c.get(f"/api/v1/live/{b}/playback")).status_code == 402
        assert (await c.get(f"/api/v1/titles/{a}/up-next")).json() is None           # doesn't run into a locked song
        r = await c.post(f"/api/v1/titles/{b}/rent")                                 # from the song's own page
        assert r.json()["charged"]
        assert not (await c.post(f"/api/v1/titles/{c3}/rent")).json()["charged"]      # already covered
        for tid in (b, c3):
            assert (await c.get(f"/api/v1/titles/{tid}/play")).status_code == 200
            assert (await c.get(f"/api/v1/live/{tid}/playback")).status_code == 200
        assert (await c.get(f"/api/v1/titles/{S['id']}/access")).json()["has_access"]
        assert (await c.get(f"/api/v1/titles/{a}/up-next")).json()["id"] == b
        assert (await c.get(f"/api/v1/titles/{c3}/up-next")).json() is None
    async with AsyncSessionLocal() as db:
        txns = (await db.execute(select(CreditTransaction).where(CreditTransaction.user_id == FAN))).scalars().all()
        earned = (await db.execute(select(FilmmakerEarning))).scalars().all()
        assert [(float(t.credits_delta), t.title_id) for t in txns] == [(-500, S["id"])]
        assert [e.title_id for e in earned] == [S["id"]]
    async with client(OTHER) as c:
        assert (await c.get(f"/api/v1/titles/{b}/play")).status_code == 402


async def test_removing_the_show_removes_its_songs():
    b = (await songs())[1]
    async with client(ADMIN) as c:
        assert (await c.post(f"/api/v1/live/{S['id']}/remove")).status_code == 200
        assert (await c.get(f"/api/v1/titles/{b.slug}")).status_code == 404
        assert (await c.get(f"/api/v1/live/{b.id}/playback")).status_code == 404


async def test_a_recorded_show_has_a_minimum_price():
    async with client(BAND) as c:
        r = await c.post("/api/v1/titles/import/box", json=body([0], rent_credits=200))
    assert r.status_code == 400 and "at least 500 credits ($5)" in r.text
