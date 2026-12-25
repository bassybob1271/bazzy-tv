"use client";
import { useEffect, useRef, useState } from "react";
import { createLocalVideoTrack, LocalVideoTrack, Room } from "livekit-client";
import type { Meeting } from "@/lib/api";
import { canFlipCamera, Facing, facingOf } from "@/lib/camera";
import { copyText } from "@/lib/share";
import { fromNow, meetingWhen } from "@/lib/invite";
import { googleCalendarUrl, icsUrl } from "@/lib/calendar";

export interface JoinChoices { name: string; mic: boolean; cam: boolean; micId?: string; camId?: string; camFacing?: Facing }

/** The lobby: check your camera and mic, pick devices, and (as a guest) say who you are. */
export function PreJoin({
  meeting, signedIn, memberName, onJoin, busy, error,
}: {
  meeting: Meeting;
  signedIn: boolean;
  memberName: string | null;
  onJoin: (c: JoinChoices) => void;
  busy: boolean;
  error: string;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [cam, setCam] = useState(true);
  const [mic, setMic] = useState(true);
  const [name, setName] = useState("");
  const [cams, setCams] = useState<MediaDeviceInfo[]>([]);
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [camId, setCamId] = useState<string>();
  const [camFacing, setCamFacing] = useState<Facing>();   // set by the flip button, instead of a camera picked by name
  const [showing, setShowing] = useState<Facing>("user");
  const [canFlip, setCanFlip] = useState(false);
  const [micId, setMicId] = useState<string>();
  const [camError, setCamError] = useState("");
  const [idCopied, setIdCopied] = useState(false);
  const trackRef = useRef<LocalVideoTrack | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      trackRef.current?.stop();
      trackRef.current = null;
      if (!cam) return;
      try {
        const t = await createLocalVideoTrack({ deviceId: camId, facingMode: camFacing, resolution: { width: 1280, height: 720 } });
        if (cancelled) { t.stop(); return; }
        trackRef.current = t;
        if (videoRef.current) t.attach(videoRef.current);
        setCamError("");
        setShowing(facingOf(t));
        canFlipCamera().then((can) => { if (!cancelled) setCanFlip(can); });
        const [v, a] = await Promise.all([Room.getLocalDevices("videoinput"), Room.getLocalDevices("audioinput")]);
        if (!cancelled) { setCams(v); setMics(a); }
      } catch (e: any) {
        if (cancelled) return;
        const n = String(e?.name ?? "");
        setCamError(
          n === "NotReadableError" || n === "AbortError" || n === "TrackStartError"
            ? "Your camera is busy: another tab or app is using it (another Chat tab, FaceTime, Zoom, OBS). Close it, then turn the camera on again."
            : n === "NotFoundError" || n === "OverconstrainedError" || n === "DevicesNotFoundError"
            ? "No camera found on this device. Plug one in, or join with your camera off."
            : n === "NotAllowedError" || n === "SecurityError" || n === "PermissionDeniedError"
            ? "Camera permission is off for this browser. Allow camera and microphone for chat.bazzy.tv in the browser's site settings (and in your device's privacy settings), then reload."
            : "The camera didn't start. Turn it off and on again, or reload the page.",
        );
      }
    })();
    return () => { cancelled = true; };
  }, [cam, camId, camFacing]);

  useEffect(() => () => { trackRef.current?.stop(); }, []);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    trackRef.current?.stop();
    trackRef.current = null;
    onJoin({ name: name.trim(), mic, cam, micId, camId, camFacing });
  };

  const guestBlocked = !signedIn && !meeting.guests_allowed;

  // A scheduled meeting waits for its time: guests can join from opens_at (10 minutes before);
  // the host sees the same countdown but may start early.
  const [now, setNow] = useState(() => Date.now());
  const opensAt = meeting.opens_at ? new Date(meeting.opens_at).getTime() : null;
  const waiting = opensAt !== null && now < opensAt && !meeting.ended;
  const [startEarly, setStartEarly] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [waiting]);
  const left = opensAt !== null ? Math.max(0, opensAt - now) : 0;
  const countdown = (() => {
    const s = Math.floor(left / 1000), d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    if (d > 0) return `${d}d ${h}h ${m}m`;
    if (h > 0) return `${h}h ${m}m ${String(sec).padStart(2, "0")}s`;
    return `${m}:${String(sec).padStart(2, "0")}`;
  })();
  const locked = waiting && !(meeting.is_host && startEarly);
  const opensLabel = opensAt ? new Date(opensAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
  const sel = "w-full h-10 bg-[#07070A] border border-white/10 rounded-lg px-3 text-sm focus:outline-none focus:border-[#F5C842] [color-scheme:dark]";

  return (
    <div className="min-h-screen grid place-items-center px-4 py-10 bg-[radial-gradient(ellipse_at_30%_0%,rgba(245,200,66,.12),transparent_60%)]">
      <div className="w-full max-w-5xl grid lg:grid-cols-[1.4fr_1fr] gap-8 items-center fade-up">
        <div>
          <div className="relative aspect-video rounded-2xl overflow-hidden bg-[#111118] ring-1 ring-white/10">
            {cam && !camError ? (
              <video ref={videoRef} autoPlay playsInline muted className={`absolute inset-0 w-full h-full object-cover ${showing === "user" ? "-scale-x-100" : ""}`} />
            ) : (
              <div className="absolute inset-0 grid place-items-center text-sm text-[#B9BDD0] px-6 text-center">
                {camError || "Camera is off"}
              </div>
            )}
            <div className="absolute bottom-3 inset-x-0 flex justify-center gap-3">
              <button type="button" onClick={() => setMic((v) => !v)}
                className={`w-12 h-12 rounded-full grid place-items-center text-lg ${mic ? "bg-white/15 hover:bg-white/25" : "bg-[#E05252]"}`}
                aria-label={mic ? "Turn microphone off" : "Turn microphone on"}>{mic ? "🎙" : "🔇"}</button>
              <button type="button" onClick={() => setCam((v) => !v)}
                className={`w-12 h-12 rounded-full grid place-items-center text-lg ${cam ? "bg-white/15 hover:bg-white/25" : "bg-[#E05252]"}`}
                aria-label={cam ? "Turn camera off" : "Turn camera on"}>{cam ? "🎥" : "🚫"}</button>
              {canFlip && cam && !camError && (
                <button type="button" onClick={() => { setCamId(undefined); setCamFacing(showing === "user" ? "environment" : "user"); }}
                  className="w-12 h-12 rounded-full grid place-items-center text-lg bg-white/15 hover:bg-white/25"
                  aria-label="Flip camera" title="Flip camera">🔄</button>
              )}
            </div>
          </div>
          {(cams.length > 0 || mics.length > 0) && (
            <div className="grid sm:grid-cols-2 gap-3 mt-4">
              <select className={sel} value={camId ?? ""} onChange={(e) => { setCamFacing(undefined); setCamId(e.target.value || undefined); }} aria-label="Camera">
                <option value="">Default camera</option>
                {cams.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || "Camera"}</option>)}
              </select>
              <select className={sel} value={micId ?? ""} onChange={(e) => setMicId(e.target.value || undefined)} aria-label="Microphone">
                <option value="">Default microphone</option>
                {mics.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || "Microphone"}</option>)}
              </select>
            </div>
          )}
        </div>

        <form onSubmit={submit} className="text-center lg:text-left">
          <p className="text-xs uppercase tracking-[.14em] font-bold text-[#F5C842] mb-2">Bazzy Chat</p>
          <h1 className="text-3xl md:text-4xl font-black tracking-tight mb-2">{meeting.title}</h1>
          {meeting.starts_at && !meeting.ended && (
            <p className="inline-flex items-center gap-2 text-sm font-semibold text-[#F5C842] bg-[#F5C842]/10 border border-[#F5C842]/30 rounded-full px-3 py-1 mb-3">
              🗓 {meetingWhen(meeting)} <span className="text-[#E9D9A0] font-normal">· {fromNow(meeting)}</span>
            </p>
          )}
          {meeting.starts_at && !meeting.ended && waiting && (
            <div className="flex flex-wrap justify-center lg:justify-start gap-2 mb-3">
              <a href={googleCalendarUrl(meeting) ?? "#"} target="_blank" rel="noopener noreferrer"
                className="text-xs px-3 py-1.5 rounded-full border border-[#F5C842]/40 text-[#F5C842] hover:bg-[#F5C842]/10">+ Google Calendar</a>
              <a href={icsUrl(meeting) ?? "#"}
                className="text-xs px-3 py-1.5 rounded-full border border-[#F5C842]/40 text-[#F5C842] hover:bg-[#F5C842]/10">+ Apple / Outlook</a>
            </div>
          )}
          <p className="text-sm text-[#B9BDD0] mb-7">Hosted by {meeting.host_name} · <button type="button" title="Copy meeting ID"
            onClick={async () => { if ((await copyText(meeting.code, "Meeting ID:")) === "copied") { setIdCopied(true); setTimeout(() => setIdCopied(false), 1600); } }}
            className="font-mono text-[#F5C842] hover:underline">{idCopied ? "ID copied ✓" : `${meeting.code} ⧉`}</button></p>

          {meeting.ended ? (
            <p className="text-[#E9D9A0]">This meeting has ended.</p>
          ) : guestBlocked ? (
            <div className="space-y-3">
              <p className="text-sm text-[#B9BDD0]">This meeting is for Bazzy members. Sign in to join.</p>
              <a href={`/auth/login?redirect=${encodeURIComponent(`/m/${meeting.code}`)}`}
                className="inline-block h-12 leading-[3rem] px-8 rounded-full bg-[#F5C842] text-black font-bold hover:bg-[#FFD966]">Sign in</a>
            </div>
          ) : (
            <>
              {signedIn ? (
                <p className="text-sm text-[#B9BDD0] mb-5">Joining as <span className="text-white font-semibold">{memberName ?? "you"}</span></p>
              ) : (
                <div className="mb-5">
                  <input value={name} onChange={(e) => setName(e.target.value)} maxLength={50} required placeholder="Your name"
                    aria-label="Your name"
                    className="w-full h-12 bg-[#07070A] border border-white/15 rounded-full px-5 text-sm focus:outline-none focus:border-[#F5C842]" />
                  <p className="text-xs text-[#7A7F96] mt-2">
                    Joining as a guest. <a className="text-[#F5C842] hover:underline" href={`/auth/login?redirect=${encodeURIComponent(`/m/${meeting.code}`)}`}>Sign in</a> to use your Bazzy name.
                  </p>
                </div>
              )}
              {waiting && (
                <div className="mb-5 rounded-2xl border border-[#F5C842]/30 bg-[#F5C842]/5 p-4">
                  <p className="text-xs uppercase tracking-[.14em] text-[#E9D9A0] mb-1">Doors open in</p>
                  <p className="text-4xl font-black text-[#F5C842] tabular-nums" aria-live="polite">{countdown}</p>
                  <p className="text-xs text-[#B9BDD0] mt-2">
                    You can join from {opensLabel}, 10 minutes before the start. Keep this page open: the button unlocks by itself.
                  </p>
                </div>
              )}
              <button disabled={busy || locked || (!signedIn && !name.trim())}
                className="w-full sm:w-auto h-12 px-10 rounded-full bg-[#F5C842] text-black font-bold hover:bg-[#FFD966] disabled:opacity-50">
                {busy ? "Joining…" : locked ? `Opens at ${opensLabel}` : meeting.is_host ? "Start meeting" : "Join now"}
              </button>
              {waiting && meeting.is_host && !startEarly && (
                <button type="button" onClick={() => setStartEarly(true)}
                  className="block mx-auto lg:mx-0 mt-3 text-sm text-[#B9BDD0] hover:text-white underline underline-offset-4">
                  You're the host: start early anyway
                </button>
              )}
              {error && <p className="mt-4 text-sm text-[#E05252]">{error}</p>}
            </>
          )}
        </form>
      </div>
    </div>
  );
}
