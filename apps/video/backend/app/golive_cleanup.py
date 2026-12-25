"""Before Bazzy switches from Stripe test keys to live keys: take the pretend money out.

While Stripe is in test mode, credits were bought with fake cards and creators earned from them. Once live
keys are on, that would all spend and pay out like real money. This removes it:

  • open sync offers and tour pledges: their held credits go back to the wallet they came from first
  • wallets: keep at most the credits you gave by hand (grant-credits.sh); the rest came from fake cards
  • earnings of real creators: nothing earned so far had real money behind it, so none of it stays payable
  • split cuts waiting for people who haven't joined yet: the same
  • payout accounts made in test mode: disconnected, so creators set theirs up again with the live Stripe
  • test payouts: marked "test"

Kept: accounts, films, music, shows, play counts, splits and prices, songs and films people already have, and
the invented demo artists' numbers (they can't cash out or move earnings: see services/demo_people.py).

    python -m app.golive_cleanup            show what would change; changes nothing
    python -m app.golive_cleanup --apply    do it, all or nothing
    python -m app.golive_cleanup --check    exit 3 if there is something left to clean

It refuses to change anything once a live key is on. Use deploy/mac-mini/golive-cleanup.sh, which backs up first.
"""
import asyncio
import sys
import uuid
from decimal import Decimal

from sqlalchemy import delete, func, select, update

from app.core.config import settings
from app.core.security import verify_password
from app.db.database import AsyncSessionLocal
from app.lock_demo import DEMO_PASSWORD, STAFF
from app.models.models import (ContentAccess, CreditTransaction, FilmmakerEarning, FilmmakerProfile, MusicAccess, MusicLabelEarning,
                               MusicSyncDeal, MusicTourPledge, MusicTourPresale, MusicTrack, Payout, SplitPayment,
                               TransactionType, User)
from app.services.demo_people import is_demo
from app.services.money import mc, num

ZERO = Decimal(0)


def _cr(x) -> str:
    return f"{num(x):,} credits (${float(x) / 100:,.2f})"


async def clean(db) -> dict:
    """Make every change in this session and describe it. The caller commits or rolls back."""
    from app.api.routes.music_fans import _refund_pledge
    from app.api.routes.music_sync import _release_hold
    out = {"holds": [], "wallets": [], "earnings": [], "held_cuts": ZERO, "accounts": [], "payouts": 0}

    users = {u.id: u for u in (await db.execute(select(User).order_by(User.id).with_for_update())).scalars()}

    # Holds go back first, so the wallets below are complete.
    for d in (await db.execute(select(MusicSyncDeal).where(MusicSyncDeal.held_credits > 0))).scalars().all():
        t = await db.get(MusicTrack, d.track_id)
        out["holds"].append(f"sync offer {d.number}: {_cr(d.held_credits)} back to {users[d.client_id].email}")
        await _release_hold(db, d, t)
        d.status = "withdrawn"
    for g, p in (await db.execute(select(MusicTourPledge, MusicTourPresale).join(
            MusicTourPresale, MusicTourPresale.id == MusicTourPledge.presale_id).where(MusicTourPledge.state == "held"))).all():
        out["holds"].append(f"tour pledge, {p.city}: {_cr(g.credits)} back to {users[g.user_id].email}")
        await _refund_pledge(db, g, p, "Bazzy left test mode")
    await db.flush()

    gifts = dict((await db.execute(select(CreditTransaction.user_id, func.sum(CreditTransaction.credits_delta))
                                   .where(CreditTransaction.transaction_type == TransactionType.PROMO_GRANT)
                                   .group_by(CreditTransaction.user_id))).all())
    for uid, bal in (await db.execute(select(User.id, User.credit_balance))).all():
        bal = mc(bal or 0)
        keep = max(ZERO, min(bal, mc(gifts.get(uid) or 0)))
        if keep == bal:
            continue
        out["wallets"].append((users[uid].email, bal, keep))
        await db.execute(update(User).where(User.id == uid).values(credit_balance=keep, lifetime_credits=keep))
        db.add(CreditTransaction(id=str(uuid.uuid4()), user_id=uid, transaction_type=TransactionType.REFUND,
                                 credits_delta=keep - bal, description="Test credits removed before launch"))

    for fm in (await db.execute(select(FilmmakerProfile))).scalars().all():
        email = users[fm.user_id].email
        if fm.stripe_connect_id:
            out["accounts"].append(email)
            fm.stripe_connect_id, fm.stripe_kyc_verified = None, False
        if is_demo(email):
            continue
        owed = mc((await db.execute(select(func.coalesce(func.sum(FilmmakerEarning.credits_earned), 0)).where(
            FilmmakerEarning.filmmaker_id == fm.id, FilmmakerEarning.settled == False))).scalar() or 0)  # noqa: E712
        if owed:
            out["earnings"].append((email, owed))
            await db.execute(update(FilmmakerEarning).where(
                FilmmakerEarning.filmmaker_id == fm.id, FilmmakerEarning.settled == False).values(settled=True))  # noqa: E712
        fm.total_earned_credits, fm.total_paid_out_usd = 0, 0

    for p in (await db.execute(select(SplitPayment).where(SplitPayment.user_id.is_(None), SplitPayment.credits > 0))).scalars().all():
        if not is_demo(p.email):
            out["held_cuts"] += mc(p.credits)
            p.credits = 0

    # Label and artist statements list the same pretend sales
    await db.execute(delete(MusicLabelEarning))

    out["payouts"] = (await db.execute(update(Payout).where(Payout.status != "test").values(status="test"))).rowcount
    await db.flush()
    return out


