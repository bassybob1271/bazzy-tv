"""Bazzy Video — Credit Ledger Service
$10 = 1,000 credits. Same model as Anthropic / Bazzy Live.
Payout waterfall: 3% processing + 7% delivery → 80% filmmaker / 10% ops / 10% reserve
"""
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from fastapi import HTTPException
from app.core.config import settings
from app.models.models import (
    User, CreditTransaction, FilmmakerEarning, Payout,
    TransactionType, ContentAccess, AccessType, Title, FilmmakerProfile
)
from datetime import datetime, timedelta, timezone
import uuid
from decimal import Decimal
from app.services.money import from_milli, mc, num, to_milli, usd, whole

try:
    import stripe
    stripe.api_key = settings.STRIPE_SECRET_KEY
except Exception:
    stripe = None


def creator_share(gross_credits) -> Decimal:
    """What a creator gets from a sale: the same for a film rental, a concert ticket or a song.
    3% processing + 7% delivery come off the top, then the creator keeps 80% of what's left, to the
    millicredit: a 3-credit listen pays 2.16. Worked in whole millicredits and basis points so nothing
    drifts; any part of a millicredit stays with the platform."""
    fees_bp = round((settings.PLATFORM_PROCESSING_FEE_PCT + settings.PLATFORM_DELIVERY_FEE_PCT) * 10_000)
    share_bp = round(settings.FILMMAKER_SHARE_PCT * 10_000)
    m = to_milli(gross_credits)
    return from_milli(m * (10_000 - fees_bp) * share_bp // 100_000_000)


class CreditService:

    # ── Purchase credits via Stripe Checkout ──────────────────────────────────

    CREDIT_TIERS = {
        "starter":   {"usd": 10.00,  "credits": 1000, "bonus": 0},
        "plus":      {"usd": 25.00,  "credits": 2750, "bonus": 250},
        "pro":       {"usd": 50.00,  "credits": 6000, "bonus": 1000},
        "cinephile": {"usd": 100.00, "credits": 13000, "bonus": 3000},
    }

    async def create_checkout_session(self, user_id: str, tier: str, return_to: str | None = None, email: str | None = None) -> str:
        """Create Stripe Checkout session for credit purchase. Returns checkout URL."""
        if tier not in self.CREDIT_TIERS:
            raise HTTPException(400, f"Invalid tier. Choose: {list(self.CREDIT_TIERS.keys())}")

        t = self.CREDIT_TIERS[tier]
        total_credits = t["credits"] + t["bonus"]

        if not stripe:
            raise HTTPException(503, "Stripe not configured")

        # Come back to the site the purchase started on, if it's one of ours; otherwise Bazzy TV.
        allowed = {o.rstrip("/") for o in [settings.PUBLIC_URL, *settings.ALLOWED_ORIGINS] if o}
        base = (return_to or "").rstrip("/")
        if base not in allowed:
            base = settings.PUBLIC_URL.rstrip("/")
        if not settings.STRIPE_SECRET_KEY:
            raise HTTPException(503, "Card payments aren't switched on yet")

        # No payment_method_types: Checkout offers whatever is on in the Stripe Dashboard
        # (cards, Apple Pay, Google Pay, Link…).
        session = stripe.checkout.Session.create(
            line_items=[{
                "price_data": {
                    "currency": "usd",
                    "unit_amount": int(t["usd"] * 100),
                    "product_data": {
                        "name": f"Bazzy — {total_credits:,} credits",
                        "description": f"{t['credits']:,} credits" + (f" + {t['bonus']:,} bonus" if t["bonus"] else ""),
                    },
                },
                "quantity": 1,
            }],
            mode="payment",
            success_url=f"{base}/wallet?success=1",
            cancel_url=f"{base}/wallet",
            customer_email=email or None,
            client_reference_id=user_id,
            metadata={"user_id": user_id, "tier": tier, "credits": total_credits},
            payment_intent_data={"metadata": {"user_id": user_id, "tier": tier, "credits": total_credits}},
        )
        return session.url

    async def fulfill_credit_purchase(self, db: AsyncSession, user_id: str,
                                       credits: int, stripe_payment_id: str,
                                       usd_amount: float):
        """Called by Stripe webhook on payment_intent.succeeded"""
        await db.execute(
            update(User)
            .where(User.id == user_id)
            .values(
                credit_balance=User.credit_balance + credits,
                lifetime_credits=User.lifetime_credits + credits,
            )
        )
        txn = CreditTransaction(
            id=str(uuid.uuid4()),
            user_id=user_id,
            transaction_type=TransactionType.CREDIT_PURCHASE,
            credits_delta=credits,
            usd_equivalent=usd_amount,
            stripe_payment_id=stripe_payment_id,
            description=f"Purchased {credits:,} credits",
        )
        db.add(txn)
        await db.commit()

    # ── Stream debit (1 cr/min while watching) ────────────────────────────────

    async def debit_stream(self, db: AsyncSession, user_id: str, title_id: str,
                            minutes: int, session_id: str) -> int:
        credits_to_debit = minutes * settings.CREDITS_STREAM_PER_MIN

        result = await db.execute(select(User).where(User.id == user_id))
        user = result.scalar_one_or_none()
        if not user:
            raise HTTPException(404, "User not found")

        # Free titles, and titles the viewer has rented (unexpired) or bought,
        # are already paid for: no per-minute charge.
        title = (await db.execute(select(Title).where(Title.id == title_id))).scalar_one_or_none()
        if not title:
            raise HTTPException(404, "Title not found")
        if title.is_free or await self.active_access(db, user_id, title_id):
            return user.credit_balance
        if user.credit_balance < credits_to_debit:
            raise HTTPException(402, "Insufficient credits")

        user.credit_balance -= credits_to_debit

        txn = CreditTransaction(
            id=str(uuid.uuid4()),
            user_id=user_id,
            title_id=title_id,
            transaction_type=TransactionType.STREAM_DEBIT,
            credits_delta=-credits_to_debit,
            description=f"Streamed {minutes} minutes",
        )
        db.add(txn)
        await self._credit_filmmaker(db, title_id, credits_to_debit)
        await db.commit()
        return user.credit_balance

    # ── Rent / Buy ────────────────────────────────────────────────────────────

    async def active_access(self, db: AsyncSession, user_id: str,
                            title_id: str) -> "ContentAccess | None":
        """Best current grant for this user+title: a purchase beats a rental,
        a later-expiring rental beats an earlier one. Expired rentals don't count."""
        result = await db.execute(
            select(ContentAccess).where(
                ContentAccess.user_id == user_id,
                ContentAccess.title_id == title_id,
            )
        )
        now = datetime.utcnow()
        best = None
        for grant in result.scalars():
            if grant.access_type == AccessType.BUY or grant.expires_at is None:
                return grant
            expires = grant.expires_at
            if expires.tzinfo is not None:  # Postgres returns aware, SQLite naive
                expires = expires.astimezone(timezone.utc).replace(tzinfo=None)
            if expires > now and (best is None or expires > best[0]):
                best = (expires, grant)
        return best[1] if best else None

    async def purchase_access(self, db: AsyncSession, user_id: str, title_id: str,
                               access_type: AccessType, cost: int | None = None,
                               label: str | None = None) -> tuple[bool, "ContentAccess"]:
        """Debit credits for rent or buy, grant access.

        Returns (charged, grant). If the user already has access that covers the
        request (an owned title, or an unexpired rental when renting), nothing is
        charged and the existing grant is returned. Buying a title you only rent
        is still charged: it upgrades the rental to permanent.
        """
        result_user  = await db.execute(select(User).where(User.id == user_id))
        result_title = await db.execute(select(Title).where(Title.id == title_id))
        user  = result_user.scalar_one_or_none()
        title = result_title.scalar_one_or_none()
        if not user:
            raise HTTPException(404, "User not found")
        if not title:
            raise HTTPException(404, "Title not found")

        existing = await self.active_access(db, user_id, title_id)
        if existing and (existing.access_type == AccessType.BUY
                         or access_type == AccessType.RENT):
            return False, existing

        credits_cost = cost if cost is not None else (
            title.rent_credits if access_type == AccessType.RENT else title.buy_credits
        )
        if user.credit_balance < credits_cost:
            raise HTTPException(402, f"Need {credits_cost} credits, have {num(user.credit_balance)}")

        user.credit_balance -= credits_cost

        expires = None
        if access_type == AccessType.RENT:
            expires = datetime.utcnow() + timedelta(days=30)
            # A show ticket covers the show plus 30 days of replay, even when bought weeks ahead.
            if title.starts_at:
                show = title.starts_at
                if show.tzinfo is not None:
                    show = show.astimezone(timezone.utc).replace(tzinfo=None)
                expires = max(expires, show + timedelta(days=30))
        access = ContentAccess(
            id=str(uuid.uuid4()),
            user_id=user_id,
            title_id=title_id,
            access_type=access_type,
            expires_at=expires,
        )
        db.add(access)

        txn_type = TransactionType.RENT_DEBIT if access_type == AccessType.RENT else TransactionType.BUY_DEBIT
        txn = CreditTransaction(
            id=str(uuid.uuid4()),
            user_id=user_id,
            title_id=title_id,
            transaction_type=txn_type,
            credits_delta=-credits_cost,
            description=f"{label or (('Ticket' if title.is_show else 'Rented') if access_type == AccessType.RENT else ('Replay purchased' if title.is_show else 'Purchased'))}: {title.title}",
        )
        db.add(txn)
        await self._credit_filmmaker(db, title_id, credits_cost)
        await db.commit()
        return True, access

    # ── Filmmaker credit (payout waterfall) ───────────────────────────────────

    async def _credit_filmmaker(self, db: AsyncSession, title_id: str, gross_credits: int):
        """Apply payout waterfall and credit filmmaker's ledger."""
        result = await db.execute(select(Title).where(Title.id == title_id))
        title = result.scalar_one_or_none()
        # No filmmaker attached (seed data) — skip silently
        if not title or not title.filmmaker_id:
            return

        fm_credits = creator_share(gross_credits)

        from app.services.splits import pay_sale, sheet_for
        owner_id = (await db.execute(select(FilmmakerProfile.user_id).where(FilmmakerProfile.id == title.filmmaker_id))).scalar_one_or_none()
        # A show's split sheet is a "live" sheet keyed by the show id; a film's is a "tv" sheet.
        app = "live" if title.is_show else "tv"
        sheet = await sheet_for(db, owner_id, app, title_id) if owner_id else None
        if sheet:
            await pay_sale(db, sheet, fm_credits, f"{app}:{title_id}:{uuid.uuid4()}", title_id=title_id)
            return

        earning = FilmmakerEarning(
            id=str(uuid.uuid4()),
            filmmaker_id=title.filmmaker_id,
            title_id=title_id,
            credits_earned=fm_credits,
            usd_equivalent=usd(fm_credits),
        )
        db.add(earning)

        await db.execute(
            update(FilmmakerProfile)
            .where(FilmmakerProfile.id == title.filmmaker_id)
            .values(total_earned_credits=FilmmakerProfile.total_earned_credits + fm_credits)
        )

    # ── Earnings → wallet ──────────────────────────────────────────────────────
    #
    # Filmmakers and musicians can spend what they earn without cashing out first: moved earnings land
    # in their Bazzy wallet, the one balance that rents films, buys Bazzy Live tickets and pays for
    # BazzyBox storage. Moving is one-way: moved credits are no longer part of a bank payout.

    async def unsettled_earnings(self, db: AsyncSession, filmmaker_id: str) -> Decimal:
        from sqlalchemy import func as sqlfunc
        r = await db.execute(select(sqlfunc.coalesce(sqlfunc.sum(FilmmakerEarning.credits_earned), 0))
                             .where(FilmmakerEarning.filmmaker_id == filmmaker_id, FilmmakerEarning.settled == False))  # noqa: E712
        return mc(r.scalar() or 0)

    async def earnings_to_wallet(self, db: AsyncSession, user: User, filmmaker_id: str, credits=None) -> dict:
        rows = (await db.execute(
            select(FilmmakerEarning)
            .where(FilmmakerEarning.filmmaker_id == filmmaker_id, FilmmakerEarning.settled == False)  # noqa: E712
            .order_by(FilmmakerEarning.created_at, FilmmakerEarning.id)
        )).scalars().all()
        available = mc(sum((r.credits_earned for r in rows), Decimal(0)))
        amount = available if credits is None else mc(credits)
        if amount <= 0 or amount > available:
            raise HTTPException(400, f"You have {num(available):,} earned credits to move.")

        moved, left = Decimal(0), amount
        for r in rows:
            if left <= 0:
                break
            take = min(left, r.credits_earned)
            if take < r.credits_earned:
                # Split: the rest stays payable as its own row.
                db.add(FilmmakerEarning(
                    id=str(uuid.uuid4()), filmmaker_id=r.filmmaker_id, title_id=r.title_id,
                    source_txn_id=r.source_txn_id, credits_earned=r.credits_earned - take,
                    usd_equivalent=usd(r.credits_earned - take), settled=False,
                ))
            # Settle only if nobody else (a payout, another move) got there first.
            res = await db.execute(
                update(FilmmakerEarning)
                .where(FilmmakerEarning.id == r.id, FilmmakerEarning.settled == False)  # noqa: E712
                .values(settled=True, credits_earned=take, usd_equivalent=usd(take))
            )
            if res.rowcount != 1:
                await db.rollback()
                raise HTTPException(409, "Your earnings changed while moving them. Try again.")
            moved += take
            left -= take

        await db.execute(update(User).where(User.id == user.id).values(credit_balance=User.credit_balance + moved))
        db.add(CreditTransaction(
            id=str(uuid.uuid4()), user_id=user.id, transaction_type=TransactionType.FILMMAKER_CREDIT,
            credits_delta=moved, usd_equivalent=usd(moved),
            description=f"Moved {moved.normalize():,f} earned credits to your wallet",
        ))
        await db.commit()
        bal = (await db.execute(select(User.credit_balance).where(User.id == user.id))).scalar_one()
        return {"moved_credits": moved, "credit_balance": bal, "earnings_left": available - moved}

    async def add_earning(self, db: AsyncSession, user_id: str, credits, title_id: str | None = None) -> str:
        """`credits` is the creator's share, already split (see creator_share). Returns the earning id."""
        """Earnings that come from another Bazzy app (a musician's share of Bazzy Live tickets).
        Gives the member a creator profile if they don't have one; it doesn't change what they can upload."""
        fm = (await db.execute(select(FilmmakerProfile).where(FilmmakerProfile.user_id == user_id))).scalar_one_or_none()
        if not fm:
            fm = FilmmakerProfile(id=str(uuid.uuid4()), user_id=user_id)
            db.add(fm)
            await db.flush()
        earning_id = str(uuid.uuid4())
        db.add(FilmmakerEarning(id=earning_id, filmmaker_id=fm.id, title_id=title_id, credits_earned=credits,
                                usd_equivalent=usd(credits)))
        await db.execute(update(FilmmakerProfile).where(FilmmakerProfile.id == fm.id)
                         .values(total_earned_credits=FilmmakerProfile.total_earned_credits + credits))
        return earning_id

    # ── Payout (Stripe Connect) ────────────────────────────────────────────────

    async def trigger_payout(self, db: AsyncSession, filmmaker_id: str) -> dict:
        from sqlalchemy import func as sqlfunc
        result = await db.execute(
            select(sqlfunc.sum(FilmmakerEarning.credits_earned))
            .where(
                FilmmakerEarning.filmmaker_id == filmmaker_id,
                FilmmakerEarning.settled == False,
            )
        )
        earned = mc(result.scalar() or 0)
        # Banks move whole cents: pay the whole credits (1 credit = 1¢), keep the fraction for next time.
        cents = whole(earned) * 100 // settings.CREDITS_PER_DOLLAR
        paid_credits = mc(Decimal(cents) * settings.CREDITS_PER_DOLLAR / 100)
        total_usd = cents / 100

        if total_usd < settings.MIN_PAYOUT_USD:
            raise HTTPException(400, f"Minimum payout is ${settings.MIN_PAYOUT_USD}. Balance: ${total_usd:.2f}")

        result_fm = await db.execute(
            select(FilmmakerProfile).where(FilmmakerProfile.id == filmmaker_id)
        )
        fm = result_fm.scalar_one_or_none()
        if not fm or not fm.stripe_connect_id:
            raise HTTPException(400, "Stripe Connect account not set up")

        if not stripe:
            raise HTTPException(503, "Stripe not configured")
        # The account must be able to receive transfers (Stripe's capability check comes first).
        from app.services import stripe_connect as sc
        try:
            status = sc.transfers_status(fm.stripe_connect_id)
        except stripe.StripeError:
            status = "active"  # older OAuth-connected (v1 Standard) account: transfers work as before
        if status != "active":
            raise HTTPException(400, "Finish setting up payouts first: Stripe still needs some details from you.")

        transfer = stripe.Transfer.create(
            amount=cents,
            currency="usd",
            destination=fm.stripe_connect_id,
            description=f"Bazzy payout — {filmmaker_id[:8]}",
        )

        payout = Payout(
            id=str(uuid.uuid4()),
            filmmaker_id=filmmaker_id,
            amount_usd=total_usd,
            stripe_transfer_id=transfer.id,
            status="sent",
            paid_at=datetime.utcnow(),
        )
        db.add(payout)

        # Settle exactly what was paid, oldest first; the row that crosses the line is split so the
        # leftover fraction of a cent stays payable as its own row.
        rows = (await db.execute(
            select(FilmmakerEarning)
            .where(FilmmakerEarning.filmmaker_id == filmmaker_id, FilmmakerEarning.settled == False)  # noqa: E712
            .order_by(FilmmakerEarning.created_at, FilmmakerEarning.id)
        )).scalars().all()
        left = paid_credits
        for r in rows:
            if left <= 0:
                break
            take = min(left, mc(r.credits_earned))
            if take < r.credits_earned:
                db.add(FilmmakerEarning(id=str(uuid.uuid4()), filmmaker_id=r.filmmaker_id, title_id=r.title_id,
                                        source_txn_id=r.source_txn_id, credits_earned=mc(r.credits_earned) - take,
                                        usd_equivalent=usd(mc(r.credits_earned) - take), settled=False))
                r.credits_earned, r.usd_equivalent = take, usd(take)
            r.settled, r.payout_id = True, payout.id
            left -= take
        await db.execute(
            update(FilmmakerProfile)
            .where(FilmmakerProfile.id == filmmaker_id)
            .values(total_paid_out_usd=FilmmakerProfile.total_paid_out_usd + total_usd)
        )
        await db.commit()
        return {"payout_id": payout.id, "amount_usd": total_usd, "stripe_transfer_id": transfer.id}
