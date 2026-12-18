# Roof swap: the AI mini goes up to the Greenhouse, the old mini comes down

**The idea:** the Bazzy AI mini (M5 Pro, 64 GB) moves up to the roof next to the ATEM and does all the heavy work. The old mini (M4, 16 GB) comes downstairs as the standby machine.

**One machine, three shifts:**

| When | The AI mini does |
|---|---|
| Daytime | BazzyAI (heavy AI work) |
| Show | Streaming: ingest, encoding, the switcher, replays. **Nobody uses BazzyAI.** |
| After the show | Color and edit in Resolve, then Publish to Live Concerts |

The website (bazzy.tv, video, live, music, chat) and BazzyBox run on it all the time. They're light.

## Why everything goes on the AI mini

Splitting jobs between two Macs is what caused the 502s that come and go. When two machines run a connector for the same Cloudflare tunnel, Cloudflare sends each visitor to whichever machine it picks, whether that machine serves the address or not:

- the main bazzy.tv tunnel runs on both minis today
- the second tunnel (ingest.bazzy.tv, switcher.bazzy.tv, box/live.bazzy.io) is bundled with BazzyBox in `io.bazzy.stack`

With everything on the AI mini, each tunnel has exactly one connector and the problem is gone.

## Who does what after the swap

| | AI mini, on the roof | Old mini, downstairs |
|---|---|---|
| Website + database | ✔ (already there) | — |
| Streaming: MediaMTX, ingest tunnel, switcher bridge, phones mixer, reel | ✔ (moves up) | off |
| BazzyBox (box.bazzy.tv, Mazzy links) | ✔ (moves up) | off |
| BazzyAI | ✔ daytime | — |
| Resolve | ✔ after shows | — |
| Cloudflare tunnels | all of them | **none** |
| LiveKit (meet.bazzy.tv) | — | stays for now |
| Nightly copy of the database + BazzyBox data | — | ✔ standby |

## 0. Before moving anything (from home, no downtime)

