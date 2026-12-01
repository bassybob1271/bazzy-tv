#!/bin/bash
# On a studio Mac (e.g. NEVE-7807 at Greenhouse): stream to Bazzy Live from anywhere, the same way the
# ATEM does at the Mac mini. The ATEM streams to this Mac over its cable; this Mac passes the stream
# through the Cloudflare tunnel to the mini at home (no router ports opened, at either end).
#   bash studio-relay.sh            set up and start (and start at every login)
#   bash studio-relay.sh stop       stop relaying
#
#   ATEM ──cable──▶ this Mac 192.168.77.1:1935 ──Cloudflare tunnel──▶ Mac mini ──▶ live.bazzy.tv
#
# The cable link gets fixed addresses: this Mac 192.168.77.1, the ATEM 192.168.77.2 (mask 255.255.255.0,
# gateway 192.168.77.1). OBS on this Mac streams to rtmp://127.0.0.1/live.
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
set -u
HOST="${INGEST_HOST:-ingest.bazzy.tv}"
MAC_IP="${STUDIO_MAC_IP:-192.168.77.1}"
ATEM_IP="${STUDIO_ATEM_IP:-192.168.77.2}"
LABEL=tv.bazzy.studio-relay
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/bazzy-studio-relay.log"
DOMAIN="gui/$(id -u)"
ok() { printf '  ✓ %s\n' "$1"; }
warn() { printf '  ! %s\n' "$1"; }

if [ "${1:-}" = stop ]; then
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null; rm -f "$PLIST"; echo "✓ Studio relay stopped (and won't start at login)"; exit 0
fi

CF=""
for c in "$HOME/Stowage/apps/live/bin/cloudflared" "$(command -v cloudflared 2>/dev/null)"; do [ -n "$c" ] && [ -x "$c" ] && { CF="$c"; break; }; done
if [ -z "$CF" ]; then
  if command -v brew >/dev/null; then brew install cloudflared && CF=$(command -v cloudflared); fi
  [ -n "$CF" ] || { echo "✗ cloudflared isn't installed: brew install cloudflared, then run this again."; exit 1; }
fi
echo "▸ Relay: this Mac :1935 → $HOST (the Mac mini)"

# 1. The ATEM's cable: give this Mac a fixed address on it.
SVC=$(networksetup -listallnetworkservices 2>/dev/null | grep -i "atem" | head -1)
if [ -n "$SVC" ]; then
  CUR=$(networksetup -getinfo "$SVC" 2>/dev/null | awk -F': ' '/^IP address:/ {print $2; exit}')
  if [ "$CUR" = "$MAC_IP" ]; then
    ok "\"$SVC\" is $MAC_IP"
  else
    echo "  Setting \"$SVC\" to $MAC_IP (macOS asks for your password)"
    sudo networksetup -setmanual "$SVC" "$MAC_IP" 255.255.255.0 && ok "\"$SVC\" is now $MAC_IP" || warn "Couldn't set it: System Settings → Network → $SVC → Details → TCP/IP → Manually, $MAC_IP, mask 255.255.255.0"
  fi
else
  warn "No ATEM network connection found. Plug in the ATEM's Ethernet cable, then run this again (OBS still works without it)."
fi

# 2. The relay itself, kept running by launchd.
mkdir -p "$(dirname "$PLIST")" "$(dirname "$LOG")"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>
    <string>$CF</string><string>access</string><string>tcp</string>
    <string>--hostname</string><string>$HOST</string>
    <string>--url</string><string>0.0.0.0:1935</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict></plist>
PL
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null
for _ in 1 2 3 4 5; do launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 || break; sleep 1; done
launchctl bootstrap "$DOMAIN" "$PLIST" 2>/dev/null || launchctl kickstart -k "$DOMAIN/$LABEL"
for _ in 1 2 3 4 5 6 7 8 9 10; do nc -z -G 1 127.0.0.1 1935 2>/dev/null && break; sleep 1; done
nc -z -G 1 127.0.0.1 1935 2>/dev/null && ok "Relay running, and it starts at every login" || { echo "✗ The relay didn't start: tail $LOG"; exit 1; }
if /usr/libexec/ApplicationFirewall/socketfilterfw --getglobalstate 2>/dev/null | grep -q enabled; then
  warn "The macOS firewall is on: if the ATEM can't connect, allow \"cloudflared\" in System Settings → Network → Firewall → Options."
fi

# 3. OBS profile and the ATEM streaming file, pointed at this Mac.
HERE="$(cd "$(dirname "$0")" && pwd)"
if [ -f "$HERE/golive-setup.sh" ]; then
  ATEM_SERVER_IP="$MAC_IP" bash "$HERE/golive-setup.sh" 127.0.0.1 | sed -n '/OBS\|ATEM\|Quit/p'
fi

cat <<EOF

On the ATEM (ATEM Setup → Network, or the ATEM's own menu):
  IP $ATEM_IP · mask 255.255.255.0 · gateway $MAC_IP   (DHCP off)
In ATEM Software Control → Output → Live Stream: Platform Bazzy Live (load BazzyLive-Streaming.xml from the
Desktop), server rtmp://$MAC_IP/live, then paste the key from live.bazzy.tv → Artist dashboard → ● Go live now.
Press ON AIR. OBS on this Mac: Profile → Bazzy Live, paste the key, Start Streaming.
Log: $LOG    Stop: bash studio-relay.sh stop
EOF
