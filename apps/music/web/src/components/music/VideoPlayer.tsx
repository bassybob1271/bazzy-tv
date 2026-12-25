"use client";
import { useEffect, useRef, useState } from "react";
import { Video } from "@/lib/api";

/** YouTube / Vimeo links become their embed; .m3u8 plays with hls.js; anything else as a plain video. */
function embedFor(url: string): string | null {
  try {
    const u = new URL(url);
    const h = u.hostname.replace(/^www\.|^m\./, "");
    if (h === "youtube.com" && u.searchParams.get("v")) return `https://www.youtube-nocookie.com/embed/${u.searchParams.get("v")}?autoplay=1`;
    if (h === "youtube.com" && u.pathname.startsWith("/shorts/")) return `https://www.youtube-nocookie.com/embed/${u.pathname.split("/")[2]}?autoplay=1`;
    if (h === "youtu.be") return `https://www.youtube-nocookie.com/embed${u.pathname}?autoplay=1`;
    if (h === "vimeo.com" && /^\/\d+/.test(u.pathname)) return `https://player.vimeo.com/video${u.pathname.match(/^\/\d+/)![0]}?autoplay=1`;
  } catch {}
  return null;
}

/** The video's own picture, or YouTube's still of it. */
function thumbFor(video: Video): string | null {
  if (video.thumbnail || !video.url) return video.thumbnail ?? null;
  const id = embedFor(video.url)?.match(/youtube-nocookie\.com\/embed\/([\w-]+)/)?.[1];
  return id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : null;
}

function Hls({ src, poster }: { src: string; poster?: string | null }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current!;
    let hls: any;
    if (v.canPlayType("application/vnd.apple.mpegurl")) {
      v.src = src;
    } else {
      import("hls.js").then(({ default: H }) => {
        if (!H.isSupported()) return;
        hls = new H({ lowLatencyMode: true });
        hls.loadSource(src);
        hls.attachMedia(v);
      });
    }
    v.play().catch(() => {});
    return () => hls?.destroy();
  }, [src]);
  return <video ref={ref} controls playsInline poster={poster ?? undefined} className="w-full h-full bg-black" />;
}

/** The big player. Nothing plays, or even loads, until someone presses play here or picks a video from the list. */
export function VideoStage({ video }: { video: Video | null }) {
  const [started, setStarted] = useState<string | null>(null);
  if (!video) {
    return <div className="aspect-video rounded-xl bg-[#111118] grid place-items-center text-[#7A7F96] text-sm">Pick a video or a show</div>;
  }
  const onAir = video.live_state === "ON_AIR";
  const playing = video.picked || started === video.id;
  const canPlay = video.source === "bazzy_live" ? onAir && !!video.preview_hls_url : !!video.url;
  const poster = thumbFor(video);
  let body: React.ReactNode;
  if (canPlay && !playing) {
    body = (
      <button onClick={() => setStarted(video.id)} aria-label={`Play ${video.title}`} className="relative block w-full h-full group">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {poster && <img src={poster} alt="" className="absolute inset-0 w-full h-full object-cover opacity-80 group-hover:opacity-100 transition" />}
        <span className="absolute inset-0 grid place-items-center">
          <span className="w-16 h-16 rounded-full bg-[#E8629A] text-black grid place-items-center text-2xl pl-1 shadow-lg group-hover:scale-105 transition-transform">▶</span>
        </span>
      </button>
    );
  } else if (video.source === "bazzy_live") {
    body = onAir && video.preview_hls_url ? (
      <Hls src={video.preview_hls_url} poster={video.thumbnail} />
    ) : (
      <a href={video.url ?? "#"} className="relative block w-full h-full group">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {video.thumbnail && <img src={video.thumbnail} alt="" className="absolute inset-0 w-full h-full object-cover opacity-60 group-hover:opacity-80 transition" />}
        <div className="absolute inset-0 grid place-items-center">
          <span className="rounded-full bg-[#E05252] px-5 py-2.5 text-sm font-bold">
            {video.live_state === "SCHEDULED" ? "Get tickets on BazzyLive" : "Watch the replay on BazzyLive"} →
          </span>
        </div>
      </a>
    );
  } else if (video.url) {
    const e = embedFor(video.url);
    body = e ? (
      <iframe src={e} title={video.title} className="w-full h-full" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen />
    ) : video.url.includes(".m3u8") ? (
      <Hls src={video.url} poster={video.thumbnail} />
    ) : (
      <video src={video.url} controls autoPlay playsInline poster={video.thumbnail ?? undefined} className="w-full h-full bg-black" />
    );
  }
  return (
    <div>
      <div className="aspect-video rounded-xl overflow-hidden bg-black relative">
        {onAir && <span className="absolute top-3 left-3 z-10 rounded bg-[#E05252] px-2 py-0.5 text-[11px] font-bold tracking-wider">● LIVE · FREE PREVIEW</span>}
        {body}
      </div>
      <div className="mt-3 flex items-start justify-between gap-4">
        <div>
          <h3 className="font-bold">{video.title}</h3>
          <p className="text-xs text-[#B9BDD0]">
            {video.kind === "concert" ? "Concert" : "Music video"}
            {video.performer ? ` · ${video.performer}` : video.artist ? ` · ${video.artist.name}` : ""}
            {video.venue ? ` · ${video.venue}` : ""}
            {video.starts_at ? ` · ${new Date(video.starts_at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}` : ""}
          </p>
        </div>
        {video.source === "bazzy_live" && video.url && (
          <a href={video.url} className="flex-shrink-0 text-xs px-3 py-1.5 rounded-full border border-white/20 hover:border-white/40">Open on BazzyLive</a>
        )}
      </div>
    </div>
  );
}

export function VideoThumb({ video, active, onClick }: { video: Video; active?: boolean; onClick: () => void }) {
  const [err, setErr] = useState(false);
  const thumb = thumbFor(video);
  return (
    <button onClick={onClick} className={`text-left group w-full ${active ? "opacity-100" : "opacity-90 hover:opacity-100"}`}>
      <div className={`aspect-video rounded-lg overflow-hidden bg-[#16161F] relative ring-2 ${active ? "ring-[#E8629A]" : "ring-transparent"}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {thumb && !err && <img src={thumb} alt="" onError={() => setErr(true)} className="w-full h-full object-cover group-hover:scale-105 transition-transform" />}
        {video.live_state === "ON_AIR" && <span className="absolute top-2 left-2 rounded bg-[#E05252] px-1.5 py-0.5 text-[10px] font-bold">● LIVE</span>}
        {video.live_state === "SCHEDULED" && <span className="absolute top-2 left-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-bold">COMING UP</span>}
        <span className="absolute bottom-2 right-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] uppercase tracking-wider">
          {video.source === "bazzy_live" ? "BazzyLive" : video.kind === "concert" ? "Concert" : "Video"}
        </span>
      </div>
      <div className="mt-2 text-sm font-medium line-clamp-1">{video.title}</div>
      <div className="text-xs text-[#7A7F96] line-clamp-1">{video.performer || video.artist?.name || ""}</div>
    </button>
  );
}
