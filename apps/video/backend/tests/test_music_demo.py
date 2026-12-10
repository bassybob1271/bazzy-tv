"""The Bazzy Music demo catalog: 10 invented artists, every song playable, every split 10+ people and exactly 100%."""
import os
import tempfile

_tmp = tempfile.mkdtemp()
os.environ.update({
    "DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/demo.db",
    "SECRET_KEY": "test-secret-" + "d" * 40,
    "SEED_DEMO": "false",
    "UPLOAD_DIR": f"{_tmp}/uploads",
    "MUSIC_LOCAL_DIR": f"{_tmp}/music",
})

import httpx  # noqa: E402
import pytest  # noqa: E402
from sqlalchemy import func, select  # noqa: E402

from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import MusicArtist, MusicRelease, MusicTrack, SplitSheet  # noqa: E402
from app.seed_music import ARTISTS, seed_music_demo  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")


async def test_demo_catalog():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    await seed_music_demo()
    await seed_music_demo()  # running again adds nothing
    async with AsyncSessionLocal() as db:
        slugs = [a["slug"] for a in ARTISTS]
        demo = (await db.execute(select(MusicArtist).where(MusicArtist.slug.in_(slugs)))).scalars().all()
        assert len(demo) == 10
        assert all("photo-demo-gh-" in a.photo_key and "banner-demo-" in (a.banner_key or "") for a in demo)  # ring sleeves + Greenhouse BK loops
        ids = [a.id for a in demo]
        rels = (await db.execute(select(MusicRelease).where(MusicRelease.artist_id.in_(ids)))).scalars().all()
        assert rels and all("artwork-demo-gh-" in (r.artwork_key or "") for r in rels)  # Greenhouse BK covers
        tracks = (await db.execute(select(MusicTrack).where(MusicTrack.artist_id.in_(ids)))).scalars().all()
        assert len(tracks) == sum(len(s) for a in ARTISTS for *_, s in a["releases"])
        assert all(t.audio_key and t.duration_sec and t.isrc and t.iswc and t.p_line and t.c_line for t in tracks)
        sheets = (await db.execute(select(SplitSheet).where(SplitSheet.app == "music", SplitSheet.source_ref.in_([t.id for t in tracks])))).scalars().all()
        assert len(sheets) == len(tracks)
        for sh in sheets:
            assert len(sh.shares) >= 10, (sh.name, len(sh.shares))
            assert sum(x.bp for x in sh.shares) == 10000
            assert all(x.email.endswith("@demo.bazzy.tv") for x in sh.shares)
            roles = " ".join(x.role for x in sh.shares)
            for r in ("band", "songwriter", "producer", "recording engineer", "mix engineer", "mastering engineer", "studio", "manager"):
                assert r in roles, (sh.name, r)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
        home = (await c.get("/api/v1/music/home")).json()
        assert sum(a["slug"] in slugs for a in home["artists"]) == 10 and len(home["releases"]) >= 10
        page = (await c.get("/api/v1/music/artists/marigny-brass-revival")).json()
        song = page["releases"][0]["tracks"][0]
        assert len(song["splits"]) >= 10 and len(song["credits"]) >= 15
        assert page["representation"][0]["role"] == "Booking agent" and page["reviews"]
        p = (await c.get(f"/api/v1/music/tracks/{song['id']}/preview")).json()
        f = await c.get(p["url"])
        assert f.status_code == 200 and len(f.content) > 10_000
