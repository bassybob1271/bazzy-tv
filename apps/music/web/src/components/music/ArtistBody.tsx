"use client";
/** The artist page below the header, one easy row at a time: Popular songs and the Artist pick, then the
 *  Discography (filter chips, cover cards), Music videos & concerts, and About & team. A slim bar with play and
 *  the artist's name stays at the top once the header scrolls away. */
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArtistCard, ArtistPage, Release, Video } from "@/lib/api";
import { usePlayer } from "@/store/usePlayer";
import { queueFor, Tracklist, TrackArt } from "./Tracklist";
import { VideoStage, VideoThumb } from "./VideoPlayer";
import { ArtistMenus } from "./ArtistExtras";

const PINK = "#E8629A";
const kindLabel = (k: string) => (k === "ep" ? "EP" : k.charAt(0).toUpperCase() + k.slice(1));
const year = (r: Release) => r.release_date?.slice(0, 4) ?? "";

function PlayDisc({ on, onClick, size = 56, label }: { on: boolean; onClick: () => void; size?: number; label: string }) {
  return (
    <button onClick={onClick} aria-label={label} style={{ width: size, height: size, background: PINK }}
            className="rounded-full grid place-items-center text-black shadow-[0_8px_24px_rgba(232,98,154,.35)] hover:scale-105 transition-transform flex-shrink-0">
      {on ? <span className="font-black" style={{ fontSize: size * 0.32 }}>❚❚</span>
        : <svg viewBox="0 0 24 24" width={size * 0.42} height={size * 0.42} fill="currentColor"><path d="M7 4.5v15l13-7.5z" /></svg>}
    </button>
  );
}

