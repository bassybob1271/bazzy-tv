"""Credits to the thousandth (millicredits).

1 credit = 1¢, and every balance, earning, split cut and ledger entry is kept to 0.001 credit, so a 3-credit
listen split ten ways pays each person exactly 0.3. Stored as NUMERIC(20,3) and handled as Decimal: never
float, which can't hold 0.1 exactly. Cash leaves the platform in whole cents only (see trigger_payout); the
fraction of a cent stays in earnings until it adds up.

Not a token: credits never leave the Bazzy wallet except as a payout to a creator's bank.
"""
from decimal import ROUND_DOWN, Decimal

from sqlalchemy import Numeric

MILLI = Decimal("0.001")
ZERO = Decimal("0.000")

# Column type for anything counted in credits that can hold a fraction
Credits = Numeric(20, 3, asdecimal=True)


def mc(x) -> Decimal:
    """Any number of credits → Decimal, rounded DOWN to the millicredit (never pays out more than was taken in)."""
    if isinstance(x, float):
        x = repr(x)  # 0.1 → "0.1", not 0.1000000000000000055…
    return Decimal(x).quantize(MILLI, rounding=ROUND_DOWN)


def to_milli(x) -> int:
    """Credits → whole millicredits (int), for integer division without rounding drift."""
    return int(mc(x) * 1000)


def from_milli(n: int) -> Decimal:
    return (Decimal(n) / 1000).quantize(MILLI)


def whole(x) -> int:
    """The whole credits (= whole cents) in an amount, rounded down."""
    return int(mc(x).to_integral_value(rounding=ROUND_DOWN))


def usd(x) -> float:
    """Credits → dollars, for display and the float usd_equivalent columns."""
    from app.core.config import settings
    return float(mc(x) / settings.CREDITS_PER_DOLLAR)


def num(x):
    """For JSON: whole amounts as int, fractions as float rounded to the millicredit."""
    d = mc(x or 0)
    return int(d) if d == d.to_integral_value() else float(d)
