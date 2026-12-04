"""Bazzy Black Switcher — run a venue's ATEM from live.bazzy.tv/switcher on an iPad or iPhone.

    iPad / iPhone ──wss──▶ /switcher/control ─┐                  ┌─▶ /switcher/station ◀──wss── bridge ──UDP 9910──▶ ATEM
    (signed-in operator)                      └── Redis pub/sub ─┘   (dials out from the venue Mac,
                                                                      e.g. NEVE-7807 at Greenhouse)

The bridge (apps/live/switcher) dials *out* to this API, so no ports or extra tunnel hostnames are
needed at the venue, and a phone on cellular can switch the show. The API runs several workers, so the
two sides meet through Redis: commands go down `sw:down:<station>`, ATEM state comes up
`sw:up:<station>`, and the last state and source list are cached so a new screen draws at once.
Without Redis (tests, a laptop) everything stays in this process.

Who may switch: admins, plus the emails in SWITCHER_OPERATORS. The bridge proves itself with
SWITCHER_STATION_KEY. Both send their credentials in the first message, never in the URL.
"""
from __future__ import annotations

import asyncio
import json
import re
import secrets
import time
from typing import Optional

import structlog
from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from jose import JWTError, jwt
from sqlalchemy import select

from app.core.config import settings
from app.db.database import AsyncSessionLocal
from app.models.models import User

router = APIRouter(prefix="/switcher", tags=["switcher"])
log = structlog.get_logger()

ONLINE_TTL = 30          # a bridge pings every 10 s; 30 s without one = offline
CACHE_TTL = 6 * 3600
HELLO_TIMEOUT = 10
COMMANDS = {"preview", "program", "cut", "auto", "ftb", "style", "stream", "record"}
SOURCE_TYPES = {"camera", "iphone", "ptz", "other"}
PTZ_PROTOS = {"sony-udp", "udp", "tcp"}      # VISCA over IP: Sony-style UDP 52381, or raw over UDP/TCP
PTZ_ACTIONS = {"move", "stop", "zoom", "home", "preset", "save"}
# A PTZ camera on the venue network: a private address or a .local name (the bridge sends it UDP/TCP)
PTZ_HOST_RE = re.compile(
    r"^(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}"
    r"|[A-Za-z0-9][A-Za-z0-9-]{0,62}\.local)$")
CAMERA_KINDS = {"void", "bool", "int8", "int16", "int32", "float"}
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")


# ── message bus: Redis across workers, or in-process ─────────────────────────────────────────────

class _MemoryBus:
    def __init__(self):
        self.kv: dict[str, tuple[str, float]] = {}
        self.subs: dict[str, set[asyncio.Queue]] = {}

    async def publish(self, ch: str, msg: str):
        for q in list(self.subs.get(ch, ())):
            q.put_nowait((ch, msg))

    async def set(self, k: str, v: str, ex: int):
        self.kv[k] = (v, time.monotonic() + ex)

    async def get(self, k: str) -> Optional[str]:
        v = self.kv.get(k)
        if not v or v[1] < time.monotonic():
            self.kv.pop(k, None)
            return None
        return v[0]

    async def delete(self, k: str):
        self.kv.pop(k, None)

    async def scan(self, prefix: str) -> list[str]:
        return [k for k in list(self.kv) if k.startswith(prefix) and await self.get(k) is not None]

    def subscribe(self, *channels: str) -> "_MemorySub":
        return _MemorySub(self, channels)


class _MemorySub:
    def __init__(self, bus: _MemoryBus, channels):
        self.bus, self.channels, self.q = bus, channels, asyncio.Queue()
        for c in channels:
            bus.subs.setdefault(c, set()).add(self.q)

    async def start(self):
        pass

    async def get(self) -> tuple[str, str]:
        return await self.q.get()

    async def close(self):
        for c in self.channels:
            self.bus.subs.get(c, set()).discard(self.q)


class _RedisBus:
    def __init__(self, r):
        self.r = r

    async def publish(self, ch, msg):
        await self.r.publish(ch, msg)

    async def set(self, k, v, ex):
        await self.r.set(k, v, ex=ex)

    async def get(self, k):
        v = await self.r.get(k)
        return v.decode() if isinstance(v, bytes) else v

    async def delete(self, k):
        await self.r.delete(k)

    async def scan(self, prefix):
        return [k.decode() if isinstance(k, bytes) else k async for k in self.r.scan_iter(match=prefix + "*")]

    def subscribe(self, *channels):
        return _RedisSub(self.r, channels)


