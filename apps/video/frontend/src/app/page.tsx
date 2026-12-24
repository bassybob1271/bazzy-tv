"use client";
import { CategoryGrid } from "@/components/home/CategoryGrid";
import { LiveConcertsBar } from "@/components/home/LiveConcertsBar";
import { Fragment, useEffect, useState } from "react";
import Link from "next/link";
import { api, Title, HomeRails, SeriesSummary } from "@/lib/api";
import { TitleCard } from "@/components/ui/TitleCard";
import { PreviewSlider, Slide } from "@/components/home/PreviewSlider";

type Item = { kind: "title"; t: Title } | { kind: "series"; s: SeriesSummary };

/** Episodes of a show fold into one card for the show (Dragnet, not ten Dragnet episodes in a row). */
function fold(titles: Title[], shows: SeriesSummary[]): Item[] {
  const seen = new Set<string>();
  const out: Item[] = [];
  for (const t of titles) {
    const s = shows.find((x) => t.title === x.name || t.title.startsWith(`${x.name}:`));
    if (s) {
      if (!seen.has(s.show)) { seen.add(s.show); out.push({ kind: "series", s }); }
    } else out.push({ kind: "title", t });
  }
  return out;
}

function SeriesCard({ s }: { s: SeriesSummary }) {
  return (
    <Link href={`/series/${s.show}`} className="group block">
      <div className="relative aspect-[2/3] rounded overflow-hidden bg-[#111118] mb-2">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {s.poster_url ? <img src={s.poster_url} alt={s.name} className="w-full h-full object-cover transition-transform group-hover:scale-105" />
          : <div className="w-full h-full flex items-center justify-center text-4xl">📺</div>}
        {/* a stack of cards behind it: this is a whole show */}
        <span className="absolute inset-x-3 -top-0 h-1 rounded-b bg-[#D4A373]/70" />
        <span className="absolute top-2 left-2 text-[9px] font-bold uppercase px-1.5 py-0.5 rounded text-black bg-[#D4A373]">Series</span>
        <span className="absolute bottom-2 right-2 text-[10px] font-bold bg-black/75 text-white px-2 py-0.5 rounded-full">{s.episodes} episodes</span>
      </div>
      <p className="text-sm font-semibold leading-tight line-clamp-2">{s.name}</p>
      <p className="text-xs text-[#7A8095]">{s.years}{s.seasons > 1 ? ` · ${s.seasons} seasons` : ""}</p>
    </Link>
  );
}

/** A row of films: five across on a laptop, wrapping to the next line (no sideways scrolling). Two rows show
 *  at first; "Show all" opens the rest. */
function Rail({ id, label, titles, shows, more, empty }: { id?: string; label: string; titles: Title[]; shows: SeriesSummary[]; size?: "sm" | "md" | "lg"; more?: { href: string; label: string }; empty?: React.ReactNode }) {
  const [all, setAll] = useState(false);
  if (!titles || titles.length === 0) {
    if (!empty) return null;
    return (
      <section id={id} className="mb-12 scroll-mt-20">
        <h2 className="text-lg font-bold text-white px-6 md:px-16 mb-4">{label}</h2>
        <div className="mx-6 md:mx-16">{empty}</div>
      </section>
    );
  }
  const items = fold(titles, shows);
  const shown = all ? items : items.slice(0, 10);
  return (
    <section id={id} className="mb-12 scroll-mt-20">
      <div className="flex items-baseline justify-between gap-4 px-6 md:px-16 mb-4">
        <h2 className="text-lg font-bold text-white">{label}</h2>
        {more && (
          <Link href={more.href} className="text-sm font-semibold text-[#D4A373] hover:text-white transition-colors whitespace-nowrap">
            {more.label}
          </Link>
        )}
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-x-4 gap-y-6 px-6 md:px-16">
        {shown.map((it) => it.kind === "series"
          ? <SeriesCard key={`s-${it.s.show}`} s={it.s} />
          : <TitleCard key={it.t.id} title={it.t} size="fill" />)}
      </div>
      {items.length > 10 && (
        <div className="px-6 md:px-16 mt-4">
          <button onClick={() => setAll(!all)} className="text-sm font-semibold text-[#B9BDD0] hover:text-white">
            {all ? "Show less" : `Show all ${items.length}`}
          </button>
        </div>
      )}
    </section>
  );
}

/** Pane 1: advance poster for the newest release. Panes 2–5: editorial picks, then trending. */
function buildSlides(r: HomeRails): Slide[] {
  const slides: Slide[] = [];
  const seen = new Set<string>();
  const add = (t: Title | undefined, advance = false) => {
    if (!t || seen.has(t.id) || slides.length >= 5) return;
    seen.add(t.id);
    slides.push({ title: t, advance });
  };
  add(r.new_releases?.[0], true);
  [...(r.hero ?? []), ...(r.trending ?? []), ...(r.new_releases ?? [])].forEach((t) => add(t));
  return slides;
}

const LIVE_URL = (process.env.NEXT_PUBLIC_BAZZY_LIVE_URL || "https://live.bazzy.tv").replace(/\/$/, "");

