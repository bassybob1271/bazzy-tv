"use client";
/**
 * Bazzy TV preroll: the 5 s neon opener plays before every film, replay and live show, then the
 * player takes over. The player mounts only after the opener, so it starts from the top as before.
 * Skip appears after a second; a failed or blocked opener never stands in the way of the show.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";

const SRC = "/brand/bazzy-tv-opener.mp4";

export function Preroll({ children, fill = false }: { children: ReactNode; fill?: boolean }) {
  const [done, setDone] = useState(false);
  const [canSkip, setCanSkip] = useState(false);
  const [muted, setMuted] = useState(false);
  const [blocked, setBlocked] = useState(false); // the browser refused to start it: show a play button, don't skip
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (done) return;
    const v = ref.current;
    if (!v) return;
    const skipTimer = setTimeout(() => setCanSkip(true), 1000);
    const safety = setTimeout(() => { if (!v.paused || v.currentTime > 0) return; console.info("[preroll] never started"); setBlocked(true); }, 2500);
    v.play().then(() => console.info("[preroll] playing")).catch((e) => {
      console.info("[preroll] play with sound refused:", e?.name);
      // Sound not allowed yet: play it muted instead.
      v.muted = true;
      setMuted(true);
      v.play().catch((e2) => { console.info("[preroll] muted play refused:", e2?.name); setBlocked(true); });
    });
    return () => { clearTimeout(skipTimer); clearTimeout(safety); };
  }, [done]);

  if (done) return <>{children}</>;
  return (
    <div className={fill ? "group absolute inset-0 z-20 bg-black overflow-hidden" : "group relative bg-black aspect-video w-full overflow-hidden"}>
      <video
        ref={ref}
        src={SRC}
        className="w-full h-full object-contain bg-black"
        playsInline
        preload="auto"
        onEnded={() => setDone(true)}
        onError={() => { console.info("[preroll] opener failed to load"); setDone(true); }}
      />
      {blocked && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); const v = ref.current; if (!v) return; v.muted = false; setMuted(false); setBlocked(false); v.play().catch(() => setDone(true)); }}
          className="absolute inset-0 m-auto w-20 h-20 rounded-full bg-black/50 backdrop-blur-sm border-2 border-white/60 flex items-center justify-center text-white text-3xl"
          aria-label="Play"
        >
          ▶
        </button>
      )}
      {!blocked && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); const v = ref.current; if (v) { v.muted = !v.muted; setMuted(v.muted); } }}
          className="absolute right-5 bottom-16 z-30 w-10 h-10 rounded-full bg-black/55 backdrop-blur border border-white/20 flex items-center justify-center text-lg text-white hover:bg-black/80 transition-opacity [@media(hover:hover)]:opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          aria-label={muted ? "Unmute" : "Mute"}
        >
          {muted ? "🔇" : "🔊"}
        </button>
      )}
      {canSkip && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); setDone(true); }}
          className="absolute bottom-5 right-5 px-4 py-2 rounded-full bg-white/10 border border-white/25 text-sm font-semibold text-white backdrop-blur hover:bg-white/20"
        >
          Skip ▸
        </button>
      )}
    </div>
  );
}
