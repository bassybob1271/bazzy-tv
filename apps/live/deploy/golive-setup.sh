#!/bin/bash
# Get a studio Mac ready to go live on Bazzy Live. Run it on every Mac that streams:
#   bash golive-setup.sh                      (finds the Mac mini by its name)
#   bash golive-setup.sh 192.168.1.20         (or give the mini's address yourself)
#
# On the Mac mini (the one that receives the stream): sets the stream server address that the
# Live dashboard hands out (its studio IP for the ATEM, its .local name for other Macs) and restarts the API.
# On every Mac with OBS: adds an OBS profile "Bazzy Live" with the server and good settings
# (Apple hardware encoder, 1080p30, 5,000 kbps, keyframe every 2 s, AAC 320 kbps, ATEM 256 kbps).
# On every Mac with ATEM Software Control: writes "Bazzy Live" ATEM streaming file to the Desktop, pointing
# the ATEM at the mini by IP (the ATEM can't use .local names): ATEM → Mac mini → live.bazzy.tv, same as the mini.
# Each show has its own stream key: paste it in OBS → Settings → Stream when you go live.
export PATH="/usr/local/bin:/opt/homebrew/bin:/Applications/Docker.app/Contents/Resources/bin:$PATH"
set -u
ok() { printf '  ✓ %s\n' "$1"; }
warn() { printf '  ! %s\n' "$1"; }

ME=$(scutil --get LocalHostName 2>/dev/null || hostname -s)
MY_IP=""
for i in en0 en1 en2 en3 en4 en5 en6 en7 en8; do MY_IP=$(ipconfig getifaddr "$i" 2>/dev/null) && [ -n "$MY_IP" ] && break; done
echo "▸ This Mac: $ME (${MY_IP:-no network address})"

# ── Is this the Mac that receives streams (MediaMTX listening on 1935)? ──
INGEST_HERE=0
lsof -nP -a -c mediamtx -iTCP:1935 -sTCP:LISTEN >/dev/null 2>&1 && INGEST_HERE=1
APP="$HOME/Bazzy TV/bazzy-tv/apps/video"

if [ "$INGEST_HERE" = 1 ]; then
  echo "▸ This Mac receives the streams (Bazzy Live ingest is running here)"
  [ -n "$MY_IP" ] || { echo "✗ No network address: plug in the studio network and run this again."; exit 1; }
  MINI="$MY_IP"
  if [ -f "$APP/.env" ]; then
    cd "$APP" || exit 1
    cp .env ".env.before-golive-$(date +%Y%m%d-%H%M%S)"
    MAIN="rtmp://$MY_IP/live" ALT="rtmp://$ME.local/live" /usr/bin/python3 - <<'PY'
import os
want = {"INGEST_RTMP_URL": os.environ["MAIN"], "INGEST_RTMP_ALT_URLS": os.environ["ALT"]}
lines = open(".env").read().splitlines()
out, seen = [], set()
for l in lines:
    k = l.split("=", 1)[0].strip()
    if k in want:
        out.append(f"{k}={want[k]}"); seen.add(k)
    else:
        out.append(l)
out += [f"{k}={v}" for k, v in want.items() if k not in seen]
open(".env", "w").write("\n".join(out) + "\n")
PY
    chmod 600 .env
    ok "Dashboard server: rtmp://$MY_IP/live (ATEM)   ·   rtmp://$ME.local/live (other Macs)"
    docker compose -p bazzy-video up -d --force-recreate api </dev/null >/dev/null 2>&1 && ok "API restarted with the new address" || warn "Couldn't restart the API: run Start Bazzy TV"
  else
    warn "No $APP/.env: the dashboard address wasn't changed"
  fi
  if /usr/libexec/ApplicationFirewall/socketfilterfw --getglobalstate 2>/dev/null | grep -q enabled; then
    warn "The macOS firewall is on. If OBS on another Mac can't connect, allow \"mediamtx\" in System Settings → Network → Firewall → Options."
  fi
  warn "Give this Mac a fixed address: in your router, reserve $MY_IP for it (DHCP reservation), or the ATEM loses it after a restart."
else
  MINI="${1:-Greens-Mac-mini-9.local}"
  echo "▸ Looking for the Mac mini at $MINI"
  if nc -z -G 3 "$MINI" 1935 2>/dev/null; then
    ok "The Mac mini answers: this Mac can stream to Bazzy Live"
  else
    echo "✗ Can't reach $MINI on port 1935. Is this Mac on the studio network? You can also run:"
    echo "    bash golive-setup.sh <the mini's address>"
    exit 1
  fi