class _RedisSub:
    def __init__(self, r, channels):
        self.ps, self.channels = r.pubsub(ignore_subscribe_messages=True), channels

    async def start(self):
        await self.ps.subscribe(*self.channels)

    async def get(self):
        while True:
            m = await self.ps.get_message(timeout=30)
            if m and m.get("type") == "message":
                ch, data = m["channel"], m["data"]
                return (ch.decode() if isinstance(ch, bytes) else ch, data.decode() if isinstance(data, bytes) else data)

    async def close(self):
        try:
            await self.ps.unsubscribe()
            await self.ps.aclose()
        except Exception:
            pass


_bus = None
_bus_lock = asyncio.Lock()


async def bus():
    global _bus
    if _bus is not None:
        return _bus
    async with _bus_lock:
        if _bus is None:
            try:
                import redis.asyncio as aioredis
                r = aioredis.from_url(settings.REDIS_URL, socket_connect_timeout=1)
                await asyncio.wait_for(r.ping(), 2)
                _bus = _RedisBus(r)
            except Exception as e:  # no Redis: one process only (fine for one worker)
                log.warning("switcher.memory_bus", reason=str(e)[:120])
                _bus = _MemoryBus()
    return _bus


def k_online(n): return f"sw:online:{n}"
def k_state(n): return f"sw:state:{n}"
def k_sources(n): return f"sw:sources:{n}"
def ch_up(n): return f"sw:up:{n}"
def ch_down(n): return f"sw:down:{n}"
CH_STATIONS = "sw:stations"


async def online_stations(b) -> list[dict]:
    out = []
    for key in await b.scan("sw:online:"):
        raw = await b.get(key)
        if raw:
            try:
                out.append(json.loads(raw))
            except ValueError:
                pass
    return sorted(out, key=lambda s: s.get("name", ""))


async def _first(ws: WebSocket) -> Optional[dict]:
    try:
        raw = await asyncio.wait_for(ws.receive_text(), HELLO_TIMEOUT)
        msg = json.loads(raw)
        return msg if isinstance(msg, dict) else None
    except Exception:
        return None


# ── the venue bridge ────────────────────────────────────────────────────────────────────────────

@router.websocket("/station")
async def station(ws: WebSocket):
    await ws.accept()
    hello = await _first(ws)
    key = settings.SWITCHER_STATION_KEY
    if not key or not hello or hello.get("type") != "hello" or not secrets.compare_digest(str(hello.get("key", "")), key):
        await ws.close(code=4401, reason="bad station key")
        return
    name = str(hello.get("name") or "studio").strip().lower()
    if not NAME_RE.match(name):
        await ws.close(code=4400, reason="station name: lowercase letters, digits and dashes")
        return
    kind = "phones" if hello.get("kind") == "phones" else "atem"
    info = {"name": name, "label": str(hello.get("label") or name)[:60], "kind": kind, "model": None, "since": int(time.time())}

    b = await bus()
    sub = b.subscribe(ch_down(name))
    await sub.start()

    async def mark_online():
        await b.set(k_online(name), json.dumps(info), ONLINE_TTL)

    await mark_online()
    await b.publish(CH_STATIONS, json.dumps({"type": "stations-changed"}))
    log.info("switcher.station_online", station=name)

    async def downstream():
        while True:
            _, msg = await sub.get()
            await ws.send_text(msg)

    pump = asyncio.create_task(downstream())
    try:
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
            except ValueError:
                continue
            t = msg.get("type") if isinstance(msg, dict) else None
            if t == "state" and isinstance(msg.get("data"), dict):
                model = msg["data"].get("model")
                if model != info["model"]:
                    info["model"] = model
                await b.set(k_state(name), raw, CACHE_TTL)
                await b.publish(ch_up(name), raw)
            elif t == "sources" and isinstance(msg.get("data"), dict):
                await b.set(k_sources(name), raw, CACHE_TTL)
                await b.publish(ch_up(name), raw)
            elif t == "mv" and isinstance(msg.get("jpg"), str) and len(msg["jpg"]) < 600_000:
                # multiview frame (the ATEM's webcam output as a JPEG): passed straight to the operators, not kept
                await b.publish(ch_up(name), raw)
            elif t == "error":
                await b.publish(ch_up(name), json.dumps({"type": "error", "message": str(msg.get("message", ""))[:300]}))
            await mark_online()  # every message (pings included) keeps it online
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        pump.cancel()
        await sub.close()
        await b.delete(k_online(name))
        await b.publish(ch_up(name), json.dumps({"type": "station", "online": False}))
        await b.publish(CH_STATIONS, json.dumps({"type": "stations-changed"}))
        log.info("switcher.station_offline", station=name)


