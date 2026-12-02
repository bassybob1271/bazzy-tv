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

/** "Season 2 · Episode 14" from a Vintage TV episode's tags, else "" */
function episodeLabel(t: Title): string {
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
  const { sessionId } = useStore();

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [quality, setQuality] = useState("auto");
  const [creditsRemaining, setCreditsRemaining] = useState<number | null>(null);
  const [loadError, setLoadError] = useState("");
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [upNext, setUpNext] = useState<Title | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);

  // ── Autoplay ──────────────────────────────────────────────────────────────
  // Look up what comes next as soon as a title loads, so the bubble is ready at the end.
  useEffect(() => {
    setCountdown(null);
    setUpNext(null);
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
      box.requestFullscreen().catch(() => {});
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
        setCreditsRemaining(res.credits_remaining);
        if (res.credits_remaining <= 0) {
          videoRef.current?.pause();
          setIsPlaying(false);
        }
      } catch (e) {
        // Pause on network error — don't stream without billing
        videoRef.current?.pause();
      }
    }, 60_000); // every 60s
  }, [title.id, sessionId]);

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
  }, [title.id, title.hls_manifest_url]);

  const handlePlay = () => { setIsPlaying(true); startCreditPing(); };
  const handlePause = () => { setIsPlaying(false); if (pingRef.current) clearInterval(pingRef.current); };
  const handleTimeUpdate = () => setCurrentTime(videoRef.current?.currentTime ?? 0);
  const handleDurationChange = () => setDuration(videoRef.current?.duration ?? 0);
  const handleEnded = () => {
    setIsPlaying(false);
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

  // Controls: always shown while paused. While playing they show on mouse-over
  // (always on touch screens); in full screen they follow the mouse instead.
  const hideChrome = !isPlaying
    ? "opacity-100"
    : isFullscreen
      ? (idle ? "opacity-0 pointer-events-none" : "opacity-100")
      : "opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100";

  // Moves the bug up above the control bar while the controls are on screen
  const bugLift = !isPlaying
    ? "-translate-y-16"
    : isFullscreen
      ? (idle ? "" : "-translate-y-16")
      : "group-hover:-translate-y-16 [@media(hover:none)]:-translate-y-16";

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
        onError={() => setLoadError("This video couldn't be loaded. Check your connection and try again.")}
        onClick={togglePlay}
        onDoubleClick={toggleFullscreen}
        playsInline
        preload="auto"
      />

      {/* Bazzy bug: the round neon logo, bottom right like a TV channel bug. It scales with the
          player (about 10% of its width) so it reads the same small or full screen, and lifts
          clear of the control bar whenever the controls are showing. */}
      <img src="/brand/bazzy-bug.png" alt="" aria-hidden="true" draggable={false}
        className={`absolute right-[3%] bottom-[5%] w-[10%] min-w-[56px] max-w-[200px] aspect-square object-contain
                    opacity-90 pointer-events-none select-none z-20 drop-shadow-[0_0_10px_rgba(0,0,0,0.7)]
                    transition-transform duration-300 ${bugLift}`} />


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

      {/* Big Play button while paused: also the tap target when autoplay is blocked */}
      {!isPlaying && !loadError && countdown === null && (
        <button
          type="button"
          onClick={togglePlay}
          className="absolute inset-0 m-auto w-20 h-20 rounded-full bg-black/50 backdrop-blur-sm border-2 border-white/60
                     flex items-center justify-center text-white text-3xl hover:bg-black/70"
          aria-label="Play"
        >
          ▶
        </button>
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
          className={`absolute z-40 right-[3%] bottom-24 ${isFullscreen ? "md:bottom-32" : ""}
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
        {/* Scrub bar */}
        <div
          className="w-full h-1 bg-white/30 rounded cursor-pointer mb-3"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            seek(((e.clientX - rect.left) / rect.width) * 100);
          }}
        >
          <div
            className="h-full bg-[#4F8EF7] rounded"
            style={{ width: `${duration ? (currentTime / duration) * 100 : 0}%` }}
          />
        </div>

        <div className="flex items-center gap-4 text-white text-sm">
          <button onClick={togglePlay} className="hover:text-[#4F8EF7] transition-colors text-lg px-1" aria-label={isPlaying ? "Pause" : "Play"}>
            {isPlaying ? "⏸" : "▶"}
          </button>
          <button
            onClick={() => { const v = videoRef.current; if (v) { v.muted = !v.muted; setMuted(v.muted); } }}
            className="hover:text-[#4F8EF7] transition-colors text-lg px-1"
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
            <button
              onClick={toggleFullscreen}
              className="hover:text-[#4F8EF7] transition-colors px-1"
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
