"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, LibraryItem, PlaylistCard } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { usePlayer, fmtTime } from "@/store/usePlayer";
import { usePlaylists } from "@/store/usePlaylists";
import { PageHero } from "@/components/music/Hero";
import { AddToPlaylist } from "@/components/music/AddToPlaylist";
import { ContactPrefCard } from "@/components/music/ContactPrefCard";
import { MyArtists } from "@/components/music/MyArtists";
import { PlaylistCover } from "@/components/music/PlaylistCover";

function Playlists() {
  const router = useRouter();
  const { mine, load, create } = usePlaylists();
  const [name, setName] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => { load(true).catch((e) => setErr(e.message)); }, [load]);

  async function make() {
    if (!name.trim()) return;
    try {
      const p = await create(name.trim());
      router.push(`/p/${p.id}`);
    } catch (e: any) {
      setErr(e.message);
    }
  }

  return (
    <section id="playlists" className="mb-12 scroll-mt-24">
      <div className="flex flex-wrap items-end justify-between gap-4 mb-4">
        <div>
          <h2 className="text-2xl font-black">Your playlists</h2>
          <p className="text-xs text-[#B9BDD0] mt-1">Tap + on any song to add it. Each listen still pays the artist, the same as anywhere on Bazzy.</p>
        </div>
        <form onSubmit={(e) => { e.preventDefault(); make(); }} className="flex gap-2">
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Name a new playlist" aria-label="New playlist name"
                 className="w-56 rounded-full bg-[#07070A] border border-white/10 px-4 py-2 text-sm placeholder:text-[#7A7F96] focus:outline-none focus:border-[#E8629A]" />
          <button type="submit" disabled={!name.trim()} className="rounded-full bg-[#E8629A] text-black font-bold px-4 py-2 text-sm disabled:opacity-40 hover:bg-[#F27DB0]">
            + New playlist
          </button>
        </form>
      </div>
      {err && <p className="text-sm text-[#FF8C8C] mb-3">{err}</p>}
      {mine && mine.length === 0 && (
        <div className="rounded-xl border border-dashed border-white/15 p-8 text-center text-sm text-[#B9BDD0]">
          No playlists yet. Name one above, or tap + next to any song.
        </div>
      )}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        {(mine ?? []).map((p: PlaylistCard) => (
          <Link key={p.id} href={`/p/${p.id}`} className="group">
            <PlaylistCover covers={p.covers} />
            <div className="mt-2 text-sm font-semibold truncate group-hover:text-[#E8629A]">{p.name}</div>
            <div className="text-[11px] text-[#7A7F96]">
              {p.song_count} {p.song_count === 1 ? "song" : "songs"} · {p.is_public ? "shared" : "private"}
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}

export default function Library() {
  const router = useRouter();
  const { hydrated, isAuthenticated } = useStore();
  const { playOrToggle } = usePlayer();
  const [items, setItems] = useState<LibraryItem[] | null>(null);

  useEffect(() => {
    if (!hydrated) return;
    if (!isAuthenticated) { router.push("/auth/login?redirect=/library"); return; }
    api.music.library().then(setItems).catch(() => setItems([]));
  }, [hydrated, isAuthenticated]);

  const queue = (items ?? []).map((i) => ({ track: i.track, artist: i.artist, artwork: i.release.artwork_url, releaseTitle: i.release.title }));
  return (
    <div>
      <PageHero photo={4} eyebrow="Your library" title="My music"
        lede={<>Your playlists, songs you&apos;ve bought, and songs you&apos;ve played in the last 24 hours (replays are free).</>} />
      <div className="max-w-6xl mx-auto px-4 md:px-8">
      {hydrated && isAuthenticated && <Playlists />}

      <h2 className="text-2xl font-black mb-4">Songs</h2>
      {items && items.length === 0 && <p className="text-[#7A7F96]">Nothing yet. <Link href="/artists" className="underline">Find something to play.</Link></p>}
      <ol className="divide-y divide-white/5 rounded-xl border border-white/8 bg-[#111118]/60">
        {(items ?? []).map((i, n) => (
          <li key={i.track.id} className="flex items-center gap-3 px-4 py-2.5">
            <button onClick={() => playOrToggle(queue, n)} className="w-8 h-8 rounded-full border border-white/15 grid place-items-center text-sm" aria-label={`Play ${i.track.title}`}>▶</button>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {i.release.artwork_url ? <img src={i.release.artwork_url} alt="" className="w-10 h-10 rounded object-cover" /> : <div className="w-10 h-10 rounded bg-[#16161F]" />}
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium truncate">{i.track.title}</div>
              <Link href={`/a/${i.artist.slug}`} className="text-xs text-[#B9BDD0] hover:text-white">{i.artist.name}</Link>
            </div>
            <AddToPlaylist trackId={i.track.id} trackTitle={i.track.title} />
            <span className={`text-[10px] uppercase tracking-wider ${i.track.access.kind === "buy" ? "text-[#3DCC7E]" : "text-[#B9BDD0]"}`}>
              {i.track.access.kind === "buy" ? "in your library" : "24-hour replay"}
            </span>
            <span className="w-11 text-right text-xs font-mono text-[#7A7F96]">{fmtTime(i.track.duration_sec)}</span>
          </li>
        ))}
      </ol>

      {hydrated && isAuthenticated && <div className="mt-12 space-y-6"><MyArtists /><ContactPrefCard /></div>}
      </div>
    </div>
  );
}
