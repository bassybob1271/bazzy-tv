"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { api, Release } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { usePlayer } from "@/store/usePlayer";
import { queueFor } from "@/components/music/Tracklist";
import { CreditRows, OnBazzyNote, Publishing, SongFacts, Splits } from "@/components/music/CreditRows";

/** Liner notes: every song on the release side by side, with everyone who made it. */
export default function ReleaseCreditsPage() {
  const { id } = useParams<{ id: string }>();
  const { hydrated, isAuthenticated } = useStore();
  const { playOrToggle, queue, index, playing } = usePlayer();
  const [r, setR] = useState<Release | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { if (hydrated) api.music.release(id).then(setR).catch((e) => setErr(e.message)); }, [id, hydrated, isAuthenticated]);

  if (err) return <div className="max-w-xl mx-auto px-6 py-32 text-center text-[#B9BDD0]">{err}</div>;
  if (!r || !r.artist) return <div className="h-[70vh] grid place-items-center text-[#7A7F96]">Loading…</div>;
  const items = queueFor(r, r.artist);
  const current = queue[index]?.track.id;

  return (
    <div>
      <header className="sticky top-16 z-20 bg-[#07070A]/95 backdrop-blur border-b border-white/[0.07]">
        <div className="max-w-7xl mx-auto px-4 md:px-8 py-4 flex items-center gap-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {r.artwork_url ? <img src={r.artwork_url} alt="" className="w-14 h-14 rounded object-cover flex-shrink-0" /> : <div className="w-14 h-14 rounded bg-[#16161F] flex-shrink-0" />}
          <div className="min-w-0">
            <h1 className="text-lg md:text-xl font-bold truncate">{r.title}</h1>
            <Link href={`/a/${r.artist.slug}`} className="text-sm text-[#B9BDD0] hover:text-white">{r.artist.name}</Link>
          </div>
          <Link href={`/r/${r.id}`} className="ml-auto flex-shrink-0 rounded-full border border-white/15 px-4 py-2 text-sm hover:border-white/40">Back to songs</Link>
        </div>
      </header>

      <div className="max-w-7xl mx-auto px-4 md:px-8 py-8">
        <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-5 md:gap-6 items-start">
          {r.tracks.map((t, i) => {
            const on = current === t.id;
            return (
              <article key={t.id} className="rounded-xl bg-[#101016]">
                <div className="flex items-center gap-4 px-5 md:px-6 py-4 bg-white/[0.05] rounded-t-xl">
                  <button onClick={() => playOrToggle(items, i)} disabled={!t.has_audio} aria-label={`${on && playing ? "Pause" : "Play"} ${t.title}`}
                          className={`w-9 h-9 rounded-full grid place-items-center text-xs flex-shrink-0 disabled:opacity-30 ${on ? "bg-[#E8629A] text-black" : "border border-white/20 hover:border-white/50"}`}>
                    {on && playing ? "❚❚" : "▶"}
                  </button>
                  <div className="min-w-0">
                    <h2 className="font-bold truncate">{t.title}</h2>
                    <p className="text-sm text-[#8A8FA6] truncate">{i + 1} · {r.artist!.name}</p>
                  </div>
                </div>
                <div className="px-5 md:px-6 pt-1 pb-6">
                  <CreditRows track={t} artist={r.artist!} hideArtistRole />
                  {(t.publishing.length > 0 || t.splits.length > 0) && (
                    <details className="group mt-5">
                      <summary className="cursor-pointer list-none text-sm font-semibold hover:text-[#E8629A]">
                        Publishing and splits <span className="inline-block group-open:rotate-180 transition-transform">▾</span>
                      </summary>
                      <div className="mt-5 space-y-7"><Publishing track={t} /><Splits track={t} /></div>
                    </details>
                  )}
                  <div className="mt-5"><SongFacts track={t} /></div>
                </div>
              </article>
            );
          })}
        </div>
        <div className="mt-8"><OnBazzyNote tracks={r.tracks} /></div>
      </div>
    </div>
  );
}
