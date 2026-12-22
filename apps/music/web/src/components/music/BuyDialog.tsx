"use client";
import { useEffect, useState } from "react";
import { api, ApiError, Track } from "@/lib/api";
import { LISTENING_TERMS } from "@/lib/terms";

/** Buying a song: the price, what it covers (personal listening, no download) and the way to a sync license. */
export function BuyDialog({ track, onClose, onBought, onLicense }: {
  track: Track; onClose: () => void; onBought: () => void; onLicense?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  const c = track.buy_credits;

  async function buy() {
    setBusy(true); setErr("");
    try {
      await api.music.buy(track.id, LISTENING_TERMS);
      onBought();
    } catch (x: any) {
      setErr(x instanceof ApiError && x.status === 402 ? "Not enough credits. Add some to your wallet, then come back." : x.message);
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[80] bg-black/70 backdrop-blur-sm grid place-items-center p-4" onClick={onClose} role="dialog" aria-modal="true" aria-label="Buy this song">
      <div onClick={(e) => e.stopPropagation()} className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#111118] p-6 shadow-2xl">
        <h2 className="text-xl font-black">{track.title}</h2>
        <p className="mt-2 text-sm text-[#B9BDD0]">
          Stream it on Bazzy as often as you like for{" "}
          <span className="font-mono text-[#F5C842]">◈ {c}</span> (${c % 1 ? +(c / 100).toFixed(5) : (c / 100).toFixed(2)}).
        </p>
        <p className="mt-3 rounded-xl border border-white/10 bg-[#07070A] p-3 text-xs text-[#C8CEE0]">
          For personal, noncommercial listening only. No download is included. Use in video, film, ads, social posts or business requires a sync license.
          {onLicense && <button type="button" onClick={onLicense} className="block mt-2 font-semibold text-[#3DCC7E] hover:underline">License this song →</button>}
        </p>
        {err && <p className="mt-3 text-sm text-[#FF8C8C]" role="alert">{err}</p>}
        <div className="mt-5 flex gap-2">
          <button onClick={buy} disabled={busy} className="flex-1 rounded-full py-2.5 text-sm font-bold text-black bg-[#E8629A] disabled:opacity-40">{busy ? "Buying…" : `Buy · ◈ ${c}`}</button>
          <button onClick={onClose} className="flex-1 rounded-full py-2.5 text-sm font-semibold border border-white/20 text-[#B9BDD0]">Not now</button>
        </div>
        <p className="mt-3 text-[11px] text-[#7A7F96]">By buying you accept the <a href="/terms" target="_blank" rel="noreferrer" className="underline">listening terms</a>.</p>
      </div>
    </div>
  );
}
