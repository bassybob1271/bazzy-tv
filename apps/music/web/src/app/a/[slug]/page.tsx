"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { api, ArtistPage, Video } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { usePlayer } from "@/store/usePlayer";
import { queueFor } from "@/components/music/Tracklist";
import { ArtistBody } from "@/components/music/ArtistBody";
import { ArtistMenus } from "@/components/music/ArtistExtras";
import { Backdrop, Hero } from "@/components/music/Hero";
import { SponsorStrip } from "@/components/sponsors/SponsorStrip";
import { PresaleCard } from "@/components/music/PresaleCard";
import { VipBox } from "@/components/music/VipBox";
import { Presale } from "@/lib/api";

function kindLabel(k: string) {
  return k === "ep" ? "EP" : k.charAt(0).toUpperCase() + k.slice(1);
}

export default function ArtistPageView() {
  const { slug } = useParams<{ slug: string }>();
  const { hydrated, isAuthenticated } = useStore();
  const { playOrToggle, queue: pq, index: pi, playing } = usePlayer();
  const [a, setA] = useState<ArtistPage | null>(null);
  const [err, setErr] = useState("");
  const [video, setVideo] = useState<Video | null>(null);
  const [presales, setPresales] = useState<Presale[]>([]);
  const sentinel = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    api.music.artist(slug).then((p) => {
      setA(p);
      setVideo((v) => v ?? p.videos.find((x) => x.live_state === "ON_AIR") ?? p.videos[0] ?? null);
    }).catch((e) => setErr(e.message));
    api.fans.artistPresales(slug).then(setPresales).catch(() => setPresales([]));
  }, [slug]);

  useEffect(() => { if (hydrated) load(); }, [hydrated, isAuthenticated, load]);

  if (err) return <div className="max-w-xl mx-auto px-6 py-32 text-center text-[#A0A8C0]">{err}</div>;
  if (!a) return <div className="h-[70vh] grid place-items-center text-[#5A607A]">Loading…</div>;

  const card = { id: a.id, name: a.name, slug: a.slug, genres: a.genres, photo_url: a.photo_url };
  const latest = a.releases.find((r) => r.status === "published" && r.tracks.some((t) => t.has_audio));

  return (
    <div>
      {/* Header */}
      <Hero backdrop={<Backdrop banner={a.banner_url} genres={a.genres} seedText={a.slug} />}>
        <div className="min-w-0">
          {a.owner && !a.is_published && (
            <p className="mb-2 inline-block rounded bg-[#F5C842]/15 px-2 py-0.5 text-xs text-[#F5C842]">Only you can see this page. Publish it in your studio.</p>
          )}
          <div className="flex items-center gap-3 mb-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {a.photo_url ? <img src={a.photo_url} alt="" className="w-10 h-10 md:w-12 md:h-12 rounded-full object-cover ring-2 ring-white/30 shadow-xl" />
              : <span className="w-10 h-10 md:w-12 md:h-12 rounded-full bg-[#1A1D2E] grid place-items-center text-lg font-black text-[#E8629A]">{a.name[0]}</span>}
            <p className="text-xs md:text-sm uppercase tracking-[0.2em] text-[#E8629A] font-semibold drop-shadow">{[a.genres.join(" · "), a.hometown].filter(Boolean).join(" — ") || "Artist"}</p>
          </div>
          {/* Big, across the backdrop, like an artist page on Spotify */}
          <h1 className="font-black tracking-tight leading-[0.9] text-[clamp(3.5rem,9vw,7.5rem)] break-words drop-shadow-[0_4px_32px_rgba(0,0,0,.7)]">{a.name}</h1>
          {a.tagline && <p className="mt-4 text-[#D4D8E6] md:text-xl max-w-3xl drop-shadow">{a.tagline}</p>}
          <div>
            <div className="mt-5 flex flex-wrap items-center gap-2">
              {latest && (
                <button onClick={() => {
                  const q = queueFor(latest, card);
                  const at = q.findIndex((x) => x.track.id === pq[pi]?.track.id);
                  playOrToggle(q, at >= 0 ? at : 0);
                }} className="rounded-full bg-[#E8629A] px-6 py-2.5 text-sm font-bold text-black hover:bg-[#F27DB0]">
                  {playing && latest.tracks.some((t) => t.id === pq[pi]?.track.id) ? "❚❚ Pause" : `▶ Play ${latest.title}`}
                </button>
              )}
              <ArtistMenus a={a} inlineIn="artist-menu-panel" />
              {a.owner && <Link href="/studio" className="rounded-full border border-white/20 px-4 py-2 text-sm text-[#A0A8C0] hover:text-white">Edit in studio</Link>}
            </div>
            {/* Reviews, Team and Links open here, pushing the page down instead of covering the sponsor strip and songs */}
            <div id="artist-menu-panel" />
          </div>
        </div>
      </Hero>
      {/* Sponsor boards right under the header, where listeners see them without scrolling */}
      <div ref={sentinel} className="-mt-px mb-10"><SponsorStrip site="music" /></div>

      {/* VIP line and presales sit up top, then the page itself */}
      {(presales.length > 0) && (
        <div className="max-w-6xl mx-auto px-4 md:px-8 mb-10 grid md:grid-cols-2 gap-4">{presales.map((p) => <PresaleCard key={p.id} p={p} />)}</div>
      )}
      <div className="max-w-6xl mx-auto px-4 md:px-8 mb-10"><VipBox slug={a.slug} artistName={a.name} owner={a.owner} /></div>
      {a.releases.length === 0 && <p className="max-w-6xl mx-auto px-4 md:px-8 text-[#5A607A]">No releases yet.</p>}
      <ArtistBody a={a} card={card} onChange={load} sentinel={sentinel} />
    </div>
  );
}
