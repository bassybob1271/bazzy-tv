"use client";
import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { api, Title } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { ReplayPlayer } from "@/components/player/ReplayPlayer";
import { Preroll } from "@/components/player/Preroll";
import { TitleCard } from "@/components/ui/TitleCard";
import { TrackList } from "@/components/ui/TrackList";
import { ShareButton } from "@/components/ui/ShareButton";
import { LivePlayer } from "@/components/player/LivePlayer";
import { BarsCard } from "@/components/player/BarsCard";
import { useRolls } from "@/components/player/useRolls";
import { CAT_COLORS, LIVE_RED, categoryLabel, countdown, hasReplay, isNoShow, isOnAir, isPublished, isReplay, isUpcoming, longDate, showTime } from "@/lib/live";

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

function MoreShows({ heading, shows, onRemoved }: { heading: string; shows: Title[]; onRemoved?: (id: string) => void }) {
  if (shows.length === 0) return null;
  return (
    <section className="px-6 md:px-16 pb-12">
      <h2 className="text-lg font-bold text-white mb-5">{heading}</h2>
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
        {shows.map((t) => (
          <TitleCard key={t.id} title={t} size="sm" onRemoved={onRemoved} />
        ))}
      </div>
    </section>
  );
}

export default function WatchPage() {
  const { slug } = useParams<{ slug: string }>();
  const router = useRouter();
  const { isAuthenticated, wallet, fetchWallet, role } = useStore();
  // Normalize balance — backend returns credit_balance, store may expose either
  const creditBalance = (wallet as any)?.credit_balance ?? (wallet as any)?.balance ?? 0;

  const [title, setTitle] = useState<Title | null>(null);
  // A show cut up by song: `title` is the show (its price and ticket); `song` is what plays.
  const [tracks, setTracks] = useState<Title[]>([]);
  const [song, setSong] = useState<Title | null>(null);
  const [upNext, setUpNext] = useState<Title[]>([]);
  const [replays, setReplays] = useState<Title[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [hasAccess, setHasAccess] = useState(false);
  const [userRating, setUserRating] = useState(0);
  const [inWatchlist, setInWatchlist] = useState(false);
  const [purchasing, setPurchasing] = useState(false);
  const [showPlayer, setShowPlayer] = useState(false);
  const rolls = useRolls();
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
        // More shows like this one: what's coming (on air first, then soonest) and replays to watch now
        const [shows, ended] = await Promise.all([
          api.titles.discover({ category: t.category, limit: 100 }),
          api.titles.discover({ category: t.category, previous: true, limit: 24 }),
        ]);
        const start = (x: Title) => (isOnAir(x) ? 0 : x.starts_at ? new Date(x.starts_at).getTime() : Infinity);
        setUpNext(shows
          .filter((x) => x.id !== t.id && !isReplay(x) && !isNoShow(x))
          .sort((a, b) => start(a) - start(b)).slice(0, 6));
        setReplays(ended.filter((x) => x.id !== t.id && hasReplay(x)).slice(0, 6));
      } catch (e: any) {
        setError(e.message ?? "Title not found");
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [slug]);

  // Before and during the show, keep live_state fresh so the page flips to
  // the player when the ATEM goes live and to the replay when it ends.
  // After it ends, keep checking until the replay (made from the recording) is ready.
  const liveState = title?.live_state;
  const replayPending = liveState === "ended" && !title?.hls_master_url && title?.replay_state !== "none" && title?.replay_state !== "failed";
  useEffect(() => {
    if (!slug || !liveState || (liveState === "ended" && !replayPending)) return;
    const t = setInterval(() => {
      api.titles.detail(slug)
        .then((fresh) => setTitle((cur) => cur && { ...cur, ...fresh, hls_master_url: fresh.hls_manifest_url ?? cur.hls_master_url }))
        .catch(() => {});
    }, 20_000);
    return () => clearInterval(t);
  }, [slug, liveState, replayPending]);

  // Arriving from the home page's "now live" box or a replay card (?play=1): open the player
  const autoPlay = !!title && ((hasAccess && (title.live_state === "on_air" || hasReplay(title)))
    || (!isAuthenticated && title.live_state === "on_air"));
  useEffect(() => {
    if (!autoPlay || new URLSearchParams(window.location.search).get("play") !== "1") return;
    setShowPlayer(true);
    window.history.replaceState(null, "", window.location.pathname);
  }, [autoPlay]);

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
  /** After a song: the next one, if this viewer can play it. */
  function songOver() {
    const next = song && tracks[tracks.findIndex((x) => x.id === song.id) + 1];
    if (next && (hasAccess || next.is_free)) playSong(next);
    else setShowPlayer(false);
  }

  async function handleRent() {
    if (!isAuthenticated) { router.push("/auth/login"); return; }
    if (!title) return;
    setPurchasing(true);
    try {
      // On air: join for the lower in-progress price; otherwise a full ticket
      if (title.live_state === "on_air") await api.live.join(title.id);
      else await api.titles.rent(title.id);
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
        <h2 className="text-xl font-bold mb-2">Livestream not found</h2>
        <button onClick={() => router.back()} className="text-[#3DCC7E] hover:underline">← Go back</button>
      </div>
    );
  }

  const accent = CAT_COLORS[title.category] ?? "#3DCC7E";
  const onAir = isOnAir(title);
  const upcoming = isUpcoming(title);
  const replay = isReplay(title);
  // Upcoming: a ticket is confirmed but there's nothing to play yet
  // Visitors who aren't signed in can open a show that's on air: the player gives them the free taster
  const songOpen = !!song && (hasAccess || song.is_free);   // a paid show's first song can be free
  const start = () => (song ? playSong(songOpen ? song : tracks[0]) : setShowPlayer(true));
  const canPlay = songOpen || (hasAccess && (onAir || (replay && !!title.hls_master_url))) || (!isAuthenticated && onAir);
  // While on air, joining costs join_credits (100) instead of the full ticket
  const ticketPrice = title.live_state === "on_air" ? (title.join_credits ?? title.rent_credits) : title.rent_credits;
  const canAffordRent = creditBalance >= ticketPrice;
  const canAffordBuy = creditBalance >= title.buy_credits;

  return (
    <div className="max-w-[1440px] mx-auto fade-up">
      {/* Pre-roll running before the stream starts: the bars and countdown in place of the poster */}
      {!showPlayer && !onAir && title && rolls.some((r) => r.id === title.id) && (() => {
        const r = rolls.find((x) => x.id === title.id)!;
        return (
          <div className="bg-black">
            <div className="relative aspect-video mx-auto w-full max-w-[calc((100svh-5rem)*16/9)] [container-type:inline-size]">
              <BarsCard message={r.message} countTo={r.starts_at} />
            </div>
          </div>
        );
      })()}

      {/* Hero backdrop */}
      {!showPlayer && !(!onAir && title && rolls.some((r) => r.id === title.id)) && (
        <div className="relative h-[55vh] min-h-[400px] overflow-hidden">
          {title.backdrop_url ? (
            <img src={title.backdrop_url} alt="" className="w-full h-full object-cover" />
          ) : title.poster_url ? (
            <img src={title.poster_url} alt="" className="w-full h-full object-cover object-[center_30%] blur-xl scale-110 opacity-70" />
          ) : (
            <div className="w-full h-full" style={{ background: `linear-gradient(135deg, ${accent}22, #07070A)` }} />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-[#07070A] via-black/40 to-transparent" />
          <div className="absolute inset-0 bg-gradient-to-r from-black/60 to-transparent" />

          {/* Play button overlay */}
          {canPlay && (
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

      {/* Live player (ATEM feed) */}
      {showPlayer && onAir && (
        <div className="bg-black">
          {/* the whole picture fits in the window, logos and controls included */}
          <div className="mx-auto w-full max-w-[calc((100svh-5rem)*16/9)]"><Preroll><LivePlayer title={title} onEnded={() => setShowPlayer(false)} /></Preroll></div>
        </div>
      )}

      {/* Replay player */}
      {showPlayer && !onAir && (song || title.hls_master_url) && (
        <div className="bg-black">
          <div className="mx-auto w-full max-w-[calc((100svh-5rem)*16/9)]"><Preroll>
            <ReplayPlayer title={song ?? title} onComplete={song ? songOver : () => setShowPlayer(false)} />
          </Preroll></div>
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
                {categoryLabel(title.category)}
              </span>
              {onAir && (
                <span className="flex items-center gap-1.5 text-xs font-black text-white px-2 py-1 rounded" style={{ background: LIVE_RED }}>
                  <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" /> LIVE NOW
                </span>
              )}
              {upcoming && <span className="text-xs font-bold uppercase text-[#E33B3B]">Upcoming · {countdown(title.starts_at)}</span>}
              {replay && <span className="text-xs font-bold uppercase text-[#7A7F96]">Replay</span>}
              {title.runtime_minutes && <span className="text-[#7A7F96] text-sm">{title.runtime_minutes} min</span>}
              {tracks.length > 0 && <span className="text-[#7A7F96] text-sm">{tracks.length} songs</span>}
              {title.is_free && <span className="text-xs font-bold bg-[#3DCC7E] text-black px-2 py-0.5 rounded">FREE</span>}
            </div>

            <h1 className="text-3xl md:text-5xl font-black mb-4 leading-tight">{title.title}</h1>

            {title.synopsis && (
              <p className="text-[#B9BDD0] leading-relaxed mb-6 max-w-2xl">{title.synopsis}</p>
            )}

            {/* Who, when, where */}
            <div className="text-sm text-[#B9BDD0] mb-6 space-y-1">
              {title.performer_name && <p className="text-white text-lg font-semibold">{title.performer_name}</p>}
              {title.starts_at && <p>{isPublished(title) ? longDate(title.starts_at) : `${replay ? "Streamed " : ""}${showTime(title.starts_at)}`}</p>}
              {title.venue && <p className="text-[#7A7F96]">{title.venue}</p>}
            </div>

            {/* Action row */}
            <div
              id="rent"
              className={`flex flex-wrap items-center gap-4 mb-8 scroll-mt-24 rounded-2xl transition-shadow duration-500
                ${highlightRent ? "ring-2 ring-[#E33B3B] ring-offset-8 ring-offset-[#07070A]" : ""}`}
            >
              {hasAccess ? (
                canPlay ? (
                  <button
                    onClick={start}
                    className="px-8 py-3 bg-white text-black font-bold rounded-full hover:bg-[#E0E0E0] transition-colors"
                  >
                    {onAir ? "● Watch live" : song ? "▶ Play the show" : "▶ Play replay"}
                  </button>
                ) : replay ? (
                  <div className="px-6 py-3 rounded-full bg-white/5 border border-white/15 text-[#B9BDD0] font-semibold text-sm">
                    {replayPending ? "⏳ The replay is being made — it plays here in a few minutes"
                      : "This show's replay isn't available"}
                  </div>
                ) : (
                  <div className="px-6 py-3 rounded-full bg-[#3DCC7E]/15 border border-[#3DCC7E]/40 text-[#3DCC7E] font-semibold text-sm">
                    ✓ {title.is_free ? "You're on the list" : "Ticket confirmed"} — the stream opens here {countdown(title.starts_at)}
                  </div>
                )
              ) : (
                <>
                  {!isAuthenticated ? (
                    <button
                      onClick={() => router.push("/auth/login")}
                      className="px-8 py-3 bg-[#E33B3B] text-white font-bold rounded-full hover:bg-[#F25555] transition-colors"
                    >
                      Sign in for tickets
                    </button>
                  ) : (
                    <>
                      <button
                        onClick={handleRent}
                        disabled={purchasing || !canAffordRent}
                        className={`flex items-center gap-2 px-6 py-3 rounded-full font-semibold text-sm transition-all
                          ${canAffordRent ? "bg-[#E33B3B] text-white hover:bg-[#F25555]" : "bg-white/10 text-[#7A7F96] cursor-not-allowed"}`}
                      >
                        <span>{tracks.length > 0 ? "Rent the show" : replay ? "Rent replay" : onAir ? "Join now" : "Get ticket"}</span>
                        <span className="font-mono">◈ {ticketPrice}</span>
                      </button>
                      {replay && (
                        <button
                          onClick={handleBuy}
                          disabled={purchasing || !canAffordBuy}
                          className={`flex items-center gap-2 px-6 py-3 rounded-full font-semibold text-sm border transition-all
                            ${canAffordBuy ? "border-[#F5C842]/50 text-[#F5C842] hover:bg-[#F5C842]/10" : "border-white/10 text-[#7A7F96] cursor-not-allowed"}`}
                        >
                          <span>{tracks.length > 0 ? "Buy the show" : "Buy replay"}</span>
                          <span className="font-mono">◈ {title.buy_credits}</span>
                        </button>
                      )}
                      {!canAffordRent && (
                        <button
                          onClick={() => router.push("/wallet")}
                          className="text-sm text-[#3DCC7E] hover:underline"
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
              <ShareButton slug={title.slug} title={title.title}
                className="px-4 py-3 rounded-full text-sm border border-white/10 text-[#B9BDD0] hover:border-white/30 transition-all" />
            </div>

            {/* Admin: keep Previous Shows clean */}
            {role === "admin" && replay && (
              <div className="flex flex-wrap items-center gap-3 mb-6 text-sm">
                <span className="text-[#7A7F96] text-xs uppercase font-bold">Admin</span>
                {!isPublished(title) && (title.replay_state === "failed" || title.replay_state === "none" || title.hls_master_url) && (
                  <button
                    onClick={async () => {
                      if (title.hls_master_url && !window.confirm("Make this replay again from the recording?")) return;
                      try {
                        const r = await api.live.makeReplay(title.id);
                        setTitle((cur) => cur && { ...cur, replay_state: r.replay_state as Title["replay_state"] });
                      } catch (e: any) { alert(e.message ?? "Couldn't start it"); }
                    }}
                    className="px-4 py-2 rounded-full border border-white/20 text-white hover:bg-white/10"
                  >↻ {title.hls_master_url ? "Remake replay" : "Make replay"}</button>
                )}
                <button
                  onClick={async () => {
                    if (!window.confirm(`Remove "${title.title}" from ${isPublished(title) ? "Bazzy Live and Bazzy TV" : "Previous Shows"}? Ticket holders keep their access; you can restore it from the artist's livestreams page.`)) return;
                    try { await api.live.remove(title.id); router.push("/"); }
                    catch (e: any) { alert(e.message ?? "Couldn't remove it"); }
                  }}
                  className="px-4 py-2 rounded-full border border-[#E33B3B]/50 text-[#E33B3B] hover:bg-[#E33B3B]/10"
                >🗑 {isPublished(title) ? "Remove from Live and TV" : "Remove from Previous Shows"}</button>
              </div>
            )}

            {/* Rating */}
            {isAuthenticated && (
              <div className="flex items-center gap-3 mb-2">
                <span className="text-sm text-[#7A7F96]">Rate this:</span>
                <StarRating value={userRating} onRate={handleVote} />
              </div>
            )}

            {!hasAccess && !replay && !title.is_free && (
              <p className="text-xs text-[#7A7F96] -mt-4 mb-6">{onAir ? "Joining" : "Ticket"} includes 30 days of replay · 80% goes to the performing artist</p>
            )}

            {/* Algo stats */}
            {replay && <div className="flex gap-6 mt-6 text-sm text-[#7A7F96]">
              <span>Completion {Math.round(title.completion_rate * 100)}%</span>
              <span>Fan Score {Math.round(title.fan_vote_score * 100)}%</span>
            </div>}
          </div>
        </div>
      </div>

      <TrackList tracks={tracks} current={showPlayer ? song?.id : null} accent={accent} hasAccess={hasAccess} onPlay={playSong} />
      <MoreShows heading={upNext.some(isOnAir) ? "Live and upcoming" : "Upcoming livestreams"} shows={upNext} />
      <MoreShows heading="Watch again" shows={replays}
        onRemoved={(id) => setReplays((r) => r.filter((x) => x.id !== id))} />
    </div>
  );
}
