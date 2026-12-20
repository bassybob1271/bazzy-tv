"use client";
/** Home preview box while a show's pre-roll runs and it isn't on air yet: the bars, the message and the
 *  countdown, with the show's name and a link to its page below. */
import Link from "next/link";
import { useEffect } from "react";
import { useSignupAfter, SignupStrip } from "@/components/home/NowLivePreview";
import { useStore } from "@/store/useStore";
import { BarsCard } from "@/components/player/BarsCard";
import type { RunningRoll } from "@/lib/api";

export function PrerollPreview({ roll, onChange }: { roll: RunningRoll; onChange?: (up: boolean) => void }) {
  useEffect(() => { onChange?.(true); return () => onChange?.(false); }, [onChange]);
  const { isAuthenticated } = useStore();
  const signup = useSignupAfter(30, isAuthenticated);
  const href = signup ? `/auth/register?redirect=${encodeURIComponent(`/watch/${roll.slug}`)}` : `/watch/${roll.slug}`;
  return (
    <div className="flex flex-col sm:flex-row sm:items-end gap-2 sm:gap-4">
      <Link href={href} className="relative block w-56 sm:w-64 md:w-80 xl:w-96 shrink-0 aspect-video rounded-xl overflow-hidden bg-black border border-white/15 shadow-2xl shadow-black/60 [container-type:inline-size]"
        aria-label={`${roll.title}: starting soon`}>
        <BarsCard message={roll.message} countTo={roll.starts_at} />
        {signup && <SignupStrip />}
      </Link>
      <p className="sm:pb-1 max-w-[14rem] text-white text-sm md:text-base font-bold leading-tight line-clamp-2 [text-shadow:0_1px_3px_rgba(0,0,0,0.9)]">
        {roll.performer_name || roll.title} <span className="text-[#3DCC7E] font-semibold text-xs">· starting soon</span>
      </p>
    </div>
  );
}