export function ArtistBody({ a, card, onChange, sentinel }: { a: ArtistPage; card: ArtistCard; onChange: () => void; sentinel: React.RefObject<HTMLDivElement> }) {
  const { playOrToggle, queue, index, playing } = usePlayer();
  const current = queue[index]?.track.id;
  const live = a.releases.filter((r) => r.status === "published");

  // Popular: the most-played songs across the releases
  const { popular, art } = useMemo(() => {
    const art: TrackArt = {};
    const all = live.flatMap((r) => r.tracks.filter((t) => t.has_audio).map((t) => { art[t.id] = { artwork: r.artwork_url, releaseTitle: r.title }; return t; }));
    const popular = [...all].sort((x, y) => y.plays - x.plays).slice(0, 10);
    return { popular, art };
  }, [a]); // eslint-disable-line react-hooks/exhaustive-deps
  const [more, setMore] = useState(false);
  const popRelease: Release | null = popular.length ? { ...live[0], id: "popular", title: "Popular", tracks: more ? popular : popular.slice(0, 5) } : null;
  const popQueue = popRelease ? queueFor({ ...popRelease, tracks: popular }, card, art) : [];
  const popPlaying = playing && popular.some((t) => t.id === current);

  // The sticky bar shows once the header is out of view
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setStuck(!e.isIntersecting), { rootMargin: "-64px 0px 0px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [sentinel]);

  // Discography
  const [chip, setChip] = useState<"popular" | "album" | "single">("popular");
  const shown = a.owner ? a.releases : live;
  const disco = useMemo(() => {
    const plays = (r: Release) => r.tracks.reduce((n, t) => n + t.plays, 0);
    if (chip === "album") return shown.filter((r) => r.kind === "album");
    if (chip === "single") return shown.filter((r) => r.kind !== "album");
    return [...shown].sort((x, y) => plays(y) - plays(x));
  }, [chip, shown]);

  // Artist pick: what the artist pinned, else the newest release
  const pick = useMemo(() => {
    if (a.pick?.kind === "video") { const v = a.videos.find((x) => x.id === a.pick!.id); if (v) return { video: v, note: a.pick.note }; }
    if (a.pick?.kind === "release") { const r = live.find((x) => x.id === a.pick!.id); if (r) return { release: r, note: a.pick.note }; }
    return live[0] ? { release: live[0], note: "Latest release" } : null;
  }, [a]); // eslint-disable-line react-hooks/exhaustive-deps

  const [video, setVideo] = useState<Video | null>(a.videos.find((x) => x.live_state === "ON_AIR") ?? a.videos[0] ?? null);
  const playRelease = (r: Release) => {
    const q = queueFor(r, card);
    const at = q.findIndex((x) => x.track.id === current);
    playOrToggle(q, at >= 0 ? at : 0);
  };

  return (
    <>
      {/* The slim bar that stays at the top */}
      <div className={`fixed top-16 left-0 right-0 z-40 transition-all duration-300 ${stuck ? "translate-y-0 opacity-100" : "-translate-y-3 opacity-0 pointer-events-none"}`}>
        <div className="bg-[#111118]/95 backdrop-blur-md border-b border-white/10">
          <div className="max-w-6xl mx-auto px-4 md:px-8 h-16 flex items-center gap-4">
            {popQueue.length > 0 && <PlayDisc size={44} on={popPlaying} label={`Play ${a.name}`} onClick={() => playOrToggle(popQueue, Math.max(0, popQueue.findIndex((x) => x.track.id === current)))} />}
            <span className="text-2xl font-black tracking-tight truncate">{a.name}</span>
          </div>
        </div>
      </div>

      <div className="max-w-6xl mx-auto px-4 md:px-8 space-y-14">
        {/* Popular, and on the right: Reviews/Team/Links, then the Artist pick */}
        {(
          <div className="grid lg:grid-cols-[1fr_380px] gap-10">
            {popRelease && (
              <section className="min-w-0">
                <div className="flex items-center gap-5 mb-4">
                  <PlayDisc on={popPlaying} label={`Play ${a.name}'s popular songs`} onClick={() => playOrToggle(popQueue, Math.max(0, popQueue.findIndex((x) => x.track.id === current)))} />
                  <h2 className="text-2xl md:text-3xl font-black tracking-tight">Popular</h2>
                </div>
                <Tracklist release={popRelease} artist={card} art={art} plays flat onChange={onChange} />
                {popular.length > 5 && (
                  <button onClick={() => setMore(!more)} className="mt-3 ml-3 text-sm font-semibold text-[#B9BDD0] hover:text-white">{more ? "Show less" : "See more"}</button>
                )}
              </section>
            )}
            <div className="space-y-8">
            {/* Reviews, Team and Links: open right here, pushing the Artist pick down */}
            <div>
              <div className="flex flex-wrap gap-2"><ArtistMenus a={a} inlineIn="artist-menu-panel" /></div>
              <div id="artist-menu-panel" className="[&>div]:max-w-none" />
            </div>
            {pick && (
              <section>
                <h2 className="text-2xl md:text-3xl font-black tracking-tight mb-4">Artist pick</h2>
                {"release" in pick && pick.release ? (
                  <div className="group rounded-2xl border border-white/8 bg-[#111118] p-3 hover:bg-[#161a26] transition-colors">
                    <div className="relative aspect-square rounded-xl overflow-hidden bg-[#16161F] shadow-xl">
                      <Link href={`/r/${pick.release.id}`} aria-label={pick.release.title} className="absolute inset-0">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        {pick.release.artwork_url && <img src={pick.release.artwork_url} alt="" className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-500" />}
                      </Link>
                      {pick.note && (
                        <span className="absolute top-3 left-3 inline-flex items-center gap-2 rounded-full bg-white text-black text-xs font-semibold pl-1 pr-3 py-1 max-w-[85%] shadow-lg">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          {a.photo_url ? <img src={a.photo_url} alt="" className="w-5 h-5 rounded-full object-cover" /> : <span className="w-5 h-5 rounded-full" style={{ background: PINK }} />}
                          <span className="truncate">{pick.note}</span>
                        </span>
                      )}
                      <div className="absolute right-3 bottom-3"><PlayDisc size={56} on={playing && pick.release.tracks.some((t) => t.id === current)} label={`Play ${pick.release.title}`} onClick={() => playRelease(pick.release!)} /></div>
                    </div>
                    <Link href={`/r/${pick.release.id}`} className="block px-1 pt-3 pb-1">
                      <div className="font-black text-xl leading-tight hover:underline">{pick.release.title}</div>
                      <div className="text-sm text-[#B9BDD0] mt-0.5">{kindLabel(pick.release.kind)}{year(pick.release) ? ` · ${year(pick.release)}` : ""} · {pick.release.tracks.length} {pick.release.tracks.length === 1 ? "song" : "songs"}</div>
                    </Link>
                  </div>
                ) : "video" in pick && pick.video ? (
                  <div>
                    {pick.note && <p className="inline-block rounded-full bg-white text-black text-xs font-semibold px-3 py-1 mb-2">{pick.note}</p>}
                    <VideoThumb video={pick.video} onClick={() => { setVideo({ ...pick.video!, picked: true }); document.getElementById("videos")?.scrollIntoView({ behavior: "smooth" }); }} />
                  </div>
                ) : null}
              </section>
            )}
            </div>
          </div>
        )}

        {/* Discography */}
        <section>
          <div className="flex items-baseline justify-between mb-4">
            <h2 className="text-2xl md:text-3xl font-black tracking-tight">Discography</h2>
          </div>
          <div className="flex flex-wrap gap-2 mb-5">
            {([["popular", "Popular releases"], ["album", "Albums"], ["single", "Singles and EPs"]] as const).map(([k, l]) => (
              <button key={k} onClick={() => setChip(k)}
                      className={`rounded-full px-4 py-1.5 text-sm font-semibold transition-colors ${chip === k ? "bg-white text-black" : "bg-white/10 text-white hover:bg-white/20"}`}>{l}</button>
            ))}
          </div>
          {disco.length === 0 ? <p className="text-sm text-[#7A7F96]">{shown.length ? "Nothing here yet." : "No releases yet."}</p> : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-5">
              {disco.map((r) => {
                const on = playing && r.tracks.some((t) => t.id === current);
                return (
                  <div key={r.id} className="group rounded-xl p-2 -m-2 hover:bg-white/[0.04] transition-colors">
                    <div className="relative aspect-square rounded-lg overflow-hidden bg-[#16161F] shadow-lg">
                      <Link href={`/r/${r.id}`} aria-label={r.title} className="absolute inset-0">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        {r.artwork_url && <img src={r.artwork_url} alt="" className="w-full h-full object-cover" />}
                      </Link>
                      {r.tracks.some((t) => t.has_audio) && r.status === "published" && (
                        <div className={`absolute right-2 bottom-2 transition-all ${on ? "opacity-100" : "opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0"}`}>
                          <PlayDisc size={48} on={on} label={`Play ${r.title}`} onClick={() => playRelease(r)} />
                        </div>
                      )}
                    </div>
                    <Link href={`/r/${r.id}`} className="block">
                      <div className="mt-2.5 font-semibold truncate">{r.title}</div>
                      <div className="text-sm text-[#B9BDD0]">{[year(r), kindLabel(r.kind)].filter(Boolean).join(" · ")}{r.status !== "published" && <span className="ml-2 text-[#F5C842]">{r.status}</span>}</div>
                    </Link>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Music videos & concerts */}
        {a.videos.length > 0 && (
          <section id="videos" className="scroll-mt-36">
            <h2 className="text-2xl md:text-3xl font-black tracking-tight mb-4">Music videos & concerts</h2>
            <div className="grid lg:grid-cols-[1fr_340px] gap-6 items-start">
              <VideoStage video={video} />
              <div className="grid grid-cols-2 gap-3 max-h-[420px] overflow-y-auto pr-1">
                {a.videos.map((v) => <VideoThumb key={v.id} video={v} active={video?.id === v.id} onClick={() => setVideo({ ...v, picked: true })} />)}
              </div>
            </div>
          </section>
        )}

        {/* About & team */}
        {(a.bio || a.representation.length > 0) && (
          <section className="grid md:grid-cols-[1fr_380px] gap-8">
            {a.bio && (
              <div className="rounded-2xl border border-white/8 bg-[#111118] p-6">
                <h2 className="text-2xl font-black tracking-tight mb-3">About</h2>
                <p className="text-[#D6D8E2] whitespace-pre-line leading-relaxed">{a.bio}</p>
              </div>
            )}
            {a.representation.length > 0 && (
              <div>
                <h2 className="text-2xl font-black tracking-tight mb-3">Team</h2>
                <ul className="rounded-2xl border border-white/8 bg-[#111118] divide-y divide-white/5">
                  {a.representation.map((r, i) => (
                    <li key={i} className="px-4 py-3">
                      <div className="text-[11px] uppercase tracking-wider text-[#E8629A]">{r.role}{r.territory ? ` · ${r.territory}` : ""}</div>
                      <div className="font-semibold text-sm">{r.name}{r.company ? <span className="font-normal text-[#B9BDD0]"> — {r.company}</span> : null}</div>
                      <div className="text-xs text-[#B9BDD0] flex flex-wrap gap-x-3">
                        {r.email && <a href={`mailto:${r.email}`} className="hover:text-white underline">{r.email}</a>}
                        {r.phone && <a href={`tel:${r.phone}`} className="hover:text-white">{r.phone}</a>}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        )}
      </div>
    </>
  );
}
