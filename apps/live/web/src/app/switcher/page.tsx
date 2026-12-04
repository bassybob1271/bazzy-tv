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
import { useStore } from "@/store/useStore";

type Source = { input: number; label: string; type: "camera" | "iphone" | "other"; previewUrl: string };
type SwState = {
  mode?: string; connected?: boolean; model?: string | null;
  program?: number | null; preview?: number | null; inTransition?: boolean; transitionStyle?: number;
  ftb?: boolean; ftbInTransition?: boolean; streaming?: number | null; recording?: number | null;
  inputs?: Record<string, { longName?: string; shortName?: string }>;
  // Bazzy Black · Phones
  cams?: Record<string, boolean>; audio?: number; output?: string; show?: { id: string; title: string; pid: string } | null;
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

// ── HLS monitor (camera previews, Larix phones on Bazzy Live) ─────────────────────────────────────
const isAppleSafari = () =>
  typeof navigator !== "undefined" && /iPad|iPhone|Macintosh/.test(navigator.userAgent) &&
  /Safari/.test(navigator.userAgent) && !/Chrome|Chromium|CriOS|Electron|Edg/.test(navigator.userAgent);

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
      if (isAppleSafari() && v.canPlayType("application/vnd.apple.mpegurl")) {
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
  const reloadLists = useRef<() => void>(() => {});
  const [feedStatus, setFeedStatus] = useState<Record<number, FeedStatus>>({});
  const [editing, setEditing] = useState(false);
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

  const labelFor = useCallback((input?: number | null) =>
    input == null ? "—" : sources.find((s) => s.input === input)?.label || state.inputs?.[input]?.longName || `Input ${input}`,
  [sources, state.inputs]);

  // Keyboard on an iPad: 1–9 preview, space cut, enter auto
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (editing || (e.target as HTMLElement)?.closest?.("input,select,textarea")) return;
      if (e.key >= "1" && e.key <= "9" && sources[+e.key - 1]) send({ type: "preview", input: sources[+e.key - 1].input });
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
  const recording = state.recording === 1;
  const ready = link === "up" && online && state.connected;
  const current = stations.find((s) => s.name === station);
  const monitors = sources.filter((s) => s.type !== "other");
  const phones = state.mode === "phones";
  const camOn = (input: number) => !phones || !!state.cams?.[String(input)];
  const curShow = shows.find((s) => s.id === state.show?.id);

  // ── not signed in / not allowed ──
  if (hydrated && !isAuthenticated) {
    return (
      <Shell>
        <Gate title="Sign in to switch">
          <Link href="/auth/login?redirect=%2Fswitcher" className="inline-block mt-4 px-5 py-2.5 rounded-full bg-white text-black font-bold">Sign in</Link>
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
        {stations.length > 1 && (
          <div className="flex rounded-xl border border-[#2a2f37] overflow-hidden" role="tablist" aria-label="Switcher">
            {stations.map((s) => (
              <button key={s.name} role="tab" aria-selected={s.name === station}
                onClick={() => { if (s.name === station) return; localStorage.setItem("bb_station", s.name); send({ type: "select", station: s.name }); }}
                className="px-3 py-1.5 text-[11px] sm:text-xs font-black tracking-[.12em]"
                style={s.name === station ? { background: "#e8eaed", color: "#000" } : { color: C.dim }}>
                {s.kind === "phones" ? "📱 PHONES" : "ATEM"}
              </button>
            ))}
          </div>
        )}
        {phones && (
          <select
            value={state.show?.id ?? ""}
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
        {phones ? (
          <Pill onClick={() => setAddingPhones(true)}>📱 <span className="max-sm:hidden">Phones</span></Pill>
        ) : (
          <Pill on={recording} onClick={() => { if (recording && !confirm("Stop recording?")) return; send({ type: "record", on: !recording }); }}>
            {recording ? "● REC" : "REC"}
          </Pill>
        )}
        <Pill on={streaming} busy={streamBusy} onClick={() => { if (streaming && !confirm("Stop the live stream?")) return; send({ type: "stream", on: !streaming }); }}>
          {streaming ? "● ON AIR" : streamBusy ? (phones ? "GOING LIVE…" : "STREAM…") : phones ? "GO LIVE" : "STREAM"}
        </Pill>
        <Pill onClick={() => setEditing(true)} aria-label="Sources">
          <span className="max-sm:hidden">Sources</span><span className="sm:hidden">⚙︎</span>
        </Pill>
      </header>

      {/* Program / Preview monitors */}
      <section className="grid grid-cols-2 gap-2 sm:gap-3">
        <BigScreen kind="pvw" input={state.preview} label={labelFor(state.preview)} source={sources.find((s) => s.input === state.preview)} pass={passFor}
          online={state.preview == null || camOn(state.preview)} />
        <BigScreen kind="pgm" input={state.program} label={labelFor(state.program)} source={sources.find((s) => s.input === state.program)} pass={passFor}
          ftb={!!state.ftb} online={state.program == null || camOn(state.program)} />
      </section>

      {/* Multiview tiles (tap = preview). On phones they can be hidden to save data. */}
      {monitors.length > 0 && (
        <section className="min-h-0">
          <button onClick={() => setTiles((t) => !t)} className="sm:hidden text-[11px] font-bold tracking-widest text-[#8b929c] mb-1.5">
            {tiles ? "▾ HIDE TILES" : "▸ SHOW TILES"}
          </button>
          <div className={`${tiles ? "grid" : "hidden"} sm:grid grid-cols-3 sm:grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-1.5 sm:gap-2.5 max-h-[22vh] sm:max-h-[26vh] overflow-y-auto`}>
            {monitors.map((s) => {
              const onPgm = s.input === state.program, onPvw = s.input === state.preview && !onPgm;
              const fs = feedStatus[s.input];
              return (
                <button key={s.input} onClick={() => send({ type: "preview", input: s.input })}
                  className="relative aspect-video bg-black rounded-lg overflow-hidden text-left active:scale-[.97] transition-transform"
                  style={{ border: `2px solid ${onPgm ? C.pgm : onPvw ? C.pvw : C.line}` }}>
                  {s.previewUrl && camOn(s.input)
                    ? <Monitor url={s.previewUrl} pass={passFor(s.previewUrl)} onStatus={setStatusFor(s.input)} />
                    : <span className="absolute inset-0 grid place-items-center text-[#3c434d] text-xl sm:text-3xl font-bold">{s.input}</span>}
                  {phones && (
                    <span className="absolute top-1 right-1 text-[9px] sm:text-[10px] font-bold px-1.5 py-0.5 rounded"
                      style={camOn(s.input) ? { background: "rgba(0,0,0,.6)", color: C.pvw } : { background: "rgba(0,0,0,.6)", color: C.dim }}>
                      {camOn(s.input) ? "● ON" : "WAITING"}
                    </span>
                  )}
                  {phones && (state.audio ? state.audio === s.input : state.program === s.input) && (
                    <span className="absolute bottom-6 right-1 text-[11px]">🔊</span>
                  )}
                  <span className="absolute top-1 left-1 text-[9px] sm:text-[10px] font-bold px-1.5 py-0.5 rounded bg-black/60"
                    style={{ color: s.type === "iphone" ? C.iphone : "#fff" }}>{s.type === "iphone" ? "📱 iPhone" : "4K CAM"}</span>
                  {!phones && s.previewUrl && fs && (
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

      <div className="flex-1 min-h-0 max-sm:hidden" />

      {/* Buses + transition. iPad: rows side by side with the transition block; iPhone: grids, then thumb buttons */}
      <section className="grid lg:grid-cols-[1fr_auto] gap-3 items-end">
        <div className="flex flex-col gap-2 min-w-0">
          <Bus name="PROGRAM" color={C.pgm} sources={sources} on={state.program} onPick={(input) => send({ type: "program", input })} />
          <Bus name="PREVIEW" color={C.pvw} sources={sources} on={state.preview} onPick={(input) => send({ type: "preview", input })} />
          {phones && (
            <Bus name="🔊 SOUND" color={C.accent} on={state.audio ?? 0} onPick={(input) => send({ type: "audio", input })}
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

      {addingPhones && (
        <AddPhones show={curShow} count={Math.max(sources.length, 1)} cams={state.cams ?? {}}
          onMore={() => send({ type: "sources", data: { sources: [...sources, { input: sources.length + 1, label: `Phone ${sources.length + 1}`, type: "iphone", previewUrl: "" }] } })}
          onClose={() => setAddingPhones(false)} />
      )}

      {editing && (
        <SourcesEditor
          sources={sources}
          feeds={feeds}
          onClose={() => setEditing(false)}
          onSave={(next) => { send({ type: "sources", data: { sources: next } }); setEditing(false); }}
        />
      )}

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

function Bus({ name, color, sources, on, onPick }: { name: string; color: string; sources: Source[]; on?: number | null; onPick: (i: number) => void }) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2 min-w-0">
      <span className="sm:w-[72px] text-[10px] sm:text-xs font-bold tracking-[.08em] text-[#8b929c]">{name}</span>
      {/* iPhone: a 3-across grid; iPad: one scrolling row */}
      <div className="grid grid-cols-3 sm:grid-cols-none sm:grid-flow-col sm:auto-cols-[minmax(84px,1fr)] gap-1.5 sm:gap-2 sm:overflow-x-auto flex-1">
        {sources.map((s) => {
          const lit = s.input === on;
          return (
            <button key={s.input} onClick={() => onPick(s.input)}
              className="h-[52px] sm:h-[58px] px-1.5 rounded-xl border text-[12px] sm:text-[13px] font-semibold leading-tight active:scale-[.97] transition-transform"
              style={lit ? { background: color, borderColor: color, color: "#fff" } : { background: C.panel, borderColor: s.type === "iphone" ? "#234567" : C.line }}>
              <span className="line-clamp-2">{s.label}</span>
              <small className="block text-[10px] font-medium" style={{ color: lit ? "rgba(255,255,255,.8)" : C.dim }}>
                {s.input === 0 ? "AUTO" : <>{s.type === "iphone" ? "📱 " : ""}IN {s.input}</>}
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
  const [rows, setRows] = useState<Source[]>(() => sources.map((s) => ({ ...s })));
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
                  <option value="camera">camera</option><option value="iphone">iphone</option><option value="other">other</option>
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

function AddPhones({ show, count, cams, onMore, onClose }: {
  show?: Show; count: number; cams: Record<string, boolean>; onMore: () => void; onClose: () => void;
}) {
  const [copied, setCopied] = useState<number | null>(null);
  const larix = (url: string, n: number) =>
    `larix://set/v1?conn[][url]=${encodeURIComponent(url)}&conn[][name]=${encodeURIComponent(`Bazzy Phone ${n}`)}&conn[][overwrite]=on`;
  const qr = (text: string) => {
    const q = qrcode(0, "L");
    q.addData(text);
    q.make();
    return q.createSvgTag({ cellSize: 3, margin: 2, scalable: true });
  };
  return (
    <div className="fixed inset-0 z-[110] bg-black/75 grid place-items-center p-3" onClick={onClose}>
      <div className="w-full max-w-[900px] max-h-[92dvh] overflow-y-auto rounded-2xl border p-4 sm:p-5 select-text" style={{ background: C.panel, borderColor: C.line }} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-3">
          <h2 className="text-lg font-bold flex-1">📱 Add the band&apos;s phones</h2>
          <button onClick={onClose} className="px-3 py-1.5 rounded-lg border text-sm" style={{ borderColor: C.line }}>Done</button>
        </div>
        {!show ? (
          <p className="text-sm text-[#8b929c] mt-3">Pick the show first (top of the switcher). Each phone becomes a camera of that show.</p>
        ) : (
          <>
            <ol className="text-[13px] text-[#8b929c] mt-2 mb-4 space-y-1 list-decimal list-inside">
              <li>On each phone, install <b className="text-white">Larix Broadcaster</b> (free, App Store / Google Play).</li>
              <li>Point the phone&apos;s Camera app at its code below and tap the link. Larix opens with the camera set up.</li>
              <li>Turn the phone sideways and tap Larix&apos;s red button. Its tile here turns <b style={{ color: C.pvw }}>● ON</b>.</li>
            </ol>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {Array.from({ length: Math.min(8, count) }, (_, i) => i + 1).map((n) => {
                const url = show.cameras[n - 1];
                const link = larix(url, n);
                return (
                  <div key={n} className="rounded-xl border p-2.5 flex flex-col items-center gap-2" style={{ borderColor: cams[String(n)] ? C.pvw : C.line }}>
                    <div className="text-sm font-bold">Phone {n} {cams[String(n)] ? <span style={{ color: C.pvw }}>● ON</span> : null}</div>
                    <div className="w-full max-w-[160px] aspect-square bg-white rounded-lg p-1" dangerouslySetInnerHTML={{ __html: qr(link) }} />
                    <div className="flex gap-1.5 w-full">
                      <a href={link} className="flex-1 text-center text-[11px] font-bold py-1.5 rounded-lg text-white" style={{ background: C.pgm }}>Open in Larix</a>
                      <button
                        onClick={async () => {
                          const text = `Bazzy Live · ${show.title}: you're Phone ${n}. Install Larix Broadcaster, then open: ${link}`;
                          if ((navigator as any).share) { (navigator as any).share({ title: `Phone ${n}`, text }).catch(() => {}); return; }
                          await navigator.clipboard?.writeText(link); setCopied(n); setTimeout(() => setCopied(null), 1500);
                        }}
                        className="flex-1 text-[11px] font-bold py-1.5 rounded-lg border" style={{ borderColor: C.line }}>
                        {copied === n ? "Copied" : "Send"}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
            {count < 8 && (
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

function Field({ className = "", ...p }: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...p} className={`bg-black border rounded-lg px-2 py-2 text-sm min-w-0 ${className}`} style={{ borderColor: C.line }} />;
}
