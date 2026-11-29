#!/bin/bash
# Add credits to a Bazzy TV wallet (the one wallet for films, Bazzy Live and BazzyBox), no card needed.
# For the owner's own account and comps while card payments aren't set up. Run on the Mac mini:
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/grant-credits.sh"
# Recorded in the wallet history as a promo grant.
export PATH="/usr/local/bin:/opt/homebrew/bin:/Applications/Docker.app/Contents/Resources/bin:$PATH"
cd "$HOME/Bazzy TV/bazzy-tv/apps/video" || { echo "Can't find ~/Bazzy TV/bazzy-tv/apps/video"; exit 1; }

read -r -p "Account email: " EMAIL
read -r -p "Credits to add (1,000 credits = \$10): " AMOUNT
AMOUNT="${AMOUNT//,/}"
[[ "$AMOUNT" =~ ^[0-9]+$ ]] && [ "$AMOUNT" -ge 1 ] && [ "$AMOUNT" -le 1000000 ] || { echo "✗ Enter a whole number from 1 to 1,000,000."; exit 1; }
read -r -p "Note for the wallet history (optional): " NOTE

PY='
import asyncio, sys
from sqlalchemy import select, func
from app.db.database import AsyncSessionLocal
from app.models.models import User, CreditTransaction, TransactionType
email, amount, note = [l.rstrip("\n") for l in sys.stdin.readlines()[:3]]
amount = int(amount)
async def main():
    async with AsyncSessionLocal() as db:
        u = (await db.execute(select(User).where(func.lower(User.email) == email.strip().lower()).with_for_update())).scalar_one_or_none()
        if not u:
            print("✗ No Bazzy TV account with that email. Sign up at https://video.bazzy.tv first, then run this again.")
            return
        u.credit_balance = (u.credit_balance or 0) + amount
        db.add(CreditTransaction(user_id=u.id, transaction_type=TransactionType.PROMO_GRANT, credits_delta=amount,
                                 usd_equivalent=amount / 100, description=(note.strip() or "Credits added by the owner")[:500]))
        await db.commit()
        print(f"✓ Added {amount:,} credits to {u.email}. New balance: {u.credit_balance:,}.")
asyncio.run(main())
'
printf '%s\n%s\n%s\n' "$EMAIL" "$AMOUNT" "$NOTE" | docker compose -p bazzy-video exec -T api python -c "$PY"
