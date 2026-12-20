"use client";
/**
 * Bazzy Black Switcher — run the venue ATEM from an iPad or iPhone.
 *
 * The page talks to the Bazzy API (/api/v1/switcher/control); the ATEM bridge on the Mac mini
 * (apps/live/switcher) dials the same API, so this works from anywhere, cellular included.
 * iPad: the full multiview layout. iPhone: compact monitors, PREVIEW/PROGRAM grids and big
 * CUT/AUTO buttons under your thumbs.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import Hls from "hls.js";
import qrcode from "qrcode-generator";
import { ShowMode } from "@/components/switcher/ShowMode";
import { PrerollPanel, usePreroll } from "@/components/switcher/Preroll";
import { useStore } from "@/store/useStore";

type Source = { input: number; label: string; type: "camera" | "iphone" | "ptz" | "other"; previewUrl: string; phone?: number; sub?: string };
const sid = (s: Source) => `${s.input}:${s.phone ?? 0}`;
type SwState = {
  mode?: string; connected?: boolean; model?: string | null;
  program?: number | null; preview?: number | null; inTransition?: boolean; transitionStyle?: number;
  ftb?: boolean; ftbInTransition?: boolean; streaming?: number | null; recording?: number | null;
  inputs?: Record<string, { longName?: string; shortName?: string }>;
  // Bazzy Black · Phones
  cams?: Record<string, boolean>; audio?: number; output?: string; show?: { id: string; title: string; pid: string } | null;
  // 📷 camera control values the ATEM reports, per input: { "2": { "0.3": [0.6] } }
  ccu?: Record<string, Record<string, (number | boolean)[]>>;
  // Hybrid: band phones through one ATEM input (live = phone on that input now, next = waiting in preview)
  multiview?: string;   // the ATEM's webcam multiview on the Mac mini: "on <device>", "no-device", "needs-camera-permission"…
  hybrid?: { input: number; linked: boolean; live: number | null; next: number | null; cams: Record<string, boolean>; show: string | null; showId?: string | null; display: string | null };
};
type Station = { name: string; label: string; kind?: "atem" | "phones"; model?: string | null };
type Show = { id: string; title: string; performer?: string | null; live_state: string; playback_id: string; token: string; cameras: string[] };
type Feed = { id: string; title: string; performer?: string | null; playback_id: string; hls_url: string; token: string };
type FeedStatus = "live" | "buffering" | "offline";

const STYLES: [string, number][] = [["MIX", 0], ["DIP", 1], ["WIPE", 2], ["DVE", 3], ["STING", 4]];
const PHONE_STYLES = STYLES.slice(0, 2);   // the phones mixer does MIX and DIP
const C = { pgm: "#e5373a", pvw: "#2bb24c", accent: "#f2a516", iphone: "#5aa9ff", panel: "#14161b", line: "#2a2f37", dim: "#8b929c" };

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "/api/v1";
function controlUrl() {
  if (/^https?:/.test(API_BASE)) return API_BASE.replace(/^http/, "ws") + "/switcher/control";
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${API_BASE}/switcher/control`;
}

// ── Real-time tile: WebRTC (WHEP) straight from the stream server, under half a second behind ──────────
// Works where the browser can reach the stream server's Mac (the venue network); elsewhere the tile falls
// back to HLS. Returns a stop function, or null if this URL isn't a Bazzy Live path.
function whepPlay(v: HTMLVideoElement, url: string, pass: string | undefined,
                  on: { live: () => void; fail: () => void }): (() => void) | null {
  const m = url.match(/\/(live\/[A-Za-z0-9_]+)\/index\.m3u8/);
  if (!m || typeof RTCPeerConnection === "undefined") return null;
  const pc = new RTCPeerConnection();
  let done = false;
  const fail = () => { if (done) return; done = true; on.fail(); };
  const timer = setTimeout(fail, 6000);   // not playing in 6 s: this network can't reach it, use HLS
  pc.addTransceiver("video", { direction: "recvonly" });
  pc.ontrack = (e) => { v.srcObject = e.streams[0] ?? new MediaStream([e.track]); v.play().catch(() => {}); };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "connected") { clearTimeout(timer); on.live(); }
    if (pc.connectionState === "failed" || pc.connectionState === "disconnected") fail();
  };
  (async () => {
    try {
      await pc.setLocalDescription(await pc.createOffer());
      await new Promise<void>((r) => {
        if (pc.iceGatheringState === "complete") return r();
        const t = setTimeout(r, 1500);
        pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") { clearTimeout(t); r(); } });
      });
      const q = pass ? `?jwt=${encodeURIComponent(pass)}` : "";
      const res = await fetch(`${location.origin}/whip/${m[1]}/whep${q}`, {
        method: "POST", headers: { "Content-Type": "application/sdp" }, body: pc.localDescription!.sdp,
      });
      if (!res.ok) return fail();
      await pc.setRemoteDescription({ type: "answer", sdp: await res.text() });
    } catch { fail(); }
  })();
  return () => { done = true; clearTimeout(timer); pc.close(); v.srcObject = null; };
}

// ── Monitor (camera previews, phones): real-time first, HLS if that can't connect ─────────────────
function Monitor({ url, pass, onStatus }: { url: string; pass?: string; onStatus?: (s: FeedStatus) => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const report = useRef(onStatus);
  report.current = onStatus;
  useEffect(() => {
    const v = ref.current;
    if (!v || !url) return;
    let hls: Hls | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let dead = false;
    let rtc: (() => void) | null = null;
    let rtcFails = 0;   // after two misses in a row this tile stays on HLS (a network that can't reach the Mac)
    const say = (s: FeedStatus) => report.current?.(s);
    const withPass = (u: string) => {
      if (!pass) return u;
      const x = new URL(u, location.href);
      x.searchParams.set("jwt", pass);
      return x.toString();
    };
    const start = () => {
      if (dead) return;
      clearTimeout(retry);
      rtc?.(); rtc = null;
      if (rtcFails < 2) {
        hls?.destroy(); hls = null;
        rtc = whepPlay(v, url, pass, {
          live: () => { rtcFails = 0; say("live"); },
          fail: () => { rtc?.(); rtc = null; rtcFails++; say("buffering"); retry = setTimeout(start, 1000); },
        });
        if (rtc) return;
      }
      // hls.js wherever it runs (Chrome, Mac Safari, iPadOS 17+): Apple's own player goes black for good
      // when a feed's segment length changes mid-stream (phones and the mixer do that). Native only on
      // iPhones without Media Source.
      if (!Hls.isSupported() && v.canPlayType("application/vnd.apple.mpegurl")) {
        v.src = withPass(url);
        v.load();
        v.play().catch(() => {});
      } else if (Hls.isSupported()) {
        hls?.destroy();
        hls = new Hls({
          lowLatencyMode: true, liveSyncDurationCount: 2,
          xhrSetup: (xhr, u) => { if (pass) xhr.open("GET", withPass(u), true); },
        });
        hls.on(Hls.Events.ERROR, (_e, d) => { if (d.fatal) { say("offline"); retry = setTimeout(start, 5000); } });
        hls.loadSource(withPass(url));
        hls.attachMedia(v);
        v.play().catch(() => {});
      } else say("offline");
    };
    const onPlaying = () => say("live");
    const onWait = () => say("buffering");
    const onErr = () => { say("offline"); retry = setTimeout(start, 5000); };
    v.addEventListener("playing", onPlaying);
    v.addEventListener("waiting", onWait);
    v.addEventListener("stalled", onWait);
    v.addEventListener("error", onErr);
    say("buffering");
    start();
    return () => {
      dead = true;
      clearTimeout(retry);
      rtc?.();
      hls?.destroy();
      v.removeEventListener("playing", onPlaying);
      v.removeEventListener("waiting", onWait);
      v.removeEventListener("stalled", onWait);
      v.removeEventListener("error", onErr);
      v.removeAttribute("src");
      v.load();
    };
  }, [url, pass]);
  return <video ref={ref} muted autoPlay playsInline className="absolute inset-0 w-full h-full object-cover" />;
}

// The iPad/iPhone Back gesture closes an open code, pop-up or panel instead of leaving the switcher
// One history step per open overlay; Back closes the top one. Closing by tapping removes its step quietly.
const overlayStack: (() => void)[] = [];
let skipPops = 0;
let popListening = false;
function onOverlayPop() {
  if (skipPops > 0) { skipPops--; return; }
  overlayStack.pop()?.();
}
function useBackCloses(open: boolean, close: () => void) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    if (!popListening) { window.addEventListener("popstate", onOverlayPop); popListening = true; }
    const entry = () => closeRef.current();
    overlayStack.push(entry);
    window.history.pushState({ bbOverlay: true }, "");
    return () => {
      const k = overlayStack.lastIndexOf(entry);
      if (k >= 0) {   // still listed = closed by tapping, not by Back: drop its history step
        overlayStack.splice(k, 1);
        skipPops++;
        window.history.back();
      }
    };
  }, [open]);
}

// ── page ────────────────────────────────────────────────────────────────────────────────────────
export default function SwitcherPage() {
  const { token, hydrated, isAuthenticated } = useStore();
  const [state, setState] = useState<SwState>({});
  const [sources, setSources] = useState<Source[]>([]);
  const [stations, setStations] = useState<Station[]>([]);
  const [station, setStation] = useState<string | null>(null);
  const [online, setOnline] = useState<boolean | null>(null);
  const [link, setLink] = useState<"connecting" | "up" | "down">("connecting");
  const [denied, setDenied] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [feeds, setFeeds] = useState<Feed[]>([]);
  const [shows, setShows] = useState<Show[]>([]);
  const [addingPhones, setAddingPhones] = useState(false);
  const [prerollOpen, setPrerollOpen] = useState(false);
  const [bigQr, setBigQr] = useState<number | null>(null);
  // a live phone tapped: its picture pops up big for a few seconds
  const [peek, setPeek] = useState<Source | null>(null);
  useEffect(() => { if (!peek) return; const t = setTimeout(() => setPeek(null), 3500); return () => clearTimeout(t); }, [peek]);
  useBackCloses(bigQr !== null, () => setBigQr(null));
  useBackCloses(addingPhones, () => setAddingPhones(false));
  const [camPanel, setCamPanel] = useState(false);
  // Multiview: frames go straight into the <img> (no re-render per frame); mvLive = frames in the last 3 s
  const mvImg = useRef<HTMLImageElement>(null);
  const mvLast = useRef(0);
  const [mvLive, setMvLive] = useState(false);
  const [mvOn, setMvOn] = useState(true);
  useEffect(() => { try { setMvOn(localStorage.getItem("bb_mv") !== "off"); } catch {} }, []);
  useEffect(() => {
    const t = setInterval(() => setMvLive(Date.now() - mvLast.current < 3000), 1000);
    return () => clearInterval(t);
  }, []);
  const reloadLists = useRef<() => void>(() => {});
  const [feedStatus, setFeedStatus] = useState<Record<number, FeedStatus>>({});
  const [editing, setEditing] = useState(false);
  useBackCloses(editing, () => setEditing(false));
  const [tiles, setTiles] = useState(true);
  const ws = useRef<WebSocket | null>(null);

  const flash = useCallback((m: string) => {
    setToast(m);
    window.setTimeout(() => setToast((t) => (t === m ? null : t)), 3500);
  }, []);

  const send = useCallback((cmd: object) => {
    const s = ws.current;
    if (s && s.readyState === WebSocket.OPEN) s.send(JSON.stringify(cmd));
    else flash("Not connected to Bazzy");
  }, [flash]);

  // Connection to the API, kept up for as long as the page is open
  useEffect(() => {
    if (!hydrated || !token) return;
    let stop = false, wait = 1000, timer: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      if (stop) return;
      const s = new WebSocket(controlUrl());
      ws.current = s;
      s.onopen = () => {
        wait = 1000;
        s.send(JSON.stringify({ type: "auth", token, station: localStorage.getItem("bb_station") || undefined }));
      };
      s.onmessage = (e) => {
        const m = JSON.parse(e.data);
        switch (m.type) {
          case "hello": setLink("up"); setDenied(null); break;
          case "denied": setDenied(m.reason); stop = true; break;
          case "stations": setStations(m.stations); setStation(m.current); break;
          case "station": setOnline(!!m.online); break;
          case "state": setState(m.data); setOnline(true); break;
          case "sources": setSources(m.data.sources ?? []); break;
          case "error": flash(m.message); break;
          case "mv":
            mvLast.current = Date.now();
            if (mvImg.current) mvImg.current.src = `data:image/jpeg;base64,${m.jpg}`;
            setMvLive((v) => v || true);
            break;
        }
      };
      s.onclose = () => {
        if (ws.current === s) ws.current = null;
        setLink("down");
        if (!stop) { timer = setTimeout(connect, wait); wait = Math.min(wait * 2, 15000); }
      };
    };
    connect();
    const wake = () => { if (document.visibilityState === "visible" && !ws.current && !stop) { clearTimeout(timer); connect(); } };
    document.addEventListener("visibilitychange", wake);
    return () => { stop = true; clearTimeout(timer); document.removeEventListener("visibilitychange", wake); ws.current?.close(); };
  }, [hydrated, token, flash]);

  // Streams on air on Bazzy Live (Larix phones…), with watch passes for the tiles
  useEffect(() => {
    if (!token || denied) return;
    let dead = false;
    const get = (p: string) => fetch(`${API_BASE}/switcher/${p}`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : [])).catch(() => []);
    const load = () => Promise.all([get("feeds"), get("shows")]).then(([f, sh]) => { if (!dead) { setFeeds(f); setShows(sh); } });
    load();
    reloadLists.current = load;
    const t = setInterval(load, 15000);
    return () => { dead = true; clearInterval(t); };
  }, [token, denied]);

  // Keep the iPad/iPhone screen awake while switching
  useEffect(() => {
    let lock: any;
    const get = () => (navigator as any).wakeLock?.request("screen").then((l: any) => (lock = l)).catch(() => {});
    get();
    const again = () => document.visibilityState === "visible" && get();
    document.addEventListener("visibilitychange", again);
    return () => { document.removeEventListener("visibilitychange", again); lock?.release?.(); };
  }, []);

  const passFor = useCallback((url: string) => {
    const m = url.match(/\/hls\/live\/([a-f0-9]+)(?:_cam\d)?\//);
    if (!m) return undefined;
    return feeds.find((f) => f.playback_id === m[1])?.token ?? shows.find((s) => s.playback_id === m[1])?.token;
  }, [feeds, shows]);

  const hy = state.hybrid;
  // The source on an ATEM input; on the phones input (hybrid) the phone that's live there, or waiting in preview
  const sourceAt = useCallback((input: number | null | undefined, which: "pgm" | "pvw") => {
    if (input == null) return undefined;
    if (hy && input === hy.input) {
      const ph = which === "pgm" ? hy.live : hy.next ?? hy.live;
      return sources.find((s) => s.input === input && s.phone === ph) ?? sources.find((s) => s.input === input);
    }
    return sources.find((s) => s.input === input);
  }, [sources, hy]);
  const labelFor = useCallback((input: number | null | undefined, which: "pgm" | "pvw" = "pgm") =>
    input == null ? "—" : sourceAt(input, which)?.label || state.inputs?.[input]?.longName || `Input ${input}`,
  [sourceAt, state.inputs]);
  const pick = (type: "preview" | "program", s: Source) => send({ type, input: s.input, ...(s.phone ? { phone: s.phone } : {}) });
  const isPgm = (s: Source) => s.input === state.program && (!s.phone || s.phone === hy?.live);
  const isPvw = (s: Source) => s.input === state.preview && (!s.phone || s.phone === (hy?.next ?? hy?.live));

  // Keyboard on an iPad: 1–9 preview, space cut, enter auto
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (editing || (e.target as HTMLElement)?.closest?.("input,select,textarea")) return;
      const k = sources[+e.key - 1];
      if (e.key >= "1" && e.key <= "9" && k) send({ type: "preview", input: k.input, ...(k.phone ? { phone: k.phone } : {}) });
      else if (e.key === " ") { e.preventDefault(); send({ type: "cut" }); }
      else if (e.key === "Enter") send({ type: "auto" });
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [sources, editing, send]);

  const setStatusFor = useCallback((input: number) => (s: FeedStatus) =>
    setFeedStatus((cur) => (cur[input] === s ? cur : { ...cur, [input]: s })), []);

  const streaming = state.streaming === 4;
  const streamBusy = state.streaming === 2 || state.streaming === 32;
  // Just went on (or off) air: fetch the shows again now and once Bazzy has noticed, so show mode gets its name
  useEffect(() => {
    reloadLists.current();
    const t = setTimeout(() => reloadLists.current(), 4000);
    return () => clearTimeout(t);
  }, [streaming]);
  const recording = state.recording === 1;
  const ready = link === "up" && online && state.connected;
  const current = stations.find((s) => s.name === station);
  const monitors = sources.filter((s) => s.type !== "other");
  const phones = state.mode === "phones";
  const camOn = (input: number, phone?: number) =>
    phone ? !!hy?.cams?.[String(phone)] : !phones || !!state.cams?.[String(input)];
  const curShow = shows.find((s) => s.id === (state.show?.id ?? state.hybrid?.showId));
  // Pre-roll (bars + countdown on viewers' players): any cut to a camera takes it off
  const preroll = usePreroll();
  const lastProgram = useRef<number | null | undefined>(undefined);
  useEffect(() => {
    const p = state.program ?? null;
    if (lastProgram.current !== undefined && p !== lastProgram.current && preroll.running.length) preroll.stopAll();
    lastProgram.current = p;
  }, [state.program]); // eslint-disable-line react-hooks/exhaustive-deps
  // Names the night in show mode: the phones' own show, or the one show on air (with several, leave it blank)
  const onAir = shows.filter((s) => s.live_state === "on_air");
  const onAirTitle = (phones ? curShow?.title : onAir.length === 1 ? onAir[0]!.title : "") ?? "";
  // the name each phone goes by ("iPhone 5"…), by phone number
  const phoneNames: Record<number, string> = Object.fromEntries(
    sources.filter((s) => s.type === "iphone" && (phones || s.phone)).map((s) => [phones ? s.input : s.phone!, phones ? s.label : s.sub ?? s.label]));

  // ── not signed in / not allowed ──
  if (hydrated && !isAuthenticated) {
    return (
      <Shell>
        <Gate title="Sign in to switch">
          <Link href="/auth/login?redirect=%2Fswitcher" className="inline-block mt-4 px-5 py-2.5 rounded-full bg-white text-black font-bold">Sign in</Link>
          <a href="https://bazzy.tv/about/black/" className="block mt-4 text-sm text-[#8b929c] hover:text-white">About</a>
        </Gate>
      </Shell>
    );
  }
  if (denied) {
    return (
      <Shell>
        <Gate title={denied === "signin" ? "Your sign-in has expired" : "This account can't switch"}>
          <p className="text-sm text-[#8b929c] mt-2 max-w-sm">
            {denied === "signin" ? "Sign in again to keep switching." : "Bazzy Black is for Bazzy admins and the show's operators. Ask an admin to add your email."}
          </p>
          <Link href="/auth/login?redirect=%2Fswitcher" className="inline-block mt-4 px-5 py-2.5 rounded-full bg-white text-black font-bold">Sign in</Link>
          <a href="https://bazzy.tv/about/black/" className="block mt-4 text-sm text-[#8b929c] hover:text-white">About</a>
        </Gate>
      </Shell>
    );
  }

  const status = link !== "up" ? (link === "connecting" ? "Connecting…" : "Reconnecting to Bazzy…")
    : !station ? "No switcher online"
    : !online ? `${current?.label ?? station}: bridge offline`
    : !state.connected ? (phones ? "Phones mixer starting…" : "ATEM not answering")
    : state.model || "Connected";

  return (
    <Shell>
      {/* Header */}
      <header className="flex items-center gap-2 sm:gap-3 flex-wrap">
        <h1 className="text-[15px] sm:text-[17px] font-black tracking-[.14em] leading-none">
          BAZZY<span className="text-[#5a5f6b]"> </span>BLACK
        </h1>
        <span className="flex items-center gap-1.5 text-[12px] sm:text-[13px] text-[#8b929c] min-w-0">
          <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: ready ? C.pvw : link === "connecting" ? C.dim : C.pgm }} />
          <span className="truncate max-w-[42vw] sm:max-w-none">{status}</span>
        </span>
        {hy && !phones && (
          <span className="text-[11px] font-bold px-2 py-1 rounded-lg border whitespace-nowrap"
            style={hy.linked && hy.show ? { borderColor: "#234567", color: C.iphone } : { borderColor: C.line, color: C.dim }}
            title={hy.display ?? ""}>
            📱 IN {hy.input}: {!hy.linked ? "phones offline" : hy.show ? hy.show : "pick a show in PHONES"}
          </span>
        )}
        {stations.length > 1 && (
          <div className="flex rounded-xl border border-[#2a2f37] overflow-hidden" role="tablist" aria-label="Switcher">
            {stations.map((s) => (
              <button key={s.name} role="tab" aria-selected={s.name === station}
                onClick={() => {
                  if (s.name === station) return;
                  localStorage.setItem("bb_station", s.name);
                  setSources([]); setState({}); setEditing(false); setAddingPhones(false); setCamPanel(false);   // the new station sends its own
                  send({ type: "select", station: s.name });
                }}
                className="px-3 py-1.5 text-[11px] sm:text-xs font-black tracking-[.12em]"
                style={s.name === station ? { background: "#e8eaed", color: "#000" } : { color: C.dim }}>
                {s.kind === "phones" ? "📱 PHONES" : "ATEM"}
              </button>
            ))}
          </div>
        )}
        {(phones || hy) && (
          <select
            value={state.show?.id ?? hy?.showId ?? ""}
            onChange={(e) => e.target.value && send({ type: "show", id: e.target.value })}
            onFocus={() => reloadLists.current()}
            onPointerDown={() => reloadLists.current()}
            className="bg-black border border-[#2a2f37] rounded-lg text-xs px-2 py-1.5 max-w-[46vw]"
            aria-label="Show"
          >
            <option value="">{shows.length ? "Pick the show…" : "No open shows: make one in Go Live"}</option>
            {shows.map((s) => <option key={s.id} value={s.id}>{s.live_state === "on_air" ? "● " : ""}{s.title}</option>)}
          </select>
        )}
        <span className="flex-1" />
        {!phones && mvLive && (
          <Pill on={mvOn} onClick={() => { const v = !mvOn; setMvOn(v); try { localStorage.setItem("bb_mv", v ? "on" : "off"); } catch {} }}>
            🖥 <span className="max-sm:hidden">MV</span>
          </Pill>
        )}
        {!phones && state.mode && (
          <Pill on={camPanel} onClick={() => setCamPanel((v) => !v)}>📷 <span className="max-sm:hidden">Camera</span></Pill>
        )}
        {!phones && hy?.linked && (
          <Pill onClick={() => setAddingPhones(true)}>📱 <span className="max-sm:hidden">Phones</span></Pill>
        )}
        {phones ? (
          <Pill onClick={() => setAddingPhones(true)}>📱 <span className="max-sm:hidden">Phones</span></Pill>
        ) : (
          <Pill on={recording} onClick={() => { if (recording && !confirm("Stop recording?")) return; send({ type: "record", on: !recording }); }}>
            {recording ? "● REC" : "REC"}
          </Pill>
        )}
        {token && <Pill on={preroll.running.length > 0} onClick={() => { preroll.load(); setPrerollOpen(true); }}>
          🎞 <span className="max-sm:hidden">{preroll.running.length ? "PRE-ROLL ON" : "Pre-roll"}</span></Pill>}
        {token && <ShowMode token={token} rolling={streaming} title={onAirTitle} onError={flash} />}
        <Pill on={streaming} busy={streamBusy} onClick={() => { if (streaming && !confirm("Stop the live stream?")) return; send({ type: "stream", on: !streaming }); }}>
          {streaming ? "● ON AIR" : streamBusy ? (phones ? "GOING LIVE…" : "STREAM…") : phones ? "GO LIVE" : "STREAM"}
        </Pill>
        <Pill onClick={() => setEditing(true)} aria-label="Sources">
          <span className="max-sm:hidden">Sources</span><span className="sm:hidden">⚙︎</span>
        </Pill>
        <a href="https://bazzy.tv/about/black/" target="_blank" rel="noopener"
          className="px-2.5 py-1.5 rounded-lg text-[11px] sm:text-xs font-bold text-[#8b929c] hover:text-white">About</a>
      </header>

      {!phones && mvOn && mvLive ? (
        /* The ATEM's own multiview (preview, program and every input), live from the Mac mini */
        <section className="relative w-full aspect-video max-h-[62vh] bg-black rounded-xl overflow-hidden border mx-auto" style={{ borderColor: C.line }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img ref={mvImg} alt="ATEM multiview" className="absolute inset-0 w-full h-full object-contain" />
          <span className="absolute top-2 left-2 text-[10px] font-bold tracking-[.12em] px-1.5 py-0.5 rounded bg-black/60 text-[#8b929c]">MULTIVIEW</span>
        </section>
      ) : (<>
      {/* Program / Preview monitors */}
      <section className="grid grid-cols-2 gap-2 sm:gap-3">
        <BigScreen kind="pvw" input={state.preview} label={labelFor(state.preview, "pvw")} source={sourceAt(state.preview, "pvw")} pass={passFor}
          online={state.preview == null || camOn(state.preview, sourceAt(state.preview, "pvw")?.phone)} />
        <BigScreen kind="pgm" input={state.program} label={labelFor(state.program, "pgm")} source={sourceAt(state.program, "pgm")} pass={passFor}
          ftb={!!state.ftb} online={state.program == null || camOn(state.program, sourceAt(state.program, "pgm")?.phone)} />
      </section>

      {/* Multiview tiles (tap = preview). On phones they can be hidden to save data. */}
      {monitors.length > 0 && (
        <section className="min-h-0">
          <button onClick={() => setTiles((t) => !t)} className="sm:hidden text-[11px] font-bold tracking-widest text-[#8b929c] mb-1.5">
            {tiles ? "▾ HIDE TILES" : "▸ SHOW TILES"}
          </button>
          <div className={`${tiles ? "grid" : "hidden"} sm:grid grid-cols-3 sm:grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-1.5 sm:gap-2.5 max-h-[22vh] sm:max-h-[26vh] overflow-y-auto`}>
            {monitors.map((s) => {
              const onPgm = isPgm(s), onPvw = isPvw(s) && !onPgm;
              const fs = feedStatus[s.input];
              const phoneTile = phones || !!s.phone;
              const pn = s.phone ?? s.input;
              const live = camOn(s.input, s.phone);
              const showQr = phoneTile && !!curShow && !live;   // not connected yet: its code is the tile
              return (
                <button key={sid(s)}
                  onClick={() => {
                    if (showQr) { setBigQr(pn); return; }
                    pick("preview", s);
                    if (phoneTile && s.previewUrl) setPeek(s);
                  }}
                  className="relative aspect-video bg-black rounded-lg overflow-hidden text-left active:scale-[.97] transition-transform"
                  style={{ border: `2px solid ${onPgm ? C.pgm : onPvw ? C.pvw : C.line}` }}>
                  {showQr ? (
                    <span className="absolute inset-0 grid place-items-center pt-3 pb-5">
                      <span className="h-[60%] aspect-square bg-white rounded p-0.5" aria-label={`Phone ${pn} code`}
                        dangerouslySetInnerHTML={{ __html: qrSvg(phonePageLink(curShow!.cameras[pn - 1], pn, phoneNames[pn], curShow!.title)) }} />
                    </span>
                  ) : s.previewUrl && live
                    ? <Monitor url={s.previewUrl} pass={passFor(s.previewUrl)} onStatus={setStatusFor(s.input)} />
                    : <span className="absolute inset-0 grid place-items-center text-[#3c434d] text-xl sm:text-3xl font-bold">{phoneTile ? s.label.match(/\d+$/)?.[0] ?? pn : s.input}</span>}
                  {phoneTile && (
                    <span className="absolute top-1 right-1 text-[9px] sm:text-[10px] font-bold px-1.5 py-0.5 rounded"
                      style={camOn(s.input, s.phone) ? { background: "rgba(0,0,0,.6)", color: C.pvw } : { background: "rgba(0,0,0,.6)", color: C.dim }}>
                      {live ? "● ON" : showQr ? "SCAN ▸" : "WAITING"}
                    </span>
                  )}
                  {phones && (state.audio ? state.audio === s.input : state.program === s.input) && (
                    <span className="absolute bottom-6 right-1 text-[11px]">🔊</span>
                  )}
                  <span className="absolute top-1 left-1 text-[9px] sm:text-[10px] font-bold px-1.5 py-0.5 rounded bg-black/60"
                    style={{ color: s.type === "iphone" ? C.iphone : "#fff" }}>{s.type === "iphone" ? "📱 iPhone" : s.type === "ptz" ? "PTZ" : s.type === "camera" ? "CAM" : "SOURCE"}</span>
                  {!phoneTile && s.previewUrl && fs && (
                    <span className="absolute top-1 right-1 text-[9px] sm:text-[10px] font-bold px-1.5 py-0.5 rounded"
                      style={fs === "offline" ? { background: C.pgm, color: "#fff" } : { background: "rgba(0,0,0,.6)", color: fs === "live" ? C.pvw : C.accent }}>
                      {fs === "live" ? "● LIVE" : fs === "buffering" ? "◌ BUFFERING" : "✕ OFFLINE"}
                    </span>
                  )}
                  <span className="absolute inset-x-0 bottom-0 px-2 py-1 text-[10px] sm:text-[12px] font-semibold truncate bg-gradient-to-t from-black/80 to-transparent">{s.label}</span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      </>)}
      {!phones && mvOn && !mvLive && state.multiview && /permission|no-device/.test(state.multiview) && (
        <p className="text-[11px] text-[#8b929c]">
          🖥 Multiview: {state.multiview === "no-device"
            ? "connect the ATEM's USB-C (webcam) port to the Mac mini and set its USB output to Multiview."
            : "allow the camera on the Mac mini: System Settings → Privacy & Security → Camera."}
        </p>
      )}

      <div className="flex-1 min-h-0 max-sm:hidden" />

      {/* Buses + transition. iPad: rows side by side with the transition block; iPhone: grids, then thumb buttons */}
      <section className="grid lg:grid-cols-[1fr_auto] gap-3 items-end">
        <div className="flex flex-col gap-2 min-w-0">
          <Bus name="PROGRAM" color={C.pgm} sources={sources} isOn={isPgm} onPick={(s) => pick("program", s)} />
          <Bus name="PREVIEW" color={C.pvw} sources={sources} isOn={isPvw} onPick={(s) => pick("preview", s)} />
          {phones && (
            <Bus name="🔊 SOUND" color={C.accent} isOn={(s) => s.input === (state.audio ?? 0)} onPick={(s) => send({ type: "audio", input: s.input })}
              sources={[{ input: 0, label: "Follows picture", type: "other", previewUrl: "" }, ...sources]} />
          )}
        </div>
        {/* iPad / desktop */}
        <div className="max-sm:hidden grid grid-cols-2 lg:grid-cols-[110px_110px] gap-2">
          <BigBtn onClick={() => send({ type: "cut" })} activeColor={C.pgm}>CUT</BigBtn>
          <BigBtn onClick={() => send({ type: "auto" })} lit={!!state.inTransition} activeColor={C.pgm}>AUTO</BigBtn>
          <Styles className="col-span-2" list={phones ? PHONE_STYLES : STYLES} on={state.transitionStyle} pick={(style) => send({ type: "style", style })} />
          <BigBtn onClick={() => send({ type: "ftb" })} lit={!!state.ftb || !!state.ftbInTransition} blink activeColor={C.pgm} className="col-span-2 h-12">FTB</BigBtn>
        </div>
      </section>

      {/* iPhone: transition controls stay under your thumbs while the buses scroll */}
      <div className="sm:hidden sticky bottom-0 -mx-3 px-3 pt-2 bg-black/95 backdrop-blur border-t border-[#1d2027] flex flex-col gap-1.5"
        style={{ paddingBottom: "max(10px, env(safe-area-inset-bottom))", marginBottom: "calc(-1 * max(12px, env(safe-area-inset-bottom)))" }}>
        <Styles list={phones ? PHONE_STYLES : STYLES} on={state.transitionStyle} pick={(style) => send({ type: "style", style })} />
        <div className="grid grid-cols-[1fr_1fr_.7fr] gap-1.5">
          <BigBtn onClick={() => send({ type: "cut" })} activeColor={C.pgm}>CUT</BigBtn>
          <BigBtn onClick={() => send({ type: "auto" })} lit={!!state.inTransition} activeColor={C.pgm}>AUTO</BigBtn>
          <BigBtn onClick={() => send({ type: "ftb" })} lit={!!state.ftb || !!state.ftbInTransition} blink activeColor={C.pgm}>FTB</BigBtn>
        </div>
      </div>

      {camPanel && !phones && (
        <CameraPanel sources={sources} preview={state.preview ?? null} ccu={state.ccu ?? {}} send={send} onClose={() => setCamPanel(false)} />
      )}

      {bigQr !== null && curShow && <BigQR show={curShow} n={bigQr} name={phoneNames[bigQr]} onClose={() => setBigQr(null)} />}

      {peek && (
        /* a live phone, big for a moment (tap to close) */
        <div className="fixed inset-0 z-[125] grid place-items-center bg-black/70 p-4" onClick={() => setPeek(null)}>
          <div className="relative w-full max-w-[900px] aspect-video bg-black rounded-2xl overflow-hidden border-2" style={{ borderColor: C.pvw }}>
            <Monitor url={peek.previewUrl} pass={passFor(peek.previewUrl)} />
            <span className="absolute top-3 left-3 text-sm font-black px-2 py-1 rounded bg-black/60" style={{ color: C.pvw }}>PREVIEW · {peek.label}</span>
          </div>
        </div>
      )}

      {addingPhones && (
        <AddPhones show={curShow} names={phoneNames} count={Math.max(phones ? sources.length : sources.filter((x) => x.phone).length, 1)} cams={phones ? state.cams ?? {} : hy?.cams ?? {}}
          onMore={phones ? () => send({ type: "sources", data: { sources: [...sources, { input: sources.length + 1, label: "", type: "iphone", previewUrl: "" }] } }) : undefined}
          onClose={() => setAddingPhones(false)} />
      )}

      {editing && phones && (
        <PhoneNames sources={sources} onClose={() => setEditing(false)}
          onSave={(next) => { send({ type: "sources", data: { sources: next } }); setEditing(false); }} />
      )}
      {editing && !phones && (
        <SourcesEditor
          sources={sources}
          feeds={feeds}
          onClose={() => setEditing(false)}
          onSave={(next) => { send({ type: "sources", data: { sources: next } }); setEditing(false); }}
        />
      )}

      {prerollOpen && <PrerollPanel shows={preroll.shows} load={preroll.load} onClose={() => setPrerollOpen(false)} onError={flash} />}

      {toast && (
        <div className="fixed left-1/2 -translate-x-1/2 bottom-[max(24px,env(safe-area-inset-bottom))] z-[120] px-4 py-2.5 rounded-xl text-sm font-semibold text-white shadow-2xl" style={{ background: C.pgm }}>
          {toast}
        </div>
      )}
    </Shell>
  );
}

// ── pieces ──────────────────────────────────────────────────────────────────────────────────────
function Shell({ children }: { children: React.ReactNode }) {
  // Covers the site's header and footer: the switcher is a full-screen tool
  return (
    <div className="fixed inset-0 z-[100] bg-black text-[#e8eaed] overflow-y-auto overscroll-none select-none [-webkit-tap-highlight-color:transparent]"
      style={{ fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif' }}>
      <div className="min-h-full flex flex-col gap-2.5 sm:gap-3 max-w-[1400px] mx-auto"
        style={{ padding: "max(10px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) max(12px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left))" }}>
        {children}
      </div>
    </div>
  );
}

function Gate({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex-1 grid place-items-center text-center">
      <div>
        <div className="text-[13px] font-black tracking-[.3em] text-[#5a5f6b] mb-3">BAZZY BLACK</div>
        <h2 className="text-2xl font-bold">{title}</h2>
        {children}
      </div>
    </div>
  );
}

function Pill({ on, busy, children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { on?: boolean; busy?: boolean }) {
  return (
    <button {...rest}
      className="px-3 sm:px-4 py-2 rounded-xl border text-[12px] sm:text-[14px] font-bold whitespace-nowrap active:scale-[.97] transition-transform"
      style={on ? { background: C.pgm, borderColor: C.pgm, color: "#fff" } : busy ? { background: C.accent, borderColor: C.accent, color: "#111" } : { background: C.panel, borderColor: C.line }}>
      {children}
    </button>
  );
}

function BigScreen({ kind, input, label, source, pass, ftb, online = true }: {
  kind: "pgm" | "pvw"; input?: number | null; label: string; source?: Source; pass: (u: string) => string | undefined; ftb?: boolean; online?: boolean;
}) {
  const color = kind === "pgm" ? C.pgm : C.pvw;
  return (
    <div className="flex flex-col gap-1 min-w-0">
      <span className="text-[10px] sm:text-xs font-bold tracking-[.12em]" style={{ color }}>{kind === "pgm" ? "PROGRAM" : "PREVIEW"}</span>
      <div className="relative aspect-video bg-black rounded-lg sm:rounded-xl overflow-hidden" style={{ border: `3px solid ${color}` }}>
        {source?.previewUrl && online
          ? <Monitor key={source.previewUrl} url={source.previewUrl} pass={pass(source.previewUrl)} />
          : <span className="absolute inset-0 grid place-items-center text-[#3c434d] text-2xl sm:text-4xl font-bold">{input ?? "—"}</span>}
        <span className="absolute inset-x-0 bottom-0 px-2 sm:px-3 py-1 sm:py-1.5 text-[11px] sm:text-[13px] font-semibold truncate bg-gradient-to-t from-black/80 to-transparent">{label}</span>
        {kind === "pgm" && (
          <span className={`absolute inset-0 bg-black grid place-items-center font-bold text-xs sm:text-base transition-opacity duration-300 ${ftb ? "opacity-85" : "opacity-0 pointer-events-none"}`} style={{ color: C.pgm }}>
            FADE TO BLACK
          </span>
        )}
      </div>
    </div>
  );
}

function Bus({ name, color, sources, isOn, onPick }: { name: string; color: string; sources: Source[]; isOn: (s: Source) => boolean; onPick: (s: Source) => void }) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2 min-w-0">
      <span className="sm:w-[72px] text-[10px] sm:text-xs font-bold tracking-[.08em] text-[#8b929c]">{name}</span>
      {/* iPhone: a 3-across grid; iPad: one scrolling row */}
      <div className="grid grid-cols-3 sm:grid-cols-none sm:grid-flow-col sm:auto-cols-[minmax(84px,1fr)] gap-1.5 sm:gap-2 sm:overflow-x-auto flex-1">
        {sources.map((s) => {
          const lit = isOn(s);
          return (
            <button key={sid(s)} onClick={() => onPick(s)}
              className="h-[52px] sm:h-[58px] px-1.5 rounded-xl border text-[12px] sm:text-[13px] font-semibold leading-tight active:scale-[.97] transition-transform"
              style={lit ? { background: color, borderColor: color, color: "#fff" } : { background: C.panel, borderColor: s.type === "iphone" ? "#234567" : C.line }}>
              <span className="line-clamp-2">{s.label}</span>
              <small className="block text-[10px] font-medium" style={{ color: lit ? "rgba(255,255,255,.8)" : C.dim }}>
                {s.input === 0 ? "AUTO" : s.type === "iphone" && !s.phone ? "📱 PHONE" : s.phone ? `📱 ${s.sub ?? `IN ${s.input}`}` : <>IN {s.input}</>}
              </small>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Styles({ on, pick, list = STYLES, className = "" }: { on?: number; pick: (v: number) => void; list?: [string, number][]; className?: string }) {
  return (
    <div className={`grid gap-1 ${className}`} style={{ gridTemplateColumns: `repeat(${list.length}, minmax(0, 1fr))` }}>
      {list.map(([n, v]) => (
        <button key={v} onClick={() => pick(v)}
          className="h-9 rounded-lg border text-[11px] font-bold active:scale-[.97]"
          style={on === v ? { background: C.accent, borderColor: C.accent, color: "#111" } : { background: C.panel, borderColor: C.line }}>
          {n}
        </button>
      ))}
    </div>
  );
}

function BigBtn({ children, onClick, lit, blink, activeColor, className = "" }: {
  children: React.ReactNode; onClick: () => void; lit?: boolean; blink?: boolean; activeColor: string; className?: string;
}) {
  return (
    <button onClick={onClick}
      className={`h-14 sm:h-[58px] rounded-xl border text-[17px] font-black tracking-[.06em] active:scale-[.97] transition-transform ${lit && blink ? "animate-pulse" : ""} ${className}`}
      style={lit ? { background: activeColor, borderColor: activeColor, color: "#fff" } : { background: C.panel, borderColor: C.line }}>
      {children}
    </button>
  );
}

function SourcesEditor({ sources, feeds, onClose, onSave }: {
  sources: Source[]; feeds: Feed[]; onClose: () => void; onSave: (s: Source[]) => void;
}) {
  // ATEM tab: its own inputs only (hybrid phone buttons come from the PHONES tab). PHONES tab: just the phones.
  const [rows, setRows] = useState<Source[]>(() => sources.filter((s) => !s.phone).map((s) => ({ ...s })));
  const set = (i: number, patch: Partial<Source>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const used = useMemo(() => new Set(rows.map((r) => r.previewUrl)), [rows]);
  const newFeeds = feeds.filter((f) => !used.has(f.hls_url));
  const nextInput = () => Math.max(0, ...rows.filter((r) => r.input < 1000).map((r) => r.input)) + 1;

  return (
    <div className="fixed inset-0 z-[110] bg-black/70 grid place-items-center p-3" onClick={onClose}>
      <div className="w-full max-w-[880px] max-h-[90dvh] overflow-y-auto rounded-2xl border p-4 sm:p-5 select-text" style={{ background: C.panel, borderColor: C.line }} onClick={(e) => e.stopPropagation()}>
        <h2 className="text-lg font-bold">Sources</h2>
        <p className="text-[13px] text-[#8b929c] mt-1 mb-3">
          Match each ATEM input to a name. For a phone, pick its Bazzy Live stream (Larix) to watch it in a tile. To put a phone on air,
          its picture also has to reach that ATEM input (a decoder, or the Mac mini&apos;s HDMI out).
        </p>

        {newFeeds.length > 0 && (
          <div className="mb-3 p-3 rounded-xl border border-dashed" style={{ borderColor: "#234567" }}>
            <div className="text-xs font-bold tracking-widest mb-2" style={{ color: C.iphone }}>ON AIR ON BAZZY LIVE NOW</div>
            <div className="flex flex-wrap gap-2">
              {newFeeds.map((f) => (
                <button key={f.id}
                  onClick={() => setRows((r) => [...r, { input: nextInput(), label: `iPhone · ${f.performer || f.title}`.slice(0, 60), type: "iphone", previewUrl: f.hls_url }])}
                  className="px-3 py-1.5 rounded-full text-xs font-semibold border" style={{ borderColor: "#234567" }}>
                  + 📱 {f.performer || f.title}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-col gap-2">
          {rows.map((s, i) => {
            const feed = feeds.find((f) => f.hls_url === s.previewUrl);
            return (
              <div key={i} className="grid grid-cols-[88px_1fr_36px] sm:grid-cols-[70px_1fr_110px_1.6fr_36px] gap-2 p-2 sm:p-0 rounded-xl sm:rounded-none border sm:border-0" style={{ borderColor: C.line }}>
                <Field type="number" inputMode="numeric" value={s.input || ""} placeholder="In" onChange={(e) => set(i, { input: +e.target.value })} />
                <Field value={s.label} placeholder="Name" onChange={(e) => set(i, { label: e.target.value })} />
                <button onClick={() => setRows((r) => r.filter((_, j) => j !== i))} title="Remove" className="rounded-lg border sm:order-last" style={{ borderColor: C.line }}>✕</button>
                <select value={s.type} onChange={(e) => set(i, { type: e.target.value as Source["type"] })}
                  className="col-span-1 bg-black border rounded-lg px-2 py-2 text-sm" style={{ borderColor: C.line }}>
                  <option value="camera">camera</option><option value="ptz">ptz</option><option value="iphone">iphone</option><option value="other">other</option>
                </select>
                <select
                  value={feed ? feed.hls_url : s.previewUrl ? "custom" : ""}
                  onChange={(e) => set(i, { previewUrl: e.target.value === "custom" ? (s.previewUrl || "https://") : e.target.value })}
                  className="col-span-2 sm:col-span-1 bg-black border rounded-lg px-2 py-2 text-sm min-w-0" style={{ borderColor: C.line }}>
                  <option value="">No preview</option>
                  {feeds.map((f) => <option key={f.id} value={f.hls_url}>📡 {f.performer || f.title}</option>)}
                  <option value="custom">Link (https://…m3u8)</option>
                </select>
                {!feed && s.previewUrl && (
                  <Field className="col-span-3 sm:col-start-4 sm:col-span-1" value={s.previewUrl} placeholder="https://…/stream.m3u8" onChange={(e) => set(i, { previewUrl: e.target.value })} />
                )}
              </div>
            );
          })}
        </div>

        <div className="flex gap-2 mt-4">
          <button onClick={() => setRows((r) => [...r, { input: nextInput(), label: "", type: "camera", previewUrl: "" }])}
            className="px-4 py-2.5 rounded-xl border text-sm" style={{ borderColor: C.line }}>+ Add</button>
          <span className="flex-1" />
          <button onClick={onClose} className="px-4 py-2.5 rounded-xl border text-sm" style={{ borderColor: C.line }}>Cancel</button>
          <button
            onClick={() => onSave(rows.filter((r) => r.input > 0).map((r) => ({ ...r, label: r.label.trim() || `Input ${r.input}`, previewUrl: r.previewUrl.trim() })))}
            className="px-5 py-2.5 rounded-xl text-sm font-bold text-[#111]" style={{ background: C.accent }}>Save</button>
        </div>
      </div>
    </div>
  );
}

/* ── 📷 Camera panel: the same camera control as ATEM Software Control, through the ATEM ─────────────── */
type CCSend = (cmd: object) => void;
const SHUTTERS: [string, number][] = [["1/50", 20000], ["1/60", 16667], ["1/100", 10000], ["1/120", 8333], ["1/250", 4000], ["1/500", 2000]];
const GAINS = [-6, 0, 6, 12, 18, 24];

function useThrottled(fn: (v: number) => void, ms = 80) {
  const last = useRef(0), timer = useRef<ReturnType<typeof setTimeout>>(), latest = useRef(0);
  return useCallback((v: number, final = false) => {
    latest.current = v;
    const now = Date.now();
    clearTimeout(timer.current);
    if (final || now - last.current >= ms) { last.current = now; fn(v); }
    else timer.current = setTimeout(() => { last.current = Date.now(); fn(latest.current); }, ms);
  }, [fn, ms]);
}

function CCSlider({ label, value, min, max, step = 0.001, fmt, onChange, left, right }: {
  label: string; value: number | undefined; min: number; max: number; step?: number; fmt: (v: number) => string;
  onChange: (v: number, final?: boolean) => void; left?: string; right?: string;
}) {
  const [v, setV] = useState<number>(value ?? (min + max) / 2);
  const dragging = useRef(false);
  useEffect(() => { if (!dragging.current && value !== undefined) setV(value); }, [value]);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex justify-between text-[11px] font-bold tracking-[.1em] text-[#8b929c]">
        <span>{label}</span><span className="text-white tabular-nums">{value === undefined && !dragging.current ? "—" : fmt(v)}</span>
      </div>
      <input type="range" min={min} max={max} step={step} value={v}
        onPointerDown={() => (dragging.current = true)}
        onPointerUp={() => { dragging.current = false; onChange(v, true); }}
        onChange={(e) => { const n = Number(e.target.value); setV(n); onChange(n); }}
        className="w-full h-8 accent-[#f2a516]" />
      {(left || right) && <div className="flex justify-between text-[10px] text-[#5a5f6b] -mt-1"><span>{left}</span><span>{right}</span></div>}
    </div>
  );
}

function Chip({ on, children, onClick }: { on?: boolean; children: React.ReactNode; onClick: () => void }) {
  return (
    <button onClick={onClick} className="h-9 px-2.5 rounded-lg border text-[12px] font-bold active:scale-[.97]"
      style={on ? { background: C.accent, borderColor: C.accent, color: "#111" } : { background: "#0b0c0f", borderColor: C.line }}>
      {children}
    </button>
  );
}

function CameraPanel({ sources, preview, ccu, send, onClose }: {
  sources: Source[]; preview: number | null; ccu: NonNullable<SwState["ccu"]>; send: CCSend; onClose: () => void;
}) {
  const cams = sources.filter((s) => s.type === "camera" && s.input >= 1 && s.input <= 20);
  const [follow, setFollow] = useState(true);
  const [picked, setPicked] = useState<number | null>(null);
  const input = follow && preview && cams.some((c) => c.input === preview) ? preview : picked ?? cams[0]?.input ?? 1;
  const cur = ccu[String(input)] ?? {};
  const num = (k: string, i = 0) => { const v = cur[k]?.[i]; return typeof v === "number" ? v : undefined; };
  const cc = useCallback((cat: number, param: number, kind: string, values: number[] = []) =>
    send({ type: "camera", input, cat, param, kind, values }), [send, input]);

  const iris = useThrottled(useCallback((v) => cc(0, 3, "float", [v]), [cc]));
  const focus = useThrottled(useCallback((v) => cc(0, 0, "float", [v]), [cc]));
  const zoom = useThrottled(useCallback((v) => cc(0, 8, "float", [v]), [cc]));
  const wbK = num("1.2", 0), tint = num("1.2", 1) ?? 0;
  const wb = useThrottled(useCallback((v) => cc(1, 2, "int16", [Math.round(v), Math.round(tint)]), [cc, tint]));
  const tintSet = useThrottled(useCallback((v) => cc(1, 2, "int16", [Math.round(wbK ?? 5600), Math.round(v)]), [cc, wbK]));
  const lift = (cur["8.0"] as number[] | undefined) ?? [0, 0, 0, 0];
  const black = useThrottled(useCallback((v) => cc(8, 0, "float", [lift[0] ?? 0, lift[1] ?? 0, lift[2] ?? 0, v]), [cc, lift]));
  const hueSat = (cur["8.6"] as number[] | undefined) ?? [0, 1];
  const sat = useThrottled(useCallback((v) => cc(8, 6, "float", [hueSat[0] ?? 0, v]), [cc, hueSat]));
  const gain = num("1.13"), shutterUs = num("1.5");

  return (
    <div className="fixed z-[105] inset-x-0 bottom-0 max-h-[58dvh] sm:inset-x-auto sm:right-3 sm:top-16 sm:bottom-3 sm:w-[380px] sm:max-h-none
      rounded-t-2xl sm:rounded-2xl border overflow-y-auto shadow-2xl select-none"
      style={{ background: "#14161b", borderColor: C.line, paddingBottom: "max(12px, env(safe-area-inset-bottom))" }}>
      <div className="sticky top-0 z-10 px-4 pt-3 pb-2 flex items-center gap-2" style={{ background: "#14161b" }}>
        <h2 className="font-black tracking-[.14em] text-[13px] flex-1">📷 CAMERA</h2>
        <button onClick={() => setFollow((f) => !f)} className="text-[11px] font-bold px-2 py-1 rounded-lg border"
          style={follow ? { borderColor: C.pvw, color: C.pvw } : { borderColor: C.line, color: C.dim }}>
          {follow ? "● FOLLOWS PREVIEW" : "FOLLOW PREVIEW"}
        </button>
        <button onClick={onClose} className="text-[12px] px-2 py-1 rounded-lg border" style={{ borderColor: C.line }}>✕</button>
      </div>
      <div className="px-4 flex flex-col gap-4">
        {cams.length === 0 ? (
          <p className="text-sm text-[#8b929c]">No cameras in Sources yet: set each camera&apos;s type to &quot;camera&quot; in Sources.</p>
        ) : (
          <div className="flex gap-1.5 flex-wrap">
            {cams.map((c) => (
              <button key={c.input} onClick={() => { setFollow(false); setPicked(c.input); }}
                className="px-3 h-9 rounded-lg border text-[12px] font-bold"
                style={c.input === input ? { background: C.pvw, borderColor: C.pvw, color: "#fff" } : { background: "#0b0c0f", borderColor: C.line }}>
                {c.label.split("·")[0].trim() || `CAM ${c.input}`}
              </button>
            ))}
          </div>
        )}

        <section className="flex flex-col gap-3">
          <div className="flex items-end gap-2">
            <div className="flex-1"><CCSlider label="IRIS" value={num("0.3")} min={0} max={1} fmt={(v) => `${Math.round(v * 100)}%`} onChange={iris} left="close" right="open" /></div>
            <Chip onClick={() => cc(0, 5, "void")}>AUTO</Chip>
          </div>
          <div>
            <div className="text-[11px] font-bold tracking-[.1em] text-[#8b929c] mb-1 flex justify-between"><span>GAIN</span><span className="text-white">{gain === undefined ? "—" : `${gain > 0 ? "+" : ""}${gain} dB`}</span></div>
            <div className="grid grid-cols-6 gap-1">{GAINS.map((g) => <Chip key={g} on={gain === g} onClick={() => cc(1, 13, "int8", [g])}>{g > 0 ? `+${g}` : g}</Chip>)}</div>
          </div>
          <div>
            <div className="text-[11px] font-bold tracking-[.1em] text-[#8b929c] mb-1">SHUTTER</div>
            <div className="grid grid-cols-6 gap-1">{SHUTTERS.map(([n, us]) => <Chip key={us} on={shutterUs !== undefined && Math.abs(shutterUs - us) < 50} onClick={() => cc(1, 5, "int32", [us])}>{n}</Chip>)}</div>
          </div>
        </section>

        <section className="flex flex-col gap-3 pt-3 border-t" style={{ borderColor: C.line }}>
          <div className="flex items-end gap-2">
            <div className="flex-1"><CCSlider label="FOCUS" value={num("0.0")} min={0} max={1} fmt={(v) => `${Math.round(v * 100)}`} onChange={focus} left="near" right="far" /></div>
            <Chip onClick={() => cc(0, 1, "void")}>AUTO</Chip>
          </div>
          <CCSlider label="ZOOM" value={num("0.8")} min={0} max={1} fmt={(v) => `${Math.round(v * 100)}%`} onChange={zoom} left="wide" right="tele" />
        </section>

        <section className="flex flex-col gap-3 pt-3 border-t" style={{ borderColor: C.line }}>
          <div className="flex items-end gap-2">
            <div className="flex-1"><CCSlider label="WHITE BALANCE" value={wbK} min={2500} max={10000} step={50} fmt={(v) => `${Math.round(v)} K`} onChange={wb} left="warm light" right="cool light" /></div>
            <Chip onClick={() => cc(1, 3, "void")}>AUTO</Chip>
          </div>
          <CCSlider label="TINT" value={num("1.2", 1)} min={-50} max={50} step={1} fmt={(v) => `${Math.round(v)}`} onChange={tintSet} left="green" right="magenta" />
          <CCSlider label="BLACKS" value={(cur["8.0"] as number[] | undefined)?.[3]} min={-0.5} max={0.5} fmt={(v) => v.toFixed(2)} onChange={black} left="crush" right="lift" />
          <CCSlider label="SATURATION" value={(cur["8.6"] as number[] | undefined)?.[1]} min={0} max={2} fmt={(v) => `${Math.round(v * 100)}%`} onChange={sat} />
          <button onClick={() => { if (confirm("Reset this camera's colour (blacks, saturation, lift/gamma/gain) to default?")) cc(8, 7, "void"); }}
            className="self-start text-[11px] font-bold px-3 py-1.5 rounded-lg border text-[#8b929c]" style={{ borderColor: C.line }}>Reset colour</button>
        </section>
        <p className="text-[10px] text-[#5a5f6b]">Through the ATEM, like ATEM Software Control. Iris, focus and zoom need an electronic lens. Camera numbers must match ATEM inputs.</p>
      </div>
    </div>
  );
}

const larixLink = (url: string, n: number, name?: string) =>
  `larix://set/v1?conn[][url]=${encodeURIComponent(url)}&conn[][name]=${encodeURIComponent(`Bazzy ${name || `Phone ${n}`}`)}&conn[][overwrite]=on`;
// What a phone's code opens: Bazzy's phone page (copy address / open in Larix); the address rides in the #fragment
const phonePageLink = (url: string, n: number, name?: string, show?: string) =>
  `${typeof window !== "undefined" ? window.location.origin : ""}/phone#${new URLSearchParams({ u: url, n: name || `Phone ${n}`, ...(show ? { s: show } : {}) })}`;
const qrSvg = (text: string) => {
  const q = qrcode(0, "L");
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize: 3, margin: 2, scalable: true });
};

/* A phone's code, full screen: hold the iPad up and the band member scans it with the phone's Camera app */
function BigQR({ show, n, name, onClose }: { show: Show; n: number; name?: string; onClose: () => void }) {
  const url = show.cameras[n - 1];
  const [copied, setCopied] = useState(false);
  return (
    <div className="fixed inset-0 z-[130] bg-black grid place-items-center p-4" onClick={onClose}>
      <div className="flex flex-col items-center gap-4 w-full max-w-[640px]" onClick={(e) => e.stopPropagation()}>
        <div className="text-center">
          <div className="text-[13px] font-black tracking-[.3em] text-[#5a5f6b]">BAZZY BLACK</div>
          <div className="text-3xl sm:text-4xl font-black mt-1">📱 {(name || `Phone ${n}`).toUpperCase()}</div>
          <div className="text-sm text-[#8b929c] mt-1">{show.title}: scan with the phone&apos;s Camera app and follow the steps on the phone</div>
        </div>
        <div className="w-full max-w-[min(80vw,62vh)] aspect-square bg-white rounded-2xl p-3" dangerouslySetInnerHTML={{ __html: qrSvg(phonePageLink(url, n, name, show.title)) }} />
        <div className="flex gap-2">
          <button onClick={async () => { try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch {} }}
            className="px-5 py-3 rounded-xl text-sm font-black text-[#111]" style={{ background: copied ? C.pvw : C.accent }}>
            {copied ? "✓ Copied" : "📋 Copy link"}
          </button>
          <button onClick={onClose} className="px-5 py-3 rounded-xl border text-sm font-bold" style={{ borderColor: C.line }}>Done</button>
        </div>
      </div>
    </div>
  );
}

function AddPhones({ show, names, count, cams, onMore, onClose }: {
  show?: Show; names: Record<number, string>; count: number; cams: Record<string, boolean>; onMore?: () => void; onClose: () => void;
}) {
  const [big, setBig] = useState<number | null>(null);
  useBackCloses(big !== null, () => setBig(null));
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (text: string, tag: string) => {
    try { await navigator.clipboard.writeText(text); }
    catch {   // older iOS: select a hidden field and copy
      const t = document.createElement("textarea"); t.value = text; t.style.position = "fixed"; t.style.opacity = "0";
      document.body.appendChild(t); t.select(); document.execCommand("copy"); t.remove();
    }
    setCopied(tag); setTimeout(() => setCopied((c) => (c === tag ? null : c)), 2000);
  };
  const larix = larixLink;
  const qr = qrSvg;
  return (
    <div className="fixed inset-0 z-[110] bg-black/75 grid place-items-center p-3" onClick={onClose}>
      <div className="w-full max-w-[900px] max-h-[92dvh] overflow-y-auto rounded-2xl border p-4 sm:p-5 select-text" style={{ background: C.panel, borderColor: C.line }} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-3">
          <h2 className="text-lg font-bold flex-1">📱 Add the band&apos;s phones</h2>
          <button onClick={onClose} className="px-3 py-1.5 rounded-lg border text-sm" style={{ borderColor: C.line }}>Done</button>
        </div>
        {!show ? (
          <p className="text-sm text-[#8b929c] mt-3">Pick the show first (PHONES tab, top of the switcher). Each phone becomes a camera of that show.</p>
        ) : (
          <>
            <ol className="text-[13px] text-[#8b929c] mt-2 mb-4 space-y-1 list-decimal list-inside">
              <li>On the venue Wi‑Fi, point the phone&apos;s Camera app at its code and open the link. <b className="text-white">No app needed.</b></li>
              <li>Tap <b className="text-white">● Start camera</b>, allow the camera, and turn the phone sideways. Its tile here turns <b style={{ color: C.pvw }}>● ON</b>.</li>
              <li>Or use <b className="text-white">Larix Broadcaster</b> (free app): the same page has a <b className="text-white">📋 Copy address</b> button and the Larix steps.</li>
            </ol>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {Array.from({ length: Math.min(8, count) }, (_, i) => i + 1).map((n) => {
                const url = show.cameras[n - 1];
                const nm = names[n] || `Phone ${n}`;
                const link = larix(url, n, nm);
                return (
                  <div key={n} className="rounded-xl border p-2.5 flex flex-col items-center gap-2" style={{ borderColor: cams[String(n)] ? C.pvw : C.line }}>
                    <div className="text-sm font-bold">{nm} {cams[String(n)] ? <span style={{ color: C.pvw }}>● ON</span> : null}</div>
                    <button onClick={() => setBig(n)} title="Show big" className="w-full max-w-[160px] aspect-square bg-white rounded-lg p-1"
                      dangerouslySetInnerHTML={{ __html: qr(phonePageLink(url, n, nm, show.title)) }} />
                    {/* The address itself: copy it, then Larix → ⚙ → Connections → + → URL → paste */}
                    <button onClick={() => copy(url, `u${n}`)}
                      className="w-full py-2.5 rounded-lg text-[13px] font-black text-[#111] active:scale-[.98]"
                      style={{ background: copied === `u${n}` ? C.pvw : C.accent }}>
                      {copied === `u${n}` ? "✓ Copied: paste in Larix" : `📋 Copy ${nm} link`}
                    </button>
                    <button onClick={() => copy(url, `u${n}`)} title="Tap to copy"
                      className="w-full text-left text-[10px] leading-snug font-mono break-all select-all px-2 py-1.5 rounded-lg border text-[#8b929c]"
                      style={{ borderColor: C.line, background: "#0b0c0f" }}>
                      {url}
                    </button>
                    <div className="flex gap-1.5 w-full">
                      <a href={link} className="flex-1 text-center text-[11px] font-bold py-1.5 rounded-lg text-white" style={{ background: C.pgm }}>Open in Larix</a>
                      <button
                        onClick={async () => {
                          const text = `Bazzy Live · ${show.title}: you're ${nm}. In Larix: ⚙ → Connections → + → paste this URL:\n${url}`;
                          if ((navigator as any).share) { (navigator as any).share({ title: `Phone ${n}`, text }).catch(() => {}); return; }
                          copy(text, `s${n}`);
                        }}
                        className="flex-1 text-[11px] font-bold py-1.5 rounded-lg border" style={{ borderColor: C.line }}>
                        {copied === `s${n}` ? "Copied" : "Send"}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
            {big !== null && <BigQR show={show} n={big} name={names[big]} onClose={() => setBig(null)} />}
            {count < 8 && onMore && (
              <button onClick={onMore} className="mt-3 px-4 py-2.5 rounded-xl border text-sm" style={{ borderColor: C.line }}>+ Another phone</button>
            )}
            <p className="text-[11px] text-[#5a5f6b] mt-3">
              Phones connect to {show.cameras[0]?.split("/").slice(0, 3).join("/")}: they need to be on that network
              (for cellular, Bazzy needs a public stream address). The codes carry the show&apos;s stream key: share them only with the band.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

/* PHONES tab → Sources: only the phones' names (iPhone 5, Drums cam…) and how many there are */
function PhoneNames({ sources, onClose, onSave }: { sources: Source[]; onClose: () => void; onSave: (s: Source[]) => void }) {
  const [rows, setRows] = useState(() => sources.map((s) => ({ ...s })));
  return (
    <div className="fixed inset-0 z-[110] bg-black/70 grid place-items-center p-3" onClick={onClose}>
      <div className="w-full max-w-[520px] rounded-2xl border p-4 sm:p-5 select-text" style={{ background: C.panel, borderColor: C.line }} onClick={(e) => e.stopPropagation()}>
        <h2 className="text-lg font-bold">📱 Phones</h2>
        <p className="text-[13px] text-[#8b929c] mt-1 mb-3">Name each phone (the band sees this name on its code). Cameras are set on the ATEM tab.</p>
        <div className="flex flex-col gap-2">
          {rows.map((r, i) => (
            <div key={r.input} className="flex gap-2 items-center">
              <span className="w-8 text-center text-xs font-bold text-[#8b929c]">📱{i + 1}</span>
              <Field className="flex-1" value={r.label} placeholder="iPhone 5"
                onChange={(e) => setRows((x) => x.map((y, j) => (j === i ? { ...y, label: e.target.value } : y)))} />
            </div>
          ))}
        </div>
        <div className="flex gap-2 mt-4">
          {rows.length > 1 && <button onClick={() => setRows((x) => x.slice(0, -1))} className="px-3 py-2.5 rounded-xl border text-sm" style={{ borderColor: C.line }}>− Phone</button>}
          {rows.length < 8 && <button onClick={() => setRows((x) => [...x, { input: x.length + 1, label: "", type: "iphone", previewUrl: "" }])} className="px-3 py-2.5 rounded-xl border text-sm" style={{ borderColor: C.line }}>+ Phone</button>}
          <span className="flex-1" />
          <button onClick={onClose} className="px-4 py-2.5 rounded-xl border text-sm" style={{ borderColor: C.line }}>Cancel</button>
          <button onClick={() => onSave(rows.map((r) => ({ ...r, type: "iphone" as const, label: r.label.trim() })))} className="px-5 py-2.5 rounded-xl text-sm font-bold text-[#111]" style={{ background: C.accent }}>Save</button>
        </div>
      </div>
    </div>
  );
}

function Field({ className = "", ...p }: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...p} className={`bg-black border rounded-lg px-2 py-2 text-sm min-w-0 ${className}`} style={{ borderColor: C.line }} />;
}
