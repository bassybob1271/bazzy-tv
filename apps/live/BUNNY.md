# Bazzy Live on Bunny CDN

Without Bunny, every viewer pulls the show straight from the studio Mac, so the studio's upload
(Optimum, 35–40 Mbps) caps a show at a handful of viewers. With Bunny in front, Bunny takes **one copy**
from the studio and serves everyone else from its edge.

```
ATEM ─RTMP─▶ MediaMTX (studio) ─HLS─▶ live.bazzy.tv/hls (origin) ─▶ Bunny pull zone ─▶ viewers
```

Tickets still matter: the API gives each ticket holder a Bunny address signed for that show only
(`app/services/live_cdn.py`), and Bunny refuses anyone without one. Previews and the off-air reel stay public.

## 1. Bunny: pull zone (once)

Dashboard → **CDN → Add Pull Zone**

| Setting | Value |
|---|---|
| Name | `bazzy-live` (gives `bazzy-live.b-cdn.net`) |
| Origin URL | `https://live.bazzy.tv/hls` |
| Tier | Standard |

Then in the pull zone:

- **Origin → Origin Shield**: on, the region nearest New York. **Request Coalescing**: on.
  (These two are what keep the studio sending one copy, however many people watch.)
- **Caching → General**: Ignore query strings on.
- **Headers → CORS**: on, for `m3u8, ts, mp4, m4s`.
- **Security → Token Authentication**: on. Copy the key: that's `LIVE_CDN_TOKEN_KEY`.

## 2. Bunny: edge rules

| Rule | Action | Condition |
|---|---|---|
| Origin pass | **Set Request Header** `Authorization` = `Bearer <LIVE_CDN_ORIGIN_SECRET>` | Request URL matches `*` |
| Playlists fresh | **Override Cache Time** 2 seconds | Request URL matches `*.m3u8` |
| Segments | **Override Cache Time** 3600 seconds | Request URL matches `*.ts`, `*.mp4`, `*.m4s` |
| Public previews | **Disable Token Authentication** | Request URL matches `*/live/*_preview/*`, `*/reel/*` |

Make `LIVE_CDN_ORIGIN_SECRET` with `openssl rand -hex 24`.

## 3. Address: cdn-live.bazzy.tv

- Bunny pull zone → **Hostnames** → add `cdn-live.bazzy.tv`.
- Cloudflare DNS for bazzy.tv → **CNAME** `cdn-live` → `bazzy-live.b-cdn.net`, **DNS only (grey cloud)**.
- Back in Bunny → **Activate SSL** on the hostname, and **Force SSL**.

## 4. Bazzy server (the Bazzy AI mini)

In `apps/video/.env`:

```
LIVE_CDN_URL=https://cdn-live.bazzy.tv
LIVE_CDN_TOKEN_KEY=<from step 1>
LIVE_CDN_ORIGIN_SECRET=<from step 2>
```

Then `docker compose up -d api` in `apps/video`. Empty any of the three to go back to serving from the studio.

## 5. Test before a show

1. Go live with a test show (ATEM or OBS).
2. Origin check (from any Mac): `curl -s -o /dev/null -w "%{http_code}\n" -H "Authorization: Bearer <LIVE_CDN_ORIGIN_SECRET>" https://live.bazzy.tv/hls/live/<playback_id>/index.m3u8` should print 200.
3. Open the show on live.bazzy.tv with a ticket: the player's requests go to `cdn-live.bazzy.tv/bcdn_token=…`.
4. Without a ticket, `https://cdn-live.bazzy.tv/live/<playback_id>/index.m3u8` gets 403 from Bunny.
