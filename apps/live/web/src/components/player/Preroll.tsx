"use client";
/**
 * Bazzy TV preroll: the 5 s neon opener plays before every film, replay and live show, then the
 * player takes over. The player mounts only after the opener, so it starts from the top as before.
 * Skip appears after a second; a failed or blocked opener never stands in the way of the show.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";

const SRC = "/brand/bazzy-tv-opener.mp4";

export function Preroll({ children }: { children: ReactNode }) {
  const [done, setDone] = useState(false);
  const [canSkip, setCanSkip] = useState(false);
  const [muted, setMuted] = useState(false);
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (done) return;
    const v = ref.current;
    if (!v) return;
    const skipTimer = setTimeout(() => setCanSkip(true), 1000);
    const safety = setTimeout(() => setDone(true), 9000); // never hold up the show
    v.play().catch(() => {
      // Sound not allowed yet: play it muted instead.
      v.muted = true;
      setMuted(true);
      v.play().catch(() => setDone(true));
    });
    return () => { clearTimeout(skipTimer); clearTimeout(safety); };
  }, [done]);

  if (done) return <>{children}</>;
  return (
    <div className="relative bg-black aspect-video w-full overflow-hidden">
      <video
        ref={ref}
        src={SRC}
        className="w-full h-full object-contain bg-black"
        playsInline
        preload="auto"
        onEnded={() => setDone(true)}
        onError={() => setDone(true)}
      />
      {muted && (
        <button
          type="button"
          onClick={() => { const v = ref.current; if (v) { v.muted = false; setMuted(false); } }}
          className="absolute top-4 right-4 px-3 py-1.5 rounded-full bg-black/60 text-xs font-semibold text-white hover:bg-black/80"
        >
          🔇 Tap for sound
        </button>
      )}
      {canSkip && (
        <button
          type="button"
          onClick={() => setDone(true)}
          className="absolute bottom-5 right-5 px-4 py-2 rounded-full bg-white/10 border border-white/25 text-sm font-semibold text-white backdrop-blur hover:bg-white/20"
        >
          Skip ▸
        </button>
      )}
    </div>
  );
}
