"use client";
/**
 * Bazzy Video — HLS Player Component
 * hls.js adaptive bitrate, DRM-aware, credit debit heartbeat
 */
import { useEffect, useRef, useState, useCallback } from "react";
import Hls from "hls.js";
import { api, Title } from "@/lib/api";
import { useStore } from "@/store/useStore";

interface VideoPlayerProps {
  title: Title;
  onComplete?: () => void;
  /** Autoplay: called with the next title when the up-next countdown finishes or "Play now" is pressed */
  onAdvance?: (next: Title) => void;
}

const COUNTDOWN = 5; // seconds before the next title starts

// ── Resume where you left off ─────────────────────────────────────────────────
// Each film's last spot is kept in this browser, so a refresh, a dropped connection
// or coming back tomorrow picks up from there. Nothing is kept for the first
// 10 seconds or the last 2 minutes (credits roll; next time starts from the top).
const RESUME_KEY = (id: string) => `bazzy:resume:${id}`;
function readResume(id: string): number {
  try {
    const raw = localStorage.getItem(RESUME_KEY(id));
    const t = raw ? Number(JSON.parse(raw).t) : 0;
    return Number.isFinite(t) ? t : 0;
  } catch { return 0; }
}
function writeResume(id: string, t: number, d: number) {
  try {
    if (!(t > 10) || (d > 0 && t > d - 120)) localStorage.removeItem(RESUME_KEY(id));
    else localStorage.setItem(RESUME_KEY(id), JSON.stringify({ t: Math.floor(t), d: Math.floor(d || 0), at: Date.now() }));
  } catch { /* private mode / storage full: resume just doesn't happen */ }
}

/** "Season 2 · Episode 14" from a Vintage TV episode's tags, else "" */
function episodeLabel(t: Title): string {
  if (t.collection_id) return `Song ${t.track_no}`;
  const tags = t.tags ?? [];
  const s = tags.find((x) => x.startsWith("season-"));
  const e = tags.find((x) => x.startsWith("ep-"));
  if (!e) return "";
  const ep = `Episode ${parseInt(e.slice(3), 10)}`;
  const season = s ? parseInt(s.slice(7), 10) : 0;
  return season ? `Season ${season} · ${ep}` : ep;
}

