"use client";
/** Below the fold on the Bazzy TV home page: a few Bazzy Live shows (on air, coming up, recent replays),
 *  each opening its page on live.bazzy.tv. Hidden when there's nothing to show. */
import { useEffect, useState } from "react";
import { api, LiveShow } from "@/lib/api";

const LIVE_RED = "#E33B3B";
const LIVE_URL = (process.env.NEXT_PUBLIC_BAZZY_LIVE_URL || "https://live.bazzy.tv").replace(/\/$/, "");

function when(s: LiveShow) {
  if (s.live_state === "on_air") return "Live now";
  if (s.live_state === "ended") return "Replay";
  if (!s.starts_at) return "Coming up";
  return new Date(s.starts_at).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function LiveConcertsBar() {
  const [shows, setShows] = useState<LiveShow[]>([]);
  useEffect(() => { api.titles.liveShowcase(5).then(setShows).catch(() => {}); }, []);
  if (shows.length === 0) return null;
  return (
    <section id="bazzy-live" className="mb-12 scroll-mt-20">
      <div className="flex items-baseline justify-between gap-4 px-6 md:px-16 mb-4">
        <h2 className="text-lg font-bold text-white">
          <span style={{ color: LIVE_RED }}>●</span> Live concerts on Bazzy Live
        </h2>
        <a href={LIVE_URL} className="text-sm font-semibold text-[#3DCC7E] hover:text-white transition-colors whitespace-nowrap">
          All live shows →
        </a>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-x-4 gap-y-6 px-6 md:px-16">
        {shows.map((s) => (
          <a key={s.id} href={s.url} className="group block">
            <div className="relative aspect-[2/3] rounded-lg overflow-hidden bg-[#16161F] border border-white/10 group-hover:border-white/30 transition-colors">
              {s.poster_url && <img src={s.poster_url} alt="" className="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition-transform duration-300" />}
              <span
                className="absolute top-2 left-2 flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-black text-white"
                style={{ background: s.live_state === "on_air" ? LIVE_RED : s.live_state === "ended" ? "rgba(255,255,255,.2)" : "#3DCC7E" }}
              >
                {s.live_state === "on_air" && <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />}
                {s.live_state === "on_air" ? "LIVE" : s.live_state === "ended" ? "⏪ REPLAY" : "UPCOMING"}
              </span>
            </div>
            <p className="mt-2 text-sm font-bold text-white leading-tight truncate" title={s.title}>{s.title}</p>
            <p className="text-xs text-[#B9BDD0]">{when(s)}{s.is_free ? " · free" : ""}</p>
          </a>
        ))}
      </div>
    </section>
  );
}
