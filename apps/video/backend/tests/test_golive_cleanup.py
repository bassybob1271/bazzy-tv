"""Going live: test money leaves, gifts and accounts stay, and demo people can never cash out."""
import os
import tempfile
from datetime import datetime, timedelta, timezone

_tmp = tempfile.mkdtemp()
os.environ.update({"DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/golive.db", "SECRET_KEY": "test-secret-" + "g" * 40,
                   "SEED_DEMO": "false", "STRIPE_SECRET_KEY": "sk_test_dummy"})

import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402
from fastapi import HTTPException  # noqa: E402
from sqlalchemy import select  # noqa: E402

from app import golive_cleanup as g  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.models.models import (CreditTransaction, FilmmakerEarning, FilmmakerProfile, MusicArtist, MusicRelease,  # noqa: E402
                               MusicSyncDeal, MusicTourPledge, MusicTourPresale, MusicTrack, Payout, SplitPayment,
                               SplitSheet, TransactionType as T, User)
from app.services.credit_service import CreditService  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
NOW = datetime.now(timezone.utc)


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        for uid, email, bal in (("bob", "bob@example.com", 7000), ("fan", "fan@example.com", 500), ("debt", "debt@example.com", -300),
                                ("gift", "gift@example.com", 400), ("demo", "kai@demo.bazzy.tv", 0)):
            db.add(User(id=uid, email=email, hashed_password="x", display_name=uid, credit_balance=bal, is_verified=True))
        await db.flush()
        for uid, kind, n in (("bob", T.PROMO_GRANT, 1000), ("bob", T.CREDIT_PURCHASE, 6000), ("fan", T.CREDIT_PURCHASE, 1000), ("gift", T.PROMO_GRANT, 900)):
            db.add(CreditTransaction(user_id=uid, transaction_type=kind, credits_delta=n))
        for uid in ("bob", "demo"):
            db.add(FilmmakerProfile(id=f"p-{uid}", user_id=uid, stripe_connect_id=f"acct_{uid}", total_earned_credits=6000, total_paid_out_usd=30))
        await db.flush()
        for uid in ("bob", "demo"):
            db.add(FilmmakerEarning(filmmaker_id=f"p-{uid}", credits_earned=3000, settled=False, created_at=NOW - timedelta(days=9)))
        db.add(Payout(filmmaker_id="p-bob", amount_usd=30, status="pending"))
        db.add(SplitSheet(id="s", owner_id="bob", name="S", app="music", source_ref="x"))
        await db.flush()
        db.add(SplitPayment(sheet_id="s", sale_ref="r", email="notyet@example.com", role="drums", credits=50))
        db.add(MusicArtist(id="a", user_id="bob", slug="bob", name="Bob"))
        await db.flush()
        db.add(MusicRelease(id="r", artist_id="a", title="R"))
        await db.flush()
        db.add(MusicTrack(id="t", release_id="r", artist_id="a", title="Song"))
        db.add(MusicTourPresale(id="tp", artist_id="a", city="Philadelphia, PA", price_credits=200, goal=10, deadline=NOW))
        await db.flush()
        db.add(MusicSyncDeal(number="BZS-1", track_id="t", artist_id="a", client_id="fan", status="offered", project="Film", use_type="film", held_credits=300))
        db.add(MusicTourPledge(presale_id="tp", user_id="fan", credits=200))
        await db.commit()
    yield


async def bal(uid):
    async with AsyncSessionLocal() as db:
        return float((await db.get(User, uid)).credit_balance)


async def test_looking_changes_nothing(capsys):
    assert await g.main([]) == 0
    assert "Nothing has been changed yet" in capsys.readouterr().out
    assert await g.main(["--check"]) == 3
    assert await bal("bob") == 7000 and await bal("debt") == -300


async def test_refuses_on_a_live_key(monkeypatch):
    monkeypatch.setattr(g.settings, "STRIPE_SECRET_KEY", "sk_live_x")
    assert await g.main(["--apply"]) == 2
    assert await bal("bob") == 7000


async def test_apply_removes_test_money_and_keeps_gifts():
    assert await g.main(["--apply"]) == 0
    assert [await bal(u) for u in ("bob", "fan", "debt", "gift")] == [1000, 0, 0, 400]
    async with AsyncSessionLocal() as db:
        svc = CreditService()
        bob, demo = await db.get(FilmmakerProfile, "p-bob"), await db.get(FilmmakerProfile, "p-demo")
        assert await svc.unsettled_earnings(db, "p-bob") == 0 and bob.total_paid_out_usd == 0
        assert bob.stripe_connect_id is None and demo.stripe_connect_id is None
        assert await svc.unsettled_earnings(db, "p-demo") == 3000 and demo.total_earned_credits == 6000   # numbers for show
        assert (await db.execute(select(Payout.status))).scalars().all() == ["test"]     # a pending one can't resume on live keys
        d = (await db.execute(select(MusicSyncDeal))).scalar_one()
        assert d.status == "withdrawn" and d.held_credits == 0
        assert (await db.execute(select(MusicTourPledge.state))).scalar_one() == "refunded"
        assert (await db.execute(select(SplitPayment.credits))).scalar_one() == 0
        for uid in ("bob", "fan", "debt"):   # the history explains the change
            assert (await db.execute(select(CreditTransaction).where(CreditTransaction.user_id == uid,
                    CreditTransaction.description == "Test credits removed before launch"))).scalar_one()
    assert await g.main(["--check"]) == 0
    assert await g.main(["--apply"]) == 0 and await bal("bob") == 1000


async def test_demo_people_cannot_cash_out_or_move_earnings():
    async with AsyncSessionLocal() as db:
        (await db.get(FilmmakerProfile, "p-demo")).stripe_connect_id = "acct_sneaky"
        await db.commit()
    for call in ("payout", "move"):
        async with AsyncSessionLocal() as db:
            with pytest.raises(HTTPException) as e:
                if call == "payout":
                    await CreditService().trigger_payout(db, "p-demo")
                else:
                    await CreditService().earnings_to_wallet(db, await db.get(User, "demo"), "p-demo")
            assert e.value.status_code == 403
