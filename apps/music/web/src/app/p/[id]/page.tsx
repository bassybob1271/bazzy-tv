"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { api, Playlist } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { usePlayer, fmtTime, QueueItem } from "@/store/usePlayer";
import { usePlaylists } from "@/store/usePlaylists";
import { Hero, PhotoBackdrop } from "@/components/music/Hero";
import { PlaylistCover } from "@/components/music/PlaylistCover";
import { AddToPlaylist } from "@/components/music/AddToPlaylist";

/** One playlist: play it, and (if it's yours) rename, reorder, remove songs, share or delete it. */
export default function PlaylistPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { hydrated, isAuthenticated } = useStore();
  const { queue: pq, index: pi, playing, playOrToggle } = usePlayer();
  const reloadMine = usePlaylists((s) => s.load);
  const [p, setP] = useState<Playlist | null>(null);
  const [err, setErr] = useState("");
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [copied, setCopied] = useState(false);

  const load = useCallback(() => {
    api.music.playlist(id).then((x) => { setP(x); setName(x.name); setDesc(x.description); }).catch((e) => setErr(e.message));
  }, [id]);
  useEffect(() => { if (hydrated) load(); }, [hydrated, isAuthenticated, load]);

  async function change(data: Parameters<typeof api.music.editPlaylist>[1]) {
    if (!p) return;
    try {
      setP(await api.music.editPlaylist(p.id, data));
      reloadMine(true).catch(() => {});
    } catch (e: any) {
      alert(e.message);
    }
  }

  async function remove(trackId: string) {
    if (!p) return;
    await api.music.removeFromPlaylist(p.id, trackId).catch((e) => alert(e.message));
    load();
    reloadMine(true).catch(() => {});
  }

  function move(from: number, to: number) {
    if (!p || to < 0 || to >= p.items.length) return;
    const ids = p.items.map((i) => i.track.id);
    const [x] = ids.splice(from, 1);
    ids.splice(to, 0, x);
    setP({ ...p, items: ids.map((tid) => p.items.find((i) => i.track.id === tid)!) });  // feels instant
    change({ track_order: ids });
  }

  async function del() {
    if (!p || !confirm(`Delete “${p.name}”? The songs stay on Bazzy Music.`)) return;
    await api.music.deletePlaylist(p.id);
    reloadMine(true).catch(() => {});
    router.push("/library#playlists");
  }

  async function share() {
    if (!p) return;
    if (!p.is_public) await change({ is_public: true });
    await navigator.clipboard?.writeText(window.location.href).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  }

  if (err) return (
    <div className="max-w-xl mx-auto px-6 py-32 text-center text-[#B9BDD0]">
      {err === "No such playlist" ? "This playlist is private or no longer exists." : err}
      <div className="mt-4"><Link href="/" className="underline">Back to Bazzy Music</Link></div>
    </div>
  );
  if (!p) return <div className="h-[70vh] grid place-items-center text-[#7A7F96]">Loading…</div>;

  const queue: QueueItem[] = p.items.map((i) => ({ track: i.track, artist: i.artist, artwork: i.release.artwork_url, releaseTitle: i.release.title }));
  const current = pq[pi]?.track.id;
  const ours = p.items.some((i) => i.track.id === current);

  return (
    <div>
      <Hero short backdrop={<PhotoBackdrop n={5} />}>
        <div className="flex flex-col md:flex-row gap-6 md:gap-8 md:items-end">
          <PlaylistCover covers={p.covers} size="w-40 md:w-52 flex-shrink-0 shadow-2xl shadow-black/60" />
          <div className="min-w-0 flex-1">
            <p className="text-xs uppercase tracking-[0.25em] text-[#E8629A] mb-3">
              Playlist · {p.is_public ? "shared" : "private"}{!p.mine && p.owner_name ? ` · by ${p.owner_name}` : ""}
            </p>
            {editing ? (
              <form onSubmit={(e) => { e.preventDefault(); change({ name: name.trim() || p.name, description: desc }); setEditing(false); }} className="space-y-2 max-w-xl">
                <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} aria-label="Playlist name" autoFocus
                       className="w-full rounded-lg bg-black/50 border border-white/20 px-3 py-2 text-3xl font-black focus:outline-none focus:border-[#E8629A]" />
                <textarea value={desc} onChange={(e) => setDesc(e.target.value)} maxLength={1000} rows={2} placeholder="What's it for? (optional)" aria-label="Description"
                          className="w-full rounded-lg bg-black/50 border border-white/20 px-3 py-2 text-sm focus:outline-none focus:border-[#E8629A]" />
                <div className="flex gap-2">
                  <button type="submit" className="rounded-full bg-[#E8629A] text-black font-bold px-4 py-1.5 text-sm">Save</button>
                  <button type="button" onClick={() => { setEditing(false); setName(p.name); setDesc(p.description); }} className="rounded-full border border-white/20 px-4 py-1.5 text-sm">Cancel</button>
                </div>
              </form>
            ) : (
              <>
                <h1 className="text-4xl md:text-6xl font-black tracking-tight leading-[0.95] drop-shadow-[0_2px_24px_rgba(0,0,0,.6)] break-words">{p.name}</h1>
                {p.description && <p className="mt-3 max-w-2xl text-[#C9CEDD]">{p.description}</p>}
              </>
            )}
            <p className="mt-3 text-sm text-[#B9BDD0]">{p.song_count} {p.song_count === 1 ? "song" : "songs"}{p.minutes ? ` · ${p.minutes} min` : ""}</p>
            <div className="mt-5 flex flex-wrap items-center gap-2">
              <button onClick={() => playOrToggle(queue, ours ? pi : 0)} disabled={!queue.length}
                      className="rounded-full bg-[#E8629A] text-black font-bold px-6 py-2.5 disabled:opacity-40 hover:bg-[#F27DB0]">
                {ours && playing ? "❚❚ Pause" : "▶ Play"}
              </button>
              {p.mine && (
                <>
                  <button onClick={share} className="rounded-full border border-white/20 px-4 py-2 text-sm hover:border-white/40">
                    {copied ? "Link copied" : p.is_public ? "Copy link" : "Share"}
                  </button>
                  {p.is_public && <button onClick={() => change({ is_public: false })} className="rounded-full border border-white/20 px-4 py-2 text-sm hover:border-white/40">Make private</button>}
                  {!editing && <button onClick={() => setEditing(true)} className="rounded-full border border-white/20 px-4 py-2 text-sm hover:border-white/40">Edit</button>}
                  <button onClick={del} className="rounded-full border border-[#E05252]/50 text-[#FF8C8C] px-4 py-2 text-sm hover:bg-[#E05252]/10">Delete</button>
                </>
              )}
            </div>
          </div>
        </div>
      </Hero>

      <div className="max-w-6xl mx-auto px-4 md:px-8 pb-16">
        {p.items.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/15 p-10 text-center text-sm text-[#B9BDD0]">
            Empty for now. Tap + next to any song on <Link href="/artists" className="underline">an artist&apos;s page</Link> to add it here.
          </div>
        ) : (
          <ol className="divide-y divide-white/5 rounded-xl border border-white/8 bg-[#111118]/60">
            {p.items.map((i, n) => {
              const isCur = current === i.track.id;
              const k = i.track.access?.kind;
              return (
                <li key={i.track.id} className={`flex items-center gap-3 px-3 md:px-4 py-2.5 ${isCur ? "bg-white/5" : "hover:bg-white/[0.03]"}`}>
                  <button onClick={() => playOrToggle(queue, n)} disabled={!i.track.has_audio} aria-label={`${isCur && playing ? "Pause" : "Play"} ${i.track.title}`}
                          className="w-8 h-8 flex-shrink-0 grid place-items-center rounded-full text-sm disabled:opacity-30"
                          style={isCur ? { background: "#E8629A", color: "#000" } : { border: "1px solid rgba(255,255,255,.15)" }}>
                    {isCur && playing ? "❚❚" : "▶"}
                  </button>
                  <span className="w-5 text-right text-xs text-[#7A7F96] font-mono flex-shrink-0">{n + 1}</span>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {i.release.artwork_url ? <img src={i.release.artwork_url} alt="" className="w-10 h-10 rounded object-cover flex-shrink-0" /> : <div className="w-10 h-10 rounded bg-[#16161F] flex-shrink-0" />}
                  <div className="min-w-0 flex-1">
                    <Link href={`/r/${i.release.id}`} className={`block text-sm truncate hover:underline ${isCur ? "text-[#E8629A] font-semibold" : "font-medium"}`}>{i.track.title}</Link>
                    <Link href={`/a/${i.artist.slug}`} className="text-xs text-[#B9BDD0] hover:text-white">{i.artist.name}</Link>
                  </div>
                  {k === "buy" ? <span className="text-[10px] uppercase tracking-wider text-[#3DCC7E]">in your library</span>
                    : k === "play" ? <span className="text-[10px] uppercase tracking-wider text-[#3DCC7E]">free replays</span>
                    : k === "owner" ? <span className="text-[10px] uppercase tracking-wider text-[#7A7F96]">yours</span>
                    : <span className="text-xs font-mono text-[#F5C842]" title="Credits per listen">◈ {i.track.play_credits}</span>}
                  <span className="w-11 text-right text-xs font-mono text-[#7A7F96] flex-shrink-0">{fmtTime(i.track.duration_sec)}</span>
                  {p.mine ? (
                    <span className="flex items-center gap-0.5 flex-shrink-0">
                      <button onClick={() => move(n, n - 1)} disabled={n === 0} aria-label="Move up" className="w-7 h-7 rounded text-[#B9BDD0] hover:text-white disabled:opacity-20">↑</button>
                      <button onClick={() => move(n, n + 1)} disabled={n === p.items.length - 1} aria-label="Move down" className="w-7 h-7 rounded text-[#B9BDD0] hover:text-white disabled:opacity-20">↓</button>
                      <button onClick={() => remove(i.track.id)} aria-label={`Remove ${i.track.title}`} className="w-7 h-7 rounded text-[#7A7F96] hover:text-[#FF8C8C]">✕</button>
                    </span>
                  ) : (
                    <AddToPlaylist trackId={i.track.id} trackTitle={i.track.title} />
                  )}
                </li>
              );
            })}
          </ol>
        )}
        <p className="mt-4 text-[11px] text-[#7A7F96]">Each listen pays the artist from your wallet, the same as playing it on their page. Replays are free for 24 hours; songs you own are always free.</p>
      </div>
    </div>
  );
}
