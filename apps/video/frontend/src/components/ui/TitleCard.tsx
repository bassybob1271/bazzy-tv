"use client";
import Link from "next/link";
import { Title } from "@/lib/api";

const CAT_COLORS: Record<string, string> = {
  documentary: "#FF8A3D",
  romance: "#E8629A",
  crime: "#E05252",
  horror: "#9B72CF",
  new_releases: "#F5C842",
  concerts: "#E33B3B",
  comedy: "#3DCC7E",
  vintage_tv: "#D4A373",
  classics: "#C9A227",
};

interface TitleCardProps {
  title: Title;
  size?: "sm" | "md" | "lg" | "fill";
}

export function TitleCard({ title, size = "md" }: TitleCardProps) {
  const accent = CAT_COLORS[title.category] ?? "#FF8A3D";
  const w = size === "fill" ? "w-full" : size === "sm" ? "w-36" : size === "lg" ? "w-56" : "w-44";

  return (
    <Link href={`/watch/${title.slug}`}>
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
            className="absolute top-2 left-2 text-[9px] font-bold uppercase px-1.5 py-0.5 rounded text-black"
            style={{ background: accent }}
          >
            {title.category.replace("_", " ")}
          </span>
          {/* Free badge */}
          {title.is_free && (
            <span className="absolute top-2 right-2 text-[9px] font-bold bg-[#3DCC7E] text-black px-1.5 py-0.5 rounded">
              FREE
            </span>
          )}
          {!!title.track_count && (
            <span className="absolute bottom-2 right-2 text-[10px] font-bold bg-black/75 text-white px-2 py-0.5 rounded-full">{title.track_count} songs</span>
          )}
          {/* Hover overlay */}
          <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity
                          flex items-center justify-center">
            <span className="text-white text-3xl">▶</span>
          </div>
        </div>

        {/* Meta */}
        <div>
          <p title={title.title} className="text-white text-sm font-medium leading-tight truncate group-hover:text-[#FF8A3D] transition-colors">
            {title.title}
          </p>
          <div className="flex items-center gap-2 mt-1 text-[11px] text-[#7A8095]">
            {title.year && <span>{title.year}</span>}
            {title.runtime_minutes && <span>{title.runtime_minutes}m</span>}
            {title.rent_credits > 0 && !title.is_free && (
              <span className="text-[#F5C842]">{title.rent_credits}cr rent</span>
            )}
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
