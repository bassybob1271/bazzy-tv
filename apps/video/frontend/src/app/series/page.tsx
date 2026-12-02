"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { api, SeriesSummary } from "@/lib/api";

/** Vintage TV Series, browsed by show. Each card opens the show's seasons and episodes. */
export default function SeriesPage() {
  const [shows, setShows] = useState<SeriesSummary[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    api.series.list().then(setShows).catch(() => setError(true));
  }, []);

  return (
    <div className="max-w-[1440px] mx-auto px-6 md:px-16 py-10 fade-up">
      <div className="flex flex-wrap items-baseline justify-between gap-4 mb-2">
        <h1 className="text-3xl font-black">📺 Vintage TV Series</h1>
        <Link href="/discover?category=vintage_tv" className="text-sm font-semibold text-[#A0A8C0] hover:text-white">
          See all episodes →
        </Link>
      </div>
      <p className="text-[#A0A8C0] mb-10">Classic shows from the 1950s and '60s, free to watch. Pick a show to watch in order.</p>

      {error && <p className="text-[#A0A8C0]">Couldn't load the shows. Refresh to try again.</p>}
      {!shows && !error && (
        <div className="flex items-center justify-center py-20"><div className="text-4xl animate-pulse">◈</div></div>
      )}

      {shows && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
          {shows.map((s) => (
            <Link key={s.show} href={`/series/${s.show}`}
                  className="group rounded-2xl overflow-hidden bg-[#12151E] border border-white/8 hover:border-[#D4A373]/60 transition-colors">
              <div className="relative aspect-video bg-[#1A1D2E] overflow-hidden">
                {s.poster_url && (
                  <img src={s.poster_url} alt={s.name}
                       className="w-full h-full object-cover opacity-80 group-hover:opacity-100 group-hover:scale-105 transition-all" />
                )}
                <span className="absolute top-3 left-3 text-[10px] font-bold uppercase px-2 py-0.5 rounded text-black bg-[#D4A373]">
                  {s.years}
                </span>
              </div>
              <div className="p-5">
                <h2 className="text-xl font-bold text-white group-hover:text-[#D4A373] transition-colors">{s.name}</h2>
                <p className="text-sm text-[#7A8095] mt-1">
                  {s.episodes} episodes{s.seasons > 1 ? ` · ${s.seasons} seasons` : ""}
                </p>
                <p className="text-sm text-[#A0A8C0] mt-3 leading-relaxed">{s.blurb}</p>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
