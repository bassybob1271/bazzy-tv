"""Stripe: checkout comes back to the right site, and the webhook credits each payment exactly once."""
import hashlib
import hmac
import json
import os
import tempfile
import time
import uuid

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
