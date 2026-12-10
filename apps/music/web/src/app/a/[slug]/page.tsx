"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { api, ArtistPage, Video } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { usePlayer } from "@/store/usePlayer";
import { Dropdown } from "@/components/music/Dropdown";
import { Tracklist, queueFor } from "@/components/music/Tracklist";
import { VideoStage, VideoThumb } from "@/components/music/VideoPlayer";
import { Backdrop, Hero } from "@/components/music/Hero";

const SOCIAL_LABEL: Record<string, string> = {
  instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube", x: "X", facebook: "Facebook", threads: "Threads",
  spotify: "Spotify", apple_music: "Apple Music", bandcamp: "Bandcamp", soundcloud: "SoundCloud", website: "Website",
};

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

  const load = useCallback(() => {
    api.music.artist(slug).then((p) => {
      setA(p);
      setVideo((v) => v ?? p.videos.find((x) => x.live_state === "ON_AIR") ?? p.videos[0] ?? null);
    }).catch((e) => setErr(e.message));
  }, [slug]);

  useEffect(() => { if (hydrated) load(); }, [hydrated, isAuthenticated, load]);

  if (err) return <div className="max-w-xl mx-auto px-6 py-32 text-center text-[#A0A8C0]">{err}</div>;
  if (!a) return <div className="h-[70vh] grid place-items-center text-[#5A607A]">Loading…</div>;

  const card = { id: a.id, name: a.name, slug: a.slug, genres: a.genres, photo_url: a.photo_url };
  const latest = a.releases.find((r) => r.status === "published" && r.tracks.some((t) => t.has_audio));
  const socials = Object.entries(a.socials);
  const titleOf = (rid: string | null) => a.releases.find((r) => r.id === rid)?.title;

  return (
    <div>
      {/* Header */}
      <Hero backdrop={<Backdrop banner={a.banner_url} genres={a.genres} seedText={a.slug} />}>
        <div className="flex flex-col md:flex-row md:items-end gap-6">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {a.photo_url ? <img src={a.photo_url} alt={a.name} className="w-28 h-28 md:w-44 md:h-44 rounded-2xl object-cover ring-1 ring-white/20 shadow-2xl" />
            : <div className="w-28 h-28 md:w-44 md:h-44 rounded-2xl bg-[#1A1D2E] grid place-items-center text-5xl font-black text-[#E8629A]">{a.name[0]}</div>}
          <div className="flex-1 min-w-0">
            {a.owner && !a.is_published && (
              <p className="mb-2 inline-block rounded bg-[#F5C842]/15 px-2 py-0.5 text-xs text-[#F5C842]">Only you can see this page. Publish it in your studio.</p>
            )}
            <p className="text-xs uppercase tracking-[0.2em] text-[#E8629A] mb-1">{[a.genres.join(" · "), a.hometown].filter(Boolean).join(" — ") || "Artist"}</p>
            <h1 className="text-5xl md:text-7xl font-black tracking-tight leading-[0.95] drop-shadow-[0_2px_24px_rgba(0,0,0,.6)]">{a.name}</h1>
            {a.tagline && <p className="mt-3 text-[#C9CEDD] md:text-lg max-w-2xl">{a.tagline}</p>}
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
              <Dropdown label="Reviews" count={a.reviews.length} wide>
                {a.reviews.length === 0 ? <p className="text-sm text-[#5A607A]">No reviews yet.</p> : (
                  <ul className="space-y-4">
                    {a.reviews.map((r) => (
                      <li key={r.id} className="border-b border-white/5 pb-4 last:border-0 last:pb-0">
                        <div className="flex items-baseline justify-between gap-3">
                          <span className="text-xs uppercase tracking-wider text-[#E8629A] font-semibold">{r.outlet}</span>
                          <span className="text-[11px] text-[#5A607A]">
                            {r.rating && <span className="font-mono text-[#F5C842] mr-2">{r.rating}</span>}
                            {r.published_on}
                          </span>
                        </div>
                        {r.headline && <p className="font-semibold mt-1">{r.headline}</p>}
                        {r.excerpt && <p className="text-sm text-[#A0A8C0] mt-1">&ldquo;{r.excerpt}&rdquo;</p>}
                        <p className="text-[11px] text-[#5A607A] mt-1">
                          {[r.author, titleOf(r.release_id) && `on ${titleOf(r.release_id)}`].filter(Boolean).join(" · ")}
                          {r.url && <> · <a href={r.url} target="_blank" rel="noopener noreferrer" className="underline hover:text-white">Read the review ↗</a></>}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </Dropdown>
              <Dropdown label="Team" count={a.representation.length}>
                {a.representation.length === 0 ? <p className="text-sm text-[#5A607A]">No team listed.</p> : (
                  <ul className="space-y-3">
                    {a.representation.map((r, i) => (
                      <li key={i}>
                        <div className="text-[11px] uppercase tracking-wider text-[#E8629A]">{r.role}{r.territory ? ` · ${r.territory}` : ""}</div>
                        <div className="font-semibold">{r.name}{r.company ? <span className="font-normal text-[#A0A8C0]"> — {r.company}</span> : null}</div>
                        <div className="text-xs text-[#A0A8C0] flex flex-wrap gap-x-3">
                          {r.email && <a href={`mailto:${r.email}`} className="hover:text-white underline">{r.email}</a>}
                          {r.phone && <a href={`tel:${r.phone}`} className="hover:text-white">{r.phone}</a>}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </Dropdown>
              <Dropdown label="Links" count={socials.length}>
                {socials.length === 0 ? <p className="text-sm text-[#5A607A]">No links yet.</p> : (
                  <ul className="grid grid-cols-2 gap-2">
                    {socials.map(([k, url]) => (
                      <li key={k}>
                        <a href={url} target="_blank" rel="noopener noreferrer"
                           className="block rounded-lg border border-white/10 px-3 py-2 text-sm hover:border-[#E8629A] hover:text-[#E8629A]">
                          {SOCIAL_LABEL[k] ?? k} ↗
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </Dropdown>
              {a.owner && <Link href="/studio" className="rounded-full border border-white/20 px-4 py-2 text-sm text-[#A0A8C0] hover:text-white">Edit in studio</Link>}
            </div>
          </div>
        </div>
      </Hero>

      <div className="max-w-6xl mx-auto px-4 md:px-8 grid lg:grid-cols-[1fr_380px] gap-10">
        {/* Music */}
        <div className="space-y-10 min-w-0">
          {a.releases.length === 0 && <p className="text-[#5A607A]">No releases yet.</p>}
          {a.releases.map((r) => (
            <section key={r.id} id={`r-${r.id}`}>
              <div className="flex gap-4 md:gap-6 items-end mb-4">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {r.artwork_url ? <img src={r.artwork_url} alt="" className="w-28 h-28 md:w-36 md:h-36 rounded-lg object-cover shadow-xl" />
                  : <div className="w-28 h-28 md:w-36 md:h-36 rounded-lg bg-[#1A1D2E]" />}
                <div className="min-w-0">
                  <p className="text-[11px] uppercase tracking-wider text-[#A0A8C0]">
                    {kindLabel(r.kind)}{r.release_date ? ` · ${r.release_date.slice(0, 4)}` : ""} · {r.tracks.length} {r.tracks.length === 1 ? "song" : "songs"}
                    {r.status !== "published" && <span className="ml-2 text-[#F5C842]">{r.status}</span>}
                  </p>
                  <h2 className="text-2xl md:text-3xl font-black truncate"><Link href={`/r/${r.id}`} className="hover:underline">{r.title}</Link></h2>
                  {r.label && <p className="text-xs text-[#5A607A]">{r.label}</p>}
                </div>
              </div>
              <Tracklist release={r} artist={card} onChange={load} />
            </section>
          ))}
        </div>

        {/* Videos, concerts, bio */}
        <aside className="space-y-8 lg:sticky lg:top-20 self-start">
          {a.videos.length > 0 && (
            <section>
              <h2 className="text-sm uppercase tracking-wider text-[#A0A8C0] mb-3">Videos & concerts</h2>
              <VideoStage video={video} />
              {a.videos.length > 1 && (
                <div className="mt-4 grid grid-cols-2 gap-3">
                  {a.videos.map((v) => <VideoThumb key={v.id} video={v} active={video?.id === v.id} onClick={() => setVideo(v)} />)}
                </div>
              )}
            </section>
          )}
          {a.representation.length > 0 && (
            <section>
              <h2 className="text-sm uppercase tracking-wider text-[#A0A8C0] mb-3">Team</h2>
              <ul className="rounded-xl border border-white/8 bg-[#12151E] divide-y divide-white/5">
                {a.representation.map((r, i) => (
                  <li key={i} className="px-4 py-3">
                    <div className="text-[11px] uppercase tracking-wider text-[#E8629A]">{r.role}{r.territory ? ` · ${r.territory}` : ""}</div>
                    <div className="font-semibold text-sm">{r.name}{r.company ? <span className="font-normal text-[#A0A8C0]"> — {r.company}</span> : null}</div>
                    <div className="text-xs text-[#A0A8C0] flex flex-wrap gap-x-3">
                      {r.email && <a href={`mailto:${r.email}`} className="hover:text-white underline">{r.email}</a>}
                      {r.phone && <a href={`tel:${r.phone}`} className="hover:text-white">{r.phone}</a>}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {a.bio && (
            <section>
              <h2 className="text-sm uppercase tracking-wider text-[#A0A8C0] mb-3">About</h2>
              <p className="text-sm text-[#C8CDE0] whitespace-pre-line leading-relaxed">{a.bio}</p>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
