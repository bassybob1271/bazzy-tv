"use client";
/** Free-account invite for visitors who aren't signed in. Full card over the player when a ticketed show's
 *  taster is over; `small`: a closable strip across the bottom while a free show keeps playing.
 *  Both links come back to this show. */
import Link from "next/link";

export function JoinCard({ slug, small, onClose }: { slug: string; small?: boolean; onClose?: () => void }) {
  const back = encodeURIComponent(`/watch/${slug}?play=1`);
  if (small) {
    return (
      <div className="absolute inset-x-[3%] bottom-[14%] z-30 flex items-center gap-3 rounded-xl bg-black/80 backdrop-blur px-4 py-2.5 text-white text-[clamp(12px,1.7cqw,18px)]">
        <img src="/brand/bazzy-bug.png" alt="" className="w-8 shrink-0" />
        <span className="font-semibold">Enjoying the show?</span>
        <Link href={`/auth/register?redirect=${back}`} className="font-bold text-[#3DCC7E] underline">
          Click here to create your Bazzy account, free
        </Link>
        <button onClick={onClose} className="ml-auto px-2 text-white/70 hover:text-white text-lg leading-none" aria-label="Close">×</button>
      </div>
    );
  }
  return (
    <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-[2.5cqw] bg-black/85 backdrop-blur-sm text-center px-[6cqw]">
      <img src="/brand/bazzy-bug.png" alt="" className="w-[9cqw] max-w-[72px] min-w-[40px]" />
      <p className="text-white font-extrabold leading-tight text-[clamp(16px,3.4cqw,40px)] [text-wrap:balance]">
        Enjoying the show? Keep watching with a free Bazzy account.
      </p>
      <Link href={`/auth/register?redirect=${back}`}
        className="px-[4cqw] py-[1.4cqw] rounded-full bg-[#3DCC7E] text-black font-bold text-[clamp(13px,2cqw,22px)] hover:brightness-110">
        Click here to create your Bazzy account, free
      </Link>
      <Link href={`/auth/login?redirect=${back}`} className="text-white/80 underline text-[clamp(12px,1.6cqw,18px)]">
        Already have one? Sign in
      </Link>
    </div>
  );
}