def something(o: dict) -> bool:
    return any(o[k] for k in ("holds", "wallets", "earnings", "held_cuts", "accounts", "payouts"))


async def notes(db) -> list[str]:
    """Things worth knowing that this doesn't change."""
    n = []
    films = (await db.execute(select(func.count(ContentAccess.id)))).scalar()
    songs = (await db.execute(select(func.count(MusicAccess.id)).where(MusicAccess.kind == "buy"))).scalar()
    if films or songs:
        n.append(f"People keep what they already have: {films} film and show passes, {songs} songs.")
    gifts = (await db.execute(select(func.coalesce(func.sum(User.credit_balance), 0)))).scalar()
    if gifts:
        n.append(f"{_cr(mc(gifts))} you gave by hand stay in wallets. When they're spent, Bazzy pays the creators' share.")
    for email in STAFF:
        u = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
        if u and verify_password(DEMO_PASSWORD, u.hashed_password):
            n.append(f"DANGER: {email} still has the shared demo password. Run: python -m app.lock_demo")
    return n


def show(o: dict, done: bool):
    head = "Done:" if done else "This is what would change. Nothing has been changed yet."
    print(head)
    if not something(o):
        print("  Nothing to clean: no test money left.")
    for line in o["holds"]:
        print("  Hold returned   ", line)
    for email, was, keep in o["wallets"]:
        print(f"  Wallet           {email}: {num(was):,} → {num(keep):,} credits")
    for email, owed in o["earnings"]:
        print(f"  Earnings removed {email}: {_cr(owed)}")
    if o["held_cuts"]:
        print(f"  Split cuts waiting for people who haven't joined: {_cr(o['held_cuts'])}")
    for email in o["accounts"]:
        print(f"  Payout account   {email}: disconnected, they set it up again after launch")
    if o["payouts"]:
        print(f"  Payout history   {o['payouts']} marked as test")


async def main(args: list[str]) -> int:
    apply, check = "--apply" in args, "--check" in args
    if apply and not settings.STRIPE_SECRET_KEY.startswith(("sk_test_", "rk_test_")):
        print("STOP: Stripe isn't on a test key, so real money may be in these wallets. Nothing was changed.")
        return 2
    async with AsyncSessionLocal() as db:
        o = await clean(db)
        if apply:
            await db.commit()
        else:
            await db.rollback()
        if check:
            return 3 if something(o) else 0
        show(o, apply)
        for line in await notes(db):
            print("  Note:", line)
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main(sys.argv[1:])))