export function VideoPlayer({ title, onComplete, onAdvance }: VideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const boxRef   = useRef<HTMLDivElement>(null);
  const idleRef  = useRef<NodeJS.Timeout | null>(null);
  const hlsRef   = useRef<Hls | null>(null);
  const pingRef  = useRef<NodeJS.Timeout | null>(null);
  const pingFails = useRef(0);            // network misses in a row on the credit ping
  const lastSaved = useRef(0);            // when the resume spot was last written
  const retries   = useRef(0);            // automatic reconnects after a stream error
  const [reloadKey, setReloadKey] = useState(0);
  const [resumedAt, setResumedAt] = useState<number | null>(null);
  const { sessionId } = useStore();

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [quality, setQuality] = useState("auto");
  const [creditsRemaining, setCreditsRemaining] = useState<number | null>(null);
  const [loadError, setLoadError] = useState("");
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  // AirPlay (Safari on Mac, iPhone, iPad): is an Apple TV / AirPlay speaker nearby, and are we sending to it?
  const [airplayAvailable, setAirplayAvailable] = useState(false);
  const [onTv, setOnTv] = useState(false);
  const [upNext, setUpNext] = useState<Title | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);
  // Hover menus: Subtitles & Audio, and More episodes / More like this
  const [menu, setMenu] = useState<null | "subs" | "more">(null);
  const [moreList, setMoreList] = useState<{ label: string; items: Title[] }[] | null>(null);
  const [moreTab, setMoreTab] = useState(0);
  const [tracks, setTracks] = useState<{ subs: { id: number; label: string }[]; sub: number;
                                         audio: { id: number; label: string }[]; aud: number }>(
    { subs: [], sub: -1, audio: [], aud: 0 });

  // ── Autoplay ──────────────────────────────────────────────────────────────
  // Look up what comes next as soon as a title loads, so the bubble is ready at the end.
  useEffect(() => {
    setCountdown(null);
    setUpNext(null);
    setMenu(null);
    setMoreList(null);
    if (!onAdvance) return;
    let cancelled = false;
    api.titles.upNext(title.id).then((n) => { if (!cancelled) setUpNext(n ?? null); }).catch(() => {});
    return () => { cancelled = true; };
  }, [title.id, !!onAdvance]);

  // Count down once a second; at zero, move on. (A ref keeps the timer steady
  // when the page passes a fresh onAdvance function on every render.)
  const advanceRef = useRef(onAdvance);
  advanceRef.current = onAdvance;
  useEffect(() => {
    if (countdown === null || !upNext) return;
    if (countdown <= 0) { setCountdown(null); advanceRef.current?.(upNext); return; }
    const t = setTimeout(() => setCountdown((c) => (c === null ? null : c - 1)), 1000);
    return () => clearTimeout(t);
  }, [countdown, upNext]);
  const [idle, setIdle] = useState(false);

  // ── Full screen ───────────────────────────────────────────────────────────
  // The whole player (video, controls, Bazzy bug) goes full screen. iPhone Safari
  // can only take the bare <video> full screen, so it falls back to that.
  const toggleFullscreen = useCallback(() => {
    const box = boxRef.current as any;
    const video = videoRef.current as any;
    const doc = document as any;
    if (doc.fullscreenElement || doc.webkitFullscreenElement) {
      (doc.exitFullscreen ?? doc.webkitExitFullscreen)?.call(doc);
    } else if (box?.requestFullscreen) {
      // On phones, also turn the film sideways where the browser allows it (Android Chrome)
      box.requestFullscreen()
        .then(() => (screen.orientation as any)?.lock?.("landscape"))
        .catch(() => {});
    } else if (box?.webkitRequestFullscreen) {
      box.webkitRequestFullscreen();
    } else if (video?.webkitEnterFullscreen) {
      video.webkitEnterFullscreen();
    }
  }, []);

  useEffect(() => {
    const onChange = () => {
      const doc = document as any;
      setIsFullscreen(!!(doc.fullscreenElement || doc.webkitFullscreenElement));
    };
    // "F" toggles full screen, unless the viewer is typing somewhere
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if ((e.key === "f" || e.key === "F") && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        toggleFullscreen();
      }
    };
    document.addEventListener("fullscreenchange", onChange);
    document.addEventListener("webkitfullscreenchange", onChange);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      document.removeEventListener("webkitfullscreenchange", onChange);
      window.removeEventListener("keydown", onKey);
      if (idleRef.current) clearTimeout(idleRef.current);
    };
  }, [toggleFullscreen]);

  // ── "Turn your phone" hint ────────────────────────────────────────────────
  // A film on an upright phone only fills a strip across the middle. While it plays, a turn arrow in the
  // centre invites the viewer to watch sideways; tapping it goes full screen (and landscape where allowed).
  const [portraitPhone, setPortraitPhone] = useState(false);
  const [turnHintDone, setTurnHintDone] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(orientation: portrait) and (max-width: 640px) and (pointer: coarse)");
    const update = () => setPortraitPhone(mq.matches);
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, []);
  const showTurnHint = isPlaying && portraitPhone && !isFullscreen && !turnHintDone;
  useEffect(() => {
    if (!showTurnHint) return;
    const t = setTimeout(() => setTurnHintDone(true), 7000);
    return () => clearTimeout(t);
  }, [showTurnHint]);

  // In full screen the mouse never leaves the player, so controls and cursor
  // hide after a few still seconds and come back when the mouse moves.
  const wake = () => {
    setIdle(false);
    if (idleRef.current) clearTimeout(idleRef.current);
    idleRef.current = setTimeout(() => setIdle(true), 2500);
  };

  // Credit debit heartbeat — 1 cr/min
  const startCreditPing = useCallback(() => {
    if (pingRef.current) clearInterval(pingRef.current);
    pingRef.current = setInterval(async () => {
      try {
        const res = await api.titles.streamPing(title.id, sessionId ?? "");
        pingFails.current = 0;
        setCreditsRemaining(res.credits_remaining);
        if (res.credits_remaining <= 0) {
          videoRef.current?.pause();
          setIsPlaying(false);
        }
      } catch (e) {
        // One missed ping is usually a Wi-Fi blip or the server restarting: keep the film
        // going. Three in a row (3 minutes unbilled) pauses it — don't stream without billing.
        pingFails.current += 1;
        if (pingFails.current >= 3) videoRef.current?.pause();
      }
    }, 60_000); // every 60s
  }, [title.id, sessionId]);

  // AirPlay: show the button only when there's somewhere to send the film, and note when it's on the TV.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !("WebKitPlaybackTargetAvailabilityEvent" in window)) return;
    const onAvail = (e: Event) =>
      setAirplayAvailable((e as Event & { availability?: string }).availability === "available");
    const onTarget = () =>
      setOnTv(!!(video as HTMLVideoElement & { webkitCurrentPlaybackTargetIsWireless?: boolean })
        .webkitCurrentPlaybackTargetIsWireless);
    video.addEventListener("webkitplaybacktargetavailabilitychanged", onAvail);
    video.addEventListener("webkitcurrentplaybacktargetiswirelesschanged", onTarget);
    return () => {
      video.removeEventListener("webkitplaybacktargetavailabilitychanged", onAvail);
      video.removeEventListener("webkitcurrentplaybacktargetiswirelesschanged", onTarget);
    };
  }, []);

  const showAirplayPicker = useCallback(() => {
    const v = videoRef.current as (HTMLVideoElement & { webkitShowPlaybackTargetPicker?: () => void }) | null;
    v?.webkitShowPlaybackTargetPicker?.();
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !title.hls_manifest_url) return;

    setLoadError("");
    let cancelled = false;
    // Try to start right away. Phones (iOS especially) may refuse to start a
    // video with sound on their own; it then stays paused with the big Play
    // button showing, and a tap starts it.
    const tryPlay = () => { video.play().catch(() => {}); };
    const start = (src: string) => {
      const useNative = () => {
        video.src = src;
        video.load();
        tryPlay();
      };

      // A plain video file (demo classics streamed from the Internet Archive): the browser plays it itself
      if (/\.(mp4|m4v|webm|mov)$/i.test(new URL(src, window.location.href).pathname)) {
        video.onerror = () => setLoadError("This video couldn't be loaded. Check your connection and try again.");
        useNative();
        return;
      }

      // Safari (Mac, iPhone, iPad) plays HLS itself, and only that path can be sent to an
      // Apple TV with AirPlay: a stream fed through hls.js (Media Source) can't. So on any
      // AirPlay-capable browser use the native player; hls.js is for Chrome, Firefox, Edge.
      const airplayCapable = typeof window !== "undefined" && "WebKitPlaybackTargetAvailabilityEvent" in window;
      if (airplayCapable && video.canPlayType("application/vnd.apple.mpegurl")) {
        useNative();
        return;
      }

      if (Hls.isSupported()) {
        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
          backBufferLength: 90,
        });
        hlsRef.current = hls;
        hls.loadSource(src);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, tryPlay);
        hls.on(Hls.Events.ERROR, (_e, data) => {
          if (!data.fatal) return;
          hls.destroy();
          hlsRef.current = null;
          // Fall back to the browser's own HLS support (Safari / iOS), else report
          if (video.canPlayType("application/vnd.apple.mpegurl")) useNative();
          else setLoadError("This video couldn't be loaded. Check your connection and try again.");
        });
      } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
        // Safari / iOS native HLS
        useNative();
      } else {
        setLoadError("This browser can't play this video.");
      }
    };

    // Uploaded titles live in the private B2 bucket: ask the API for a signed
    // playback link (it also checks the viewer's rental/purchase).
    // Demo/external titles already carry a full https URL.
    const stored = title.hls_manifest_url;
    if (/^https?:\/\//.test(stored)) start(stored);
    else api.titles.play(title.id)
      .then(({ hls_url }) => { if (!cancelled) start(hls_url); })
      .catch((e: Error) => { if (!cancelled) setLoadError(e.message || "This video couldn't be loaded."); });

    return () => {
      cancelled = true;
      video.onerror = null;
      hlsRef.current?.destroy();
      if (pingRef.current) clearInterval(pingRef.current);
    };
  }, [title.id, title.hls_manifest_url, reloadKey]);

  // New film: reset the reconnect counter and the "Resumed" note
  useEffect(() => { retries.current = 0; pingFails.current = 0; setResumedAt(null); }, [title.id]);

  // Jump back to the saved spot once the film knows its length (after a refresh,
  // or after reconnecting from a stream error).
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onMeta = () => {
      const t = readResume(title.id);
      const d = v.duration;
      if (t > 10 && (!Number.isFinite(d) || t < d - 120)) {
        v.currentTime = t;
        if (reloadKey === 0) setResumedAt(t);   // only announce it on a fresh load
      }
    };
    v.addEventListener("loadedmetadata", onMeta, { once: true });
    return () => v.removeEventListener("loadedmetadata", onMeta);
  }, [title.id, reloadKey]);

  // Save the spot when leaving the page (refresh, close, switch app on a phone)
  useEffect(() => {
    const save = () => { const v = videoRef.current; if (v) writeResume(title.id, v.currentTime, v.duration); };
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", save);
    return () => { save(); window.removeEventListener("pagehide", save); document.removeEventListener("visibilitychange", save); };
  }, [title.id]);

  // Hide the "Resumed" note after a few seconds
  useEffect(() => {
    if (resumedAt === null) return;
    const t = setTimeout(() => setResumedAt(null), 7000);
    return () => clearTimeout(t);
  }, [resumedAt]);

  // The stream dropped mid-film (Wi-Fi blip, server restart): reconnect on its own and carry on
  // from the same spot, up to 3 times, before showing an error.
  const handleVideoError = () => {
    const v = videoRef.current;
    if (v && v.currentTime > 0 && retries.current < 3) {
      writeResume(title.id, v.currentTime, v.duration);
      retries.current += 1;
      setTimeout(() => setReloadKey((k) => k + 1), 1500 * retries.current);
      return;
    }
    setLoadError("This video couldn't be loaded. Check your connection and try again.");
  };

  const handlePlay = () => { setIsPlaying(true); startCreditPing(); };
  const handlePause = () => {
    setIsPlaying(false);
    if (pingRef.current) clearInterval(pingRef.current);
    const v = videoRef.current;
    if (v) writeResume(title.id, v.currentTime, v.duration);
  };
  const handleTimeUpdate = () => {
    const v = videoRef.current;
    setCurrentTime(v?.currentTime ?? 0);
    if (v && Date.now() - lastSaved.current > 5000) {
      lastSaved.current = Date.now();
      writeResume(title.id, v.currentTime, v.duration);
      if (v.currentTime > 30) retries.current = 0;   // playing fine again
    }
  };
  const handleDurationChange = () => setDuration(videoRef.current?.duration ?? 0);
  const handleEnded = () => {
    setIsPlaying(false);
    try { localStorage.removeItem(RESUME_KEY(title.id)); } catch {}
    if (upNext && onAdvance) setCountdown(COUNTDOWN);
    else onComplete?.();
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) v.play().catch(() => setLoadError("Playback was blocked. Tap Play to try again."));
    else v.pause();
  };

  const seek = (pct: number) => {
    if (!videoRef.current) return;
    videoRef.current.currentTime = (pct / 100) * duration;
  };

  const restart = () => {
    const v = videoRef.current;
    if (!v) return;
    setCountdown(null);
    setResumedAt(null);
    v.currentTime = 0;
    v.play().catch(() => {});
  };

  // ── Subtitles & Audio ─────────────────────────────────────────────────────
  // Streams (hls.js) list their own subtitle and audio tracks; plain video files
  // use the browser's text tracks. Most archive classics have none, and the menu says so.
  const readTracks = () => {
    const hls = hlsRef.current;
    const v = videoRef.current as any;
    if (hls) {
      setTracks({
        subs: hls.subtitleTracks.map((t, i) => ({ id: i, label: t.name || t.lang || `Track ${i + 1}` })),
        sub: hls.subtitleTrack,
        audio: hls.audioTracks.map((t, i) => ({ id: i, label: t.name || t.lang || `Audio ${i + 1}` })),
        aud: hls.audioTrack,
      });
      return;
    }
    const tt = v?.textTracks ? Array.from(v.textTracks as TextTrackList) : [];
    const at = v?.audioTracks ? Array.from(v.audioTracks as ArrayLike<any>) : [];
    setTracks({
      subs: tt.map((t, i) => ({ id: i, label: t.label || t.language || `Track ${i + 1}` })),
      sub: tt.findIndex((t) => t.mode === "showing"),
      audio: at.map((t: any, i: number) => ({ id: i, label: t.label || t.language || `Audio ${i + 1}` })),
      aud: Math.max(0, at.findIndex((t: any) => t.enabled)),
    });
  };
  const pickSub = (id: number) => {
    const hls = hlsRef.current;
    if (hls) hls.subtitleTrack = id;
    else Array.from(videoRef.current?.textTracks ?? []).forEach((t, i) => { t.mode = i === id ? "showing" : "disabled"; });
    readTracks();
  };
  const pickAudio = (id: number) => {
    const hls = hlsRef.current;
    if (hls) hls.audioTrack = id;
    else Array.from(((videoRef.current as any)?.audioTracks ?? []) as ArrayLike<any>).forEach((t: any, i: number) => { t.enabled = i === id; });
    readTracks();
  };

  // ── More episodes / More like this ────────────────────────────────────────
  const showTag = (title.tags ?? []).includes("tv")
    ? (title.tags ?? []).find((t) => !["tv", "classic", "open movie", title.category].includes(t)
        && !t.startsWith("season-") && !t.startsWith("ep-"))
    : undefined;
  const openMore = () => {
    if (menu === "more") { setMenu(null); return; }
    setMenu("more");
    if (moreList) return;
    if (title.collection_id) {
      api.titles.collection(title.collection_id)
        .then((c) => { setMoreList([{ label: "Songs", items: c.tracks }]); setMoreTab(0); })
        .catch(() => setMoreList([]));
    } else if (showTag) {
      api.series.get(showTag).then((d) => {
        setMoreList(d.seasons.map((s) => ({ label: s.label, items: s.episodes })));
        const here = d.seasons.findIndex((s) => s.episodes.some((e) => e.id === title.id));
        setMoreTab(Math.max(0, here));
      }).catch(() => setMoreList([]));
    } else {
      api.titles.discover({ category: title.category, limit: 24 })
        .then((r) => { setMoreList([{ label: "More like this", items: r.filter((t) => t.id !== title.id) }]); setMoreTab(0); })
        .catch(() => setMoreList([]));
    }
  };
  const playOther = (t: Title) => {
    setMenu(null);
    if (t.id === title.id) return restart();
    if (onAdvance) onAdvance(t);
    else window.location.href = `/watch/${t.slug}`;
  };
  const nextLabel = upNext
    ? (() => {
        const tags = upNext.tags ?? [];
        const s = tags.find((x) => x.startsWith("season-"));
        const e = tags.find((x) => x.startsWith("ep-"));
        if (e && showTag) {
          const sn = s ? parseInt(s.slice(7), 10) : 0;
          return `Next episode ${sn ? `S${sn} ` : ""}E${parseInt(e.slice(3), 10)}`;
        }
        return upNext.collection_id ? "Next song" : "Next up";
      })()
    : "";

  // Controls: always shown while paused. While playing they show on mouse-over
  // (always on touch screens); in full screen they follow the mouse instead.
  const hideChrome = !isPlaying || menu
    ? "opacity-100"
    : isFullscreen
      ? (idle ? "opacity-0 pointer-events-none" : "opacity-100")
      : "opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100";

  // The menu row shows only while the mouse is over the film (or a menu is open);
  // touch screens have no hover, so it stays up there. In full screen it follows the mouse.
  const menuShow = menu
    ? "opacity-100"
    : isFullscreen
      ? (idle ? "opacity-0 pointer-events-none" : "opacity-100")
      : "opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto "
        + "[@media(hover:none)]:opacity-100 [@media(hover:none)]:pointer-events-auto";

  // Moves the bug up above the control bar while the controls are on screen
  // (On phones the player is too short for that, so the bug fades out instead.)
  const SHOWN = "max-sm:opacity-0 sm:-translate-y-28";
  const HOVER = "max-sm:group-hover:opacity-0 sm:group-hover:-translate-y-28 "
              + "max-sm:[@media(hover:none)]:opacity-0 sm:[@media(hover:none)]:-translate-y-28";
  const bugLift = menu
    ? SHOWN
    : isFullscreen
      ? (idle ? "" : SHOWN)
      : !isPlaying
        ? `max-sm:opacity-0 sm:-translate-y-16 ${HOVER}`   // paused: clear the control bar; more on hover
        : HOVER;

  const formatTime = (s: number) =>
    `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

  return (
    <div
      ref={boxRef}
      onMouseMove={wake}
      onTouchStart={wake}
      className={`relative bg-black overflow-hidden group ${
        isFullscreen ? "w-screen h-screen" : "aspect-video w-full rounded-lg"
      } ${isFullscreen && isPlaying && idle ? "cursor-none" : ""}`}
    >
      <video
        ref={videoRef}
        className="w-full h-full object-contain"
        onVolumeChange={() => setMuted(!!videoRef.current?.muted)}
        onPlay={handlePlay}
        onPause={handlePause}
        onTimeUpdate={handleTimeUpdate}
        onDurationChange={handleDurationChange}
        onEnded={handleEnded}
        onError={handleVideoError}
        onClick={togglePlay}
        onDoubleClick={toggleFullscreen}
        playsInline
        preload="auto"
        x-webkit-airplay="allow"
        disableRemotePlayback={false}
      />

      {/* While the film is on an Apple TV, say so on this screen (the video itself shows on the TV). */}
      {onTv && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-black/85 text-white pointer-events-none">
          <AirplayIcon size={44} />
          <p className="text-base font-semibold">Playing on your TV</p>
          <p className="text-xs text-white/60">Use these controls, or the Apple TV remote, to pause and skip.</p>
        </div>
      )}

      {/* Bazzy bug: the round neon logo, bottom right like a TV channel bug. It scales with the
          player (about 10% of its width) so it reads the same small or full screen, and lifts
          clear of the control bar whenever the controls are showing. */}
      <img src="/brand/bazzy-bug.png" alt="" aria-hidden="true" draggable={false}
        className={`absolute right-[3%] bottom-[5%] w-[10%] min-w-[56px] max-w-[200px] aspect-square object-contain
                    opacity-90 pointer-events-none select-none z-20 drop-shadow-[0_0_10px_rgba(0,0,0,0.7)]
                    transition-[transform,opacity] duration-300 ${bugLift}`} />


      {/* Full-screen button: appears top right when the mouse is over the film */}
      <button
        type="button"
        onClick={toggleFullscreen}
        className={`absolute top-3 right-3 z-30 flex items-center gap-2 px-3 py-2 rounded-full bg-black/55 backdrop-blur-sm
                    border border-white/25 text-white text-xs font-semibold hover:bg-black/80 hover:border-white/60
                    transition-opacity focus:opacity-100 ${hideChrome}`}
        aria-label={isFullscreen ? "Exit full screen" : "Full screen"}
        title={isFullscreen ? "Exit full screen (F)" : "Full screen (F)"}
      >
        <FullscreenIcon exit={isFullscreen} />
        <span className="hidden sm:inline">{isFullscreen ? "Exit full screen" : "Full screen"}</span>
      </button>

      {/* Turn-your-phone hint: centre of the film, fades after a few seconds; tap to go full screen */}
      {showTurnHint && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); setTurnHintDone(true); toggleFullscreen(); }}
          className="absolute inset-0 m-auto z-30 h-fit w-fit flex flex-col items-center gap-1.5 px-4 py-3 rounded-2xl
                     bg-black/55 backdrop-blur-sm border border-white/25 text-white animate-[turnhint-in_.4s_ease-out]"
          aria-label="Turn your phone sideways to watch full screen"
        >
          <TurnPhoneIcon />
          <span className="text-[11px] font-semibold tracking-wide">Turn sideways</span>
        </button>
      )}

      {/* Big Play button while paused: also the tap target when autoplay is blocked */}
      {!isPlaying && !loadError && countdown === null && (
        <button
          type="button"
          onClick={togglePlay}
          className="absolute inset-0 m-auto w-20 h-20 rounded-full bg-black/50 backdrop-blur-sm border-2 border-white/60
                     flex items-center justify-center text-white text-3xl hover:bg-black/70
                     max-sm:w-12 max-sm:h-12 max-sm:text-xl max-sm:-translate-y-10"
          aria-label="Play"
        >
          ▶
        </button>
      )}

      {/* "Resumed at 12:47 · Start over" — shown for a few seconds after picking up where you left off */}
      {resumedAt !== null && !loadError && (
        <div className="absolute z-30 left-1/2 -translate-x-1/2 top-4 flex items-center gap-3 rounded-full bg-black/75 backdrop-blur-md border border-white/15 px-4 py-2 text-sm text-white fade-up">
          <span>Resumed at <span className="tabular-nums font-semibold">{formatTime(resumedAt)}</span></span>
          <button
            onClick={(e) => { e.stopPropagation(); restart(); }}
            className="text-[#F5C842] font-semibold hover:underline"
          >
            Start over
          </button>
        </div>
      )}

      {loadError && (
        <div className="absolute inset-0 flex items-center justify-center p-6 bg-black/70 text-center text-sm text-white">
          {loadError}
        </div>
      )}

      {/* Up-next bubble: 5-second countdown, then the next episode or film starts */}
      {countdown !== null && upNext && (
        <div
          role="dialog"
          aria-label={`Up next: ${upNext.title}`}
          className={`absolute z-40 right-[3%] bottom-36 ${isFullscreen ? "md:bottom-44" : ""}
                      w-[min(340px,calc(100%-2rem))] rounded-2xl bg-black/75 backdrop-blur-md border border-white/15
                      shadow-[0_10px_40px_rgba(0,0,0,0.6)] p-3 flex gap-3 items-center fade-up`}
        >
          {upNext.poster_url ? (
            <img src={upNext.poster_url} alt="" className="w-16 h-24 flex-none rounded-lg object-cover bg-white/5" />
          ) : (
            <div className="w-16 h-24 flex-none rounded-lg bg-white/10 flex items-center justify-center text-2xl">🎬</div>
          )}
          <div className="flex-1 min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-wide text-[#D4A373]">
              Up next in {countdown}
            </p>
            <p className="text-white text-sm font-semibold leading-snug line-clamp-2 mt-0.5">{upNext.title}</p>
            {episodeLabel(upNext) && <p className="text-[11px] text-white/60 mt-0.5">{episodeLabel(upNext)}</p>}
            <div className="flex gap-2 mt-2">
              <button
                type="button"
                onClick={() => { setCountdown(null); onAdvance?.(upNext); }}
                className="px-3 py-1.5 rounded-full bg-white text-black text-xs font-bold hover:bg-[#D4A373]"
              >
                ▶ Play now
              </button>
              <button
                type="button"
                onClick={() => setCountdown(null)}
                className="px-3 py-1.5 rounded-full border border-white/30 text-white text-xs font-semibold hover:bg-white/10"
              >
                Cancel
              </button>
            </div>
          </div>
          {/* Countdown ring */}
          <svg viewBox="0 0 36 36" className="w-10 h-10 flex-none -rotate-90" aria-hidden="true">
            <circle cx="18" cy="18" r="15" fill="none" stroke="rgba(255,255,255,0.15)" strokeWidth="3" />
            <circle cx="18" cy="18" r="15" fill="none" stroke="#D4A373" strokeWidth="3" strokeLinecap="round"
                    strokeDasharray={2 * Math.PI * 15}
                    strokeDashoffset={2 * Math.PI * 15 * (countdown / COUNTDOWN)}
                    style={{ transition: "stroke-dashoffset 1s linear" }} />
          </svg>
        </div>
      )}

      {/* Controls overlay */}
      {/* Shown while paused, on hover, and always on touch screens (no hover there) */}
      <div className={`absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black/80 to-transparent p-4 transition-opacity
                      ${isFullscreen ? "md:px-10 md:pb-8" : ""} ${hideChrome}`}>
        {/* Menus: Restart · Next episode · Subtitles & Audio · More episodes.
            Pills with words on wider screens, round icons on small ones. */}
        <div className={`relative flex flex-wrap items-center gap-2 mb-3 transition-opacity duration-200 ${menuShow}`}>
          <MenuPill label="Restart" onClick={restart} primary icon={<IconRestart />} />
          {upNext && onAdvance && (
            <div className="relative group/next">
              <MenuPill label={nextLabel} onClick={() => { setCountdown(null); onAdvance(upNext); }} icon={<IconNext />} />
              {/* Next-up box: preview picture and title, shown while the mouse is on the Next button */}
              {!menu && (
                <div className="absolute bottom-full left-0 pb-3 z-50 opacity-0 translate-y-1 pointer-events-none
                                transition-all duration-200 group-hover/next:opacity-100 group-hover/next:translate-y-0
                                group-hover/next:pointer-events-auto">
                  <button
                    type="button"
                    onClick={() => { setCountdown(null); onAdvance(upNext); }}
                    className="block w-[min(260px,70vw)] text-left rounded-xl overflow-hidden bg-[#141414]/95 backdrop-blur-md
                               border border-white/15 shadow-[0_12px_36px_rgba(0,0,0,0.65)] hover:border-[#F5C842]/70"
                  >
                    <div className="relative aspect-video bg-[#222]">
                      {upNext.poster_url ? (
                        <img src={upNext.poster_url} alt="" className="w-full h-full object-cover" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-3xl text-white/40">▶</div>
                      )}
                      <span className="absolute left-2 top-2 text-[10px] font-black uppercase tracking-wider px-2 py-0.5
                                       rounded bg-[#F5C842] text-black">Next up</span>
                      <span className="absolute inset-0 flex items-center justify-center opacity-0 hover:opacity-100 transition-opacity">
                        <span className="w-11 h-11 rounded-full bg-black/60 border border-white/60 flex items-center justify-center text-white">▶</span>
                      </span>
                    </div>
                    <div className="px-3 py-2.5">
                      {episodeLabel(upNext) && (
                        <p className="text-[11px] font-bold text-[#F5C842]">{episodeLabel(upNext)}</p>
                      )}
                      <p className="text-sm font-semibold text-white leading-snug line-clamp-2">
                        {showTag ? upNext.title.replace(/^[^:]+:\s*/, "") : upNext.title}
                      </p>
                      <p className="text-[11px] text-white/50 mt-0.5">
                        {[upNext.year, upNext.runtime_minutes ? `${upNext.runtime_minutes} min` : null].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                  </button>
                </div>
              )}
            </div>
          )}
          <MenuPill label="Subtitles & Audio" active={menu === "subs"} icon={<IconSubs />}
                    onClick={() => { if (menu === "subs") setMenu(null); else { readTracks(); setMenu("subs"); } }} />
          <MenuPill label={title.collection_id ? "Songs" : showTag ? "More episodes" : "More like this"} active={menu === "more"}
                    onClick={openMore} icon={<IconList />} />

          {menu === "subs" && (
            <div className="absolute bottom-full left-0 mb-3 w-[min(320px,calc(100vw-2rem))] rounded-2xl bg-black/85 backdrop-blur-md
                            border border-white/15 p-4 text-sm text-white shadow-2xl fade-up
                            max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:mb-0 max-sm:w-auto max-sm:z-[60]
                            max-sm:max-h-[70vh] max-sm:rounded-b-none max-sm:bg-[#0B0D14]/95">
              <p className="text-xs font-bold uppercase tracking-wide text-white/50 mb-2">Subtitles</p>
              {tracks.subs.length === 0 ? (
                <p className="text-white/60 mb-3">No subtitles for this title.</p>
              ) : (
                <div className="flex flex-col mb-3">
                  {[{ id: -1, label: "Off" }, ...tracks.subs].map((t) => (
                    <button key={t.id} onClick={() => pickSub(t.id)}
                            className="text-left px-2 py-1.5 rounded-lg hover:bg-white/10 flex items-center gap-2">
                      <span className="w-4 text-[#F5C842]">{tracks.sub === t.id ? "✓" : ""}</span>{t.label}
                    </button>
                  ))}
                </div>
              )}
              <p className="text-xs font-bold uppercase tracking-wide text-white/50 mb-2">Audio</p>
              {tracks.audio.length <= 1 ? (
                <p className="text-white/60 flex items-center gap-2"><span className="w-4 text-[#F5C842]">✓</span>
                  {tracks.audio[0]?.label ?? "Original audio"}</p>
              ) : (
                <div className="flex flex-col">
                  {tracks.audio.map((t) => (
                    <button key={t.id} onClick={() => pickAudio(t.id)}
                            className="text-left px-2 py-1.5 rounded-lg hover:bg-white/10 flex items-center gap-2">
                      <span className="w-4 text-[#F5C842]">{tracks.aud === t.id ? "✓" : ""}</span>{t.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {menu === "more" && (
            <div className="absolute bottom-full left-0 right-0 mb-3 max-h-[min(420px,55vh)] flex flex-col rounded-2xl bg-black/85
                            backdrop-blur-md border border-white/15 p-4 text-white shadow-2xl fade-up
                            max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:mb-0 max-sm:w-auto max-sm:z-[60]
                            max-sm:max-h-[70vh] max-sm:rounded-b-none max-sm:bg-[#0B0D14]/95">
              <div className="flex items-center gap-2 mb-3 overflow-x-auto">
                {(moreList ?? []).map((g, i) => (
                  <button key={g.label} onClick={() => setMoreTab(i)}
                          className={`px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap border transition-colors ${
                            i === moreTab ? "border-[#F5C842] text-[#F5C842] bg-[#F5C842]/10" : "border-white/15 text-white/70 hover:text-white"}`}>
                    {g.label}
                  </button>
                ))}
                <button onClick={() => setMenu(null)} className="ml-auto text-white/60 hover:text-white text-lg px-2" aria-label="Close">✕</button>
              </div>
              {!moreList && <p className="text-sm text-white/60 py-6 text-center">Loading…</p>}
              {moreList && moreList.length === 0 && <p className="text-sm text-white/60 py-6 text-center">Nothing else to show yet.</p>}
              <div className="overflow-y-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pr-1">
                {(moreList?.[moreTab]?.items ?? []).map((t) => {
                  const ep = (t as any).episode as number | undefined;
                  const here = t.id === title.id;
                  return (
                    <button key={t.id} onClick={() => playOther(t)}
                            className={`text-left flex items-center gap-3 p-2 rounded-xl transition-colors ${
                              here ? "bg-[#F5C842]/15 ring-1 ring-[#F5C842]/60" : "hover:bg-white/10"}`}>
                      {t.poster_url
                        ? <img src={t.poster_url} alt="" className="w-10 h-14 flex-none rounded-md object-cover bg-white/5" />
                        : <div className="w-10 h-14 flex-none rounded-md bg-white/10" />}
                      <span className="min-w-0">
                        <span className="block text-[11px] font-bold text-[#F5C842]">
                          {here ? "Now playing" : ep ? `Episode ${ep}` : [t.year, t.runtime_minutes ? `${t.runtime_minutes}m` : ""].filter(Boolean).join(" · ")}
                        </span>
                        <span className="block text-sm leading-snug line-clamp-2">
                          {showTag ? t.title.replace(/^[^:]+:\s*/, "") : t.title}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Scrub bar */}
        <div
          className="w-full h-1 bg-white/30 rounded cursor-pointer mb-3"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            seek(((e.clientX - rect.left) / rect.width) * 100);
          }}
        >
          <div
            className="h-full bg-[#FF8A3D] rounded"
            style={{ width: `${duration ? (currentTime / duration) * 100 : 0}%` }}
          />
        </div>

        <div className="flex items-center gap-4 text-white text-sm">
          <button onClick={togglePlay} className="hover:text-[#FF8A3D] transition-colors text-lg px-1" aria-label={isPlaying ? "Pause" : "Play"}>
            {isPlaying ? "⏸" : "▶"}
          </button>
          <button
            onClick={() => { const v = videoRef.current; if (v) { v.muted = !v.muted; setMuted(v.muted); } }}
            className="hover:text-[#FF8A3D] transition-colors text-lg px-1"
            aria-label={muted ? "Unmute" : "Mute"}
          >
            {muted ? "🔇" : "🔊"}
          </button>
          <span className="tabular-nums">{formatTime(currentTime)} / {formatTime(duration)}</span>
          <div className="ml-auto flex items-center gap-3">
            {creditsRemaining !== null && (
              <span className="text-[#F5C842] text-xs">{creditsRemaining.toLocaleString()} cr left</span>
            )}
            <span className="text-xs text-white/50">{quality}</span>
            {airplayAvailable && (
              <button
                onClick={showAirplayPicker}
                className={`transition-colors px-1 ${onTv ? "text-[#FF8A3D]" : "hover:text-[#FF8A3D]"}`}
                aria-label={onTv ? "AirPlay: playing on TV" : "AirPlay"}
                title="AirPlay"
              >
                <AirplayIcon size={18} />
              </button>
            )}
            <button
              onClick={toggleFullscreen}
              className="hover:text-[#FF8A3D] transition-colors px-1"
              aria-label={isFullscreen ? "Exit full screen" : "Full screen"}
              title={isFullscreen ? "Exit full screen (F)" : "Full screen (F)"}
            >
              <FullscreenIcon exit={isFullscreen} />
            </button>
          </div>
        </div>
      </div>

      {/* Title overlay top-left */}
      <div className={`absolute top-4 left-4 transition-opacity ${isPlaying ? hideChrome : "opacity-0 group-hover:opacity-100"}`}>
        <p className="text-white text-sm font-semibold drop-shadow">{title.title}</p>
      </div>
    </div>
  );
}

/** The AirPlay mark: a screen with a triangle at its base. */
function AirplayIcon({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
         strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 17H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-1" />
      <path d="M12 15l5 6H7l5-6z" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Four-corner expand / collapse icon. */
function FullscreenIcon({ exit }: { exit: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
         strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {exit ? (
        <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
      ) : (
        <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
      )}
    </svg>
  );
}

/** A player menu button: a small round icon that opens into a labelled pill while the mouse is on it. */
function MenuPill({ label, icon, onClick, primary = false, active = false }: {
  label: string; icon: React.ReactNode; onClick: () => void; primary?: boolean; active?: boolean;
}) {
  const tone = primary
    ? "bg-[#F5C842] text-black hover:bg-[#ffd95a] shadow-[0_0_14px_rgba(245,200,66,0.3)]"
    : active
      ? "bg-[#5a5a5a]/90 text-white ring-1 ring-white/40"
      : "bg-[#3c3c3c]/80 text-white hover:bg-[#555]/90";
  return (
    <button type="button" onClick={onClick} title={label} aria-label={label}
            className={`group/pill flex items-center h-9 min-w-9 px-[9px] rounded-full backdrop-blur-md
                        text-xs font-bold uppercase tracking-wide transition-all duration-200 ${tone}`}>
      {icon}
      <span className="max-w-0 overflow-hidden whitespace-nowrap opacity-0 transition-all duration-200
                       group-hover/pill:max-w-[240px] group-hover/pill:opacity-100 group-hover/pill:ml-2 group-hover/pill:mr-1
                       group-focus-visible/pill:max-w-[240px] group-focus-visible/pill:opacity-100 group-focus-visible/pill:ml-2">
        {label}
      </span>
    </button>
  );
}

const ico = { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2,
              strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
function IconRestart() { return <svg {...ico}><path d="M3 12a9 9 0 1 0 3-6.7" /><path d="M3 4v5h5" /><path d="M10 9.5v5l4-2.5z" fill="currentColor" stroke="none" /></svg>; }
function IconNext() { return <svg {...ico}><path d="M5 5l10 7-10 7z" fill="currentColor" stroke="none" /><path d="M19 5v14" /></svg>; }
function IconSubs() { return <svg {...ico}><path d="M4 5h16v11H9l-5 4z" /><path d="M8 10h3M13 10h3M8 13h8" /></svg>; }
function IconList() { return <svg {...ico}><path d="M9 6h11M9 12h11M9 18h11" /><circle cx="4.5" cy="6" r="1" fill="currentColor" /><circle cx="4.5" cy="12" r="1" fill="currentColor" /><circle cx="4.5" cy="18" r="1" fill="currentColor" /></svg>; }

/** An upright phone that tips over to landscape, with a clockwise turn arrow around it. */
function TurnPhoneIcon() {
  return (
    <svg width="44" height="44" viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <style>{`
        @keyframes turnhint-tip { 0%,20% { transform: rotate(0deg) } 55%,85% { transform: rotate(90deg) } 100% { transform: rotate(0deg) } }
        @keyframes turnhint-in { from { opacity: 0; transform: scale(.9) } to { opacity: 1; transform: none } }
        .turnhint-phone { transform-origin: 24px 30px; animation: turnhint-tip 2.4s ease-in-out infinite }
        @media (prefers-reduced-motion: reduce) { .turnhint-phone { animation: none } }
      `}</style>
      <path d="M6 16a20 20 0 0 1 31-9" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M38 1.8l-0.4 6.4-6.3-1.4" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      <g className="turnhint-phone">
        <rect x="18" y="19" width="12" height="22" rx="3" stroke="currentColor" strokeWidth="2.4" />
        <circle cx="24" cy="37" r="1.2" fill="currentColor" />
      </g>
    </svg>
  );
}
