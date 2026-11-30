"""Stripe Connect for creator payouts, as Stripe's integration planner recommends for a marketplace:

- Bazzy is the merchant of record: fans pay the platform (Checkout), earnings and split shares are
  paid out later with separate charges and transfers (we transfer less than we took: that's our fee).
- Connected accounts are Accounts v2 with only the `recipient` configuration and the
  `stripe_balance.stripe_transfers` capability, the Express Dashboard, and platform-owned fees and
  losses (accept loss liability first in Dashboard → Settings → Connect → Platform profile).
- Onboarding is Stripe's embedded component (an Account Session), plus the notification banner so
  accounts stay enabled as requirements change. Before any transfer, the account's
  stripe_transfers capability must be active.
"""
import stripe
from fastapi import HTTPException

from app.core.config import settings


def client() -> stripe.StripeClient:
    if not settings.STRIPE_SECRET_KEY:
        raise HTTPException(503, "Payouts aren't switched on yet")
    return stripe.StripeClient(settings.STRIPE_SECRET_KEY)


def create_recipient_account(email: str, name: str | None) -> str:
    acct = client().v2.core.accounts.create({
        "contact_email": email,
        "display_name": (name or email)[:100],
        "identity": {"country": "us"},
        "dashboard": "express",
        "defaults": {"responsibilities": {"fees_collector": "application", "losses_collector": "application"}},
        "configuration": {"recipient": {"capabilities": {"stripe_balance": {"stripe_transfers": {"requested": True}}}}},
    })
    return acct.id


def transfers_status(account_id: str) -> str:
    """'active' when the account can receive transfers; otherwise pending / restricted / unsupported."""
    acct = client().v2.core.accounts.retrieve(account_id, {"include": ["configuration.recipient"]})
    try:
        return acct.configuration.recipient.capabilities.stripe_balance.stripe_transfers.status or "pending"
    except AttributeError:
        return "pending"


def onboarding_session(account_id: str) -> str:
    """Client secret for the embedded account_onboarding, notification_banner and payouts components."""
    s = client().v1.account_sessions.create({
        "account": account_id,
        "components": {
            "account_onboarding": {"enabled": True},
            "notification_banner": {"enabled": True},
            "payouts": {"enabled": True},
        },
    })
    return s.client_secret


def express_login_link(account_id: str) -> str:
    return client().v1.accounts.login_links.create(account_id).url
