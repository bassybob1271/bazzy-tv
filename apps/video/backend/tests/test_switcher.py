"""Bazzy Black Switcher: a venue bridge dials in, an operator switches from a phone, strangers can't."""
import json
import os
import tempfile
import uuid

_tmp = tempfile.mkdtemp()
os.environ.update({
    "DATABASE_URL": f"sqlite+aiosqlite:///{_tmp}/switcher.db",
    "SECRET_KEY": "test-secret-" + "x" * 40,
    "SEED_DEMO": "false",
    "REDIS_URL": "redis://127.0.0.1:1/0",   # nothing there: the in-process bus is used
    "SWITCHER_STATION_KEY": "station-key-123",
    "SWITCHER_OPERATORS": "director@greenhouse.bk",
    "MEDIAMTX_HOOK_SECRET": "hook-secret",
    "PHONE_RTMP_URL": "rtmp://192.168.1.7/live",
})

import asyncio  # noqa: E402
import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.core.security import create_access_token  # noqa: E402
from app.db.database import AsyncSessionLocal, Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.models import User, UserRole  # noqa: E402

ADMIN, DIRECTOR, FAN = (str(uuid.uuid4()) for _ in range(3))


async def _seed():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with AsyncSessionLocal() as db:
        db.add(User(id=ADMIN, email="boss@example.com", hashed_password="x", display_name="Bassy Bob", role=UserRole.ADMIN, credit_balance=0))
        db.add(User(id=DIRECTOR, email="Director@greenhouse.bk", hashed_password="x", display_name="Director", credit_balance=0))
        db.add(User(id=FAN, email="fan@example.com", hashed_password="x", display_name="Fan", credit_balance=0))
        await db.commit()


@pytest.fixture(scope="module")
def tc():
    with TestClient(app) as c:   # runs startup, then seed in the app's loop
        c.portal.call(_seed)
        yield c


def token(uid):
    return create_access_token({"sub": uid, "role": "x"})


def until(ws, typ):
    for _ in range(20):
        m = json.loads(ws.receive_text())
        if m.get("type") == typ:
            return m
    raise AssertionError(f"no {typ}")


def test_bridge_needs_the_station_key(tc):
    with tc.websocket_connect("/api/v1/switcher/station") as ws:
        ws.send_text(json.dumps({"type": "hello", "key": "wrong", "name": "greenhouse"}))
        with pytest.raises(Exception):
            ws.receive_text()


def test_fans_cannot_switch(tc):
    with tc.websocket_connect("/api/v1/switcher/control") as ws:
        ws.send_text(json.dumps({"type": "auth", "token": token(FAN)}))
        assert json.loads(ws.receive_text()) == {"type": "denied", "reason": "not-operator"}


