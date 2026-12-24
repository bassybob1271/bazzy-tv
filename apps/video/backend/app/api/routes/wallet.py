"""Bazzy Video — Wallet & Credit routes"""
import asyncio

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from pydantic import BaseModel
from app.db.database import get_db
from app.models.models import User, CreditTransaction
from app.core.regions import open_here
from app.core.security import get_current_user
from app.services.credit_service import CreditService
from app.services.money import num, usd
try:
    import stripe
except ImportError:
    stripe = None
from app.core.config import settings

router = APIRouter(prefix="/wallet", tags=["wallet"])
credits_svc = CreditService()
if stripe and getattr(settings, "STRIPE_SECRET_KEY", None):
    stripe.api_key = settings.STRIPE_SECRET_KEY


class CheckoutRequest(BaseModel):
    tier: str   # starter / plus / pro / cinephile
    return_to: str | None = None  # the site to come back to (Bazzy TV or Bazzy Live); must be one of ours


@router.get("/")
async def get_wallet(current_user: User = Depends(get_current_user)):
    return {
        "credit_balance": num(current_user.credit_balance),
        "lifetime_credits": num(current_user.lifetime_credits),
        "usd_equivalent": round(usd(current_user.credit_balance), 2),
    }


@router.post("/checkout", dependencies=[Depends(open_here)])
async def create_checkout(
    req: CheckoutRequest,
    current_user: User = Depends(get_current_user),
):
    url = await credits_svc.create_checkout_session(current_user.id, req.tier, return_to=req.return_to, email=current_user.email)
    return {"checkout_url": url}


@router.get("/tiers")
async def list_tiers():
    return CreditService.CREDIT_TIERS


@router.get("/transactions")
async def transaction_history(
    limit: int = 50,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    from sqlalchemy import desc
    result = await db.execute(
        select(CreditTransaction)
        .where(CreditTransaction.user_id == current_user.id)
        .order_by(desc(CreditTransaction.created_at))
        .limit(limit)
    )
    return result.scalars().all()


def _payment_state(payment_id: str) -> tuple[int, int, bool]:
    """(cents paid, cents refunded or taken by a chargeback, is this a credit purchase) for one payment, now."""
    pi = stripe.PaymentIntent.retrieve(payment_id).to_dict()
    meta = pi.get("metadata") or {}
    if not (meta.get("user_id") and meta.get("credits")):
        return 0, 0, False
    charges = [c.to_dict() for c in stripe.Charge.list(payment_intent=payment_id, limit=100).data]
    disputes = [d.to_dict() for d in stripe.Dispute.list(payment_intent=payment_id, limit=100).data]
    refunded = sum(c.get("amount_refunded") or 0 for c in charges)
    # "warning_*" is a bank's question, not a chargeback: no money has moved. "won" and "prevented" cost nothing.
    disputed = sum(d["amount"] for d in disputes if d["status"] in ("needs_response", "under_review", "lost"))
    return pi["amount_received"], refunded + disputed, True


@router.post("/stripe-webhook")
async def stripe_webhook(request: Request, db: AsyncSession = Depends(get_db)):
    """Stripe webhook endpoint: credit purchases, and refunds and chargebacks of them."""
    payload = await request.body()
    sig = request.headers.get("stripe-signature", "")

    try:
        stripe.Webhook.construct_event(payload, sig, settings.STRIPE_WEBHOOK_SECRET)  # verifies the signature
    except (stripe.SignatureVerificationError, ValueError):
        raise HTTPException(400, "Invalid webhook signature")
    import json
    event = json.loads(payload)  # plain dicts, whatever the stripe library version

    if event["type"] in ("checkout.session.completed", "checkout.session.async_payment_succeeded"):
        session = event["data"]["object"]
        meta = session.get("metadata", {})
        if session.get("payment_status") != "paid" or not meta.get("user_id"):
            return {"received": True}  # e.g. a bank payment still clearing: credited on async_payment_succeeded
        # Stripe retries webhooks: credit each payment once.
        from app.models.models import CreditTransaction
        seen = (await db.execute(select(CreditTransaction.id).where(CreditTransaction.stripe_payment_id == session["payment_intent"]))).first()
        if seen:
            return {"received": True}
        await credits_svc.fulfill_credit_purchase(
            db,
            user_id=meta["user_id"],
            credits=int(meta["credits"]),
            stripe_payment_id=session["payment_intent"],
            usd_amount=session["amount_total"] / 100,
        )

    elif event["type"] == "charge.refunded" or event["type"].startswith("charge.dispute."):
        payment_id = event["data"]["object"].get("payment_intent")
        if not payment_id:
            return {"received": True}
        # Ask Stripe where the payment stands now instead of trusting one event: they can arrive in any order.
        paid, lost, ours = await asyncio.to_thread(_payment_state, payment_id)
        if ours:
            try:
                await credits_svc.reverse_purchase(db, payment_id, lost, paid)
            except LookupError:
                raise HTTPException(503, "purchase not recorded yet")   # Stripe sends the event again later

    return {"received": True}
