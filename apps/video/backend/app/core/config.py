"""Bazzy Video — Application Configuration"""
from pydantic_settings import BaseSettings
from functools import lru_cache
from typing import List, Optional


class Settings(BaseSettings):
    # App
    APP_NAME: str = "Bazzy TV"
    APP_VERSION: str = "1.0.0"
    DEBUG: bool = False
    SECRET_KEY: str = "change-me-in-production"
    ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60 * 24 * 30  # 30 days; signing out clears it from the browser

    # Database
    DATABASE_URL: str = "postgresql+asyncpg://bazzy:bazzy@localhost:5432/bazzy_video"
    REDIS_URL: str = "redis://localhost:6379/0"

    # Stripe
    STRIPE_SECRET_KEY: str = ""
    STRIPE_PUBLISHABLE_KEY: str = ""
    STRIPE_WEBHOOK_SECRET: str = ""
    STRIPE_CONNECT_CLIENT_ID: str = ""

    # Video storage: Backblaze B2 (S3-compatible)
    STORAGE_BACKEND: str = "b2"
    B2_ENDPOINT: str = ""          # e.g. https://s3.us-east-005.backblazeb2.com
    B2_REGION: str = ""            # e.g. us-east-005 (read from the endpoint when empty)
    B2_BUCKET: str = "bazzyvideo"  # B2 S3 API needs lowercase
    B2_KEY_ID: str = ""
    B2_APP_KEY: str = ""
    B2_PUBLIC_URL: str = ""        # CDN in front of the bucket, e.g. https://bazzyvideo.b-cdn.net (Bunny)
                                   # empty = players get presigned B2 links (bucket can stay private)
    B2_URL_TTL_SECONDS: int = 6 * 3600      # lifetime of presigned segment links
    STREAM_TOKEN_TTL_SECONDS: int = 6 * 3600
    # x264 speed: veryfast keeps a feature film under a few hours on the Mac mini's 2-core workers.
    TRANSCODE_PRESET: str = "veryfast"
    UPLOAD_DIR: str = "/tmp/bazzy_uploads"  # volume shared by the api and worker containers

    # OCI Storage (legacy, unused)
    OCI_NAMESPACE: str = ""
    OCI_BUCKET_HOT: str = "bazzy-video-hot"
    OCI_BUCKET_COLD: str = "bazzy-video-cold"
    OCI_REGION: str = "us-ashburn-1"

    # Cloudflare
    CF_ACCOUNT_ID: str = ""
    CF_STREAM_TOKEN: str = ""
    CF_ZONE_ID: str = ""

    # Credit Economy — $10 = 1,000 credits
    CREDITS_PER_DOLLAR: int = 100          # 100 cr per $1
    CREDITS_RENT_DEFAULT: int = 200        # 200 cr to rent a title
    CREDITS_BUY_DEFAULT: int = 800         # 800 cr to own a title
    CREDITS_STREAM_PER_MIN: int = 1        # 1 cr per minute watched

    # Payout waterfall
    PLATFORM_PROCESSING_FEE_PCT: float = 0.03   # 3% payment processing
    PLATFORM_DELIVERY_FEE_PCT: float = 0.07     # 7% CDN/delivery
    FILMMAKER_SHARE_PCT: float = 0.80            # 80% of net
    PLATFORM_OPS_PCT: float = 0.10              # 10% platform ops
    RESERVE_POOL_PCT: float = 0.10              # 10% reserve
    MIN_PAYOUT_USD: float = 25.00
    # New earnings wait this long before they can go to a bank, so a stolen card or a quick refund shows up
    # first. They can be spent inside Bazzy straight away.
    EARNINGS_HOLD_DAYS: int = 7

    # Public address of the website (the Next.js app, which proxies /api). Used to build
    # OAuth redirect URIs and the post-login redirect, e.g. https://video.bazzy.tv
    PUBLIC_URL: str = "http://localhost:3000"
    # The Bazzy Live website (same API, its own look): sign-ins started there return there.
    LIVE_SITE_URL: str = "http://localhost:3001"
    # The Bazzy Chat website (video meetings): sign-ins started there return there.
    CHAT_SITE_URL: str = "http://localhost:3002"
    # Bazzy Music (music.bazzy.tv): sign-ins started there return there.
    MUSIC_SITE_URL: str = "http://localhost:3003"
    # Bazzy staff (the upper-level team): Admin on every artist's back end plus the platform overview.
    # Accounts with the admin role count too. Comma-separated emails, set on the server, never in the repo.
    BAZZY_STAFF_EMAILS: str = ""
    # The heat map hides any city with fewer listeners than this, so no one can be singled out.
    MUSIC_MAP_MIN_LISTENERS: int = 10
    # Where new accounts and buying credits are off (app/core/regions.py). "EU" covers all its countries. Empty: open everywhere.
    CLOSED_COUNTRIES: str = "EU,UK"
    # Before launch: true shows the waitlist in place of Bazzy Music sign-up (invited people still get in).
    MUSIC_WAITLIST_ONLY: bool = False
    # Extra sites artists may link to in fan messages, comma-separated (bazzy.tv and the big music sites always work).
    MUSIC_LINK_HOSTS: str = ""
    MUSIC_PLAY_CREDITS: int = 3            # default price of one listen ($0.03); replays free for 24 hours
    MUSIC_BUY_CREDITS: int = 99            # default price to keep a song
    MUSIC_PREVIEW_SEC: int = 30            # free preview for anyone, before paying
    MUSIC_LOCAL_DIR: str = "/tmp/bazzy_uploads/music"   # where songs and artwork go when B2 isn't configured
    MAZZY_HOSTS: str = "box.bazzy.tv,box.bazzy.io"      # BazzyBox hosts whose Mazzy links can be imported
    # Bazzy Switch's own address (the Bazzy Live site under another name); empty = LIVE_SITE_URL.
    SWITCHER_SITE_URL: str = "https://switcher.bazzy.tv"

    # Bazzy Chat meetings run on LiveKit (WebRTC SFU). LIVEKIT_URL is what browsers connect to
    # (wss://…); LIVEKIT_API_URL is how this API reaches it (empty = LIVEKIT_URL with http/https).
    # Self-hosted on the Mac mini or LiveKit Cloud: both just need these four values.
    LIVEKIT_URL: str = ""
    LIVEKIT_API_URL: str = ""
    LIVEKIT_API_KEY: str = ""
    LIVEKIT_API_SECRET: str = ""
    CHAT_MAX_PARTICIPANTS: int = 100
    CHAT_TOKEN_HOURS: int = 6
    # Pricing (1 credit = $0.01). Free meetings run this long; the host's wallet pays to keep going.
    CHAT_FREE_MINUTES: int = 30
    CHAT_GRACE_MINUTES: int = 2           # after time's up, before the room closes (time to tap "keep going")
    CHAT_PASS_CREDITS: int = 599          # Chat Pass: 30 days with no time limit, no auto-renew
    CHAT_PASS_DAYS: int = 30
    CHAT_DAY_TIMEZONE: str = "America/New_York"   # one free meeting per host per day; the day turns at midnight here

    # Bazzy Live ingest: the ATEM streams RTMP to MediaMTX, viewers watch HLS.
    # INGEST_RTMP_URL is what artists type into ATEM Software Control.
    INGEST_RTMP_URL: str = "rtmp://ingest.bazzy.tv/live"
    # More addresses for the same ingest, comma-separated, shown under the main one: e.g. the mini's
    # name for other Macs in the studio (rtmp://Greens-Mac-mini-9.local/live). The ATEM needs an IP address.
    INGEST_RTMP_ALT_URLS: str = ""
    # A public address phones can reach from anywhere (cellular or any Wi-Fi), e.g. rtmp://stream.bazzy.tv/live:
    # a DNS-only record to the router, with port 1935 forwarded to the Mac mini. Empty = phones on the studio Wi-Fi only.
    INGEST_RTMP_PUBLIC_URL: str = ""
    # Where band phones send their cameras for Bazzy Switch · Phones (Larix), e.g. rtmp://192.168.1.7/live on
    # the home/studio Wi-Fi. Empty = INGEST_RTMP_PUBLIC_URL, then the first INGEST_RTMP_ALT_URLS, then INGEST_RTMP_URL.
    PHONE_RTMP_URL: str = ""
    # SRT in (MediaMTX :8890/udp), for encoders on shaky internet like a YoloBox: e.g. srt://srt.bazzy.tv:8890,
    # a DNS-only name to the studio router with UDP 8890 forwarded to the Mac running MediaMTX. Empty = not offered.
    INGEST_SRT_URL: str = ""
    INGEST_SRT_LATENCY_MS: int = 2000     # how much packet loss SRT can hide; viewers see this much more delay
    LIVE_HLS_BASE: str = "/hls"           # browser path to MediaMTX's HLS server
    # The quality ladder's file server (abr-serve.py beside MediaMTX), e.g. http://100.x.x.x:8899. Set = while a
    # show's 1080/720/480 ladder is running, viewers get it (at LIVE_HLS_BASE/abr/…); otherwise the single stream.
    LIVE_ABR_INTERNAL_URL: str = ""
    # Bunny CDN in front of the live HLS (app/services/live_cdn.py). All three set = viewers watch through
    # Bunny; any empty = straight from the studio (the old way).
    LIVE_CDN_URL: str = ""                # the pull zone's address, e.g. https://cdn-live.bazzy.tv
    LIVE_CDN_TOKEN_KEY: str = ""          # pull zone → Security → Token Authentication key
    LIVE_CDN_ORIGIN_SECRET: str = ""      # Bunny's Edge Rule sends it to the origin as "Authorization: Bearer …"
    VAULT_DIR: str = "/vault"                   # bazzy.tv/vault files (kept out of git)
    VAULT_EMAILS: str = ""                      # who can open the vault (comma-separated; set in .env)
    LIVE_RECORDINGS_DIR: str = "/recordings"   # MediaMTX's recordings (mounted read-only)
    LIVE_REPLAYS_DIR: str = "/replays"         # replays built from them when a show ends
    MEDIAMTX_HOOK_SECRET: str = ""        # shared secret for MediaMTX → API callbacks
    PLAYBACK_TOKEN_HOURS: int = 8         # how long a viewer's stream pass lasts
    # Free taster: anyone with a show's link (not signed in) watches this many seconds, then is asked to
    # make a free account. On until the date below (6 months from Dec 20 2026); empty turns it off.
    ANON_PREVIEW_SECONDS: int = 30
    ANON_PREVIEW_UNTIL: str = "2027-06-20"
    # A live show is free, or its ticket is at least the minimum. At $10 the platform keeps about 20% after the
    # artist's share, the card fee and video delivery. Joining once it's on air costs the same as the ticket.
    CREDITS_TICKET_DEFAULT: int = 1000    # a show ticket (includes 30 days of replay)
    CREDITS_TICKET_MIN: int = 1000        # lowest price for a paid ticket ($10)
    CREDITS_REPLAY: int = 500             # 30 days of a paid show's replay once it has ended ($5); also the least a recorded show can cost

    # Bazzy Switch: the ATEM bridge at a venue (apps/live/switcher) dials in with this key, and
    # operators switch from live.bazzy.tv/switcher on an iPad or iPhone. Empty = the switcher relay is off.
    SWITCHER_STATION_KEY: str = ""
    # Who may switch besides admins: comma-separated Bazzy account emails (e.g. the venue's director).
    SWITCHER_OPERATORS: str = ""

    # Outgoing mail (verification links, split invites). Google Workspace: smtp.gmail.com:587 with an
    # app password. Empty SMTP_HOST logs messages instead of sending them.
    SMTP_HOST: str = ""
    SMTP_PORT: int = 587
    SMTP_USER: str = ""
    SMTP_PASSWORD: str = ""
    EMAIL_FROM: str = "Bazzy TV <hello@bazzy.tv>"
    EMAIL_REPLY_TO: str = "hello@bazzy.tv"      # where replies go: the sender is a no-reply address
    EMAIL_VERIFY_TTL_HOURS: int = 72

    # Texts from Bazzy to people who agreed (app/services/texts.py), through a Twilio Messaging Service.
    # Nothing is sent until TEXTS_ON is true and all three values are set (deploy/mac-mini/set-twilio.sh).
    TEXTS_ON: bool = False
    TWILIO_ACCOUNT_SID: str = ""
    TWILIO_AUTH_TOKEN: str = ""
    TWILIO_MESSAGING_SERVICE_SID: str = ""
    TEXT_COST_USD: float = 0.013          # rough cost of one part, Twilio plus the carrier's fee: only for the estimate staff see
    TEXT_WELCOMES_A_DAY: int = 300        # a flood of fake sign-ups can't run up the bill

    # Sign in with Google (Google Cloud console → OAuth client ID, type "Web application").
    # Authorized redirect URI: {PUBLIC_URL}/api/v1/auth/oauth/google/callback
    GOOGLE_CLIENT_ID: str = ""
    GOOGLE_CLIENT_SECRET: str = ""

    # Sign in with Apple (developer.apple.com → Identifiers → Services ID; Keys → Sign in with Apple key).
    # Return URL: {PUBLIC_URL}/api/v1/auth/oauth/apple/callback (Apple requires https).
    APPLE_CLIENT_ID: str = ""        # the Services ID, e.g. tv.bazzy.signin
    APPLE_TEAM_ID: str = ""
    APPLE_KEY_ID: str = ""
    APPLE_PRIVATE_KEY: str = ""      # contents of the .p8 file; literal \n sequences are accepted

    # Apps that may "Sign in with Bazzy TV" (OAuth 2.0 authorization code + PKCE), as JSON:
    # [{"client_id":"bazzybox","client_secret":"…","name":"BazzyBox",
    #   "redirect_uris":["https://box.bazzy.tv/api/auth/bazzy/callback"],"trusted":true}]
    # trusted = first-party app: skip the consent screen.
    OAUTH_CLIENTS: List[dict] = []
    OAUTH_CODE_TTL_SECONDS: int = 300
    OAUTH_ACCESS_TOKEN_TTL_SECONDS: int = 900

    # CORS
    ALLOWED_ORIGINS: List[str] = [
        "http://localhost:3000",
        "https://video.bazzy.tv",
        "https://live.bazzy.tv",
        "https://box.bazzy.tv",
        "https://chat.bazzy.tv",
        "https://music.bazzy.tv",
        "https://switcher.bazzy.tv",
        "https://bazzy.tv",
        "https://www.bazzyvideo.com",
    ]

    class Config:
        env_file = ".env"
        case_sensitive = True


@lru_cache()
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
