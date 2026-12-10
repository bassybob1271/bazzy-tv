#!/bin/bash
# Put Bazzy Music on https://music.bazzy.tv through the existing bazzy.tv tunnel.
# Run on the Mac mini:
#   curl -fsSL https://raw.githubusercontent.com/bassybob1271/bazzy-tv/main/apps/video/deploy/mac-mini/music-on-bazzy-tv.sh | bash
# Adds one line to the tunnel config (a .bak copy is kept) and one DNS record. Nothing else changes.
export PATH="/usr/local/bin:/opt/homebrew/bin:/Applications/Docker.app/Contents/Resources/bin:$PATH"
DIR="$HOME/.cloudflared"
CFG="$DIR/config-bazzy-tv.yml"
C=/home/bazzy/.cloudflared
IMG=cloudflare/cloudflared:latest
ok() { printf '\033[1;32m✓\033[0m %s\n' "$*"; }
bad() { printf '\033[1;31m✗\033[0m %s\n' "$*"; }

# 1. Bazzy Music must be running on this Mac
if curl -fs -o /dev/null http://127.0.0.1:3003/; then ok "Bazzy Music is running on this Mac (port 3003)"
else bad "Bazzy Music isn't answering on port 3003. Run the auto-update first: bash ~/\"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/auto-update.sh\" now"; exit 1; fi

# 2. Tunnel config: music.bazzy.tv → port 3003
[ -f "$CFG" ] || { bad "Can't find $CFG. Run 'Put Bazzy on bazzy.tv' once first."; exit 1; }
if grep -q 'hostname: music\.bazzy\.tv' "$CFG"; then
  ok "Tunnel already has music.bazzy.tv"
else
  cp "$CFG" "$CFG.bak"
  awk '/- service: http_status:404/ { print "  - hostname: music.bazzy.tv"; print "    service: http://host.docker.internal:3003" } { print }' "$CFG" > "$CFG.new" && mv "$CFG.new" "$CFG"
  grep -q 'hostname: music\.bazzy\.tv' "$CFG" && ok "Tunnel sends music.bazzy.tv to Bazzy Music" || { bad "Couldn't update $CFG"; mv "$CFG.bak" "$CFG"; exit 1; }
fi

# 3. DNS: music.bazzy.tv → this tunnel
TID=$(awk '/^tunnel:/{print $2}' "$CFG")
CERT="cert-bazzy-tv.pem"; [ -f "$DIR/$CERT" ] || CERT="cert.pem"
if docker run --rm -u "$(id -u):$(id -g)" -e HOME=/home/bazzy -v "$DIR:$C" $IMG tunnel --origincert "$C/$CERT" route dns "$TID" music.bazzy.tv 2>&1 | tee /tmp/music-dns.log | grep -qiE 'added|already|exists'; then
  ok "DNS: music.bazzy.tv → tunnel"
else
  bad "DNS record not added (it may already point somewhere else). Details: /tmp/music-dns.log"
  echo "  In the Cloudflare dashboard for bazzy.tv, add a CNAME: music → $TID.cfargotunnel.com (proxied)"
fi

# 4. Restart the tunnel so it reads the new line
docker restart bazzy-tv-tunnel >/dev/null && ok "bazzy.tv tunnel restarted" || { bad "Couldn't restart the tunnel. Is Docker Desktop running?"; exit 1; }

# 5. Check from the outside
sleep 10
for i in 1 2 3 4 5 6 7 8; do
  code=$(curl -s -o /dev/null -w '%{http_code}' https://music.bazzy.tv/)
  [ "$code" = 200 ] && { ok "https://music.bazzy.tv is live"; open https://music.bazzy.tv; exit 0; }
  sleep 5
done
bad "music.bazzy.tv answered $code. DNS can take a few minutes the first time; try the address again shortly. Tunnel logs: docker logs --tail 30 bazzy-tv-tunnel"
