#!/bin/bash
# Bazzy Live replay reel: loops clips of past concerts, with sound, into the preview window of live.bazzy.tv
# whenever no show is on air (the site switches to the real live preview the moment one is).
#
#   bash reel.sh playlist "LIVE REEL"          play the videos of the Mazzy playlist with that name (the default)
#   bash reel.sh playlist <Mazzy share link>   or of the playlist at that share link
#   bash reel.sh install     start now and at every login (restarts itself if it stops)
#   bash reel.sh run         run in this window (Ctrl-C stops)
#   bash reel.sh stop        stop it for now
#   bash reel.sh uninstall   stop it and don't start at login
#
# Videos come from the shared Mazzy playlist "LIVE REEL" in BazzyBox (or another, see `playlist`): add, remove
# or reorder its videos in BazzyBox and the reel follows within a minute. Videos dropped in ~/Bazzy TV/reel/
# play too. Each is converted once, straight from BazzyBox, to a small 16:9 copy (with sound) of its first
# 15 seconds (REEL_CLIP_SEC) from 30 s in (REEL_START_SEC) of the first 6 videos (REEL_CLIPS) in reel/.ready/; nothing full-size is copied to this Mac. The first clip
# plays as soon as it's ready and the rest join as they finish. Converting reads each video once from
# BazzyBox, which counts once against the owner's share allowance, not on every loop.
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
# Publishing the reel proves it comes from this Mac with the ingest hook secret (from Bazzy TV's .env).
hook_secret() { grep -E '^MEDIAMTX_HOOK_SECRET=' "$ROOT/bazzy-tv/apps/video/.env" 2>/dev/null | head -1 | cut -d= -f2- | tr -d ' "'"'"; }
PL_FILE="$DIR/playlist.txt"
PL_DIR="$DIR/.playlist"
BOX_LOCAL="${BOX_LOCAL:-http://127.0.0.1:8787}"
# BazzyBox's on-this-Mac key: the reel's own reads aren't billed as share-link downloads.
# (Read when used: BOX_DB is set further down.)
box_key() { head -1 "$(dirname "$BOX_DB")/internal.key" 2>/dev/null | tr -d '[:space:]'; }
BOX_DB="${BOX_DB:-$HOME/Stowage/data/stowage.db}"
DEFAULT_PLAYLIST="LIVE REEL"
# Each video contributes a REEL_CLIP_SEC-second clip (default 15), taken from REEL_START_SEC in
# (default 30: past the count-in and the camera settling). Shorter videos start from the top.
MAX_SEC=${REEL_CLIP_SEC:-15}
# The first REEL_CLIPS videos of the playlist (then the folder) make the loop: 6 × 15 s = 90 s.
MAX_CLIPS=${REEL_CLIPS:-6}
START_SEC=${REEL_START_SEC:-30}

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
# Labels need an ffmpeg with drawtext (Homebrew's lacks it); use one that has it when there is one.
if ! "$FF" -hide_banner -filters 2>/dev/null | grep -q ' drawtext '; then
  for f in "$HOME/bin/ffmpeg" /opt/homebrew/opt/ffmpeg-full/bin/ffmpeg; do
    [ -x "$f" ] && "$f" -hide_banner -filters 2>/dev/null | grep -q ' drawtext ' && { FF=$f; break; }
  done
