"use client";
/** Shared pieces for the heat maps: a counter that only counts up smoothly, and region scoping
 *  (jump the map to a region; the numbers under it follow what's in view). */
import { useEffect, useMemo, useRef, useState } from "react";

/** Counts smoothly to the latest value. Each new target starts from where the number is now, so a counter
 *  that updates faster than the animation never jumps back. */
export function useTicker(target: number) {
  const [v, setV] = useState(target);
  const shown = useRef(target);
  useEffect(() => {
    const a = shown.current, b = target;
    if (a === b) return;
    // First real value: show it straight away rather than counting up from zero
    if (a === 0) { shown.current = b; setV(b); return; }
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
                className={`shrink-0 text-xs px-2.5 py-1 rounded-full border transition ${value === r.id ? "bg-[#E8629A] border-[#E8629A] text-black font-bold" : "border-white/10 text-[#B9BDD0] hover:text-white hover:border-white/30"}`}>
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

// ---- City search: a gazetteer of the world's cities over 15,000 people (GeoNames, CC BY 4.0), served by this
// site, so a search never leaves Bazzy. Loaded the first time someone uses the box.
type CityRow = [string, string, string, number, number, number];   // name, country, US state, lat, lng, population (thousands)
export type Place = { name: string; label: string; lat: number; lng: number; kind: "city" | "state" | "country"; bounds?: [[number, number], [number, number]] };
let gazetteer: Promise<CityRow[]> | null = null;
const loadCities = () => (gazetteer ??= fetch("/maps/cities-15k.json").then((r) => r.json()).catch(() => { gazetteer = null; return []; }));

const US_STATES: Record<string, string> = { AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
  DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas",
  KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri",
  MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina",
  ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota",
  TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming", PR: "Puerto Rico" };
const fold = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
let countryNames: Intl.DisplayNames | null = null;
const countryName = (cc: string) => { try { countryNames ??= new Intl.DisplayNames(["en"], { type: "region" }); return countryNames.of(cc) ?? cc; } catch { return cc; } };

/** Where a state's or country's cities are (the middle 96%, so a far-off island doesn't stretch it). */
function areaOf(rows: CityRow[], test: (r: CityRow) => boolean): [[number, number], [number, number]] | null {
  const pts = rows.filter(test);
  if (!pts.length) return null;
  const cut = (xs: number[]) => { xs.sort((a, b) => a - b); const k = Math.floor(xs.length * 0.02); return [xs[k], xs[xs.length - 1 - k]]; };
  const [s, n] = cut(pts.map((r) => r[3])), [w, e] = cut(pts.map((r) => r[4]));
  const pad = Math.max(0.3, (n - s) * 0.05);
  return [[s - pad, w - pad], [n + pad, e + pad]];
}

let areas: { label: string; name: string; key: string; kind: "state" | "country"; test: (r: CityRow) => boolean; size: number }[] | null = null;
function areaList(rows: CityRow[]) {
  if (areas) return areas;
  const size: Record<string, number> = {};
  for (const r of rows) { size[r[1]] = (size[r[1]] ?? 0) + r[5]; if (r[2]) size["US-" + r[2]] = (size["US-" + r[2]] ?? 0) + r[5]; }
  areas = [
    ...Object.entries(US_STATES).map(([code, name]) => ({ label: `${name}, US`, name, key: fold(name) + " " + code.toLowerCase(), kind: "state" as const,
      test: (r: CityRow) => r[1] === "US" && r[2] === code, size: size["US-" + code] ?? 0 })),
    ...Object.keys(size).filter((k) => k.length === 2).map((cc) => ({ label: countryName(cc), name: countryName(cc), key: fold(countryName(cc)) + " " + cc.toLowerCase(),
      kind: "country" as const, test: (r: CityRow) => r[1] === cc, size: size[cc] })),
  ];
  return areas;
}

function search(rows: CityRow[], q: string): Place[] {
  const [rawName, ...rest] = q.split(",");
  const name = fold(rawName), where = fold(rest.join(" "));
  if (name.length < 2) return [];
  // States and countries ("Ohio", "OH", "Nigeria", "NG") — only when there's no ", qualifier"
  const regions: Place[] = [];
  if (!where) {
    for (const a of areaList(rows)) {
      const words = a.key.split(" ");
      const exact = words.includes(name) || fold(a.name) === name;
      if (!exact && !(name.length >= 3 && fold(a.name).startsWith(name))) continue;
      const bounds = areaOf(rows, a.test);
      if (bounds) regions.push({ name: a.name, label: a.label, kind: a.kind, bounds, lat: (bounds[0][0] + bounds[1][0]) / 2, lng: (bounds[0][1] + bounds[1][1]) / 2,
                                 ...{ _score: (exact ? 1e9 : 0) + a.size } } as Place);
    }
    regions.sort((x: any, y: any) => y._score - x._score);
  }
  const hits: { row: CityRow; score: number }[] = [];
  for (const row of rows) {
    const n = fold(row[0]);
    if (!n.startsWith(name) && !(name.length >= 4 && n.includes(name))) continue;
    if (where) {
      const tags = [row[1], countryName(row[1]), row[2], US_STATES[row[2]] ?? ""].map(fold);
      if (!tags.some((t) => t && (t === where || t.startsWith(where)))) continue;
    }
    hits.push({ row, score: (n === name ? 2e6 : n.startsWith(name) ? 1e6 : 0) + row[5] });
    if (hits.length > 400) break;
  }
  const cities: Place[] = hits.sort((a, b) => b.score - a.score).slice(0, 8).map(({ row: [n, cc, st, lat, lng] }) => ({
    name: n, lat, lng, kind: "city", label: [n, cc === "US" ? st : null, cc === "US" ? null : countryName(cc)].filter(Boolean).join(", ") + (cc === "US" ? ", US" : ""),
  }));
  return [...regions.slice(0, 3), ...cities].slice(0, 8);
}

/** Fly a map to a search result: a city close up, a state or country to fit. */
export function flyToPlace(map: any, p: Place) {
  if (!map) return;
  if (p.bounds) map.flyToBounds(p.bounds, { padding: [20, 20], duration: 0.8, maxZoom: 7 });
  else map.flyTo([p.lat, p.lng], 9, { duration: 0.8 });
}

/** "Cleveland, OH" → jump the map there. Sits in the map's top-right corner. */
export function CitySearch({ onPick }: { onPick: (p: Place) => void }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<CityRow[] | null>(null);
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const results = useMemo(() => (rows ? search(rows, q) : []), [rows, q]);
  const pick = (p: Place) => { onPick(p); setQ(p.label); setOpen(false); };
  return (
    <div className="absolute top-3 right-3 z-[500] w-[min(280px,calc(100%-90px))]">
      <input value={q} placeholder="City, state or country" aria-label="Search a place"
             onFocus={() => { setOpen(true); if (!rows) loadCities().then(setRows); }}
             onBlur={() => setTimeout(() => setOpen(false), 150)}
             onChange={(e) => { setQ(e.target.value); setHi(0); setOpen(true); }}
             onKeyDown={(e) => {
               if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => Math.min(h + 1, results.length - 1)); }
               else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
               else if (e.key === "Enter" && results[hi]) pick(results[hi]);
               else if (e.key === "Escape") setOpen(false);
             }}
             className="w-full rounded-lg bg-[#07070A]/90 backdrop-blur border border-white/15 px-3 py-2 text-sm text-white placeholder:text-[#7A7F96] focus:outline-none focus:border-[#E8629A]" />
      {open && q.trim().length >= 2 && (
        <ul className="mt-1 rounded-lg bg-[#111118] border border-white/10 shadow-xl overflow-hidden text-sm">
          {!rows ? <li className="px-3 py-2 text-[#7A7F96]">Loading cities…</li>
            : !results.length ? <li className="px-3 py-2 text-[#7A7F96]">Nothing by that name</li>
            : results.map((p, i) => (
              <li key={p.label + i}>
                <button onMouseDown={(e) => { e.preventDefault(); pick(p); }} onMouseEnter={() => setHi(i)}
                        className={`w-full text-left px-3 py-1.5 flex items-center gap-2 ${i === hi ? "bg-white/10 text-white" : "text-[#C8CEE0]"}`}>
                  <span className="truncate">{p.label}</span>
                  {p.kind !== "city" && <span className="ml-auto text-[10px] uppercase tracking-wider text-[#7A7F96]">{p.kind}</span>}
                </button>
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}

// ---- Local crowd: zoomed in on a city, each listener is a dot that fades in when they start a song and out when
// they stop. Dots are scattered around the city centre (never anyone's real spot: Bazzy only knows the city).
type Anchor = { key: string; lat: number; lng: number; listeners: number };
type Fan = { id: string; lat: number; lng: number; m?: any };
const CROWD_ZOOM = 8;
const MAX_FANS = 700;

function scatter(lat: number, lng: number, spread: number) {
  const a = Math.random() * Math.PI * 2, r = spread * Math.sqrt(Math.random()) * (0.25 + Math.random() * 0.75);
  return { lat: lat + r * Math.sin(a), lng: lng + (r * Math.cos(a)) / Math.max(0.3, Math.cos((lat * Math.PI) / 180)) };
}

/** Draw the crowd. Real data: one dot per play in the last few minutes, around its city. Demo: every city in
 *  view (any city of 15,000+ people) gets a crowd that churns as people come and go. */
export function useCrowd({ L, map, ready, view, cities, plays, demo }: {
  L: any; map: any; ready: boolean; view: { bounds: any; zoom: number } | null; demo: boolean;
  cities: { city: string; lat: number; lng: number; listeners: number }[];
  plays: { song: string; at: string; city?: string | null; lat: number | null; lng: number | null }[];
}) {
  const layer = useRef<any>(null);
  const fans = useRef<Map<string, Fan[]>>(new Map());
  const [rows, setRows] = useState<CityRow[] | null>(null);
  const [beat, setBeat] = useState(0);
  const close = !!view && view.zoom >= CROWD_ZOOM;
  // Cities and plays change every half second in the demo; the crowd moves on its own beat, so read them from refs
  const citiesRef = useRef(cities); citiesRef.current = cities;
  const playsRef = useRef(plays); playsRef.current = plays;
  const playsKey = demo ? "" : plays.map((p) => p.at).join("|");

  useEffect(() => { if (demo && close && !rows) loadCities().then(setRows); }, [demo, close, rows]);
  useEffect(() => {
    if (!close) return;
    const id = setInterval(() => setBeat((b) => b + 1), 1400);
    return () => clearInterval(id);
  }, [close]);

  useEffect(() => {
    if (!L || !map || !ready) return;
    layer.current ??= L.layerGroup().addTo(map);
    const add = (f: Fan) => {
      f.m = L.marker([f.lat, f.lng], { interactive: false, keyboard: false, icon: L.divIcon({ className: "", iconSize: [7, 7], html: '<div class="bz-fan"></div>' }) }).addTo(layer.current);
      requestAnimationFrame(() => f.m?.getElement()?.firstElementChild?.classList.add("on"));
    };
    const drop = (f: Fan) => {
      const m = f.m; f.m = null;
      m?.getElement()?.firstElementChild?.classList.remove("on");
      setTimeout(() => m?.remove(), 700);
    };
    if (!close) { fans.current.forEach((fs) => fs.forEach(drop)); fans.current.clear(); return; }

    // Who's around right now
    const anchors: Anchor[] = [];
    if (demo) {
      const seen = new Set<string>();
      for (const c of citiesRef.current) if (inView(view, c.lat, c.lng)) { anchors.push({ key: c.city, lat: c.lat, lng: c.lng, listeners: c.listeners }); seen.add(fold(c.city)); }
      for (const r of rows ?? []) {
        if (anchors.length > 60) break;
        if (!inView(view, r[3], r[4]) || seen.has(fold(r[0]))) continue;
        anchors.push({ key: `${r[0]}|${r[3]}`, lat: r[3], lng: r[4], listeners: r[5] * 3 });
      }
    }
    const want = new Map<string, number>();
    const at = new Map<string, Anchor>();
    if (demo) {
      for (const a of anchors) {
        // A share of the city listening right now, wobbling a little from beat to beat
        const base = Math.min(45, Math.max(2, Math.round(Math.sqrt(a.listeners) / 3)));
        want.set(a.key, Math.max(1, Math.round(base * (0.8 + Math.random() * 0.4))));
        at.set(a.key, a);
      }
    }
    // Real plays: one dot each, kept while the play is recent
    const real = new Map<string, Fan>();
    if (!demo) for (const p of playsRef.current) {
      if (p.lat == null || p.lng == null || !inView(view, p.lat, p.lng)) continue;
      real.set(`${p.song}|${p.at}|${p.lat}|${p.lng}`, { id: "", lat: p.lat, lng: p.lng });
    }

    let total = 0;
    if (demo) {
      for (const [key, fs] of Array.from(fans.current)) if (!want.has(key)) { fs.forEach(drop); fans.current.delete(key); }
      for (const [key, n] of Array.from(want)) {
        const a = at.get(key)!;
        const fs = fans.current.get(key) ?? [];
        // Some people stop, some start
        for (let i = fs.length - 1; i >= 0; i--) if (Math.random() < 0.12) { drop(fs[i]); fs.splice(i, 1); }
        while (fs.length > n) drop(fs.splice(Math.floor(Math.random() * fs.length), 1)[0]);
        const spread = 0.05 + Math.min(0.15, Math.sqrt(a.listeners) / 2500);
        while (fs.length < n && total + fs.length < MAX_FANS) { const f = { id: Math.random().toString(36).slice(2), ...scatter(a.lat, a.lng, spread) }; add(f); fs.push(f); }
        fans.current.set(key, fs);
        total += fs.length;
      }
    } else {
      const fs = fans.current.get("real") ?? [];
      const keep: Fan[] = [];
      for (const f of fs) { if (real.has(f.id)) { keep.push(f); real.delete(f.id); } else drop(f); }
      for (const [id, p] of Array.from(real)) { if (keep.length >= MAX_FANS) break; const f = { id, ...scatter(p.lat, p.lng, 0.06) }; add(f); keep.push(f); }
      fans.current.set("real", keep);
    }
  }, [L, map, ready, view, close, beat, rows, demo, playsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  return close;
}

// ---- Drag a circle: press anywhere on the map and pull out; the radius shows as you drag (miles and km).
const MILE_M = 1609.344;
export function radiusLabel(m: number) {
  const mi = m / MILE_M, km = m / 1000;
  const f = (x: number) => (x < 10 ? x.toFixed(1) : Math.round(x).toLocaleString());
  return `${f(mi)} mi · ${f(km)} km`;
}
export type GeoCircle = { lat: number; lng: number; m: number };
/** While `on`, a press-and-drag on the map (mouse, trackpad or finger) draws a circle instead of panning, with
 *  its radius written beside your pointer. Letting go hands the circle to onDone (a tap with no drag cancels). */
export function useDragCircle({ L, map, ready, on, onDone, minMeters = 0 }: {
  L: any; map: any; ready: boolean; on: boolean; onDone: (c: GeoCircle | null) => void; minMeters?: number;
}) {
  const done = useRef(onDone); done.current = onDone;
  useEffect(() => {
    if (!L || !map || !ready || !on) return;
    const box = map.getContainer() as HTMLElement;
    map.dragging.disable(); map.boxZoom?.disable(); map.doubleClickZoom?.disable();
    box.style.cursor = "crosshair";
    let start: any = null, circle: any = null, tag: any = null, id = -1, swallow = false;
    const at = (e: PointerEvent) => map.mouseEventToLatLng(e);
    const draw = (p: any) => {
      const m = Math.max(minMeters, start.distanceTo(p));
      if (!circle) {
        circle = L.circle(start, { radius: m, color: "#F5C842", weight: 1.5, dashArray: "6 6", fillColor: "#F5C842", fillOpacity: 0.07, interactive: false }).addTo(map);
        tag = L.marker(p, { interactive: false, keyboard: false, zIndexOffset: 3000, icon: L.divIcon({ className: "", iconSize: [0, 0], html: "" }) }).addTo(map);
      }
      circle.setRadius(m);
      tag.setLatLng(p);
      const el = tag.getElement();
      if (el) el.innerHTML = `<div class="bz-rad">${radiusLabel(m)}</div>`;
      return m;
    };
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest(".leaflet-control")) return;
      e.preventDefault(); e.stopPropagation();
      start = at(e); id = e.pointerId;
      try { box.setPointerCapture(id); } catch {}
    };
    const move = (e: PointerEvent) => { if (start && e.pointerId === id) draw(at(e)); };
    const up = (e: PointerEvent) => {
      if (!start || e.pointerId !== id) return;
      const moved = start.distanceTo(at(e));
      const m = circle ? Math.max(minMeters, moved) : 0;
      const c = start;
      start = null; circle?.remove(); tag?.remove(); circle = tag = null;
      // Under a few pixels' worth is a tap, not a drag
      const px = map.latLngToContainerPoint(c).distanceTo(map.latLngToContainerPoint(at(e)));
      if (px > 6) swallow = true;   // the click that follows a drag isn't a tap on the map
      done.current(px > 6 && m > 0 ? { lat: +c.lat.toFixed(3), lng: +c.lng.toFixed(3), m } : null);
    };
    const click = (e: MouseEvent) => { if (swallow) { swallow = false; e.stopPropagation(); e.preventDefault(); } };
    box.addEventListener("click", click, true);
    box.addEventListener("pointerdown", down, true);
    box.addEventListener("pointermove", move);
    box.addEventListener("pointerup", up);
    box.addEventListener("pointercancel", up);
    return () => {
      box.removeEventListener("pointerdown", down, true);
      setTimeout(() => box.removeEventListener("click", click, true), 0);
      box.removeEventListener("pointermove", move);
      box.removeEventListener("pointerup", up);
      box.removeEventListener("pointercancel", up);
      circle?.remove(); tag?.remove();
      box.style.cursor = "";
      map.dragging.enable(); map.boxZoom?.enable(); map.doubleClickZoom?.enable();
    };
  }, [L, map, ready, on, minMeters]);
}
/** Is a point inside a drawn circle? */
export function inCircle(L: any, c: GeoCircle | null, lat: number | null, lng: number | null) {
  if (!c || !L || lat == null || lng == null) return true;
  return L.latLng(lat, lng).distanceTo([c.lat, c.lng]) <= c.m;
}
/** The circle button on the map (under the zoom buttons). */
export function CircleButton({ on, has, onClick }: { on: boolean; has: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} title="Drag on the map to draw a circle"
            className={`absolute top-[84px] left-[10px] z-[500] rounded-md border px-2 py-1 text-[11px] font-semibold ${on ? "bg-[#F5C842] text-black border-[#F5C842]" : "bg-[#111118] text-[#E8ECF7] border-white/15 hover:border-[#F5C842]"}`}>
      {on ? "Drag on the map…" : has ? "◯ Redraw" : "◯ Circle"}
    </button>
  );
}

// ---- Fireworks for milestones: every time a city passes another 1,000 listeners.
export const MILESTONE = 1000;
/** Watches each city's listener count; when one passes the next 1,000 mark it calls fire(city, mark). The first
 *  load only sets the starting point, so opening the map doesn't set off every city at once. */
export function useMilestones(cities: { city: string; country?: string | null; lat: number; lng: number; listeners: number }[] | undefined,
                              fire: (c: { city: string; lat: number; lng: number }, mark: number) => void, resetKey: unknown) {
  const last = useRef<Map<string, number> | null>(null);
  const cb = useRef(fire); cb.current = fire;
  useEffect(() => { last.current = null; }, [resetKey]);
  useEffect(() => {
    if (!cities?.length) return;
    const first = !last.current;
    const seen = last.current ?? new Map<string, number>();
    let fired = 0;
    for (const c of cities) {
      const key = `${c.city}|${c.country ?? ""}`;
      const mark = Math.floor(c.listeners / MILESTONE);
      const was = seen.get(key);
      if (!first && was != null && mark > was && mark > 0 && fired < 8) {
        // Passing several marks at once: celebrate the biggest (a platinum or gold mark beats a plain thousand)
        let best = mark;
        for (const every of [100, 10]) { const k = Math.floor(mark / every) * every; if (k > was) { best = k; break; } }
        cb.current(c, best * MILESTONE); fired++;
      }
      seen.set(key, Math.max(mark, was ?? 0));
    }
    last.current = seen;
  }, [cities]);
}
/** The note on the map about what the fireworks mean. */
export function FireworksNote() {
  return (
    <div className="absolute top-3 left-1/2 -translate-x-1/2 z-[500] pointer-events-none rounded-full bg-[#07070A]/85 border border-[#F5C842]/30 px-3 py-1 text-[11px] text-[#F5C842] text-center max-w-[70%]">
      🎆 Fireworks every time a city hits another {MILESTONE.toLocaleString()} listeners · 🏆 10,000 goes gold · 💿 100,000 platinum
    </div>
  );
}

/** The trophy shelf: every city that's gone gold (10,000+) or platinum (100,000+), and the next ones close. */
export function TrophyShelf({ cities, onPick }: { cities: { city: string; country?: string | null; lat: number; lng: number; listeners: number }[]; onPick?: (c: { lat: number; lng: number; city: string }) => void }) {
  const won = cities.filter((c) => c.listeners >= 10_000).sort((a, b) => b.listeners - a.listeners);
  const next = cities.filter((c) => c.listeners < 10_000 && c.listeners >= 5_000).sort((a, b) => b.listeners - a.listeners).slice(0, 3);
  const plat = won.filter((c) => c.listeners >= 100_000).length;
  const chip = "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors";
  return (
    <div className="rounded-2xl border border-[#F5C842]/25 bg-gradient-to-br from-[#1A1508] to-[#0B0D14] p-4 md:p-5">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 mb-3">
        <h3 className="font-black text-[#F5C842]">🏆 Cities unlocked</h3>
        <span className="text-xs text-[#B9BDD0]">{won.length ? `${won.length - plat} gold${plat ? ` · ${plat} platinum` : ""}` : "None yet"} · gold at 10,000 listeners, platinum at 100,000</span>
      </div>
      {won.length > 0 && (
        <div className="flex flex-wrap gap-2 mb-3">
          {won.slice(0, 40).map((c) => {
            const p = c.listeners >= 100_000;
            return (
              <button key={`${c.city}|${c.country}`} onClick={() => onPick?.(c)} title={`${c.listeners.toLocaleString()} listeners`}
                      className={`${chip} ${p ? "border-[#E8ECF7]/60 bg-[#E8ECF7]/10 text-[#E8ECF7] hover:bg-[#E8ECF7]/20" : "border-[#F5C842]/50 bg-[#F5C842]/10 text-[#F5C842] hover:bg-[#F5C842]/20"}`}>
                {p ? "💿" : "🏆"} <b>{c.city}</b> <span className="opacity-70 font-mono">{c.listeners >= 1000 ? `${Math.floor(c.listeners / 1000)}K` : c.listeners}</span>
              </button>
            );
          })}
          {won.length > 40 && <span className="text-xs text-[#7A7F96] self-center">+{won.length - 40} more</span>}
        </div>
      )}
      {next.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[10px] uppercase tracking-[0.2em] text-[#7A7F96]">Closest to gold</div>
          {next.map((c) => (
            <button key={`${c.city}|${c.country}`} onClick={() => onPick?.(c)} className="w-full flex items-center gap-3 text-xs text-left">
              <span className="w-32 truncate text-[#E8ECF7]">{c.city}</span>
              <span className="flex-1 h-1.5 rounded-full bg-white/5 overflow-hidden"><span className="block h-full bg-gradient-to-r from-[#B8860B] to-[#F5C842]" style={{ width: `${(c.listeners / 10_000) * 100}%` }} /></span>
              <span className="w-28 text-right font-mono text-[#B9BDD0]">{c.listeners.toLocaleString()} / 10,000</span>
            </button>
          ))}
        </div>
      )}
      {!won.length && !next.length && <p className="text-xs text-[#7A7F96]">A city goes gold when 10,000 people there have listened.</p>}
    </div>
  );
}

/** The big revenue number: always one line, sized to fill its column. It only gets smaller when a new digit
 *  would no longer fit (not on every tick), so it never spills over the stats beside it. */
export function BigCounter({ value }: { value: number }) {
  const box = useRef<HTMLDivElement>(null);
  const txt = useRef<HTMLSpanElement>(null);
  const [px, setPx] = useState(36);
  const text = `◈ ${value >= 100000 ? Math.round(value).toLocaleString() : value.toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 })}`;
  const shape = text.replace(/\d/g, "0");   // re-fit when the number of digits changes, not every tick
  useEffect(() => {
    const fit = () => {
      const b = box.current, t = txt.current;
      if (!b || !t) return;
      const max = window.innerWidth >= 768 ? 40 : 28;
      t.style.fontSize = `${max}px`;
      const w = t.scrollWidth;
      setPx(w > b.clientWidth ? Math.max(14, Math.floor(max * (b.clientWidth / w) * 0.98)) : max);
    };
    fit();
    const ro = new ResizeObserver(fit);
    if (box.current) ro.observe(box.current);
    return () => ro.disconnect();
  }, [shape]);
  return (
    <div ref={box} className="min-w-0 w-full overflow-hidden">
      <span ref={txt} style={{ fontSize: px, lineHeight: 1.15 }} className="inline-block font-black font-mono text-[#F5C842] tabular-nums whitespace-nowrap">{text}</span>
    </div>
  );
}
