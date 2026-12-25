"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { api, MusicHome, Video } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { VideoStage, VideoThumb } from "@/components/music/VideoPlayer";
import { RotatingScenes } from "@/components/music/ConcertScene";
import { SponsorStrip } from "@/components/sponsors/SponsorStrip";

export default function Home() {
  const { isAuthenticated } = useStore();
  const [h, setH] = useState<MusicHome | null>(null);
  const [video, setVideo] = useState<Video | null>(null);

  useEffect(() => {
    api.music.home().then((d) => {
      setH(d);
      setVideo(d.shows.find((s) => s.live_state === "ON_AIR") ?? d.videos[0] ?? d.shows[0] ?? null);
    }).catch(() => setH({ artists: [], releases: [], shows: [], videos: [] }));
  }, []);

  const watch = [...(h?.shows ?? []), ...(h?.videos ?? [])];

  return (
    <div>
      {/* Hero */}
      <section className="relative overflow-hidden min-h-[min(78vh,640px)] flex items-end">
        <RotatingScenes />
        <div className="absolute inset-0 z-[1] bg-[linear-gradient(transparent_0%,rgba(10,12,20,.75)_45%,#07070A_100%)] md:bg-[linear-gradient(90deg,rgba(10,12,20,.92)_0%,rgba(10,12,20,.55)_55%,rgba(10,12,20,.1)_100%)]" />
        <div className="absolute inset-x-0 bottom-0 h-1/2 z-[1] bg-gradient-to-b from-transparent to-[#07070A]" />
        <div className="relative z-[2] w-full max-w-6xl mx-auto px-4 md:px-8 pt-20 md:pt-28 pb-14">
          <p className="text-xs uppercase tracking-[0.25em] text-[#E8629A] mb-4 bz-fade-in">music.bazzy.tv</p>
          <h1 className="text-4xl md:text-6xl font-black tracking-tight max-w-3xl bz-slide-up">
            Every credit. Every split. <span className="text-[#E8629A]">Paid the moment you press play.</span>
          </h1>
          <p className="mt-5 max-w-2xl text-[#B9BDD0] md:text-lg bz-fade-in">
            Artists release finished music with full credits, publishing and splits. Fans listen with their Bazzy wallet: 3 credits a
            song, replays free for a day, and the artist&apos;s share lands in their account right away. No subscription.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href="/artists" className="rounded-full bg-[#E8629A] px-6 py-3 text-sm font-bold text-black hover:bg-[#F27DB0]">Start listening</Link>
            <Link href={isAuthenticated ? "/studio" : "/auth/register?redirect=/studio"} className="rounded-full border border-white/25 px-6 py-3 text-sm font-semibold hover:border-white/50">
              Release your music
            </Link>
          </div>
        </div>
      </section>
      {/* Sponsor boards right under the header, where listeners see them without scrolling */}
      <SponsorStrip site="music" />

      {/* What an artist on the platform said */}
      <section className="relative border-b border-white/8 bg-[linear-gradient(90deg,#E8629A14,transparent_45%,#E8629A14)] mb-16">
        <figure className="max-w-6xl mx-auto px-4 md:px-8 py-14 md:py-20">
          <span aria-hidden="true" className="block font-black text-[#E8629A] text-7xl md:text-8xl leading-none -mb-6 md:-mb-8">&ldquo;</span>
          <blockquote className="text-2xl md:text-4xl font-black tracking-tight leading-snug">
            Bazzy Music is amazing. It combines the best parts of Wikipedia, LinkedIn and Apple Music without all the tech bro
            extraction bull$41T. <span className="text-[#E8629A]"><em>No subscription. No scraping.</em> Artists get paid in real time.</span> Bazzy Music can&apos;t be beat.
          </blockquote>
          <figcaption className="mt-6 text-sm uppercase tracking-[0.2em] text-[#B9BDD0]">— An artist on Bazzy Music</figcaption>
        </figure>
        {/* Bazzy's own line, so it sits outside the artist's quote */}
        <div className="max-w-6xl mx-auto px-4 md:px-8 pb-14 md:pb-20 -mt-4 md:-mt-8 flex flex-col items-start gap-6">
          <p className="text-2xl md:text-4xl font-black tracking-tight leading-snug">
            Bring your catalog to Bazzy and earn from the first play. <span className="text-[#E8629A] md:block">No 3 to 6 month wait.</span>
          </p>
          <Link href={isAuthenticated ? "/studio" : "/auth/register?redirect=/studio"} className="rounded-full bg-[#E8629A] px-6 py-3 text-sm font-bold text-black hover:bg-[#F27DB0]">
            Bring your catalog
          </Link>
          <Link href={isAuthenticated ? "/label" : "/auth/register?redirect=/label"} className="-mt-2 text-sm text-[#B9BDD0] underline underline-offset-4 hover:text-white">
            Run a label or distributor? Open a label account
          </Link>
        </div>
      </section>

      <div className="max-w-6xl mx-auto px-4 md:px-8 space-y-16">
        {/* New releases */}
        <section>
          <div className="flex items-baseline justify-between mb-5">
            <h2 className="text-xl font-black">New releases</h2>
            <Link href="/artists" className="text-sm text-[#B9BDD0] hover:text-white">All artists →</Link>
          </div>
          {h && h.releases.length === 0 ? (
            <p className="text-[#7A7F96] text-sm">The first releases are on their way. <Link href="/studio" className="underline">Be one of them.</Link></p>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-5">
              {(h?.releases ?? []).map((r) => (
                <Link key={r.id} href={`/r/${r.id}`} className="group">
                  <div className="aspect-square rounded-lg overflow-hidden bg-[#16161F]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {r.artwork_url && <img src={r.artwork_url} alt="" className="w-full h-full object-cover group-hover:scale-105 transition-transform" />}
                  </div>
                  <div className="mt-2 text-sm font-semibold line-clamp-1">{r.title}</div>
                  <div className="text-xs text-[#B9BDD0] line-clamp-1">{r.artist?.name} · {r.kind === "ep" ? "EP" : r.kind}</div>
                </Link>
              ))}
            </div>
          )}
        </section>

        {/* Videos & concerts */}
        {watch.length > 0 && (
          <section>
            <div className="flex items-baseline justify-between mb-5">
              <h2 className="text-xl font-black">Music videos & concerts <span className="text-[#E05252] text-sm font-bold ml-2">BazzyLive</span></h2>
              <Link href="/videos" className="text-sm text-[#B9BDD0] hover:text-white">All videos →</Link>
            </div>
            <div className="grid lg:grid-cols-[1fr_340px] gap-6">
              <VideoStage video={video} />
              <div className="grid grid-cols-2 lg:grid-cols-1 gap-3 lg:max-h-[480px] lg:overflow-y-auto pr-1">
                {watch.slice(0, 10).map((v) => <VideoThumb key={v.id} video={v} active={video?.id === v.id} onClick={() => setVideo({ ...v, picked: true })} />)}
              </div>
            </div>
          </section>
        )}

        {/* Artists */}
        {(h?.artists.length ?? 0) > 0 && (
          <section>
            <h2 className="text-xl font-black mb-5">Artists</h2>
            <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-5">
              {h!.artists.map((a) => (
                <Link key={a.id} href={`/a/${a.slug}`} className="group text-center">
                  <div className="aspect-square rounded-full overflow-hidden bg-[#16161F] ring-1 ring-white/10 group-hover:ring-[#E8629A] transition">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {a.photo_url ? <img src={a.photo_url} alt="" className="w-full h-full object-cover" />
                      : <div className="w-full h-full grid place-items-center text-2xl font-black text-[#E8629A]">{a.name[0]}</div>}
                  </div>
                  <div className="mt-2 text-sm font-semibold line-clamp-1">{a.name}</div>
                  <div className="text-[11px] text-[#7A7F96] line-clamp-1">{a.genres.join(", ")}</div>
                </Link>
              ))}
            </div>
          </section>
        )}

        {/* How it pays */}
        <section className="grid md:grid-cols-3 gap-4">
          {[
            ["For fans", "Fill your Bazzy wallet once and listen everywhere. A song is 3 credits; replays are free for 24 hours, or keep it for good. The same credits rent films, buy BazzyLive tickets and pay for BazzyBox."],
            ["For artists", "Push a finished Mazzy playlist from BazzyBox, or upload masters and artwork. Add credits, publishing and your team. Keep 80% after fees, the same deal as Bazzy TV filmmakers."],
            ["For everyone on the record", "Each song has its own split. Producers, players, engineers and writers get their cut of every listen the moment it happens, even if they join Bazzy later."],
          ].map(([t, d]) => (
            <div key={t} className="rounded-2xl border border-white/8 bg-[#111118] p-6">
              <h3 className="font-black text-[#E8629A] mb-2">{t}</h3>
              <p className="text-sm text-[#B9BDD0] leading-relaxed">{d}</p>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
