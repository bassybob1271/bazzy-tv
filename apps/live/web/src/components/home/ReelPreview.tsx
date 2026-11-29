"use client";
/**
 * Off-air replay window: when no show is on air, the preview box loops silent clips of past concerts
 * (the "reel" stream that reel.sh publishes on the Mac). It's labelled as a replay, never as live, and
 * it stays hidden until the reel is actually running.
 */
import { useEffect, useState } from "react";
import { PreviewVideo } from "@/components/home/NowLivePreview";

const SRC = "/hls/reel/index.m3u8";

export function ReelPreview({ onChange }: { onChange?: (up: boolean) => void }) {
  const [up, setUp] = useState(false);
  useEffect(() => onChange?.(up), [up, onChange]);

  // Show the box only while the reel is playing; check again every 30 s.
  useEffect(() => {
    let stop = false;
    const check = () =>
      fetch(SRC, { cache: "no-store" })
        .then((r) => !stop && setUp(r.ok))
        .catch(() => !stop && setUp(false));
    check();
    const t = setInterval(check, 30_000);
    return () => { stop = true; clearInterval(t); };
  }, []);

  if (!up) return null;
  return (
    <div
      className="relative block w-48 md:w-60 xl:w-72 aspect-[4/3] rounded-xl overflow-hidden bg-black border border-white/15 shadow-2xl shadow-black/60"
      role="img"
      aria-label="Replays from past concerts, playing while no show is on air"
    >
      <PreviewVideo src={SRC} />
      <span className="pointer-events-none absolute top-2.5 left-2.5 flex items-center gap-1 px-2 py-0.5 rounded text-[10px] md:text-xs font-black text-white bg-white/20 backdrop-blur">
        ⏪ REPLAY
      </span>
      <span className="pointer-events-none absolute top-2.5 right-2.5 text-[10px] text-white/80 bg-black/60 px-1.5 py-0.5 rounded">🔇 preview</span>
      <div className="absolute inset-x-0 bottom-0 p-2.5 md:p-3 bg-gradient-to-t from-black/90 via-black/60 to-transparent">
        <p className="text-white text-sm md:text-base font-bold leading-tight line-clamp-1">Replays from past concerts</p>
        <p className="text-white/70 text-[11px] md:text-xs leading-snug line-clamp-2">Off air right now · the next show goes live here</p>
      </div>
    </div>
  );
}
