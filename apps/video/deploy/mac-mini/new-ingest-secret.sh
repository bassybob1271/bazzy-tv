#!/bin/bash
# Give Bazzy Live's streaming server (MediaMTX) a new secret, and switch everything that uses it.
# Run on the Mac mini when no show is on air (streams are cut for a few seconds):
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/new-ingest-secret.sh"
#
# What uses the secret, and gets the new one here:
#   apps/video/.env (MEDIAMTX_HOOK_SECRET) → the API, restarted
#   MediaMTX on this Mac (its config and hooks are rewritten from .env), restarted
#   the Bazzy Switch phones bridge, if it's set up, restarted
#   the preview reel reads .env each time, so it needs nothing
# Cameras, the ATEM and stream keys don't use this secret: nothing to change on them.
export PATH="/opt/homebrew/bin:/usr/local/bin:/Applications/Docker.app/Contents/Resources/bin:/usr/bin:/bin:/usr/sbin:/sbin"
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../../../.." && pwd)"
ENVF="$REPO/apps/video/.env"
ok() { printf '\033[1;32m✓\033[0m %s\n' "$*"; }
bad() { printf '\033[1;31m✗\033[0m %s\n' "$*"; }

[ -f "$ENVF" ] || { bad "Can't find $ENVF"; exit 1; }

# 1. Not while a show is on air
if curl -fs -m 5 http://127.0.0.1:8000/api/v1/live/home-rails | grep -q '"ON_AIR"'; then
  if [ "${FORCE:-}" != 1 ]; then bad "A show is on air. Run this after it ends (or FORCE=1 to do it anyway)."; exit 1; fi
fi

# 2. New secret in .env (a copy of the old file is kept as .env.bak)
NEW="$(openssl rand -hex 32)"
cp "$ENVF" "$ENVF.bak" && chmod 600 "$ENVF.bak"
if grep -q '^MEDIAMTX_HOOK_SECRET=' "$ENVF"; then sed -i '' "s/^MEDIAMTX_HOOK_SECRET=.*/MEDIAMTX_HOOK_SECRET=$NEW/" "$ENVF"
else printf 'MEDIAMTX_HOOK_SECRET=%s\n' "$NEW" >> "$ENVF"; fi
chmod 600 "$ENVF"
ok "New secret written to apps/video/.env (old file kept as .env.bak)"

# 3. API picks it up
(cd "$REPO/apps/video" && docker compose -p bazzy-video up -d --force-recreate api >/dev/null 2>&1) || { bad "Couldn't restart the API. Is Docker Desktop running?"; exit 1; }
for _ in $(seq 1 45); do curl -fs -m 2 http://127.0.0.1:8000/health >/dev/null && break; sleep 2; done
curl -fs -m 2 http://127.0.0.1:8000/health >/dev/null && ok "API restarted" || { bad "API didn't come back: docker logs --tail 40 bazzy-video-api-1"; exit 1; }

# 4. MediaMTX on this Mac: its config and hooks are rewritten from .env, then it restarts
if [ -x "$REPO/../mediamtx-native/mediamtx" ] || [ -f "$HOME/Library/LaunchAgents/tv.bazzy.ingest.plist" ]; then
  bash "$REPO/apps/live/mediamtx/native/start.sh" | tail -3 && ok "Streaming server restarted with the new secret"
elif docker ps --format '{{.Names}}' | grep -q '^bazzy-video-mediamtx-1$'; then
  (cd "$REPO/apps/video" && docker compose -p bazzy-video --profile docker-ingest up -d --force-recreate mediamtx >/dev/null 2>&1) && ok "Streaming server (Docker) restarted"
else
  echo "  (no streaming server running on this Mac: it reads the new secret when it starts)"
fi

# 5. Bazzy Switch phones bridge, if it's set up, carries the secret in its launch settings
if [ -f "$HOME/Library/LaunchAgents/tv.bazzy.switcher.phones.plist" ]; then
  bash "$REPO/apps/live/deploy/switcher-bridge.sh" phones >/dev/null 2>&1 && ok "Phones bridge restarted" || bad "Phones bridge didn't restart: bash apps/live/deploy/switcher-bridge.sh phones"
fi

# 6. Check: the new secret is accepted, the old one isn't
OLD="$(grep -E '^MEDIAMTX_HOOK_SECRET=' "$ENVF.bak" | head -1 | cut -d= -f2- | tr -d ' "')"
probe() { curl -s -o /dev/null -w '%{http_code}' -m 5 -X POST -H 'Content-Type: application/json' \
  -d '{"action":"read","path":"reel","protocol":"hls","user":"","password":"","query":"","ip":"127.0.0.1"}' \
  "http://127.0.0.1:8000/api/v1/live/ingest/auth?secret=$1"; }
n=$(probe "$NEW"); o=$(probe "${OLD:-x}")
if [ "$n" = 200 ] && [ "$o" = 401 ]; then ok "New secret works; the old one is refused"
else bad "Check didn't pass (new: $n, old: $o). Logs: docker logs --tail 40 bazzy-video-api-1"; fi
echo "Done. The secret isn't printed anywhere: it's only in apps/video/.env."
