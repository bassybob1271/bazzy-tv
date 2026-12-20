"use client";
import { useState, useEffect, Suspense } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { api, Title } from "@/lib/api";
import { TitleCard } from "@/components/ui/TitleCard";

const MOODS = [
  { label: "Something uplifting", emoji: "☀️", q: "uplifting hopeful feel-good" },
  { label: "Edge of my seat", emoji: "⚡", q: "thriller suspense edge of seat" },
  { label: "Cry it out", emoji: "🥹", q: "emotional moving tearjerker" },
  { label: "Late night chills", emoji: "👻", q: "scary late night horror" },
  { label: "True crime binge", emoji: "🔍", q: "true crime documentary investigation" },
  { label: "Love story", emoji: "💕", q: "romance love story heartwarming" },
  { label: "Short film", emoji: "⏱️", q: "short film under 30 minutes" },
  { label: "Long epic", emoji: "🎭", q: "epic long film drama" },
];

const CATEGORIES = [
  { slug: "documentary", label: "Documentary", emoji: "📽️", color: "#FF8A3D" },
  { slug: "romance", label: "Romance", emoji: "💕", color: "#E8629A" },
  { slug: "crime", label: "Crime", emoji: "🔍", color: "#E05252" },
  { slug: "horror", label: "Horror", emoji: "👻", color: "#9B72CF" },
  { slug: "new_releases", label: "New Releases", emoji: "⚡", color: "#F5C842" },
  { slug: "concerts", label: "Live Concerts", emoji: "🎤", color: "#E33B3B" },
  { slug: "vintage_tv", label: "Vintage TV Series", emoji: "📺", color: "#D4A373" },
  { slug: "classics", label: "Classics", emoji: "🎞️", color: "#C9A227" },
  { slug: "anime", label: "Anime", emoji: "🌸", color: "#FF5FA2" },
];

function DiscoverContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const [query, setQuery] = useState(searchParams.get("q") ?? "");
  const [results, setResults] = useState<Title[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);

  // Auto-run if URL has query
  useEffect(() => {
    const q = searchParams.get("q");
    const cat = searchParams.get("category");
    if (cat) {
      browseCategory(cat);
    } else if (q) {
      setQuery(q);
      runSearch(q);
    }
  }, [searchParams.get("category"), searchParams.get("q")]);

  async function runSearch(q: string) {
    if (!q.trim()) return;
    setLoading(true);
    setHasSearched(true);
    setActiveCategory(null);
    try {
      const res = await api.titles.discover({ mood: q, limit: 24 });
      setResults(res);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }

  async function browseCategory(cat: string) {
    setLoading(true);
    setActiveCategory(cat);
    setHasSearched(true);
    setQuery("");
    try {
      const res = await api.titles.discover({ category: cat, limit: 24 });
      setResults(res);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    router.replace(`/discover?q=${encodeURIComponent(query)}`);
    runSearch(query);
  };

  return (
    <div className="max-w-[1440px] mx-auto px-6 md:px-16 py-10 fade-up">
      <h1 className="text-3xl font-black mb-2">Discover</h1>
      <p className="text-[#B9BDD0] mb-8">Describe a mood, feeling, or genre — or browse by category.</p>

      {/* Search bar */}
      <form onSubmit={handleSubmit} className="relative mb-8 max-w-2xl">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={'e.g. "something scary for tonight" or "uplifting documentary"'}
          className="w-full bg-[#111118] border border-white/10 rounded-2xl px-6 py-4 pr-32 text-white placeholder-[#7A7F96]
                     focus:outline-none focus:border-[#FF8A3D] text-base"
        />
        <button
          type="submit"
          className="absolute right-3 top-1/2 -translate-y-1/2 px-5 py-2 bg-[#FF8A3D] text-[#07070A] rounded-xl font-semibold text-sm hover:bg-[#FFA463] transition-colors"
        >
          Search
        </button>
      </form>

      {/* Mood chips */}
      <section className="mb-10">
        <h2 className="text-sm font-semibold text-[#7A7F96] uppercase tracking-wider mb-4">Quick moods</h2>
        <div className="flex flex-wrap gap-3">
          {MOODS.map((m) => (
            <button
              key={m.q}
              onClick={() => { setQuery(m.q); runSearch(m.q); }}
              className="flex items-center gap-2 px-4 py-2 rounded-full bg-[#16161F] border border-white/8
                         text-sm text-[#B9BDD0] hover:border-[#FF8A3D]/60 hover:text-white transition-all"
            >
              <span>{m.emoji}</span>
              <span>{m.label}</span>
            </button>
          ))}
        </div>
      </section>

      {/* Category filters */}
      <section className="mb-10">
        <h2 className="text-sm font-semibold text-[#7A7F96] uppercase tracking-wider mb-4">Browse by category</h2>
        <div className="flex flex-wrap gap-3">
          {CATEGORIES.map((c) => (
            <button
              key={c.slug}
              onClick={() => browseCategory(c.slug)}
              className="flex items-center gap-2 px-5 py-2.5 rounded-full border text-sm font-semibold transition-all"
              style={{
                borderColor: activeCategory === c.slug ? c.color : "rgba(255,255,255,0.08)",
                background: activeCategory === c.slug ? `${c.color}22` : "transparent",
                color: activeCategory === c.slug ? c.color : "#B9BDD0",
              }}
            >
              <span>{c.emoji}</span>
              <span>{c.label}</span>
            </button>
          ))}
        </div>
      </section>

      {/* Results */}
      {loading && (
        <div className="flex items-center justify-center py-20">
          <div className="text-4xl animate-pulse">◈</div>
        </div>
      )}

      {!loading && hasSearched && results.length === 0 && (
        <div className="text-center py-16">
          <p className="text-4xl mb-4">🎬</p>
          <p className="text-[#B9BDD0]">No titles found. Try a different mood or category.</p>
        </div>
      )}

      {!loading && activeCategory === "vintage_tv" && (
        <a href="/series"
           className="flex flex-wrap items-center justify-between gap-3 mb-8 px-6 py-4 rounded-2xl border border-[#D4A373]/40
                      bg-[#D4A373]/10 hover:bg-[#D4A373]/20 transition-colors">
          <span className="text-white font-semibold">📺 Watch in order: browse each show by season and episode</span>
          <span className="text-[#D4A373] font-semibold text-sm">Browse by show →</span>
        </a>
      )}

      {!loading && results.length > 0 && (
        <>
          <p className="text-sm text-[#7A7F96] mb-6">{results.length} titles found</p>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-5">
            {results.map((t) => (
              <TitleCard key={t.id} title={t} size="md" />
            ))}
          </div>
        </>
      )}

      {!hasSearched && (
        <div className="text-center py-20 text-[#7A7F96]">
          <p className="text-5xl mb-4">🎭</p>
          <p>Start by typing a mood or picking a category above.</p>
        </div>
      )}
    </div>
  );
}

export default function DiscoverPage() {
  return (
    <Suspense>
      <DiscoverContent />
    </Suspense>
  );
}