fi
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
    # Stop the old copy and wait until macOS has really let go of it, or the new start fails (error 5).
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null
    for _ in 1 2 3 4 5 6 7 8 9 10; do launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 || break; sleep 1; done
    pkill -f "$OUT" 2>/dev/null
    ok=0
    for _ in 1 2 3; do launchctl bootstrap "$DOMAIN" "$PLIST" 2>/dev/null && { ok=1; break; }; sleep 2; done
    [ "$ok" = 1 ] || launchctl kickstart -k "$DOMAIN/$LABEL" 2>/dev/null && ok=1
    [ "$ok" = 1 ] && echo "✓ Replay reel running, and it starts at login. Videos go in: $DIR" || { echo "✗ macOS wouldn't start the reel. Try again in a few seconds."; exit 1; }
    n=$(find "$PL_DIR" "$DIR" -maxdepth 1 -type f \( -iname '*.mp4' -o -iname '*.mov' -o -iname '*.m4v' -o -iname '*.mkv' -o -iname '*.webm' \) | wc -l | tr -d ' ')
    if [ -n "$(current_token)" ]; then echo "  Playing the Mazzy playlist $( [ -s "$PL_FILE" ] && head -1 "$PL_FILE" | sed 's/^name://' || echo "\"$DEFAULT_PLAYLIST\""). Videos added there show up within a minute."
    elif [ "$n" = 0 ]; then echo "  Waiting for a shared Mazzy playlist called \"$DEFAULT_PLAYLIST\": open it in Mazzy and click Share."
    else echo "  $n video(s) found. They show on live.bazzy.tv in a minute or two."; fi
    exit 0 ;;
  run) ;;
  *) echo "Usage: bash reel.sh install|run|stop|uninstall"; exit 1 ;;
esac

[ -n "$FF" ] || { log "ERR reel: ffmpeg not found (brew install ffmpeg)"; sleep 300; exit 1; }

# Apple's hardware video encoder when there is one (much faster, barely touches the CPU), else x264.
if "$FF" -hide_banner -encoders 2>/dev/null | grep -q h264_videotoolbox; then
  PREP_V=(-c:v h264_videotoolbox -b:v 700k -g 48 -allow_sw 1)
  LIVE_V=(-c:v h264_videotoolbox -realtime 1 -b:v 500k -maxrate 600k -bufsize 1200k -g 48 -allow_sw 1)
else
  PREP_V=(-c:v libx264 -preset veryfast -crf 26 -g 48 -keyint_min 48 -sc_threshold 0)
  LIVE_V=(-c:v libx264 -preset veryfast -tune zerolatency -b:v 500k -maxrate 600k -bufsize 1200k -g 48 -keyint_min 48 -sc_threshold 0)
fi
VF="scale=640:360:force_original_aspect_ratio=increase,crop=640:360,fps=24,format=yuv420p"
SHAPE=169hq # in the clip file names, so older clips (4:3, or silent) are re-made once
# The sound check needs ffprobe. The ffmpeg that draws labels may have none beside it, so any ffprobe will do
# (it only reads the video's streams); without one, has_audio asks ffmpeg instead.
FP=""
for f in "${FF%ffmpeg}ffprobe" /opt/homebrew/bin/ffprobe /usr/local/bin/ffprobe "$(command -v ffprobe 2>/dev/null)"; do
  [ -n "$f" ] && [ -x "$f" ] && { FP=$f; break; }
done
# Clips keep their sound (AAC stereo); a video with no sound gets a silent track so every clip matches.
AUD=(-c:a aac -b:a 192k -ar 48000 -ac 2)   # music matters: full-quality stereo
safe() { printf '%s' "$1" | tr -c 'A-Za-z0-9._-' '_' | cut -c1-80; }

