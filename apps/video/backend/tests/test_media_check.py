"""After a move to a Mac with B2 on, files that stayed behind come back: from the local folder, or made again."""
import os
import shutil
import tempfile
from pathlib import Path

_tmp = tempfile.mkdtemp()
os.environ.update({
    "DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/media.db",
    "SECRET_KEY": "test-secret-" + "m" * 40,
    "SEED_DEMO": "false",
    "MUSIC_LOCAL_DIR": f"{_tmp}/music",
})

import pytest  # noqa: E402
from sqlalchemy import select  # noqa: E402

from app import media_check, seed_music  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.models.models import MusicArtist, MusicRelease, MusicTrack, Sponsor  # noqa: E402
from app.services import storage  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")


async def test_missing_files_come_back(monkeypatch):
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    monkeypatch.setattr(seed_music, "ARTISTS", seed_music.ARTISTS[:2])
    await seed_music.seed_music_demo()                      # no B2: everything in the local folder
    root = Path(_tmp) / "music"
    async with AsyncSessionLocal() as db:
        artist = (await db.execute(select(MusicArtist).where(MusicArtist.slug == seed_music.ARTISTS[0]["slug"]))).scalar_one()
        artist.photo_key = f"music/{artist.id}/photo-1.png"      # the artist's own picture
        (root / artist.photo_key).write_bytes(b"real photo")
        db.add(Sponsor(name="Lost logo", logo_key="sponsors/x/logo-1.png"))
        own = artist.photo_key
        await db.commit()

    # B2 switched on, and empty
    bucket: dict[str, bytes] = {}
    monkeypatch.setattr(storage, "b2_configured", lambda: True)
    monkeypatch.setattr(storage, "list_keys", lambda prefix: {k for k in bucket if k.startswith(prefix)})
    monkeypatch.setattr(storage, "upload_file", lambda f, key, cache_control=None: bucket.__setitem__(key, Path(f).read_bytes()))

    assert await media_check.rescue() > 10
    assert bucket[own] == b"real photo"
    assert await media_check.rescue() == 0                   # nothing twice

    # The local folder is gone as well: demo media is made again under the same keys, the artist's own photo isn't touched
    before = set(bucket)
    bucket.clear()
    shutil.rmtree(root)
    await seed_music.seed_music_demo()
    assert set(bucket) == before - {own}
    async with AsyncSessionLocal() as db:
        assert (await db.get(MusicArtist, artist.id)).photo_key == own
        keys = [*(await db.execute(select(MusicRelease.artwork_key))).scalars(), *(await db.execute(select(MusicTrack.audio_key))).scalars()]
    assert keys and all(k in bucket for k in keys)

    # B2 unreadable: nothing is treated as missing
    def down(prefix):
        raise RuntimeError("B2 is down")
    monkeypatch.setattr(storage, "list_keys", down)
    bucket.clear()
    await seed_music.seed_music_demo()
    assert not bucket