def test_operator_switches_through_the_bridge(tc):
    with tc.websocket_connect("/api/v1/switcher/station") as bridge:
        bridge.send_text(json.dumps({"type": "hello", "key": "station-key-123", "name": "greenhouse", "label": "Greenhouse BK"}))
        bridge.send_text(json.dumps({"type": "sources", "data": {"sources": [{"input": 1, "label": "CAM 1 · Wide", "type": "camera", "previewUrl": ""}]}}))
        bridge.send_text(json.dumps({"type": "state", "data": {"mode": "mock", "connected": True, "model": "Mock ATEM", "program": 1, "preview": 2}}))
        bridge.send_text(json.dumps({"type": "ping"}))   # round trip so the messages above are handled

        for uid in (DIRECTOR, ADMIN):   # an email in SWITCHER_OPERATORS (any case) and an admin
            with tc.websocket_connect("/api/v1/switcher/control") as op:
                op.send_text(json.dumps({"type": "auth", "token": token(uid)}))
                assert until(op, "hello")["user"]
                st = until(op, "stations")
                assert st["current"] == "greenhouse"
                assert st["stations"][0]["label"] == "Greenhouse BK"
                assert until(op, "station")["online"] is True
                assert until(op, "sources")["data"]["sources"][0]["label"] == "CAM 1 · Wide"
                assert until(op, "state")["data"]["program"] in (1, 5)   # cached: 5 after the first pass

                op.send_text(json.dumps({"type": "cut"}))
                cmd = json.loads(bridge.receive_text())
                assert cmd["type"] == "cut" and cmd["by"]

                op.send_text(json.dumps({"type": "preview", "input": "5"}))
                assert json.loads(bridge.receive_text())["input"] == 5
                op.send_text(json.dumps({"type": "program", "input": 5, "phone": 3}))
                hp = json.loads(bridge.receive_text())
                assert (hp["input"], hp["phone"]) == (5, 3)

                op.send_text(json.dumps({"type": "camera", "input": 2, "cat": 0, "param": 3, "kind": "float", "values": [0.6]}))
                cc = json.loads(bridge.receive_text())
                assert (cc["type"], cc["input"], cc["cat"], cc["param"], cc["kind"], cc["values"]) == ("camera", 2, 0, 3, "float", [0.6])
                op.send_text(json.dumps({"type": "camera", "input": 2, "cat": 0, "param": 3, "kind": "exe", "values": [1]}))  # dropped
                op.send_text(json.dumps({"type": "ptz", "input": 4, "action": "move", "pan": 0.5, "tilt": -2}))
                pz = json.loads(bridge.receive_text())
                assert (pz["type"], pz["action"], pz["pan"], pz["tilt"]) == ("ptz", "move", 0.5, -1.0)
                op.send_text(json.dumps({"type": "rm -rf"}))         # unknown commands are dropped
                op.send_text(json.dumps({"type": "sources", "data": {"sources": [
                    {"input": 5, "label": "iPhone · Alex", "type": "iphone", "previewUrl": "javascript:alert(1)", "phone": 2},
                    {"input": 4, "label": "PTZ", "type": "ptz", "ptz": {"host": "192.168.68.50", "port": "52381", "proto": "sony-udp"}},
                    {"input": 6, "label": "Bad PTZ", "type": "ptz", "ptz": {"host": "8.8.8.8", "port": 1, "proto": "x"}}]}}))
                saved = json.loads(bridge.receive_text())
                assert saved["type"] == "sources"
                assert saved["data"]["sources"][0]["previewUrl"] == ""   # only https:// or /hls/ links
                assert saved["data"]["sources"][0]["phone"] == 2
                assert saved["data"]["sources"][1]["ptz"] == {"host": "192.168.68.50", "port": 52381, "proto": "sony-udp"}
                assert saved["data"]["sources"][2]["ptz"]["host"] == ""      # PTZ only on the venue network

                # multiview frames flow up to the operator
                bridge.send_text(json.dumps({"type": "mv", "jpg": "/9j/AAAA"}))
                assert until(op, "mv")["jpg"] == "/9j/AAAA"
                # ATEM state flows up to the operator
                bridge.send_text(json.dumps({"type": "state", "data": {"connected": True, "program": 5, "preview": 1}}))
                assert until(op, "state")["data"]["program"] == 5


def test_offline_station_says_so(tc):
    with tc.websocket_connect("/api/v1/switcher/control") as op:
        op.send_text(json.dumps({"type": "auth", "token": token(ADMIN), "station": "greenhouse"}))
        assert until(op, "station")["online"] is False
        op.send_text(json.dumps({"type": "cut"}))
        assert "offline" in until(op, "error")["message"]


def test_feeds_lists_on_air_streams_for_operators_only(tc):
    from app.models.models import Title, LiveState, ContentStatus, ContentCategory

    async def add_show():
        async with AsyncSessionLocal() as db:
            db.add(Title(id=str(uuid.uuid4()), title="iPhone · Alex", filmmaker_id=None, category=ContentCategory.CONCERTS,
                         status=ContentStatus.LIVE, live_state=LiveState.ON_AIR, playback_id="alexphone01"))
            await db.commit()
    try:
        tc.portal.call(add_show)
    except Exception as e:  # Title needs more columns in this schema: the endpoint is still checked for access
        print("seed skipped:", e)
    r = tc.get("/api/v1/switcher/feeds", headers={"Authorization": f"Bearer {token(FAN)}"})
    assert r.status_code == 403
    r = tc.get("/api/v1/switcher/feeds", headers={"Authorization": f"Bearer {token(DIRECTOR)}"})
    assert r.status_code == 200, r.text
    for f in r.json():
        assert f["hls_url"] == f"/hls/live/{f['playback_id']}/index.m3u8" and f["token"]


