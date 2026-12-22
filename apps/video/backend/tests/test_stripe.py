"""Stripe: checkout comes back to the right site, and the webhook credits each payment exactly once."""
import hashlib
import hmac
import json
import os
import tempfile
import time
import uuid
from datetime import datetime, timedelta, timezone

_tmp = tempfile.mkdtemp()
os.environ.update({
    "DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/stripe.db",
    "SECRET_KEY": "test-secret-" + "x" * 40,
    "SEED_DEMO": "false",
    "PUBLIC_URL": "https://video.bazzy.tv",
    "STRIPE_SECRET_KEY": "sk_test_dummy",
    "STRIPE_WEBHOOK_SECRET": "whsec_test_secret",
})

import httpx  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402
import stripe  # noqa: E402
from sqlalchemy import select  # noqa: E402

from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import User  # noqa: E402
from app.core.security import create_access_token  # noqa: E402

pytestmark = pytest.mark.asyncio(loop_scope="session")
UID = str(uuid.uuid4())


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def setup():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        db.add(User(id=UID, email="fan@example.com", hashed_password="x", display_name="Fan", credit_balance=0))
        await db.commit()
    yield


def client():
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://video.bazzy.tv")


def signed(payload: dict) -> tuple[bytes, str]:
    body = json.dumps(payload).encode()
    t = int(time.time())
    sig = hmac.new(b"whsec_test_secret", f"{t}.".encode() + body, hashlib.sha256).hexdigest()
    return body, f"t={t},v1={sig}"


async def balance() -> int:
    async with AsyncSessionLocal() as db:
        return (await db.execute(select(User.credit_balance).where(User.id == UID))).scalar_one()


async def test_checkout_returns_to_live_and_offers_wallets(monkeypatch):
    seen = {}

    def fake_create(**kw):
        seen.update(kw)
        return type("S", (), {"url": "https://checkout.stripe.com/c/pay/test"})()

    monkeypatch.setattr(stripe.checkout.Session, "create", fake_create)
    token = create_access_token(UID) if create_access_token.__code__.co_argcount == 1 else create_access_token({"sub": UID})
    async with client() as c:
        r = await c.post("/api/v1/wallet/checkout", json={"tier": "plus", "return_to": "https://live.bazzy.tv"},
                         headers={"Authorization": f"Bearer {token}"})
        assert r.status_code == 200, r.text
        assert seen["success_url"] == "https://live.bazzy.tv/wallet?success=1"
        assert "payment_method_types" not in seen            # Apple Pay / Google Pay come from the Dashboard
        assert seen["metadata"]["user_id"] == UID
        r = await c.post("/api/v1/wallet/checkout", json={"tier": "plus", "return_to": "https://evil.example"},
                         headers={"Authorization": f"Bearer {token}"})
        assert seen["success_url"] == "https://video.bazzy.tv/wallet?success=1"   # not ours: back to Bazzy TV


async def test_webhook_credits_once_and_rejects_bad_signatures():
    event = {"id": "evt_1", "type": "checkout.session.completed", "data": {"object": {
        "payment_status": "paid", "payment_intent": "pi_123", "amount_total": 2500,
        "metadata": {"user_id": UID, "tier": "plus", "credits": "2750"}}}}
    body, sig = signed(event)
    async with client() as c:
        before = await balance()
        r = await c.post("/api/v1/wallet/stripe-webhook", content=body, headers={"stripe-signature": sig})
        assert r.status_code == 200, r.text
        assert await balance() == before + 2750
        r = await c.post("/api/v1/wallet/stripe-webhook", content=body, headers={"stripe-signature": sig})  # Stripe retry
        assert await balance() == before + 2750
        r = await c.post("/api/v1/wallet/stripe-webhook", content=body, headers={"stripe-signature": "t=1,v1=bad"})
        assert r.status_code == 400
        unpaid = {**event, "data": {"object": {**event["data"]["object"], "payment_status": "unpaid", "payment_intent": "pi_456"}}}
        b2, s2 = signed(unpaid)
        await c.post("/api/v1/wallet/stripe-webhook", content=b2, headers={"stripe-signature": s2})
        assert await balance() == before + 2750


async def test_packs_give_what_they_say_and_never_lose_money():
    """The total is dollars at 100 per $1 plus the bonus once, and paying creators 72% still leaves margin."""
    from app.services.credit_service import CreditService, creator_share
    totals = {k: t["credits"] + t["bonus"] for k, t in CreditService.CREDIT_TIERS.items()}
    assert totals == {"starter": 1000, "plus": 2750, "pro": 6000, "cinephile": 13000}
    for k, t in CreditService.CREDIT_TIERS.items():
        assert t["credits"] == t["usd"] * 100
        assert float(creator_share(totals[k])) / 100 < t["usd"] * 0.971 - 0.30   # after a 2.9% + 30¢ card fee


