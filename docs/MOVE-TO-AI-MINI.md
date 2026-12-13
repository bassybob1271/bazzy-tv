# Moving the Bazzy server to the AI mini

Today the **old mini** (Green's Mac mini, M4 16 GB, upstairs by the ATEM) runs everything. After the move:

| Old mini (streaming) — Tailscale 100.64.112.6 | AI mini (server) — Tailscale 100.83.192.125 |
|---|---|
| MediaMTX ingest (RTMP 1935, HLS 8888) | Postgres, Redis, API, workers |
| Bazzy Black switcher bridge + phones | Bazzy TV, Music, Live, Chat sites, bazzy.tv home |
| Reel, ingest tunnel (ingest.bazzy.tv, switcher.bazzy.tv) | The bazzy-tv tunnel (all web addresses) |
| BazzyBox (8787) | |
| LiveKit (meet.bazzy.tv) — stays for now | |

The two Macs talk over **Tailscale** (private, works across the two networks):

- Old mini → API: stream key checks, on-air/off-air signals, switcher bridge → `http://100.83.192.125:8000`
- AI mini → old mini: Live site plays HLS from `http://100.64.112.6:8888`; tunnel sends box.bazzy.tv → `100.64.112.6:8787`, meet.bazzy.tv → `100.64.112.6:7880`
- Recordings copy old mini → AI mini every 15 s (rsync over ssh) so replays still build

Data to move: database (~70 MB) and uploaded media (~1.6 GB). Do it when nothing is on air. Total downtime: about 10 minutes.

## 0. Before the day (no downtime)

0. **AI mini**: turn off the streaming jobs it inherited from the clone (they split ingest.bazzy.tv,
   switcher.bazzy.tv and live/box.bazzy.io between the two Macs; the old mini keeps them):
   ```
   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/ai-mini-streaming-off.sh"
   ```
   Afterwards `pgrep -fl cloudflared` on the AI mini shows only `bazzy-ai.yml` (ai.bazzy.tv).
   `… ai-mini-streaming-off.sh undo` puts them back.
1. Merge the PR that adds `BAZZY_API_URL` and `sync-recordings.sh`; both minis auto-update.
2. **AI mini**: System Settings → General → Sharing → turn on **Remote Login**.
3. **Old mini**: give it a key for the AI mini (once):
   ```
   [ -f ~/.ssh/id_ed25519 ] || ssh-keygen -t ed25519 -N "" -f ~/.ssh/id_ed25519
   ssh-copy-id greenmini@100.83.192.125
   ssh greenmini@100.83.192.125 echo ok        # prints ok without asking a password
   ```
4. Check from the AI mini that the old mini's ports answer over Tailscale:
   ```
   curl -s -o /dev/null -w "HLS %{http_code}\n" http://100.64.112.6:8888/
   curl -s -o /dev/null -w "Box %{http_code}\n" http://100.64.112.6:8787/
   ```
   Any number back (even 404) is fine; "000" means a firewall is blocking it.
   Then the same from inside Docker (the Live site and the tunnel run in containers):
   ```
   docker run --rm curlimages/curl -s -o /dev/null -w "from Docker: %{http_code}\n" http://100.64.112.6:8888/
   ```

## 1. Back up both databases (no downtime)

On the **AI mini** (keeps whatever landed there while it shared the tunnel):
```
cd ~/"Bazzy TV/bazzy-tv/apps/video" && docker compose -p bazzy-video exec -T postgres pg_dump -U bazzy bazzy_video | gzip > ~/Desktop/ai-mini-db-before-move.sql.gz
```
The public-domain classics were imported into the AI mini's database only. First stop any running
classics import (Ctrl+C in its Terminal), then save their library entries; the films are already on B2
and the file sits in the uploads volume, which the database swap doesn't touch:
```
docker compose -p bazzy-video exec -T api python -m app.pd_library --export-classics /tmp/bazzy_uploads/classics-export.json
```

## 2. Stop the old mini's server (downtime starts)

On the **old mini**:
```
cd ~/"Bazzy TV/bazzy-tv/apps/video"
docker stop bazzy-tv-tunnel
docker compose -p bazzy-video stop api worker beat frontend live-web chat-web music-web hub
docker compose -p bazzy-video exec -T postgres pg_dump -U bazzy bazzy_video | gzip > ~/Desktop/bazzy-db-move.sql.gz
docker run --rm -v bazzy-video_media_uploads:/m -v ~/Desktop:/out alpine tar czf /out/bazzy-media-move.tgz -C /m .
scp ~/Desktop/bazzy-db-move.sql.gz ~/Desktop/bazzy-media-move.tgz .env greenmini@100.83.192.125:Desktop/
```
(LiveKit, MediaMTX, BazzyBox, switcher keep running.)

## 3. Load it on the AI mini

On the **AI mini**:
```
cd ~/"Bazzy TV/bazzy-tv/apps/video"
cp .env .env.ai-mini-before-move && cp ~/Desktop/.env .env
printf 'MEDIAMTX_INTERNAL_URL=http://100.64.112.6:8888\n' >> .env
grep '^TRANSCODE_' .env.ai-mini-before-move >> .env     # keep the AI mini's worker sizing
docker compose -p bazzy-video stop api worker beat
docker compose -p bazzy-video exec -T postgres psql -U bazzy -d postgres -c "DROP DATABASE bazzy_video WITH (FORCE);" -c "CREATE DATABASE bazzy_video OWNER bazzy;"
gunzip -c ~/Desktop/bazzy-db-move.sql.gz | docker compose -p bazzy-video exec -T postgres psql -q -U bazzy -d bazzy_video
docker run --rm -v bazzy-video_media_uploads:/m -v ~/Desktop:/in alpine sh -c "cd /m && tar xzf /in/bazzy-media-move.tgz"
docker compose -p bazzy-video up -d --build live-web      # the HLS address is built into the Live site
docker compose -p bazzy-video up -d --force-recreate
```
Note: the copied `.env` keeps the old mini's `POSTGRES_PASSWORD`. If the AI mini's Postgres was created with a different one, put the AI mini's value back in `.env` (from `.env.ai-mini-before-move`) before `up -d`.

Check: `curl -s localhost:8000/api/v1/auth/providers` → `{"google":true,"apple":true}`.

Put the classics back into the moved database, and restart any that were mid-conversion:
```
docker compose -p bazzy-video exec -T api python -m app.pd_library --import-classics /tmp/bazzy_uploads/classics-export.json
bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/import-classics.sh" --retry
```
Then the classics import can carry on (`import-classics.sh --go …`) and `--publish` puts films live on bazzy.tv.

## 4. Point the tunnel at the AI mini

On the **AI mini**, edit `~/.cloudflared/config-bazzy-tv.yml` so the two addresses that stay on the old mini go there:
```
  - hostname: box.bazzy.tv
    service: http://100.64.112.6:8787
  - hostname: meet.bazzy.tv
    service: http://100.64.112.6:7880
```
(the rest stay `http://host.docker.internal:…`), then:
```
docker update --restart=unless-stopped bazzy-tv-tunnel && docker start bazzy-tv-tunnel
```
On the **old mini**, keep its copy off: `docker update --restart=no bazzy-tv-tunnel`

## 5. Point the old mini's streaming at the AI mini

On the **old mini**:
```
cd ~/"Bazzy TV/bazzy-tv"
printf 'BAZZY_API_URL=http://100.83.192.125:8000\nBAZZY_RECORDINGS_DEST=greenmini@100.83.192.125:Bazzy\\ TV/recordings/\n' >> apps/video/.env
bash apps/live/mediamtx/native/start.sh               # says "Reports to the Bazzy API at http://100.83.192.125:8000"
bash apps/live/mediamtx/native/sync-recordings.sh install
bash apps/live/deploy/switcher-bridge.sh             # re-dials the API on the AI mini
bash apps/video/deploy/mac-mini/auto-update.sh uninstall   # the server code now updates on the AI mini only
```
On the **AI mini**: `bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/auto-update.sh" install`

Downtime ends when step 4's tunnel starts.

## 6. Test

- video / music / live / chat / bazzy.tv load; sign in with Google and Apple; Admin shows
- A short test stream from the ATEM: show goes on air, plays on live.bazzy.tv, ends, replay appears
- Switcher at switcher.bazzy.tv switches the ATEM
- box.bazzy.tv opens BazzyBox

## Undo (any time)

On the **AI mini**: `docker stop bazzy-tv-tunnel && docker update --restart=no bazzy-tv-tunnel`
On the **old mini**:
```
cd ~/"Bazzy TV/bazzy-tv/apps/video"
sed -i '' '/^BAZZY_API_URL=/d;/^BAZZY_RECORDINGS_DEST=/d' .env
docker compose -p bazzy-video up -d && docker update --restart=unless-stopped bazzy-tv-tunnel && docker start bazzy-tv-tunnel
bash ../live/mediamtx/native/start.sh && bash ../live/deploy/switcher-bridge.sh
```
The old mini's database was never changed by the move, so undo loses only what happened on the AI mini since.

## After it's settled

- Compare `ai-mini-db-before-move.sql.gz` against the real data for sign-ups/purchases that landed on the AI mini while both minis shared the tunnel (before Dec 12), and carry those over.
- Later: move LiveKit (meet.bazzy.tv) too, once the AI mini's router has its UDP ports forwarded.
