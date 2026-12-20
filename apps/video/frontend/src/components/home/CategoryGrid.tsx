"use client";
/** Just under the half-height slider: ten live boxes, one per row further down. Each plays 10 s of a film
 *  from its row (muted), then the next film, and so on; a tap scrolls down to that row.
 *  Videos only run while the boxes are on screen, at the lowest quality, to stay light. */
import { useEffect, useRef, useState } from "react";
import Hls from "hls.js";
import { api, HomeRails, LiveShow, Title } from "@/lib/api";

const CLIP_MS = 10_000;
const START_AT = 90;   // seconds into the film, past titles and logos

type Box = { label: string; target: string; rail?: keyof HomeRails; color: string };
const BOXES: Box[] = [
  { label: "Live Music",      target: "bazzy-live",         color: "#E33B3B" },
  { label: "Concerts",        target: "rail-live_concerts", rail: "live_concerts", color: "#3DCC7E" },
  { label: "Documentary",     target: "rail-documentary",   rail: "documentary",   color: "#4FB3FF" },
  { label: "True Crime",      target: "rail-crime",         rail: "crime",         color: "#B0B6C8" },
  { label: "Horror",          target: "rail-horror",        rail: "horror",        color: "#C0392B" },
  { label: "Comedy",          target: "rail-comedy",        rail: "comedy",        color: "#F5C842" },
  { label: "Romance",         target: "rail-romance",       rail: "romance",       color: "#FF6FA8" },
  { label: "Cinema Classics", target: "rail-classics",      rail: "classics",      color: "#D4A373" },
  { label: "TV Series",       target: "rail-vintage_tv",    rail: "vintage_tv",    color: "#9B72CF" },
  { label: "New Releases",    target: "rail-new_releases",  rail: "new_releases",  color: "#FF8A3D" },
];

type Clip = { src: string | null; still: string | null; offset: number };

const clipOf = (t: Title): Clip => ({ src: t.trailer_url || t.hls_manifest_url || null, still: t.backdrop_url || t.poster_url || null,
  offset: t.trailer_url ? 0 : START_AT });

function BoxVideo({ clips, on }: { clips: Clip[]; on: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [i, setI] = useState(0);
  const clip = clips.length ? clips[i % clips.length] : null;

  // Next film every 10 s (only while on screen)
  useEffect(() => {
    if (!on || clips.length < 2) return;
    const t = setTimeout(() => setI((n) => n + 1), CLIP_MS);
    return () => clearTimeout(t);
  }, [on, i, clips.length]);

  useEffect(() => {
    const v = ref.current;
    if (!v || !on || !clip?.src) return;
    let hls: Hls | null = null;
    const seek = () => { if (clip.offset && v.duration > clip.offset + 15) v.currentTime = clip.offset; v.play().catch(() => {}); };
    if (/\.m3u8(\?|$)/.test(clip.src) && Hls.isSupported()) {
      hls = new Hls({ startLevel: 0, capLevelToPlayerSize: true, maxBufferLength: 12, startPosition: clip.offset });
      hls.loadSource(clip.src);
      hls.attachMedia(v);
      hls.on(Hls.Events.MANIFEST_PARSED, () => v.play().catch(() => {}));
    } else {
      v.src = clip.src;
      v.onloadedmetadata = seek;
    }
    // a single film in the row: loop its 10 s
    const loop = clips.length < 2 ? setInterval(() => { v.currentTime = clip.offset; }, CLIP_MS) : null;
    return () => { if (loop) clearInterval(loop); hls?.destroy(); v.removeAttribute("src"); v.load(); };
  }, [on, clip?.src, clip?.offset, clips.length]);

  return (
    <>
      {clip?.still && <img src={clip.still} alt="" className="absolute inset-0 w-full h-full object-cover opacity-70" />}
      {clip?.src && <video ref={ref} muted playsInline className="absolute inset-0 w-full h-full object-cover" />}
    </>
  );
}

export function CategoryGrid({ rails }: { rails: HomeRails }) {
  const ref = useRef<HTMLElement>(null);
  const [on, setOn] = useState(false);
  const [live, setLive] = useState<Clip[]>([]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setOn(e.isIntersecting), { threshold: 0.2 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Live Music: the show on air (its public preview), otherwise the posters of what's coming up
  useEffect(() => {
    api.titles.liveShowcase(5).then((shows: LiveShow[]) =>
      setLive(shows.map((s) => ({ src: s.preview_hls_url || null, still: s.poster_url, offset: 0 })))).catch(() => {});
  }, []);

  const go = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

  return (
    <section ref={ref} className="px-6 md:px-16 mt-6 mb-12">
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3 md:gap-4">
        {BOXES.map((b) => {
          const clips = b.rail ? ((rails[b.rail] as Title[] | undefined) ?? []).slice(0, 6).map(clipOf) : live;
          return (
            <button key={b.label} type="button" onClick={() => go(b.target)}
              className="group relative aspect-video rounded-xl overflow-hidden border border-white/10 hover:border-white/40 transition-colors text-left"
              style={{ background: `linear-gradient(135deg, ${b.color}55, #111118)` }}>
              <BoxVideo clips={clips} on={on} />
              <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent" />
              <span className="absolute left-3 bottom-2.5 right-3 text-white font-extrabold text-sm md:text-base leading-tight [text-shadow:0_1px_4px_rgba(0,0,0,.8)]">
                {b.label === "Live Music" && <span className="mr-1 animate-pulse" style={{ color: b.color }}>●</span>}{b.label}
              </span>
              <span className="absolute left-0 top-0 h-1 w-full" style={{ background: b.color }} />
            </button>
          );
        })}
      </div>
    </section>
  );
}
