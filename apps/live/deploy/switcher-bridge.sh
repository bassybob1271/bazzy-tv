#!/bin/bash
# On the Mac mini: run the Bazzy Black Switcher bridge, so the ATEM cabled to this Mac can be switched
# from live.bazzy.tv/switcher on an iPad or iPhone, from anywhere.
#
#   bash ~/"Bazzy TV/bazzy-tv/apps/live/deploy/switcher-bridge.sh"              set up and start (and at every login)
#   ATEM_IP=192.168.1.240 bash …/switcher-bridge.sh                             same, with the ATEM's address
#   bash …/switcher-bridge.sh status | logs | stop
#
#   iPad / iPhone ─▶ live.bazzy.tv/switcher ─▶ API (this Mac, :8000) ◀── bridge ──UDP 9910──▶ ATEM
#
# The bridge dials the API on this same Mac, so nothing new goes through the tunnel or the router.
# Who may switch: admins, plus the emails in SWITCHER_OPERATORS in apps/video/.env.
export PATH="/opt/homebrew/bin:/usr/local/bin:/Applications/Docker.app/Contents/Resources/bin:/usr/bin:/bin:/usr/sbin:/sbin"
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
APP="$ROOT/apps/live/switcher"
ENVF="$ROOT/apps/video/.env"
DATA="$HOME/Bazzy TV/switcher"
LABEL=tv.bazzy.switcher
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/bazzy-switcher.log"
DOMAIN="gui/$(id -u)"
ok() { printf '  ✓ %s\n' "$1"; }
warn() { printf '  ! %s\n' "$1"; }

case "${1:-}" in
  stop)   launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null; rm -f "$PLIST"; echo "✓ Switcher bridge stopped (and won't start at login)"; exit 0 ;;
  logs)   tail -n 60 "$LOG"; exit 0 ;;
  status) curl -s -m 3 http://127.0.0.1:8080/health && echo || echo "✗ bridge not running"; tail -n 5 "$LOG" 2>/dev/null; exit 0 ;;
esac

echo "▸ Bazzy Black Switcher bridge on $(scutil --get ComputerName 2>/dev/null || hostname)"
mkdir -p "$DATA" "$(dirname "$PLIST")" "$(dirname "$LOG")"

# 1. Node.js
NODE="$(command -v node || true)"
if [ -z "$NODE" ]; then
  command -v brew >/dev/null && brew install node && NODE="$(command -v node)"
  [ -n "$NODE" ] || { echo "✗ Node.js isn't installed: brew install node, then run this again."; exit 1; }
fi
ok "Node $("$NODE" -v)"
(cd "$APP" && npm ci --omit=dev --no-audit --no-fund >/dev/null 2>&1) && ok "bridge packages installed" || { echo "✗ npm ci failed in $APP"; exit 1; }

# 2. The ATEM's address (saved for next time)
SAVED="$DATA/atem-ip"
IP="${ATEM_IP:-$(cat "$SAVED" 2>/dev/null)}"
if [ -z "$IP" ]; then
  echo "  The ATEM's IP address: ATEM Setup (USB) → Network, or the ATEM's LCD menu → Settings → Network."
  read -r -p "  ATEM IP (blank = practice mode, no ATEM): " IP </dev/tty
fi
IP="$(printf '%s' "$IP" | tr -d ' ')"
if [ -n "$IP" ]; then
  echo "$IP" > "$SAVED"
  ping -c 1 -t 2 "$IP" >/dev/null 2>&1 && ok "ATEM answers at $IP" || warn "Nothing answers at $IP yet (cable, or the ATEM's address?). The bridge keeps trying."
else
  warn "Practice mode: a pretend ATEM, so you can try the switcher without hardware"
fi

# 3. The station key, shared with the API through apps/video/.env
[ -f "$ENVF" ] || { echo "✗ $ENVF not found: set up Bazzy TV on this Mac first (apps/video/deploy/mac-mini/start.sh)"; exit 1; }
KEY="$(awk -F= '$1=="SWITCHER_STATION_KEY"{print substr($0, index($0,"=")+1)}' "$ENVF" | tail -1)"
if [ -z "$KEY" ]; then
  KEY="$(openssl rand -hex 24)"
  grep -q '^SWITCHER_STATION_KEY=' "$ENVF" && sed -i '' "s/^SWITCHER_STATION_KEY=.*/SWITCHER_STATION_KEY=$KEY/" "$ENVF" || printf 'SWITCHER_STATION_KEY=%s\n' "$KEY" >> "$ENVF"
  grep -q '^SWITCHER_OPERATORS=' "$ENVF" || printf '# Bazzy Black Switcher: who may switch besides admins (comma-separated emails)\nSWITCHER_OPERATORS=\n' >> "$ENVF"
  chmod 600 "$ENVF"
  echo "  Restarting the API with the new switcher key…"
  (cd "$ROOT/apps/video" && docker compose -p bazzy-video up -d --force-recreate api >/dev/null 2>&1) && ok "API restarted" || warn "Restart the API yourself: cd apps/video && docker compose -p bazzy-video up -d --force-recreate api"
  for _ in $(seq 1 30); do curl -s -m 2 http://127.0.0.1:8000/health >/dev/null && break; sleep 2; done
