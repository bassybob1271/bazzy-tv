#!/bin/bash
# On the Mac mini: run the Bazzy Black Switcher bridge, so the ATEM cabled to this Mac can be switched
# from live.bazzy.tv/switcher on an iPad or iPhone, from anywhere.
#
#   bash ~/"Bazzy TV/bazzy-tv/apps/live/deploy/switcher-bridge.sh"              set up and start (and at every login)
#   ATEM_IP=192.168.1.240 bash …/switcher-bridge.sh                             same, with the ATEM's address
#   bash …/switcher-bridge.sh status | logs | stop
#   bash …/switcher-bridge.sh phones [status|logs|stop]  Bazzy Black · Phones: band phones (Larix) mixed on
#                                                         this Mac, no ATEM (installs GStreamer + ffmpeg with brew)
#   PHONES_BUS_INPUT=5 bash …/switcher-bridge.sh          Hybrid: the phones become buttons on the ATEM switcher,
#                                                         through this Mac's second screen cabled into ATEM input 5
#                                                         (needs the phones bridge too). PHONES_BUS_INPUT=0 turns it off.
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
PHONES=""
[ "${1:-}" = phones ] && { PHONES=1; shift; }
if [ -n "$PHONES" ]; then
  LABEL=tv.bazzy.switcher.phones; LOG="$HOME/Library/Logs/bazzy-switcher-phones.log"; PORT="${PORT:-8086}"
else
  LABEL=tv.bazzy.switcher; LOG="$HOME/Library/Logs/bazzy-switcher.log"
fi
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"
ok() { printf '  ✓ %s\n' "$1"; }
warn() { printf '  ! %s\n' "$1"; }

case "${1:-}" in
  stop)   launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null; rm -f "$PLIST"; echo "✓ Switcher bridge stopped (and won't start at login)"; exit 0 ;;
  logs)   tail -n 60 "$LOG"; exit 0 ;;
  status) curl -s -m 3 "http://127.0.0.1:${PORT:-8080}/health" && echo || echo "✗ bridge not running"; tail -n 5 "$LOG" 2>/dev/null; exit 0 ;;
esac

echo "▸ Bazzy Black ${PHONES:+· Phones }bridge on $(scutil --get ComputerName 2>/dev/null || hostname)"
mkdir -p "$DATA" "$(dirname "$PLIST")" "$(dirname "$LOG")"

# 1. Node.js
NODE="$(command -v node || true)"
if [ -z "$NODE" ]; then
  command -v brew >/dev/null && brew install node && NODE="$(command -v node)"
  [ -n "$NODE" ] || { echo "✗ Node.js isn't installed: brew install node, then run this again."; exit 1; }
fi
ok "Node $("$NODE" -v)"
(cd "$APP" && npm ci --omit=dev --no-audit --no-fund >/dev/null 2>&1) && ok "bridge packages installed" || { echo "✗ npm ci failed in $APP"; exit 1; }

# 2. The ATEM's address (saved for next time) — or, for Phones, the mixer's tools
if [ -n "$PHONES" ]; then
  IP=""
  command -v brew >/dev/null || { echo "✗ Homebrew is needed: https://brew.sh"; exit 1; }
  for f in gstreamer pygobject3 ffmpeg; do
    brew list --versions "$f" >/dev/null 2>&1 || { echo "  Installing $f (one time, a few minutes)…"; brew install "$f" >/dev/null || { echo "✗ brew install $f failed"; exit 1; }; }
  done
  PY=""
  for c in "$(brew --prefix)/bin/python3" $(ls "$(brew --prefix)"/opt/python@3.*/bin/python3.* 2>/dev/null | grep -v config) /usr/bin/python3; do
    [ -x "$c" ] && "$c" -c "import gi; gi.require_version('Gst','1.0'); from gi.repository import Gst; Gst.init(None)" >/dev/null 2>&1 && { PY="$c"; break; }
  done
  [ -n "$PY" ] || { echo "✗ No Python with GStreamer found (brew reinstall pygobject3 gstreamer)"; exit 1; }
  ok "mixer tools: GStreamer, ffmpeg, $("$PY" --version)"
  ENC="$("$PY" -c "from gi.repository import Gst; Gst.init(None); print(next((n for n in ('vtenc_h264_hw','vtenc_h264','x264enc') if Gst.ElementFactory.find(n)), ''))" 2>/dev/null)"
  [ -n "$ENC" ] && ok "video encoder: $ENC" || { echo "✗ No H.264 encoder in GStreamer"; exit 1; }
fi
SAVED="$DATA/atem-ip"
HYB=""
if [ -z "$PHONES" ]; then
  HYB="${PHONES_BUS_INPUT-$(cat "$DATA/phones-bus-input" 2>/dev/null)}"
  [ "$HYB" = 0 ] && HYB=""
  echo "${HYB:-0}" > "$DATA/phones-bus-input"
  [ -n "$HYB" ] && ok "hybrid: phones show on ATEM input $HYB (this Mac's second screen → that input)"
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

