"use client";
/**
 * Stream this phone's camera straight from the browser: no app. WebRTC (WHIP) to the studio's MediaMTX,
 * through this site's /whip/ (next.config.js). The phone's video then goes to the studio over the venue Wi-Fi.
 *
 * The phone page's address carries the camera's RTMP address (rtmp://host:1935/live/<show>_camN?key=…);
 * the same path and key publish over WebRTC, so the API's camera check is unchanged.
 * Keeps the screen awake, reconnects by itself, and can flip between the back and front cameras.
 */
import { useCallback, useEffect, useRef, useState } from "react";

const C = { pgm: "#e5373a", pvw: "#2bb24c", accent: "#f2a516", line: "#2a2f37", dim: "#8b929c" };
type State = "idle" | "starting" | "live" | "retrying" | "error";

/** rtmp://host:1935/live/abc_cam2?key=K → https://<this site>/whip/live/abc_cam2/whip?key=K */
export function whipFromRtmp(u: string, origin: string): string | null {
  const m = u.match(/^rtmps?:\/\/[^/]+\/(live\/[a-f0-9]+_cam[1-8])(\?.*)?$/);
  return m ? `${origin}/whip/${m[1]}/whip${m[2] || ""}` : null;
}

const waitIce = (pc: RTCPeerConnection, ms = 2500) =>
  new Promise<void>((done) => {
    if (pc.iceGatheringState === "complete") return done();
    const t = setTimeout(done, ms);   // the studio is on the same Wi-Fi: host candidates come at once
    pc.addEventListener("icegatheringstatechange", () => {
      if (pc.iceGatheringState === "complete") { clearTimeout(t); done(); }
    });
  });

