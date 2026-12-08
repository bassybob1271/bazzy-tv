"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, MeetingTime } from "@/lib/api";

/** Free meetings run 30 minutes; the host can keep going with wallet credits; a Chat Pass removes the limit. */

export function fmtLeft(s: number) {
  const m = Math.floor(s / 60), sec = s % 60;
  return `${m}:${String(sec).padStart(2, "0")}`;
}
const usd = (credits: number) => `$${(credits / 100).toFixed(credits % 100 ? 2 : 0)}`;

export function useMeetingTime(code: string, initial?: MeetingTime) {
  const [time, setTimeState] = useState<MeetingTime | null>(initial ?? null);
  const deadline = useRef<number | null>(null);
  const [now, setNow] = useState(Date.now());

  const setTime = useCallback((t: MeetingTime) => {
    setTimeState(t);
    deadline.current = t.seconds_left == null ? null : Date.now() + t.seconds_left * 1000;
  }, []);
  useEffect(() => { if (initial) setTime(initial); }, [initial, setTime]);

  const refresh = useCallback(async () => {
    try { setTime(await api.chat.time(code)); } catch { /* next check */ }
  }, [code, setTime]);

  // Everyone checks in every 30 seconds (the server closes the room when time's up), and right at zero.
  useEffect(() => { const t = setInterval(refresh, 30_000); return () => clearInterval(t); }, [refresh]);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);

  const left = time && !time.unlimited && deadline.current != null ? Math.max(0, Math.round((deadline.current - now) / 1000)) : null;
  const atZero = left === 0;
  useEffect(() => { if (atZero) refresh(); }, [atZero, refresh]);
  const graceLeft = left === 0 && time && deadline.current != null
    ? Math.max(0, Math.round((deadline.current + time.grace_minutes * 60_000 - now) / 1000)) : null;
  return { time, setTime, left, graceLeft, refresh };
}

export function TimeBadge({ time, left }: { time: MeetingTime | null; left: number | null }) {
  if (!time) return null;
  if (time.unlimited) return <span className="text-[#F5C842]" title="Chat Pass: no time limit">∞ Chat Pass</span>;
  if (left == null) return null;
  const low = left <= 300;
  return <span className={low ? "text-[#E05252] font-bold" : ""} title="Time left in this meeting">⏱ {fmtLeft(left)} left</span>;
}

/** The "keep going" card: shows for everyone in the last 5 minutes; only the host can pay. */
export function KeepGoing({
  code, time, left, graceLeft, amHost, people, onTime, forceOpen, onClose,
}: {
  code: string; time: MeetingTime | null; left: number | null; graceLeft: number | null; amHost: boolean; people: number;
  onTime: (t: MeetingTime) => void; forceOpen?: boolean; onClose?: () => void;
}) {
  const [options, setOptions] = useState<{ minutes: number; credits: number }[] | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [needCredits, setNeedCredits] = useState(false);
  const [hidden, setHidden] = useState(false);
  const show = !!time && !time.unlimited && left != null && (forceOpen || (left <= 300 && !hidden));

  useEffect(() => {
    if (show && amHost) api.chat.quote(code, people).then((q) => setOptions(q.options)).catch(() => {});
  }, [show, amHost, code, people]);
  useEffect(() => { if (left != null && left > 300) setHidden(false); }, [left]);

  if (!show) return null;

  const buy = async (minutes: number) => {
    setBusy(minutes); setError(""); setNeedCredits(false);
    try {
      const r = await api.chat.extend(code, minutes, people);
      onTime(r.time);
      onClose?.();
    } catch (e: any) {
      const msg = e.message ?? "Couldn't add time";
      setError(msg);
      if (/credits/i.test(msg)) setNeedCredits(true);
    } finally { setBusy(null); }
  };

  const timesUp = left === 0;
  return (
    <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-30 w-[min(94vw,460px)] rounded-2xl bg-[#12151E]/95 border border-[#F5C842]/40 shadow-2xl p-4 backdrop-blur">
      <div className="flex items-start gap-3">
        <div className="flex-1">
          <p className="font-bold">
            {timesUp
              ? `Time's up: the room closes in ${fmtLeft(graceLeft ?? 0)}`
              : forceOpen && left! > 300 ? "Add time to this meeting"
              : time!.free_session === false && !time!.credits_spent ? "Today's free meeting is used: add time to start"
              : `${time!.credits_spent ? "Your time" : "Free time"} ends in ${fmtLeft(left!)}`}
          </p>
          <p className="text-xs text-[#A0A8C0] mt-0.5">
            {amHost
              ? "Keep everyone talking: it comes out of your Bazzy wallet. Guests never pay."
              : "The host can keep the meeting going."}
          </p>
        </div>
        {!timesUp && (
          <button onClick={() => { setHidden(true); onClose?.(); }} aria-label="Hide" className="text-[#5A607A] hover:text-white">✕</button>
        )}
      </div>

      {amHost && (
        <>
          <div className="grid grid-cols-3 gap-2 mt-3">
            {(options ?? [15, 30, 60].map((m) => ({ minutes: m, credits: 0 }))).map((o) => (
              <button key={o.minutes} onClick={() => buy(o.minutes)} disabled={busy !== null || !options}
                className="rounded-xl bg-[#F5C842] text-black py-2 font-bold hover:bg-[#FFD966] disabled:opacity-50">
                <span className="block text-sm">+{o.minutes === 60 ? "1 hr" : `${o.minutes} min`}</span>
                <span className="block text-[11px] font-mono">{busy === o.minutes ? "…" : options ? `${o.credits} cr · ${usd(o.credits)}` : "…"}</span>
              </button>
            ))}
          </div>
          {error && <p className="text-xs text-[#E05252] mt-2">{error}</p>}
          <div className="flex flex-wrap gap-x-4 gap-y-1 mt-3 text-xs">
            {needCredits && <a href="/wallet" target="_blank" rel="noreferrer" className="text-[#F5C842] font-bold hover:underline">Add credits (opens a new tab) ↗</a>}
            <a href="/#pass" target="_blank" rel="noreferrer" className="text-[#A0A8C0] hover:text-white">No time limits: Chat Pass {usd(599)} for 30 days ↗</a>
          </div>
        </>
      )}
    </div>
  );
}