/** Live Concerts leads the page, and stays there while it's still empty. */
const CONCERTS_EMPTY = (
  <div className="rounded-xl border border-dashed border-white/15 bg-[#111118] p-6 flex flex-wrap items-center gap-4">
    <p className="text-3xl">🎤</p>
    <div className="flex-1 min-w-[14rem]">
      <p className="font-semibold text-white">Recorded concerts from the Greenhouse and beyond are coming here.</p>
      <p className="text-sm text-[#B9BDD0]">Played a show? Right-click the video in BazzyBox and choose Publish… to put it in this row.</p>
    </div>
    <a href={LIVE_URL} className="px-5 py-2 rounded-full border border-[#E33B3B]/50 text-[#FF5A5A] text-sm font-bold hover:bg-[#E33B3B]/10">Watch live shows →</a>
  </div>
);

const ANIME_EMPTY = (
  <div className="rounded-xl border border-dashed border-white/15 bg-[#111118] p-6 flex items-center gap-4">
    <p className="text-3xl">🌸</p>
    <p className="font-semibold text-white">Anime is coming to Bazzy TV. Filmmakers can pick Anime when they upload.</p>
  </div>
);

const RAILS: { key: keyof HomeRails; label: string; size?: "sm" | "md" | "lg"; more?: { href: string; label: string }; empty?: React.ReactNode }[] = [
  { key: "live_concerts", label: "🎤 Live Concerts", empty: CONCERTS_EMPTY },
  { key: "new_releases", label: "⚡ New Releases", size: "lg" },
  { key: "documentary",  label: "📽️ Documentary" },
  { key: "crime",        label: "🔍 True Crime" },
  { key: "horror",       label: "👻 Horror" },
  { key: "comedy",       label: "😂 Comedy" },
  { key: "romance",      label: "💘 Romance" },
  { key: "classics",     label: "🎞️ Classics" },
  { key: "anime",        label: "🌸 Anime", empty: ANIME_EMPTY },
  { key: "vintage_tv",   label: "📺 Vintage TV Series", more: { href: "/series", label: "Browse by show →" } },
];

export default function HomePage() {
  const [rails, setRails] = useState<HomeRails | null>(null);
  const [loading, setLoading] = useState(true);
  const [shows, setShows] = useState<SeriesSummary[]>([]);

  useEffect(() => {
    api.series.list().then(setShows).catch(() => {});
    api.titles.homeRails()
      .then(setRails)
      .catch((e) => console.error("Failed to load home rails", e))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <div className="text-5xl mb-4 animate-pulse">◈</div>
          <p className="text-[#7A7F96]">Loading…</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen">
      {/* Preview slider: 5 panes, rotates every 5 s */}
      {rails && <PreviewSlider slides={buildSlides(rails)} />}

      {/* Under the midline: ten category boxes */}
      {rails && <CategoryGrid rails={rails} />}

      {/* Rails */}
      {rails && (
        <div className="mt-8">
          {RAILS.map(({ key, label, size, more, empty }) => (
            <Fragment key={key}>
              <Rail id={`rail-${key}`} label={label} titles={rails[key] ?? []} size={size} more={more} empty={empty} shows={shows} />
              {/* Below the fold, after New Releases: what's on (and recently on) Bazzy Live */}
              {key === "new_releases" && <LiveConcertsBar />}
            </Fragment>
          ))}
        </div>
      )}

      {/* Empty state */}
      {!rails && (
        <div className="text-center py-24 px-6">
          <p className="text-6xl mb-6">🎬</p>
          <h2 className="text-2xl font-bold mb-3">No titles yet</h2>
          <p className="text-[#B9BDD0] mb-8">Be the first filmmaker to upload your work.</p>
          <Link href="/auth/register?role=filmmaker" className="px-8 py-3 bg-[#FF8A3D] text-[#07070A] font-bold rounded-full hover:bg-[#FFA463] transition-colors">
            Upload Your Film
          </Link>
        </div>
      )}

      {/* Co-op pitch banner */}
      <section className="mx-6 md:mx-16 mb-16 mt-6 rounded-2xl overflow-hidden bg-gradient-to-r from-[#FF8A3D]/15 via-[#16161F] to-[#9B72CF]/15 border border-white/8 p-10">
        <div className="max-w-2xl">
          <h2 className="text-2xl font-black mb-3">80% after fees goes to filmmakers. Always.</h2>
          <p className="text-[#B9BDD0] mb-6">
            Bazzy TV is a cooperative platform. Every credit you spend flows directly to the people who made what you're watching.
            No ads. No algorithms built to addict. Just great cinema.
          </p>
          <div className="flex flex-wrap gap-4">
            <Link href="/auth/register" className="px-6 py-2.5 bg-[#FF8A3D] text-[#07070A] font-bold rounded-full hover:bg-[#FFA463] transition-colors text-sm">
              Start Watching — $10 for 1,000 credits
            </Link>
            <Link href="/auth/register?role=filmmaker" className="px-6 py-2.5 border border-[#FF8A3D]/40 text-[#FF8A3D] font-semibold rounded-full hover:bg-[#FF8A3D]/10 transition-colors text-sm">
              I'm a Filmmaker →
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
