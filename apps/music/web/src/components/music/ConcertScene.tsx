"use client";
import { useEffect, useMemo, useState } from "react";
import { SCENES, SceneKind, stage } from "@/lib/scenes";

/** One drawn scene filling its parent. The SVG comes only from our own generator, never from user data. */
export function ConcertScene({ kind, seed = 0, colors, className = "" }: { kind: SceneKind; seed?: number; colors?: [string, string]; className?: string }) {
  const svg = useMemo(() => stage(kind, seed, colors), [kind, seed, colors]);
  return <div className={`bz-scene ${className}`} dangerouslySetInnerHTML={{ __html: svg }} />;
}

const PHOTOS = [
  { src: "/greenhouse/hero-1.jpg", cap: "Greenhouse BK, Brooklyn — afternoon set" },
  { src: "/greenhouse/hero-2.jpg", cap: "Greenhouse BK, Brooklyn — night show" },
  { src: "/greenhouse/hero-3.jpg", cap: "Greenhouse BK, Brooklyn — screening night" },
  { src: "/greenhouse/hero-4.jpg", cap: "Greenhouse BK, Brooklyn — the lounge" },
];

/** Greenhouse BK photos cross-fading every 6.5 s over a drawn scene (shown while they load). Still with reduced motion. */
export function RotatingScenes({ caption = true }: { caption?: boolean } = {}) {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => setI((n) => (n + 1) % PHOTOS.length), 6500);
    return () => clearInterval(t);
  }, []);
  return (
    <>
      <div className="absolute inset-0">
        <ConcertScene kind={SCENES[0]} className="absolute inset-0" />
        {PHOTOS.map((p, n) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={p.src} src={p.src} alt="" aria-hidden="true" loading={n ? "lazy" : "eager"}
            className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-[1600ms] ${n === i ? "opacity-100" : "opacity-0"}`} />
        ))}
      </div>
      {caption && <p className="absolute right-4 md:right-8 bottom-3 z-[2] text-[11px] text-white/55">{PHOTOS[i].cap}</p>}
    </>
  );
}
