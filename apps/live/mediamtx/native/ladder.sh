#!/bin/sh
# Bazzy Live quality ladder: while a show is on air, turn the one feed that came in (a YoloBox over SRT, the
# ATEM, OBS) into 1080p, 720p and 480p H.264 that every browser plays, so each fan's player picks what their
# connection can hold. Apple's hardware encoder (VideoToolbox) does the work, so the Mac barely notices.
#
# Started by on_ready.sh for each show when "$ROOT/abr.on" exists (touch it to turn the ladder on, delete it to
# turn it off). start.sh copies this next to MediaMTX with @SECRET@, @LOG@ and @ROOT@ filled in.
# Output: $ROOT/abr/live/<playback_id>/master.m3u8 (+ v0 v1 v2), served by abr-serve.py behind the usual passes.
SECRET="@SECRET@"; LOG="@LOG@"; ROOT="@ROOT@"
P="${1:-$MTX_PATH}"
case "$P" in live/*) ;; *) exit 0 ;; esac
OUT="$ROOT/abr/$P"
log() { echo "$(date '+%Y/%m/%d %H:%M:%S') $*" >> "$LOG"; }

FF=""
for f in /opt/homebrew/bin/ffmpeg /usr/local/bin/ffmpeg "$(command -v ffmpeg 2>/dev/null)"; do [ -n "$f" ] && [ -x "$f" ] && FF=$f && break; done
[ -n "$FF" ] || { log "WRN ladder: no ffmpeg on this Mac; viewers get the single stream"; exit 0; }

# One ladder per show: a restarted hook replaces the old one
PIDF="$OUT.pid"
mkdir -p "$(dirname "$OUT")"
[ -f "$PIDF" ] && kill "$(cat "$PIDF")" 2>/dev/null
rm -rf "$OUT"; mkdir -p "$OUT/v0" "$OUT/v1" "$OUT/v2"
echo $$ > "$PIDF"

if "$FF" -hide_banner -encoders 2>/dev/null | grep -q h264_videotoolbox; then
  ENC="-c:v h264_videotoolbox -realtime 1 -profile:v high -allow_sw 0"; NAME="hardware (VideoToolbox)"
else
  ENC="-c:v libx264 -preset veryfast -tune zerolatency -profile:v high"; NAME="software (libx264)"
fi
log "INF ladder: $P → 1080/720/480 with the $NAME encoder"

# Keyframes every 2 s in every rendition, at the same moments, so players can switch cleanly between them.
# Never upscale: a 720p feed makes a 720p top rung.
# shellcheck disable=SC2086
"$FF" -nostdin -loglevel error -i "rtmp://127.0.0.1:1935/$P?internal=$SECRET" \
  -filter_complex "[0:v]split=3[a][b][c];[a]scale=-2:'min(1080,ih)'[v0];[b]scale=-2:'min(720,ih)'[v1];[c]scale=-2:'min(480,ih)'[v2]" \
  -map "[v0]" -map 0:a:0? -map "[v1]" -map 0:a:0? -map "[v2]" -map 0:a:0? \
  $ENC -force_key_frames "expr:gte(t,n_forced*2)" -g 120 -keyint_min 1 \
  -b:v:0 6000k -maxrate:v:0 6600k -bufsize:v:0 12000k \
  -b:v:1 3000k -maxrate:v:1 3300k -bufsize:v:1 6000k \
  -b:v:2 1200k -maxrate:v:2 1350k -bufsize:v:2 2400k \
  -c:a aac -b:a 192k -ar 48000 -ac 2 \
  -f hls -hls_time 2 -hls_list_size 12 -hls_flags delete_segments+independent_segments+temp_file+program_date_time \
  -master_pl_name master.m3u8 -var_stream_map "v:0,a:0 v:1,a:1 v:2,a:2" \
  -hls_segment_filename "$OUT/v%v/s%06d.ts" "$OUT/v%v/index.m3u8" >> "$LOG" 2>&1
rc=$?
log "INF ladder: $P stopped (ffmpeg exit $rc)"
# Show over: tidy up after the players have let go
[ "$(cat "$PIDF" 2>/dev/null)" = "$$" ] && { rm -f "$PIDF"; sleep 60; rm -rf "$OUT"; }
exit 0
