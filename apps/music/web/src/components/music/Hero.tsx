"use client";
import { ReactNode, useState } from "react";
import { ConcertScene, RotatingScenes } from "@/components/music/ConcertScene";
import { sceneFor } from "@/lib/scenes";

const isLoop = (u?: string | null) => !!u && /\.(mp4|webm)(\?|$)/i.test(u);

/** Full-bleed backdrop, the same as the home page: Greenhouse BK photos cross-fading. The artist's banner sits
 *  on top when they have one: a photo, or a video loop that fades in once it's playing (if it never loads,
 *  the photos stay, so the header is never left black). No banner but a cover: the photos, tinted by it. */
export function Backdrop({ banner, cover }: { banner?: string | null; cover?: string | null; genres?: string[]; seedText?: string }) {
  const [ready, setReady] = useState(false);
  const [bad, setBad] = useState(false);
  /* eslint-disable @next/next/no-img-element */
  return (
    <>
      <RotatingScenes caption={!banner || bad} />
      {isLoop(banner) && !bad && (
        <video src={banner!} autoPlay muted loop playsInline preload="auto" aria-hidden="true" onPlaying={() => setReady(true)} onError={() => setBad(true)}
               className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-1000 ${ready ? "opacity-100" : "opacity-0"}`} />
      )}
      {banner && !isLoop(banner) && !bad && <img src={banner} alt="" aria-hidden="true" onError={() => setBad(true)} className="absolute inset-0 w-full h-full object-cover" />}
      {!banner && cover && <img src={cover} alt="" aria-hidden="true" className="absolute inset-0 w-full h-full object-cover scale-110 blur-2xl opacity-30 mix-blend-soft-light" />}
    </>
  );
}

/** The home page look: tall backdrop, dark fade toward the text, content sitting at the bottom. */
export function Hero({ backdrop, children, short }: { backdrop: ReactNode; children: ReactNode; short?: boolean }) {
  return (
    <section className={`relative flex items-end ${short ? "min-h-[min(52vh,440px)]" : "min-h-[min(78vh,640px)]"}`}>
      <div className="absolute inset-0 overflow-hidden">
        {backdrop}
        <div className="absolute inset-0 bg-[linear-gradient(transparent_0%,rgba(10,12,20,.75)_45%,#07070A_100%)] md:bg-[linear-gradient(90deg,rgba(10,12,20,.92)_0%,rgba(10,12,20,.55)_55%,rgba(10,12,20,.1)_100%)]" />
        <div className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-b from-transparent to-[#07070A]" />
      </div>
      <div className="relative z-[2] w-full max-w-6xl mx-auto px-4 md:px-8 pt-24 md:pt-32 pb-10">{children}</div>
    </section>
  );
}

/** Greenhouse BK photo for pages that aren't about one artist. */
export function PhotoBackdrop({ n }: { n: 1 | 2 | 3 | 4 | 5 | 6 }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={`/greenhouse/hero-${n}.jpg`} alt="" aria-hidden="true" className="absolute inset-0 w-full h-full object-cover" />;
}

/** The standard page header: Greenhouse photo, eyebrow, big title, a line of text, then anything else (search, tabs, buttons). */
export function PageHero({ photo, eyebrow, title, lede, children }: { photo: 1 | 2 | 3 | 4 | 5 | 6; eyebrow?: string; title: ReactNode; lede?: ReactNode; children?: ReactNode }) {
  return (
    <Hero short backdrop={<PhotoBackdrop n={photo} />}>
      {eyebrow && <p className="text-xs uppercase tracking-[0.25em] text-[#E8629A] mb-3">{eyebrow}</p>}
      <h1 className="text-5xl md:text-7xl font-black tracking-tight leading-[0.95] drop-shadow-[0_2px_24px_rgba(0,0,0,.6)]">{title}</h1>
      {lede && <p className="mt-4 max-w-2xl text-[#C9CEDD] md:text-lg">{lede}</p>}
      {children && <div className="mt-6">{children}</div>}
    </Hero>
  );
}
