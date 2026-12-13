#!/bin/bash
# Turn the streaming jobs OFF on the Bazzy AI mini. They belong on the old mini upstairs by the ATEM.
#
# The AI mini was cloned from the old mini, so it also started the streaming jobs at login:
# io.bazzy.stack (the second tunnel: ingest.bazzy.tv, switcher.bazzy.tv, live/box.bazzy.io, plus BazzyBox),
# the switcher bridge, the phones mixer, ingest (MediaMTX) and the replay reel. With both minis running
# them, Cloudflare splits ingest and switcher traffic between the two Macs.
#
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/ai-mini-streaming-off.sh"        # turn them off
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/ai-mini-streaming-off.sh" status # what's running
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/ai-mini-streaming-off.sh" undo   # turn them back on
#
# Leaves alone: the Bazzy TV containers, BazzyAI (tv.bazzy.ai-tunnel, tv.bazzy.webui), auto-update, db backup.
set -u
ROOT="$HOME/Bazzy TV/bazzy-tv"
AGENTS="$HOME/Library/LaunchAgents"
PARK="$AGENTS/off-on-ai-mini"
DOMAIN="gui/$(id -u)"
JOBS="io.bazzy.stack tv.bazzy.switcher tv.bazzy.switcher.phones tv.bazzy.ingest tv.bazzy.reel"

host=$(scutil --get LocalHostName 2>/dev/null || hostname -s)
case "$host" in
  *bazzy-ai*|*Bazzy-AI*) ;;
  *) echo "✋ This is '$host', not the Bazzy AI mini. The old mini keeps its streaming jobs; nothing changed."; exit 1 ;;
esac

status() {
  echo "Streaming jobs on $host:"
  for j in $JOBS; do
    if launchctl list | awk '{print $3}' | grep -qx "$j"; then echo "  ● running   $j"
    elif [ -f "$PARK/$j.plist" ]; then echo "  ○ off       $j"
    else echo "  ○ not set up $j"; fi
  done
  echo "Tunnel connectors here:"
  pgrep -fl cloudflared | sed 's/^/  /' || echo "  (none)"
  docker ps --format '{{.Names}}' | grep -qx bazzy-tv-tunnel && echo "  bazzy-tv-tunnel container running" || true
}

case "${1:-off}" in
  status) status; exit 0 ;;
  undo)
    for j in $JOBS; do
      if [ -f "$PARK/$j.plist" ]; then
        mv "$PARK/$j.plist" "$AGENTS/" && launchctl bootstrap "$DOMAIN" "$AGENTS/$j.plist" 2>/dev/null
        echo "  ↺ $j back on"
      fi
    done
    status; exit 0 ;;
  off) ;;
  *) echo "Usage: bash ai-mini-streaming-off.sh [off|status|undo]"; exit 1 ;;
esac

mkdir -p "$PARK"
for j in $JOBS; do
  if [ -f "$AGENTS/$j.plist" ]; then
    launchctl bootout "$DOMAIN/$j" 2>/dev/null
    mv "$AGENTS/$j.plist" "$PARK/"          # kept, not deleted: 'undo' puts it back
    echo "  ✓ $j off (won't start at login)"
  else
    launchctl bootout "$DOMAIN/$j" 2>/dev/null && echo "  ✓ $j stopped"
  fi
done

# Anything those jobs left running: the second tunnel's connector, the reel's ffmpeg, MediaMTX.
pkill -f "cloudflared.*native.yml" 2>/dev/null && echo "  ✓ second-tunnel connector stopped"
pkill -f "mediamtx" 2>/dev/null && echo "  ✓ MediaMTX stopped"
sleep 2
echo
status
echo
echo "The old mini now handles ingest.bazzy.tv, switcher.bazzy.tv and live/box.bazzy.io on its own."
echo "To put them back here: bash \"$0\" undo"
