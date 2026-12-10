"use client";
import { useEffect, useMemo, useState } from "react";
import { CAPS, SCENES, SceneKind, stage } from "@/lib/scenes";

/** One drawn scene filling its parent. The SVG comes only from our own generator, never from user data. */
export function ConcertScene({ kind, seed = 0, colors, className = "" }: { kind: SceneKind; seed?: number; colors?: [string, string]; className?: string }) {
  const svg = useMemo(() => stage(kind, seed, colors), [kind, seed, colors]);
  return <div className={`bz-scene ${className}`} dangerouslySetInnerHTML={{ __html: svg }} />;
}

/** All four scenes cross-fading every 6.5 s, with an "(illustration)" caption. Stays still with reduced motion. */
export function RotatingScenes() {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => setI((n) => (n + 1) % SCENES.length), 6500);
    return () => clearInterval(t);
  }, []);
  return (
    <>
      <div className="absolute inset-0">
        {SCENES.map((k, n) => (
          <ConcertScene key={k} kind={k} seed={n} className={`absolute inset-0 transition-opacity duration-[1600ms] ${n === i ? "opacity-100" : "opacity-0"}`} />
        ))}
      </div>
      <p className="absolute right-4 md:right-8 bottom-3 z-[2] text-[11px] text-white/55">{CAPS[SCENES[i]]}</p>
    </>
  );
}
