"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { api, Release } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { usePlayer } from "@/store/usePlayer";
import { Tracklist, queueFor } from "@/components/music/Tracklist";

export default function ReleasePage() {
  const { id } = useParams<{ id: string }>();
  const { hydrated, isAuthenticated } = useStore();
  const { playQueue } = usePlayer();
  const [r, setR] = useState<Release | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(() => { api.music.release(id).then(setR).catch((e) => setErr(e.message)); }, [id]);
  useEffect(() => { if (hydrated) load(); }, [hydrated, isAuthenticated, load]);

  if (err) return <div className="max-w-xl mx-auto px-6 py-32 text-center text-[#A0A8C0]">{err}</div>;
  if (!r || !r.artist) return <div className="h-[70vh] grid place-items-center text-[#5A607A]">Loading…</div>;
  const total = r.tracks.reduce((s, t) => s + (t.duration_sec ?? 0), 0);

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-8 pt-12">
      <div className="flex flex-col md:flex-row gap-8 md:items-end mb-8">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {r.artwork_url ? <img src={r.artwork_url} alt="" className="w-56 h-56 md:w-72 md:h-72 rounded-xl object-cover shadow-2xl" />
          : <div className="w-56 h-56 md:w-72 md:h-72 rounded-xl bg-[#1A1D2E]" />}
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-[#E8629A]">{r.kind === "ep" ? "EP" : r.kind}</p>
          <h1 className="text-4xl md:text-5xl font-black mt-1">{r.title}</h1>
          <p className="mt-2 text-[#A0A8C0]">
            <Link href={`/a/${r.artist.slug}`} className="text-white font-semibold hover:underline">{r.artist.name}</Link>
            {r.release_date && ` · ${r.release_date}`} · {r.tracks.length} songs{total ? `, ${Math.round(total / 60)} min` : ""}
          </p>
          {r.description && <p className="mt-3 max-w-xl text-sm text-[#A0A8C0] whitespace-pre-line">{r.description}</p>}
          <button onClick={() => playQueue(queueFor(r, r.artist!), 0)} className="mt-5 rounded-full bg-[#E8629A] px-7 py-3 text-sm font-bold text-black hover:bg-[#F27DB0]">
            ▶ Play
          </button>
        </div>
      </div>
      <Tracklist release={r} artist={r.artist} onChange={load} />
      <p className="mt-4 text-[11px] text-[#5A607A]">
        {[r.label && `℗ ${r.label}`, r.upc && `UPC ${r.upc}`].filter(Boolean).join(" · ")}
      </p>
    </div>
  );
}
