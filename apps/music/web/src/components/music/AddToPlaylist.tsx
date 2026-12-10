"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useStore } from "@/store/useStore";
import { usePlaylists } from "@/store/usePlaylists";

/** "+" on a song: tick the playlists it's on, or start a new one with it. */
export function AddToPlaylist({ trackId, trackTitle, className = "" }: { trackId: string; trackTitle: string; className?: string }) {
  const { isAuthenticated } = useStore();
  const { mine, load, create, toggle } = usePlaylists();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open && isAuthenticated) load().catch((e) => setErr(e.message));
  }, [open, isAuthenticated, load]);

  useEffect(() => {
    if (!open) return;
    const click = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", click);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", click); document.removeEventListener("keydown", key); };
  }, [open]);

  async function flip(pid: string) {
    setBusy(pid); setErr("");
    try { await toggle(pid, trackId); } catch (e: any) { setErr(e.message); } finally { setBusy(null); }
  }

  async function makeNew() {
    if (!name.trim()) return;
    setBusy("new"); setErr("");
    try { await create(name.trim(), [trackId]); setName(""); } catch (e: any) { setErr(e.message); } finally { setBusy(null); }
  }

  const back = typeof window !== "undefined" ? window.location.pathname : "/";
  return (
    <div ref={box} className={`relative ${className}`}>
      <button onClick={() => setOpen(!open)} aria-expanded={open} aria-label={`Add ${trackTitle} to a playlist`} title="Add to a playlist"
              className={`w-7 h-7 grid place-items-center rounded-full border text-sm leading-none transition-colors ${
                open ? "border-[#E8629A] text-[#E8629A]" : "border-white/15 text-[#A0A8C0] hover:text-white hover:border-white/40"}`}>
        +
      </button>
      {open && (
        <div role="dialog" aria-label="Add to a playlist"
             className="absolute z-30 right-0 top-full mt-2 w-64 rounded-xl border border-white/12 bg-[#0D0F18] shadow-2xl shadow-black/60 p-3 text-sm">
          <div className="text-[11px] uppercase tracking-wider text-[#E8629A] mb-2">Add to a playlist</div>
          {!isAuthenticated ? (
            <Link href={`/auth/login?redirect=${encodeURIComponent(back)}`} className="block text-center rounded-full border border-white/20 py-2 hover:border-white/40">
              Sign in to make playlists
            </Link>
          ) : (
            <>
              {mine === null && !err && <div className="text-xs text-[#5A607A] py-1">Loading…</div>}
              {mine && mine.length > 0 && (
                <ul className="max-h-56 overflow-y-auto -mx-1 mb-2">
                  {mine.map((p) => {
                    const on = !!p.track_ids?.includes(trackId);
                    return (
                      <li key={p.id}>
                        <button onClick={() => flip(p.id)} disabled={busy === p.id}
                                className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-white/5 text-left disabled:opacity-50">
                          <span className={`w-4 h-4 rounded grid place-items-center text-[10px] flex-shrink-0 ${on ? "bg-[#E8629A] text-black" : "border border-white/25"}`}>{on ? "✓" : ""}</span>
                          <span className="truncate flex-1">{p.name}</span>
                          <span className="text-[10px] text-[#5A607A] font-mono">{p.song_count}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              <form onSubmit={(e) => { e.preventDefault(); makeNew(); }} className="flex gap-1.5">
                <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="New playlist"
                       aria-label="New playlist name"
                       className="flex-1 min-w-0 rounded-lg bg-[#0A0C14] border border-white/10 px-2.5 py-1.5 text-sm placeholder:text-[#5A607A] focus:outline-none focus:border-[#E8629A]" />
                <button type="submit" disabled={!name.trim() || busy === "new"} className="rounded-lg bg-[#E8629A] text-black font-bold px-3 text-sm disabled:opacity-40">
                  {busy === "new" ? "…" : "Make"}
                </button>
              </form>
              {err && <div className="text-xs text-[#FF8C8C] mt-2">{err}</div>}
              <Link href="/library#playlists" className="block mt-2 text-[11px] text-[#A0A8C0] hover:text-white">All my playlists →</Link>
            </>
          )}
        </div>
      )}
    </div>
  );
}
