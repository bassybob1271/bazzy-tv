"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

// Panels opened "inline" go here (one at a time), so they push the page down instead of covering it
const openInline = new Set<() => void>();

/** A button that opens a panel; closes on outside click or Escape. `inlineIn`: the id of an element to open the
 *  panel in (in the page's flow, so it pushes what's below down rather than covering it). */
export function Dropdown({ label, count, children, wide, inlineIn }: { label: string; count?: number; children: React.ReactNode; wide?: boolean; inlineIn?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => { if (inlineIn) setHost(document.getElementById(inlineIn)); }, [inlineIn]);
  useEffect(() => {
    if (!open) return;
    const shut = () => setOpen(false);
    if (inlineIn) { openInline.forEach((f) => f !== shut && f()); openInline.clear(); openInline.add(shut); }
    const close = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !panel.current?.contains(t)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { openInline.delete(shut); document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open, inlineIn]);
  const body = (
    <div ref={panel} className={inlineIn
      ? "mt-4 w-full max-w-3xl rounded-xl border border-white/10 bg-[#111118]/95 backdrop-blur shadow-2xl p-4 md:p-5"
      : `absolute z-50 mt-2 left-0 ${wide ? "w-[min(92vw,560px)]" : "w-[min(92vw,360px)]"} rounded-xl border border-white/10 bg-[#111118] shadow-2xl p-4 max-h-[70vh] overflow-y-auto`}>
      {children}
    </div>
  );
  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className={`inline-flex items-center gap-1.5 rounded-full border px-4 py-2 text-sm font-semibold transition-colors ${
          open ? "border-[#E8629A] text-[#E8629A] bg-[#E8629A]/10" : "border-white/20 bg-black/40 hover:border-white/40"}`}
      >
        {label}
        {count !== undefined && <span className="text-[11px] font-mono text-[#B9BDD0]">{count}</span>}
        <span className="text-[10px]">{open ? "▴" : "▾"}</span>
      </button>
      {open && (inlineIn ? (host ? createPortal(body, host) : null) : body)}
    </div>
  );
}
