"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { api, SeriesDetail } from "@/lib/api";

/** One Vintage TV show: season tabs, then its episodes in airing order. */
export default function ShowPage() {
  const { show } = useParams<{ show: string }>();
  const [data, setData] = useState<SeriesDetail | null>(null);
  const [error, setError] = useState(false);
  const [active, setActive] = useState(0);

  useEffect(() => {
    if (!show) return;
    api.series.get(show)
      .then((d) => { setData(d); setActive(0); })
      .catch(() => setError(true));
  }, [show]);

  if (error) {
    return (
      <div className="max-w-[1440px] mx-auto px-6 md:px-16 py-20 text-center">
        <p className="text-[#A0A8C0] mb-6">That show isn't available.</p>
        <Link href="/series" className="text-[#D4A373] font-semibold">← All Vintage TV Series</Link>
      </div>
    );
  }
  if (!data) {
    return <div className="flex items-center justify-center py-32"><div className="text-4xl animate-pulse">◈</div></div>;
  }

  const season = data.seasons[active] ?? data.seasons[0];
  const total = data.seasons.reduce((n, s) => n + s.episodes.length, 0);
  const strip = (t: string) => t.replace(`${data.name}: `, "");

  return (
    <div className="max-w-[1100px] mx-auto px-6 md:px-16 py-10 fade-up">
      <Link href="/series" className="text-sm text-[#7A8095] hover:text-white">← All Vintage TV Series</Link>

      <header className="mt-4 mb-8">
        <h1 className="text-3xl md:text-4xl font-black">{data.name}</h1>
        <p className="text-sm text-[#D4A373] font-semibold mt-1">
          {data.years} · {total} episodes{data.seasons.length > 1 ? ` · ${data.seasons.length} seasons` : ""}
        </p>
        <p className="text-[#A0A8C0] mt-3 max-w-2xl">{data.blurb}</p>
      </header>

      {data.seasons.length > 1 && (
        <div className="flex gap-2 overflow-x-auto pb-2 mb-6" role="tablist" aria-label="Seasons">
          {data.seasons.map((s, i) => (
            <button key={s.season} role="tab" aria-selected={i === active} onClick={() => setActive(i)}
                    className="px-5 py-2.5 rounded-full border text-sm font-semibold whitespace-nowrap transition-all"
                    style={{
                      borderColor: i === active ? "#D4A373" : "rgba(255,255,255,0.08)",
                      background: i === active ? "#D4A37322" : "transparent",
                      color: i === active ? "#D4A373" : "#A0A8C0",
                    }}>
              {s.label} <span className="opacity-60">({s.episodes.length})</span>
            </button>
          ))}
        </div>
      )}

      <ol className="divide-y divide-white/5 rounded-2xl border border-white/8 bg-[#12151E] overflow-hidden">
        {season.episodes.map((ep) => (
          <li key={ep.id}>
            <Link href={`/watch/${ep.slug}`}
                  className="group flex items-center gap-4 px-5 py-4 hover:bg-white/5 transition-colors">
              <span className="w-12 flex-none text-sm font-bold text-[#D4A373] tabular-nums">
                {season.season ? `E${String(ep.episode).padStart(2, "0")}` : `#${ep.episode}`}
              </span>
              <span className="flex-1 min-w-0">
                <span className="block text-white font-medium truncate group-hover:text-[#D4A373] transition-colors">
                  {strip(ep.title)}
                </span>
                <span className="block text-xs text-[#7A8095] mt-0.5">
                  {[ep.year, ep.runtime_minutes ? `${ep.runtime_minutes}m` : null, ep.is_free ? "Free" : null]
                    .filter(Boolean).join(" · ")}
                </span>
              </span>
              <span className="flex-none text-[#7A8095] group-hover:text-white text-lg" aria-hidden>▶</span>
            </Link>
          </li>
        ))}
      </ol>
    </div>
  );
}
