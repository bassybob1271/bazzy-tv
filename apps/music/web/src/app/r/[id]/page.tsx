"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { api, Release } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { usePlayer } from "@/store/usePlayer";
import { Tracklist, queueFor } from "@/components/music/Tracklist";
import { Backdrop, Hero } from "@/components/music/Hero";

export default function ReleasePage() {
  const { id } = useParams<{ id: string }>();
  const { hydrated, isAuthenticated } = useStore();
  const { playOrToggle, queue: pq, index: pi, playing } = usePlayer();
  const [r, setR] = useState<Release | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(() => { api.music.release(id).then(setR).catch((e) => setErr(e.message)); }, [id]);
  useEffect(() => { if (hydrated) load(); }, [hydrated, isAuthenticated, load]);

  if (err) return <div className="max-w-xl mx-auto px-6 py-32 text-center text-[#A0A8C0]">{err}</div>;
  if (!r || !r.artist) return <div className="h-[70vh] grid place-items-center text-[#5A607A]">Loading…</div>;
  const total = r.tracks.reduce((s, t) => s + (t.duration_sec ?? 0), 0);

  const mine = r.tracks.some((t) => t.id === pq[pi]?.track.id);
  return (
    <div>
      <Hero backdrop={<Backdrop banner={r.artist.banner_url} cover={r.artwork_url} genres={r.artist.genres} seedText={r.artist.slug} />}>
        <div className="flex flex-col md:flex-row gap-6 md:gap-8 md:items-end">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {r.artwork_url ? <img src={r.artwork_url} alt="" className="w-40 h-40 md:w-60 md:h-60 rounded-xl object-cover shadow-2xl ring-1 ring-white/15" />
            : <div className="w-40 h-40 md:w-60 md:h-60 rounded-xl bg-[#1A1D2E]" />}
          <div className="min-w-0">
            <p className="text-xs uppercase tracking-[0.25em] text-[#E8629A]">{r.kind === "ep" ? "EP" : r.kind}{r.release_date ? ` · ${r.release_date.slice(0, 4)}` : ""}</p>
            <h1 className="text-5xl md:text-7xl font-black tracking-tight leading-[0.95] mt-2 drop-shadow-[0_2px_24px_rgba(0,0,0,.6)]">{r.title}</h1>
            <p className="mt-3 text-[#C9CEDD] md:text-lg">
              <Link href={`/a/${r.artist.slug}`} className="text-white font-bold hover:underline">{r.artist.name}</Link>
              {" · "}{r.tracks.length} songs{total ? `, ${Math.round(total / 60)} min` : ""}
            </p>
            {r.description && <p className="mt-3 max-w-xl text-sm text-[#A0A8C0] whitespace-pre-line">{r.description}</p>}
            <button onClick={() => {
              const q = queueFor(r, r.artist!);
              const at = q.findIndex((x) => x.track.id === pq[pi]?.track.id);
              playOrToggle(q, at >= 0 ? at : 0);
            }} className="mt-6 rounded-full bg-[#E8629A] px-8 py-3 text-sm font-bold text-black hover:bg-[#F27DB0]">
              {mine && playing ? "❚❚ Pause" : "▶ Play"}
            </button>
          </div>
        </div>
      </Hero>
      <div className="max-w-5xl mx-auto px-4 md:px-8">
      <Tracklist release={r} artist={r.artist} onChange={load} />
      <p className="mt-4 text-[11px] text-[#5A607A]">
        {[r.label && `℗ ${r.label}`, r.upc && `UPC ${r.upc}`].filter(Boolean).join(" · ")}
      </p>
      </div>
    </div>
  );
}
