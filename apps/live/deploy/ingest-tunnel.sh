#!/bin/bash
# On the Mac mini: let studio Macs anywhere stream into Bazzy Live through the Cloudflare tunnel,
# with no router ports opened. Adds ingest.bazzy.tv (TCP → this Mac's MediaMTX on 1935) to the tunnel.
#   bash ~/"Bazzy TV/bazzy-tv/apps/live/deploy/ingest-tunnel.sh"
# A studio Mac then runs apps/live/deploy/studio-relay.sh: the ATEM streams to that Mac, which passes
# it through the tunnel to this one. Stream keys still decide who may publish.
export PATH="/usr/local/bin:/opt/homebrew/bin:/Applications/Docker.app/Contents/Resources/bin:$PATH"
set -u
HOST="${INGEST_HOST:-ingest.bazzy.tv}"
ROOT="$HOME/Bazzy TV/bazzy-tv"
APP="$ROOT/apps/video"
Y=""
for f in "$ROOT/infra/cloudflared/native.yml" "$HOME/Stowage/deploy/cloudflared/native.yml"; do [ -f "$f" ] && { Y="$f"; break; }; done
[ -n "$Y" ] || { echo "✗ Can't find the tunnel settings (native.yml). Run BazzyBox's setup first."; exit 1; }
CF=""
for c in "$HOME/Stowage/apps/live/bin/cloudflared" "$ROOT/apps/live/bin/cloudflared" "$(command -v cloudflared 2>/dev/null)"; do [ -n "$c" ] && [ -x "$c" ] && { CF="$c"; break; }; done
[ -n "$CF" ] || { echo "✗ cloudflared not found"; exit 1; }

echo "▸ Tunnel: $HOST → this Mac's stream input (tcp 1935)"
if grep -q "hostname: $HOST\$" "$Y"; then
  echo "  ✓ already in $(basename "$Y")"
else
  cp "$Y" "$Y.before-ingest-$(date +%Y%m%d-%H%M%S)"
  awk -v h="$HOST" '/- service: http_status:404/ {print "  - hostname: " h; print "    service: tcp://127.0.0.1:1935"} {print}' "$Y" > "$Y.tmp" && mv "$Y.tmp" "$Y"
  echo "  ✓ added to $(basename "$Y")"
fi
"$CF" tunnel route dns --overwrite-dns "$(awk '/^tunnel:/{print $2}' "$Y")" "$HOST" && echo "  ✓ DNS: $HOST" || echo "  ! couldn't add the DNS record for $HOST"
launchctl kickstart -k "gui/$(id -u)/io.bazzy.stack" && echo "  ✓ tunnel restarted"

# What the Live dashboard hands out: the studio ATEM's address, and OBS on the studio Mac itself.
if [ -f "$APP/.env" ]; then
  cd "$APP" || exit 1
  cp .env ".env.before-ingest-$(date +%Y%m%d-%H%M%S)"
  MAIN="${STUDIO_ATEM_URL:-rtmp://192.168.77.1/live}" ALT="${STUDIO_OBS_URL:-rtmp://127.0.0.1/live}" /usr/bin/python3 - <<'PY'
import os
want = {"INGEST_RTMP_URL": os.environ["MAIN"], "INGEST_RTMP_ALT_URLS": os.environ["ALT"]}
out, seen = [], set()
for l in open(".env").read().splitlines():
    k = l.split("=", 1)[0].strip()
    if k in want:
        out.append(f"{k}={want[k]}"); seen.add(k)
    else:
        out.append(l)
out += [f"{k}={v}" for k, v in want.items() if k not in seen]
open(".env", "w").write("\n".join(out) + "\n")
PY
  chmod 600 .env
  echo "  ✓ dashboard: ATEM server ${STUDIO_ATEM_URL:-rtmp://192.168.77.1/live} · OBS on the studio Mac ${STUDIO_OBS_URL:-rtmp://127.0.0.1/live}"
fi

# New stream-input rules (tools on this Mac now prove themselves), so restart the input and the reel.
bash "$ROOT/apps/live/mediamtx/native/start.sh" install >/dev/null 2>&1 && echo "  ✓ stream input restarted" || echo "  ! restart the stream input: bash apps/live/mediamtx/native/start.sh install"
[ -f "$HOME/Library/LaunchAgents/tv.bazzy.reel.plist" ] && bash "$ROOT/apps/live/mediamtx/native/reel.sh" install >/dev/null 2>&1 && echo "  ✓ replay reel restarted"
cd "$APP" && docker compose -p bazzy-video up -d --build api live-web </dev/null >/dev/null 2>&1 && echo "  ✓ API and Live site rebuilt" || echo "  ! rebuild: docker compose -p bazzy-video up -d --build api live-web"
echo
echo "Done. On the studio Mac run: bash studio-relay.sh"
