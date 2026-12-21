"""Bazzy Live through Bunny CDN.

Without Bunny, every viewer pulls the show straight from the studio Mac (MediaMTX), so the studio's
upload caps the audience at a handful of people. With a Bunny pull zone in front, Bunny fetches each
playlist and segment from the studio once (origin shield + request coalescing) and serves everyone
from its edge.

    ATEM ─RTMP─▶ MediaMTX (studio) ─HLS─▶ live.bazzy.tv/hls (origin) ─▶ Bunny pull zone ─▶ viewers

Access stays ticket-only:
  • Viewers: the API hands each ticket holder a Bunny URL signed for that show's folder only
    (/live/<playback_id>/), path-style so every segment request carries it. Bunny checks it at the edge.
  • Bunny → origin: an Edge Rule adds "Authorization: Bearer <LIVE_CDN_ORIGIN_SECRET>" to origin
    requests; MediaMTX hands it to /live/ingest/auth, which lets it read open shows.
  • Public previews (live/<id>_preview) and the off-air reel skip the token via an Edge Rule.

Signing follows bunny.net Advanced Token Authentication (HMAC-SHA256, "HS256-" tokens); the test vector
in tests/test_live_cdn.py comes from BunnyWay/BunnyCDN.TokenAuthentication.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import time
from typing import Optional
from urllib.parse import quote

from app.core.config import settings


def enabled() -> bool:
    return bool(settings.LIVE_CDN_URL and settings.LIVE_CDN_TOKEN_KEY)


def _token(key: str, token_path: str, expires: int) -> str:
    # message = signature_path + expires + signing_data; with a token_path the signature path is the
    # token_path and signing_data is "token_path=<path>" (the only other signed parameter we use)
    msg = f"{token_path}{expires}token_path={token_path}".encode()
    digest = hmac.new(key.encode(), msg, hashlib.sha256).digest()
    return "HS256-" + base64.urlsafe_b64encode(digest).decode().rstrip("=")


def sign_dir(base: str, key: str, folder: str, file: str, expires: int) -> str:
    """Path-style signed URL: <base>/bcdn_token=…&token_path=…&expires=…<folder><file>.
    Players resolve segment URLs relative to the playlist, so segments inherit the token."""
    folder = "/" + folder.strip("/") + "/"
    tok = _token(key, folder, expires)
    return f"{base.rstrip('/')}/bcdn_token={tok}&token_path={quote(folder, safe='')}&expires={expires}{folder}{file}"


def show_url(playback_id: str, hours: Optional[int] = None, abr: bool = False) -> str:
    """Signed playlist URL for one show, good for the pass length (rounded up to the hour so the
    same viewer keeps one URL and Bunny's cache key stays stable). abr: the 1080/720/480 ladder."""
    hrs = hours or settings.PLAYBACK_TOKEN_HOURS
    expires = (int(time.time()) // 3600 + 1 + hrs) * 3600
    if abr:
        return sign_dir(settings.LIVE_CDN_URL, settings.LIVE_CDN_TOKEN_KEY, f"/abr/live/{playback_id}/", "master.m3u8", expires)
    return sign_dir(settings.LIVE_CDN_URL, settings.LIVE_CDN_TOKEN_KEY, f"/live/{playback_id}/", "index.m3u8", expires)


def preview_url(playback_id: str) -> str:
    """The public on-air preview (token skipped by an Edge Rule on *_preview/*)."""
    return f"{settings.LIVE_CDN_URL.rstrip('/')}/live/{playback_id}_preview/index.m3u8"


def is_origin(token: str) -> bool:
    s = settings.LIVE_CDN_ORIGIN_SECRET
    return bool(s) and bool(token) and hmac.compare_digest(token, s)
