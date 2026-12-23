"use client";
import "leaflet/dist/leaflet.css";
import { createDarkMap, dotStyle, heatStyle, MAP_CSS, milestone } from "./darkMap";
import { BigCounter, CircleButton, CitySearch, TrophyShelf, FireworksNote, flyToPlace, flyToRegion, inView, RegionPicker, useCrowd, useDragCircle, useMapView, useMilestones, useTicker } from "./mapBits";
import { DEMO_LABEL, useDemoMode, useDemoSim } from "./demoSim";
import { DemoFans, useDemoFans } from "./demoFans";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { api, ArtistPage, Audience, FanBlast, FanCity, FanMap as FanMapData, FanReply, LiveCounter, Presale } from "@/lib/api";
import { Btn, Card, Field, inputCls } from "./ui";
import { useStudioAccess } from "./access";

const PINK = "#E8629A";
const GOLD = "#F5C842";
const MILE = 1609.344;
const RADII = [100, 150, 250, 500, 1000, 2500];
const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: Math.abs(n) >= 1000 ? 0 : 3 });
const usd = (c: number) => `$${(c / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The artist's listener heat map: glowing city blobs (hover for listener counts), a live revenue counter
 *  under it, a radius to aim a message or a tour presale at, and the presales themselves. */
export function FanMap({ artist, demoLogin = false, canToggleDemo = false }: { artist: ArtistPage; demoLogin?: boolean; canToggleDemo?: boolean }) {
  const el = useRef<HTMLDivElement>(null);
  const L = useRef<any>(null);
  const map = useRef<any>(null);
  const [drawing, setDrawing] = useState(false);
  const layer = useRef<any>(null);
  const ring = useRef<any>(null);
  const pulses = useRef<any>(null);
  const [realData, setData] = useState<FanMapData | null>(null);
  const [realLive, setLive] = useState<LiveCounter | null>(null);
  // Demo: the demo login always, staff when they switch it on. Simulated in the browser; nothing real changes.
  const [demoSwitch, setDemoSwitch] = useDemoMode();
  const demo = demoLogin || (canToggleDemo && demoSwitch);
  const songNames = useMemo(() => artist.releases.flatMap((r) => r.tracks.map((t) => t.title)), [artist]);
  const sim = useDemoSim(demo, "artist", songNames);
  const data: FanMapData | null = demo ? {
    artist: artist, days: 90, cities: sim.cities, presales: [],   // presales and area filled in below from the demo fans
    totals: { cities: sim.cities.length, listeners: sim.listeners, listens: sim.cities.reduce((a, c) => a + c.listens, 0),
              credits: sim.cities.reduce((a, c) => a + c.credits, 0), earned: sim.cities.reduce((a, c) => a + c.earned, 0),
              votes: sim.cities.reduce((a, c) => a + c.votes, 0) },
  } : realData;
  const live: LiveCounter | null = demo ? sim.artistLive() : realLive;
  const [days, setDays] = useState(90);
  const [track, setTrack] = useState("");
  const [center, setCenter] = useState<{ lat: number; lng: number; label: string } | null>(null);
  const [miles, setMiles] = useState<number>(100);
  // Demo: messages and presales are simulated too (nothing is sent, nothing touches credits)
  const demoFans = useDemoFans(demo, sim.cities, artist);
  if (demo && data) { data.presales = demoFans.presales; data.area = demoFans.area(center, miles); }
  // Picking a city from either box's list: same as tapping it on the map
  const pickCity = (c: FanCity) => { setCenter({ lat: c.lat, lng: c.lng, label: c.city }); map.current?.flyTo([c.lat, c.lng], 6); };
  const [err, setErr] = useState("");
  const [sentKey, setSentKey] = useState(0);
  const [mapReady, setMapReady] = useState(false);
  const [region, setRegion] = useState("world");
  const view = useMapView(map.current, mapReady);

  const tracks = useMemo(() => artist.releases.flatMap((r) => r.tracks.map((t) => ({ id: t.id, title: t.title }))), [artist]);

  const load = useCallback(async () => {
    try {
      setData(await api.fans.map({ days, track_id: track || undefined, ...(center ? { lat: center.lat, lng: center.lng, miles } : {}) }));
    } catch (e: any) { setErr(e.message); }
  }, [days, track, center, miles]);
  useEffect(() => {
    load();
    const id = setInterval(load, 20000);   // blobs and city totals keep up while you watch
    return () => clearInterval(id);
  }, [load]);

  // The live counter: every 5 seconds
  useEffect(() => {
    let on = true;
    const tick = () => api.fans.live().then((x) => on && setLive(x)).catch(() => {});
    tick();
    const id = setInterval(tick, 5000);
    return () => { on = false; clearInterval(id); };
  }, []);

  // The map itself (Leaflet, loaded in the browser only)
  useEffect(() => {
    let dead = false;
    if (!el.current || map.current) return;
    createDarkMap(el.current, () => dead).then((r) => {
      if (!r) return;
      if (dead) { r.map.remove(); return; }
      const { L: Lf, map: m } = r;
      L.current = Lf;
      m.on("click", (e: any) => setCenter({ lat: +e.latlng.lat.toFixed(2), lng: +e.latlng.lng.toFixed(2), label: "" }));
      layer.current = Lf.layerGroup().addTo(m);
      pulses.current = Lf.layerGroup().addTo(m);
      map.current = m;
      m.on("dragstart", () => setRegion(""));   // panning by hand leaves the preset
      setMapReady(true);
      setData((d) => (d ? { ...d } : d));   // draw whatever already loaded
    });
    return () => { dead = true; map.current?.remove(); map.current = null; setMapReady(false); };
  }, []);

  // Draw the blobs
  useEffect(() => {
    const Lf = L.current, m = map.current;
    if (!Lf || !m || !data) return;
    layer.current.clearLayers();
    const max = Math.max(1, ...data.cities.map((c) => c.listeners));
    for (const c of data.cities) {
      const k = Math.sqrt(c.listeners / max);
      Lf.circleMarker([c.lat, c.lng], heatStyle(k)).addTo(layer.current);
      const dot = Lf.circleMarker([c.lat, c.lng], dotStyle(k));
      dot.bindTooltip(
        `<b>${c.city}</b>${c.region ? `, ${c.region}` : ""} · <span style="color:${PINK}">${c.listeners.toLocaleString()} listener${c.listeners === 1 ? "" : "s"}</span>` +
        `<br><span style="color:#B9BDD0">${c.listens.toLocaleString()} listens · ◈ ${fmt(c.earned)} earned</span>` +
        (c.votes ? `<br><span style="color:${GOLD}">${c.votes} want a show here</span>` : ""),
        { direction: "right", offset: [10, 0], className: "bazzy-tip" });
      dot.on("click", (e: any) => { Lf.DomEvent.stopPropagation(e); setCenter({ lat: c.lat, lng: c.lng, label: c.city }); });
      dot.addTo(layer.current);
    }
    for (const p of data.presales.filter((p) => p.lat !== null && (p.status === "open" || p.status === "confirmed"))) {
      Lf.circleMarker([p.lat, p.lng], { radius: 9, color: GOLD, weight: 2, fill: false })
        .bindTooltip(`<b>${p.city}</b> presale · ${p.committed}/${p.goal}`, { direction: "left", className: "bazzy-tip" }).addTo(layer.current);
    }
  }, [data]);

  // Playing now: a green pulse wherever someone is listening (the last 10 minutes)
  useEffect(() => {
    const Lf = L.current;
    if (!Lf || !pulses.current || !live?.now_playing) return;
    pulses.current.clearLayers();
    const seen = new Set<string>();
    for (const p of live.now_playing) {
      if (p.lat == null || p.lng == null || seen.has(`${p.lat},${p.lng}`)) continue;
      seen.add(`${p.lat},${p.lng}`);
      const mins = Math.max(0, Math.round((Date.now() - new Date(p.at).getTime()) / 60000));
      Lf.marker([p.lat, p.lng], { icon: Lf.divIcon({ className: "", html: '<div class="bz-now"></div>', iconSize: [14, 14] }), zIndexOffset: 1000 })
        .bindTooltip(`<b>♪ ${p.song}</b><br><span style="color:#B9BDD0">${p.city ?? ""} · ${mins ? `${mins}m ago` : "just now"} · ◈ ${fmt(p.credits)}</span>`,
                     { direction: "top", className: "bazzy-tip" })
        .addTo(pulses.current);
    }
  }, [live]);

  // Fireworks: a city passing another 1,000 listeners
  useMilestones(data?.cities, (c, mark) => { if (L.current && map.current) milestone(L.current, map.current, c.lat, c.lng, c.city, mark); }, `${demo}|${days}|${track}`);

  // Drag a circle: it becomes the area (messages and presales reach 100 miles and up, so smaller ones round up)
  useDragCircle({ L: L.current, map: map.current, ready: mapReady, on: drawing, minMeters: 100 * MILE,
    onDone: (c) => { setDrawing(false); if (c) { setCenter({ lat: +c.lat.toFixed(2), lng: +c.lng.toFixed(2), label: "" }); setMiles(Math.min(12500, Math.max(100, Math.round(c.m / MILE)))); } } });

  // The radius ring
  useEffect(() => {
    const Lf = L.current, m = map.current;
    if (!Lf || !m) return;
    ring.current?.remove();
    ring.current = null;
    if (center) {
      ring.current = Lf.circle([center.lat, center.lng], { radius: miles * MILE, color: GOLD, weight: 1.5, dashArray: "6 6", fillColor: GOLD, fillOpacity: 0.06 }).addTo(m);
    }
  }, [center, miles, data]);

  const nearest = useMemo(() => {
    if (!center || !data?.cities.length) return null;
    return [...data.cities].sort((a, b) => (a.lat - center.lat) ** 2 + (a.lng - center.lng) ** 2 - ((b.lat - center.lat) ** 2 + (b.lng - center.lng) ** 2))[0];
  }, [center, data]);
  const areaName = center ? (center.label || nearest?.city || `${center.lat}, ${center.lng}`) : "";
  // Close up on a city: each listener a dot, coming and going
  const crowd = useCrowd({ L: L.current, map: map.current, ready: mapReady, view, demo, cities: data?.cities ?? [], plays: live?.now_playing ?? [] });
  // What's on screen: the numbers under the map follow the region you're looking at
  const inViewTotals = useMemo(() => {
    const cs = (data?.cities ?? []).filter((c) => inView(view, c.lat, c.lng));
    return { listeners: cs.reduce((a, c) => a + c.listeners, 0), cities: cs.length };
  }, [data, view]);

  return (
    <div className="space-y-6 pb-16">
      <style>{MAP_CSS}</style>

      <div className="flex flex-wrap items-center gap-2">
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} className={`${inputCls} !w-auto`} aria-label="Time range">
          <option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option>
          <option value={365}>Last year</option><option value={3650}>All time</option>
        </select>
        <select value={track} onChange={(e) => setTrack(e.target.value)} className={`${inputCls} !w-auto max-w-[260px]`} aria-label="Song">
          <option value="">All songs</option>
          {tracks.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
        </select>
        {demo && <span className="text-[10px] uppercase tracking-[0.2em] font-bold px-2 py-1 rounded bg-[#F5C842] text-black">{DEMO_LABEL}</span>}
        {canToggleDemo && !demoLogin && (
          <label className="flex items-center gap-1.5 text-xs text-[#B9BDD0]"><input type="checkbox" checked={demoSwitch} onChange={(e) => setDemoSwitch(e.target.checked)} /> Demo</label>
        )}
        <span className="text-xs text-[#7A7F96] ml-auto">{demoLogin ? "Demo login: view only." : "Tap a city, or press ◯ Circle and drag out an area, to aim a message or a tour."}</span>
      </div>
      <RegionPicker value={region} onPick={(r) => { setRegion(r.id); flyToRegion(map.current, r); }} />

      <div className="rounded-2xl overflow-hidden border border-white/10 shadow-[0_0_60px_rgba(232,98,154,.12)]">
        {/* isolate: the map's buttons and notes stay inside the map, never over the site menu */}
        <div className="relative isolate">
          <div ref={el} className="relative z-0 isolate h-[440px] md:h-[540px] w-full" />
          <FireworksNote />
          {!demoLogin && <CircleButton on={drawing} has={!!center} onClick={() => setDrawing((d) => !d)} />}
          <CitySearch onPick={(p) => { setRegion(""); flyToPlace(map.current, p); if (!demoLogin && p.kind === "city") setCenter({ lat: p.lat, lng: p.lng, label: p.name }); }} />
          {crowd && <div className="absolute bottom-3 left-3 z-[500] rounded-md bg-[#07070A]/85 border border-white/10 px-2.5 py-1 text-[11px] text-[#B9BDD0]"><span className="inline-block w-1.5 h-1.5 rounded-full bg-[#3DCC7E] mr-1.5 align-middle" />Each dot is someone listening now · placed around the city, not where they are</div>}
        </div>
        <LiveBar live={live} totals={inViewTotals} scoped={!!region && region !== "world" || (!region && (view?.zoom ?? 2) > 2)} />
      </div>
      {err && <p className="text-sm text-[#FF8C8C]">{err}</p>}

      {center && data && (
        <Card title={`Within ${miles.toLocaleString()} miles of ${areaName}`} sub="Who's listening there, and who you can reach."
              right={<button onClick={() => setCenter(null)} className="text-xs text-[#B9BDD0] hover:text-white">Clear ✕</button>}>
          <div className="flex flex-wrap gap-2 mb-4">
            {RADII.map((r) => (
              <button key={r} onClick={() => setMiles(r)}
                      className={`text-xs px-3 py-1 rounded-full border ${miles === r ? "border-[#F5C842] text-[#F5C842]" : "border-white/15 text-[#B9BDD0]"}`}>
                {r.toLocaleString()} mi
              </button>
            ))}
          </div>
          {data.area && (
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              <Stat k="Listeners" v={fmt(data.area.listeners)} />
              <Stat k="Listens" v={fmt(data.area.listens)} />
              <Stat k="Earned here" v={`◈ ${fmt(data.area.earned)}`} c="#3DCC7E" />
              <Stat k="Want a show" v={fmt(data.area.votes)} c={GOLD} />
              <Stat k="You can message" v={data.area.reachable_few ? "Under 10" : fmt(data.area.reachable)} c={PINK} />
            </div>
          )}
        </Card>
      )}

      {<div className="grid lg:grid-cols-2 gap-6">
        <MessageFans center={center} miles={miles} areaName={areaName} track={track} tracks={tracks} onSent={() => { if (!demo) load(); setSentKey((k) => k + 1); }}
          cities={data?.cities ?? []} onCity={pickCity} onMiles={setMiles} onClear={() => setCenter(null)} demo={demo ? demoFans : undefined} />
        <PresaleForm center={center} miles={miles} areaName={areaName} onMade={() => { if (!demo) load(); }} cities={data?.cities ?? []} onCity={pickCity} onMiles={setMiles} demo={demo ? demoFans : undefined} />
      </div>}

      {demo ? <SentMessages key="demo" demo={demoFans} /> : !demoLogin && <SentMessages key={sentKey} />}
      {data && data.presales.length > 0 && <Presales list={data.presales} onChange={load} demo={demo ? demoFans : undefined} />}

      {data && data.cities.length > 0 && <TrophyShelf cities={data.cities} onPick={(c) => map.current?.flyTo([c.lat, c.lng], 6)} />}

      {data && data.cities.length > 0 && (
        <Card title="Top cities" sub="Hover a city on the map for the same numbers.">
          <div className="divide-y divide-white/5">
            {data.cities.slice(0, 15).map((c: FanCity) => (
              <button key={`${c.city}-${c.country}`} onClick={() => { setCenter({ lat: c.lat, lng: c.lng, label: c.city }); map.current?.flyTo([c.lat, c.lng], 6); }}
                      className="w-full flex items-center gap-3 py-2 text-sm text-left hover:bg-white/[0.03] px-1">
                <span className="flex-1 truncate">{c.city}<span className="text-[#7A7F96]">{c.region ? `, ${c.region}` : ""} {c.country}</span></span>
                <span className="font-mono text-[#E8629A] w-24 text-right">{c.listeners.toLocaleString()} ppl</span>
                <span className="font-mono text-[#3DCC7E] w-24 text-right">◈ {fmt(c.earned)}</span>
                <span className="font-mono text-[#F5C842] w-14 text-right">{c.votes ? `★ ${c.votes}` : ""}</span>
              </button>
            ))}
          </div>
        </Card>
      )}
      {data && !!data.hidden?.cities && (
        <p className="text-sm text-[#7A7F96]">
          {data.hidden.cities.toLocaleString()} {data.hidden.cities === 1 ? "city has" : "cities have"} fewer than {data.hidden.under} listeners, so {data.hidden.cities === 1 ? "it isn't" : "they aren't"} shown. That keeps every fan anonymous.
        </p>
      )}
      {data && data.cities.length === 0 && !data.hidden?.cities && (
        <p className="text-sm text-[#7A7F96]">No listens with a location yet. Cities show up here as fans play your songs.</p>
      )}
    </div>
  );
}

function Stat({ k, v, c }: { k: string; v: string; c?: string }) {
  return (
    <div className="rounded-xl bg-black/30 border border-white/5 px-3 py-2.5">
      <div className="text-[10px] uppercase tracking-wider text-[#7A7F96]">{k}</div>
      <div className="text-lg font-black font-mono" style={{ color: c }}>{v}</div>
    </div>
  );
}

/** Under the map: credits coming in, live. */
function LiveBar({ live, totals, scoped }: { live: LiveCounter | null; totals?: { listeners: number; cities: number }; scoped?: boolean }) {
  const gross = useTicker(live?.gross_credits ?? 0);
  const today = useTicker(live?.today.earned ?? 0);
  // Sync sits with the counter: requests waiting on you, and what licensing has brought in
  const [sync, setSync] = useState<{ waiting: number; open: number; licensed: number } | null>(null);
  useEffect(() => {
    const tick = () => api.sync.deals().then((ds) => {
      const mine = ds.filter((d) => d.role === "artist" || d.role === "approver");
      setSync({
        waiting: mine.filter((d) => d.actions.some((x) => ["respond", "accept", "approve", "counter"].includes(x))).length,
        open: mine.filter((d) => ["query", "open", "offered", "countered", "accepted"].includes(d.status)).length,
        licensed: mine.filter((d) => d.status === "licensed").reduce((n, d) => n + (d.fee_credits ?? 0), 0),
      });
    }).catch(() => {});
    tick();
    const id = setInterval(tick, 30000);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="bg-[#0B0D14] border-t border-white/10 px-4 md:px-6 py-4 grid grid-cols-2 md:grid-cols-6 gap-4 items-center">
      <div className="col-span-2 md:col-span-2 min-w-0">
        <div className="flex items-center gap-2 text-[10px] uppercase tracking-[0.2em] text-[#B9BDD0]">
          <span className="relative flex w-2 h-2"><span className="absolute inline-flex w-full h-full rounded-full bg-[#3DCC7E] opacity-75 animate-ping" /><span className="relative inline-flex w-2 h-2 rounded-full bg-[#3DCC7E]" /></span>
          Fans have spent on your music
        </div>
        <BigCounter value={gross} />
        <div className="text-xs text-[#7A7F96]">{usd(gross)} · ◈ {fmt(live?.paid_credits ?? 0)} paid out to you and your team</div>
      </div>
      <div>
        <div className="text-[10px] uppercase tracking-wider text-[#7A7F96]">Earned today</div>
        <div className="text-xl font-black font-mono text-[#3DCC7E] tabular-nums whitespace-nowrap">◈ {fmt(today)}</div>
        <div className="text-[11px] text-[#7A7F96]">{(live?.today.listens ?? 0).toLocaleString()} listens</div>
      </div>
      <div>
        <div className="text-[10px] uppercase tracking-wider text-[#7A7F96]">Listening now</div>
        <div className="text-xl font-black font-mono text-[#E8629A]">{(live?.listening_now ?? 0).toLocaleString()}</div>
        <div className="text-[11px] text-[#7A7F96] truncate">{live?.last?.city ? `latest: ${live.last.city}` : "last 5 minutes"}</div>
      </div>
      <Link href="/sync" className="group rounded-lg -m-2 p-2 hover:bg-white/5">
        <div className="text-[10px] uppercase tracking-wider text-[#7A7F96]">Sync <span className="group-hover:text-[#F5C842]">→</span></div>
        <div className="text-xl font-black font-mono text-[#F5C842]">◈ {fmt(sync?.licensed ?? 0)}</div>
        <div className="text-[11px] text-[#7A7F96]">
          {sync?.waiting ? <span className="text-[#F5C842] font-semibold">{sync.waiting} waiting on you</span> : `${sync?.open ?? 0} open request${sync?.open === 1 ? "" : "s"}`}
        </div>
      </Link>
      <div>
        <div className="text-[10px] uppercase tracking-wider text-[#7A7F96]">{scoped ? "In this region" : "On the map"}</div>
        <div className="text-xl font-black font-mono">{(totals?.listeners ?? 0).toLocaleString()}</div>
        <div className="text-[11px] text-[#7A7F96]">listeners in {totals?.cities ?? 0} cities</div>
      </div>
    </div>
  );
}

function MessageFans({ center, miles, areaName, track, tracks, onSent, cities, onCity, onMiles, onClear, demo }: {
  center: Area; miles: number; areaName: string; track: string; tracks: { id: string; title: string }[]; onSent: () => void;
  cities: FanCity[]; onCity: (c: FanCity) => void; onMiles: (m: number) => void; onClear: () => void; demo?: DemoFans;
}) {
  const [text, setText] = useState("");
  const [askTour, setAskTour] = useState(true);
  const [allowReplies, setAllowReplies] = useState(false);
  const [aud, setAud] = useState<Audience | null>(null);
  const staff = useStudioAccess() === "staff";
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  useEffect(() => {
    if (demo) return;
    api.fans.audience({ track_id: track || undefined, ...(center ? { lat: center.lat, lng: center.lng, miles } : {}) }).then(setAud).catch(() => setAud(null));
  }, [center, miles, track, !!demo]); // eslint-disable-line react-hooks/exhaustive-deps
  // Demo: the simulated fans in the area (they grow with the map), and the simulated weekly allowance
  const demoAud = demo ? { listeners: demo.audience(center, miles, !!track), left_this_week: demo.leftThisWeek, few: false, paused: false, a_week: 2 } : null;
  const audNow = demoAud ?? aud;
  const where = center ? `within ${miles.toLocaleString()} mi of ${areaName}` : "everywhere";
  const song = tracks.find((t) => t.id === track)?.title;
  const count = audNow?.few ? "fewer than 10" : (audNow?.listeners ?? 0).toLocaleString();

  async function send() {
    if (!confirm(`${demo ? "DEMO: nothing is really sent. " : ""}Send this to ${count} listeners ${where}${song ? ` who played “${song}”` : ""}?`)) return;
    setBusy(true);
    setMsg("");
    if (demo) {
      const n = demo.send({ text, ask_tour: askTour, allow_replies: allowReplies, area: center ? `around ${areaName}` : "", center, miles, songPicked: !!track });
      setMsg(`Demo: sent to ${n.toLocaleString()} simulated listeners. Watch the reactions come in below.`);
      setText(""); setBusy(false); onSent();
      return;
    }
    try {
      const r = await api.fans.message({ text, ask_tour: askTour, allow_replies: allowReplies, track_id: track || undefined, area: center ? `around ${areaName}` : "",
        ...(center ? { lat: center.lat, lng: center.lng, miles } : {}) });
      setMsg(`Sent to ${r.few ? "fewer than 10" : r.recipients.toLocaleString()} listeners.`);
      setText("");
      onSent();
    } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }

  return (
    <Card title="Message your listeners" sub={`To their Bazzy inbox, ${where}${song ? `, who played “${song}”` : ""}. Fans can turn these off.${demo ? " DEMO: simulated fans, nothing is sent." : ""}`}>
      <WhereControls cities={cities} center={center} miles={miles} onCity={onCity} onMiles={onMiles} onClear={onClear}
                     cityLabel="Send to" emptyLabel="Everywhere (all listeners)" />
      <textarea rows={4} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} className={`${inputCls} resize-none`}
                placeholder="Say hello, thank them for listening, tell them what's next…" />
      <label className="mt-3 flex items-start gap-2 text-sm text-[#D6D8E2]">
        <input type="checkbox" className="mt-1" checked={askTour} onChange={(e) => setAskTour(e.target.checked)} />
        <span>Ask “Should I tour your city?” It adds a one-tap <span className="text-[#F5C842]">Come to my city</span> button.</span>
      </label>
      <label className="mt-2 flex items-start gap-2 text-sm text-[#D6D8E2]">
        <input type="checkbox" className="mt-1" checked={allowReplies} onChange={(e) => setAllowReplies(e.target.checked)} />
        <span>Let fans reply, once each, in 300 characters. Replies go to your Fan replies folder below, superfans first, never your inbox.
          Otherwise fans answer with a reaction (❤️ 🔥 🙌).</span>
      </label>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Btn onClick={send} disabled={busy || text.trim().length < 2 || !(audNow?.listeners || audNow?.few) || !audNow.left_this_week || audNow.paused}>
          {busy ? "Sending…" : `${demo ? "Demo send" : "Send"} to ${count}`}
        </Btn>
        <span className="text-[11px] text-[#7A7F96]">{audNow ? `${audNow.left_this_week} of ${audNow.a_week} left this week${demo ? " (demo)" : ""}` : ""}</span>
        {msg && <span className="text-sm text-[#B9BDD0]">{msg}</span>}
      </div>
      {audNow?.paused && (
        <div className="mt-4 rounded-xl border border-[#E05252]/40 bg-[#E05252]/10 p-3 text-sm text-[#FFB4B4]" role="alert">
          Messages are paused because several fans muted or reported them. Write to Bazzy and we&apos;ll take a look.
          {staff && (
            <button className="block mt-2 font-semibold underline text-white" onClick={async () => {
              try { await api.stay.unpause(); setAud((a) => a && { ...a, paused: false }); } catch (e: any) { setMsg(e.message); }
            }}>Bazzy staff: let them send again</button>
          )}
        </div>
      )}
      <p className="mt-3 text-[11px] text-[#7A7F96]">Links work to Bazzy and well-known music, ticket and social sites only.</p>
    </Card>
  );
}

/** Where a message or a tour reaches, without touching the map: a city list (unlocked cities first, gold at
 *  10,000 listeners and platinum at 100,000, then every other city with listeners) and the reach in miles.
 *  Both boxes share one area with the map, so picking in either (or tapping the map, or ◯ Circle) moves them all. */
type Area = { lat: number; lng: number; label: string } | null;
const cityKey = (c: FanCity) => `${c.city}|${c.region ?? ""}|${c.country ?? ""}`;

function WhereControls({ cities, center, miles, onCity, onMiles, onClear, cityLabel, emptyLabel }: {
  cities: FanCity[]; center: Area; miles: number; onCity: (c: FanCity) => void; onMiles: (m: number) => void;
  onClear?: () => void; cityLabel: string; emptyLabel: string;
}) {
  const sorted = [...cities].sort((a, b) => b.listeners - a.listeners);
  const unlocked = sorted.filter((c) => c.listeners >= 10_000);
  const others = sorted.filter((c) => c.listeners < 10_000).slice(0, 200);
  const label = (c: FanCity) => `${c.listeners >= 100_000 ? "💿 " : c.listeners >= 10_000 ? "🏆 " : ""}${c.city}${c.region ? `, ${c.region}` : ""} · ${c.listeners.toLocaleString()}`;
  // The list shows whatever area is set: a listed city, or "area on the map" for a tap or a drawn circle
  const match = center ? cities.find((c) => Math.abs(c.lat - center.lat) < 0.01 && Math.abs(c.lng - center.lng) < 0.01) : undefined;
  const value = !center ? "" : match ? cityKey(match) : "map";
  return (
    <div className="grid sm:grid-cols-[1fr_190px] gap-3 mb-3">
      <Field label={cityLabel} hint={cities.length ? "Unlocked cities first" : undefined}>
        {cities.length ? (
          <select className={inputCls} value={value}
                  onChange={(e) => {
                    if (e.target.value === "") { onClear?.(); return; }
                    const c = cities.find((x) => cityKey(x) === e.target.value); if (c) onCity(c);
                  }}>
            <option value="">{emptyLabel}</option>
            {value === "map" && <option value="map">Area picked on the map{center?.label ? ` · ${center.label}` : ""}</option>}
            {unlocked.length > 0 && <optgroup label="Unlocked cities">{unlocked.map((c) => <option key={cityKey(c)} value={cityKey(c)}>{label(c)}</option>)}</optgroup>}
            {others.length > 0 && <optgroup label={unlocked.length ? "Other cities with listeners" : "Cities with listeners"}>{others.map((c) => <option key={cityKey(c)} value={cityKey(c)}>{label(c)}</option>)}</optgroup>}
          </select>
        ) : <p className="text-sm text-[#7A7F96] py-2">No listener cities yet.</p>}
      </Field>
      <Field label="Reach (miles)" hint="100 mi minimum">
        <div className="flex gap-2">
          <select className={`${inputCls} font-mono`} value={RADII.includes(miles) ? String(miles) : "custom"} disabled={!center}
                  onChange={(e) => { if (e.target.value !== "custom") onMiles(Number(e.target.value)); }}>
            {RADII.map((r) => <option key={r} value={r}>{r.toLocaleString()} mi</option>)}
            <option value="custom">Custom</option>
          </select>
          <input type="number" min={100} max={12500} step={25} className={`${inputCls} font-mono w-24`} value={miles} disabled={!center}
                 onChange={(e) => { const v = Number(e.target.value); if (v) onMiles(Math.min(12500, Math.max(100, v))); }} aria-label="Reach in miles" />
        </div>
      </Field>
    </div>
  );
}

function PresaleForm({ center, miles, areaName, onMade, cities, onCity, onMiles, demo }: {
  center: Area; miles: number; areaName: string; onMade: () => void;
  cities: FanCity[]; onCity: (c: FanCity) => void; onMiles: (m: number) => void; demo?: DemoFans;
}) {
  const [f, setF] = useState({ city: "", venue: "", show_date: "", price: 2500, goal: 100, capacity: "" as number | "", days: 30, note: "" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  useEffect(() => { if (areaName) setF((x) => ({ ...x, city: areaName })); }, [areaName]);

  async function make() {
    if (!center) return;
    setBusy(true);
    setMsg("");
    if (demo) {
      demo.createPresale({ city: f.city.trim(), venue: f.venue.trim(), show_date: f.show_date, lat: center.lat, lng: center.lng, miles,
        price_credits: f.price, goal: f.goal, capacity: f.capacity === "" ? null : f.capacity, days: f.days, note: f.note });
      setMsg("Demo presale is open. Watch the tickets fill in under Your presales.");
      setBusy(false); onMade();
      return;
    }
    try {
      await api.fans.createPresale({ city: f.city.trim(), venue: f.venue.trim(), show_date: f.show_date, lat: center.lat, lng: center.lng, miles,
        price_credits: f.price, goal: f.goal, capacity: f.capacity === "" ? null : f.capacity, days: f.days, note: f.note });
      setMsg("Presale is open.");
      onMade();
    } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }

  return (
    <Card title="Tour presale" sub="Sell the show before you book it. Fans' credits are held; hit the goal and it's on and you're paid. Miss it and everyone's refunded automatically.">
      <WhereControls cities={cities} center={center} miles={miles} onCity={onCity} onMiles={onMiles} cityLabel="Tour city" emptyLabel="Pick a city…" />
      {!center ? <p className="text-sm text-[#B9BDD0]">Pick a tour city above, tap one on the map, or press ◯ Circle and drag out an area.</p> : (
        <div className="space-y-3">
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="City"><input className={inputCls} value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} /></Field>
            <Field label="Venue (if you know it)"><input className={inputCls} value={f.venue} onChange={(e) => setF({ ...f, venue: e.target.value })} /></Field>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Field label="Ticket (credits)" hint={usd(f.price)}><input type="number" min={1} className={`${inputCls} font-mono`} value={f.price} onChange={(e) => setF({ ...f, price: Number(e.target.value) })} /></Field>
            <Field label="Goal (tickets)"><input type="number" min={1} className={`${inputCls} font-mono`} value={f.goal} onChange={(e) => setF({ ...f, goal: Number(e.target.value) })} /></Field>
            <Field label="Capacity"><input type="number" min={1} className={`${inputCls} font-mono`} value={f.capacity} placeholder="no cap" onChange={(e) => setF({ ...f, capacity: e.target.value === "" ? "" : Number(e.target.value) })} /></Field>
            <Field label="Days to commit"><input type="number" min={3} max={120} className={`${inputCls} font-mono`} value={f.days} onChange={(e) => setF({ ...f, days: Number(e.target.value) })} /></Field>
          </div>
          <div className="grid sm:grid-cols-[180px_1fr] gap-3">
            <Field label="Show date (optional)"><input type="date" className={inputCls} value={f.show_date} onChange={(e) => setF({ ...f, show_date: e.target.value })} /></Field>
            <Field label="Note to fans"><input className={inputCls} maxLength={2000} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Btn onClick={make} disabled={busy || f.city.trim().length < 2 || f.price <= 0 || f.goal < 1}>{busy ? "Opening…" : `${demo ? "Open demo presale" : "Open presale"} · ${miles} mi`}</Btn>
            <span className="text-[11px] text-[#7A7F96]">Goal: {usd(f.price * f.goal)} gross</span>
            {msg && <span className="text-sm text-[#B9BDD0]">{msg}</span>}
          </div>
        </div>
      )}
    </Card>
  );
}

function Presales({ list, onChange, demo }: { list: Presale[]; onChange: () => void; demo?: DemoFans }) {
  async function act(p: Presale, which: "confirm" | "cancel") {
    if (!confirm((demo ? "DEMO: " : "") + (which === "confirm" ? `Call the ${p.city} show on now? Fans' credits are paid to you.` : `Cancel the ${p.city} presale? Every fan is refunded.`))) return;
    if (demo) { demo.act(p.id, which); return; }
    try { await (which === "confirm" ? api.fans.confirm(p.id) : api.fans.cancel(p.id)); onChange(); } catch (e: any) { alert(e.message); }
  }
  return (
    <Card title="Your presales">
      <div className="space-y-4">
        {list.map((p) => {
          const pct = Math.min(100, Math.round((p.committed / p.goal) * 100));
          return (
            <div key={p.id} className="rounded-xl border border-white/8 bg-black/20 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold">{p.city}</span>
                {p.venue && <span className="text-sm text-[#B9BDD0]">· {p.venue}</span>}
                {p.show_date && <span className="text-sm text-[#B9BDD0]">· {p.show_date}</span>}
                <span className={`ml-auto text-[10px] uppercase tracking-wider font-bold px-2 py-1 rounded ${
                  p.status === "confirmed" ? "bg-[#3DCC7E]/15 text-[#3DCC7E]" : p.status === "open" ? "bg-[#F5C842]/15 text-[#F5C842]" : "bg-white/10 text-[#B9BDD0]"}`}>
                  {p.status === "open" ? `closes ${new Date(p.deadline).toLocaleDateString()}` : p.status}
                </span>
              </div>
              <div className="mt-3 h-2 rounded-full bg-white/10 overflow-hidden">
                <div className="h-full rounded-full" style={{ width: `${pct}%`, background: pct >= 100 ? "#3DCC7E" : `linear-gradient(90deg, ${PINK}, ${GOLD})` }} />
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-[#B9BDD0]">
                <span><b className="text-white">{p.committed}</b> / {p.goal} tickets · ◈ {fmt(p.price_credits)} each</span>
                {demo ? <span className="text-[#F5C842]">Demo</span> : <a href={p.url} className="underline hover:text-white">Fan page</a>}
                {p.status === "open" && <>
                  <button onClick={() => act(p, "confirm")} disabled={p.committed < p.goal} className="ml-auto text-[#3DCC7E] disabled:opacity-30">It's on</button>
                  <button onClick={() => act(p, "cancel")} className="text-[#FF8C8C]">Cancel</button>
                </>}
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

/** What I've sent my listeners and how they answered: reaction totals, show votes and the Fan replies folder. */
function SentMessages({ demo }: { demo?: DemoFans }) {
  const [realList, setList] = useState<FanBlast[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { if (!demo) api.fans.blasts().then(setList).catch(() => setList([])); }, [!!demo]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = demo ? demo.blasts : realList;
  if (!list || list.length === 0) return null;
  return (
    <Card title="Sent to your listeners" sub="Fan messages are one-way: fans react, or reply once when you ask. None of it lands in your inbox.">
      <div className="divide-y divide-white/5">
        {list.map((b) => (
          <div key={b.id} className="py-3">
            <div className="flex flex-wrap items-center gap-3">
              <p className="flex-1 min-w-[200px] text-sm truncate">{b.text}</p>
              <span className="text-xs text-[#7A7F96]">{b.few ? "under 10" : b.recipients.toLocaleString()} fans{b.area ? ` · ${b.area}` : ""}</span>
              <span className="text-sm font-mono">{Object.entries(b.reactions).map(([e, n]) => `${e} ${n.toLocaleString()}`).join("  ")}</span>
              {b.ask_tour && <span className="text-xs font-mono text-[#F5C842]">★ {b.votes.toLocaleString()}</span>}
              {b.allow_replies && (
                <button onClick={() => setOpen(open === b.id ? null : b.id)} className="text-xs px-3 py-1 rounded-full border border-[#E8629A]/40 text-[#E8629A]">
                  {b.replies.toLocaleString()} replies {open === b.id ? "▴" : "▾"}
                </button>
              )}
            </div>
            {open === b.id && <Replies blastId={b.id} demo={demo} />}
          </div>
        ))}
      </div>
    </Card>
  );
}

function Replies({ blastId, demo }: { blastId: string; demo?: DemoFans }) {
  if (demo) return <DemoReplies blastId={blastId} demo={demo} />;
  return <RealReplies blastId={blastId} />;
}

function DemoReplies({ blastId, demo }: { blastId: string; demo: DemoFans }) {
  const [starred, setStarred] = useState(false);
  const all = demo.replies(blastId);
  const rows = starred ? all.filter((r) => r.starred) : all;
  return <ReplyList rows={rows} total={all.length} starred={starred} setStarred={setStarred} onStar={(r) => demo.star(r.id)} />;
}

function ReplyList({ rows, total, starred, setStarred, onStar, more }: {
  rows: FanReply[]; total: number; starred: boolean; setStarred: (v: boolean) => void; onStar: (r: FanReply) => void; more?: () => void;
}) {
  return (
    <div className="mt-3 rounded-xl bg-black/30 border border-white/5 p-3">
      <div className="flex items-center gap-3 mb-2 text-xs text-[#B9BDD0]">
        <span>Superfans first · {total.toLocaleString()} replies</span>
        <label className="ml-auto flex items-center gap-1.5"><input type="checkbox" checked={starred} onChange={(e) => setStarred(e.target.checked)} /> Starred only</label>
      </div>
      <ul className="space-y-2 max-h-[420px] overflow-y-auto">
        {rows.map((r) => (
          <li key={r.id} className="flex gap-3 text-sm">
            <button onClick={() => onStar(r)} aria-label={r.starred ? "Unstar" : "Star"} className={r.starred ? "text-[#F5C842]" : "text-[#7A7F96] hover:text-white"}>★</button>
            <div className="min-w-0">
              <div className="text-[11px] text-[#7A7F96]">
                <span className="text-[#D6D8E2] font-semibold">{r.fan.first_name}</span>{r.fan.city ? ` · ${r.fan.city}` : ""}
                {r.fan.superfan && <span className="ml-1.5 text-[9px] uppercase tracking-wider font-bold px-1.5 py-0.5 rounded bg-[#E8629A]/15 text-[#E8629A]">Superfan</span>}
                <span className="ml-1.5">◈ {fmt(r.fan.spent)} on your music</span>
              </div>
              <p className="text-[#E8ECF7]">{r.text}</p>
            </div>
          </li>
        ))}
      </ul>
      {more && <button onClick={more} className="mt-2 text-xs text-[#E8629A] hover:underline">Show more</button>}
    </div>
  );
}

function RealReplies({ blastId }: { blastId: string }) {
  const [rows, setRows] = useState<FanReply[]>([]);
  const [total, setTotal] = useState(0);
  const [starred, setStarred] = useState(false);
  const load = useCallback((offset = 0, keep: FanReply[] = []) =>
    api.fans.replies(blastId, { offset, starred }).then((r) => { setRows([...keep, ...r.replies]); setTotal(r.total); }).catch(() => {}), [blastId, starred]);
  useEffect(() => { load(); }, [load]);
  async function star(r: FanReply) {
    const s = await api.fans.star(r.id, !r.starred);
    setRows((x) => x.map((y) => (y.id === r.id ? { ...y, starred: s.starred } : y)));
  }
  return <ReplyList rows={rows} total={total} starred={starred} setStarred={setStarred} onStar={star}
                    more={rows.length < total && !starred ? () => load(rows.length, rows) : undefined} />;
}
