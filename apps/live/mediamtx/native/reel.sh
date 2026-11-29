#!/bin/bash
# Bazzy Live replay reel: loops clips of past concerts, silent, into the preview window of live.bazzy.tv
# whenever no show is on air (the site switches to the real live preview the moment one is).
#
#   bash reel.sh playlist "LIVE REEL"          play the videos of the Mazzy playlist with that name (the default)
#   bash reel.sh playlist <Mazzy share link>   or of the playlist at that share link
#   bash reel.sh install     start now and at every login (restarts itself if it stops)
#   bash reel.sh run         run in this window (Ctrl-C stops)
#   bash reel.sh stop        stop it for now
#   bash reel.sh uninstall   stop it and don't start at login
#
# Videos come from a Mazzy playlist in BazzyBox (share it, then `reel.sh playlist <link>`): add, remove or
# reorder its videos in BazzyBox and the reel follows within a minute. Videos dropped in ~/Bazzy TV/reel/ play
# too. Each is converted once to a small silent 4:3 copy in reel/.ready/ (the originals aren't touched).
# Downloads from the playlist count once against the BazzyBox owner's share allowance, not on every loop.
# Needs ffmpeg (brew install ffmpeg) and Bazzy TV's ingest running on this Mac (tv.bazzy.ingest).
set -u
ROOT="$HOME/Bazzy TV"
DIR="$ROOT/reel"
READY="$DIR/.ready"
LOG="$ROOT/reel.log"
LABEL=tv.bazzy.reel
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"
OUT="rtmp://127.0.0.1:1935/reel"
PL_FILE="$DIR/playlist.txt"
PL_DIR="$DIR/.playlist"
BOX_LOCAL="${BOX_LOCAL:-http://127.0.0.1:8787}"
BOX_DB="${BOX_DB:-$HOME/Stowage/data/stowage.db}"
DEFAULT_PLAYLIST="LIVE REEL"

# The share token of the newest shared Mazzy playlist with this name (case doesn't matter). Read-only.
token_for_name() {
  command -v sqlite3 >/dev/null && [ -f "$BOX_DB" ] || return 1
  local q; q=$(printf '%s' "$1" | sed "s/'/''/g")
  # Spaces typed on a phone can be non-breaking (char 160); treat them as ordinary spaces.
  sqlite3 "$BOX_DB" "select share_token from playlists where lower(trim(replace(title, char(160), ' '))) = lower(trim('$q')) and share_token is not null order by updated_at desc limit 1;" 2>/dev/null | head -1
}
# What the reel plays: playlist.txt holds a share token, or "name:<playlist name>"; empty means LIVE REEL.
current_token() {
  local v; v=$(head -1 "$PL_FILE" 2>/dev/null)
  case "$v" in
    name:*) token_for_name "${v#name:}" ;;
    "") token_for_name "$DEFAULT_PLAYLIST" ;;
    *) printf '%s' "$v" ;;
  esac
}
HERE="$(cd "$(dirname "$0")" && pwd)"
MODE="${1:-install}"
mkdir -p "$READY" "$PL_DIR"

FF=""
for f in /opt/homebrew/bin/ffmpeg /usr/local/bin/ffmpeg "$(command -v ffmpeg 2>/dev/null)"; do [ -n "$f" ] && [ -x "$f" ] && FF=$f && break; done
log() { echo "$(date '+%Y/%m/%d %H:%M:%S') $*" >> "$LOG"; }

case "$MODE" in
  playlist)
    link="${2:-$DEFAULT_PLAYLIST}"
    tok=$(printf '%s' "$link" | sed -n 's#.*/p/\([A-Za-z0-9_-]\{10,40\}\).*#\1#p')
    if [ -n "$tok" ]; then save="$tok"
    else
      save="name:$link"; tok=$(token_for_name "$link")
      [ -n "$tok" ] || { echo "✗ No shared Mazzy playlist called \"$link\" in BazzyBox. Open it in Mazzy and click Share, then run this again."; exit 1; }
    fi
    n=$(curl -fsS "$BOX_LOCAL/p/$tok/tracks.tsv" 2>/dev/null | awk -F'\t' '$2=="video"' | wc -l | tr -d ' ') || n=""
    [ -n "$n" ] || { echo "✗ BazzyBox on this Mac doesn't know that playlist (is it shared, and is BazzyBox running?)"; exit 1; }
    printf '%s\n' "$save" > "$PL_FILE"
    echo "✓ The reel plays \"${link}\": $n video(s) found."
    [ "$n" = 0 ] && echo "  It has no videos yet: add some in Mazzy and they show up within a minute."
    launchctl kickstart -k "$DOMAIN/$LABEL" 2>/dev/null || echo "  Now run: bash reel.sh install"
    exit 0 ;;
  stop) launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null; pkill -f "$OUT" 2>/dev/null; echo "✓ Replay reel stopped"; exit 0 ;;
  uninstall) launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null; pkill -f "$OUT" 2>/dev/null; rm -f "$PLIST"; echo "✓ Replay reel no longer starts at login"; exit 0 ;;
  install)
    [ -n "$FF" ] || { echo "✗ ffmpeg isn't installed. Run: brew install ffmpeg   then run this again."; exit 1; }
    mkdir -p "$(dirname "$PLIST")"
    cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$HERE/reel.sh</string><string>run</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>15</integer>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict></plist>
