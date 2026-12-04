"use client";
/**
 * Bazzy Live — a finished show's replay.
 * Asks the API where to play it (ticket holders get a signed link to the replay built
 * from the show's recording), then hands that to the regular VideoPlayer.
 */
import { useEffect, useState } from "react";
import { api, apiUrl, Title } from "@/lib/api";
import { VideoPlayer } from "@/components/player/VideoPlayer";

export function ReplayPlayer({ title, onComplete }: { title: Title; onComplete?: () => void }) {
  const [src, setSrc] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let cancelled = false;
    setSrc(null);
    setMessage("");
    api.live.playback(title.id)
      .then((pb) => {
        if (cancelled) return;
        if (pb.hls_url) setSrc(apiUrl(pb.hls_url));
        else setMessage("The replay is still being made. Check back in a few minutes.");
      })
      .catch((e) => { if (!cancelled) setMessage(e.message ?? "Couldn't open the replay."); });
    return () => { cancelled = true; };
  }, [title.id]);

  if (!src) {
    return (
      <div className="relative bg-black aspect-video w-full flex items-center justify-center text-center p-6">
        {message ? <p className="text-sm text-white">{message}</p>
          : <div className="w-10 h-10 rounded-full border-2 border-white/20 border-t-white animate-spin" />}
      </div>
    );
  }
  return <VideoPlayer title={{ ...title, hls_manifest_url: src }} onComplete={onComplete} />;
}
