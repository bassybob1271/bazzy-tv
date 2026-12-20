#!/usr/bin/env python3
"""Bazzy Switch · Phones — the mixer.

Phones stream to Bazzy Live with Larix (live/<show>_cam1 … _cam8 on this Mac's MediaMTX). This mixes
them into the show's program (live/<show>?key=…), so a band needs no ATEM: just phones, and someone
cutting the show from switcher.bazzy.tv.

    phone 1 ─▶ MediaMTX live/<id>_cam1 ─▶ camera pipeline ─▶ ┐
    phone 2 ─▶ MediaMTX live/<id>_cam2 ─▶ camera pipeline ─▶ ├▶ mixer (cut / mix / dip / fade) ─▶ output ─▶ live/<id>
    …                                                        ┘   sound pinned to one phone

Each camera and the output run as their own GStreamer pipelines, joined by inter elements, so a phone
dropping (cellular!) never stalls the show: its slot holds the last picture for a moment, then the
"back in a moment" slate shows until the phone is back, and the camera pipeline keeps retrying.

The bridge (../server.js) drives this over stdin/stdout, one JSON object per line.
  in:  {"type":"cams","base":"rtmp://127.0.0.1:1935/live/<id>_cam","query":"?internal=…","count":4}
       {"type":"take","input":2,"style":"mix|dip|cut","ms":1000}      input 1..8
       {"type":"ftb","on":true}   {"type":"audio","input":0}           0 = sound follows the picture
       {"type":"output","url":"rtmp://127.0.0.1:1935/live/<id>?key=…"} or {"type":"output","url":null}
  out: {"type":"ready"}  {"type":"cam","input":2,"online":true}
       {"type":"output","state":"live|connecting|off","error":…}  {"type":"take","input":2,"done":true}
       {"type":"log","message":…}
"""
import json
import os
import shutil
import subprocess
import sys
import threading

import gi

gi.require_version("Gst", "1.0")
from gi.repository import GLib, Gst  # noqa: E402

W, H, FPS = int(os.environ.get("MIX_WIDTH", 1280)), int(os.environ.get("MIX_HEIGHT", 720)), 30
MAX_CAMS = 8
HOLD_NS = int(float(os.environ.get("MIX_HOLD_SECONDS", 2)) * Gst.SECOND)   # last picture held this long
RETRY_MS = 3000
VIDEO_KBPS = int(os.environ.get("MIX_VIDEO_KBPS", 4500))
# NDI: the program goes out on the network as one NDI source (e.g. into a YoloBox NDI input), and with
# MIX_NDI_EACH=1 every phone also goes out as its own source. Needs NDI's runtime (libndi) installed.
NDI_NAME = os.environ.get("MIX_NDI", "").strip()            # e.g. "Bazzy Phones"; empty = off
NDI_EACH = os.environ.get("MIX_NDI_EACH", "") in ("1", "true", "yes")

Gst.init(None)
_out_lock = threading.Lock()
# GStreamer's own RTMP readers don't get along with MediaMTX, so ffmpeg reads each phone (no re-encode)
# and hands it over through a pipe.
FFMPEG = os.environ.get("FFMPEG") or shutil.which("ffmpeg") or "/opt/homebrew/bin/ffmpeg"


def emit(**msg):
    with _out_lock:
        sys.stdout.write(json.dumps(msg) + "\n")
        sys.stdout.flush()


def log(m):
    emit(type="log", message=str(m)[:300])


def has(name):
    return Gst.ElementFactory.find(name) is not None


