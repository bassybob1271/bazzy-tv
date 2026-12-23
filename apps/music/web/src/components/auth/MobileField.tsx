"use client";

export const PRIVATE_NOTE = "Artists never see this unless you share it.";

/** Optional everywhere it's asked. */
export function MobileField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div>
      <label htmlFor="mobile" className="block text-xs text-[#9BA0B8] uppercase tracking-wider mb-1.5">Mobile <span className="normal-case tracking-normal">(optional)</span></label>
      <input id="mobile" type="tel" autoComplete="tel" value={value} onChange={(e) => onChange(e.target.value)} maxLength={40} aria-describedby="mobile-note"
        className="w-full bg-[#07070A] border border-white/10 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-[#E8629A] transition-colors"
        placeholder="(555) 555-0100" />
      <p id="mobile-note" className="mt-1.5 text-xs text-[#9BA0B8]">Makes text alerts easy later. We won&apos;t text you unless you say yes. {PRIVATE_NOTE}</p>
    </div>
  );
}