# ── an operator's iPad or iPhone ────────────────────────────────────────────────────────────────

def _operator_emails() -> set[str]:
    return {e.strip().lower() for e in settings.SWITCHER_OPERATORS.split(",") if e.strip()}


async def _operator(token: str) -> tuple[Optional[User], str]:
    try:
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
        if payload.get("typ") is not None or not payload.get("sub"):
            return None, "signin"
    except JWTError:
        return None, "signin"
    async with AsyncSessionLocal() as db:
        user = (await db.execute(select(User).where(User.id == payload["sub"], User.is_active == True))).scalar_one_or_none()  # noqa: E712
    if not user:
        return None, "signin"
    role = getattr(user.role, "value", user.role)
    if role == "admin" or (user.email or "").lower() in _operator_emails():
        return user, ""
    return None, "not-operator"


def _clean_sources(data) -> Optional[dict]:
    src = data.get("sources") if isinstance(data, dict) else None
    if not isinstance(src, list) or len(src) > 40:
        return None
    out = []
    for s in src:
        if not isinstance(s, dict):
            return None
        try:
            inp = int(s.get("input"))
        except (TypeError, ValueError):
            return None
        url = str(s.get("previewUrl") or "").strip()[:500]
        if url and not url.startswith("https://") and not url.startswith("/hls/"):
            url = ""
        typ = s.get("type") if s.get("type") in SOURCE_TYPES else "camera"
        if 0 < inp < 65536:
            row = {"input": inp, "label": str(s.get("label") or f"Input {inp}")[:60], "type": typ, "previewUrl": url}
            if typ == "ptz" and isinstance(s.get("ptz"), dict):
                p = s["ptz"]
                host = str(p.get("host") or "").strip()
                try:
                    port = int(p.get("port") or 52381)
                except (TypeError, ValueError):
                    port = 52381
                proto = p.get("proto") if p.get("proto") in PTZ_PROTOS else "sony-udp"
                row["ptz"] = {"host": host if PTZ_HOST_RE.match(host) else "", "port": port if 0 < port < 65536 else 52381, "proto": proto}
            if typ == "iphone" and s.get("phone") is not None:
                try:
                    ph = int(s.get("phone"))
                except (TypeError, ValueError):
                    ph = 0
                if 1 <= ph <= 8:
                    row["phone"] = ph   # hybrid: phone N, shown on the ATEM through the phones input
            out.append(row)
    return {"sources": out}


def _clean_command(msg: dict) -> Optional[dict]:
    t = msg.get("type")
    if t in ("preview", "program"):
        try:
            inp = int(msg.get("input"))
            phone = int(msg.get("phone") or 0)   # hybrid: which phone on the phones input
        except (TypeError, ValueError):
            return None
        if not (0 <= inp < 65536 and 0 <= phone <= 8):
            return None
        return {"type": t, "input": inp, **({"phone": phone} if phone else {})}
    if t == "camera":   # 📷 camera control through the ATEM (Blackmagic camera control protocol)
        try:
            inp, cat, param = int(msg.get("input")), int(msg.get("cat")), int(msg.get("param"))
            values = [float(v) for v in (msg.get("values") or [])][:4]
        except (TypeError, ValueError):
            return None
        kind = msg.get("kind")
        if not (1 <= inp <= 64 and 0 <= cat <= 15 and 0 <= param <= 31) or kind not in CAMERA_KINDS:
            return None
        if any(abs(v) > 10_000_000 for v in values):
            return None
        if kind in ("int8", "int16", "int32"):
            values = [int(v) for v in values]
        return {"type": t, "input": inp, "cat": cat, "param": param, "kind": kind, "values": values,
                "relative": bool(msg.get("relative"))}
    if t == "ptz":   # pan / tilt / zoom / presets on a PTZ camera (VISCA over IP, sent by the bridge)
        action = msg.get("action")
        try:
            inp = int(msg.get("input"))
            pan, tilt, zoom = (max(-1.0, min(1.0, float(msg.get(k) or 0))) for k in ("pan", "tilt", "zoom"))
            n = int(msg.get("n") or 0)
        except (TypeError, ValueError):
            return None
        if action not in PTZ_ACTIONS or not 1 <= inp <= 64 or not 0 <= n <= 15:
            return None
        return {"type": t, "input": inp, "action": action, "pan": pan, "tilt": tilt, "zoom": zoom, "n": n}
    if t == "audio":   # Phones: which phone carries the sound (0 = follows the picture)
        try:
            inp = int(msg.get("input"))
        except (TypeError, ValueError):
            return None
        return {"type": t, "input": inp} if 0 <= inp <= 8 else None
    if t == "style":
        try:
            st = int(msg.get("style"))
        except (TypeError, ValueError):
            return None
        return {"type": t, "style": st} if 0 <= st <= 4 else None
    if t in ("stream", "record"):
        return {"type": t, "on": bool(msg.get("on"))}
    if t in ("cut", "auto", "ftb"):
        return {"type": t}
    return None


