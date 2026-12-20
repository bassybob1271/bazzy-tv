# Bazzy TV

**Bazzy TV is the platform. Bazzy Video, Bazzy Live, BazzyBox, Bazzy Chat and Bazzy Music run on it.**
One account, one wallet and one storage layer, shared by all five.

| App | What it is | Folder | Storage bucket | Status |
|-----|-----------|--------|----------------|--------|
| **bazzy.tv** | Landing page linking all four apps | [`apps/hub`](apps/hub) | — | Static, ready for Cloudflare Pages |
| **Bazzy Video** | Co-op streaming site — rent, buy, filmmakers keep 80% | [`apps/video`](apps/video) | `bazzyvideo` | Working: FastAPI + Next.js + Docker, B2 upload → HLS → playback |
| **Bazzy Live** | Live events and streams | [`apps/live`](apps/live) | `bazzylive` | Running from the `Stowage` repo (`Stowage/apps/live`) — to be imported here |
| **BazzyBox** | No-lock-in file storage for filmmakers and musicians | [`apps/box`](apps/box) | `bazzybox` | Running from the `Stowage` repo (its root) — to be imported here |
| **Bazzy Switch** | Switcher: run the ATEM from an iPad or iPhone at switcher.bazzy.tv | [`apps/live/switcher`](apps/live/switcher) | — | Built: bridge on the Mac mini + page on Bazzy Live |
| **Bazzy Chat** | Zoom/Meet-style video meetings, on Bazzy Live's engine + LiveKit | [`apps/chat`](apps/chat) | — | Built: Next.js site + meetings API; needs LiveKit keys to switch on |
| **Bazzy Music** | Releases with full credits, publishing and splits; fans pay per listen and everyone on the record is paid at once | [`apps/music`](apps/music) | `bazzyvideo` (`music/`) | Built: Next.js site + music API; needs the tunnel entry to switch on |

## Layout

```
bazzy-tv/
├─ apps/
│  ├─ hub/       bazzy.tv landing page
│  ├─ video/      Bazzy Video (moved here from the bazzy-video repo, full history kept)
│  ├─ live/       Bazzy Live (from Stowage/apps/live)
│  ├─ box/        BazzyBox (from the Stowage repo root)
│  ├─ chat/       Bazzy Chat (video meetings)
│  └─ music/      Bazzy Music (releases, credits, splits, pay per listen)
├─ platform/      Shared backend: accounts & sign-in, credits/wallet, Stripe, B2 storage, admin
├─ packages/ui/   Shared look: navbar, player, cards, brand
├─ infra/         Docker, Railway, Cloudflare Tunnel (from Stowage/deploy/cloudflared), Mac mini
├─ scripts/       Repo tooling (e.g. importing Stowage)
└─ docs/
```

## What's shared (and where it lives today)

| Shared piece | Today | Moving to |
|---|---|---|
| Accounts, Sign in with Google/Apple, “Sign in with Bazzy TV” for other apps | `apps/video/backend/app/api/routes/{auth,social,provider}.py`, `core/security.py` | `platform/auth` |
| Credits, wallet, Stripe, payout waterfall | `apps/video/backend/app/services/credit_service.py`, `routes/wallet.py` | `platform/wallet` |
| Backblaze B2 storage (S3 API) | `apps/video/backend/app/services/storage.py` | `platform/storage` (one module, one bucket per app) |
| Admin & review | `apps/video/backend/app/api/routes/admin.py` | `platform/admin` |
| Navbar, player, cards, brand | `apps/video/frontend/src/components` | `packages/ui` |

Bazzy Video's backend is already the platform's account service: Bazzy Live and BazzyBox sign in through it
("Sign in with Bazzy TV", OAuth 2.0 + PKCE). Box and Live look like Node/Next.js apps, so the platform is shared as a
**service they call**, not a library they import. See [docs/ROADMAP.md](docs/ROADMAP.md).

## Working on it

Keep your copy **outside iCloud-synced folders** (Desktop / Documents) — iCloud corrupts git's files.

```bash
mkdir -p ~/Developer && cd ~/Developer
git clone https://github.com/bassybob1271/bazzy-tv.git
cd bazzy-tv/apps/video && cp .env.example .env   # add your keys
docker compose up -d --build                      # site: http://localhost:3000
```

Mac mini (production): see [infra/README.md](infra/README.md).

## License

Proprietary. All rights reserved. © Bazzy Live LLC.
