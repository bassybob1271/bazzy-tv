#!/bin/bash
# Turn on outgoing email (split invites, password resets, sign-up links) for Bazzy TV, Bazzy Live and
# the shared accounts. Works with any SMTP service; defaults are for Proton Mail. Run on the Mac mini:
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/set-email.sh"
# The token is typed hidden and written only to apps/video/.env (never to git or the command line).
export PATH="/usr/local/bin:/opt/homebrew/bin:/Applications/Docker.app/Contents/Resources/bin:$PATH"
cd "$HOME/Bazzy TV/bazzy-tv/apps/video" || { echo "Can't find ~/Bazzy TV/bazzy-tv/apps/video"; exit 1; }
[ -f .env ] || { echo "✗ No .env here. Run Start Bazzy TV once first."; exit 1; }

read -r -p "SMTP server (Enter for Proton: smtp.protonmail.ch): " HOST; HOST="${HOST:-smtp.protonmail.ch}"
[[ "$HOST" =~ ^[A-Za-z0-9.-]+$ ]] || { echo "✗ \"$HOST\" isn't a server name. Run this again and just press Enter at that question."; exit 1; }
read -r -p "Port (Enter for 587): " PORT; PORT="${PORT:-587}"
read -r -p "Sending address (Enter for noreply@bazzy.tv): " USER; USER="${USER:-noreply@bazzy.tv}"
read -r -s -p "SMTP token / password (hidden): " PW; echo
# Drop whitespace and the invisible "bracketed paste" markers some terminals wrap around pasted text.
PW="$(printf '%s' "$PW" | LC_ALL=C sed -e $'s/\x1b\[20[01]~//g' | LC_ALL=C tr -d '[:space:][:cntrl:]')"
[ -n "$PW" ] || { echo "✗ No token entered."; exit 1; }
echo "  (got a ${#PW}-character token)"
# A pasted token often brings its own Enter: drop any extra keypresses before the next question.
while read -r -t 1 _; do :; done
read -r -p "Name people see (Enter for Bazzy TV): " NAME; NAME="${NAME:-Bazzy TV}"

cp .env ".env.before-email-$(date +%Y%m%d-%H%M%S)"
printf '%s\n%s\n%s\n%s\n%s\n' "$HOST" "$PORT" "$USER" "$PW" "$NAME" | /usr/bin/python3 -c '
import sys, re
host, port, user, pw, name = [l.rstrip("\n") for l in sys.stdin.readlines()[:5]]
# Single quotes: Docker reads the token exactly as typed (tokens can hold " & ~ and other symbols).
q = lambda v: chr(39) + v + chr(39) if chr(39) not in v else v
want = {"SMTP_HOST": host, "SMTP_PORT": port, "SMTP_USER": user, "SMTP_PASSWORD": q(pw), "EMAIL_FROM": f"{name} <{user}>"}
lines = open(".env").read().splitlines()
seen = set()
for i, l in enumerate(lines):
    m = re.match(r"\s*([A-Z_]+)\s*=", l)
    if m and m.group(1) in want:
        k = m.group(1); lines[i] = f"{k}={want[k]}"; seen.add(k)
lines += [f"{k}={v}" for k, v in want.items() if k not in seen]
open(".env", "w").write("\n".join(lines) + "\n")
'
chmod 600 .env
echo "… restarting the API and workers with the new settings"
docker compose -p bazzy-video up -d --force-recreate api worker beat </dev/null >/dev/null 2>&1 || docker compose -p bazzy-video up -d --force-recreate api </dev/null
sleep 5

while read -r -t 1 _; do :; done
read -r -p "Send a test email to (your address, or Enter to skip): " TO
[ -n "$TO" ] || { echo "Skipped the test. Settings are saved. To test later, run this again."; exit 0; }
printf '%s\n' "$TO" | docker compose -p bazzy-video exec -T api python -c '
import sys, smtplib
from email.message import EmailMessage
from app.core.config import settings as s
to = sys.stdin.readline().strip()
m = EmailMessage(); m["From"] = s.EMAIL_FROM; m["To"] = to; m["Subject"] = "Bazzy TV email is working"
m.set_content("This test came from the Mac mini. Split invites and password resets will now be emailed.")
try:
    with smtplib.SMTP(s.SMTP_HOST, s.SMTP_PORT, timeout=20) as c:
        c.starttls(); c.login(s.SMTP_USER, s.SMTP_PASSWORD); c.send_message(m)
    print(f"✓ Sent to {to}. Check the inbox (and spam, the first time).")
except smtplib.SMTPAuthenticationError:
    print("✗ The server refused the address or token. Make a new token for that address in Proton and run this again.")
except Exception as e:
    print(f"✗ Could not send: {type(e).__name__}: {e}")
'
