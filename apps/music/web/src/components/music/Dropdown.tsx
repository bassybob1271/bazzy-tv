"use client";
import { useEffect, useRef, useState } from "react";

/** A button that opens a panel under it; closes on outside click or Escape. */
export function Dropdown({ label, count, children, wide }: { label: string; count?: number; children: React.ReactNode; wide?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className={`inline-flex items-center gap-1.5 rounded-full border px-4 py-2 text-sm font-semibold transition-colors ${
          open ? "border-[#E8629A] text-[#E8629A] bg-[#E8629A]/10" : "border-white/20 bg-black/40 hover:border-white/40"}`}
      >
        {label}
        {count !== undefined && <span className="text-[11px] font-mono text-[#A0A8C0]">{count}</span>}
        <span className="text-[10px]">{open ? "▴" : "▾"}</span>
      </button>
      {open && (
        <div className={`absolute z-40 mt-2 left-0 ${wide ? "w-[min(92vw,560px)]" : "w-[min(92vw,360px)]"} rounded-xl border border-white/10 bg-[#12151E]/98 backdrop-blur-md shadow-2xl p-4 max-h-[70vh] overflow-y-auto`}>
          {children}
        </div>
      )}
    </div>
  );
}
