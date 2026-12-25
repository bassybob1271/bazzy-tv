"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AudioPresets, DisconnectReason, LocalAudioTrack, LocalParticipant, LocalVideoTrack, Participant, RemoteParticipant, RemoteTrack,
  Room, RoomEvent, Track, VideoPresets,
} from "livekit-client";
import { api, JoinPass, Meeting } from "@/lib/api";
import { canFlipCamera, flipCamera } from "@/lib/camera";
import { copyText } from "@/lib/share";
import { shareMeeting } from "@/lib/invite";
import { Tile, initials, hue, isHost } from "./Tile";
import type { JoinChoices } from "./PreJoin";
import { KeepGoing, TimeBadge, useMeetingTime } from "./MeetingClock";

type ChatMsg = { id: string; from: string; name: string; text: string; ts: number; mine?: boolean };
type Panel = "chat" | "people" | null;
export type EndReason = "left" | "ended" | "removed" | "lost" | "timeup";

const enc = new TextEncoder();
const dec = new TextDecoder();

// Normal calls: the browser's echo/noise filters on. Music mode: off, full-band stereo, no packet-saving tricks.
const VOICE = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
const MUSIC = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 };

/** Turns the call filters on or off without reopening the microphone. False if this browser didn't really
 *  do it (some accept the change and ignore it, or leave the mic silent), so the caller can reopen it instead. */
async function setMicFilters(mic: MediaStreamTrack, filters: typeof VOICE): Promise<boolean> {
  try {
    await mic.applyConstraints(filters);
    await new Promise((r) => setTimeout(r, 300));
    return mic.readyState === "live" && !mic.muted && mic.getSettings().echoCancellation === filters.echoCancellation;
  } catch {
    return false;
  }
}

