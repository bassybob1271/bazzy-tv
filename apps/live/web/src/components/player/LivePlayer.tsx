"use client";
/**
 * Bazzy Live — live player for the ATEM feed.
 *
 * Asks the API for a playback pass (ticket holders only), then plays the
 * MediaMTX HLS stream with hls.js, sending the pass on every playlist and
 * segment request. If the feed isn't up yet or drops (venue Wi-Fi, ATEM
 * restart), it shows "reconnecting" and keeps retrying.
 */
import { useEffect, useRef, useState } from "react";
import Hls from "hls.js";
import { api, Title, Roll } from "@/lib/api";
import { BarsCard } from "./BarsCard";
import { LIVE_RED } from "@/lib/live";
import { useStore } from "@/store/useStore";
import { JoinCard } from "./JoinCard";

const RETRY_MS = 5000;

type Status = "connecting" | "playing" | "waiting" | "ended" | "error";

export function LivePlayer({ title, onEnded }: { title: Title; onEnded?: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [status, setStatus] = useState<Status>("connecting");
  const [message, setMessage] = useState("");
  const [muted, setMuted] = useState(false);
  const [paused, setPaused] = useState(true);
  // Pre-roll / post-roll from the show (the engineer runs the pre-roll from the switcher)
  const [roll, setRoll] = useState<Partial<Roll>>({});
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    const poll = setInterval(() => { api.live.playback(title.id).then((pb) => setRoll({ preroll: pb.preroll, postroll: pb.postroll })).catch(() => {}); }, 8000);
    return () => { clearInterval(t); clearInterval(poll); };
  }, [title.id]);
  const pre = roll.preroll;
  const prerollUp = !!pre?.on && (!pre.starts_at || new Date(pre.starts_at).getTime() > now);

  // Free taster for visitors who aren't signed in: the pre-roll is free, then `taster` seconds of the show
  // (kept per show in this browser, so a reload doesn't start it over), then the free-account card.
  const { isAuthenticated } = useStore();
  const [taster, setTaster] = useState<number | null>(null);
  const [tasterOver, setTasterOver] = useState(false);
  const [hard, setHard] = useState(true);            // false on free shows: keep playing, just invite
  const [invite, setInvite] = useState(false);       // the closable free-account invite (free shows)
  const stopRef = useRef<() => void>(() => {});
  const tasterKey = `bazzy-taster-${title.id}`;
  useEffect(() => {
    if (taster == null || tasterOver || isAuthenticated) return;
    const t = setInterval(() => {
      const v = videoRef.current;
      if (!v || v.paused || prerollUp || status !== "playing") return;
      const used = Number(localStorage.getItem(tasterKey) || 0) + 1;
      localStorage.setItem(tasterKey, String(used));
      if (used >= taster) {
        setTasterOver(true);
        if (hard) stopRef.current(); else setInvite(true);
      }
    }, 1000);
    return () => clearInterval(t);
  }, [taster, tasterOver, isAuthenticated, prerollUp, status, tasterKey, hard]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let hls: Hls | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;

    const tryPlay = () =>
      video.play().catch(() => {
        // Autoplay with sound blocked: start muted, viewer can unmute
        video.muted = true;
        setMuted(true);
        video.play().catch(() => {});
      });

    const scheduleRetry = () => {
      if (cancelled) return;
      hls?.destroy();
      hls = null;
      setStatus("waiting");
      retry = setTimeout(start, RETRY_MS);
    };

    async function start() {
      if (cancelled || !video) return;
      setStatus((s) => (s === "playing" ? s : "connecting"));
      let pb;
      try {
        pb = await api.live.playback(title.id);
      } catch (e: any) {
        setStatus("error");
        setMessage(e.message ?? "Couldn't open the stream.");
        return;
      }
      if (cancelled) return;
      setRoll({ preroll: pb.preroll, postroll: pb.postroll });
      if (pb.preview_seconds) {
        setTaster(pb.preview_seconds);
        setHard(pb.preview_hard !== false);
        const pre = pb.preroll, bars = !!pre?.on && (!pre.starts_at || new Date(pre.starts_at).getTime() > Date.now());
        if (pb.preview_hard !== false && !bars && Number(localStorage.getItem(`bazzy-taster-${title.id}`) || 0) >= pb.preview_seconds) {
          setTasterOver(true); return;   // already had the taster for this show
        }
      }
      if (pb.live_state === "ended") { setStatus("ended"); onEnded?.(); return; }
      if (pb.live_state !== "on_air" || !pb.hls_url) { scheduleRetry(); return; }

      const src = pb.hls_url;
      const pass = pb.token;
      if (Hls.isSupported()) {
        hls = new Hls({
          lowLatencyMode: true,
          liveSyncDurationCount: 3,
          // The pass rides on every playlist and segment request: in the address (MediaMTX hands the
          // query to the Bazzy API for its ticket check) and as a header.
          xhrSetup: (xhr, url) => {
            if (!pass) return;
            const u = new URL(url, window.location.href);
            u.searchParams.set("jwt", pass);
            xhr.open("GET", u.toString(), true);
            xhr.setRequestHeader("Authorization", `Bearer ${pass}`);
          },
        });
        hls.loadSource(src);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, () => { setStatus("playing"); tryPlay(); });
        hls.on(Hls.Events.ERROR, (_e, data) => {
          if (!data.fatal) return;
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR) { hls?.recoverMediaError(); return; }
          scheduleRetry(); // feed not up yet / dropped / pass expired: ask again
        });
      } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
        // Older iPhones: native HLS can't send headers, so the pass goes in the URL
        video.src = pass ? `${src}?jwt=${encodeURIComponent(pass)}` : src;
        video.onloadedmetadata = () => { setStatus("playing"); tryPlay(); };
        video.onerror = scheduleRetry;
      } else {
        setStatus("error");
        setMessage("This browser can't play live video.");
      }
    }

    stopRef.current = () => {
      cancelled = true;
      if (retry) clearTimeout(retry);
      hls?.destroy();
      hls = null;
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
    start();
    return () => {
      cancelled = true;
      if (retry) clearTimeout(retry);
      hls?.destroy();
      video.removeAttribute("src");
      video.load();
    };
  }, [title.id]);

  const toggleMute = () => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setMuted(v.muted);
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  };

  const goLive = () => {
    const v = videoRef.current;
    if (v && v.seekable.length) v.currentTime = v.seekable.end(v.seekable.length - 1) - 1;
    v?.play().catch(() => {});
  };

  return (
    <div className="relative bg-black aspect-video w-full rounded-lg overflow-hidden group [container-type:inline-size]">
      <video
        ref={videoRef}
        className="w-full h-full object-contain"
        playsInline
        onPlay={() => setPaused(false)}
        onPause={() => setPaused(true)}
        onClick={togglePlay}
      />

      {/* Bazzy bug: the round neon logo, bottom right, over everything that plays */}
      <img src="/brand/bazzy-bug.png" alt="" aria-hidden="true" draggable={false}
        className="absolute right-2 bottom-12 sm:right-3 sm:bottom-16 md:right-5 md:bottom-20 w-[42px] sm:w-[54px] md:w-[72px] opacity-80 pointer-events-none select-none z-20 drop-shadow-[0_0_6px_rgba(0,0,0,0.6)]" />


      {/* Greenhouse logo (white), bottom left, level with the Bazzy logo (same height, centres lined up),
          through the whole show and over the bars */}
      {(
        <img src="/brand/greenhouse-white.png" alt="" aria-hidden="true" draggable={false}
          className="absolute left-2 bottom-[54px] sm:left-3 sm:bottom-[72px] md:left-5 md:bottom-[90px] w-[30px] sm:w-[38px] md:w-[51px] opacity-80 pointer-events-none select-none z-20 drop-shadow-[0_0_6px_rgba(0,0,0,0.6)]" />
      )}

      {/* LIVE badge */}
      <div className="absolute top-4 left-4 flex items-center gap-2">
        <span className="flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-black text-white" style={{ background: LIVE_RED }}>
          <span className="w-2 h-2 rounded-full bg-white animate-pulse" /> LIVE
        </span>
        <span className="text-white text-sm font-semibold drop-shadow">{title.title}</span>
      </div>

      {/* Pre-roll: bars + message + countdown over the picture; the stream's sound (walk-in music) plays on */}
      {prerollUp && status !== "ended" && (
        <BarsCard message={pre!.message} countTo={pre!.starts_at} logo={null} />
      )}
      {/* Post-roll: the show has ended */}
      {status === "ended" && (
        <BarsCard message={roll.postroll?.message || "THANKS FOR WATCHING"} note="The replay will appear on this page." logo={null} />
      )}

      {/* Taster over (or no taster for visitors right now): ask for a free account */}
      {!isAuthenticated && ((tasterOver && hard) || status === "error") && <JoinCard slug={title.slug} />}
      {!isAuthenticated && invite && <JoinCard slug={title.slug} small onClose={() => setInvite(false)} />}

      {status !== "playing" && status !== "ended" && !prerollUp && !(tasterOver && hard) && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/70 text-center p-6">
          {status === "error" ? (
            <p className="text-sm text-white">{message}</p>
          ) : (
            <>
              <div className="w-10 h-10 rounded-full border-2 border-white/20 border-t-white animate-spin" />
              <p className="text-sm text-white">
                {status === "waiting" ? "Waiting for the stage feed… reconnecting" : "Connecting to the livestream…"}
              </p>
            </>
          )}
        </div>
      )}

      {status === "playing" && (
        <div className="absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/80 to-transparent p-4 flex items-center gap-4 text-white text-sm
                        opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity">
          <button onClick={togglePlay} className="text-lg px-1" aria-label={paused ? "Play" : "Pause"}>{paused ? "▶" : "⏸"}</button>
          <button onClick={goLive} className="text-xs font-bold px-2 py-1 rounded border border-white/30 hover:bg-white/10">Jump to live</button>
          <button onClick={toggleMute} className="ml-auto text-xs font-semibold px-3 py-1.5 rounded-full bg-black/60 hover:bg-black/80">
            {muted ? "🔇 Unmute" : "🔊 Mute"}
          </button>
        </div>
      )}
    </div>
  );
}
