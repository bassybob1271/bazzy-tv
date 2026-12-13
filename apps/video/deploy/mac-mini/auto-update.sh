#!/bin/bash
# Bazzy auto-update for the Mac mini: when something new is merged into main on GitHub,
# pull it and rebuild only the Bazzy sites it touched. Merge a pull request from your phone
# and the live sites update within about 5 minutes.
#
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/auto-update.sh" install    # once: checks every 5 minutes from now on
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/auto-update.sh" now        # check and update right now
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/auto-update.sh" status     # last lines of the log
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/auto-update.sh" force      # update now even mid-conversion
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/auto-update.sh" uninstall  # stop checking
#
# Safe by design:
#   - Never touches .env, the database or uploaded media; only code from main.
#   - Skips (and logs why) if this copy has local edits, or main can't be fast-forwarded.
#   - Waits while a Bazzy Live show is on air, so a rebuild never cuts a show off.
#   - Holds back the api/worker rebuild while a film is converting or a classics import is
#     downloading (a rebuild kills both mid-way); the other sites still update. "force" overrides.
#   - Rebuilds only the sites whose code changed:
#       apps/video/backend  → api, worker, beat     apps/video/frontend → Bazzy TV site
#       apps/live/web       → Bazzy Live site       apps/chat/web       → Bazzy Chat site
#       apps/hub            → bazzy.tv homepage      apps/video/docker-compose.yml → everything
#   - Streaming server (MediaMTX) changes are only logged: restart it yourself between shows.
set -uo pipefail

LABEL="tv.bazzy.autoupdate"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/bazzy-auto-update.log"
DEPLOYED="$HOME/Library/Application Support/bazzy-deployed-commit"
REPO_URL="${BAZZY_REPO_URL:-https://github.com/bassybob1271/bazzy-tv.git}"
PROJECT="bazzy-video"
SCRIPT="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
VIDEO="$ROOT/apps/video"
export PATH="${BAZZY_EXTRA_PATH:+$BAZZY_EXTRA_PATH:}/opt/homebrew/bin:/usr/local/bin:/Applications/Docker.app/Contents/Resources/bin:/usr/bin:/bin:/usr/sbin:/sbin"

