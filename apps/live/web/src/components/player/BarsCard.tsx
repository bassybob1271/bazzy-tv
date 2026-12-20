"use client";
/**
 * Pre-roll / post-roll card on the Live player: the colour bars looping, a black band across the middle with
 * the message and (before the show) a countdown to the start time in SMPTE style, hours:minutes:seconds:frames.
 * It only covers the picture: whatever sound the stream carries (the walk-in music from the desk) plays on.
 */
import { useEffect, useState } from "react";

const FPS = 30;
const two = (n: number) => String(n).padStart(2, "0");

export function smpte(ms: number) {
  ms = Math.max(0, ms);
  const s = Math.floor(ms / 1000), f = Math.floor((ms % 1000) / (1000 / FPS));
  return `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}:${two(f)}`;
}

/** Greenhouse logo in a home preview box: level with the Bazzy logo there (bottom right, w-9/md:w-12). */
export const GH_BOX = "absolute left-2 bottom-2.5 md:left-2.5 md:bottom-[13px] w-8 md:w-[42px]";

const NY = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
/** Time of day at the studio as broadcast timecode, hours:minutes:seconds:frames (30 fps). */
export function timeOfDay(ms: number) {
  const f = Math.floor((ms % 1000) / (1000 / FPS));
  return `${NY.format(ms).replace(/^24/, "00")}:${two(f)}`;
}

export function BarsCard({ message, countTo, note, logo = GH_BOX }: { message: string; countTo?: string | null; note?: string;
  /** where the Greenhouse logo sits; null when the player draws its own (level with its Bazzy logo) */
  logo?: string | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let id = 0;
    const tick = () => { setNow(Date.now()); id = requestAnimationFrame(tick); };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, []);
  const target = countTo ? new Date(countTo).getTime() : NaN;

  return (
    <div className="absolute inset-0 z-10 bg-black overflow-hidden pointer-events-none select-none">
      <video src="/brand/bars-loop.mp4" autoPlay muted loop playsInline className="absolute inset-0 w-full h-full object-cover" />
      {/* Time-of-day timecode (studio time, New York), hh:mm:ss:ff, over the test pattern's own looping counter */}
      <div className="absolute left-0 top-0 min-w-[9.5cqw] px-[0.6cqw] py-[0.55cqw] bg-[#2a0000] border-r border-b border-black/60 font-mono tabular-nums leading-none text-[#FF9D3D] text-[1.35cqw]">
        {timeOfDay(now)}
      </div>
      {/* Greenhouse logo (white), lower left over the red bar */}
      {logo && <img src="/brand/greenhouse-white.png" alt="" draggable={false}
        className={`${logo} drop-shadow-[0_0_6px_rgba(0,0,0,0.35)]`} />}
      <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 min-h-[30%] py-[2.2cqw] bg-black flex flex-col items-center justify-center gap-[1.2cqw] text-center px-[4cqw]">
        <div className="text-white font-extrabold tracking-wide leading-[1.1] text-[3.6cqw] [text-wrap:balance] max-w-[80cqw]">
          {message}
        </div>
        {!isNaN(target) && (
          <div className="font-mono font-bold leading-none tabular-nums text-[#F5C842] text-[7.5cqw]">
            {smpte(target - now)}
          </div>
        )}
        {note && <div className="text-white/70 text-[1.8cqw]">{note}</div>}
      </div>
    </div>
  );
}
