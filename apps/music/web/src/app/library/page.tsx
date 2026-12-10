"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, LibraryItem } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { usePlayer, fmtTime } from "@/store/usePlayer";

export default function Library() {
  const router = useRouter();
  const { hydrated, isAuthenticated } = useStore();
  const { playOrToggle } = usePlayer();
  const [items, setItems] = useState<LibraryItem[] | null>(null);

  useEffect(() => {
    if (!hydrated) return;
    if (!isAuthenticated) { router.push("/auth/login?redirect=/library"); return; }
    api.music.library().then(setItems).catch(() => setItems([]));
  }, [hydrated, isAuthenticated]);

  const queue = (items ?? []).map((i) => ({ track: i.track, artist: i.artist, artwork: i.release.artwork_url, releaseTitle: i.release.title }));
  return (
    <div className="max-w-4xl mx-auto px-4 md:px-8 pt-12">
      <h1 className="text-3xl font-black mb-2">My music</h1>
      <p className="text-sm text-[#A0A8C0] mb-8">Songs you own, and songs you&apos;ve played in the last 24 hours (replays are free).</p>
      {items && items.length === 0 && <p className="text-[#5A607A]">Nothing yet. <Link href="/artists" className="underline">Find something to play.</Link></p>}
      <ol className="divide-y divide-white/5 rounded-xl border border-white/8 bg-[#12151E]/60">
        {(items ?? []).map((i, n) => (
          <li key={i.track.id} className="flex items-center gap-3 px-4 py-2.5">
            <button onClick={() => playOrToggle(queue, n)} className="w-8 h-8 rounded-full border border-white/15 grid place-items-center text-sm" aria-label={`Play ${i.track.title}`}>▶</button>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {i.release.artwork_url ? <img src={i.release.artwork_url} alt="" className="w-10 h-10 rounded object-cover" /> : <div className="w-10 h-10 rounded bg-[#1A1D2E]" />}
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium truncate">{i.track.title}</div>
              <Link href={`/a/${i.artist.slug}`} className="text-xs text-[#A0A8C0] hover:text-white">{i.artist.name}</Link>
            </div>
            <span className={`text-[10px] uppercase tracking-wider ${i.track.access.kind === "buy" ? "text-[#3DCC7E]" : "text-[#A0A8C0]"}`}>
              {i.track.access.kind === "buy" ? "owned" : "24-hour replay"}
            </span>
            <span className="w-11 text-right text-xs font-mono text-[#5A607A]">{fmtTime(i.track.duration_sec)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