FORCE="${FORCE:-0}"
mkdir -p "$(dirname "$LOG")" "$(dirname "$DEPLOYED")"
log() { printf '%s  %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" | tee -a "$LOG"; }

install() {
  mkdir -p "$(dirname "$PLIST")"
  cat > "$PLIST" <<EOF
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
EOF
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  log "installed: checking GitHub every 5 minutes ($ROOT)"
  echo "✓ Auto-update is on. Merges to main go live within about 5 minutes."
  echo "  Log: $LOG   (see the latest with: bash \"$SCRIPT\" status)"
}

uninstall() {
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  log "uninstalled"
  echo "✓ Auto-update is off."
}

status() {
  if launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; then echo "Auto-update: ON"; else echo "Auto-update: OFF"; fi
  echo "Checked out:  $(git -C "$ROOT" log -1 --format='%h %s (%cr)' 2>/dev/null)"
  echo "Running (built): $(cut -c1-7 "$DEPLOYED" 2>/dev/null || echo 'unknown, next check builds everything once')"
  echo "--- last log lines ---"
  tail -n 15 "$LOG" 2>/dev/null || echo "(no log yet)"
}

check() {
  # one run at a time
  LOCK="/tmp/$LABEL.lock"
  if ! mkdir "$LOCK" 2>/dev/null; then
    if [ -n "$(find "$LOCK" -maxdepth 0 -mmin +60 2>/dev/null)" ]; then rm -rf "$LOCK"; mkdir "$LOCK"; else exit 0; fi
  fi
  trap 'rm -rf "$LOCK"' EXIT

  cd "$ROOT" || { log "repo not found at $ROOT"; exit 1; }
  git fetch --quiet "$REPO_URL" "+main:refs/remotes/origin/main" 2>>"$LOG" || { log "couldn't reach GitHub; will try again"; exit 0; }

  # What's running is tracked separately from what's checked out, so a manual
  # `git pull`, or a rebuild that got interrupted, still gets built next time.
  local here there built
  here=$(git rev-parse HEAD); there=$(git rev-parse origin/main)
  built=$(cat "$DEPLOYED" 2>/dev/null)

  if [ "$here" != "$there" ]; then
    if [ "$(git rev-parse --abbrev-ref HEAD)" != "main" ]; then
      log "skipped: this copy is on branch $(git rev-parse --abbrev-ref HEAD), not main"; exit 0
    fi
    if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
      log "skipped: this copy has local edits (git status shows them); commit or discard them, then it resumes"; exit 0
    fi
    if ! git merge-base --is-ancestor HEAD origin/main; then
      log "skipped: main on GitHub and this copy have split; run 'git pull' by hand once"; exit 0
    fi
  fi
  [ "$here" = "$there" ] && [ "$built" = "$here" ] && exit 0

  if curl -s -m 5 "http://localhost:8000/api/v1/live/home-rails" | grep -q '"live_state": *"on_air"'; then
    log "waiting: a Bazzy Live show is on air; will update after it ends"; exit 0
  fi

  if [ "$here" != "$there" ]; then
    git merge --ff-only --quiet origin/main || { log "pull failed; will try again"; exit 0; }
    log "updated $(git rev-parse --short "$here") → $(git rev-parse --short "$there"): $(git log -1 --format=%s)"
  fi
  here=$(git rev-parse HEAD)

  local changed=""
  if [ -n "$built" ] && git cat-file -e "$built^{commit}" 2>/dev/null; then
    changed=$(git diff --name-only "$built" "$here")
  else
    changed="apps/video/docker-compose.yml"   # first run: build everything once
  fi

  local services=() all=0
  grep -q '^apps/video/docker-compose.yml$' <<<"$changed" && all=1
  grep -q '^apps/video/backend/' <<<"$changed" && services+=(api worker beat)
  grep -q '^apps/video/frontend/' <<<"$changed" && services+=(frontend)
  grep -q '^apps/live/web/' <<<"$changed" && services+=(live-web)
  grep -q '^apps/chat/web/' <<<"$changed" && services+=(chat-web)
  grep -q '^apps/music/web/' <<<"$changed" && services+=(music-web)
  grep -q '^apps/hub/' <<<"$changed" && services+=(hub)
  grep -q '^apps/live/mediamtx/' <<<"$changed" && log "note: streaming server (MediaMTX) files changed; restart it yourself between shows: bash apps/live/mediamtx/native/start.sh"
  # Bazzy Black Switcher bridge (runs outside Docker): reinstall its packages and restart it, if installed
  if grep -q '^apps/live/switcher/' <<<"$changed" && [ -f "$HOME/Library/LaunchAgents/tv.bazzy.switcher.plist" ]; then
    (cd "$ROOT/apps/live/switcher" && npm ci --omit=dev --no-audit --no-fund >>"$LOG" 2>&1) \
      && launchctl kickstart -k "gui/$(id -u)/tv.bazzy.switcher" && log "switcher bridge updated and restarted" \
      || log "switcher bridge update FAILED: bash apps/live/deploy/switcher-bridge.sh"
  fi
  if grep -q '^apps/live/switcher/' <<<"$changed" && [ -f "$HOME/Library/LaunchAgents/tv.bazzy.switcher.phones.plist" ]; then
    launchctl kickstart -k "gui/$(id -u)/tv.bazzy.switcher.phones" && log "phones mixer restarted" \
      || log "phones mixer restart FAILED: bash apps/live/deploy/switcher-bridge.sh phones"
  fi

  if [ "$all" = 0 ] && [ ${#services[@]} -eq 0 ]; then
    log "nothing to rebuild (no site code changed)"; echo "$here" > "$DEPLOYED"; exit 0
  fi
  docker info >/dev/null 2>&1 || { open -a Docker; for _ in $(seq 1 40); do docker info >/dev/null 2>&1 && break; sleep 3; done; }

  cd "$VIDEO" || exit 1

  # A film converting (ffmpeg in a worker) or a classics import downloading (inside the api container)
  # dies when those containers are rebuilt, and hours of work start over. Hold the backend back until
  # they're done; everything else still updates. Not marked as deployed, so the next check retries.
  local held=0
  if [ "$FORCE" != 1 ] && { [ "$all" = 1 ] || printf '%s\n' "${services[@]+"${services[@]}"}" | grep -qx api; }; then
    local jobs=0 c n
    for c in $(docker compose -p "$PROJECT" ps -q worker api 2>/dev/null); do
      n=$(docker exec "$c" sh -c 'for p in /proc/[0-9]*; do tr "\0" " " < $p/cmdline 2>/dev/null; echo; done' 2>/dev/null \
            | grep -cE '^(ffmpeg |python -u -m app\.pd_library)')
      jobs=$((jobs + ${n:-0}))
    done
    if [ "$jobs" -gt 0 ]; then
      held=1
      all=0
      local keep=() s
      for s in "${services[@]+"${services[@]}"}"; do case "$s" in api|worker|beat) ;; *) keep+=("$s") ;; esac; done
      services=("${keep[@]+"${keep[@]}"}")
      [ "$(grep -c '^apps/video/docker-compose.yml$' <<<"$changed")" -gt 0 ] && \
        services+=(frontend live-web chat-web music-web hub)
      log "waiting: $jobs conversion/import job(s) running; api/worker update held until they finish (force: auto-update.sh force)"
      if [ ${#services[@]} -eq 0 ]; then exit 0; fi
    fi
  fi

  if [ "$all" = 1 ]; then
    log "rebuilding everything (docker-compose.yml changed)"
    docker compose -p "$PROJECT" up -d --build >>"$LOG" 2>&1
  else
    log "rebuilding: ${services[*]}"
    docker compose -p "$PROJECT" up -d --build "${services[@]}" >>"$LOG" 2>&1
  fi
  rc=$?
  if [ $rc -eq 0 ] && grep -q '^apps/hub/nginx.conf$' <<<"$changed"; then
    docker compose -p "$PROJECT" up -d --force-recreate --no-deps hub >>"$LOG" 2>&1 && log "bazzy.tv web server reloaded (nginx.conf changed)"
  fi
  if [ $rc -eq 0 ] && [ "$held" = 1 ]; then
    log "other sites updated; api/worker still on the previous version until the jobs finish"
  elif [ $rc -eq 0 ]; then echo "$here" > "$DEPLOYED"; log "done ✓ (running $(git -C "$ROOT" rev-parse --short "$here"))"; else log "REBUILD FAILED: see the lines above; the previous version keeps running"; fi
  # Every rebuild leaves old images and build cache behind; on a nearly full disk that fills Docker's
  # disk until it goes read-only and stops. Clear what nothing uses any more.
  docker image prune -f >>"$LOG" 2>&1
  docker builder prune -f --keep-storage 4gb >>"$LOG" 2>&1

  # keep the log small
  tail -n 2000 "$LOG" > "$LOG.tmp" 2>/dev/null && mv "$LOG.tmp" "$LOG"
}

case "${1:-}" in
  install)   install ;;
  uninstall) uninstall ;;
  status)    status ;;
  now)       check; status ;;
  force)     FORCE=1; check; status ;;
  check)     check ;;
  *) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
