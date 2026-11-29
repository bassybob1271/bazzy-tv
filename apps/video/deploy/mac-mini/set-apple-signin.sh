#!/bin/bash
# Turn on "Continue with Apple" for the one Bazzy TV login (Bazzy TV, Bazzy Live, BazzyBox).
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/set-apple-signin.sh"
# Asks for the Services ID, Team ID, Key ID and the downloaded .p8 key file, saves them in Bazzy TV's
# .env (never in git), and restarts the API. Prints no secrets. Backs up .env first.
export PATH="/usr/local/bin:/opt/homebrew/bin:/Applications/Docker.app/Contents/Resources/bin:$PATH"
cd "$HOME/Bazzy TV/bazzy-tv/apps/video" || { echo "Can't find ~/Bazzy TV/bazzy-tv/apps/video"; exit 1; }
[ -f .env ] || { echo "✗ No .env here. Run Start Bazzy TV once first."; exit 1; }

echo "In Apple's Services ID settings use:"
echo "  Domain:     video.bazzy.tv"
echo "  Return URL: https://video.bazzy.tv/api/v1/auth/oauth/apple/callback"
echo
read -r -p "Services ID (Identifier, e.g. tv.bazzy.signin): " CID
read -r -p "Team ID (10 characters, top right in your Apple Developer account): " TEAM
read -r -p "Key ID (10 characters, on the Sign in with Apple key): " KID
read -r -p "The .p8 key file (drag it into this window, then press Enter): " P8
P8="${P8%\"}"; P8="${P8#\"}"; P8="${P8%\'}"; P8="${P8#\'}"; P8="${P8%" "}"; P8="${P8//\\ / }"

[[ "$CID" =~ ^[A-Za-z0-9.-]+$ ]] || { echo "✗ The Services ID looks wrong (letters, digits, dots, like tv.bazzy.signin)."; exit 1; }
[[ "$TEAM" =~ ^[A-Z0-9]{10}$ ]] || { echo "✗ The Team ID should be 10 capital letters and digits."; exit 1; }
[[ "$KID" =~ ^[A-Z0-9]{10}$ ]] || { echo "✗ The Key ID should be 10 capital letters and digits."; exit 1; }
[ -f "$P8" ] || { echo "✗ Can't find that file: $P8"; exit 1; }
grep -q "BEGIN PRIVATE KEY" "$P8" || { echo "✗ That file isn't a .p8 key (it should start with BEGIN PRIVATE KEY)."; exit 1; }

cp .env ".env.before-apple-$(date +%Y%m%d-%H%M%S)"
printf '%s\n%s\n%s\n%s\n' "$CID" "$TEAM" "$KID" "$P8" | /usr/bin/python3 -c '
import sys, re
cid, team, kid, p8 = [l.rstrip("\n") for l in sys.stdin.readlines()[:4]]
key = open(p8).read().strip().replace("\r", "").replace("\n", "\\n")   # one line; the API turns \n back into newlines
want = {"APPLE_CLIENT_ID": cid, "APPLE_TEAM_ID": team, "APPLE_KEY_ID": kid, "APPLE_PRIVATE_KEY": chr(39) + key + chr(39)}
lines = open(".env").read().splitlines(); seen = set()
for i, l in enumerate(lines):
    m = re.match(r"\s*([A-Z_]+)\s*=", l)
    if m and m.group(1) in want:
        lines[i] = f"{m.group(1)}={want[m.group(1)]}"; seen.add(m.group(1))
lines += [f"{k}={v}" for k, v in want.items() if k not in seen]
if not any(l.startswith("PUBLIC_URL=https://video.bazzy.tv") for l in lines):
    lines = [l for l in lines if not l.startswith("PUBLIC_URL=")] + ["PUBLIC_URL=https://video.bazzy.tv"]
open(".env", "w").write("\n".join(lines) + "\n")
'
chmod 600 .env
echo "✓ Saved. Restarting the Bazzy TV API…"
docker compose -p bazzy-video up -d --force-recreate api </dev/null >/dev/null 2>&1 || { echo "✗ Couldn't restart the API. Is Docker Desktop running?"; exit 1; }
for i in $(seq 1 45); do curl -sf http://localhost:8000/health >/dev/null && break; sleep 2; done
if docker compose -p bazzy-video exec -T api python -c 'from app.api.routes.social import apple_client_secret; apple_client_secret(); print("ok")' </dev/null 2>/dev/null | grep -q ok \
   && curl -sf http://localhost:8000/api/v1/auth/providers | grep -q '"apple": *true'; then
  echo "✓ Continue with Apple is on. Try it: https://video.bazzy.tv/auth/login"
  echo "  You can delete the .p8 file from Downloads now; it's saved on this Mac."
else
  echo "✗ Saved, but the API can't sign with that key yet. Send this to Claude: docker compose -p bazzy-video logs --tail 30 api"
fi
