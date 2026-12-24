"use client";
/**
 * "Now live" box for the home slider: a 16:9 preview of the show that's on air
 * right now, plus a button to join it for the ticket price.
 *
 * The preview is MediaMTX's low-res copy of the stage feed (live/<id>_preview), with
 * sound, which anyone may watch. It starts muted (browsers block auto-playing sound);
 * the small sound bubble under the box turns it on. The full-quality show needs a ticket or a join.
 */
import { BarsCard } from "@/components/player/BarsCard";
import type { RunningRoll } from "@/lib/api";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Hls from "hls.js";
import { api, Title } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { LIVE_RED } from "@/lib/live";

const RETRY_MS = 5000;

/** Full screen for a preview: the standard API, or Safari's video-only one on iPhone. */
function fullScreen(v: HTMLVideoElement | null) {
  if (!v) return;
  const w = v as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
  // The whole box goes full screen, so whatever sits over the picture (the pre-roll bars, logos) goes too.
  // iPhone can only enlarge a bare video, so there it's the picture alone.
  const box = v.closest(".aspect-video") as HTMLElement | null;
  if (box?.requestFullscreen) box.requestFullscreen().catch(() => w.webkitEnterFullscreen?.());
  else if (v.requestFullscreen) v.requestFullscreen().catch(() => w.webkitEnterFullscreen?.());
  else w.webkitEnterFullscreen?.();
}

/** Small round sound bubble that sits under a preview box. */
export function SoundBubble({ muted, onToggle }: { muted: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className="flex-none h-7 px-2.5 rounded-full bg-black/55 backdrop-blur border border-white/20 flex items-center gap-1.5 whitespace-nowrap
                 text-[11px] font-semibold text-white hover:bg-black/80 hover:border-white/40 transition-colors"
      aria-label={muted ? "Turn sound on" : "Mute"}
      title={muted ? "Turn sound on" : "Mute"}
    >
      <span aria-hidden="true">{muted ? "🔇" : "🔊"}</span>
      <span>{muted ? "Sound off" : "Sound on"}</span>
    </button>
  );
}

export function PreviewVideo({ src, muted = true }: { src: string; muted?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);

  // The sound bubble under the box sets `muted`; unmuting needs a play() from that tap.
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    v.muted = muted;
    if (!muted) { v.volume = 1; v.play().catch(() => {}); }
  }, [muted]);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    let hls: Hls | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;

    const start = () => {
      if (cancelled) return;
      setReady(false);
      if (Hls.isSupported()) {
        hls = new Hls({ lowLatencyMode: true, liveSyncDurationCount: 2 });
        hls.loadSource(src);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, () => { video.play().catch(() => {}); });
        hls.on(Hls.Events.ERROR, (_e, data) => {
          if (!data.fatal) return;
          hls?.destroy();
          hls = null;
          retry = setTimeout(start, RETRY_MS); // preview not up yet / dropped
        });
      } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
        video.src = src;
        video.play().catch(() => {});
      }
    };
    start();
    return () => {
      cancelled = true;
      if (retry) clearTimeout(retry);
      hls?.destroy();
      video.removeAttribute("src");
      video.load();
    };
  }, [src]);

  return (
    <>
      <video
        ref={ref}
        className="absolute inset-0 w-full h-full object-cover bg-black [&:fullscreen]:object-contain"
        muted={muted}
        playsInline
        autoPlay
        onPlaying={() => setReady(true)}
      />
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); fullScreen(ref.current); }}
        className="absolute top-2 right-2 z-10 w-8 h-8 rounded-full bg-black/55 backdrop-blur border border-white/20 flex items-center justify-center text-sm text-white hover:bg-black/80 transition-opacity [@media(hover:hover)]:opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
        aria-label="Full screen"
        title="Full screen"
      >
        ⛶
      </button>
      {!ready && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/60">
          <div className="w-6 h-6 rounded-full border-2 border-white/20 border-t-white animate-spin" />
        </div>
      )}
    </>
  );
}