fi
ok "station key in apps/video/.env"

# 4. switcher.bazzy.tv: the Bazzy Live site under the switcher's own name (its front page is the switcher)
SW_HOST="${SWITCHER_HOST:-switcher.bazzy.tv}"
Y=""
for f in "$ROOT/infra/cloudflared/native.yml" "$HOME/Stowage/deploy/cloudflared/native.yml"; do [ -f "$f" ] && { Y="$f"; break; }; done
CF=""
for c in "$HOME/Stowage/apps/live/bin/cloudflared" "$ROOT/apps/live/bin/cloudflared" "$(command -v cloudflared 2>/dev/null)"; do [ -n "$c" ] && [ -x "$c" ] && { CF="$c"; break; }; done
if [ -z "$Y" ] || [ -z "$CF" ]; then
  warn "Tunnel settings not found: $SW_HOST not set up (live.bazzy.tv/switcher still works)"
elif grep -q "hostname: $SW_HOST\$" "$Y"; then
  ok "$SW_HOST already in the tunnel"
elif curl -s -m 5 "http://localhost:8000/api/v1/live/home-rails" | grep -q '"live_state": *"on_air"'; then
  warn "A show is on air: not restarting the tunnel now. Run this again after the show to add $SW_HOST."
else
  cp "$Y" "$Y.before-switcher-$(date +%Y%m%d-%H%M%S)"
  awk -v h="$SW_HOST" '/- service: http_status:404/ {print "  - hostname: " h; print "    service: http://127.0.0.1:3001"} {print}' "$Y" > "$Y.tmp" && mv "$Y.tmp" "$Y"
  "$CF" tunnel route dns --overwrite-dns "$(awk '/^tunnel:/{print $2}' "$Y")" "$SW_HOST" >/dev/null 2>&1 && ok "DNS: $SW_HOST" || warn "couldn't add the DNS record for $SW_HOST"
  launchctl kickstart -k "$DOMAIN/io.bazzy.stack" && ok "$SW_HOST added to the tunnel"
fi

# 5. Run it with launchd: starts at login, restarts if it stops
xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$(xml "$NODE")</string><string>$(xml "$APP/server.js")</string></array>
  <key>WorkingDirectory</key><string>$(xml "$APP")</string>
  <key>EnvironmentVariables</key><dict>
    <key>ATEM_IP</key><string>$(xml "$IP")</string>
    <key>BAZZY_SWITCHER_URL</key><string>ws://127.0.0.1:8000/api/v1/switcher/station</string>
    <key>SWITCHER_STATION_KEY</key><string>$KEY</string>
    <key>STATION_NAME</key><string>${STATION_NAME:-mac-mini}</string>
    <key>STATION_LABEL</key><string>$(xml "${STATION_LABEL:-Mac mini · ATEM}")</string>
    <key>SOURCES_FILE</key><string>$(xml "$DATA/sources.json")</string>
    <key>PORT</key><string>${PORT:-8080}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$(xml "$LOG")</string>
  <key>StandardErrorPath</key><string>$(xml "$LOG")</string>
</dict></plist>
PL
chmod 600 "$PLIST"   # it holds the station key
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null
for _ in 1 2 3 4 5; do launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 || break; sleep 1; done
launchctl bootstrap "$DOMAIN" "$PLIST" 2>/dev/null || launchctl kickstart -k "$DOMAIN/$LABEL"

UP=""
for _ in $(seq 1 15); do
  H="$(curl -s -m 2 http://127.0.0.1:${PORT:-8080}/health)"
  grep -q '"uplink":true' <<<"$H" && { UP=1; break; }
  sleep 1
done
if [ -n "$UP" ]; then
  ok "bridge running and connected to Bazzy, starts at every login"
else
  warn "The bridge isn't connected to Bazzy yet: bash $0 logs"
fi

cat <<EOF

Switch from an iPad or iPhone: https://switcher.bazzy.tv  (or live.bazzy.tv/switcher), signed in as an admin
  iPad/iPhone Safari → Share → Add to Home Screen: it opens full screen like an app.
  More operators: add their Bazzy emails to SWITCHER_OPERATORS in apps/video/.env, then restart the API.
On this Mac's network without internet: http://$(ipconfig getifaddr en0 2>/dev/null || echo "<this Mac>"):${PORT:-8080}
Logs: bash $0 logs     Stop: bash $0 stop     Change the ATEM: ATEM_IP=… bash $0
EOF