fi
SERVER="rtmp://$MINI/live"
# The ATEM needs the mini's number address, not its .local name.
MINI_IP="${ATEM_SERVER_IP:-$MINI}"
if [ -z "${ATEM_SERVER_IP:-}" ] && ! [[ "$MINI" =~ ^[0-9.]+$ ]]; then
  MINI_IP=$(dscacheutil -q host -a name "$MINI" 2>/dev/null | awk '/^ip_address:/ {print $2; exit}')
  [ -n "$MINI_IP" ] || MINI_IP=$(ping -c1 -t2 "$MINI" 2>/dev/null | sed -n 's/^PING [^(]*(\([0-9.]*\)).*/\1/p')
fi

# ── ATEM: the same Bazzy Live platform as the mini ──
if [ -d "/Applications/Blackmagic ATEM Switchers" ] || ls /Applications | grep -qi "ATEM"; then
  if [ -n "$MINI_IP" ]; then
    X="$HOME/Desktop/BazzyLive-Streaming.xml"
    prof() { printf '        <profile>\n          <name>%s</name>\n' "$1"
      printf '          <config resolution="1080p" fps="60">\n            <bitrate>%s</bitrate>\n            <audio-bitrate>256000</audio-bitrate>\n            <keyframe-interval>2</keyframe-interval>\n          </config>\n' "$2"
      printf '          <config resolution="1080p" fps="30">\n            <bitrate>%s</bitrate>\n            <audio-bitrate>256000</audio-bitrate>\n            <keyframe-interval>2</keyframe-interval>\n          </config>\n        </profile>\n' "$3"; }
    { printf '<?xml version="1.0" encoding="UTF-8"?>\n<streaming>\n  <service>\n    <name>Bazzy Live</name>\n    <servers>\n      <server>\n        <name>Studio</name>\n        <url>rtmp://%s/live</url>\n      </server>\n    </servers>\n    <profiles>\n' "$MINI_IP"
      prof "Streaming High" 9000000 6000000; prof "Streaming Medium" 6000000 4500000; prof "Streaming Low" 4500000 3000000
      printf '    </profiles>\n  </service>\n</streaming>\n'; } > "$X"
    ok "ATEM streaming file on the Desktop (server rtmp://$MINI_IP/live)"
    echo "    ATEM Software Control → Output → Live Stream → Platform: load BazzyLive-Streaming.xml → Bazzy Live."
  else
    warn "Couldn't find the mini's IP address for the ATEM file. Run: bash golive-setup.sh <the mini's IP>"
  fi
fi

# ── OBS profile ──
OBS_APP="/Applications/OBS.app"
if [ ! -d "$OBS_APP" ]; then
  warn "OBS isn't installed. Get it from obsproject.com (or: brew install --cask obs), then run this again."
  exit 0
fi
if pgrep -xq OBS || pgrep -fq "OBS.app/Contents/MacOS"; then
  echo "✗ Quit OBS first (it rewrites its settings when it closes), then run this again."; exit 1
fi
CFG="$HOME/Library/Application Support/obs-studio"
P="$CFG/basic/profiles/Bazzy_Live"
[ -d "$P" ] && cp -R "$P" "$P.before-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$P"
cat > "$P/basic.ini" <<INI
[General]
Name=Bazzy Live

[Output]
Mode=Advanced

[AdvOut]
Encoder=com.apple.videotoolbox.videoencoder.ave.avc
Track1Bitrate=320
ApplyServiceSettings=false

[Video]
BaseCX=1920
BaseCY=1080
OutputCX=1920
OutputCY=1080
FPSType=0
FPSCommon=30

[Audio]
SampleRate=48000
INI
cat > "$P/streamEncoder.json" <<'JSON'
{"bitrate": 5000, "rate_control": "CBR", "keyint_sec": 2, "profile": "high"}
JSON
# The key changes per show: OBS asks for it in Settings → Stream.
cat > "$P/service.json" <<JSON
{"type": "rtmp_custom", "settings": {"server": "$SERVER", "key": "", "use_auth": false, "bwtest": false}}
JSON
ok "OBS profile \"Bazzy Live\" (server $SERVER)"

echo
echo "To go live:"
echo "  1. live.bazzy.tv → Artist dashboard → ● Go live now"
echo "  2. Copy the stream key it shows"
echo "  3. OBS → Profile → Bazzy Live, then Settings → Stream → paste the key"
echo "  4. Start Streaming. You're LIVE NOW on live.bazzy.tv within a few seconds."
