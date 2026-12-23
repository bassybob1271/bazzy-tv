"use client";
import { useState } from "react";
import { ArtistCard, Release, Track } from "@/lib/api";
import { usePlayer, fmtTime, QueueItem } from "@/store/usePlayer";
import { useStore } from "@/store/useStore";
import { SongCredits } from "./SongCredits";
import { AddToPlaylist } from "./AddToPlaylist";
import { BuyDialog } from "./BuyDialog";
import { StayDialog, stayOffered } from "./StayInTouch";
import { LicenseNowButton, SyncButton } from "./SyncRequest";

const PINK = "#E8629A";

/** Each song's own release, for lists that mix releases (the artist's Popular songs). */
export type TrackArt = Record<string, { artwork: string | null; releaseTitle: string }>;

export function queueFor(release: Release, artist: ArtistCard, art?: TrackArt): QueueItem[] {
  return release.tracks.map((track) => ({ track, artist, artwork: art?.[track.id]?.artwork ?? release.artwork_url, releaseTitle: art?.[track.id]?.releaseTitle ?? release.title }));
}

function AccessTag({ t }: { t: Track }) {
  const k = t.access?.kind;
  if (k === "owner") return <span className="text-[10px] uppercase tracking-wider text-[#7A7F96]">yours</span>;
  if (k === "buy") return <span className="text-[10px] uppercase tracking-wider text-[#3DCC7E]">in your library</span>;
  if (k === "play") return <span className="text-[10px] uppercase tracking-wider text-[#3DCC7E]">free replays</span>;
  return <span className="text-xs font-mono text-[#F5C842]" title="Credits per listen">◈ {t.play_credits}</span>;
}