export default function BrowserCam({ rtmp, name }: { rtmp: string; name: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const pc = useRef<RTCPeerConnection | null>(null);
  const media = useRef<MediaStream | null>(null);
  const wake = useRef<any>(null);
  const want = useRef(false);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [state, setState] = useState<State>("idle");
  const [error, setError] = useState("");
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const facingRef = useRef<"environment" | "user">("environment");
  useEffect(() => { facingRef.current = facing; }, [facing]);
  const [portrait, setPortrait] = useState(false);
  const whip = typeof window !== "undefined" ? whipFromRtmp(rtmp, window.location.origin) : null;

  useEffect(() => {
    const q = window.matchMedia("(orientation: portrait)");
    const f = () => setPortrait(q.matches);
    f(); q.addEventListener("change", f);
    return () => q.removeEventListener("change", f);
  }, []);

  const keepAwake = useCallback(async () => {
    try { if ("wakeLock" in navigator && !wake.current) wake.current = await (navigator as any).wakeLock.request("screen"); } catch {}
  }, []);
  useEffect(() => {
    const v = () => {
      if (document.visibilityState !== "visible" || !want.current) return;
      wake.current = null; keepAwake();
      const dead = media.current?.getVideoTracks().every((t) => t.readyState === "ended" || t.muted);
      const st = pc.current?.connectionState;
      if (dead || !st || st === "failed" || st === "disconnected" || st === "closed") { setState("retrying"); connectRef.current?.(); }
    };
    document.addEventListener("visibilitychange", v);
    return () => document.removeEventListener("visibilitychange", v);
  }, [keepAwake]);

  const getMedia = async (f: "environment" | "user") => {
    const s = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: f, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
      // Picture only: the show's sound comes from the board, and the phone's (Opus) breaks the switcher's preview
      audio: false,
    });
    if (video.current) { video.current.srcObject = s; video.current.play().catch(() => {}); }
    return s;
  };

  const connectRef = useRef<(() => void) | null>(null);
  const hangUp = () => {
    if (retry.current) { clearTimeout(retry.current); retry.current = null; }
    try { pc.current?.close(); } catch {}
    pc.current = null;
  };

  const connect = useCallback(async () => {
    if (!whip || !media.current) return;
    hangUp();
    // iPhones stop the camera when the phone locks, the page goes to the background or another app takes it:
    // a stopped camera connects but sends nothing, so open it again first
    if (media.current.getVideoTracks().every((t) => t.readyState === "ended" || t.muted)) {
      try {
        media.current.getTracks().forEach((t) => t.stop());
        media.current = await getMedia(facingRef.current);
      } catch {}
    }
    const p = new RTCPeerConnection();
    pc.current = p;
    for (const t of media.current.getTracks()) p.addTransceiver(t, { direction: "sendonly", streams: [media.current] });
    // H.264 first: the mixer and the ATEM path read the phone as H.264
    for (const tr of p.getTransceivers()) {
      if (tr.sender.track?.kind !== "video" || !("setCodecPreferences" in tr)) continue;
      const caps = (RTCRtpSender as any).getCapabilities?.("video")?.codecs || [];
      const h264 = caps.filter((c: any) => /h264/i.test(c.mimeType));
      if (h264.length) try { tr.setCodecPreferences([...h264, ...caps.filter((c: any) => !/h264/i.test(c.mimeType))]); } catch {}
    }
    p.addEventListener("connectionstatechange", () => {
      if (pc.current !== p) return;
      if (p.connectionState === "connected") { setState("live"); setError(""); }
      if (p.connectionState === "failed" || p.connectionState === "disconnected") {
        if (!want.current) return;
        setState("retrying");
        if (!retry.current) retry.current = setTimeout(() => { retry.current = null; if (want.current) connect(); }, 2000);
      }
    });
    try {
      await p.setLocalDescription(await p.createOffer());
      await waitIce(p);
      const r = await fetch(whip, { method: "POST", headers: { "Content-Type": "application/sdp" }, body: p.localDescription!.sdp });
      if (pc.current !== p) return;
      if (!r.ok) {
        const msg = r.status === 401 || r.status === 400 ? "The show isn't open, or this code is old. Ask for a new code." : `Studio said ${r.status}`;
        throw Object.assign(new Error(msg), { fatal: r.status === 401 || r.status === 400 });
      }
      await p.setRemoteDescription({ type: "answer", sdp: await r.text() });
      // up to 2.5 Mb/s: plenty for the 720p mix, and light on weak stage Wi-Fi
      for (const s of p.getSenders()) {
        if (s.track?.kind !== "video") continue;
        const prm = s.getParameters();
        if (!prm.encodings?.length) prm.encodings = [{}];
        prm.encodings[0].maxBitrate = 2_500_000;   // easy on stage Wi-Fi; the mix is 720p
        try { await s.setParameters(prm); } catch {}
      }
    } catch (e: any) {
      if (pc.current !== p) return;
      if (e?.fatal) { want.current = false; setState("error"); setError(e.message); hangUp(); return; }
      setState("retrying"); setError(e?.message || "No connection to the studio");
      if (!retry.current) retry.current = setTimeout(() => { retry.current = null; if (want.current) connect(); }, 3000);
    }
  }, [whip]);
  useEffect(() => { connectRef.current = connect; }, [connect]);

  const start = async () => {
    setError(""); setState("starting"); want.current = true;
    try {
      media.current = await getMedia(facing);
    } catch (e: any) {
      want.current = false; setState("error");
      setError(e?.name === "NotAllowedError" ? "Camera access was blocked. Allow the camera for this site and try again." : "Couldn't open the camera.");
      return;
    }
    keepAwake();
    connect();
  };

  const stop = () => {
    want.current = false; hangUp();
    media.current?.getTracks().forEach((t) => t.stop()); media.current = null;
    if (video.current) video.current.srcObject = null;
    try { wake.current?.release(); } catch {} wake.current = null;
    setState("idle");
  };

  const flip = async () => {
    const f = facing === "environment" ? "user" : "environment";
    setFacing(f);
    if (!media.current) return;
    try {
      const s = await getMedia(f);
      const vt = s.getVideoTracks()[0];
      for (const snd of pc.current?.getSenders() || []) if (snd.track?.kind === "video") await snd.replaceTrack(vt);
      media.current.getVideoTracks().forEach((t) => { media.current!.removeTrack(t); t.stop(); });
      media.current.addTrack(vt);
      if (video.current) video.current.srcObject = media.current;
    } catch {}
  };

  useEffect(() => () => stop(), []);   // eslint-disable-line react-hooks/exhaustive-deps

  if (!whip) return null;
  const on = state !== "idle" && state !== "error";
  const badge = state === "live" ? { t: "● LIVE TO THE SWITCHER", c: C.pvw } : state === "retrying" ? { t: "Reconnecting…", c: C.accent }
    : state === "starting" ? { t: "Connecting…", c: C.accent } : null;

  return (
    <div className="rounded-2xl border p-3.5 flex flex-col gap-3" style={{ borderColor: state === "live" ? C.pvw : C.line }}>
      <b className="text-[17px]">📷 Use this phone&apos;s camera (no app)</b>
      <div className="relative w-full aspect-video bg-[#0b0c0f] rounded-xl overflow-hidden">
        <video ref={video} muted playsInline autoPlay className="w-full h-full object-cover"
          style={{ transform: facing === "user" ? "scaleX(-1)" : undefined }} />
        {badge && <span className="absolute top-2 left-2 text-[11px] font-black px-2 py-1 rounded-md bg-black/70" style={{ color: badge.c }}>{badge.t}</span>}
        {on && portrait && <span className="absolute bottom-2 inset-x-2 text-center text-[12px] font-bold px-2 py-1 rounded-md bg-black/70">↻ Turn the phone sideways</span>}
      </div>
      {!on ? (
        <button onClick={start} className="w-full py-4 rounded-xl text-[17px] font-black text-white active:scale-[.98]" style={{ background: C.pgm }}>
          ● Start camera as {name}
        </button>
      ) : (
        <div className="flex gap-2">
          <button onClick={flip} className="flex-1 py-3 rounded-xl font-bold border" style={{ borderColor: C.line }}>↺ Flip camera</button>
          <button onClick={stop} className="flex-1 py-3 rounded-xl font-black text-[#111]" style={{ background: C.accent }}>■ Stop</button>
        </div>
      )}
      {error && <p className="text-[13px]" style={{ color: state === "error" ? C.pgm : C.accent }}>{error}</p>}
      <p className="text-[12px] text-[#5a5f6b]">Keep this page open: the screen stays on by itself. Use the venue Wi‑Fi.</p>
    </div>
  );
}