def encoder_desc():
    pref = os.environ.get("MIX_ENCODER", "")
    kf = FPS * 2
    options = {
        # Apple's hardware encoder (Mac mini): no CPU load
        "vtenc_h264_hw": f"vtenc_h264_hw realtime=true allow-frame-reordering=false bitrate={VIDEO_KBPS} max-keyframe-interval={kf}",
        "vtenc_h264": f"vtenc_h264 realtime=true allow-frame-reordering=false bitrate={VIDEO_KBPS} max-keyframe-interval={kf}",
        "x264enc": f"x264enc tune=zerolatency speed-preset=veryfast bitrate={VIDEO_KBPS} key-int-max={kf} bframes=0",
    }
    order = ([pref] if pref in options else []) + ["vtenc_h264_hw", "vtenc_h264", "x264enc"]
    for name in order:
        if has(name):
            return name, options[name]
    raise SystemExit("no H.264 encoder (install gstreamer with vtenc or x264)")


def aac_desc():
    for name, desc in (("avenc_aac", "avenc_aac bitrate=160000"), ("fdkaacenc", "fdkaacenc bitrate=160000"),
                       ("voaacenc", "voaacenc bitrate=160000")):
        if has(name):
            return desc
    raise SystemExit("no AAC encoder (gst-libav)")


VCAPS = f"video/x-raw,format=I420,width={W},height={H},framerate={FPS}/1,pixel-aspect-ratio=1/1"
ACAPS = "audio/x-raw,format=S16LE,layout=interleaved,rate=48000,channels=2"


