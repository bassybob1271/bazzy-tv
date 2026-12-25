"""Bring your catalog: song files in, draft releases out."""
import os
import subprocess
import tempfile
import uuid
from pathlib import Path

_tmp = tempfile.mkdtemp()
os.environ.update({
    "DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/catalog.db", "SECRET_KEY": "test-secret-" + "k" * 40, "SEED_DEMO": "false",
    "UPLOAD_DIR": f"{_tmp}/uploads", "MUSIC_LOCAL_DIR": f"{_tmp}/music", "MUSIC_SITE_URL": "https://music.bazzy.tv",
})

import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402

from app.api.routes import music_catalog  # noqa: E402
from app.api.routes.music_catalog import place  # noqa: E402
from app.core.security import create_access_token  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import User  # noqa: E402
from app.services import song_tags  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
ARTIST, OTHER, PRODUCER = (str(uuid.uuid4()) for _ in range(3))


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
        db.add(User(id=ARTIST, email="band@example.com", hashed_password="x", display_name="Tuba Skinny", is_verified=True))
        db.add(User(id=OTHER, email="other@example.com", hashed_password="x", display_name="Other", is_verified=True))
        db.add(User(id=PRODUCER, email="prod@example.com", hashed_password="x", display_name="Prod", is_verified=True))
        await db.commit()
    for uid, name in ((ARTIST, "Tuba Skinny"), (OTHER, "Other Band")):
        async with client(uid) as c:
            assert (await c.put("/api/v1/music/me", json={"name": name, "is_published": True})).status_code == 200
    yield


def client(uid=None):
    headers = {"Authorization": f"Bearer {create_access_token({'sub': uid, 'role': 'x'})}"} if uid else {}
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://music.bazzy.tv", headers=headers, timeout=60)


def song(ext="wav", seconds=1, cover=False, **tags) -> bytes:
    out = Path(_tmp) / f"{uuid.uuid4().hex}.{ext}"
    cmd = ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"sine=duration={seconds}"]
    if cover:
        jpg = Path(_tmp) / "cover.jpg"
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=red:size=300x300", "-frames:v", "1", str(jpg)], check=True)
        cmd += ["-i", str(jpg), "-map", "0:a", "-map", "1:v", "-c:v", "copy", "-disposition:v", "attached_pic"]
    for k, v in tags.items():
        cmd += ["-metadata", f"{k}={v}"]
    subprocess.run([*cmd, str(out)], check=True)
    return out.read_bytes()


async def send(c, data: bytes, name: str, folder="", piece=40_000, **more):
    uid = uuid.uuid4().hex
    at = 0
    while at < len(data):
        r = await c.put(f"/api/v1/music/catalog/uploads/{uid}?offset={at}", content=data[at:at + piece])
        assert r.status_code == 200, r.text
        at = r.json()["received"]
    return await c.post("/api/v1/music/catalog/songs", json={"upload_id": uid, "name": name, "folder": folder, "size": len(data), "rights": True} | more)


async def releases(c):
    return {r["title"]: r for r in (await c.get("/api/v1/music/me")).json()["artist"]["releases"]}


def test_folders_and_tags():
    assert place("Albums/Midnight Parade/CD 2") == ("Midnight Parade", 2)
    assert place("Downloads/2019 - Midnight Parade/WAV") == ("Midnight Parade", None)
    assert place("Masters") == ("", None)
    assert place("../../etc/") == ("etc", None)
    t = song_tags.read({"title": "Night Drive (feat. Ana Ruiz & Bo Lee)", "track": "3/12", "tsrc": "us-abc-26-00001", "composer": "Ana Ruiz; Bo Lee",
                        "copyright": "℗ 2020 Skinny Records", "date": "2020-05-01", "performer": "Kai Morales (trumpet)", "barcode": "0123"})
    assert (t["track"], t["isrc"], t["p_line"], t["date"]) == (3, "USABC2600001", "2020 Skinny Records", "2020-05-01")
    assert "upc" not in t       # too short to be one
    assert {"name": "Bo Lee", "role": "Featured artist"} in t["credits"] and {"name": "Bo Lee", "role": "Songwriter"} in t["credits"]
    assert {"name": "Kai Morales", "role": "Trumpet"} in t["credits"]
    assert song_tags.read({"isrc": "nonsense", "date": "soon", "track": "x"}) == {"credits": []}


async def test_tagged_album_becomes_one_draft():
    async with client(ARTIST) as c:
        two = await send(c, song("flac", 2, cover=True, title="Second Line", album="Midnight Parade", artist="Tuba Skinny", track="2/2", date="2019",
                                 isrc="USABC1900002", composer="Ana Ruiz", label="Skinny Records"), "b.flac", "Whatever")
        assert two.status_code == 201, two.text
        one = await send(c, song("mp3", 1, title="First Light", album="Midnight  Parade", artist="Tuba Skinny", track="1"), "a.mp3", "Whatever")
        a, b = one.json(), two.json()
        assert a["release_id"] == b["release_id"] and (a["order"], b["order"]) == (1001, 1002)
        assert b["has_artwork"] and b["tagged_artist"] is None
        r = (await releases(c))["Midnight Parade"]
        assert (r["status"], r["kind"], r["label"], r["release_date"]) == ("draft", "ep", "Skinny Records", "2019-01-01")
        t = next(t for t in r["tracks"] if t["title"] == "Second Line")
        assert t["isrc"] == "USABC1900002" and t["duration_sec"] == 2 and t["has_audio"]
        assert [(x["name"], x["role"]) for x in t["credits"]] == [("Tuba Skinny", "Primary artist"), ("Ana Ruiz", "Songwriter")]
    async with client() as c:       # nobody else sees a draft
        assert (await c.get(f"/api/v1/music/releases/{r['id']}")).status_code == 404


