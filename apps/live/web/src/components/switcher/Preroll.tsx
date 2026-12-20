"use client";
/**
 * Pre-roll from the switcher: pick the show, type the message and the show time, hit Run. Viewers on Bazzy Live
 * then see the colour bars with the message and a countdown over the picture, while the stream's sound (the
 * walk-in music from the desk) plays on. The bars come off at zero, on Stop, or the moment the engineer cuts
 * to a camera (the switcher page calls stopAll on any program change).
 */
import { useCallback, useEffect, useState } from "react";
import { api, MyLivestream } from "@/lib/api";

const timeOf = (iso?: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
/** "20:00" today (or tomorrow, if that's long gone) as an ISO time */
const isoAt = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  const d = new Date(); d.setHours(h, m, 0, 0);
  if (d.getTime() < Date.now() - 6 * 3600e3) d.setDate(d.getDate() + 1);
  return d.toISOString();
};

export function usePreroll() {
  const [shows, setShows] = useState<MyLivestream[]>([]);
  const load = useCallback(() => api.live.mine().then((l) => setShows(l.filter((s) => s.live_state !== "ended"))).catch(() => {}), []);
  useEffect(() => { load(); }, [load]);
  const running = shows.filter((s) => s.preroll_on);
  const stopAll = useCallback(async () => {
    if (!running.length) return;
    await Promise.all(running.map((s) => api.live.preroll(s.id, { on: false }).catch(() => {})));
    load();
  }, [running, load]);
  return { shows, running, load, stopAll };
}

export function PrerollPanel({ shows, load, onClose, onError }: {
  shows: MyLivestream[]; load: () => void; onClose: () => void; onError: (m: string) => void;
}) {
  const first = shows.find((s) => s.preroll_on) ?? shows.find((s) => s.live_state === "on_air") ?? shows[0];
  const [id, setId] = useState(first?.id ?? "");
  const show = shows.find((s) => s.id === id);
  const [message, setMessage] = useState(show?.preroll_message || "GET READY FOR BAZZY");
  const [at, setAt] = useState(timeOf(show?.starts_at));
  const [busy, setBusy] = useState(false);
  useEffect(() => { setMessage(show?.preroll_message || "GET READY FOR BAZZY"); setAt(timeOf(show?.starts_at)); }, [id]); // eslint-disable-line

  const run = async (on: boolean) => {
    if (!show) return;
    setBusy(true);
    try {
      await api.live.preroll(show.id, on ? { on, message, ...(at ? { starts_at: isoAt(at) } : {}) } : { on });
      load();
    } catch (e: any) { onError(e.message ?? "Couldn't change the pre-roll"); }
    setBusy(false);
  };

  return (
    <div className="fixed inset-0 z-[110] grid place-items-center bg-black/70 p-4" onClick={onClose}>
      <div className="w-full max-w-md bg-[#111118] border border-[#24242f] rounded-2xl p-5 text-white" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center mb-1">
          <h2 className="text-lg font-black">Pre-roll</h2>
          <button onClick={onClose} className="ml-auto text-[#7a7f96] hover:text-white text-xl" aria-label="Close">×</button>
        </div>
        <p className="text-xs text-[#7a7f96] mb-4">
          Viewers see the colour bars, your message and a countdown to the show time. The sound from the desk (walk-in
          music) plays through. The bars come off at zero, on Stop, or as soon as you cut to a camera.
        </p>
        {!shows.length ? <p className="text-sm">No upcoming shows.</p> : (
          <div className="flex flex-col gap-3">
            {shows.length > 1 && (
              <select value={id} onChange={(e) => setId(e.target.value)} className="bg-black border border-[#24242f] rounded-lg px-2 py-2 text-sm">
                {shows.map((s) => <option key={s.id} value={s.id}>{s.title}{s.live_state === "on_air" ? " · on air" : ""}</option>)}
              </select>
            )}
            <label className="text-xs text-[#b9bdd0]">Message
              <input value={message} maxLength={120} onChange={(e) => setMessage(e.target.value)}
                className="mt-1 w-full bg-black border border-[#24242f] rounded-lg px-2 py-2 text-sm text-white" />
            </label>
            <label className="text-xs text-[#b9bdd0]">Show time (the countdown counts to this)
              <input type="time" value={at} onChange={(e) => setAt(e.target.value)}
                className="mt-1 w-full bg-black border border-[#24242f] rounded-lg px-2 py-2 text-sm text-white" />
            </label>
            <div className="flex gap-2 items-center">
              <button disabled={busy || !message.trim()} onClick={() => run(true)}
                className="px-5 py-2 rounded-lg font-black bg-[#c8213b] hover:bg-[#a3122a] disabled:opacity-50">
                {show?.preroll_on ? "Update" : "Run"}
              </button>
              {show?.preroll_on && (
                <button disabled={busy} onClick={() => run(false)} className="px-4 py-2 rounded-lg font-bold border border-[#24242f] hover:bg-white/5">Stop</button>
              )}
              <span className="text-xs ml-auto" style={{ color: show?.preroll_on ? "#3dcc7e" : "#7a7f96" }}>
                {show?.preroll_on ? "● Pre-roll on air" : "Off"}
              </span>
            </div>
            {show && show.live_state !== "on_air" && (
              <p className="text-[11px] text-[#7a7f96]">This show isn&apos;t streaming yet: viewers see the bars without sound until you go live.</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
