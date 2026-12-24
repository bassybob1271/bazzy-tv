"""Countries Bazzy isn't open in yet: no new accounts and no buying credits from there.

The EU and UK privacy rules need their own policy first, so sales there start as a launch of their own.
Existing members can still sign in, watch and spend credits they have. Cloudflare says which country a request
comes from (CF-IPCountry); without the header (local, tests) nothing is blocked. A VPN gets around it: this
keeps Bazzy from offering its services there, it isn't a wall.
"""
from fastapi import HTTPException, Request

from app.core.config import settings

# EU members, their territories that have a code of their own, and the three EEA countries under the same privacy law
EU = set("AT BE BG HR CY CZ DE DK EE ES FI FR GR HU IE IT LT LU LV MT NL PL PT RO SE SI SK "
         "AX GF GP MF MQ RE YT IS LI NO".split())
UK = {"GB"}
NOT_OPEN = "Bazzy isn't open in your country yet. We're starting in the US and will open in Europe and the UK later."


def closed_countries() -> set[str]:
    out: set[str] = set()
    for part in settings.CLOSED_COUNTRIES.upper().replace(",", " ").split():
        out |= EU if part == "EU" else UK if part in ("UK", "GB") else {part}
    return out


def is_closed(request: Request) -> bool:
    return (request.headers.get("cf-ipcountry") or "").strip().upper() in closed_countries()


def open_here(request: Request) -> None:
    """Route dependency: 451 where Bazzy isn't open yet."""
    if is_closed(request):
        raise HTTPException(451, NOT_OPEN)