async def test_plain_wavs_use_folder_and_file_names():
    async with client(ARTIST) as c:
        a = (await send(c, song(), "01 - Rain.wav", "Music/Porch Songs/CD 1")).json()
        b = (await send(c, song(), "01 - Sun.wav", "Music/Porch Songs/CD 2")).json()
        assert a["release_title"] == "Porch Songs" and a["release_id"] == b["release_id"]
        assert (a["title"], a["order"], b["order"]) == ("Rain", 1001, 2001)
        lone = (await send(c, song(), "Loose One.wav", "Downloads")).json()
        assert lone["release_title"] == "Loose One"
        own = (await send(c, song(), "03 - Snow.wav", "Music/Porch Songs", release="Winter Tape")).json()
        assert own["release_title"] == "Winter Tape"
        s = (await send(c, song(title="Solo", album="Hits"), "solo.wav", "Hits", kind="single")).json()
        assert s["release_title"] == "Solo"


async def test_again_skips_and_never_adds_to_a_published_release():
    async with client(ARTIST) as c:
        before = len((await releases(c))["Porch Songs"]["tracks"])
        again = await send(c, song(), "01 - Rain.wav", "Music/Porch Songs/CD 1")
        assert again.json()["status"] == "already_here"
        rid = again.json()["release_id"]
        art = subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=blue:size=300x300", "-frames:v", "1", "-f", "mjpeg", "-"], capture_output=True, check=True).stdout
        assert (await c.post(f"/api/v1/music/releases/{rid}/artwork", files={"file": ("cover.jpg", art, "image/jpeg")})).status_code == 200
        await own_songs(c, rid)
        assert (await c.post(f"/api/v1/music/releases/{rid}/publish")).status_code == 200
        new = (await send(c, song(), "05 - Fog.wav", "Porch Songs")).json()
        assert new["status"] == "added" and new["release_id"] != rid and new["draft"]
        live = next(r for r in (await c.get("/api/v1/music/me")).json()["artist"]["releases"] if r["id"] == rid)
        assert len(live["tracks"]) == before


async def test_guards(monkeypatch):
    async with client(ARTIST) as c:
        wrong = await send(c, song(), "x.wav", rights=False)
        assert wrong.status_code == 400 and "permission" in wrong.json()["detail"]
        assert (await send(c, b"not a song at all" * 50, "x.wav")).status_code == 400
        assert (await send(c, song(), "x.exe")).status_code == 400
        assert (await c.put("/api/v1/music/catalog/uploads/..%2f..%2fx?offset=0", content=b"x")).status_code in (400, 404)
        uid, data = uuid.uuid4().hex, song()
        up = f"/api/v1/music/catalog/uploads/{uid}?offset="
        assert (await c.put(up + "0", content=data[:1000])).json() == {"received": 1000}
        assert (await c.put(up + "0", content=data[:1000])).json() == {"received": 1000}     # sent twice: not added twice
        assert (await c.put(up + "5000", content=b"gap")).json() == {"received": 1000}
        body = {"upload_id": uid, "name": "half.wav", "size": len(data), "rights": True}
        assert (await c.post("/api/v1/music/catalog/songs", json=body)).status_code == 409
        async with client(OTHER) as o:      # someone else can't finish my upload
            assert (await o.post("/api/v1/music/catalog/songs", json=body | {"size": 1000})).status_code == 409
        monkeypatch.setattr(music_catalog, "MAX_AUDIO_BYTES", 2000)
        assert (await c.put(up + "1000", content=data[1000:9000])).status_code == 413
        theirs = (await send(c, b"", "x.wav", size=1))
        assert theirs.status_code == 409
    async with client() as c:
        assert (await c.post("/api/v1/music/catalog/songs", json=body)).status_code == 401
    left = list(Path(f"{_tmp}/uploads/music-tmp").glob("*"))
    # only the upload whose rights box wasn't ticked is kept (for a day), so ticking it doesn't mean sending the file again
    assert len(left) == 1 and left[0].suffix == ".part", left


async def test_someone_elses_name_is_pointed_out():
    async with client(OTHER) as c:
        r = (await send(c, song("mp3", 1, title="Borrowed", artist="Famous Band"), "b.mp3")).json()
        assert r["tagged_artist"] == "Famous Band"


async def test_credit_a_whole_release():
    async with client(ARTIST) as c:
        r = (await releases(c))["Midnight Parade"]
        body = {"credits": [{"name": "Prod Person", "role": "Producer", "email": "prod@example.com"}, {"name": "ana ruiz", "role": "songwriter"}],
                "p_line": "℗ 2019 Tuba Skinny", "master_owner": "Tuba Skinny"}
        for _ in range(2):      # doing it twice adds nothing twice
            out = (await c.post(f"/api/v1/music/releases/{r['id']}/credits", json=body)).json()
        for t in out["tracks"]:
            assert [x["name"] for x in t["credits"] if x["role"] == "Producer"] == ["Prod Person"]
            assert next(x for x in t["credits"] if x["role"] == "Producer")["member_id"] == PRODUCER
            assert sum(x["name"].lower() == "ana ruiz" for x in t["credits"]) == 1
            assert t["p_line"] == "2019 Tuba Skinny" and t["master"]["owner"] == "Tuba Skinny" and t["publishing"] == []
        assert (await c.post(f"/api/v1/music/releases/{r['id']}/credits", json={"credits": [{"name": "X", "role": "Y", "email": "bad"}]})).status_code == 400
    async with client(OTHER) as c:
        assert (await c.post(f"/api/v1/music/releases/{r['id']}/credits", json=body)).status_code == 404
