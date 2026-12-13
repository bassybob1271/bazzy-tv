"use client";
/** Sponsor boards: a thin strip along the bottom, like the boards around a pitch. A logo and a line, no sound,
 *  turning over every 25 seconds. Local businesses show to people in their city, national sponsors to everyone.
 *  Nothing shows when there are no sponsors. (The same file lives in the music, films and live sites.) */
import { useEffect, useRef, useState } from "react";

const BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000/api/v1";
type Board = { id: string; name: string; line: string; link: string | null; logo: string | null; local: boolean };

export function SponsorStrip({ site, fixed = false }: { site: "music" | "video" | "live"; fixed?: boolean }) {
  const [boards, setBoards] = useState<Board[]>([]);
  const [i, setI] = useState(0);
  const [turn, setTurn] = useState(25);
  const sent = useRef<Set<string>>(new Set());

  useEffect(() => {
    let on = true;
    const load = () => fetch(`${BASE}/sponsors/boards?site=${site}`).then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (on && d) { setBoards(d.boards ?? []); setTurn(d.turn_seconds || 25); } }).catch(() => {});
    load();
    const id = setInterval(load, 10 * 60 * 1000);
    return () => { on = false; clearInterval(id); };
  }, [site]);

  useEffect(() => {
    if (boards.length < 2) return;
    const id = setInterval(() => setI((x) => (x + 1) % boards.length), turn * 1000);
    return () => clearInterval(id);
  }, [boards.length, turn]);

  const b = boards.length ? boards[i % boards.length] : null;
  // Count a board once it has been on screen (and the tab is visible); again only on its next turn
  useEffect(() => {
    if (!b) return;
    const key = `${b.id}:${Math.floor(Date.now() / (turn * 1000))}`;
    const t = setTimeout(() => {
      if (document.visibilityState !== "visible" || sent.current.has(key)) return;
      sent.current.add(key);
      fetch(`${BASE}/sponsors/seen`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: [b.id], site }), keepalive: true }).catch(() => {});
    }, 2000);
    return () => clearTimeout(t);
  }, [b?.id, i]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!b) return null;
  const tap = () => { fetch(`${BASE}/sponsors/${b.id}/tap?site=${site}`, { method: "POST", keepalive: true }).catch(() => {}); };
  const inner = (
    <div key={`${b.id}-${i}`} className="bz-board flex items-center justify-center gap-2.5 h-7 px-3 text-[11px] text-[#8A90A8] min-w-0">
      <span className="uppercase tracking-[0.18em] text-[9px] text-[#5A607A] flex-shrink-0">{b.local ? "Local sponsor" : "Supported by"}</span>
      {b.logo && <img src={b.logo} alt="" className="h-4 max-w-[64px] object-contain flex-shrink-0 opacity-90" />}
      <span className="font-semibold text-[#C9CEDF] flex-shrink-0">{b.name}</span>
      {b.line && <span className="truncate hidden sm:inline">· {b.line}</span>}
    </div>
  );
  return (
    <div className={`${fixed ? "fixed bottom-0 left-0 right-0 z-[55]" : ""} border-t border-white/5 bg-[#07080D]/95 overflow-hidden`}>
      <style>{`@keyframes bzboard{0%{opacity:0;transform:translateY(100%)}100%{opacity:1;transform:none}}.bz-board{animation:bzboard .6s ease-out}`}</style>
      {b.link ? <a href={b.link} target="_blank" rel="noopener sponsored" onClick={tap} className="block hover:bg-white/[0.02]">{inner}</a> : inner}
    </div>
  );
}
