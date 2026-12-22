#!/bin/bash
# Turn on card payments (buying credits) and creator payouts (Stripe Connect) for Bazzy TV, Bazzy Live
# and BazzyBox's shared wallet. Run on the Mac mini:
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/set-stripe.sh"
# Keys are typed hidden and written only to apps/video/.env (never git, never the command line).
# Start with your TEST keys (pk_test_/sk_test_), try a purchase, then run this again with LIVE keys.
export PATH="/usr/local/bin:/opt/homebrew/bin:/Applications/Docker.app/Contents/Resources/bin:$PATH"
cd "$HOME/Bazzy TV/bazzy-tv/apps/video" || { echo "Can't find ~/Bazzy TV/bazzy-tv/apps/video"; exit 1; }
[ -f .env ] || { echo "✗ No .env here. Run Start Bazzy TV once first."; exit 1; }
clean() { printf '%s' "$1" | LC_ALL=C sed -e $'s/\x1b\[20[01]~//g' | LC_ALL=C tr -d '[:space:][:cntrl:]'; }
drain() { while read -r -t 1 _; do :; done; }
# Copy a key in the Stripe Dashboard, then just press Enter here: the script takes it from the clipboard.
fromclip() { [ -n "$1" ] && printf '%s' "$1" || pbpaste 2>/dev/null; }

echo "Stripe Dashboard → Developers → API keys."
echo "For each key: click Copy (or Reveal, then Copy) in Stripe, come back here, and just press Enter."
read -r -p "Publishable key — copy pk_… in Stripe, then press Enter: " PK; PK=$(clean "$(fromclip "$PK")"); drain
[[ "$PK" =~ ^pk_(test|live)_[A-Za-z0-9]+$ ]] || { echo "✗ That isn't a publishable key. Got: \"${PK:0:14}…\" (${#PK} characters). Copy the pk_ key from Developers → API keys and run this again."; exit 1; }
read -r -s -p "Secret key — copy sk_… in Stripe, then press Enter: " SK; echo; SK=$(clean "$(fromclip "$SK")"); drain
[[ "$SK" =~ ^(sk|rk)_(test|live)_[A-Za-z0-9]+$ ]] || { echo "✗ The clipboard doesn't hold a secret key (it starts with \"${SK:0:8}\"). Copy the sk_ key in Stripe and run this again."; exit 1; }
echo
echo "Stripe Dashboard → Developers → Webhooks → Add endpoint:"
echo "  URL:    https://video.bazzy.tv/api/v1/wallet/stripe-webhook"
echo "  Events: checkout.session.completed, checkout.session.async_payment_succeeded, charge.refunded,"
echo "          charge.dispute.created, charge.dispute.updated, charge.dispute.closed"
read -r -s -p "Signing secret — copy whsec_… in Stripe, then press Enter: " WH; echo; WH=$(clean "$(fromclip "$WH")"); drain
echo
echo "For paying creators (no key needed here): Stripe Dashboard → Connect → get started as a marketplace,"
echo "  then Settings → Connect → Platform profile → accept responsibility for losses (Bazzy pays creators by transfer)."
echo "  Creators set up payouts on their dashboard on Bazzy TV or Bazzy Live."
CA=""

[[ "$PK" =~ ^pk_(test|live)_[A-Za-z0-9]+$ ]] || { echo "✗ The publishable key should start with pk_test_ or pk_live_. Got: \"${PK:0:14}…\" (${#PK} characters). Run this again and type or paste just the pk_ key."; exit 1; }
[[ "$SK" =~ ^(sk|rk)_(test|live)_[A-Za-z0-9]+$ ]] || { echo "✗ The secret key should start with sk_test_, sk_live_, rk_test_ or rk_live_. It starts with \"${SK:0:8}\" (${#SK} characters)."; exit 1; }
[[ "$WH" =~ ^whsec_[A-Za-z0-9]+$ ]] || { echo "✗ The signing secret should start with whsec_. It starts with \"${WH:0:6}\" (${#WH} characters)."; exit 1; }
[ -z "$CA" ] || [[ "$CA" =~ ^ca_[A-Za-z0-9]+$ ]] || { echo "✗ The Connect client ID should start with ca_."; exit 1; }
MODE_P=$(printf '%s' "$PK" | cut -d_ -f2); MODE_S=$(printf '%s' "$SK" | cut -d_ -f2)
[ "$MODE_P" = "$MODE_S" ] || { echo "✗ One key is test and the other is live. Use a matching pair."; exit 1; }

# Going from test to live: fake-card credits and earnings would become spendable real money, so they go first.
if [ "$MODE_S" = live ] && grep -qE "^STRIPE_SECRET_KEY=['\"]?(sk|rk)_test_" .env; then
  docker compose -p bazzy-video exec -T api python -m app.golive_cleanup --check </dev/null >/dev/null 2>&1; rc=$?
  if [ $rc -eq 3 ]; then
    echo "✗ Test money is still in Bazzy. Clean it out first, then run this again:"
    echo "    bash ~/\"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/golive-cleanup.sh\""
    exit 1
  elif [ $rc -ne 0 ]; then
    echo "✗ Couldn't check for leftover test money (is Bazzy running and up to date?). Live keys were not saved."; exit 1
  fi
fi

cp .env ".env.before-stripe-$(date +%Y%m%d-%H%M%S)"
printf '%s\n%s\n%s\n%s\n' "$PK" "$SK" "$WH" "$CA" | /usr/bin/python3 -c '
import sys, re
pk, sk, wh, ca = [l.rstrip("\n") for l in sys.stdin.readlines()[:4]]
q = lambda v: chr(39) + v + chr(39)
want = {"STRIPE_PUBLISHABLE_KEY": pk, "STRIPE_SECRET_KEY": q(sk), "STRIPE_WEBHOOK_SECRET": q(wh)}
if ca: want["STRIPE_CONNECT_CLIENT_ID"] = ca
lines = open(".env").read().splitlines(); seen = set()
for i, l in enumerate(lines):
    m = re.match(r"\s*([A-Z_]+)\s*=", l)
    if m and m.group(1) in want:
        lines[i] = f"{m.group(1)}={want[m.group(1)]}"; seen.add(m.group(1))
lines += [f"{k}={v}" for k, v in want.items() if k not in seen]
open(".env", "w").write("\n".join(lines) + "\n")
'
chmod 600 .env
echo "✓ Saved ($MODE_S mode). Rebuilding the API and both sites so they pick it up (5–10 minutes)…"
docker compose -p bazzy-video up -d --build api worker beat frontend live-web </dev/null >/dev/null 2>&1 \
  || { echo "✗ The rebuild failed. Run: docker compose -p bazzy-video up -d --build api frontend live-web"; exit 1; }
for i in $(seq 1 60); do curl -sf http://localhost:8000/health >/dev/null && break; sleep 3; done
docker compose -p bazzy-video exec -T api python -c '
import stripe
from app.core.config import settings as s
stripe.api_key = s.STRIPE_SECRET_KEY
try:
    acct = stripe.Account.retrieve().to_dict()
    name = ((acct.get("settings") or {}).get("dashboard") or {}).get("display_name") or acct.get("email") or acct["id"]
    state = "on" if acct.get("charges_enabled") else "not enabled yet (finish activation in the Dashboard)"
    print(f"✓ Stripe answers: account {name}; card payments {state}.")
except Exception as e:
    print(f"✗ Stripe refused the secret key: {type(e).__name__}: {e}")
' </dev/null
echo "Next: on video.bazzy.tv → Wallet, buy the smallest pack. In test mode pay with card 4242 4242 4242 4242, any future date, any CVC."