function useClock(since: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const s = Math.max(0, Math.floor((now - since) / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return `${h ? `${h}:` : ""}${String(m).padStart(h ? 2 : 1, "0")}:${String(sec).padStart(2, "0")}`;
}

function gridCols(n: number) {
  if (n <= 1) return "grid-cols-1";
  if (n <= 4) return "grid-cols-1 sm:grid-cols-2";
  if (n <= 9) return "grid-cols-2 md:grid-cols-3";
  if (n <= 16) return "grid-cols-2 md:grid-cols-4";
  return "grid-cols-3 md:grid-cols-5";
}

function CtrlButton({
  on = true, danger, active, label, icon, onClick, disabled,
}: { on?: boolean; danger?: boolean; active?: boolean; label: string; icon: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={`group flex flex-col items-center gap-1 disabled:opacity-40`}
    >
      <span className={`w-12 h-12 rounded-full grid place-items-center text-lg transition-colors ${
        danger ? "bg-[#E05252] hover:bg-[#F06262]"
        : active ? "bg-[#F5C842] text-black hover:bg-[#FFD966]"
        : on ? "bg-white/10 hover:bg-white/20" : "bg-[#E05252]/90 hover:bg-[#E05252]"
      }`}>{icon}</span>
      <span className="hidden md:block text-[10px] text-[#B9BDD0] group-hover:text-white whitespace-nowrap">{label}</span>
    </button>
  );
}

export function MeetingRoom({
  pass, choices, onEnd,
}: { pass: JoinPass; choices: JoinChoices; onEnd: (r: EndReason) => void }) {
  const roomRef = useRef<Room | null>(null);
  const audioBox = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<Room | null>(null);
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  const [meeting, setMeeting] = useState<Meeting>(pass.meeting);
  const [panel, setPanel] = useState<Panel>(null);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [unread, setUnread] = useState(0);
  const [draft, setDraft] = useState("");
  const [hands, setHands] = useState<Record<string, boolean>>({});
  const [speakers, setSpeakers] = useState<Set<string>>(new Set());
  const [musicMode, setMusicMode] = useState(false);
  const [needsAudioClick, setNeedsAudioClick] = useState(false);
  const [toast, setToast] = useState("");
  const [copied, setCopied] = useState(false);
  const [connecting, setConnecting] = useState(true);
  const [error, setError] = useState("");
  const startedAt = useRef(Date.now());
  const clock = useClock(startedAt.current);
  const panelRef = useRef<Panel>(null);
  panelRef.current = panel;
  const endReason = useRef<EndReason>("left");
  const connected = useRef(false);
  const { time, setTime, left, graceLeft } = useMeetingTime(pass.meeting.code, pass.time);
  const timeUp = useRef(false);
  timeUp.current = !!time && !time.unlimited && left === 0;
  const [addTime, setAddTime] = useState(false);
  const [canFlip, setCanFlip] = useState(false);
  const [flipping, setFlipping] = useState(false);
  const switchingMusic = useRef(false);

  const flash = (t: string) => { setToast(t); setTimeout(() => setToast(""), 3500); };

  // ── connect ──────────────────────────────────────────────────────────────
  useEffect(() => {
    const r = new Room({
      adaptiveStream: true,
      dynacast: true,
      videoCaptureDefaults: { deviceId: choices.camId, facingMode: choices.camFacing, resolution: VideoPresets.h720.resolution },
      audioCaptureDefaults: { deviceId: choices.micId, ...VOICE },
      publishDefaults: { simulcast: true, videoCodec: "vp8" },
    });
    roomRef.current = r;

    const onTrack = (track: RemoteTrack) => {
      if (track.kind === Track.Kind.Audio) {
        const el = track.attach();
        el.dataset.sid = track.sid ?? "";
        audioBox.current?.appendChild(el);
      }
      bump();
    };
    const offTrack = (track: RemoteTrack) => { track.detach().forEach((el) => el.remove()); bump(); };

    r.on(RoomEvent.TrackSubscribed, onTrack)
      .on(RoomEvent.TrackUnsubscribed, offTrack)
      .on(RoomEvent.ParticipantConnected, (p: RemoteParticipant) => { bump(); flash(`${p.name || "Someone"} joined`); })
      .on(RoomEvent.ParticipantDisconnected, (p: RemoteParticipant) => {
        bump();
        setHands((h) => { const n = { ...h }; delete n[p.identity]; return n; });
      })
      .on(RoomEvent.TrackMuted, bump).on(RoomEvent.TrackUnmuted, bump)
      .on(RoomEvent.LocalTrackPublished, bump).on(RoomEvent.LocalTrackUnpublished, bump)
      .on(RoomEvent.TrackPublished, bump).on(RoomEvent.TrackUnpublished, bump)
      .on(RoomEvent.ParticipantMetadataChanged, bump)
      .on(RoomEvent.ActiveSpeakersChanged, (ps: Participant[]) => setSpeakers(new Set(ps.map((p) => p.identity))))
      .on(RoomEvent.AudioPlaybackStatusChanged, () => setNeedsAudioClick(!r.canPlaybackAudio))
      .on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => {
        if (!participant) return;
        let data: any;
        try { data = JSON.parse(dec.decode(payload)); } catch { return; }
        if (topic === "chat" && typeof data.text === "string") {
          setMessages((m) => [...m.slice(-300), { id: data.id ?? crypto.randomUUID(), from: participant.identity, name: participant.name || "Guest", text: data.text.slice(0, 2000), ts: Date.now() }]);
          if (panelRef.current !== "chat") setUnread((u) => u + 1);
        } else if (topic === "hand") {
          setHands((h) => ({ ...h, [participant.identity]: !!data.raised }));
          if (data.raised) flash(`✋ ${participant.name || "Someone"} raised a hand`);
        } else if (topic === "hello") {
          // a newcomer asks who has a hand up
          const me = r.localParticipant;
          setHands((h) => {
            if (h[me.identity]) me.publishData(enc.encode(JSON.stringify({ raised: true })), { reliable: true, topic: "hand", destinationIdentities: [participant.identity] });
            return h;
          });
        }
      })
      .on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
        if (!connected.current) return;   // a failed first connect is reported by connect() below, with its reason
        if (reason === DisconnectReason.ROOM_DELETED) endReason.current = timeUp.current ? "timeup" : "ended";
        else if (reason === DisconnectReason.PARTICIPANT_REMOVED) endReason.current = "removed";
        else if (reason !== DisconnectReason.CLIENT_INITIATED) endReason.current = "lost";
        onEnd(endReason.current);
      });

    (async () => {
      try {
        await r.connect(pass.url, pass.token);
        connected.current = true;
        setRoom(r);
        setConnecting(false);
        await Promise.allSettled([
          r.localParticipant.setMicrophoneEnabled(choices.mic),
          r.localParticipant.setCameraEnabled(choices.cam),
        ]);
        r.localParticipant.publishData(enc.encode("{}"), { reliable: true, topic: "hello" });
        setNeedsAudioClick(!r.canPlaybackAudio);
        bump();
      } catch (e: any) {
        setConnecting(false);
        const msg = String(e?.message ?? "");
        setError(
          /401|unauthori|invalid token|signature/i.test(msg)
            ? "The meeting server turned down this pass. The LiveKit key or secret on the server doesn't match the project."
            : /could not establish|failed to fetch|websocket|network|timeout/i.test(msg)
            ? "Couldn't reach the meeting server from this network. Try Wi-Fi or mobile data, or another browser."
            : `Couldn't connect to the meeting${msg ? `: ${msg}` : "."}`,
        );
      }
    })();

    const leaveOnClose = () => { r.disconnect(); };
    window.addEventListener("beforeunload", leaveOnClose);
    return () => {
      window.removeEventListener("beforeunload", leaveOnClose);
      r.removeAllListeners();
      r.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── derived ──────────────────────────────────────────────────────────────
  const lp: LocalParticipant | undefined = room?.localParticipant;
  const everyone: Participant[] = useMemo(
    () => (room ? [room.localParticipant, ...Array.from(room.remoteParticipants.values())] : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [room, version],
  );
  const sharer = everyone.find((p) => p.isScreenShareEnabled);
  const amHost = pass.is_host;

  // ── actions ──────────────────────────────────────────────────────────────
  const toggleMic = async () => {
    if (!lp) return;
    await lp.setMicrophoneEnabled(!lp.isMicrophoneEnabled).catch(() => flash("Microphone blocked: allow it in your browser"));
    bump();
  };
  const toggleCam = async () => {
    if (!lp) return;
    await lp.setCameraEnabled(!lp.isCameraEnabled).catch(() => flash("Camera blocked: allow it in your browser"));
    bump();
  };
  const camOn = !!lp?.isCameraEnabled;
  useEffect(() => {
    if (camOn) canFlipCamera().then(setCanFlip);   // cameras are only listed once one is allowed
  }, [camOn]);
  const flip = async () => {
    const track = lp?.getTrackPublication(Track.Source.Camera)?.track;
    if (flipping || !(track instanceof LocalVideoTrack)) return;
    setFlipping(true);
    await flipCamera(track).catch(() => flash("Couldn't switch cameras. Another app may be using one."));
    setFlipping(false);
    bump();
  };
  const toggleShare = async () => {
    if (!lp) return;
    if (sharer && sharer !== lp) return flash(`${sharer.name} is sharing. Ask them to stop first.`);
    try {
      await lp.setScreenShareEnabled(!lp.isScreenShareEnabled, { audio: true, resolution: VideoPresets.h1080.resolution, contentHint: "detail" });
    } catch { /* picker cancelled */ }
    bump();
  };
  const toggleMusic = async () => {
    if (!lp || switchingMusic.current) return;
    switchingMusic.current = true;
    const next = !musicMode;
    const filters = next ? MUSIC : VOICE;
    const publish = next
      ? { audioPreset: AudioPresets.musicHighQualityStereo, dtx: false, red: false, forceStereo: true }
      : { dtx: true, red: true };
    const wasOn = lp.isMicrophoneEnabled;
    const track = lp.getTrackPublication(Track.Source.Microphone)?.track;
    try {
      // Phones: reopening the mic makes the system pause music playing in another app (Tidal, Spotify),
      // so change the filters on the open mic and send it again.
      if (track instanceof LocalAudioTrack && navigator.maxTouchPoints > 0 && (await setMicFilters(track.mediaStreamTrack, filters))) {
        await lp.unpublishTrack(track, false);
        await lp.publishTrack(track, { source: Track.Source.Microphone, ...publish });
      } else {
        if (track) await lp.unpublishTrack(track);
        await lp.setMicrophoneEnabled(true, { deviceId: choices.micId, ...filters }, publish);
        if (!wasOn) await lp.setMicrophoneEnabled(false);
      }
      setMusicMode(next);
      flash(next ? "Music mode on: no noise filtering, full-band stereo. Use headphones." : "Music mode off");
    } catch {
      flash("Couldn't switch music mode. Check your microphone, then try again.");
    } finally {
      switchingMusic.current = false;
    }
    bump();
  };
  const toggleHand = () => {
    if (!lp) return;
    const raised = !hands[lp.identity];
    setHands((h) => ({ ...h, [lp.identity]: raised }));
    lp.publishData(enc.encode(JSON.stringify({ raised })), { reliable: true, topic: "hand" });
  };
  const send = (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || !lp) return;
    const id = crypto.randomUUID();
    lp.publishData(enc.encode(JSON.stringify({ id, text })), { reliable: true, topic: "chat" });
    setMessages((m) => [...m, { id, from: lp.identity, name: lp.name || "You", text, ts: Date.now(), mine: true }]);
    setDraft("");
  };
  const [idCopied, setIdCopied] = useState(false);
  const copyId = async () => {
    if ((await copyText(meeting.code, "Meeting ID:")) === "copied") { setIdCopied(true); setTimeout(() => setIdCopied(false), 1600); }
  };
  const copyInvite = async () => {
    const r = await shareMeeting(meeting);
    if (r === "copied") { setCopied(true); setTimeout(() => setCopied(false), 1600); }
  };
  const leave = () => { endReason.current = "left"; roomRef.current?.disconnect(); };
  const endForAll = async () => {
    if (!window.confirm("End the meeting for everyone?")) return;
    try { await api.chat.end(meeting.code); } catch { /* fall through */ }
    endReason.current = "ended";
    roomRef.current?.disconnect();
  };
  const hostSet = async (data: { locked?: boolean; guests_allowed?: boolean }) => {
    try { setMeeting(await api.chat.update(meeting.code, data)); } catch (e: any) { flash(e.message ?? "Couldn't change that"); }
  };
  const removePerson = async (p: Participant) => {
    if (!window.confirm(`Remove ${p.name} from the meeting?`)) return;
    try { await api.chat.remove(meeting.code, p.identity); flash(`${p.name} was removed`); } catch (e: any) { flash(e.message ?? "Couldn't remove them"); }
  };
  const openPanel = (p: Panel) => { setPanel((cur) => (cur === p ? null : p)); if (p === "chat") setUnread(0); };

  // ── render ───────────────────────────────────────────────────────────────
  if (error) {
    return (
      <div className="min-h-screen grid place-items-center px-6 text-center">
        <div>
          <p className="text-lg font-bold mb-2">{error}</p>
          <button onClick={() => onEnd("lost")} className="mt-4 px-6 h-11 rounded-full bg-[#F5C842] text-black font-bold">Try again</button>
        </div>
      </div>
    );
  }

  return (
    <div className="h-[100dvh] flex flex-col bg-[#07080d] text-white overflow-hidden">
      <div ref={audioBox} className="hidden" />

      {/* Top bar */}
      <div className="flex-none h-14 px-3 md:px-5 flex items-center gap-3 border-b border-white/5">
        <span className="text-lg font-black tracking-tight">B<span className="text-[#F5C842]">C</span></span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold truncate">{meeting.title}</p>
          <p className="text-[11px] text-[#7A7F96] font-mono truncate">
            <button onClick={copyId} title="Copy meeting ID" className="text-[#F5C842] hover:underline">{idCopied ? "ID copied ✓" : `${meeting.code} ⧉`}</button> · {clock}{" · "}<TimeBadge time={time} left={left} />{meeting.locked ? " · 🔒 locked" : ""}{musicMode ? " · 🎚 music mode" : ""}</p>
        </div>
        <button onClick={copyInvite} className="text-xs px-3 py-1.5 rounded-full border border-[#F5C842]/40 text-[#F5C842] hover:bg-[#F5C842]/10 whitespace-nowrap">
          {copied ? "Link copied ✓" : "Invite"}
        </button>
        <span className="hidden sm:inline text-xs text-[#B9BDD0] whitespace-nowrap">👥 {everyone.length}</span>
      </div>

      {/* Stage + side panel */}
      <div className="flex-1 min-h-0 flex relative">
        <div className="flex-1 min-w-0 p-2 md:p-3">
          {connecting ? (
            <div className="h-full grid place-items-center text-[#B9BDD0]">Connecting…</div>
          ) : sharer ? (
            <div className="h-full flex flex-col lg:flex-row gap-2 md:gap-3">
              <div className="flex-1 min-h-0">
                <Tile participant={sharer} source={Track.Source.ScreenShare} version={version} local={sharer === lp} big />
              </div>
              <div className="flex-none lg:w-64 flex lg:flex-col gap-2 overflow-auto h-28 lg:h-full">
                {everyone.map((p) => (
                  <div key={p.identity} className="flex-none w-44 lg:w-full aspect-video">
                    <Tile participant={p} version={version} local={p === lp} speaking={speakers.has(p.identity)} hand={hands[p.identity]} />
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className={`h-full grid ${gridCols(everyone.length)} auto-rows-fr gap-2 md:gap-3 overflow-auto`}>
              {everyone.map((p) => (
                <div key={p.identity} className="min-h-[140px]">
                  <Tile participant={p} version={version} local={p === lp} big={everyone.length <= 2}
                    speaking={speakers.has(p.identity)} hand={hands[p.identity]} />
                </div>
              ))}
            </div>
          )}
        </div>

        {panel && (
          <aside className="absolute inset-0 md:static md:w-[340px] flex-none flex flex-col bg-[#0E1018] md:border-l border-white/5 z-20">
            <div className="flex items-center h-12 px-4 border-b border-white/5">
              <p className="font-semibold flex-1">{panel === "chat" ? "In-meeting chat" : `People (${everyone.length})`}</p>
              <button onClick={() => setPanel(null)} className="text-[#B9BDD0] hover:text-white" aria-label="Close panel">✕</button>
            </div>

            {panel === "chat" ? (
              <>
                <div className="flex-1 overflow-auto p-4 space-y-3">
                  {messages.length === 0 && <p className="text-sm text-[#7A7F96]">Messages are seen by everyone in the meeting and aren't saved after it ends.</p>}
                  {messages.map((m) => (
                    <div key={m.id} className={m.mine ? "text-right" : ""}>
                      <p className="text-[11px] text-[#7A7F96] mb-0.5">{m.mine ? "You" : m.name} · {new Date(m.ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</p>
                      <p className={`inline-block max-w-[90%] text-sm px-3 py-2 rounded-2xl whitespace-pre-wrap break-words text-left ${m.mine ? "bg-[#F5C842] text-black" : "bg-white/8"}`}>{m.text}</p>
                    </div>
                  ))}
                </div>
                <form onSubmit={send} className="p-3 border-t border-white/5 flex gap-2">
                  <input value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={2000} placeholder="Send a message"
                    aria-label="Message" className="flex-1 h-10 bg-[#07070A] border border-white/10 rounded-full px-4 text-sm focus:outline-none focus:border-[#F5C842]" />
                  <button disabled={!draft.trim()} className="h-10 px-4 rounded-full bg-[#F5C842] text-black text-sm font-bold disabled:opacity-40">Send</button>
                </form>
              </>
            ) : (
              <div className="flex-1 overflow-auto">
                {amHost && (
                  <div className="p-4 border-b border-white/5 space-y-3">
                    <p className="text-xs uppercase tracking-wider font-bold text-[#F5C842]">Host controls</p>
                    {time && (
                      <div className="flex items-center justify-between text-sm">
                        <span>{time.unlimited ? "No time limit (Chat Pass)" : <>Time left: <TimeBadge time={time} left={left} /></>}</span>
                        {!time.unlimited && (
                          <button onClick={() => { setAddTime(true); setPanel(null); }}
                            className="text-xs px-3 py-1 rounded-full bg-[#F5C842] text-black font-bold">Add time</button>
                        )}
                      </div>
                    )}
                    <label className="flex items-center justify-between text-sm">
                      Lock meeting
                      <input type="checkbox" className="accent-[#F5C842] w-4 h-4" checked={meeting.locked} onChange={(e) => hostSet({ locked: e.target.checked })} />
                    </label>
                    <label className="flex items-center justify-between text-sm">
                      Guests can join
                      <input type="checkbox" className="accent-[#F5C842] w-4 h-4" checked={meeting.guests_allowed} onChange={(e) => hostSet({ guests_allowed: e.target.checked })} />
                    </label>
                  </div>
                )}
                <ul className="divide-y divide-white/5">
                  {everyone.map((p) => (
                    <li key={p.identity} className="flex items-center gap-3 px-4 py-3">
                      <span className="w-9 h-9 flex-none rounded-full grid place-items-center text-xs font-black"
                        style={{ background: `hsl(${hue(p.identity)} 40% 25%)` }}>{initials(p.name || "?")}</span>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm truncate">{p.name}{p === lp ? " (you)" : ""}</p>
                        <p className="text-[11px] text-[#7A7F96]">{isHost(p) ? "Host" : p.identity.startsWith("g-") ? "Guest" : "Member"}</p>
                      </div>
                      {hands[p.identity] && <span title="Hand raised">✋</span>}
                      <span title={p.isMicrophoneEnabled ? "Mic on" : "Muted"} className="text-sm">{p.isMicrophoneEnabled ? "🎙" : "🔇"}</span>
                      {amHost && p !== lp && (
                        <button onClick={() => removePerson(p)} className="text-[11px] px-2 py-1 rounded border border-[#E05252]/40 text-[#E05252] hover:bg-[#E05252]/10">Remove</button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </aside>
        )}

        {toast && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-30 px-4 py-2 rounded-full bg-black/80 border border-white/10 text-sm shadow-lg">{toast}</div>
        )}
        <KeepGoing code={meeting.code} time={time} left={left} graceLeft={graceLeft} amHost={amHost}
          people={everyone.length} onTime={setTime} forceOpen={addTime} onClose={() => setAddTime(false)} />
        {needsAudioClick && (
          <button onClick={() => roomRef.current?.startAudio().then(() => setNeedsAudioClick(false))}
            className="absolute bottom-4 left-1/2 -translate-x-1/2 z-30 px-5 py-2.5 rounded-full bg-[#F5C842] text-black font-bold shadow-lg">
            🔊 Tap to hear the meeting
          </button>
        )}
      </div>

      {/* Controls */}
      <div className="flex-none px-3 py-3 md:py-4 border-t border-white/5 flex items-center justify-center gap-2 md:gap-4 flex-wrap">
        <CtrlButton on={!!lp?.isMicrophoneEnabled} label={lp?.isMicrophoneEnabled ? "Mute" : "Unmute"} icon={lp?.isMicrophoneEnabled ? "🎙" : "🔇"} onClick={toggleMic} disabled={!lp} />
        <CtrlButton on={!!lp?.isCameraEnabled} label={lp?.isCameraEnabled ? "Stop video" : "Start video"} icon={lp?.isCameraEnabled ? "🎥" : "🚫"} onClick={toggleCam} disabled={!lp || flipping} />
        {canFlip && <CtrlButton label="Flip camera" icon="🔄" onClick={flip} disabled={!camOn || flipping} />}
        <CtrlButton active={!!lp?.isScreenShareEnabled} label={lp?.isScreenShareEnabled ? "Stop sharing" : "Share screen"} icon="🖥" onClick={toggleShare} disabled={!lp} />
        <CtrlButton active={musicMode} label="Music mode" icon="🎚" onClick={toggleMusic} disabled={!lp} />
        <CtrlButton active={!!(lp && hands[lp.identity])} label="Raise hand" icon="✋" onClick={toggleHand} disabled={!lp} />
        <div className="relative">
          <CtrlButton active={panel === "chat"} label="Chat" icon="💬" onClick={() => openPanel("chat")} />
          {unread > 0 && <span className="absolute -top-1 -right-1 min-w-5 h-5 px-1 rounded-full bg-[#F5C842] text-black text-[11px] font-bold grid place-items-center">{unread}</span>}
        </div>
        <CtrlButton active={panel === "people"} label="People" icon="👥" onClick={() => openPanel("people")} />
        <span className="w-px h-10 bg-white/10 mx-1 hidden sm:block" />
        <CtrlButton danger label="Leave" icon="📞" onClick={leave} />
        {amHost && <CtrlButton danger label="End for all" icon="⏹" onClick={endForAll} />}
      </div>
    </div>
  );
}
