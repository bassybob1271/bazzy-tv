"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { api, ArtistPage, Release, Video } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { usePlayer } from "@/store/usePlayer";
import { Tracklist, queueFor } from "@/components/music/Tracklist";
import { Backdrop, Hero } from "@/components/music/Hero";
import { ArtistMenus, ArtistSidebar } from "@/components/music/ArtistExtras";

export default function ReleasePage() {
  const { id } = useParams<{ id: string }>();
  const { hydrated, isAuthenticated } = useStore();
  const { playOrToggle, queue: pq, index: pi, playing } = usePlayer();
  const [r, setR] = useState<Release | null>(null);
  const [err, setErr] = useState("");
  const [a, setA] = useState<ArtistPage | null>(null); // the artist's full page: reviews, team, links, videos, bio
  const [video, setVideo] = useState<Video | null>(null);
  const load = useCallback(() => {
    api.music.release(id).then((rel) => {
      setR(rel);
      if (rel.artist) api.music.artist(rel.artist.slug).then((p) => {
        setA(p);
        setVideo((v) => v ?? p.videos.find((x) => x.live_state === "ON_AIR") ?? p.videos[0] ?? null);
      }).catch(() => setA(null));
    }).catch((e) => setErr(e.message));
  }, [id]);
  useEffect(() => { if (hydrated) load(); }, [hydrated, isAuthenticated, load]);

  if (err) return <div className="max-w-xl mx-auto px-6 py-32 text-center text-[#B9BDD0]">{err}</div>;
  if (!r || !r.artist) return <div className="h-[70vh] grid place-items-center text-[#7A7F96]">Loading…</div>;
  const total = r.tracks.reduce((s, t) => s + (t.duration_sec ?? 0), 0);

  const mine = r.tracks.some((t) => t.id === pq[pi]?.track.id);
  return (
    <div>
      <Hero backdrop={<Backdrop banner={r.artist.banner_url} cover={r.artwork_url} genres={r.artist.genres} seedText={r.artist.slug} />}>
        <div className="flex flex-col md:flex-row gap-6 md:gap-8 md:items-end">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {r.artwork_url ? <img src={r.artwork_url} alt="" className="w-40 h-40 md:w-60 md:h-60 rounded-xl object-cover shadow-2xl ring-1 ring-white/15" />
            : <div className="w-40 h-40 md:w-60 md:h-60 rounded-xl bg-[#16161F]" />}
          <div className="min-w-0">
            <p className="text-xs uppercase tracking-[0.25em] text-[#E8629A]">{r.kind === "ep" ? "EP" : r.kind}{r.release_date ? ` · ${r.release_date.slice(0, 4)}` : ""}</p>
            <h1 className="text-5xl md:text-7xl font-black tracking-tight leading-[0.95] mt-2 drop-shadow-[0_2px_24px_rgba(0,0,0,.6)]">{r.title}</h1>
            <p className="mt-3 text-[#C9CEDD] md:text-lg">
              <Link href={`/a/${r.artist.slug}`} className="text-white font-bold hover:underline">{r.artist.name}</Link>
              {" · "}{r.tracks.length} {r.tracks.length === 1 ? "song" : "songs"}{total ? `, ${Math.round(total / 60)} min` : ""}
            </p>
            {r.description && <p className="mt-3 max-w-xl text-sm text-[#B9BDD0] whitespace-pre-line">{r.description}</p>}
            <div className="mt-6 flex flex-wrap items-center gap-2">
            <button onClick={() => {
              const q = queueFor(r, r.artist!);
              const at = q.findIndex((x) => x.track.id === pq[pi]?.track.id);
              playOrToggle(q, at >= 0 ? at : 0);
            }} className="rounded-full bg-[#E8629A] px-8 py-3 text-sm font-bold text-black hover:bg-[#F27DB0]">
              {mine && playing ? "❚❚ Pause" : "▶ Play"}
            </button>
            <Link href={`/r/${r.id}/credits`} className="rounded-full border border-white/20 bg-black/30 px-5 py-2.5 text-sm font-semibold hover:border-white/50">Credits</Link>
            {a && <ArtistMenus a={a} />}
            </div>
          </div>
        </div>
      </Hero>
      <div className="max-w-6xl mx-auto px-4 md:px-8 grid lg:grid-cols-[1fr_380px] gap-10">
        <div className="min-w-0 space-y-10">
        <section>
      <Tracklist release={r} artist={r.artist} onChange={load} />
      <p className="mt-4 text-[11px] text-[#7A7F96]">
        {[r.label && `℗ ${r.label}`, r.upc && `UPC ${r.upc}`].filter(Boolean).join(" · ")}
      </p>
        </section>
        {a && a.releases.filter((x) => x.id !== r.id && x.status === "published").length > 0 && (
          <section>
            <h2 className="text-xl font-black mb-4">More from {a.name}</h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-5">
              {a.releases.filter((x) => x.id !== r.id && x.status === "published").map((x) => (
                <Link key={x.id} href={`/r/${x.id}`} className="group">
                  <div className="aspect-square rounded-lg overflow-hidden bg-[#16161F]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {x.artwork_url && <img src={x.artwork_url} alt="" className="w-full h-full object-cover group-hover:scale-105 transition-transform" />}
                  </div>
                  <div className="mt-2 text-sm font-semibold line-clamp-1">{x.title}</div>
                  <div className="text-xs text-[#B9BDD0]">{x.kind === "ep" ? "EP" : x.kind}{x.release_date ? ` · ${x.release_date.slice(0, 4)}` : ""}</div>
                </Link>
              ))}
            </div>
          </section>
        )}
        <Link href={`/a/${r.artist.slug}`} className="inline-block text-sm text-[#B9BDD0] hover:text-white">Go to {r.artist.name}&apos;s page →</Link>
        </div>
        {a && <ArtistSidebar a={a} video={video} setVideo={setVideo} />}
      </div>
    </div>
  );
}