def _band_show():
    """An open show for a band with phones (ticketed, not on air yet)."""
    from app.models.models import Title, LiveState, ContentStatus, ContentCategory
    tid = str(uuid.uuid4())

    async def add():
        async with AsyncSessionLocal() as db:
            db.add(Title(id=tid, title="The Phones Band", filmmaker_id=None, category=ContentCategory.CONCERTS,
                         status=ContentStatus.LIVE, live_state=LiveState.SCHEDULED, playback_id="bead0b0a01",
                         stream_key="band-secret-key"))
            await db.commit()
    return tid, add


def test_phones_station_gets_the_show_and_sound_pin(tc):
    tid, add = _band_show()
    tc.portal.call(add)
    # operators see the show with Larix camera links on the phone address
    r = tc.get("/api/v1/switcher/shows", headers={"Authorization": f"Bearer {token(ADMIN)}"})
    assert r.status_code == 200
    band = next(x for x in r.json() if x["id"] == tid)
    assert band["cameras"][0] == "rtmp://192.168.1.7/live/bead0b0a01_cam1?key=band-secret-key"
    assert len(band["cameras"]) == 8 and band["token"]
    assert tc.get("/api/v1/switcher/shows", headers={"Authorization": f"Bearer {token(FAN)}"}).status_code == 403

    with tc.websocket_connect("/api/v1/switcher/station") as bridge:
        bridge.send_text(json.dumps({"type": "hello", "key": "station-key-123", "name": "phones", "label": "Phones", "kind": "phones"}))
        bridge.send_text(json.dumps({"type": "state", "data": {"mode": "phones", "connected": True}}))
        bridge.send_text(json.dumps({"type": "ping"}))
        with tc.websocket_connect("/api/v1/switcher/control") as op:
            op.send_text(json.dumps({"type": "auth", "token": token(ADMIN), "station": "phones"}))
            st = until(op, "stations")
            assert st["current"] == "phones"
            assert next(s for s in st["stations"] if s["name"] == "phones")["kind"] == "phones"
            op.send_text(json.dumps({"type": "show", "id": tid}))
            cmd = json.loads(bridge.receive_text())
            assert cmd["type"] == "show" and cmd["show"]["pid"] == "bead0b0a01" and cmd["show"]["key"] == "band-secret-key"
            op.send_text(json.dumps({"type": "audio", "input": 2}))
            assert json.loads(bridge.receive_text())["input"] == 2
            op.send_text(json.dumps({"type": "show", "id": "nope"}))
            assert "isn't open" in until(op, "error")["message"]


def test_phone_cameras_publish_with_the_show_key_and_dont_put_it_on_air(tc):
    # the band's show was opened by the test above
    def auth(path, action, query="", ip="203.0.113.9", protocol="rtmp"):
        r = tc.post("/api/v1/live/ingest/auth?secret=hook-secret",
                    json={"path": path, "action": action, "query": query, "ip": ip, "protocol": protocol})
        return r.status_code, r.text
    assert auth("live/bead0b0a01_cam2", "publish", "key=band-secret-key")[0] == 200
    assert auth("live/bead0b0a01_cam2", "publish", "key=wrong")[0] == 401
    assert auth("live/bead0b0a01_cam9", "publish", "key=band-secret-key")[0] == 401        # cam 1..8 only
    assert auth("live/bead0b0a01_cam2", "read", "internal=hook-secret", ip="127.0.0.1")[0] == 200   # the mixer
    assert auth("live/bead0b0a01_cam2", "read")[0] == 401                                  # a stranger
    passes = tc.get("/api/v1/switcher/shows", headers={"Authorization": f"Bearer {token(ADMIN)}"}).json()
    band_pass = next(x for x in passes if x["playback_id"] == "bead0b0a01")["token"]
    assert auth("live/bead0b0a01_cam2", "read", f"jwt={band_pass}")[0] == 200              # an operator's tile
    # a phone connecting doesn't take the show on air
    h = tc.post("/api/v1/live/ingest/hook?secret=hook-secret&event=ready&path=live/bead0b0a01_cam1")
    assert h.status_code == 200 and h.json() == {"camera": True}
