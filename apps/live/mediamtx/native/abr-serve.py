#!/usr/bin/env python3
"""Bazzy Live quality ladder, served: the 1080/720/480 renditions ladder.sh writes, behind the same passes as
MediaMTX's own HLS. Every request is checked by the Bazzy API exactly like a MediaMTX read (a viewer's ticket
pass as ?jwt=, or Bunny's origin key as Authorization: Bearer), and the answer is remembered for 20 seconds.

    BAZZY_HOOK_SECRET=… python3 abr-serve.py <root>/abr <api url> [port 8899]

The hook secret comes in the environment, never on the command line, so it doesn't show in the process list.

The Live site proxies /hls/abr/ here (ABR_INTERNAL_URL), Bunny pulls the same address. Standard library only.
"""
import hmac
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT, API = sys.argv[1], sys.argv[2].rstrip("/")
PORT = int(sys.argv[3]) if len(sys.argv) > 3 else 8899
SECRET = os.environ.pop("BAZZY_HOOK_SECRET", "")
if not SECRET:
    sys.exit("abr-serve: BAZZY_HOOK_SECRET is not set")
PATH_RE = re.compile(r"^/live/([a-f0-9]{6,64})/((?:v[0-2]/)?[A-Za-z0-9_.-]+\.(?:m3u8|ts))$")
TYPES = {".m3u8": "application/vnd.apple.mpegurl", ".ts": "video/mp2t"}
_cache: dict[tuple[str, str, str], tuple[float, bool]] = {}


def allowed(pid: str, query: str, bearer: str, ip: str) -> bool:
    key = (pid, query, bearer)
    hit = _cache.get(key)
    if hit and hit[0] > time.time():
        return hit[1]
    body = json.dumps({"action": "read", "path": f"live/{pid}", "query": query, "token": bearer,
                       "ip": ip, "protocol": "hls"}).encode()
    req = urllib.request.Request(f"{API}/api/v1/live/ingest/auth?secret={urllib.parse.quote(SECRET)}", data=body,
                                 headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            ok = 200 <= r.status < 300
    except urllib.error.HTTPError:
        ok = False
    except Exception:
        return False          # API unreachable: deny, but don't remember it
    _cache[key] = (time.time() + 20, ok)
    if len(_cache) > 5000:
        _cache.clear()
    return ok


class Handler(BaseHTTPRequestHandler):
    server_version = "bazzy-abr"

    def log_message(self, *a):  # quiet: one line per request would flood the ingest log
        pass

    def _serve(self, head: bool):
        u = urllib.parse.urlsplit(self.path)
        m = PATH_RE.match(u.path)
        if not m:
            return self.send_error(404)
        pid, rel = m.groups()
        auth = self.headers.get("Authorization", "")
        bearer = auth[7:] if auth.lower().startswith("bearer ") else ""
        # The Bazzy API itself asks "is there a ladder?" with the hook secret
        internal = hmac.compare_digest(self.headers.get("X-Bazzy-Internal", ""), SECRET)
        if not internal and not allowed(pid, u.query, bearer, self.client_address[0]):
            return self.send_error(401)
        f = os.path.join(ROOT, "live", pid, rel)
        try:
            with open(f, "rb") as fh:
                data = fh.read()
        except OSError:
            return self.send_error(404)
        ext = os.path.splitext(f)[1]
        if ext == ".m3u8" and u.query:
            # Carry the viewer's pass on to the playlists and segments this one points at (Safari's own
            # player, unlike hls.js, won't add it by itself)
            sep = lambda uri: "&" if "?" in uri else "?"
            data = "\n".join(l if (not l.strip() or l.startswith("#")) else f"{l}{sep(l)}{u.query}"
                              for l in data.decode().splitlines()).encode() + b"\n"
        self.send_response(200)
        self.send_header("Content-Type", TYPES[ext])
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-cache" if ext == ".m3u8" else "public, max-age=60")
        self.end_headers()
        if not head:
            self.wfile.write(data)

    def do_GET(self):
        self._serve(False)

    def do_HEAD(self):
        self._serve(True)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Range")
        self.end_headers()


if __name__ == "__main__":
    os.makedirs(os.path.join(ROOT, "live"), exist_ok=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