# Each clip carries its artist's name, lower left, taken from the video's file name
# ("03 - Kevin Holliday.mp4" → "Kevin Holliday"). REEL_LABELS=0 turns it off.
FONT=""
for f in "/System/Library/Fonts/Supplemental/Arial Bold.ttf" "/Library/Fonts/Arial Bold.ttf" "/System/Library/Fonts/Helvetica.ttc"; do [ -f "$f" ] && { FONT=$f; break; }; done
LBL=""
if [ "${REEL_LABELS:-1}" = 1 ] && [ -n "$FONT" ] && "$FF" -hide_banner -filters 2>/dev/null | grep -q ' drawtext '; then LBL="-lb2"; fi
# MTV-style label, lower left, for the first ~9 s of each clip, from the file name "Artist_Song.mp4":
# the artist in bold, the song in italics underneath (only the first underscore splits, so "Jay-Z_Song Name"
# works), then the venue line. A leading track number ("03 - ") is dropped. No underscore: just the artist.
VENUE="${REEL_VENUE-LIVE AT THE GREENHOUSE · BROOKLYN}"
FONT_B="$FONT"; FONT_I="$FONT"; FONT_R="$FONT"
for f in "/System/Library/Fonts/Supplemental/Arial Italic.ttf" "/Library/Fonts/Arial Italic.ttf"; do [ -f "$f" ] && { FONT_I=$f; break; }; done
for f in "/System/Library/Fonts/Supplemental/Arial.ttf" "/Library/Fonts/Arial.ttf"; do [ -f "$f" ] && { FONT_R=$f; break; }; done
LABEL_A="${TMPDIR:-/tmp}/bazzy-reel-artist.txt"; LABEL_S="${TMPDIR:-/tmp}/bazzy-reel-song.txt"; LABEL_V="${TMPDIR:-/tmp}/bazzy-reel-venue.txt"
clip_stem() { local n="${1%.*}"; n=$(printf '%s' "$n" | sed -E 's/^[0-9]+[[:space:]]*[-.)]*[[:space:]]+//'); printf '%s' "${n:-$1}"; }
# Fade in at 0.6 s, out by 9.6 s
FADE="alpha='if(lt(t,0.6),0,if(lt(t,1.2),(t-0.6)/0.6,if(lt(t,9),1,if(lt(t,9.6),(9.6-t)/0.6,0))))'"
clip_vf() {
  [ -n "$LBL" ] || { printf '%s' "$VF"; return; }
  local n artist song
  n=$(clip_stem "$1")
  artist="${n%%_*}"
  song=""; [ "$artist" != "$n" ] && song=$(printf '%s' "${n#*_}" | tr '_' ' ')
  printf '%s' "$artist" | cut -c1-40 > "$LABEL_A"
  printf '%s' "$song" | cut -c1-48 > "$LABEL_S"
  printf '%s' "$VENUE" > "$LABEL_V"
  local sh="shadowcolor=black@0.85:shadowx=1:shadowy=1"
  local out="$VF"
  if [ -n "$song" ]; then
    out="$out,drawtext=fontfile='$FONT_B':textfile='$LABEL_A':fontsize=24:fontcolor=white:$sh:x=18:y=h-86:$FADE"
    out="$out,drawtext=fontfile='$FONT_I':textfile='$LABEL_S':fontsize=18:fontcolor=white:$sh:x=18:y=h-57:$FADE"
  else
    out="$out,drawtext=fontfile='$FONT_B':textfile='$LABEL_A':fontsize=24:fontcolor=white:$sh:x=18:y=h-62:$FADE"
  fi
  [ -n "$VENUE" ] && out="$out,drawtext=fontfile='$FONT_R':textfile='$LABEL_V':fontsize=11:fontcolor=white@0.85:$sh:x=18:y=h-32:$FADE"
  printf '%s' "$out"
}

# Everything the reel should play, in order: "source<TAB>ready copy<TAB>label".
wanted() {
  local tok list n=0
  tok=$(current_token)
  if [ -n "$tok" ]; then
    if list=$(curl -fsS --max-time 20 -H "X-Box-Internal: $(box_key)" "$BOX_LOCAL/p/$tok/tracks.tsv") && printf '%s' "$list" | grep -q $'\tvideo\t'; then
      printf '%s\n' "$list" > "$READY/playlist.tsv"; rm -f "$READY/.warned"
    else
      # Unreachable, or no videos (often a file moved in BazzyBox): keep playing the last good list.
      [ "$(cat "$READY/.warned" 2>/dev/null)" = "$tok" ] || { log "WRN reel: the playlist has no videos right now (were they moved or deleted?); keeping the last reel"; printf '%s' "$tok" > "$READY/.warned"; }
      list=$(cat "$READY/playlist.tsv" 2>/dev/null)
    fi
    while IFS=$'\t' read -r idx kind size name; do
      [ "$kind" = video ] || continue
      n=$((n + 1)); [ "$n" -le "$MAX_CLIPS" ] || break
      printf '%s\t%s\t%s\n' "$BOX_LOCAL/p/$tok/t/$idx" "$READY/pl-$(safe "${name%.*}")-$size-${START_SEC}+${MAX_SEC}s$LBL-$SHAPE.mp4" "$name"
    done <<< "$list"
  fi
  [ "$n" -lt "$MAX_CLIPS" ] || return 0
  find "$DIR" -maxdepth 1 -type f \( -iname '*.mp4' -o -iname '*.mov' -o -iname '*.m4v' -o -iname '*.mkv' -o -iname '*.webm' \) | sort |
    head -n "$(( MAX_CLIPS - n ))" | while IFS= read -r f; do printf '%s\t%s\t%s\n' "$f" "$READY/f-$(safe "$(basename "${f%.*}")")-$(stat -f%m "$f")-${START_SEC}+${MAX_SEC}s$LBL-$SHAPE.mp4" "$(basename "$f")"; done
}