1. Make sure no show is On Air.
2. Back up both machines.

   On the **AI mini**:
   ```
   cd ~/"Bazzy TV/bazzy-tv/apps/video" && docker compose -p bazzy-video exec -T postgres pg_dump -U bazzy bazzy_video | gzip > ~/Desktop/before-roof-swap.sql.gz
   ```
   On the **old mini** (BazzyBox's database and settings):
   ```
   cd ~/Stowage && tar czf ~/Desktop/bazzybox-before-roof-swap.tgz .env data deploy/cloudflared
   scp ~/Desktop/bazzybox-before-roof-swap.tgz greenmini@100.83.192.125:Desktop/
   ```
   That copy goes over Tailscale, and it can sit on the AI mini's Desktop until step 3.

## 1. Move the hardware

- **AI mini → roof.** Plug it into the ATEM the way the old mini is wired now, plus a display, keyboard and mouse for Resolve.
  - **Network check:** the old mini has one Ethernet port. If the ATEM takes it directly, the internet arrives over Wi-Fi. Put the ATEM and the AI mini on the same switch instead, so both are wired.
  - **Heat:** keep it out of direct sun, with air around it. A hot Mac mini slows itself down, and a slower machine means a stuttering stream.
- **Old mini → downstairs**, wired to the downstairs network.

**10G between the floors.** The NAS stays downstairs, where both editors use it:
```
NAS ─10G─ YuanLey (downstairs) ═══10G═══ Omada SFP+ slot 1 (roof)
                                          Omada SFP+ slot 2 ─10G─ AI mini
```
- Each SFP+ slot needs a **10GBASE-T SFP+ module** (SFP+ to RJ45), so that's two modules. They run hot, so give them air.
- The cable between floors must not go through the small 4-port switch upstairs, which caps the speed.
- Check after plugging in: on the AI mini, System Settings → Network → Ethernet → Details → Hardware shows **10GBase-T**; the NAS's network page shows 10G (if that model has a 10G port).
- 10G needs Cat6a, or Cat6 for runs under about 55 m.

Tailscale addresses don't change when a machine moves: AI mini 100.83.192.125, old mini 100.64.112.6.

## 2. Turn everything off on the old mini

On the **old mini**:
```
for j in io.bazzy.stack tv.bazzy.switcher tv.bazzy.switcher.phones tv.bazzy.ingest tv.bazzy.reel tv.bazzy.syncrecordings; do launchctl bootout gui/$(id -u)/$j 2>/dev/null; done
docker stop bazzy-tv-tunnel 2>/dev/null; docker update --restart=no bazzy-tv-tunnel 2>/dev/null
pgrep -fl cloudflared || echo "no tunnels here ✓"
```
`bootout` stops a job only until the next login. To keep them off for good, move their `.plist` files out of `~/Library/LaunchAgents` into a folder called `off-on-old-mini`.

Downtime starts here for BazzyBox, Mazzy links and ingest. It ends at step 3.

## 3. Turn streaming and BazzyBox on, on the AI mini

First put the old mini's BazzyBox data in place. The files are already in B2, so only the database and settings move. Then turn the jobs on. `io.bazzy.stack` is BazzyBox plus the ingest/switcher tunnel.

On the **AI mini**:
```
cd ~/Stowage && git checkout main && git pull
mv data data.ai-mini-old 2>/dev/null; tar xzf ~/Desktop/bazzybox-before-roof-swap.tgz -C ~/Stowage
bash deploy/mac-mini/setup.sh                       # builds and starts io.bazzy.stack
bash deploy/mac-mini/auto-update.sh install         # keeps it current, and holds off while a show is on air
curl -s localhost:8787/api/health                   # {"ok":true}

cd ~/"Bazzy TV/bazzy-tv"
bash apps/video/deploy/mac-mini/ai-mini-streaming-off.sh undo      # switcher, phones mixer, ingest, reel back on
sed -i '' '/^MEDIAMTX_INTERNAL_URL=/d' apps/video/.env               # the Live site reads HLS from this Mac again
(cd apps/video && docker compose -p bazzy-video up -d --build live-web)
bash apps/live/mediamtx/native/start.sh                              # should say it reports to this Mac's API
bash apps/live/deploy/switcher-bridge.sh
```
If `setup.sh` asks you to log in to Cloudflare, copy `~/.cloudflared/` from the old mini to the AI mini first. It holds the tunnel's keys.

Then point box.bazzy.tv at this Mac. In `~/.cloudflared/config-bazzy-tv.yml`, the box line should read:
```
  - hostname: box.bazzy.tv
    service: http://host.docker.internal:8787
```
Then restart the tunnel: `docker restart bazzy-tv-tunnel`

In Cloudflare → **bazzy.tv** → DNS, **box** must point at the main bazzy.tv tunnel. That's what it points at today, so check it and leave it alone. In the **bazzy.io** zone, delete the junk record `box.bazzy.tv.bazzy.io`.

## 4. BazzyAI: release memory between questions (optional)

```
launchctl setenv OLLAMA_KEEP_ALIVE 0
```
Quit and reopen Ollama. Each answer then releases the model's ~20–25 GB right away, instead of holding it for 5 minutes. Questions take a few extra seconds to start.

## 5. Test

Run these from a phone on cellular data, so you're outside the studio network:

- [ ] bazzy.tv, video, live, music, chat load: **reload each 5 times, with no 502s**
- [ ] box.bazzy.tv, reloaded 5 times: no 502s; a Mazzy link plays
- [ ] A short ATEM test stream: the show goes On Air, plays on live.bazzy.tv, **End show** works, and the replay appears
- [ ] switcher.bazzy.tv switches the ATEM
- [ ] BazzyBox → right-click a video → **Publish…** → Bazzy TV opens with it filled in
- [ ] Resolve opens and plays a 4K timeline while nothing else is running

## Undo

On the **AI mini**: `bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/ai-mini-streaming-off.sh"` (streaming off again), and stop BazzyBox.

On the **old mini**: log out and back in, or move the `.plist` files back. Its BazzyBox database was never changed, so undo loses only what happened on the AI mini since the swap.