PL
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null
    launchctl bootstrap "$DOMAIN" "$PLIST" && echo "✓ Replay reel running, and it starts at login. Videos go in: $DIR"
    n=$(find "$PL_DIR" "$DIR" -maxdepth 1 -type f \( -iname '*.mp4' -o -iname '*.mov' -o -iname '*.m4v' -o -iname '*.mkv' -o -iname '*.webm' \) | wc -l | tr -d ' ')
    if [ -n "$(current_token)" ]; then echo "  Playing the Mazzy playlist $( [ -s "$PL_FILE" ] && head -1 "$PL_FILE" | sed 's/^name://' || echo "\"$DEFAULT_PLAYLIST\""). Videos added there show up within a minute."
    elif [ "$n" = 0 ]; then echo "  Waiting for a shared Mazzy playlist called \"$DEFAULT_PLAYLIST\": open it in Mazzy and click Share."
    else echo "  $n video(s) found. They show on live.bazzy.tv in a minute or two."; fi
    exit 0 ;;
  run) ;;
  *) echo "Usage: bash reel.sh install|run|stop|uninstall"; exit 1 ;;
esac

[ -n "$FF" ] || { log "ERR reel: ffmpeg not found (brew install ffmpeg)"; sleep 300; exit 1; }

sources() {
  find "$PL_DIR" "$DIR" -maxdepth 1 -type f \( -iname '*.mp4' -o -iname '*.mov' -o -iname '*.m4v' -o -iname '*.mkv' -o -iname '*.webm' \) | sort
}

# Copy the playlist's videos down (only new or changed ones), in playlist order, and drop removed ones.
sync_playlist() {
  local tok list
  tok=$(current_token)
  [ -n "$tok" ] || return 0
  list=$(curl -fsS --max-time 20 "$BOX_LOCAL/p/$tok/tracks.tsv") || { log "WRN reel: couldn't reach the playlist; keeping what's here"; return 0; }
  : > "$PL_DIR/.keep"
  local pos=0
  while IFS=$'\t' read -r idx kind size name; do
    [ "$kind" = video ] || continue
    pos=$((pos + 1))
    dest="$PL_DIR/$(printf '%03d' "$pos") $name"
    printf '%s\n' "$dest" >> "$PL_DIR/.keep"
    [ -f "$dest" ] && [ "$(stat -f%z "$dest")" = "$size" ] && continue
    # Moved in the playlist: rename the copy we already have instead of downloading it again.
    for old in "$PL_DIR"/[0-9][0-9][0-9]\ *; do
      [ -f "$old" ] && [ "${old#"$PL_DIR"/??? }" = "$name" ] && [ "$(stat -f%z "$old")" = "$size" ] && mv "$old" "$dest" && break
    done
    [ -f "$dest" ] && [ "$(stat -f%z "$dest")" = "$size" ] && continue
    log "INF reel: downloading $name from the playlist"
    if curl -fsS --max-time 3600 -o "$dest.part" "$BOX_LOCAL/p/$tok/t/$idx"; then mv "$dest.part" "$dest"; else rm -f "$dest.part"; log "ERR reel: couldn't download $name"; fi
  done <<< "$list"
  for f in "$PL_DIR"/*; do
    [ -f "$f" ] || continue
    grep -Fxq "$f" "$PL_DIR/.keep" || rm -f "$f"
  done
}
signature() { sources | while IFS= read -r f; do stat -f '%N %m %z' "$f"; done | shasum | cut -c1-16; }

# One small, silent, same-shape copy per clip, so the loop can join them seamlessly.
prepare() {
  : > "$READY/list.txt"
  : > "$READY/keep.txt"
  while IFS= read -r src; do
    name=$(basename "$src"); out="$READY/${name%.*}.mp4"
    if [ ! -s "$out" ] || [ "$src" -nt "$out" ]; then
      log "INF reel: preparing $name"
      if "$FF" -nostdin -loglevel error -y -i "$src" -an -t 1800 \
        -vf "scale=640:480:force_original_aspect_ratio=increase,crop=640:480,fps=30,format=yuv420p" \
        -c:v libx264 -preset veryfast -crf 23 -g 60 -keyint_min 60 -sc_threshold 0 -movflags +faststart \
        "$out.part.mp4"; then mv "$out.part.mp4" "$out"; else rm -f "$out.part.mp4"; log "ERR reel: couldn't read $name, skipped"; continue; fi
    fi
    printf '%s\n' "$out" >> "$READY/keep.txt"
    printf "file '%s'\n" "$(printf '%s' "$out" | sed "s/'/'\\\\''/g")" >> "$READY/list.txt"
  done < <(sources)
  # Drop copies whose original was removed.
  for c in "$READY"/*.mp4; do
    [ -e "$c" ] || continue
    grep -Fxq "$c" "$READY/keep.txt" || rm -f "$c"
  done
}

log "INF reel: starting (videos from $DIR)"
while :; do
  sync_playlist
  sig=$(signature)
  prepare
  if [ ! -s "$READY/list.txt" ]; then sleep 60; continue; fi
  log "INF reel: looping $(wc -l < "$READY/list.txt" | tr -d ' ') clip(s)"
  "$FF" -nostdin -loglevel error -re -stream_loop -1 -f concat -safe 0 -i "$READY/list.txt" \
    -c:v libx264 -preset veryfast -tune zerolatency -b:v 900k -maxrate 1100k -bufsize 2200k -g 60 -keyint_min 60 -sc_threshold 0 \
    -an -f flv "$OUT" >> "$LOG" 2>&1 &
  pid=$!
  # Start over when the folder changes or the stream stops (for example while the ingest restarts).
  while kill -0 "$pid" 2>/dev/null; do
    sleep 60
    sync_playlist
    [ "$(signature)" = "$sig" ] || { log "INF reel: folder changed, reloading"; kill "$pid" 2>/dev/null; break; }
  done
  wait "$pid" 2>/dev/null
  sleep 5
done
