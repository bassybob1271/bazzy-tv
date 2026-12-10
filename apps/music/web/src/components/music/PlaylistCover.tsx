"use client";

/** Up to four covers in a square: one fills it, more make a 2×2 grid. */
export function PlaylistCover({ covers, size = "w-full" }: { covers: string[]; size?: string }) {
  const c = covers.slice(0, 4);
  return (
    <div className={`${size} aspect-square rounded-xl overflow-hidden bg-gradient-to-br from-[#2A1530] to-[#12151E] grid ${c.length > 1 ? "grid-cols-2" : ""}`}>
      {c.length === 0 && <div className="grid place-items-center text-4xl text-[#E8629A]/60">♫</div>}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {c.length === 1 && <img src={c[0]} alt="" className="w-full h-full object-cover" />}
      {c.length > 1 && [0, 1, 2, 3].map((i) =>
        // eslint-disable-next-line @next/next/no-img-element
        c[i] ? <img key={i} src={c[i]} alt="" className="w-full h-full object-cover" /> : <div key={i} className="bg-[#1A1D2E]" />)}
    </div>
  );
}