# Convert the first video that isn't ready yet. Returns 1 when everything is ready.
# Does a video have sound? 0 yes, 1 no (it really has none), 2 can't tell right now (BazzyBox restarting,
# a network hiccup). Only a clear "no" gets a silent soundtrack; "can't tell" waits and tries again, so a
# passing hiccup never leaves a concert clip looping without sound.
has_audio() {
  local src=$1; shift
  local out rc
  if [ -n "$FP" ]; then
    out=$("$FP" -v error "$@" -select_streams a -show_entries stream=index -of csv=p=0 "$src" < /dev/null 2>/dev/null); rc=$?
    [ $rc -ne 0 ] && return 2
    [ -n "$out" ] && return 0 || return 1
  fi
  out=$("$FF" -nostdin -hide_banner "$@" -i "$src" < /dev/null 2>&1)
  grep -q "Input #0" <<<"$out" || return 2
  grep -q "Stream #.*Audio" <<<"$out" && return 0 || return 1
}

prepare_next() {
  local src out name
  while IFS=$'\t' read -r src out name; do
    local hdr=()
    case "$src" in http*) hdr=(-headers "X-Box-Internal: $(box_key)"$'\r\n') ;; esac
    if [ -s "$out" ]; then
      # A clip made silent because its video had no sound: every 15 minutes, check whether it has sound now
      # (a re-upload, or the first check was wrong) and remake it if so.
      if [ -e "$out.noaudio" ] && [ -n "$(find "$out.noaudio" -mmin +15 2>/dev/null)" ]; then
        touch "$out.noaudio"
        if has_audio "$src" ${hdr[@]+"${hdr[@]}"}; then
          log "INF reel: $name has sound now, remaking its clip"
          rm -f "$out" "$out.noaudio"
        fi
      fi
      [ -s "$out" ] && continue
    fi
    grep -Fxq "$out" "$READY/failed.txt" 2>/dev/null && continue
    local vf; vf=$(clip_vf "$name")
    local amap=(-map 0:v:0 -map 0:a:0) extra=() silent=0
    has_audio "$src" ${hdr[@]+"${hdr[@]}"}
    case $? in
      0) ;;
      1) amap=(-map 0:v:0 -map 1:a:0 -shortest); extra=(-f lavfi -i anullsrc=r=48000:cl=stereo); silent=1
         log "INF reel: $name has no sound; its clip plays silent" ;;
      *) log "WRN reel: can't read $name right now; trying again shortly"; continue ;;
    esac
    log "INF reel: preparing $name"
    # A clip from START_SEC in; if the video is shorter than that, from the top.
    if { "$FF" -nostdin -loglevel error -y -ss "$START_SEC" ${hdr[@]+"${hdr[@]}"} -i "$src" ${extra[@]+"${extra[@]}"} -t "$MAX_SEC" "${amap[@]}" -vf "$vf" "${PREP_V[@]}" "${AUD[@]}" -movflags +faststart "$out.part.mp4" < /dev/null && [ "$(stat -f%z "$out.part.mp4" 2>/dev/null || echo 0)" -gt 2000 ]; } ||
       "$FF" -nostdin -loglevel error -y ${hdr[@]+"${hdr[@]}"} -i "$src" ${extra[@]+"${extra[@]}"} -t "$MAX_SEC" "${amap[@]}" -vf "$vf" "${PREP_V[@]}" "${AUD[@]}" -movflags +faststart "$out.part.mp4" < /dev/null; then
      mv "$out.part.mp4" "$out"
      if [ $silent = 1 ]; then touch "$out.noaudio"; else rm -f "$out.noaudio"; fi
    else
      rm -f "$out.part.mp4"; printf '%s\n' "$out" >> "$READY/failed.txt"; log "ERR reel: couldn't convert $name, skipped"
    fi
    return 0
  done < "$READY/wanted.tsv"
  return 1
}

