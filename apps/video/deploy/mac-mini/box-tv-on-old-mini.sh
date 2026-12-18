#!/bin/bash
# Fix box.bazzy.tv (Cloudflare 502) by serving it from the OLD Mac mini, where BazzyBox actually runs.
#
# Why: since the Dec 15 move, the main bazzy.tv tunnel lives on the Bazzy AI mini and still sends
# box.bazzy.tv there, but BazzyBox only runs on the old mini (upstairs, io.bazzy.stack). This script adds
# box.bazzy.tv to the old mini's own tunnel (the one already serving box.bazzy.io) and points its DNS there.
#
# Run on the OLD mini (not the Bazzy AI mini):
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/box-tv-on-old-mini.sh"
#
# box.bazzy.io keeps working. Nothing is deleted; the tunnel settings and BazzyBox .env get a dated backup.
export PATH="/usr/local/bin:/opt/homebrew/bin:/Applications/Docker.app/Contents/Resources/bin:$PATH"
set -u
HOST="box.bazzy.tv"
ROOT="$HOME/Bazzy TV/bazzy-tv"
STAMP=$(date +%Y%m%d-%H%M%S)
ok()  { printf '\033[1;32m✓\033[0m %s\n' "$*"; }
bad() { printf '\033[1;31m✗\033[0m %s\n' "$*"; }
say() { printf '\033[1m▸ %s\033[0m\n' "$*"; }

# 0. Right machine?
host=$(scutil --get LocalHostName 2>/dev/null || hostname -s)
case "$host" in
  *bazzy-ai*|*Bazzy-AI*) bad "This is the Bazzy AI mini. Run this on the old mini upstairs, where BazzyBox runs."; exit 1 ;;
esac
ok "Running on $host"

# 1. BazzyBox must be up on this Mac
say "Checking BazzyBox on this Mac"
if curl -fs -o /dev/null http://127.0.0.1:8787/api/health; then ok "BazzyBox answers on port 8787"
else
  bad "BazzyBox isn't answering on port 8787. Starting it…"
  launchctl kickstart -k "gui/$(id -u)/io.bazzy.stack" 2>/dev/null
  for i in $(seq 1 30); do curl -fs -o /dev/null http://127.0.0.1:8787/api/health && break; sleep 2; done
  curl -fs -o /dev/null http://127.0.0.1:8787/api/health || { bad "Still down. Check: launchctl list | grep io.bazzy.stack"; exit 1; }
  ok "BazzyBox is up"
fi

# 2. Find this Mac's tunnel settings and cloudflared
Y=""
for f in "$ROOT/infra/cloudflared/native.yml" "$HOME/Stowage/deploy/cloudflared/native.yml"; do [ -f "$f" ] && { Y="$f"; break; }; done
[ -n "$Y" ] || { bad "Can't find the tunnel settings (native.yml)."; exit 1; }
CF=""
for c in "$HOME/Stowage/apps/live/bin/cloudflared" "$ROOT/apps/live/bin/cloudflared" "$(command -v cloudflared 2>/dev/null)"; do
  [ -n "$c" ] && [ -x "$c" ] && { CF="$c"; break; }
done
[ -n "$CF" ] || { bad "cloudflared not found"; exit 1; }
TUNNEL=$(awk '/^tunnel:/{print $2}' "$Y")
[ -n "$TUNNEL" ] || { bad "No tunnel id in $Y"; exit 1; }
ok "Tunnel settings: $Y"

# 3. Add box.bazzy.tv to this tunnel, using the same service as box.bazzy.io
say "Adding $HOST to this Mac's tunnel"
SERVICE=$(awk '/hostname: box\.bazzy\.io$/ {getline; sub(/^ *service: */, ""); print; exit}' "$Y")
[ -n "$SERVICE" ] || SERVICE="http://127.0.0.1:8787"
if grep -q "hostname: $HOST\$" "$Y"; then
  ok "$HOST is already in $(basename "$Y")"
else
  cp "$Y" "$Y.before-box-tv-$STAMP"
  awk -v h="$HOST" -v s="$SERVICE" '/- service: http_status:404/ {print "  - hostname: " h; print "    service: " s} {print}' "$Y" > "$Y.tmp" && mv "$Y.tmp" "$Y"
  grep -q "hostname: $HOST\$" "$Y" && ok "$HOST → $SERVICE" || { bad "Couldn't edit $Y (backup: $Y.before-box-tv-$STAMP)"; exit 1; }
fi

# 4. BazzyBox's own address → box.bazzy.tv (sign-in return, share links, Dropbox import)
say "Setting BazzyBox's address to https://$HOST"
ENV=""
for e in "$ROOT/apps/box/.env" "$HOME/Stowage/.env"; do [ -f "$e" ] && { ENV="$e"; break; }; done
if [ -n "$ENV" ]; then
  cp "$ENV" "$ENV.before-box-tv-$STAMP"
  if grep -q '^APP_ORIGIN=' "$ENV"; then sed -i '' "s#^APP_ORIGIN=.*#APP_ORIGIN=https://$HOST#" "$ENV"
  else printf 'APP_ORIGIN=https://%s\n' "$HOST" >> "$ENV"; fi
  ok "APP_ORIGIN=https://$HOST in $ENV"
else
  bad "Couldn't find BazzyBox's .env; skipped (sign-in may return to box.bazzy.io, which still works)"
fi

# 5. Point box.bazzy.tv's DNS at this tunnel (it pointed at the AI mini's tunnel)
say "Pointing $HOST's DNS at this Mac's tunnel"
"$CF" tunnel route dns --overwrite-dns "$TUNNEL" "$HOST" && ok "DNS: $HOST → this tunnel" \
  || { bad "Couldn't update DNS. In Cloudflare → bazzy.tv → DNS, set $HOST as a CNAME to $TUNNEL.cfargotunnel.com (proxied)."; }

# 6. Restart the tunnel and BazzyBox
say "Restarting"
launchctl kickstart -k "gui/$(id -u)/io.bazzy.stack" && ok "Tunnel and BazzyBox restarted"
for i in $(seq 1 30); do curl -fs -o /dev/null http://127.0.0.1:8787/api/health && break; sleep 2; done

# 7. Check from the outside
say "Checking https://$HOST from the internet"
sleep 10
code=000
for i in $(seq 1 12); do
  code=$(curl -s -o /dev/null -w '%{http_code}' "https://$HOST/api/health")
  [ "$code" = 200 ] && break
  sleep 5
done
io=$(curl -s -o /dev/null -w '%{http_code}' "https://box.bazzy.io/api/health")
echo
if [ "$code" = 200 ]; then
  ok "https://$HOST is BazzyBox"
  [ "$io" = 200 ] && ok "https://box.bazzy.io still works" || bad "box.bazzy.io answered $io"
  open "https://$HOST" 2>/dev/null
  echo
  echo "Next: in Cloudflare, add a redirect rule on the bazzy.io zone so box.bazzy.io → box.bazzy.tv (301)."
  echo "Don't re-run 'Put Bazzy on bazzy.tv' on the AI mini without removing $HOST from it: it would pull the DNS back."
else
  bad "$HOST answered $code (DNS can take a minute). Try: curl -I https://$HOST/api/health"
  echo "Undo: cp \"$Y.before-box-tv-$STAMP\" \"$Y\" && launchctl kickstart -k gui/\$(id -u)/io.bazzy.stack"
  exit 1
fi
