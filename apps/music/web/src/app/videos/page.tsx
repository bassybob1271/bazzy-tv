"use client";
import { useEffect, useState } from "react";
import { api, Video } from "@/lib/api";
import { VideoStage, VideoThumb } from "@/components/music/VideoPlayer";
import { PageHero } from "@/components/music/Hero";

export default function Videos() {
  const [shows, setShows] = useState<Video[]>([]);
  const [videos, setVideos] = useState<Video[]>([]);
  const [cur, setCur] = useState<Video | null>(null);
  const [tab, setTab] = useState<"all" | "live" | "videos">("all");

  useEffect(() => {
    api.music.home().then((h) => {
      setShows(h.shows);
      setVideos(h.videos);
      setCur(h.shows.find((s) => s.live_state === "ON_AIR") ?? h.videos[0] ?? h.shows[0] ?? null);
    }).catch(() => {});
  }, []);

  const list = tab === "live" ? shows : tab === "videos" ? videos : [...shows, ...videos];
  return (
    <div>
      <PageHero photo={3} eyebrow="Watch" title={<>Videos &amp; concerts</>}
        lede={<>Artists&apos; music videos, plus shows from BazzyLive: free previews while they&apos;re on air, replays after.</>} />
      <div className="max-w-6xl mx-auto px-4 md:px-8">
      <VideoStage video={cur} />
      <div className="mt-8 flex gap-2 mb-5" role="tablist">
        {([["all", "All"], ["live", "BazzyLive shows"], ["videos", "Music videos"]] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                  className={`rounded-full px-4 py-1.5 text-sm ${tab === k ? "bg-[#E8629A] text-black font-bold" : "border border-white/15 text-[#B9BDD0]"}`}>
            {l}
          </button>
        ))}
      </div>
      {list.length === 0 ? <p className="text-[#7A7F96] text-sm">Nothing here yet.</p> : (
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-5">
          {list.map((v) => <VideoThumb key={v.id} video={v} active={cur?.id === v.id} onClick={() => { setCur({ ...v, picked: true }); window.scrollTo({ top: 0, behavior: "smooth" }); }} />)}
        </div>
      )}
      </div>
    </div>
  );
}