async def test_same_payment_twice_past_the_first_check_credits_once():
    from app.services.credit_service import CreditService
    before = await balance()
    for _ in range(2):   # as if both webhook copies got past the "already seen?" check
        async with AsyncSessionLocal() as db:
            await CreditService().fulfill_credit_purchase(db, UID, 1000, "pi_race", 10.0)
    assert await balance() == before + 1000


async def _creator(credits, age_days=8):
    from app.models.models import FilmmakerEarning, FilmmakerProfile
    uid, fid = str(uuid.uuid4()), str(uuid.uuid4())
    async with AsyncSessionLocal() as db:
        db.add(User(id=uid, email=f"{uid}@example.com", hashed_password="x", display_name="C", credit_balance=0))
        await db.flush()
        db.add(FilmmakerProfile(id=fid, user_id=uid, stripe_connect_id=f"acct_{fid[:8]}"))
        await db.flush()
        db.add(FilmmakerEarning(filmmaker_id=fid, credits_earned=credits, usd_equivalent=credits / 100, settled=False,
                                created_at=datetime.now(timezone.utc) - timedelta(days=age_days)))
        await db.commit()
    return fid


async def _state(fid):
    from app.models.models import FilmmakerProfile, Payout
    from app.services.credit_service import CreditService
    async with AsyncSessionLocal() as db:
        left = await CreditService().unsettled_earnings(db, fid)
        fm = await db.get(FilmmakerProfile, fid)
        st = [p.status for p in (await db.execute(select(Payout).where(Payout.filmmaker_id == fid))).scalars()]
        return float(left), fm.total_paid_out_usd, st


async def test_payout_timeout_never_pays_twice(monkeypatch):
    """Stripe moves the money but the answer is lost: the retry finds that transfer, it doesn't send another."""
    from fastapi import HTTPException
    from app.services import stripe_connect as sc
    from app.services.credit_service import CreditService
    fid, sent = await _creator(5000), []

    def create(**kw):
        sent.append(kw)
        raise stripe.APIConnectionError("timed out")

    monkeypatch.setattr(sc, "transfers_status", lambda a: "active")
    monkeypatch.setattr(stripe.Transfer, "create", create)
    monkeypatch.setattr(stripe.Transfer, "list", lambda **kw: type("L", (), {"data": [
        type("T", (), {"id": "tr_lost"})() for s in sent if s["transfer_group"] == kw["transfer_group"]]})())
    async with AsyncSessionLocal() as db:
        with pytest.raises(HTTPException) as e:
            await CreditService().trigger_payout(db, fid)
        assert e.value.status_code == 503
    assert await _state(fid) == (0.0, 0.0, ["pending"])
    async with AsyncSessionLocal() as db:
        out = await CreditService().trigger_payout(db, fid)
    assert out["stripe_transfer_id"] == "tr_lost" and out["amount_usd"] == 50 and len(sent) == 1
    assert sent[0]["idempotency_key"] == out["payout_id"]
    assert await _state(fid) == (0.0, 50.0, ["sent"])


async def test_refused_payout_gives_the_earnings_back(monkeypatch):
    from fastapi import HTTPException
    from app.services import stripe_connect as sc
    from app.services.credit_service import CreditService
    fid = await _creator(5000)

    def create(**kw):
        raise stripe.InvalidRequestError("insufficient funds", None, http_status=400)

    monkeypatch.setattr(sc, "transfers_status", lambda a: "active")
    monkeypatch.setattr(stripe.Transfer, "create", create)
    async with AsyncSessionLocal() as db:
        with pytest.raises(HTTPException):
            await CreditService().trigger_payout(db, fid)
    assert await _state(fid) == (5000.0, 0.0, ["failed"])


async def test_new_earnings_wait_out_the_hold(monkeypatch):
    from fastapi import HTTPException
    from app.models.models import FilmmakerEarning
    from app.services import stripe_connect as sc
    from app.services.credit_service import CreditService
    fid = await _creator(3000.5)                    # past the hold
    async with AsyncSessionLocal() as db:           # earned just now
        db.add(FilmmakerEarning(filmmaker_id=fid, credits_earned=9000, usd_equivalent=90, settled=False))
        await db.commit()
    monkeypatch.setattr(sc, "transfers_status", lambda a: "active")
    monkeypatch.setattr(stripe.Transfer, "create", lambda **kw: type("T", (), {"id": "tr_hold"})())
    async with AsyncSessionLocal() as db:
        assert (await CreditService().trigger_payout(db, fid))["amount_usd"] == 30.0
        assert float(await CreditService().unsettled_earnings(db, fid)) == 9000.5
        assert float(await CreditService().payable_earnings(db, fid)) == 0.5   # the leftover kept its date
    async with AsyncSessionLocal() as db:
        with pytest.raises(HTTPException) as e:
            await CreditService().trigger_payout(db, fid)
        assert "after 7 days" in e.value.detail


