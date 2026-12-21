#!/bin/bash
# Keeps a streaming Mac's copy of bazzy-tv (the green mini; NEVE-7807 too) in step with GitHub, both ways:
#
#   - Nothing lives only on this Mac: work committed here that GitHub doesn't have (on any branch) is pushed up
#     to its own branch, so a fix merged on GitHub can't miss it and nothing is lost if the Mac dies.
#   - This Mac follows main: merges to main arrive within about 5 minutes, and the replay reel restarts when
#     reel.sh changed. The ingest, relay and switcher bridge pick up changes at their next restart (never mid-show).
#
#   bash apps/live/deploy/streaming-mac-sync.sh install    # once: checks every 5 minutes, and at login
#   bash apps/live/deploy/streaming-mac-sync.sh now        # check right now
#   bash apps/live/deploy/streaming-mac-sync.sh status     # on/off, where this copy stands, last log lines
#   bash apps/live/deploy/streaming-mac-sync.sh uninstall  # stop
#
# Never touches .env files, recordings or anything git ignores. Edits that aren't committed are left alone and
# logged (commit them, or `git stash`), and this copy stays where it is until they're dealt with.
set -uo pipefail

LABEL="tv.bazzy.repo-sync"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/bazzy-repo-sync.log"
SCRIPT="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
HOST="$(scutil --get LocalHostName 2>/dev/null || hostname -s)"
HOST_SLUG="$(printf '%s' "$HOST" | tr 'A-Z' 'a-z' | tr -c 'a-z0-9-' '-' | sed 's/-*$//')"

mkdir -p "$(dirname "$LOG")"
log() { printf '%s  %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" | tee -a "$LOG"; }

install() {
  mkdir -p "$(dirname "$PLIST")"
  cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$SCRIPT</string><string>check</string></array>
  <key>StartInterval</key><integer>300</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>/dev/null</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict></plist>
PL
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  log "installed: syncing $ROOT with GitHub every 5 minutes"
  echo "✓ Repo sync is on: local work goes up to GitHub, and merges to main arrive here within about 5 minutes."
}

uninstall() {
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  log "uninstalled"
  echo "✓ Repo sync is off."
}

status() {
  if launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; then echo "Repo sync: ON"; else echo "Repo sync: OFF"; fi
  echo "Branch:  $(git -C "$ROOT" rev-parse --abbrev-ref HEAD)"
  echo "Commit:  $(git -C "$ROOT" log -1 --format='%h %s (%cr)')"
  local dirty; dirty=$(git -C "$ROOT" status --porcelain --untracked-files=no | wc -l | tr -d ' ')
  [ "$dirty" != 0 ] && echo "Uncommitted edits: $dirty file(s) (run git status)"
  echo "--- last log lines ---"
  tail -n 12 "$LOG" 2>/dev/null || echo "(no log yet)"
}

# Every local branch with commits GitHub doesn't have goes up. main's own extra commits go to a branch of their
# own (never straight onto GitHub's main), for a person to merge.
save_local_work() {
  local b ahead
  for b in $(git for-each-ref --format='%(refname:short)' refs/heads/); do
    if git rev-parse --verify --quiet "origin/$b" >/dev/null; then
      ahead=$(git rev-list --count "origin/$b..$b")
    else
      ahead=$(git rev-list --count "$b" --not --remotes=origin)
    fi
    [ "$ahead" -gt 0 ] || continue
    if [ "$b" = main ]; then
      # Already saved on an earlier pass?
      git branch -r --contains main | grep -q "origin/from-$HOST_SLUG-" && continue
      local rescue="from-$HOST_SLUG-$(date +%Y%m%d-%H%M)"
      git push --quiet origin "main:refs/heads/$rescue" 2>>"$LOG" \
        && log "saved $ahead commit(s) made on main here to GitHub branch $rescue: merge it there (a pull request), then this Mac catches up" \
        || log "couldn't push this Mac's own commits on main; will try again"
    else
      git push --quiet -u origin "$b" 2>>"$LOG" \
        && log "saved branch $b to GitHub ($ahead commit(s) that were only on this Mac): merge it there (a pull request)" \
        || log "couldn't push branch $b; will try again"
    fi
  done
}

check() {
  LOCK="/tmp/$LABEL.lock"
  if ! mkdir "$LOCK" 2>/dev/null; then
    if [ -n "$(find "$LOCK" -maxdepth 0 -mmin +30 2>/dev/null)" ]; then rm -rf "$LOCK"; mkdir "$LOCK"; else exit 0; fi
  fi
  trap 'rm -rf "$LOCK"' EXIT

  cd "$ROOT" || { log "repo not found at $ROOT"; exit 1; }
  git fetch --quiet origin 2>>"$LOG" || { log "couldn't reach GitHub; will try again"; exit 0; }
  save_local_work

  local branch dirty
  branch=$(git rev-parse --abbrev-ref HEAD)
  dirty=$(git status --porcelain --untracked-files=no)
  if [ -n "$dirty" ]; then
    # Say so once an hour, not every 5 minutes
    if [ -z "$(find "$LOG" -mmin -60 2>/dev/null)" ] || ! tail -n 40 "$LOG" | grep -q "uncommitted edits"; then
      log "waiting: uncommitted edits in $(printf '%s\n' "$dirty" | wc -l | tr -d ' ') file(s); commit them (they'll go up to GitHub) or 'git stash', then this Mac follows main again"
    fi
    exit 0
  fi
  if [ "$branch" != main ]; then
    # Its commits are on GitHub now (above); come back to main so this Mac runs what's merged
    git checkout --quiet main 2>>"$LOG" || { log "couldn't switch from $branch to main; will try again"; exit 0; }
    log "switched from branch $branch (saved on GitHub) back to main"
  fi

  local here there
  here=$(git rev-parse HEAD); there=$(git rev-parse origin/main)
  [ "$here" = "$there" ] && exit 0
  if ! git merge-base --is-ancestor HEAD origin/main; then
    # This Mac's main has its own commits: they're saved on a branch (above). Follow GitHub's main.
    git reset --quiet --hard origin/main && log "this Mac's main had its own commits (saved on GitHub); now on GitHub's main"
  else
    git merge --ff-only --quiet origin/main 2>>"$LOG" || { log "pull failed (an untracked file in the way?); will try again"; exit 0; }
  fi
  log "updated $(git rev-parse --short "$here") → $(git rev-parse --short HEAD): $(git log -1 --format=%s)"

  # The replay reel is safe to restart any time (it only plays while nothing is on air)
  if git diff --name-only "$here" HEAD | grep -qx "apps/live/mediamtx/native/reel.sh"; then
    if launchctl print "gui/$(id -u)/tv.bazzy.reel" >/dev/null 2>&1; then
      launchctl kickstart -k "gui/$(id -u)/tv.bazzy.reel" && log "restarted the replay reel (reel.sh changed)"
    fi
  fi
  local other
  other=$(git diff --name-only "$here" HEAD | grep -E '^apps/live/(deploy|mediamtx)/|^apps/video/deploy/' | grep -v 'reel.sh$' | head -5 | tr '\n' ' ')
  [ -n "$other" ] && log "also changed (takes effect at their next restart, never mid-show): $other"
  exit 0
}

case "${1:-status}" in
  install) install ;;
  uninstall) uninstall ;;
  status) status ;;
  now|check) check ;;
  *) echo "usage: $0 install|now|status|uninstall"; exit 1 ;;
esac