@router.websocket("/control")
async def control(ws: WebSocket):
    await ws.accept()
    hello = await _first(ws)
    if not hello or hello.get("type") != "auth":
        await ws.close(code=4401)
        return
    user, why = await _operator(str(hello.get("token") or ""))
    if not user:
        await ws.send_text(json.dumps({"type": "denied", "reason": why}))
        await ws.close(code=4403)
        return

    b = await bus()
    who = user.display_name or user.email
    current: Optional[str] = None
    sub = None
    stations_sub = b.subscribe(CH_STATIONS)
    await stations_sub.start()
    send_lock = asyncio.Lock()

    async def send(obj):
        async with send_lock:
            await ws.send_text(obj if isinstance(obj, str) else json.dumps(obj))

    async def send_stations():
        await send({"type": "stations", "stations": await online_stations(b), "current": current})

    async def attach(name: Optional[str]):
        nonlocal current, sub
        if sub:
            await sub.close()
            sub = None
        current = name
        await send_stations()
        if not name:
            return
        sub = b.subscribe(ch_up(name))
        await sub.start()
        online = await b.get(k_online(name)) is not None
        await send({"type": "station", "online": online})
        for k in (k_sources(name), k_state(name)):
            cached = await b.get(k)
            if cached:
                await send(cached)

    async def pick_default() -> Optional[str]:
        want = str(hello.get("station") or "").lower()
        names = [s["name"] for s in await online_stations(b)]
        return want if want in names or (want and NAME_RE.match(want)) else (names[0] if names else None)

    async def upstream():
        # The subscription object changes when the operator picks another station, so poll it.
        while True:
            s = sub
            if s is None:
                await asyncio.sleep(0.2)
                continue
            try:
                _, msg = await asyncio.wait_for(s.get(), 1)
            except asyncio.TimeoutError:
                continue
            if s is sub:
                await send(msg)

    async def station_list():
        while True:
            await stations_sub.get()
            if current and await b.get(k_online(current)) is not None:
                await send({"type": "station", "online": True})
            await send_stations()

    await send({"type": "hello", "user": who})
    await attach(await pick_default())
    tasks = [asyncio.create_task(upstream()), asyncio.create_task(station_list())]
    try:
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(msg, dict):
                continue
            t = msg.get("type")
            if t == "select":
                name = str(msg.get("station") or "").lower()
                await attach(name if NAME_RE.match(name) else None)
                continue
            if t == "stations":
                await send_stations()
                continue
            if not current or await b.get(k_online(current)) is None:
                await send({"type": "error", "message": "The switcher is offline: check the bridge on the venue Mac."})
                continue
            if t == "sources":
                clean = _clean_sources(msg.get("data"))
                if clean is None:
                    await send({"type": "error", "message": "Those sources couldn't be saved."})
                    continue
                cmd = {"type": "sources", "data": clean}
            elif t == "show":
                # Phones: mix this show. The bridge gets the stream key it needs to publish the program.
                show = await _open_show(str(msg.get("id") or ""))
                if not show:
                    await send({"type": "error", "message": "That show isn't open any more."})
                    continue
                cmd = {"type": "show", "show": {"id": show.id, "title": show.title, "pid": show.playback_id, "key": show.stream_key}}
            else:
                cmd = _clean_command(msg)
                if cmd is None:
                    continue
            if cmd["type"] in ("stream", "record", "ftb", "sources", "show"):
                log.info("switcher.command", station=current, by=user.email, cmd=cmd["type"], on=cmd.get("on"))
            cmd["by"] = who
            await b.publish(ch_down(current), json.dumps(cmd))
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        for t in tasks:
            t.cancel()
        if sub:
            await sub.close()
        await stations_sub.close()