class FakeStripeSide:
    """What Stripe would answer about one payment."""
    def __init__(self, monkeypatch, amount, meta=True):
        self.refunded, self.disputes = 0, []

        def obj(d):
            return type("O", (), {"to_dict": lambda self: d})()
        monkeypatch.setattr(stripe.PaymentIntent, "retrieve", lambda pid: obj(
            {"amount_received": amount, "metadata": {"user_id": "x", "credits": "1"} if meta else {}}))
        monkeypatch.setattr(stripe.Charge, "list", lambda **k: type("L", (), {"data": [obj({"amount_refunded": self.refunded})]})())
        monkeypatch.setattr(stripe.Dispute, "list", lambda **k: type("L", (), {"data": [obj(d) for d in self.disputes]})())


async def _event(kind, pid):
    body, sig = signed({"id": "evt_x", "type": kind, "data": {"object": {"payment_intent": pid}}})
    async with client() as c:
        return (await c.post("/api/v1/wallet/stripe-webhook", content=body, headers={"stripe-signature": sig})).status_code


async def _set_balance(n):
    async with AsyncSessionLocal() as db:
        (await db.get(User, UID)).credit_balance = n
        await db.commit()


async def test_refunds_take_credits_back_once_even_when_spent(monkeypatch):
    from app.services.credit_service import CreditService
    side = FakeStripeSide(monkeypatch, 2500)
    assert await _event("charge.refunded", "pi_ref") == 503          # refund seen before the purchase: Stripe retries
    await _set_balance(0)
    async with AsyncSessionLocal() as db:
        await CreditService().fulfill_credit_purchase(db, UID, 2750, "pi_ref", 25.0)
    side.refunded = 1000                                               # part refund: 40% of the credits, bonus included
    for _ in range(2):
        assert await _event("charge.refunded", "pi_ref") == 200
    assert await balance() == 1650
    await _set_balance(150)                                            # the fan spends 1,500
    side.refunded = 2500
    assert await _event("charge.refunded", "pi_ref") == 200
    assert await balance() == -1500
    async with AsyncSessionLocal() as db:                              # a new pack pays it down first
        await CreditService().fulfill_credit_purchase(db, UID, 2750, "pi_after", 25.0)
    assert await balance() == 1250


async def test_chargeback_takes_credits_and_a_win_returns_them(monkeypatch):
    from app.services.credit_service import CreditService
    side = FakeStripeSide(monkeypatch, 1000)
    await _set_balance(0)
    async with AsyncSessionLocal() as db:
        await CreditService().fulfill_credit_purchase(db, UID, 1000, "pi_dis", 10.0)
    side.disputes = [{"amount": 1000, "status": "warning_needs_response"}]   # only a question from the bank
    await _event("charge.dispute.created", "pi_dis")
    assert await balance() == 1000
    side.disputes = [{"amount": 1000, "status": "needs_response"}]
    await _event("charge.dispute.updated", "pi_dis")
    assert await balance() == 0
    side.disputes = [{"amount": 1000, "status": "won"}]
    await _event("charge.dispute.closed", "pi_dis")
    await _event("charge.dispute.created", "pi_dis")                   # a late, older event changes nothing
    assert await balance() == 1000


async def test_other_stripe_payments_are_left_alone(monkeypatch):
    FakeStripeSide(monkeypatch, 5000, meta=False)
    assert await _event("charge.refunded", "pi_sponsor_invoice") == 200


async def test_below_zero_blocks_payouts_but_not_credits_coming_in(monkeypatch):
    from fastapi import HTTPException
    from app.models.models import FilmmakerProfile
    from app.services.credit_service import CreditService
    fid = await _creator(5000)
    async with AsyncSessionLocal() as db:
        u = await db.get(User, (await db.get(FilmmakerProfile, fid)).user_id)
        u.credit_balance = -1500
        await db.commit()
        uid = u.id
    async with AsyncSessionLocal() as db:
        with pytest.raises(HTTPException) as e:
            await CreditService().trigger_payout(db, fid)
        assert "1,500 credits below zero" in e.value.detail
    async with AsyncSessionLocal() as db:
        out = await CreditService().earnings_to_wallet(db, await db.get(User, uid), fid, 1500)
        assert float(out["credit_balance"]) == 0
