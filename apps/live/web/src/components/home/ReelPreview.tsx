"use client";
/**
 * Off-air replay window: when no show is on air, the preview box loops clips of past concerts (sound on tap)
 * (the "reel" stream that reel.sh publishes on the Mac). It's labelled as a replay, never as live, and
 * it stays hidden until the reel is actually running.
 */
import { useEffect, useState } from "react";
import { PreviewVideo, SoundBubble } from "@/components/home/NowLivePreview";

const SRC = "/hls/reel/index.m3u8";

export function ReelPreview({ onChange }: { onChange?: (up: boolean) => void }) {
  const [up, setUp] = useState(false);
  const [muted, setMuted] = useState(true);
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
    <div className="w-56 sm:w-64 md:w-80 xl:w-96">
      <div
        className="group relative block w-full aspect-video rounded-xl overflow-hidden bg-black border border-white/15 shadow-2xl shadow-black/60"
        role="region"
        aria-label="Replays from past concerts, playing while no show is on air"
      >
        {/* Each clip carries its artist's name (burnt in by reel.sh); no text sits on the video. */}
        <PreviewVideo src={SRC} muted={muted} />
        <img src="/brand/bazzy-bug.png" alt="" className="pointer-events-none absolute right-2 bottom-2 md:right-2.5 md:bottom-2.5 w-9 md:w-12 opacity-80 z-10" />
      </div>
      <p className="mt-2 flex items-center gap-2 text-[11px] md:text-xs text-white/80 whitespace-nowrap [text-shadow:0_1px_3px_rgba(0,0,0,0.9)]">
        <span className="shrink-0 px-1.5 py-0.5 rounded font-black text-white bg-white/20 backdrop-blur">⏪ REPLAY</span>
        <span className="min-w-0 truncate">Past concerts<span className="hidden md:inline"> · off air right now</span></span>
        <span className="ml-auto shrink-0 [text-shadow:none]"><SoundBubble muted={muted} onToggle={() => setMuted((m) => !m)} /></span>
      </p>
    </div>
  );
}