class Camera:
    """One phone: pulls live/<id>_camN from MediaMTX, normalizes it, hands it to the mixer. Retries forever."""

    def __init__(self, mixer, n):
        self.mixer, self.n = mixer, n
        self.url = None
        self.pipe = None
        self.proc = None
        self.online = False
        self.retry_id = None

    def set_url(self, url):
        if url == self.url:
            return
        self.url = url
        self.stop()
        if url:
            self.start()

    def start(self):
        self.retry_id = None
        if not self.url:
            return False
        try:
            self.proc = subprocess.Popen(
                [FFMPEG, "-nostdin", "-loglevel", "error", "-fflags", "nobuffer", "-flags", "low_delay",
                 "-rw_timeout", "5000000", "-analyzeduration", "1000000", "-probesize", "1000000",
                 "-i", self.url, "-map", "0:v:0", "-map", "0:a:0?", "-c", "copy", "-f", "mpegts", "pipe:1"],
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        except OSError as e:
            log(f"cam{self.n}: can't run ffmpeg ({e})")
            self.schedule_retry()
            return False
        desc = (
            f"fdsrc fd={self.proc.stdout.fileno()} ! queue max-size-time=0 max-size-bytes=4000000 ! decodebin name=d "
            f"d. ! queue max-size-time=500000000 leaky=downstream ! videoconvert ! videoscale add-borders=true ! "
            f"videorate drop-only=false ! {VCAPS} ! intervideosink channel=bbv{self.n} async=false "
            f"d. ! queue max-size-time=500000000 leaky=downstream ! audioconvert ! audioresample ! {ACAPS} ! "
            f"interaudiosink channel=bba{self.n} async=false"
        )   # async=false: a phone with no sound (browser cameras send picture only) mustn't hold the picture
        try:
            self.pipe = Gst.parse_launch(desc)
        except GLib.Error as e:
            log(f"cam{self.n}: {e}")
            self.stop()
            self.schedule_retry()
            return False
        bus = self.pipe.get_bus()
        bus.add_signal_watch()
        bus.connect("message", self.on_message)
        dec = self.pipe.get_by_name("d")

        def on_pad(_d, pad):   # first decoded picture = the phone is really on
            caps = pad.get_current_caps() or pad.query_caps(None)
            if caps and caps.to_string().startswith("video/"):
                pad.add_probe(Gst.PadProbeType.BUFFER, self.on_first_buffer)
        dec.connect("pad-added", on_pad)
        self.pipe.set_state(Gst.State.PLAYING)
        return False

    def on_first_buffer(self, _pad, _info):
        GLib.idle_add(self.set_online, True)
        return Gst.PadProbeReturn.REMOVE

    def set_online(self, on):
        if on != self.online:
            self.online = on
            emit(type="cam", input=self.n, online=on)
            self.mixer.cam_changed(self.n, on)
        return False

    def on_message(self, _bus, msg):
        if msg.type in (Gst.MessageType.ERROR, Gst.MessageType.EOS):
            if msg.type == Gst.MessageType.ERROR and self.online:
                err, _ = msg.parse_error()
                log(f"cam{self.n} dropped: {err.message}")
            self.stop()
            self.schedule_retry()

    def check(self):
        """Every few seconds: a phone's reader that died without telling us (ffmpeg gone, no retry queued)
        is restarted, so a phone that reconnects always comes back into the mix."""
        if not self.url:
            return
        dead = self.proc is None or self.proc.poll() is not None
        if dead and self.retry_id is None:
            if self.proc is not None or self.pipe is not None:
                log(f"cam{self.n}: reader stopped; reconnecting")
            self.stop()
            self.start()

    def schedule_retry(self):
        if self.url and self.retry_id is None:
            self.retry_id = GLib.timeout_add(RETRY_MS, self.start)

    def stop(self):
        if self.retry_id is not None:
            GLib.source_remove(self.retry_id)
            self.retry_id = None
        if self.proc is not None:
            pr, self.proc = self.proc, None
            pr.kill()
            pr.wait()
            pr.stdout.close()
        if self.pipe is not None:
            p, self.pipe = self.pipe, None
            p.get_bus().remove_signal_watch()
            p.set_state(Gst.State.NULL)
        self.set_online(False)


class Mixer:
    def __init__(self):
        self.cams = [Camera(self, n) for n in range(1, MAX_CAMS + 1)]
        GLib.timeout_add_seconds(5, self.check_cams)
        self.program = 1
        self.audio_pin = 0          # 0 = sound follows the picture
        self.ftb = False
        self.anim = None
        self.out = None
        self.out_url = None
        self.out_retry = None
        self.out_state = "off"
        self.bus = None

        # The mix: a slate under everything, then one layer per phone (only the program one visible)
        parts = [
            f"compositor name=mix background=black ! {VCAPS} ! queue ! intervideosink channel=bbpgm",
            f"audiomixer name=amix ! {ACAPS} ! queue ! interaudiosink channel=bbpgma",
            # slate: Bazzy colours, shown when the program phone is away
            f"videotestsrc is-live=true pattern=solid-color foreground-color=0xff101218 ! {VCAPS} ! mix.sink_0",
            f"audiotestsrc is-live=true wave=silence ! {ACAPS} ! amix.sink_0",
        ]
        if has("textoverlay"):
            parts[2] = (f"videotestsrc is-live=true pattern=solid-color foreground-color=0xff000000 ! {VCAPS} ! "
                        f'textoverlay text="BAZZY LIVE · back in a moment" font-desc="Sans Bold 28" '
                        f"valignment=center halignment=center ! mix.sink_0")
        for n in range(1, MAX_CAMS + 1):
            parts.append(
                f"intervideosrc channel=bbv{n} timeout={HOLD_NS} ! videoconvert ! videoscale add-borders=true ! "
                f"{VCAPS} ! mix.sink_{n}"
            )
            parts.append(f"interaudiosrc channel=bba{n} ! audioconvert ! audioresample ! {ACAPS} ! "
                         f"volume name=vol{n} volume=0 ! amix.sink_{n}")
        self.pipe = Gst.parse_launch(" ".join(parts))
        mix = self.pipe.get_by_name("mix")
        self.pads = {n: mix.get_static_pad(f"sink_{n}") for n in range(0, MAX_CAMS + 1)}
        for n, pad in self.pads.items():
            pad.set_property("zorder", n)
            pad.set_property("alpha", 1.0 if n == 0 else 0.0)
        self.vols = {n: self.pipe.get_by_name(f"vol{n}") for n in range(1, MAX_CAMS + 1)}
        bus = self.pipe.get_bus()
        bus.add_signal_watch()
        bus.connect("message", self.on_mix_message)
        self.pipe.set_state(Gst.State.PLAYING)
        self.show_only(self.program)
        self.apply_audio()
        self.ndi = {}
        if NDI_NAME:
            self.start_ndi("pgm", NDI_NAME, "bbpgm", "bbpgma")
            if NDI_EACH:
                for n in range(1, MAX_CAMS + 1):
                    self.start_ndi(n, f"{NDI_NAME} {n}", f"bbv{n}", f"bba{n}")

    # ── NDI out ─────────────────────────────────────────────────────────────────────────────────
    def start_ndi(self, key, name, vch, ach):
        if not has("ndisink"):
            log("ndi: GStreamer has no NDI plugin")
            return False
        desc = (
            f"intervideosrc channel={vch} timeout={HOLD_NS} ! videoconvert ! {VCAPS} ! videoconvert ! "
            f"video/x-raw,format=UYVY ! queue max-size-buffers=3 leaky=downstream ! ndisinkcombiner name=c ! "
            f'ndisink ndi-name="{name}" '
            f"interaudiosrc channel={ach} ! audioconvert ! audioresample ! {ACAPS} ! audioconvert ! "
            f"queue max-size-time=200000000 leaky=downstream ! c.audio"
        )
        try:
            p = Gst.parse_launch(desc)
        except GLib.Error as e:
            log(f"ndi {name}: {e}")
            return False
        self.ndi[key] = p

        def on_msg(_bus, msg):
            if msg.type in (Gst.MessageType.ERROR, Gst.MessageType.EOS) and self.ndi.get(key) is p:
                err = msg.parse_error()[0].message if msg.type == Gst.MessageType.ERROR else "ended"
                log(f"ndi {name}: {err}; retrying (is NDI's runtime installed?)")
                p.get_bus().remove_signal_watch()
                p.set_state(Gst.State.NULL)
                self.ndi.pop(key, None)
                GLib.timeout_add(10000, lambda: self.start_ndi(key, name, vch, ach))
        bus = p.get_bus()
        bus.add_signal_watch()
        bus.connect("message", on_msg)
        if p.set_state(Gst.State.PLAYING) == Gst.StateChangeReturn.FAILURE:
            on_msg(None, Gst.Message.new_eos(p))
            return False
        log(f"ndi: sending \"{name}\"")
        emit(type="ndi", name=name, on=True)
        return False

    def stop_ndi(self):
        for p in list(self.ndi.values()):
            p.get_bus().remove_signal_watch()
            p.set_state(Gst.State.NULL)
        self.ndi.clear()

    def check_cams(self):
        for c in self.cams:
            try:
                c.check()
            except Exception as e:   # a watchdog must never stop the mixer
                log(f"cam{c.n}: check failed ({e})")
        return True

    # ── picture ──────────────────────────────────────────────────────────────────────────────────
    def layer_alpha(self, n, a):
        self.pads[n].set_property("alpha", max(0.0, min(1.0, a)))

    def show_only(self, n):
        # The program phone's layer is drawn only while that phone is there; otherwise the slate shows.
        on = self.cams[n - 1].online
        for k in range(1, MAX_CAMS + 1):
            self.layer_alpha(k, 0.0 if self.ftb or k != n or not on else 1.0)
        self.layer_alpha(0, 0.0 if self.ftb else 1.0)

    def take(self, n, style="cut", ms=1000):
        if not 1 <= n <= MAX_CAMS:
            return
        if self.anim is not None:
            GLib.source_remove(self.anim)
            self.anim = None
        old, self.program = self.program, n
        if style == "cut" or ms <= 0 or old == n or self.ftb:
            self.show_only(n)
            self.apply_audio()
            emit(type="take", input=n, done=True)
            return
        steps = max(1, int(ms / 33))
        self.pads[n].set_property("zorder", MAX_CAMS + 1)   # new picture on top while it fades in
        for k in range(1, MAX_CAMS + 1):
            if k not in (old, n):
                self.layer_alpha(k, 0.0)
        state = {"i": 0}

        def tick():
            state["i"] += 1
            t = state["i"] / steps
            new_on = self.cams[n - 1].online
            if style == "dip":   # old to black, then black to new
                self.layer_alpha(old, max(0.0, 1 - 2 * t))
                self.layer_alpha(0, max(0.0, 1 - 2 * t) if new_on else 1.0)
                self.layer_alpha(n, max(0.0, 2 * t - 1) if new_on else 0.0)
            else:                # mix: new fades in over old
                self.layer_alpha(n, t if new_on else 0.0)
                if not new_on:
                    self.layer_alpha(old, 1 - t)
            if t >= 1:
                self.pads[n].set_property("zorder", n)
                self.anim = None
                self.show_only(n)
                emit(type="take", input=n, done=True)
                return False
            return True

        self.anim = GLib.timeout_add(33, tick)
        self.apply_audio()

    def set_ftb(self, on, ms=1000):
        if on == self.ftb:
            return
        steps = max(1, int(ms / 33))
        state = {"i": 0}
        if not on:
            self.ftb = False
        top = 1.0 if self.cams[self.program - 1].online else 0.0

        def tick():
            state["i"] += 1
            t = state["i"] / steps
            a = (1 - t) if on else t
            self.layer_alpha(self.program, a * top)
            self.layer_alpha(0, a)
            src = self.audio_pin or self.program   # sound fades with the picture
            self.vols[src].set_property("volume", a)
            if t >= 1:
                if on:
                    self.ftb = True
                self.show_only(self.program)
                self.apply_audio()
                emit(type="ftb", on=self.ftb)
                return False
            return True

        GLib.timeout_add(33, tick)

    def cam_changed(self, n, online):
        if n == self.program and self.anim is None:
            self.show_only(n)   # phone gone: slate; phone back: its picture

    # ── sound ────────────────────────────────────────────────────────────────────────────────────
    def set_audio(self, n):
        self.audio_pin = n if 0 <= n <= MAX_CAMS else 0
        self.apply_audio()

    def apply_audio(self):
        src = self.audio_pin or self.program
        for k, v in self.vols.items():
            v.set_property("volume", 0.0 if self.ftb else (1.0 if k == src else 0.0))

    # ── cameras ──────────────────────────────────────────────────────────────────────────────────
    def set_cams(self, base, query, count):
        count = max(0, min(MAX_CAMS, int(count)))
        for i, cam in enumerate(self.cams, start=1):
            cam.set_url(f"{base}{i}{query}" if base and i <= count else None)

    # ── output to the show ───────────────────────────────────────────────────────────────────────
    def set_output(self, url):
        self.out_url = url
        self.stop_output()
        if url:
            self.start_output()
        else:
            self.set_out_state("off")

    def set_out_state(self, s, error=None):
        if s != self.out_state or error:
            self.out_state = s
            emit(type="output", state=s, error=error)

    def start_output(self):
        self.out_retry = None
        if not self.out_url:
            return False
        name, venc = encoder_desc()
        desc = (
            f"intervideosrc channel=bbpgm timeout={HOLD_NS} ! videoconvert ! {VCAPS} ! queue ! {venc} ! "
            f"h264parse config-interval=-1 ! queue ! flvmux name=m streamable=true ! "
            f'rtmp2sink name=out location="{self.out_url}" async-connect=false '
            f"interaudiosrc channel=bbpgma ! audioconvert ! audioresample ! {ACAPS} ! audioconvert ! {aac_desc()} ! aacparse ! queue ! m."
        )
        try:
            self.out = Gst.parse_launch(desc)
        except GLib.Error as e:
            self.set_out_state("off", f"output: {e}")
            return False
        bus = self.out.get_bus()
        bus.add_signal_watch()
        bus.connect("message", self.on_out_message)
        self.set_out_state("connecting")
        self.out.set_state(Gst.State.PLAYING)
        log(f"output: encoding with {name}")
        return False

    def on_out_message(self, _bus, msg):
        if msg.type == Gst.MessageType.STATE_CHANGED and msg.src == self.out:
            _, new, _ = msg.parse_state_changed()
            if new == Gst.State.PLAYING:
                self.set_out_state("live")
        elif msg.type in (Gst.MessageType.ERROR, Gst.MessageType.EOS):
            err = msg.parse_error()[0].message if msg.type == Gst.MessageType.ERROR else "ended"
            self.stop_output()
            if self.out_url:   # keep trying while GO LIVE is on (Bazzy restarting, network blip)
                self.set_out_state("connecting", f"output: {err}; retrying")
                self.out_retry = GLib.timeout_add(RETRY_MS, self.start_output)

    def stop_output(self):
        if self.out_retry is not None:
            GLib.source_remove(self.out_retry)
            self.out_retry = None
        if self.out is not None:
            o, self.out = self.out, None
            o.get_bus().remove_signal_watch()
            o.send_event(Gst.Event.new_eos())
            o.set_state(Gst.State.NULL)

    # ── bus: the program as a picture for a display (hybrid: the Mac's HDMI into an ATEM input) ──────
    def set_bus(self, url):
        """url "udp://127.0.0.1:5600": low-delay video (MPEG-TS) for a full-screen player; None = off."""
        if self.bus is not None:
            b, self.bus = self.bus, None
            b.set_state(Gst.State.NULL)
        if not url:
            emit(type="bus", on=False)
            return
        host, _, port = url.removeprefix("udp://").partition(":")
        name, venc = encoder_desc()
        desc = (
            f"intervideosrc channel=bbpgm timeout={HOLD_NS} ! videoconvert ! {VCAPS} ! queue max-size-buffers=2 leaky=downstream ! "
            f"{venc} ! h264parse config-interval=-1 ! mpegtsmux alignment=7 ! "
            f"udpsink host={host or '127.0.0.1'} port={int(port or 5600)} sync=false async=false"
        )
        try:
            self.bus = Gst.parse_launch(desc)
        except GLib.Error as e:
            log(f"bus: {e}")
            return
        self.bus.set_state(Gst.State.PLAYING)
        emit(type="bus", on=True)
        log(f"bus: program to {url} ({name})")

    def on_mix_message(self, _bus, msg):
        if msg.type == Gst.MessageType.ERROR:
            err, dbg = msg.parse_error()
            log(f"mixer error: {err.message}")
            emit(type="fatal", message=err.message)
            loop.quit()


def handle(m: Mixer, line: str):
    try:
        c = json.loads(line)
    except ValueError:
        return
    t = c.get("type")
    if t == "cams":
        m.set_cams(c.get("base"), c.get("query") or "", c.get("count", 4))
    elif t == "take":
        m.take(int(c.get("input", 1)), c.get("style", "cut"), int(c.get("ms", 1000)))
    elif t == "ftb":
        m.set_ftb(bool(c.get("on")), int(c.get("ms", 1000)))
    elif t == "audio":
        m.set_audio(int(c.get("input", 0)))
    elif t == "output":
        m.set_output(c.get("url"))
    elif t == "bus":
        m.set_bus(c.get("url"))
    elif t == "quit":
        loop.quit()


def read_stdin(m):
    for line in sys.stdin:
        GLib.idle_add(lambda l=line: (handle(m, l), False)[1])
    GLib.idle_add(lambda: (loop.quit(), False)[1])   # bridge went away


if __name__ == "__main__":
    loop = GLib.MainLoop()
    mixer = Mixer()
    threading.Thread(target=read_stdin, args=(mixer,), daemon=True).start()
    emit(type="ready", encoder=encoder_desc()[0])
    try:
        loop.run()
    finally:
        mixer.set_output(None)
        mixer.set_bus(None)
        mixer.stop_ndi()
        for cam in mixer.cams:
            cam.stop()
        mixer.pipe.set_state(Gst.State.NULL)