if [ -n "$PHONES" ]; then
  # Where phones send their cameras: this Mac on the Wi-Fi they share (until there's a public stream address)
  HOOK="$(awk -F= '$1=="MEDIAMTX_HOOK_SECRET"{print substr($0, index($0,"=")+1)}' "$ENVF" | tail -1 | tr -d ' "')"
  [ -n "$HOOK" ] || { echo "✗ MEDIAMTX_HOOK_SECRET is empty in $ENVF"; exit 1; }
  if ! grep -q '^PHONE_RTMP_URL=.' "$ENVF"; then
    IF="$(route -n get default 2>/dev/null | awk '/interface:/{print $2}')"
    LAN="$(ipconfig getifaddr "${IF:-en1}" 2>/dev/null)"
    if [ -n "$LAN" ]; then
      grep -q '^PHONE_RTMP_URL=' "$ENVF" && sed -i '' "s#^PHONE_RTMP_URL=.*#PHONE_RTMP_URL=rtmp://$LAN/live#" "$ENVF" || printf 'PHONE_RTMP_URL=rtmp://%s/live\n' "$LAN" >> "$ENVF"
      (cd "$ROOT/apps/video" && docker compose -p bazzy-video up -d --force-recreate api >/dev/null 2>&1)
      for _ in $(seq 1 30); do curl -s -m 2 http://127.0.0.1:8000/health >/dev/null && break; sleep 2; done
      ok "phones send to rtmp://$LAN/live (this Mac on the Wi-Fi)"
    else
      warn "Couldn't find this Mac's Wi-Fi address: set PHONE_RTMP_URL in apps/video/.env"
    fi
  else
    ok "phones send to $(awk -F= '$1=="PHONE_RTMP_URL"{print substr($0, index($0,"=")+1)}' "$ENVF")"
  fi
  # MediaMTX needs the camera slots (not recorded, don't take the show on air): restart it between shows
  if curl -s -m 5 "http://localhost:8000/api/v1/live/home-rails" | grep -q '"live_state": *"on_air"'; then
    warn "A show is on air: restart the stream server after it: bash $ROOT/apps/live/mediamtx/native/start.sh"
  else
    bash "$ROOT/apps/live/mediamtx/native/start.sh" >/dev/null 2>&1 && ok "stream server restarted with phone camera slots" || warn "restart it yourself: bash $ROOT/apps/live/mediamtx/native/start.sh"
  fi
fi

# 4. switcher.bazzy.tv: the Bazzy Live site under the switcher's own name (its front page is the switcher)
SW_HOST="${SWITCHER_HOST:-switcher.bazzy.tv}"
Y=""
for f in "$ROOT/infra/cloudflared/native.yml" "$HOME/Stowage/deploy/cloudflared/native.yml"; do [ -f "$f" ] && { Y="$f"; break; }; done
CF=""
for c in "$HOME/Stowage/apps/live/bin/cloudflared" "$ROOT/apps/live/bin/cloudflared" "$(command -v cloudflared 2>/dev/null)"; do [ -n "$c" ] && [ -x "$c" ] && { CF="$c"; break; }; done
if [ -n "$PHONES" ]; then
  :   # switcher.bazzy.tv is set up with the ATEM bridge
elif [ -z "$Y" ] || [ -z "$CF" ]; then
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
# The API this bridge dials: this Mac, or BAZZY_API_URL from apps/video/.env when the API runs on another Mac
API_URL="$(awk -F= '$1=="BAZZY_API_URL"{print substr($0, index($0,"=")+1)}' "$ENVF" | tail -1 | tr -d ' "')"
API_URL="${API_URL:-http://127.0.0.1:8000}"; API_URL="${API_URL%/}"
SWITCHER_WS="$(printf '%s' "$API_URL" | sed -e 's#^https://#wss://#' -e 's#^http://#ws://#')/api/v1/switcher/station"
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
    <key>BAZZY_SWITCHER_URL</key><string>$(xml "$SWITCHER_WS")</string>
    <key>SWITCHER_STATION_KEY</key><string>$KEY</string>
    <key>STATION_NAME</key><string>${STATION_NAME:-$([ -n "$PHONES" ] && echo phones || echo mac-mini)}</string>
    <key>STATION_LABEL</key><string>$(xml "${STATION_LABEL:-$([ -n "$PHONES" ] && echo "Phones · Bazzy Black" || echo "Mac mini · ATEM")}")</string>
    <key>SOURCES_FILE</key><string>$(xml "$DATA/$([ -n "$PHONES" ] && echo phones-sources.json || echo sources.json)")</string>
    <key>MODE</key><string>$([ -n "$PHONES" ] && echo phones || echo atem)</string>
    <key>PHONES_BUS_INPUT</key><string>${HYB:-0}</string>
    <key>PYTHON</key><string>$(xml "${PY:-python3}")</string>
    <key>MEDIAMTX_HOOK_SECRET</key><string>$(xml "${HOOK:-}")</string>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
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

Switch from an iPad or iPhone: https://switcher.bazzy.tv  (or live.bazzy.tv/switcher), signed in as an admin${PHONES:+
  Phones: pick "Phones · Bazzy Black" at the top, pick the show, then 📱 Phones shows a code for each band phone.}
  iPad/iPhone Safari → Share → Add to Home Screen: it opens full screen like an app.
  More operators: add their Bazzy emails to SWITCHER_OPERATORS in apps/video/.env, then restart the API.
On this Mac's network without internet: http://$(ipconfig getifaddr en0 2>/dev/null || echo "<this Mac>"):${PORT:-8080}
Logs: bash $0 logs     Stop: bash $0 stop     Change the ATEM: ATEM_IP=… bash $0
EOF
