"use client";
import { Title } from "@/lib/api";

/** The songs of a show, in set order. Songs that need a ticket show a lock until the viewer has one. */
export function TrackList({ tracks, current, accent, hasAccess, onPlay }: {
  tracks: Title[]; current?: string | null; accent: string; hasAccess: boolean; onPlay: (t: Title) => void;
}) {
  if (tracks.length === 0) return null;
  return (
    <section className="px-6 md:px-16 pb-12" aria-label="Songs in this show">
      <h2 className="text-lg font-bold text-white mb-4">The set <span className="text-[#7A7F96] font-normal text-sm">· {tracks.length} songs</span></h2>
      <ol className="divide-y divide-white/5 rounded-2xl border border-white/10 bg-[#111118] overflow-hidden max-w-4xl">
        {tracks.map((t) => {
          const here = t.id === current;
          const open = hasAccess || t.is_free;
          return (
            <li key={t.id}>
              <button onClick={() => onPlay(t)} aria-current={here || undefined}
                className="group w-full flex items-center gap-4 px-4 md:px-5 py-4 text-left hover:bg-white/5 transition-colors"
                style={here ? { background: `${accent}1f` } : undefined}>
                <span className="w-8 flex-none text-sm font-bold tabular-nums" style={{ color: accent }}>{t.track_no}</span>
                <span className="flex-1 min-w-0">
                  <span className="block text-white font-medium truncate">{t.title}</span>
                  <span className="block text-xs text-[#7A7F96] mt-0.5">
                    {[here ? "Now playing" : null, t.runtime_minutes ? `${t.runtime_minutes} min` : null, t.is_free ? "Free" : null].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <span className="flex-none text-lg text-[#7A7F96] group-hover:text-white" aria-label={open ? "Play" : "Needs a ticket"}>{open ? "▶" : "🔒"}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
