#!/bin/bash
# Bazzy's texts (Twilio). Run on the AI mini, once Twilio has approved the campaign:
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/set-twilio.sh"       set the keys and switch texts on
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/set-twilio.sh" off   switch texts off (keeps the keys)
# Keys are typed hidden and written only to apps/video/.env (never git, never the command line).
export PATH="/usr/local/bin:/opt/homebrew/bin:/Applications/Docker.app/Contents/Resources/bin:$PATH"
cd "$HOME/Bazzy TV/bazzy-tv/apps/video" || { echo "Can't find ~/Bazzy TV/bazzy-tv/apps/video"; exit 1; }
[ -f .env ] || { echo "✗ No .env here."; exit 1; }
clean() { printf '%s' "$1" | LC_ALL=C sed -e $'s/\x1b\[20[01]~//g' | LC_ALL=C tr -d '[:space:][:cntrl:]'; }
fromclip() { [ -n "$1" ] && printf '%s' "$1" || pbpaste 2>/dev/null; }
drain() { while read -r -t 1 _; do :; done; }
# stdin: NAME=value lines to put in .env
save() {
  cp .env ".env.before-twilio-$(date +%Y%m%d-%H%M%S)" && chmod 600 .env.before-twilio-*
  /usr/bin/python3 -c '
import sys, re
want = dict(l.rstrip("\n").split("=", 1) for l in sys.stdin if "=" in l)
lines = open(".env").read().splitlines(); seen = set()
for i, l in enumerate(lines):
    m = re.match(r"\s*([A-Z_]+)\s*=", l)
    if m and m.group(1) in want:
        lines[i] = m.group(1) + "=" + want[m.group(1)]; seen.add(m.group(1))
lines += [k + "=" + v for k, v in want.items() if k not in seen]
open(".env", "w").write("\n".join(lines) + "\n")'
  chmod 600 .env
}
restart() {
  docker compose -p bazzy-video up -d api </dev/null >/dev/null 2>&1 || { echo "✗ The API didn't restart."; exit 1; }
  for i in $(seq 1 60); do curl -sf http://localhost:8000/health >/dev/null && return; sleep 3; done
  echo "✗ The API isn't answering yet."; exit 1
}
if [ "$1" = off ]; then echo "TEXTS_ON=false" | save; restart; echo "✓ Texts are off."; exit 0; fi

echo "In Twilio: copy each value, come back here and press Enter."
read -r -s -p "Account SID (AC…, on the Twilio home page): " AC; echo; AC=$(clean "$(fromclip "$AC")"); drain
[[ "$AC" =~ ^AC[0-9a-f]{32}$ ]] || { echo "✗ That isn't an Account SID (it starts with AC). Run this again."; exit 1; }
read -r -s -p "Auth Token (under the Account SID): " TK; echo; TK=$(clean "$(fromclip "$TK")"); drain
[[ "$TK" =~ ^[0-9a-f]{32}$ ]] || { echo "✗ That isn't an Auth Token (32 letters and numbers). Run this again."; exit 1; }
read -r -s -p "Messaging Service SID (MG…, Messaging → Services → Bazzy): " MG; echo; MG=$(clean "$(fromclip "$MG")"); drain
[[ "$MG" =~ ^MG[0-9a-f]{32}$ ]] || { echo "✗ That isn't a Messaging Service SID (it starts with MG). Run this again."; exit 1; }

# Check them with Twilio, and point replies at Bazzy, before anything is saved.
printf '%s\n%s\n%s\n' "$AC" "$TK" "$MG" | docker compose -p bazzy-video exec -T api python -c '
import sys, httpx
from app.services.texts import hook_url
ac, tk, mg = [l.strip() for l in sys.stdin.readlines()[:3]]
base = f"https://messaging.twilio.com/v1/Services/{mg}"
with httpx.Client(auth=(ac, tk), timeout=20) as c:
    r = c.get(base)
    if r.status_code != 200:
        sys.exit("✗ Twilio did not accept those (code %s). Nothing was saved." % r.status_code)
    if not c.get(base + "/PhoneNumbers").json().get("phone_numbers"):
        sys.exit("✗ The Bazzy messaging service has no phone number yet. Add one in Twilio, then run this again.")
    camps = c.get(base + "/Compliance/Usa2p").json().get("compliance") or []
    state = camps[0].get("campaign_status") if camps else "none"
    if state != "VERIFIED":
        sys.exit("✗ The campaign is not approved yet (Twilio says: %s). Nothing was saved." % state)
    r = c.post(base, data={"InboundRequestUrl": hook_url("incoming"), "InboundMethod": "POST", "UseInboundWebhookOnNumber": "false"})
    if r.status_code != 200:
        sys.exit("✗ Could not point replies at Bazzy (code %s). Nothing was saved." % r.status_code)
print("✓ Twilio accepts the keys, the campaign is approved, and replies now come to Bazzy.")
' || exit 1
printf 'TWILIO_ACCOUNT_SID=%s\nTWILIO_AUTH_TOKEN=%s\nTWILIO_MESSAGING_SERVICE_SID=%s\nTEXTS_ON=true\n' "$AC" "$TK" "$MG" | save
restart
echo "✓ Texts are on. Next: Bazzy Music → Studio → Platform → Texts → \"Text it to me first\"."
