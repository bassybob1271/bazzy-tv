"use client";
import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { api, Title } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { VideoPlayer } from "@/components/player/VideoPlayer";
import { Preroll } from "@/components/player/Preroll";
import { TitleCard } from "@/components/ui/TitleCard";
import { TrackList } from "@/components/ui/TrackList";

const CAT_COLORS: Record<string, string> = {
  documentary: "#FF8A3D",
  romance: "#E8629A",
  crime: "#E05252",
  horror: "#9B72CF",
  new_releases: "#F5C842",
  concerts: "#E33B3B",
  comedy: "#3DCC7E",
  vintage_tv: "#D4A373",
  classics: "#C9A227",
};

function StarRating({ value, onRate }: { value: number; onRate: (v: number) => void }) {
  const [hover, setHover] = useState(0);
  return (
    <div className="flex gap-1">
      {[1, 2, 3, 4, 5].map((s) => (
        <button
          key={s}
          onMouseEnter={() => setHover(s)}
          onMouseLeave={() => setHover(0)}
          onClick={() => onRate(s)}
          className="text-xl transition-transform hover:scale-125"
          style={{ color: s <= (hover || value) ? "#F5C842" : "#24242F" }}
        >
          ★
        </button>
      ))}
    </div>
  );
}

export default function WatchPage() {
  const { slug } = useParams<{ slug: string }>();
  const router = useRouter();
  const { isAuthenticated, wallet, fetchWallet } = useStore();
  // Normalize balance — backend returns credit_balance, store may expose either
  const creditBalance = (wallet as any)?.credit_balance ?? (wallet as any)?.balance ?? 0;

  const [title, setTitle] = useState<Title | null>(null);
  // A show cut up by song: `title` is the show (its price and ticket); `song` is what plays.
  const [tracks, setTracks] = useState<Title[]>([]);
  const [song, setSong] = useState<Title | null>(null);
  const [related, setRelated] = useState<Title[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [hasAccess, setHasAccess] = useState(false);
  const [userRating, setUserRating] = useState(0);
  const [inWatchlist, setInWatchlist] = useState(false);
  const [purchasing, setPurchasing] = useState(false);
  const [showPlayer, setShowPlayer] = useState(false);
  const [highlightRent, setHighlightRent] = useState(false);

  // The player opens at the top of the page; on phones the Play button is
  // further down, so bring the player into view.
  useEffect(() => {
    if (showPlayer) window.scrollTo({ top: 0, behavior: "smooth" });
  }, [showPlayer]);

  // Signed in: check whether this viewer already rented or bought the title.
  // Runs again once a saved sign-in is restored after page load.
  const titleId = title?.id;
  const titleIsFree = title?.is_free;
  useEffect(() => {
    if (!titleId || titleIsFree || !isAuthenticated) return;
    let cancelled = false;
    api.titles.access(titleId)
      .then((a) => { if (!cancelled && a.has_access) setHasAccess(true); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [titleId, titleIsFree, isAuthenticated]);

  // Arriving from the home slider (/watch/<slug>#rent): bring the Rent button into view
  useEffect(() => {
    if (loading || !title || window.location.hash !== "#rent") return;
    document.getElementById("rent")?.scrollIntoView({ behavior: "smooth", block: "center" });
    setHighlightRent(true);
    const t = setTimeout(() => setHighlightRent(false), 2500);
    return () => clearTimeout(t);
  }, [loading, title]);

  useEffect(() => {
    async function load() {
      try {
        let raw = await api.titles.detail(slug);
        const showId = raw.collection_id ?? (raw.track_count ? raw.id : null);
        if (showId) {
          const c = await api.titles.collection(showId);
          setTracks(c.tracks);
          setSong(c.tracks.find((x) => x.id === raw.id) ?? c.tracks[0] ?? null);
          raw = c.show;
        }
        // Normalize hls_manifest_url → hls_master_url so VideoPlayer finds it
        const t = { ...raw, hls_master_url: raw.hls_master_url ?? raw.hls_manifest_url };
        setTitle(t);
        setHasAccess(t.is_free || !!t.has_access);
        // Load related
        const r = await api.titles.discover({ category: t.category, limit: 8 });
        setRelated(r.filter((x) => x.id !== t.id));
      } catch (e: any) {
        setError(e.message ?? "Title not found");
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [slug]);

  function playSong(s: Title) {
    setSong(s);
    window.history.replaceState(null, "", `/watch/${s.slug}`);
    if (hasAccess || s.is_free) {
      if (!isAuthenticated) { router.push("/auth/login"); return; }
      setShowPlayer(true);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else {
      setShowPlayer(false);
      document.getElementById("rent")?.scrollIntoView({ behavior: "smooth", block: "center" });
      setHighlightRent(true);
      setTimeout(() => setHighlightRent(false), 2500);
    }
  }

  async function handleRent() {
    if (!isAuthenticated) { router.push("/auth/login"); return; }
    if (!title) return;
    setPurchasing(true);
    try {
      await api.titles.rent(title.id);
      setHasAccess(true);
      await fetchWallet();
    } catch (e: any) {
      alert(e.message ?? "Purchase failed");
    } finally {
      setPurchasing(false);
    }
  }

  async function handleBuy() {
    if (!isAuthenticated) { router.push("/auth/login"); return; }
    if (!title) return;
    setPurchasing(true);
    try {
      await api.titles.buy(title.id);
      setHasAccess(true);
      await fetchWallet();
    } catch (e: any) {
      alert(e.message ?? "Purchase failed");
    } finally {
      setPurchasing(false);
    }
  }

  async function handleVote(v: number) {
    if (!isAuthenticated || !title) return;
    setUserRating(v);
    await api.titles.vote(title.id, v);
  }

  async function handleWatchlist() {
    if (!isAuthenticated || !title) return;
    setInWatchlist(!inWatchlist);
    await api.titles.watchlist(title.id);
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-[80vh]">
        <div className="text-5xl animate-pulse">◈</div>
      </div>
    );
  }

  if (error || !title) {
    return (
      <div className="text-center py-24 px-6">
        <p className="text-5xl mb-4">🎬</p>
        <h2 className="text-xl font-bold mb-2">Title not found</h2>
        <button onClick={() => router.back()} className="text-[#FF8A3D] hover:underline">← Go back</button>
      </div>
    );
  }

  const accent = CAT_COLORS[title.category] ?? "#FF8A3D";
  const playing = song ?? title;
  const playUrl = song ? song.hls_manifest_url : title.hls_master_url;
  const songOpen = hasAccess || !!song?.is_free;   // a paid show's first song can be free
  const start = () => (song ? playSong(songOpen ? song : tracks[0]) : setShowPlayer(true));
  const canAffordRent = creditBalance >= title.rent_credits;
  const canAffordBuy = creditBalance >= title.buy_credits;

  return (
    <div className="max-w-[1440px] mx-auto fade-up">
      {/* Hero backdrop */}
      {!showPlayer && (
        <div className="relative h-[55vh] min-h-[400px] overflow-hidden">
          {title.backdrop_url ? (
            <img src={title.backdrop_url} alt="" className="w-full h-full object-cover" />
          ) : tracks.length > 0 && title.poster_url ? (
            <img src={title.poster_url} alt="" className="w-full h-full object-cover blur-xl scale-110 opacity-70" />
          ) : (
            <div className="w-full h-full" style={{ background: `linear-gradient(135deg, ${accent}22, #07070A)` }} />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-[#07070A] via-black/40 to-transparent" />
          <div className="absolute inset-0 bg-gradient-to-r from-black/60 to-transparent" />

          {/* Play button overlay */}
          {songOpen && (
            <div className="absolute inset-0 flex items-center justify-center">
              <button
                onClick={start}
                className="w-20 h-20 rounded-full bg-white/20 backdrop-blur-md hover:bg-white/30 transition-all
                           flex items-center justify-center text-4xl border-2 border-white/40 hover:scale-110"
              >
                ▶
              </button>
            </div>
          )}
        </div>
      )}

      {/* Player */}
      {showPlayer && playUrl && (
        <div className="bg-black">
          <Preroll>
          <VideoPlayer
            // VideoPlayer reads hls_manifest_url; pass the normalized URL through it
            title={{ ...playing, hls_manifest_url: playUrl }}
            onComplete={() => setShowPlayer(false)}
            // Autoplay: swap in the next title without leaving the page, so full screen and
            // the player stay put; the address bar follows along for sharing and refresh.
            onAdvance={(next) => {
              if (next.collection_id && next.collection_id === title.id) {
                setSong(next);
                window.history.replaceState(null, "", `/watch/${next.slug}`);
                return;
              }
              setTracks([]);
              setSong(null);
              setTitle({ ...next, hls_master_url: (next as any).hls_master_url ?? next.hls_manifest_url });
              setHasAccess(true);
              window.history.replaceState(null, "", `/watch/${next.slug}`);
            }}
          />
          </Preroll>
        </div>
      )}

      {/* Detail section: overlaps the hero, but must not cover the player */}
      <div className={`px-6 md:px-16 relative z-10 pb-10 ${showPlayer ? "mt-6" : "-mt-20"}`}>
        <div className="flex gap-8 items-start">
          {/* Poster */}
          {title.poster_url && (
            <div className="hidden md:block w-40 flex-shrink-0 rounded-lg overflow-hidden shadow-2xl border border-white/10">
              <img src={title.poster_url} alt={title.title} className="w-full" />
            </div>
          )}

          {/* Info */}
          <div className="flex-1 min-w-0">
            {/* Category + meta */}
            <div className="flex items-center gap-3 mb-3">
              <span className="text-xs font-bold uppercase px-2 py-1 rounded" style={{ background: `${accent}33`, color: accent }}>
                {title.category.replace("_", " ")}
              </span>
              {title.year && <span className="text-[#7A7F96] text-sm">{title.year}</span>}
              {title.runtime_minutes && <span className="text-[#7A7F96] text-sm">{title.runtime_minutes} min</span>}
              {tracks.length > 0 && <span className="text-[#7A7F96] text-sm">{tracks.length} songs</span>}
              {title.is_free && <span className="text-xs font-bold bg-[#3DCC7E] text-black px-2 py-0.5 rounded">FREE</span>}
            </div>

            <h1 title={title.title} className={`font-black mb-4 leading-tight whitespace-nowrap overflow-hidden text-ellipsis ${title.title.length > 26 ? "text-2xl md:text-4xl" : "text-3xl md:text-5xl"}`}>{title.title}</h1>

            {tracks.length > 0 && (title.performer_name || title.venue || title.starts_at) && (
              <p className="text-sm text-[#B9BDD0] mb-4">
                {[title.performer_name, title.venue, title.starts_at && new Date(title.starts_at).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })].filter(Boolean).join(" · ")}
              </p>
            )}

            {title.synopsis && (
              <p className="text-[#B9BDD0] leading-relaxed mb-6 max-w-2xl">{title.synopsis}</p>
            )}

            {/* Filmmaker */}
            {(title as any).filmmaker_name && (
              <p className="text-sm text-[#7A7F96] mb-6">
                Directed by <span className="text-white">{(title as any).filmmaker_name}</span>
              </p>
            )}

            {/* Action row */}
            <div
              id="rent"
              className={`flex flex-wrap items-center gap-4 mb-8 scroll-mt-24 rounded-2xl transition-shadow duration-500
                ${highlightRent ? "ring-2 ring-[#FF8A3D] ring-offset-8 ring-offset-[#07070A]" : ""}`}
            >
              {hasAccess ? (
                <button
                  onClick={start}
                  className="px-8 py-3 bg-white text-black font-bold rounded-full hover:bg-[#E0E0E0] transition-colors"
                >
                  ▶ Play
                </button>
              ) : (
                <>
                  {!isAuthenticated ? (
                    <button
                      onClick={() => router.push("/auth/login")}
                      className="px-8 py-3 bg-[#FF8A3D] text-[#07070A] font-bold rounded-full hover:bg-[#FFA463] transition-colors"
                    >
                      Sign in to watch
                    </button>
                  ) : (
                    <>
                      <button
                        onClick={handleRent}
                        disabled={purchasing || !canAffordRent}
                        className={`flex items-center gap-2 px-6 py-3 rounded-full font-semibold text-sm transition-all
                          ${canAffordRent ? "bg-[#FF8A3D] text-[#07070A] hover:bg-[#FFA463]" : "bg-white/10 text-[#7A7F96] cursor-not-allowed"}`}
                      >
                        <span>{tracks.length > 0 ? "Rent the show" : "Rent"}</span>
                        <span className="font-mono">◈ {title.rent_credits}</span>
                      </button>
                      <button
                        onClick={handleBuy}
                        disabled={purchasing || !canAffordBuy}
                        className={`flex items-center gap-2 px-6 py-3 rounded-full font-semibold text-sm border transition-all
                          ${canAffordBuy ? "border-[#F5C842]/50 text-[#F5C842] hover:bg-[#F5C842]/10" : "border-white/10 text-[#7A7F96] cursor-not-allowed"}`}
                      >
                        <span>{tracks.length > 0 ? "Buy the show" : "Buy"}</span>
                        <span className="font-mono">◈ {title.buy_credits}</span>
                      </button>
                      {!canAffordRent && (
                        <button
                          onClick={() => router.push("/wallet")}
                          className="text-sm text-[#FF8A3D] hover:underline"
                        >
                          + Add credits
                        </button>
                      )}
                    </>
                  )}
                </>
              )}

              {/* Watchlist */}
              <button
                onClick={handleWatchlist}
                className={`flex items-center gap-1.5 px-4 py-3 rounded-full text-sm border transition-all
                  ${inWatchlist ? "border-[#3DCC7E]/50 text-[#3DCC7E] bg-[#3DCC7E]/10" : "border-white/10 text-[#B9BDD0] hover:border-white/30"}`}
              >
                {inWatchlist ? "✓ Saved" : "+ Watchlist"}
              </button>
            </div>

            {/* Rating */}
            {isAuthenticated && (
              <div className="flex items-center gap-3 mb-2">
                <span className="text-sm text-[#7A7F96]">Rate this:</span>
                <StarRating value={userRating} onRate={handleVote} />
              </div>
            )}

            {/* Algo stats */}
            <div className="flex gap-6 mt-6 text-sm text-[#7A7F96]">
              <span>Completion {Math.round(title.completion_rate * 100)}%</span>
              <span>Fan Score {Math.round(title.fan_vote_score * 100)}%</span>
            </div>
          </div>
        </div>
      </div>

      <TrackList tracks={tracks} current={showPlayer ? song?.id : null} accent={accent} hasAccess={hasAccess} onPlay={playSong} />

      {/* Related */}
      {related.length > 0 && (
        <section className="px-6 md:px-16 pb-16">
          <h2 className="text-lg font-bold text-white mb-5">More like this</h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
            {related.map((t) => (
              <TitleCard key={t.id} title={t} size="sm" />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
