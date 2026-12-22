#!/bin/bash
# Take the test money out of Bazzy, right before switching Stripe to live keys. Run on the Mac mini that
# runs the Bazzy server:
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/golive-cleanup.sh"
# Shows everything it would change first, and changes nothing until you type GO LIVE. Backs up the database
# before it does. See apps/video/backend/app/golive_cleanup.py for what it removes and what it keeps.
export PATH="/usr/local/bin:/opt/homebrew/bin:/Applications/Docker.app/Contents/Resources/bin:$PATH"
cd "$HOME/Bazzy TV/bazzy-tv/apps/video" || { echo "Can't find ~/Bazzy TV/bazzy-tv/apps/video"; exit 1; }
api() { docker compose -p bazzy-video exec -T api python -m app.golive_cleanup "$@" </dev/null; }

api || { echo "✗ The check didn't run. Is Bazzy running and up to date? Nothing was changed."; exit 1; }
echo
echo "Do this only when Stripe has approved the account and you have the live keys ready to paste next."
read -r -p "Type GO LIVE to make these changes, or press Enter to stop: " YES
[ "$YES" = "GO LIVE" ] || { echo "Stopped. Nothing was changed."; exit 0; }

mkdir -p "$HOME/Bazzy TV/db-backups"
B="$HOME/Bazzy TV/db-backups/before-golive-$(date +%Y%m%d-%H%M%S).dump"
docker compose -p bazzy-video exec -T postgres pg_dump -U bazzy -d bazzy_video -Fc </dev/null > "$B" && [ -s "$B" ] \
  || { rm -f "$B"; echo "✗ The backup failed, so nothing was changed."; exit 1; }
echo "✓ Backup saved: $B"
api --apply || { echo "✗ The cleanup didn't finish. It's all or nothing, so nothing was changed."; exit 1; }
echo
echo "Now put the live keys in straight away, before anyone buys with a test card again:"
echo "  bash ~/\"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/set-stripe.sh\""
