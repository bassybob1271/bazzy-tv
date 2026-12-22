"""The invented people of the demo catalog. Their logins share a published password, so whatever they "earn"
must never leave: not to a bank, and not to a wallet that could pay real artists."""
from fastapi import HTTPException

DEMO_DOMAIN = "@demo.bazzy.tv"
DEMO_LOGINS = {"admin@bazzy.tv", "filmmaker@bazzy.tv", "greenhouse-demo@bazzy.tv", "demo@bazzy.tv"}


def is_demo(email: str | None) -> bool:
    e = (email or "").strip().lower()
    return e.endswith(DEMO_DOMAIN) or e in DEMO_LOGINS


def no_demo_money(email: str | None):
    if is_demo(email):
        raise HTTPException(403, "This is a demo account. Its earnings are for show and can't be withdrawn or spent.")