# ── Bazzy Live feeds as switcher sources (e.g. Larix phones streaming to Bazzy Live) ─────────────

from datetime import datetime, timedelta  # noqa: E402
from fastapi import Depends, HTTPException  # noqa: E402
from app.core.security import get_current_user  # noqa: E402
from app.models.models import Title, LiveState, ContentStatus  # noqa: E402
from app.api.routes.live import PASS_TYPE  # noqa: E402


@router.get("/feeds")
async def feeds(current_user: User = Depends(get_current_user)):
    """Every stream on air right now (a phone running Larix, a studio Mac, the ATEM itself), with a
    watch pass, so the switcher can show each one in a tile and an operator can map it to an input."""
    role = getattr(current_user.role, "value", current_user.role)
    if role != "admin" and (current_user.email or "").lower() not in _operator_emails():
        raise HTTPException(403, "Switcher operators only")
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(
            select(Title).where(Title.live_state == LiveState.ON_AIR, Title.status == ContentStatus.LIVE)
        )).scalars().all()
    exp = datetime.utcnow() + timedelta(hours=settings.PLAYBACK_TOKEN_HOURS)
    return [
        {
            "id": t.id,
            "title": t.title,
            "performer": t.performer_name,
            "playback_id": t.playback_id,
            "hls_url": f"{settings.LIVE_HLS_BASE}/live/{t.playback_id}/index.m3u8",
            "token": jwt.encode({"typ": PASS_TYPE, "uid": current_user.id, "pid": t.playback_id, "exp": exp},
                                settings.SECRET_KEY, algorithm=settings.ALGORITHM),
        }
        for t in rows if t.playback_id
    ]


async def _open_show(title_id: str) -> Optional[Title]:
    if not title_id:
        return None
    async with AsyncSessionLocal() as db:
        t = (await db.execute(select(Title).where(Title.id == title_id))).scalar_one_or_none()
    if not t or not t.playback_id or not t.stream_key or t.status != ContentStatus.LIVE or t.live_state == LiveState.ENDED:
        return None
    return t


def phone_rtmp_url() -> str:
    alts = [u.strip() for u in settings.INGEST_RTMP_ALT_URLS.split(",") if u.strip()]
    for u in (settings.PHONE_RTMP_URL, settings.INGEST_RTMP_PUBLIC_URL, *alts, settings.INGEST_RTMP_URL):
        if u and "127.0.0.1" not in u and "localhost" not in u:
            return u.rstrip("/")
    return settings.INGEST_RTMP_URL.rstrip("/")


@router.get("/shows")
async def shows(current_user: User = Depends(get_current_user)):
    """Bazzy Black · Phones: open shows to mix, each with a watch pass (for the phone tiles) and the
    Larix links that make a phone camera 1, 2, 3… of that show."""
    role = getattr(current_user.role, "value", current_user.role)
    if role != "admin" and (current_user.email or "").lower() not in _operator_emails():
        raise HTTPException(403, "Switcher operators only")
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(
            select(Title).where(Title.status == ContentStatus.LIVE, Title.live_state != LiveState.ENDED,
                                Title.playback_id.isnot(None), Title.stream_key.isnot(None))
        )).scalars().all()
    exp = datetime.utcnow() + timedelta(hours=settings.PLAYBACK_TOKEN_HOURS)
    server = phone_rtmp_url()
    out = []
    for t in sorted(rows, key=lambda r: (getattr(r.live_state, "value", r.live_state) != "on_air", r.title or "")):
        out.append({
            "id": t.id,
            "title": t.title,
            "performer": t.performer_name,
            "live_state": getattr(t.live_state, "value", t.live_state),
            "playback_id": t.playback_id,
            "token": jwt.encode({"typ": PASS_TYPE, "uid": current_user.id, "pid": t.playback_id, "exp": exp},
                                settings.SECRET_KEY, algorithm=settings.ALGORITHM),
            "cameras": [f"{server}/{t.playback_id}_cam{n}?key={t.stream_key}" for n in range(1, 9)],
        })
    return out
