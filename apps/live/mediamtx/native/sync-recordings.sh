#!/bin/bash
# Copy show recordings from this Mac (the streaming Mac) to the Mac that runs the Bazzy API, so it can
# build replays. Only needed when the API runs on another Mac (BAZZY_API_URL in apps/video/.env).
#
#   bash sync-recordings.sh install    copy every 15 seconds from now on (launchd), starts at login
#   bash sync-recordings.sh now        copy once, right now
#   bash sync-recordings.sh status     last lines of the log
#   bash sync-recordings.sh uninstall  stop copying
#
# Where to: BAZZY_RECORDINGS_DEST in apps/video/.env, an rsync-over-ssh target such as
#   BAZZY_RECORDINGS_DEST=greenmini@100.83.192.125:Bazzy\ TV/recordings/
# The other Mac needs Remote Login on (System Settings → General → Sharing) and this Mac's ssh key
# (ssh-copy-id). The replay job waits until the newest file has stopped changing, so copying a few
# seconds behind the live feed is fine. Copies only; never deletes anything on either Mac.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../../../.." && pwd)"
ROOT="$(cd "$REPO/.." && pwd)"
ENVF="$REPO/apps/video/.env"
SRC="$ROOT/recordings/"
LOG="$HOME/Library/Logs/bazzy-sync-recordings.log"
LABEL=tv.bazzy.syncrecordings
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

DEST="$(awk -F= '$1=="BAZZY_RECORDINGS_DEST"{print substr($0, index($0,"=")+1)}' "$ENVF" 2>/dev/null | tail -1)"

case "${1:-now}" in
  install)
    [ -n "$DEST" ] || { echo "✗ Set BAZZY_RECORDINGS_DEST in $ENVF first"; exit 1; }
    mkdir -p "$(dirname "$PLIST")" "$SRC"
    cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$HERE/sync-recordings.sh</string><string>now</string></array>
  <key>StartInterval</key><integer>15</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict></plist>
PL
    launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
    launchctl bootstrap "$DOMAIN" "$PLIST" && echo "✓ Recordings copy to $DEST every 15 seconds. Log: $LOG"
    ;;
  uninstall)
    launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || true; rm -f "$PLIST"
    echo "✓ No longer copying recordings"
    ;;
  status) tail -20 "$LOG" 2>/dev/null || echo "(no log yet)" ;;
  now)
    [ -n "$DEST" ] || { echo "✗ Set BAZZY_RECORDINGS_DEST in $ENVF first"; exit 1; }
    [ -d "$SRC" ] || exit 0
    # -a keeps times (the replay job reads them); no --delete: old recordings stay on both Macs
    rsync -a --partial -e "ssh -o BatchMode=yes -o ConnectTimeout=5" "$SRC" "$DEST" \
      || echo "$(date '+%F %T') copy failed (will retry)"
    ;;
  *) sed -n 2,13p "$0"; exit 1 ;;
esac
