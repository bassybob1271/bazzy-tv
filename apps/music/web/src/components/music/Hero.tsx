"use client";
import { ReactNode } from "react";
import { ConcertScene } from "@/components/music/ConcertScene";
import { sceneFor } from "@/lib/scenes";

const isLoop = (u?: string | null) => !!u && /\.(mp4|webm)(\?|$)/i.test(u);

/** Full-bleed backdrop: the artist's video loop or banner photo, else a blurred cover, else a drawn concert scene. */
export function Backdrop({ banner, cover, genres, seedText }: { banner?: string | null; cover?: string | null; genres: string[]; seedText: string }) {
  /* eslint-disable @next/next/no-img-element */
  if (isLoop(banner)) return <video src={banner!} autoPlay muted loop playsInline preload="auto" aria-hidden="true" className="absolute inset-0 w-full h-full object-cover" />;
  if (banner) return <img src={banner} alt="" aria-hidden="true" className="absolute inset-0 w-full h-full object-cover" />;
  if (cover) return <img src={cover} alt="" aria-hidden="true" className="absolute inset-0 w-full h-full object-cover scale-110 blur-2xl opacity-70" />;
  const seed = [...seedText].reduce((n, c) => n + c.charCodeAt(0), 0) % 97;
  return <ConcertScene kind={sceneFor(genres)} seed={seed} className="absolute inset-0" />;
}

/** The home page look: tall backdrop, dark fade toward the text, content sitting at the bottom. */
export function Hero({ backdrop, children }: { backdrop: ReactNode; children: ReactNode }) {
  return (
    <section className="relative min-h-[min(78vh,640px)] flex items-end">
      <div className="absolute inset-0 overflow-hidden">
        {backdrop}
        <div className="absolute inset-0 bg-[linear-gradient(transparent_0%,rgba(10,12,20,.75)_45%,#0A0C14_100%)] md:bg-[linear-gradient(90deg,rgba(10,12,20,.92)_0%,rgba(10,12,20,.55)_55%,rgba(10,12,20,.1)_100%)]" />
        <div className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-b from-transparent to-[#0A0C14]" />
      </div>
      <div className="relative z-[2] w-full max-w-6xl mx-auto px-4 md:px-8 pt-24 md:pt-32 pb-10">{children}</div>
    </section>
  );
}
