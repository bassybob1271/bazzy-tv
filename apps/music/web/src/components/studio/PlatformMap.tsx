"use client";
import "leaflet/dist/leaflet.css";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, PlatformLive, PlatformMapData } from "@/lib/api";
import { createDarkMap, dotStyle, heatStyle, MAP_CSS, milestone } from "./darkMap";
import { CircleButton, CitySearch, TrophyShelf, FireworksNote, flyToPlace, flyToRegion, GeoCircle, inCircle, inView, radiusLabel, RegionPicker, useCrowd, useDragCircle, useMapView, useMilestones, useTicker } from "./mapBits";
import { DEMO_LABEL, useDemoMode, useDemoSim } from "./demoSim";

const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: Math.abs(n) >= 1000 ? 0 : 3 });
const usd = (c: number) => `$${(c / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ago = (iso: string) => { const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000)); return s < 60 ? `${s}s ago` : `${Math.round(s / 60)}m ago`; };

/** Bazzy staff: every artist's listeners on one global map, what's playing right now (green pulses), and all
 *  revenue, live. */
export function PlatformMap({ demoLogin = false, artistNames = [], songNames = [] }: { demoLogin?: boolean; artistNames?: string[]; songNames?: string[] }) {
  const el = useRef<HTMLDivElement>(null);
  const L = useRef<any>(null);
  const map = useRef<any>(null);
  const ringLayer = useRef<any>(null);
  const [drawing, setDrawing] = useState(false);
  const [circle, setCircle] = useState<GeoCircle | null>(null);
  const heat = useRef<any>(null);
  const nowLayer = useRef<any>(null);
  const [days, setDays] = useState(30);
  const [realData, setData] = useState<PlatformMapData | null>(null);
  const [realLive, setLive] = useState<PlatformLive | null>(null);
  // Demo: the demo login always, staff when they switch it on. Simulated in the browser; nothing real changes.
  const [demoSwitch, setDemoSwitch] = useDemoMode();
  const demo = demoLogin || demoSwitch;
  const sim = useDemoSim(demo, "platform", songNames.length ? songNames : ["Do Whatcha Wanna", "Casanova", "Lagos Taxi", "Rain on Royal", "Afterglow"],
                         artistNames.length ? artistNames : ["Rebirth Brass Band", "Ayo Mensah", "Bayou Static", "Ivy Okafor"]);
  const simMap = useMemo(() => (demo ? sim.platformMap(days) : null), [demo, sim.cities, days]); // eslint-disable-line react-hooks/exhaustive-deps
  const data = demo ? simMap : realData;
  const live = demo ? sim.platformLive() : realLive;
  const [ready, setReady] = useState(false);
  const [region, setRegion] = useState("world");
  const view = useMapView(map.current, ready);

  useEffect(() => {
    if (demoLogin) return;
    const get = () => api.team.platformMap(days).then(setData).catch(() => {});
    get();
    const id = setInterval(get, 30000);   // city totals keep up, so milestones show while you watch
    return () => clearInterval(id);
  }, [days, demoLogin]);
  useEffect(() => {
    if (demoLogin) return;
    let on = true;
    const tick = () => api.team.platformLive().then((x) => on && setLive(x)).catch(() => {});
    tick();
    const id = setInterval(tick, 5000);
    return () => { on = false; clearInterval(id); };
  }, []);
  useEffect(() => {
    let dead = false;
    if (!el.current || map.current) return;
    createDarkMap(el.current, () => dead).then((r) => {
      if (!r) return;
      if (dead) { r.map.remove(); return; }
      L.current = r.L;
      map.current = r.map;
      heat.current = r.L.layerGroup().addTo(r.map);
      nowLayer.current = r.L.layerGroup().addTo(r.map);
      r.map.on("dragstart", () => setRegion(""));
      setReady(true);
    });
    return () => { dead = true; map.current?.remove(); map.current = null; };
  }, []);

  useEffect(() => {
    const Lf = L.current;
    if (!ready || !Lf || !data) return;
    heat.current.clearLayers();
    const max = Math.max(1, ...data.cities.map((c) => c.listeners));
    for (const c of data.cities) {
      const k = Math.sqrt(c.listeners / max);
      Lf.circleMarker([c.lat, c.lng], heatStyle(k)).addTo(heat.current);
      Lf.circleMarker([c.lat, c.lng], dotStyle(k))
        .bindTooltip(`<b>${c.city}</b>${c.region ? `, ${c.region}` : ""} ${c.country ?? ""} · <span style="color:#E8629A">${c.listeners.toLocaleString()} listeners</span>` +
          `<br><span style="color:#A0A8C0">${c.listens.toLocaleString()} listens · ◈ ${fmt(c.credits)} spent · ${c.artists} artist${c.artists === 1 ? "" : "s"}</span>` +
          (c.top_artist ? `<br><span style="color:#F5C842">Top: ${c.top_artist}</span>` : ""), { direction: "right", offset: [10, 0], className: "bazzy-tip" })
        .addTo(heat.current);
    }
  }, [data, ready]);

  useEffect(() => {
    const Lf = L.current;
    if (!ready || !Lf || !live) return;
    nowLayer.current.clearLayers();
    const seen = new Set<string>();
    for (const p of live.now_playing) {
      if (p.lat == null || p.lng == null) continue;
      const key = `${p.lat},${p.lng}`;
      if (seen.has(key)) continue;
      seen.add(key);
      Lf.marker([p.lat, p.lng], { icon: Lf.divIcon({ className: "", html: '<div class="bz-now"></div>', iconSize: [14, 14] }) })
        .bindTooltip(`<b>♪ ${p.song}</b> · ${p.artist}<br><span style="color:#A0A8C0">${p.city ?? ""} · ${ago(p.at)}</span>`, { direction: "top", className: "bazzy-tip" })
        .addTo(nowLayer.current);
    }
  }, [live, ready]);

  // Fireworks: a city passing another 1,000 listeners
  useMilestones(data?.cities, (c, mark) => { if (L.current && map.current) milestone(L.current, map.current, c.lat, c.lng, c.city, mark); }, `${demo}|${days}`);

  // Drag a circle on the map: the numbers under it then count only what's inside
  useDragCircle({ L: L.current, map: map.current, ready, on: drawing, onDone: (c) => { setDrawing(false); if (c) setCircle(c); } });
  useEffect(() => {
    const Lf = L.current;
    ringLayer.current?.remove(); ringLayer.current = null;
    if (!Lf || !map.current || !circle) return;
    ringLayer.current = Lf.circle([circle.lat, circle.lng], { radius: circle.m, color: "#F5C842", weight: 1.5, dashArray: "6 6", fillColor: "#F5C842", fillOpacity: 0.06, interactive: false }).addTo(map.current);
  }, [circle, ready]);
  const inScope = (lat: number | null, lng: number | null) => (circle ? inCircle(L.current, circle, lat, lng) : inView(view, lat, lng));

  const gross = useTicker(live?.gross_credits ?? 0);
  const today = useTicker(live?.today.credits ?? 0);
  // Scoped to what's on screen: reach, playing now and top countries follow the region you're looking at
  const scoped = !!circle || (region ? region !== "world" : (view?.zoom ?? 2) > 2);
  const where = circle ? "in circle" : "in view";
  const vis = useMemo(() => {
    const cities = (data?.cities ?? []).filter((c) => inScope(c.lat, c.lng));
    const byC: Record<string, { country: string; listeners: number; credits: number }> = {};
    for (const c of cities) { const k = c.country ?? "??"; const x = byC[k] ??= { country: k, listeners: 0, credits: 0 }; x.listeners += c.listeners; x.credits += c.credits; }
    return { cities: cities.length, listeners: cities.reduce((a, c) => a + c.listeners, 0),
             countries: Object.values(byC).sort((a, b) => b.listeners - a.listeners) };
  }, [data, view, circle]); // eslint-disable-line react-hooks/exhaustive-deps
  const crowd = useCrowd({ L: L.current, map: map.current, ready, view, demo, cities: data?.cities ?? [], plays: live?.now_playing ?? [] });
  const playing = (live?.now_playing ?? []).filter((p) => inScope(p.lat, p.lng));

  return (
    <div className="space-y-4">
      <style>{MAP_CSS}</style>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-black mr-2">Bazzy Music worldwide</h2>
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Time range"
                className="rounded-lg bg-[#0A0C14] border border-white/10 px-3 py-1.5 text-sm">
          <option value={1}>Today</option><option value={7}>7 days</option><option value={30}>30 days</option><option value={365}>1 year</option><option value={3650}>All time</option>
        </select>
        {demo && <span className="text-[10px] uppercase tracking-[0.2em] font-bold px-2 py-1 rounded bg-[#F5C842] text-black">{DEMO_LABEL}</span>}
        {!demoLogin && <label className="flex items-center gap-1.5 text-xs text-[#A0A8C0]"><input type="checkbox" checked={demoSwitch} onChange={(e) => setDemoSwitch(e.target.checked)} /> Demo</label>}
        <span className="text-xs text-[#5A607A] ml-auto"><span className="inline-block w-2 h-2 rounded-full bg-[#3DCC7E] mr-1 align-middle" /> playing now · glow = listeners</span>
      </div>
      <RegionPicker value={region} onPick={(r) => { setRegion(r.id); setCircle(null); flyToRegion(map.current, r); }} />
      <div className="rounded-2xl overflow-hidden border border-white/10 shadow-[0_0_60px_rgba(232,98,154,.12)]">
        <div className="relative">
          <div ref={el} className="relative z-0 isolate h-[460px] md:h-[560px] w-full" />
          <CitySearch onPick={(p) => { setRegion(""); flyToPlace(map.current, p); }} />
          <FireworksNote />
          <CircleButton on={drawing} has={!!circle} onClick={() => setDrawing((d) => !d)} />
          {circle && !drawing && (
            <div className="absolute top-[112px] left-[10px] z-[500] rounded-md bg-[#0A0C14]/90 border border-[#F5C842]/40 px-2.5 py-1.5 text-[11px] text-[#E8ECF7]">
              <span className="text-[#F5C842] font-bold">{radiusLabel(circle.m)}</span> radius · {vis.listeners.toLocaleString()} listeners
              <button onClick={() => setCircle(null)} className="ml-2 text-[#A0A8C0] hover:text-white" aria-label="Clear circle">✕</button>
            </div>
          )}
          {crowd && <div className="absolute bottom-3 left-3 z-[500] rounded-md bg-[#0A0C14]/85 border border-white/10 px-2.5 py-1 text-[11px] text-[#A0A8C0]"><span className="inline-block w-1.5 h-1.5 rounded-full bg-[#3DCC7E] mr-1.5 align-middle" />Each dot is someone listening now · placed around the city, not where they are</div>}
        </div>
        <div className="bg-[#0B0D14] border-t border-white/10 px-4 md:px-6 py-4 grid grid-cols-2 md:grid-cols-6 gap-4 items-center">
          <div className="col-span-2">
            <div className="flex items-center gap-2 text-[10px] uppercase tracking-[0.2em] text-[#A0A8C0]">
              <span className="relative flex w-2 h-2"><span className="absolute inline-flex w-full h-full rounded-full bg-[#3DCC7E] opacity-75 animate-ping" /><span className="relative inline-flex w-2 h-2 rounded-full bg-[#3DCC7E]" /></span>
              All revenue, all artists
            </div>
            <div className="text-2xl md:text-4xl font-black font-mono text-[#F5C842] tabular-nums whitespace-nowrap">◈ {gross >= 100000 ? Math.round(gross).toLocaleString() : gross.toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 })}</div>
            <div className="text-xs text-[#5A607A]">{usd(gross)} · ◈ {fmt(live?.paid_credits ?? 0)} paid to creators</div>
          </div>
          <Stat k="Today" v={`◈ ${fmt(today)}`} sub={`${(live?.today.listens ?? 0).toLocaleString()} listens`} c="#3DCC7E" />
          <Stat k="Playing now" v={(live?.listening_now ?? 0).toLocaleString()} sub="last 5 minutes" c="#3DCC7E" />
          <Stat k="Sync today" v={`◈ ${fmt(live?.today.sync_credits ?? 0)}`} sub="licensed" c="#F5C842" />
          <Stat k={scoped ? `Reach ${where}` : "Reach"} v={vis.listeners.toLocaleString()} sub={`${vis.cities} cities · ${vis.countries.length} countries`} />
        </div>
      </div>
      <div className="grid lg:grid-cols-2 gap-4">
        <section className="rounded-2xl border border-white/8 bg-[#12151E] p-5">
          <h3 className="font-bold mb-3">Playing now{scoped ? ` · ${where}` : ""}</h3>
          {!playing.length ? <p className="text-sm text-[#5A607A]">Nothing{scoped ? " here" : ""} in the last 10 minutes.</p> : (
            <ul className="space-y-1.5 text-sm max-h-80 overflow-y-auto">
              {playing.map((p, i) => (
                <li key={i} className="flex items-center gap-2">
                  <span className="text-[#3DCC7E]">♪</span>
                  <span className="truncate"><b>{p.song}</b> <span className="text-[#A0A8C0]">· {p.artist}</span></span>
                  <span className="ml-auto text-[11px] text-[#5A607A] whitespace-nowrap">{p.city ?? "somewhere"}{p.country ? `, ${p.country}` : ""} · {ago(p.at)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="rounded-2xl border border-white/8 bg-[#12151E] p-5">
          <h3 className="font-bold mb-3">Top countries{scoped ? ` · ${where}` : ""}</h3>
          <ul className="space-y-1.5 text-sm max-h-80 overflow-y-auto">
            {vis.countries.slice(0, 20).map((c) => (
              <li key={c.country} className="flex items-center gap-3">
                <span className="w-10 font-mono text-[#A0A8C0]">{c.country}</span>
                <span className="flex-1 h-1.5 rounded-full bg-white/5 overflow-hidden">
                  <span className="block h-full bg-gradient-to-r from-[#E8629A] to-[#F5C842]" style={{ width: `${(c.listeners / Math.max(1, vis.countries[0].listeners)) * 100}%` }} />
                </span>
                <span className="w-20 text-right font-mono">{c.listeners.toLocaleString()}</span>
                <span className="w-32 text-right font-mono text-[#F5C842] whitespace-nowrap">◈ {fmt(c.credits)}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
      {data && data.cities.length > 0 && <TrophyShelf cities={data.cities} onPick={(c) => { setRegion(""); map.current?.flyTo([c.lat, c.lng], 6); }} />}
    </div>
  );
}

function Stat({ k, v, sub, c }: { k: string; v: string; sub: string; c?: string }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-[#5A607A]">{k}</div>
      <div className="text-lg md:text-xl font-black font-mono tabular-nums whitespace-nowrap" style={{ color: c }}>{v}</div>
      <div className="text-[11px] text-[#5A607A] truncate">{sub}</div>
    </div>
  );
}