export function NowLivePreview({ show, roll }: { show: Title; roll?: RunningRoll }) {
  const router = useRouter();
  const { isAuthenticated, fetchWallet } = useStore();
  const [joining, setJoining] = useState(false);
  const [muted, setMuted] = useState(true);
  const price = show.join_credits ?? show.rent_credits;
  // Not signed in: after 30 s of the box, the box becomes the free sign-up link (back to this show after)
  const signup = useSignupAfter(30, isAuthenticated);
  const signupHref = `/auth/register?redirect=${encodeURIComponent(`/watch/${show.slug}?play=1`)}`;

  async function join() {
    if (signup) { router.push(signupHref); return; }
    // Not signed in: straight to the show for the free taster (the player asks for an account after it)
    if (!isAuthenticated) { router.push(`/watch/${show.slug}?play=1`); return; }
    setJoining(true);
    try {
      if (!show.is_free) await api.live.join(show.id);
      await fetchWallet();
      router.push(`/watch/${show.slug}?play=1`);
    } catch (e: any) {
      const msg: string = e.message ?? "Couldn't join the livestream";
      if (/credits/i.test(msg)) {
        if (confirm(`${msg}. Add credits now?`)) router.push("/wallet");
      } else {
        alert(msg);
      }
      setJoining(false);
    }
  }

  return (
    // 16:9 box with only the LIVE badge on the video; the artist's name and Join sit below it
    <div className="w-56 sm:w-64 md:w-80 xl:w-96">
    <div className="group relative w-full aspect-video rounded-xl overflow-hidden bg-black border border-white/15 shadow-2xl shadow-black/60 [container-type:inline-size]">
      {/* Pre-roll running: the bars and countdown over the picture (the walk-in music still plays) */}
      {roll && <BarsCard message={roll.message} countTo={roll.starts_at} />}
      {signup && <SignupStrip />}
      <button
        type="button"
        onClick={join}
        className="absolute inset-0 w-full h-full"
        aria-label={`Join ${show.title} live`}
      >
        {show.preview_hls_url ? (
          <PreviewVideo src={show.preview_hls_url} muted={muted} />
        ) : show.poster_url ? (
          <img src={show.poster_url} alt="" className="absolute inset-0 w-full h-full object-cover" />
        ) : null}
      </button>

      <span
        className="pointer-events-none absolute top-2.5 left-2.5 flex items-center gap-1 px-2 py-0.5 rounded text-[10px] md:text-xs font-black text-white"
        style={{ background: LIVE_RED }}
      >
        <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" /> LIVE NOW
      </span>
      <img src="/brand/bazzy-bug.png" alt="" className="pointer-events-none absolute right-2 bottom-2 md:right-2.5 md:bottom-2.5 w-9 md:w-12 opacity-80 z-10" />

    </div>
      {/* One row under the video: artist name on the left, small Join + sound pills in the right corner */}
      <div className="mt-2 flex items-center gap-2 [text-shadow:0_1px_3px_rgba(0,0,0,0.9)]">
        <p className="min-w-0 flex-1 text-white text-xs md:text-sm font-bold leading-tight truncate">{show.performer_name || show.title}</p>
        <div className="shrink-0 flex items-center gap-1.5 [text-shadow:none]">
          <button
            type="button"
            onClick={join}
            disabled={joining}
            className="flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] md:text-xs font-bold text-white whitespace-nowrap hover:brightness-110 disabled:opacity-60"
            style={{ background: LIVE_RED }}
          >
            {joining ? "Joining…" : show.is_free ? "Join now · free" : <>Join now <span className="font-mono">◈ {price}</span></>}
          </button>
          {show.preview_hls_url && <SoundBubble muted={muted} onToggle={() => setMuted((m) => !m)} />}
        </div>
      </div>
    </div>
  );
}


/** True once a visitor who isn't signed in has had the box on screen for `secs` seconds. */
export function useSignupAfter(secs: number, signedIn: boolean) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (signedIn) { setOn(false); return; }
    const t = setTimeout(() => setOn(true), secs * 1000);
    return () => clearTimeout(t);
  }, [secs, signedIn]);
  return on && !signedIn;
}

/** Across the bottom of a home preview box: the whole box is now the free sign-up link. */
export function SignupStrip() {
  return (
    <span className="pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-[#3DCC7E] text-black text-center font-bold leading-tight px-2 py-1.5 text-[11px] md:text-sm">
      Click here to create your Bazzy account, free
    </span>
  );
}
