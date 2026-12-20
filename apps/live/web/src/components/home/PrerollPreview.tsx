"use client";
/** Home preview box while a show's pre-roll runs and it isn't on air yet: the bars, the message and the
 *  countdown, with the show's name and a link to its page below. */
import Link from "next/link";
import { useEffect } from "react";
import { BarsCard } from "@/components/player/BarsCard";
import type { RunningRoll } from "@/lib/api";

export function PrerollPreview({ roll, onChange }: { roll: RunningRoll; onChange?: (up: boolean) => void }) {
  useEffect(() => { onChange?.(true); return () => onChange?.(false); }, [onChange]);
  return (
    <div className="w-56 sm:w-64 md:w-80 xl:w-96">
      <Link href={`/watch/${roll.slug}`} className="relative block w-full aspect-video rounded-xl overflow-hidden bg-black border border-white/15 shadow-2xl shadow-black/60 [container-type:inline-size]"
        aria-label={`${roll.title}: starting soon`}>
        <BarsCard message={roll.message} countTo={roll.starts_at} />
      </Link>
      <p className="mt-2 text-white text-sm md:text-base font-bold leading-tight line-clamp-1 [text-shadow:0_1px_3px_rgba(0,0,0,0.9)]">
        {roll.performer_name || roll.title} <span className="text-[#3DCC7E] font-semibold text-xs">· starting soon</span>
      </p>
    </div>
  );
}
