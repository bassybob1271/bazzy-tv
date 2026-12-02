# Bazzy Chat

Zoom / Google Meet-style video meetings at **chat.bazzy.tv**, the fourth app on the Bazzy TV platform.

Bazzy Chat runs on the **same engine as Bazzy Live**: the same Next.js site shell, the same backend
(`apps/video/backend`), one account, one wallet and one sign-in. The difference is the media path. A show
is one stage to many viewers (RTMP in, HLS out, seconds of delay is fine). A meeting is everyone talking to
everyone in under half a second, so meeting audio and video run on **LiveKit**, an open-source WebRTC server.

| Folder | What |
|---|---|
| `web/` | The Chat site (Next.js): meetings home, scheduler, lobby, meeting room |
| `livekit/` | Config for a self-hosted LiveKit server (optional; LiveKit Cloud works too) |
| `apps/video/backend/app/api/routes/chat.py` | Meetings API: create, schedule, join passes, host controls |

## What it does

- **New meeting** (instant) or **Schedule** (title, time, guests on/off) → a link like `chat.bazzy.tv/m/kq7-mxpa-4bn`
- **Lobby**: camera preview, mic/camera on/off, pick devices; guests type a name, members join as themselves
- **Room**: gallery grid with a gold ring on whoever's talking, screen share (spotlight + strip), in-meeting chat,
  people list, raise hand, copy invite, leave
- **Music mode**: turns off echo cancellation, noise suppression and auto gain and sends full-band stereo, so
  instruments and playback come through clean (use headphones)
- **Host**: lock the room, allow/stop guests, remove someone, end the meeting for everyone

Pricing isn't set yet: meetings are free for now. Credits hook in at `create_meeting` / `join_meeting` in `chat.py`.

## Switching it on

The site works without a meeting server and says "meetings switch on soon". To switch it on, put four values in
`apps/video/.env`, then rebuild:

```bash
CHAT_SITE_URL=https://chat.bazzy.tv
LIVEKIT_URL=wss://<your-project>.livekit.cloud      # what browsers connect to
LIVEKIT_API_KEY=...
LIVEKIT_API_SECRET=...
docker compose up -d --build api chat-web
```

**Option A — LiveKit Cloud (recommended to start).** Free tier, no ports to open, works through any firewall.
Create a project at cloud.livekit.io and copy its URL, key and secret.

**Option B — self-host on the Mac mini.** `docker compose --profile chat-server up -d livekit`, then set
`LIVEKIT_URL=wss://meet.bazzy.tv` and `LIVEKIT_API_URL=http://livekit:7880`. The Cloudflare tunnel can carry the
signalling (`meet.bazzy.tv → localhost:7880`) but **not the media**: WebRTC needs UDP 50000–50100 and TCP 7881
forwarded on the router to the mini. Same caveat as the ATEM: Docker Desktop on a Mac can be awkward with UDP.

## Cloudflare tunnel

Add `chat.bazzy.tv → http://localhost:3002` (and `meet.bazzy.tv → http://localhost:7880` if self-hosting), then
flip `chat.open` to `true` in `apps/hub/index.html` so the homepage door says **Open**.

## Menus

Chat is linked, in gold, from every Bazzy header and ☰ menu: Bazzy TV, Bazzy Live, the bazzy.tv homepage
(nav, a fourth door, hero button, footer) and Chat's own header. BazzyBox's header lives in the `Stowage` repo
and needs the same link (`https://chat.bazzy.tv`, label "Chat", gold `#F5C842`).
