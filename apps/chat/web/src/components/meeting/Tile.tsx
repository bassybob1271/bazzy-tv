"use client";
import { useEffect, useRef } from "react";
import { LocalVideoTrack, Participant, Track, VideoTrack } from "livekit-client";
import { facingOf } from "@/lib/camera";

export function initials(name: string) {
  return name.replace(/\(guest\)/, "").trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "?";
}

export function hue(id: string) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

export function isHost(p: Participant) {
  try { return !!JSON.parse(p.metadata || "{}").host; } catch { return false; }
}

/** One person's video (or their initials), with name, mic state, speaking ring and raised hand. */
export function Tile({
  participant, source = Track.Source.Camera, speaking, hand, big, local, version,
}: {
  participant: Participant;
  source?: Track.Source;
  speaking?: boolean;
  hand?: boolean;
  big?: boolean;
  local?: boolean;
  version: number; // re-render when tracks change
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const pub = participant.getTrackPublication(source);
  const track = pub && !pub.isMuted ? (pub.track as VideoTrack | undefined) : undefined;
  const isScreen = source === Track.Source.ScreenShare;
  // Your own front camera shows like a mirror; the back camera shows the room as it is (signs read right)
  const mirrored = local && !isScreen && track instanceof LocalVideoTrack && facingOf(track) === "user";
  const micOff = !participant.isMicrophoneEnabled;
  const name = participant.name || participant.identity;

  useEffect(() => {
    const el = ref.current;
    if (!el || !track) return;
    track.attach(el);
    return () => { track.detach(el); };
  }, [track, version]);

  return (
    <div
      className={`relative w-full h-full min-h-0 rounded-2xl overflow-hidden bg-[#111118] transition-shadow ${
        speaking && !isScreen ? "ring-[3px] ring-[#F5C842] shadow-[0_0_30px_-6px_rgba(245,200,66,.6)]" : "ring-1 ring-white/8"
      }`}
      style={track ? undefined : { background: `linear-gradient(135deg, hsl(${hue(participant.identity)} 40% 20%), #0d0f17)` }}
    >
      {track ? (
        <video
          ref={ref}
          autoPlay
          playsInline
          muted
          className={`absolute inset-0 w-full h-full ${isScreen ? "object-contain bg-black" : "object-cover"} ${mirrored ? "-scale-x-100" : ""}`}
        />
      ) : (
        <div className="absolute inset-0 grid place-items-center">
          <span className={`${big ? "w-28 h-28 text-4xl" : "w-16 h-16 text-xl"} rounded-full grid place-items-center font-black bg-black/40 text-white`}>
            {initials(name)}
          </span>
        </div>
      )}

      {hand && (
        <span className="absolute top-2 left-2 px-2 py-1 rounded-lg bg-[#F5C842] text-black text-sm font-bold animate-bounce">✋</span>
      )}

      <div className="absolute left-2 bottom-2 right-2 flex items-center gap-1.5">
        <span className="max-w-full truncate text-xs font-medium px-2 py-1 rounded-md bg-black/60 backdrop-blur">
          {isScreen ? `${name}'s screen` : name}
          {local && !isScreen ? " (you)" : ""}
          {isHost(participant) && !isScreen ? <span className="ml-1 text-[#F5C842]">· host</span> : null}
        </span>
        {!isScreen && micOff && (
          <span title="Muted" className="flex-none w-6 h-6 grid place-items-center rounded-md bg-[#E05252]/90 text-[11px]">🔇</span>
        )}
      </div>
    </div>
  );
}
