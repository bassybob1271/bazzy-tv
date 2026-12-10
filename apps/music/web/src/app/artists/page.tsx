"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { api, ArtistCard } from "@/lib/api";
import { PageHero } from "@/components/music/Hero";

export default function Artists() {
  const [q, setQ] = useState("");
  const [list, setList] = useState<ArtistCard[] | null>(null);
  useEffect(() => {
    const id = setTimeout(() => api.music.artists(q).then(setList).catch(() => setList([])), 200);
    return () => clearTimeout(id);
  }, [q]);
  return (
    <div>
      <PageHero photo={2} eyebrow="Bazzy Music" title="Artists" lede="Every artist, every credit. Tap one for their music, team, reviews and shows.">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search artists" aria-label="Search artists"
               className="w-full sm:w-80 rounded-full bg-black/50 backdrop-blur border border-white/20 px-5 py-2.5 text-sm focus:outline-none focus:border-[#E8629A]" />
      </PageHero>
      <div className="max-w-6xl mx-auto px-4 md:px-8">
      {list && list.length === 0 && <p className="text-[#5A607A]">No artists found.</p>}
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-6">
        {(list ?? []).map((a) => (
          <Link key={a.id} href={`/a/${a.slug}`} className="group">
            <div className="aspect-square rounded-xl overflow-hidden bg-[#1A1D2E]">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {a.photo_url ? <img src={a.photo_url} alt="" className="w-full h-full object-cover group-hover:scale-105 transition-transform" />
                : <div className="w-full h-full grid place-items-center text-4xl font-black text-[#E8629A]">{a.name[0]}</div>}
            </div>
            <div className="mt-2 font-semibold">{a.name}</div>
            <div className="text-xs text-[#5A607A]">{[a.genres.join(", "), a.hometown].filter(Boolean).join(" · ")}</div>
          </Link>
        ))}
      </div>
      </div>
    </div>
  );
}