/** A release's songs: play, see the price, open "Credits" (credits, publishing, splits), buy. */
export function Tracklist({ release, artist, onChange, art, plays = false, flat = false }: {
  release: Release; artist: ArtistCard; onChange?: () => void; art?: TrackArt; plays?: boolean; flat?: boolean;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [stay, setStay] = useState(false);   // offered once, after buying
  const [buying, setBuying] = useState<Track | null>(null);
  const { queue, index, playing, playOrToggle } = usePlayer();
  const { isAuthenticated, fetchWallet } = useStore();
  const current = queue[index]?.track.id;
  const items = queueFor(release, artist, art);

  function buy(t: Track) {
    if (!isAuthenticated) { window.location.href = `/auth/login?redirect=${encodeURIComponent(location.pathname)}`; return; }
    setBuying(t);
  }

  return (
    <>
    <ol className={flat ? "" : "divide-y divide-white/5 rounded-xl border border-white/8 bg-[#111118]/60"}>
      {release.tracks.map((t0, i) => {
        // A song played just now is unlocked for replays: take its access from the player
        const fromPlayer = queue.find((q) => q.track.id === t0.id)?.track.access;
        const t = fromPlayer?.kind && !t0.access?.kind ? { ...t0, access: fromPlayer } : t0;
        const isCur = current === t.id;
        return (
          <li key={t.id}>
            <div className={`flex items-center gap-3 px-3 md:px-4 py-2.5 ${isCur ? "bg-white/5" : "hover:bg-white/[0.03]"} ${flat ? "rounded-lg" : ""}`}>
              <button
                onClick={() => playOrToggle(items, i)}
                disabled={!t.has_audio}
                aria-label={`${isCur && playing ? "Pause" : "Play"} ${t.title}`}
                className="w-8 h-8 flex-shrink-0 grid place-items-center rounded-full text-sm disabled:opacity-30"
                style={isCur ? { background: PINK, color: "#000" } : { border: "1px solid rgba(255,255,255,.15)" }}
              >
                {isCur && playing ? "❚❚" : "▶"}
              </button>
              <span className="w-5 text-right text-xs text-[#7A7F96] font-mono flex-shrink-0">{i + 1}</span>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {art && (art[t.id]?.artwork ? <img src={art[t.id].artwork!} alt="" className="w-10 h-10 rounded object-cover flex-shrink-0" /> : <span className="w-10 h-10 rounded bg-[#16161F] flex-shrink-0" />)}
              <div className="min-w-0 flex-1">
                <div className={`text-sm truncate ${isCur ? "text-[#E8629A] font-semibold" : "font-medium"}`}>
                  {t.title} {t.explicit && <span className="ml-1 text-[9px] px-1 rounded bg-white/15 text-[#B9BDD0] align-middle">E</span>}
                </div>
                {(() => {
                  // A few of the people on it, each once, besides the artist
                  const names = Array.from(new Set(t.credits.map((c) => c.name))).filter((n) => n !== artist.name).slice(0, 3);
                  return names.length > 0 && <div className="text-[11px] text-[#7A7F96] truncate">{names.join(", ")}</div>;
                })()}
              </div>
              <button
                onClick={() => setOpen(open === t.id ? null : t.id)}
                aria-expanded={open === t.id}
                className={`hidden sm:inline-flex text-[11px] px-2.5 py-1 rounded-full border transition-colors ${
                  open === t.id ? "border-[#E8629A] text-[#E8629A]" : "border-white/15 text-[#B9BDD0] hover:text-white"}`}
              >
                Credits {open === t.id ? "▴" : "▾"}
              </button>
              {t.has_audio && release.status === "published" && <AddToPlaylist trackId={t.id} trackTitle={t.title} />}
              {plays && <span className="hidden md:block w-24 text-right text-xs font-mono text-[#B9BDD0] flex-shrink-0" title="Plays">{t.plays.toLocaleString()}</span>}
              <AccessTag t={t} />
              <span className="w-11 text-right text-xs font-mono text-[#7A7F96] flex-shrink-0">{fmtTime(t.duration_sec)}</span>
              {!t.access?.kind || t.access.kind === "play" ? (
                <button
                  onClick={() => buy(t)}
                  disabled={!t.has_audio}
                  title="Keep it in your library: personal listening"
                  className="hidden md:inline-flex text-[11px] px-2.5 py-1 rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-40"
                >
                  Buy ◈ {t.buy_credits}
                </button>
              ) : <span className="hidden md:block w-[74px]" />}
              <button onClick={() => setOpen(open === t.id ? null : t.id)} className="sm:hidden text-[#B9BDD0] px-1" aria-label="Credits">
                ⓘ
              </button>
            </div>
            {/* Buy, License now and Sync, top right of the credits. The artist and their team see them too, as fans
                do (greyed: you can't buy or sync your own song), so they can check how it looks. */}
            {open === t.id && (
              <SongCredits track={t} artist={artist} actions={t.has_audio && release.status === "published" ? (
                <>
                  {t.access?.kind === "owner" ? (
                    <button disabled title="Fans see this on your song" className="inline-flex items-center text-sm font-bold px-4 py-2 rounded-full bg-[#E8629A] text-black opacity-60 cursor-default whitespace-nowrap">Buy · ◈ {t.buy_credits}</button>
                  ) : (!t.access?.kind || t.access.kind === "play") ? (
                    <button onClick={() => buy(t)}
                            className="inline-flex items-center text-sm font-bold px-4 py-2 rounded-full bg-[#E8629A] text-black hover:brightness-110 disabled:opacity-40 whitespace-nowrap">
                      Buy · ◈ {t.buy_credits}
                    </button>
                  ) : <span className="text-sm font-semibold text-[#3DCC7E]">✓ In your library</span>}
                  <LicenseNowButton track={t} big />
                  {t.sync_ready ? <SyncButton track={t} artistName={artist.name} big />
                    : <span className="text-[11px] text-[#7A7F96]">Not open for sync yet</span>}
                </>
              ) : undefined} />
            )}
          </li>
        );
      })}
    </ol>
    {buying && (
      <BuyDialog track={buying} onClose={() => setBuying(null)}
                 onBought={() => { setBuying(null); fetchWallet(); onChange?.(); if (artist.slug) stayOffered(artist.slug).then((ok) => ok && setStay(true)); }}
                 onLicense={buying.sync_ready || buying.instant?.length ? () => { setOpen(buying.id); setBuying(null); } : undefined} />
    )}
    {stay && <StayDialog slug={artist.slug} source="purchase" lead="It's yours. Thanks for paying the artist directly." onClose={() => setStay(false)} />}
    </>
  );
}
