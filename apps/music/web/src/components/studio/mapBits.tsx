"use client";
/** Shared pieces for the heat maps: a counter that only counts up smoothly, and region scoping
 *  (jump the map to a region; the numbers under it follow what's in view). */
import { useEffect, useRef, useState } from "react";

/** Counts smoothly to the latest value. Each new target starts from where the number is now, so a counter
 *  that updates faster than the animation never jumps back. */
export function useTicker(target: number) {
  const [v, setV] = useState(target);
  const shown = useRef(target);
  useEffect(() => {
    const a = shown.current, b = target;
    if (a === b) return;
    // Big drops (a different time range, demo switched off) snap; small changes glide
    if (b < a) { shown.current = b; setV(b); return; }
    const start = performance.now();
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / 900);
      const val = a + (b - a) * (1 - Math.pow(1 - k, 3));
      shown.current = val;
      setV(val);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  return v;
}

export type Region = { id: string; label: string; bounds: [[number, number], [number, number]] | null };
export const REGIONS: Region[] = [
  { id: "world", label: "World", bounds: null },
  { id: "na", label: "North America", bounds: [[14, -168], [72, -52]] },
  { id: "us", label: "US", bounds: [[24, -125], [49.5, -66]] },
  { id: "south", label: "US South", bounds: [[25, -106], [37, -75]] },
  { id: "latam", label: "Latin America", bounds: [[-56, -118], [33, -34]] },
  { id: "eu", label: "Europe", bounds: [[36, -12], [62, 32]] },
  { id: "uk", label: "UK & Ireland", bounds: [[49.8, -11], [59, 2]] },
  { id: "af", label: "Africa", bounds: [[-35, -18], [37.5, 52]] },
  { id: "me", label: "Middle East", bounds: [[12, 26], [42, 63]] },
  { id: "asia", label: "Asia", bounds: [[-11, 60], [55, 146]] },
  { id: "oc", label: "Oceania", bounds: [[-48, 110], [-8, 180]] },
];

/** Region chips above a map. */
export function RegionPicker({ value, onPick }: { value: string; onPick: (r: Region) => void }) {
  return (
    <div className="flex gap-1.5 overflow-x-auto pb-1 -mb-1 [scrollbar-width:none]">
      {REGIONS.map((r) => (
        <button key={r.id} onClick={() => onPick(r)}
                className={`shrink-0 text-xs px-2.5 py-1 rounded-full border transition ${value === r.id ? "bg-[#E8629A] border-[#E8629A] text-black font-bold" : "border-white/10 text-[#A0A8C0] hover:text-white hover:border-white/30"}`}>
          {r.label}
        </button>
      ))}
    </div>
  );
}

/** Move a Leaflet map to a region (World = the whole map). */
export function flyToRegion(map: any, r: Region) {
  if (!map) return;
  if (!r.bounds) map.flyTo([28, -30], 2, { duration: 0.8 });
  else map.flyToBounds(r.bounds, { padding: [20, 20], duration: 0.8 });
}

/** The map's current view, kept up to date as people pan and zoom. */
export function useMapView(map: any, ready: boolean) {
  const [view, setView] = useState<{ bounds: any; zoom: number } | null>(null);
  useEffect(() => {
    if (!map || !ready) return;
    const upd = () => setView({ bounds: map.getBounds(), zoom: map.getZoom() });
    upd();
    map.on("moveend", upd);
    return () => { map.off("moveend", upd); };
  }, [map, ready]);
  return view;
}

/** Is a point inside the view? Works across the date line copies too. */
export function inView(view: { bounds: any } | null, lat: number | null, lng: number | null) {
  if (!view || lat == null || lng == null) return true;
  const b = view.bounds;
  if (lat < b.getSouth() || lat > b.getNorth()) return false;
  if (b.getEast() - b.getWest() >= 360) return true;
  for (const off of [0, 360, -360]) { const x = lng + off; if (x >= b.getWest() && x <= b.getEast()) return true; }
  return false;
}
