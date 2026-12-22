"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { usePlayer, fmtTime } from "@/store/usePlayer";
import { useStore } from "@/store/useStore";
import { SponsorStrip } from "@/components/sponsors/SponsorStrip";

const PINK = "#E8629A";

/** The bar along the bottom of every page: plays the queue, stops previews at their limit. */
export function PlayerBar() {
  const { queue, index, src, previewSeconds, loading, playing, error, notice, pendingCharge,
          next, prev, setPlaying, toggle, confirmCharge, cancelCharge, clearNotice, playQueue } = usePlayer();
  const { isAuthenticated, wallet } = useStore();
  const audio = useRef<HTMLAudioElement>(null);
  const [t, setT] = useState(0);
  const [dur, setDur] = useState(0);
  const [previewEnded, setPreviewEnded] = useState(false);
  const [remember, setRemember] = useState(true);
  const item = queue[index];
  // The home and artist pages carry the sponsor strip under their header; elsewhere it runs along the bottom
  const path = usePathname() ?? "";
  const headerStrip = path === "/" || path.startsWith("/a/");

  useEffect(() => {
    const a = audio.current;
    if (!a || !src) return;
    setPreviewEnded(false);
    a.src = src;
    a.play().catch(() => setPlaying(false));
  }, [src]);

  useEffect(() => {
    const a = audio.current;
    if (!a || !src) return;
    if (playing && a.paused) a.play().catch(() => setPlaying(false));
    if (!playing && !a.paused) a.pause();
  }, [playing]);

  useEffect(() => {
    if (!notice && !error) return;
    const id = setTimeout(clearNotice, 6000);
    return () => clearTimeout(id);
  }, [notice, error]);

  function onTime() {
    const a = audio.current!;
    setT(a.currentTime);
    if (previewSeconds && a.currentTime >= previewSeconds) {
      a.pause();
      setPlaying(false);
      setPreviewEnded(true);
    }
  }

  function seek(v: number) {
    const a = audio.current;
    if (!a) return;
    a.currentTime = previewSeconds ? Math.min(v, previewSeconds - 0.25) : v;
  }

  const limit = previewSeconds ? Math.min(previewSeconds, dur || previewSeconds) : dur;

  return (
    <>
      <audio ref={audio} preload="auto" onTimeUpdate={onTime} onLoadedMetadata={(e) => setDur(e.currentTarget.duration)}
             onEnded={() => (previewSeconds ? setPreviewEnded(true) : next())}
             onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />

      {pendingCharge && (
        <div className="fixed inset-0 z-[70] grid place-items-center bg-black/70 px-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#111118] p-6">
            <h2 className="text-lg font-black mb-2">Listen with credits</h2>
            <p className="text-sm text-[#B9BDD0] mb-4">
              <span className="text-white font-semibold">{pendingCharge.item.track.title}</span> costs{" "}
              <span className="font-mono text-[#F5C842]">◈ {pendingCharge.item.track.play_credits}</span> ({+pendingCharge.item.track.play_credits.toFixed(3)}¢).
              Each song charges once; replays are free for 24 hours. The artist&apos;s share is paid the moment you press play.
              Personal listening only (<a href="/terms" target="_blank" rel="noreferrer" className="underline">terms</a>).
            </p>
            <label className="flex items-center gap-2 text-sm text-[#B9BDD0] mb-5">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              Don&apos;t ask again on this device
            </label>
            <div className="flex gap-2">
              <button onClick={() => confirmCharge(remember)} className="flex-1 rounded-full py-2.5 text-sm font-bold text-black" style={{ background: PINK }}>
                Play
              </button>
              <button onClick={cancelCharge} className="flex-1 rounded-full py-2.5 text-sm font-semibold border border-white/20 text-[#B9BDD0]">
                Not now
              </button>
            </div>
          </div>
        </div>
      )}

      {!item && !headerStrip && <SponsorStrip site="music" fixed />}

      {item && (
        <div className="fixed bottom-0 left-0 right-0 z-[60] border-t border-white/10 bg-[#07070A]/95 backdrop-blur-md">
          {(notice || error || previewEnded) && (
            <div className={`px-4 py-1.5 text-center text-xs ${error ? "bg-[#E05252]/20 text-[#FF9C9C]" : "bg-white/5 text-[#B9BDD0]"}`}>
              {error ? (
                <>
                  {error}{" "}
                  {error.startsWith("Not enough") && <Link href="/wallet" className="underline text-white">Add credits</Link>}
                </>
              ) : previewEnded ? (
                isAuthenticated ? (
                  <button className="underline text-white" onClick={() => playQueue(queue, index)}>Play the whole song</button>
                ) : (
                  <>That was a {previewSeconds}-second preview. <Link href="/auth/register" className="underline text-white">Join free</Link> and listen with credits — every play pays the artist.</>
                )
              ) : notice}
            </div>
          )}
          <div className="max-w-[1440px] mx-auto flex items-center gap-3 px-3 md:px-6 py-2.5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {item.artwork ? <img src={item.artwork} alt="" className="w-12 h-12 rounded-md object-cover flex-shrink-0" />
              : <div className="w-12 h-12 rounded-md bg-[#16161F] flex-shrink-0" />}
            <div className="min-w-0 w-40 md:w-60 flex-shrink-0">
              <div className="text-sm font-semibold truncate">{item.track.title}</div>
              <Link href={`/a/${item.artist.slug}`} className="text-xs text-[#B9BDD0] hover:text-white truncate block">
                {item.artist.name}{previewSeconds ? " · preview" : ""}
              </Link>
            </div>
            <div className="flex items-center gap-1 flex-shrink-0">
              <button onClick={prev} aria-label="Previous" className="w-9 h-9 grid place-items-center text-[#B9BDD0] hover:text-white">⏮</button>
              <button
                onClick={toggle}
                aria-label={playing ? "Pause" : "Play"}
                className="w-11 h-11 grid place-items-center rounded-full text-black text-lg font-bold"
                style={{ background: PINK }}
              >
                {loading ? "…" : playing ? "❚❚" : "▶"}
              </button>
              <button onClick={next} aria-label="Next" className="w-9 h-9 grid place-items-center text-[#B9BDD0] hover:text-white">⏭</button>
            </div>
            <div className="hidden sm:flex flex-1 items-center gap-2 min-w-0">
              <span className="text-[11px] font-mono text-[#7A7F96] w-10 text-right">{fmtTime(t)}</span>
              <input type="range" min={0} max={limit || 0} step={0.5} value={Math.min(t, limit || 0)}
                     onChange={(e) => seek(Number(e.target.value))} aria-label="Seek"
                     className="flex-1 accent-[#E8629A]" />
              <span className="text-[11px] font-mono text-[#7A7F96] w-10">{fmtTime(limit)}</span>
            </div>
            {isAuthenticated && (
              <Link href="/wallet" className="hidden md:block text-xs font-mono text-[#F5C842] flex-shrink-0">
                ◈ {wallet ? wallet.credit_balance.toLocaleString() : "…"}
              </Link>
            )}
          </div>
          {!headerStrip && <SponsorStrip site="music" />}
        </div>
      )}
    </>
  );
}
