"use client";
import Link from "next/link";
import { useState } from "react";
import { api, Title } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { CAT_COLORS, LIVE_RED, categoryLabel, hasReplay, isOnAir, isPublished, isReplay, isUpcoming, shortDate } from "@/lib/live";

interface TitleCardProps {
  title: Title;
  size?: "sm" | "md" | "lg";
  /** Admins get a 🗑 on finished shows; called once it's taken off the site */
  onRemoved?: (id: string) => void;
}

export function TitleCard({ title, size = "md", onRemoved }: TitleCardProps) {
  const accent = CAT_COLORS[title.category] ?? "#3DCC7E";
  const role = useStore((s) => s.role);
  const [removing, setRemoving] = useState(false);
  const canRemove = role === "admin" && isReplay(title);

  async function remove(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (!window.confirm(`Remove "${title.title}" from ${isPublished(title) ? "Bazzy Live and Bazzy TV" : "Previous Shows"}? Ticket holders keep their access; you can restore it from the artist's livestreams page.`)) return;
    setRemoving(true);
    try {
      await api.live.remove(title.id);
      onRemoved?.(title.id);
    } catch (err: any) {
      alert(err.message ?? "Couldn't remove it");
    } finally {
      setRemoving(false);
    }
  }
  const w = size === "sm" ? "w-36" : size === "lg" ? "w-56" : "w-44";

  // A replay card plays the replay (or offers it, without a ticket); other cards open the show's page
  return (
    <Link href={`/watch/${title.slug}${hasReplay(title) ? "?play=1" : ""}`}>
      <div className={`${w} flex-shrink-0 group cursor-pointer`}>
        {/* Poster */}
        <div className="relative aspect-[2/3] rounded overflow-hidden bg-[#111118] mb-2">
          {title.poster_url ? (
            <img
              src={title.poster_url}
              alt={title.title}
              className="w-full h-full object-cover transition-transform group-hover:scale-105"
            />
          ) : (
            <div
              className="w-full h-full flex items-center justify-center text-4xl"
              style={{ background: `${accent}22` }}
            >
              🎬
            </div>
          )}
          {/* Category pill */}
          <span
            className="absolute top-2 left-2 max-w-[calc(100%-5rem)] truncate text-[9px] font-bold uppercase px-1.5 py-0.5 rounded text-black"
            style={{ background: accent }}
          >
            {categoryLabel(title.category)}
          </span>
          {/* Live / upcoming badge */}
          {isOnAir(title) ? (
            <span className="absolute top-2 right-2 text-[9px] font-bold text-white px-1.5 py-0.5 rounded flex items-center gap-1" style={{ background: LIVE_RED }}>
              <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" /> LIVE
            </span>
          ) : isUpcoming(title) ? (
            <span className="absolute top-2 right-2 whitespace-nowrap text-[9px] font-bold bg-black/70 text-white px-1.5 py-0.5 rounded">
              {shortDate(title.starts_at).toUpperCase()}
            </span>
          ) : hasReplay(title) ? (
            <span className="absolute top-2 right-2 whitespace-nowrap text-[9px] font-bold bg-black/70 text-white px-1.5 py-0.5 rounded">
              REPLAY
            </span>
          ) : title.is_free && (
            <span className="absolute top-2 right-2 text-[9px] font-bold bg-[#3DCC7E] text-black px-1.5 py-0.5 rounded">
              FREE
            </span>
          )}
          {!!title.track_count && (
            <span className="absolute bottom-2 left-2 text-[10px] font-bold bg-black/75 text-white px-2 py-0.5 rounded-full">{title.track_count} songs</span>
          )}
          {/* Admin: take a finished show off the site */}
          {canRemove && (
            <button onClick={remove} disabled={removing} aria-label="Remove from Previous Shows" title="Remove from Previous Shows"
              className="absolute bottom-2 right-2 z-10 w-8 h-8 rounded-full bg-black/75 border border-white/20 text-sm
                         flex items-center justify-center hover:bg-[#E33B3B] transition-colors disabled:opacity-50">
              {removing ? "…" : "🗑"}
            </button>
          )}
          {/* Hover overlay */}
          <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity
                          flex items-center justify-center">
            {isUpcoming(title)
              ? <span className="text-white text-xs font-bold">{title.is_free ? "See the show" : "Get ticket"}</span>
              : <span className="text-white text-3xl">▶</span>}
          </div>
        </div>

        {/* Meta */}
        <div>
          <p className="text-white text-sm font-medium leading-tight line-clamp-2 min-h-[2.5em] break-words group-hover:text-[#3DCC7E] transition-colors" title={title.title}>
            {title.title}
          </p>
          {title.performer_name && title.performer_name !== title.title && (
            <p className="text-[11px] text-[#B9BDD0] mt-0.5 line-clamp-1">{title.performer_name}</p>
          )}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-1 text-[11px] text-[#7A8095] [&>span]:whitespace-nowrap">
            {title.starts_at && <span>{shortDate(title.starts_at)}</span>}
            {title.runtime_minutes && <span>{title.runtime_minutes}m</span>}
            {title.rent_credits > 0 && !title.is_free && (
              <span className="text-[#F5C842]">{title.rent_credits}cr {isReplay(title) ? "replay" : "ticket"}</span>
            )}
            {title.is_free && isReplay(title) && <span className="text-[#3DCC7E]">Free</span>}
          </div>
          {/* Completion bar */}
          <div className="mt-1.5 h-0.5 bg-white/10 rounded overflow-hidden">
            <div
              className="h-full rounded"
              style={{
                width: `${title.completion_rate * 100}%`,
                background: accent,
              }}
            />
          </div>
        </div>
      </div>
    </Link>
  );
}
