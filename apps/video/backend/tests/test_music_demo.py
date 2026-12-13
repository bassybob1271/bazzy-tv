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
        # every demo song is open for sync, and its publishers are paid first like any song
        pub = (await db.execute(select(SplitSheet).where(SplitSheet.app == "music-pub", SplitSheet.source_ref.in_([t.id for t in tracks])))).scalars().all()
        assert len(pub) == len(tracks)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
        home = (await c.get("/api/v1/music/home")).json()
        assert sum(a["slug"] in slugs for a in home["artists"]) == 10 and len(home["releases"]) >= 10
        page = (await c.get("/api/v1/music/artists/marigny-brass-revival")).json()
        song = page["releases"][0]["tracks"][0]
        assert len(song["splits"]) >= 10 and len(song["credits"]) >= 15
        assert all(t["sync_ready"] for r in page["releases"] for t in r["tracks"])
        assert all(t["instant"] == ["campaign", "indie_film"] for r in page["releases"] for t in r["tracks"])
        assert page["representation"][0]["role"] == "Booking agent" and page["reviews"]
        p = (await c.get(f"/api/v1/music/tracks/{song['id']}/preview")).json()
        f = await c.get(p["url"])
        assert f.status_code == 200 and len(f.content) > 10_000


async def test_demo_members_can_be_messaged_and_hired():
    """Every invented player/producer/engineer is a member: credits link to them, and you can sign in as
    either side (password bazzydemo) to try messaging and work inquiries in the inbox."""
    from app.core.security import create_access_token, hash_password
    from app.models.models import MusicMessage, User
    async with AsyncSessionLocal() as db:
        db.add(User(email="demo@bazzy.tv", hashed_password=hash_password("bazzydemo"), display_name="Demo Viewer", is_verified=True))
        await db.commit()
    await seed_music_demo()   # adds the sample work inquiry now that the demo viewer exists
    await seed_music_demo()   # and nothing more
    async with AsyncSessionLocal() as db:
        members = (await db.execute(select(User).where(User.email.like("%@demo.bazzy.tv"), User.contact_daily_limit.is_not(None)))).scalars().all()
        assert len(members) >= 40
        assert {"message", "email", "none"} <= {u.contact_pref for u in members}
        assert any(u.contact_daily_limit == 3 for u in members)
        viewer = (await db.execute(select(User).where(User.email == "demo@bazzy.tv"))).scalar_one()
        assert (await db.execute(select(func.count()).select_from(MusicMessage).where(MusicMessage.recipient_id == viewer.id))).scalar_one() == 1
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
        song = (await c.get("/api/v1/music/artists/marigny-brass-revival")).json()["releases"][0]["tracks"][0]
        linked = [x for x in song["credits"] if x.get("member_id")]
        assert len(linked) >= 10 and all("email" not in x for x in song["credits"])
        # Demo login as a member works
        r = await c.post("/api/v1/auth/token", data={"username": "dorian.batiste@demo.bazzy.tv", "password": "bazzydemo"})
        assert r.status_code == 200, r.text
        dorian = r.json()["access_token"]
        hv = {"Authorization": f"Bearer {create_access_token({'sub': viewer.id})}"}
        box = (await c.get("/api/v1/music/inbox", headers=hv)).json()
        assert len(box) == 1 and box[0]["hire"] and box[0]["unread"] == 1 and box[0]["with"]["demo"]
        # The viewer sends a work inquiry to a band member from the credits; it lands in their inbox
        target = next(x for x in linked if x["name"] == "Dorian Batiste")
        r = await c.post(f"/api/v1/music/members/{target['member_id']}/message", headers=hv,
                         json={"text": "Free to play trumpet on a session next month?", "kind": "hire", "subject": "Session trumpet", "track_id": song["id"]})
        assert r.status_code == 202, r.text
        hd = {"Authorization": f"Bearer {dorian}"}
        assert (await c.get("/api/v1/music/inbox/unread", headers=hd)).json()["unread"] == 1
        convo = (await c.get(f"/api/v1/music/inbox/{viewer.id}", headers=hd)).json()
        assert convo["messages"][0]["kind"] == "hire" and convo["messages"][0]["subject"] == "Session trumpet" and convo["can_reply"]
        assert (await c.get("/api/v1/music/inbox/unread", headers=hd)).json()["unread"] == 0
        assert (await c.post(f"/api/v1/music/inbox/{viewer.id}", headers=hd, json={"text": "Yes! Send dates."})).status_code == 201
        thread = (await c.get(f"/api/v1/music/inbox/{target['member_id']}", headers=hv)).json()["messages"]
        assert [m["from_me"] for m in thread] == [True, False] and thread[1]["text"] == "Yes! Send dates."