# The play list: every ready copy, in order. Copies nothing wants any more are removed,
# but only when the reel still has something to play, so a hiccup never wipes it.
build_list() {
  : > "$READY/list.next"
  local src out name
  while IFS=$'\t' read -r src out name; do
    [ -s "$out" ] && printf "file '%s'\n" "$(printf '%s' "$out" | sed "s/'/'\\\\''/g")" >> "$READY/list.next"
  done < "$READY/wanted.tsv"
  [ -s "$READY/list.next" ] || return 0
  for c in "$READY"/*.mp4; do
    [ -e "$c" ] || continue
    cut -f2 "$READY/wanted.tsv" | grep -Fxq "$c" || rm -f "$c" "$c.noaudio"
  done
}

# Older versions copied full-size originals here; they're no longer needed.
for old in "$PL_DIR"/*; do [ -f "$old" ] && rm -f "$old"; done

# Clips made silent by mistake before this check existed (a BazzyBox hiccup while converting): a clip that
# is pure silence and isn't marked as a video with no sound is remade from its video.
for c in "$READY"/*.mp4; do
  [ -e "$c" ] && [ ! -e "$c.noaudio" ] || continue
  peak=$("$FF" -nostdin -hide_banner -i "$c" -map 0:a:0 -af volumedetect -f null - 2>&1 | awk '/max_volume/{print int($5)}')
  if [ -n "$peak" ] && [ "$peak" -le -90 ]; then log "INF reel: $(basename "$c") is silent, remaking it"; rm -f "$c"; fi
done

log "INF reel: starting (playlist ${DEFAULT_PLAYLIST} or $(head -1 "$PL_FILE" 2>/dev/null), folder $DIR)"
pid=""
playing=""
while :; do
  # Failures are often passing (BazzyBox restarting, a storage hiccup): try them again after 15 minutes.
  [ -n "$(find "$READY/failed.txt" -mmin +15 2>/dev/null)" ] && rm -f "$READY/failed.txt" && log "INF reel: retrying videos that failed earlier"
  wanted > "$READY/wanted.tsv"
  busy=0
  prepare_next && busy=1
  build_list
  if [ -s "$READY/list.next" ]; then
    if [ "$(cat "$READY/list.next")" != "$playing" ] || ! { [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; }; then
      [ -n "$pid" ] && kill "$pid" 2>/dev/null && wait "$pid" 2>/dev/null
      mv "$READY/list.next" "$READY/list.txt"
      playing=$(cat "$READY/list.txt")
      log "INF reel: looping $(wc -l < "$READY/list.txt" | tr -d ' ') clip(s)"
      "$FF" -nostdin -loglevel error -re -stream_loop -1 -f concat -safe 0 -i "$READY/list.txt" \
        "${LIVE_V[@]}" "${AUD[@]}" -f flv "$OUT?internal=$(hook_secret)" < /dev/null >> "$LOG" 2>&1 &
      pid=$!
    fi
  elif [ -n "$pid" ]; then
    kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null; pid=""; playing=""; log "INF reel: nothing to play"
  fi
  # Busy converting: go straight to the next one. Otherwise look for changes once a minute.
  [ "$busy" = 1 ] || sleep 60
done
