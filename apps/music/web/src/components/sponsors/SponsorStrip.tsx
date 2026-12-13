"use client";
/** Sponsor boards: a thin strip along the bottom, like the boards around a pitch. A logo and a line, no sound,
 *  sliding to the next every 15 seconds like a news chiron. Local businesses show to people in their city, national sponsors to everyone.
 *  Nothing shows when there are no sponsors. (The same file lives in the music, films and live sites.) */
import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";

const BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000/api/v1";
type Board = { id: string; name: string; line: string; link: string | null; logo: string | null; local: boolean };

/** `skip`: pages that show the strip elsewhere (under their header), so the bottom one stays off there. */
export function SponsorStrip({ site, fixed = false, skip = [] }: { site: "music" | "video" | "live"; fixed?: boolean; skip?: string[] }) {
  const path = usePathname() ?? "";
  const [boards, setBoards] = useState<Board[]>([]);
  const [i, setI] = useState(0);
  const [turn, setTurn] = useState(15);
  const sent = useRef<Set<string>>(new Set());

  useEffect(() => {
    let on = true;
    const load = () => fetch(`${BASE}/sponsors/boards?site=${site}`).then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (on && d) { setBoards(d.boards ?? []); setTurn(d.turn_seconds || 15); } }).catch(() => {});
    load();
    const id = setInterval(load, 10 * 60 * 1000);
    return () => { on = false; clearInterval(id); };
  }, [site]);

  useEffect(() => {
    if (boards.length < 2) return;
    const id = setInterval(() => setI((x) => x + 1), turn * 1000);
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

  if (!b || skip.includes(path)) return null;
  const tap = (x: Board) => { fetch(`${BASE}/sponsors/${x.id}/tap?site=${site}`, { method: "POST", keepalive: true }).catch(() => {}); };
  const card = (x: Board) => {
    const inner = (
      <div className="flex items-center justify-center gap-3 h-full px-4 text-[13px] text-[#8A90A8] min-w-0">
        <span className="uppercase tracking-[0.18em] text-[10px] text-[#5A607A] flex-shrink-0">{x.local ? "Local sponsor" : "Supported by"}</span>
        {x.logo && <img src={x.logo} alt="" className="h-5 max-w-[84px] object-contain flex-shrink-0 opacity-90" />}
        <span className="font-semibold text-[#D4D8E6] flex-shrink-0">{x.name}</span>
        {x.line && <span className="truncate hidden sm:inline">· {x.line}</span>}
      </div>
    );
    return x.link ? <a href={x.link} target="_blank" rel="noopener sponsored" onClick={() => tap(x)} className="block h-full hover:bg-white/[0.02]">{inner}</a> : inner;
  };
  // Like a news chiron: the board slides off to the right as the next one comes in from the left
  const prev = boards.length > 1 && i > 0 ? boards[(i - 1) % boards.length] : null;
  return (
    <div className={`${fixed ? "fixed bottom-0 left-0 right-0 z-[55]" : ""} relative h-9 border-t border-white/5 bg-[#07080D]/95 overflow-hidden`}>
      <style>{`@keyframes bzin{0%{transform:translateX(-100%)}100%{transform:none}}@keyframes bzout{0%{transform:none}100%{transform:translateX(100%)}}
.bz-in{animation:bzin .9s cubic-bezier(.65,0,.35,1) both}.bz-out{animation:bzout .9s cubic-bezier(.65,0,.35,1) both;pointer-events:none}`}</style>
      {prev && <div key={`out-${prev.id}-${i}`} className="bz-out absolute inset-0">{card(prev)}</div>}
      <div key={`in-${b.id}-${i}`} className={`${i > 0 ? "bz-in " : ""}absolute inset-0`}>{card(b)}</div>
    </div>
  );
}
