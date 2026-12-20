"use client";
/** For the Bazzy team: place sponsor boards (national or by city, on music, films and live) and see where
 *  they were on screen. */
import "leaflet/dist/leaflet.css";
import { useEffect, useRef, useState } from "react";
import { api, SponsorIn, SponsorRow, SponsorSite, SponsorStats } from "@/lib/api";
import { Btn, Card, Field, inputCls } from "@/components/studio/ui";
import { createDarkMap, MAP_CSS } from "@/components/studio/darkMap";

const SITES: [SponsorSite, string][] = [["music", "Bazzy Music"], ["video", "Bazzy TV films"], ["live", "Bazzy Live"]];
const BLANK: SponsorIn = { name: "", line: "", link: "", scope: "national", cities: [], sites: [], starts_on: "", ends_on: "", active: true };
const citiesText = (c: { city: string; country: string }[]) => c.map((x) => (x.country ? `${x.city}, ${x.country}` : x.city)).join("; ");
const parseCities = (t: string) => t.split(/[;\n]/).map((s) => s.trim()).filter(Boolean).map((s) => {
  const m = s.match(/^(.*?)(?:,\s*([A-Za-z]{2}))?$/)!;
  return { city: m[1].trim(), country: (m[2] || "").toUpperCase() };
});

export function SponsorsAdmin() {
  const [rows, setRows] = useState<SponsorRow[] | null>(null);
  const [edit, setEdit] = useState<(SponsorIn & { id?: string }) | null>(null);
  const [cityText, setCityText] = useState("");
  const [logo, setLogo] = useState<File | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [statsFor, setStatsFor] = useState<string | null>(null);
  const load = () => api.sponsors.list().then(setRows).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);

  const open = (r?: SponsorRow) => {
    setErr(""); setLogo(null);
    setEdit(r ? { id: r.id, name: r.name, line: r.line, link: r.link ?? "", scope: r.scope, cities: r.cities, sites: r.sites, starts_on: r.starts_on, ends_on: r.ends_on, active: r.active } : { ...BLANK });
    setCityText(r ? citiesText(r.cities) : "");
  };
  async function save() {
    if (!edit) return;
    setBusy(true); setErr("");
    try {
      const body: SponsorIn = { ...edit, cities: edit.scope === "cities" ? parseCities(cityText) : [] };
      const saved = edit.id ? await api.sponsors.edit(edit.id, body) : await api.sponsors.create(body);
      if (logo) await api.sponsors.logo(saved.id, logo);
      setEdit(null); await load();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }

  return (
    <Card title="Sponsor boards" sub="Underwriting along the bottom of Bazzy, like the boards around a pitch: a logo and a line, no sound, sliding to the next every 15 seconds like a chiron. Local sponsors show only to people in their cities."
          right={!edit && <Btn onClick={() => open()}>+ New sponsor</Btn>}>
      {err && <p className="text-sm text-[#FF8C8C] mb-3">{err}</p>}
      {edit && (
        <div className="rounded-xl border border-[#F5C842]/30 bg-black/20 p-4 mb-5 space-y-3">
          <div className="grid md:grid-cols-2 gap-3">
            <Field label="Business name"><input className={inputCls} value={edit.name} maxLength={120} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="Joe's Records" /></Field>
            <Field label="Line" hint="Short: it shares the strip with the name."><input className={inputCls} value={edit.line} maxLength={160} onChange={(e) => setEdit({ ...edit, line: e.target.value })} placeholder="Vinyl & coffee on Frenchmen St." /></Field>
            <Field label="Link (optional)"><input className={inputCls} value={edit.link} onChange={(e) => setEdit({ ...edit, link: e.target.value })} placeholder="https://…" /></Field>
            <Field label="Logo" hint="PNG with a transparent background looks best on the dark strip."><input type="file" accept=".png,.jpg,.jpeg,.webp" className="text-xs" onChange={(e) => setLogo(e.target.files?.[0] ?? null)} /></Field>
          </div>
          <div className="flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-2"><input type="radio" checked={edit.scope === "national"} onChange={() => setEdit({ ...edit, scope: "national" })} /> National: everyone</label>
            <label className="flex items-center gap-2"><input type="radio" checked={edit.scope === "cities"} onChange={() => setEdit({ ...edit, scope: "cities" })} /> Local: only these cities</label>
          </div>
          {edit.scope === "cities" && (
            <Field label="Cities" hint="Separate with semicolons; add the country code to be exact. e.g. New Orleans, US; Philadelphia, US">
              <input className={inputCls} value={cityText} onChange={(e) => setCityText(e.target.value)} placeholder="New Orleans, US; Baton Rouge, US" />
            </Field>
          )}
          <div className="flex flex-wrap gap-4 text-sm items-center">
            <span className="text-xs text-[#B9BDD0]">Shows on:</span>
            {SITES.map(([k, l]) => (
              <label key={k} className="flex items-center gap-2">
                <input type="checkbox" checked={!edit.sites.length || edit.sites.includes(k)}
                       onChange={(e) => {
                         const cur = edit.sites.length ? edit.sites : SITES.map(([x]) => x);
                         const next = e.target.checked ? [...cur, k] : cur.filter((x) => x !== k);
                         setEdit({ ...edit, sites: next.length === SITES.length ? [] : next });
                       }} /> {l}
              </label>
            ))}
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 items-end">
            <Field label="Starts"><input type="date" className={inputCls} value={edit.starts_on} onChange={(e) => setEdit({ ...edit, starts_on: e.target.value })} /></Field>
            <Field label="Ends"><input type="date" className={inputCls} value={edit.ends_on} onChange={(e) => setEdit({ ...edit, ends_on: e.target.value })} /></Field>
            <label className="flex items-center gap-2 text-sm pb-2"><input type="checkbox" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> On</label>
          </div>
          <div className="rounded-lg border border-white/5 bg-[#07080D] h-9 flex items-center justify-center gap-3 text-[13px] text-[#8A90A8]">
            <span className="uppercase tracking-[0.18em] text-[10px] text-[#7A7F96]">{edit.scope === "cities" ? "Local sponsor" : "Supported by"}</span>
            <span className="font-semibold text-[#C9CEDF]">{edit.name || "Business name"}</span>{edit.line && <span>· {edit.line}</span>}
          </div>
          <div className="flex gap-2">
            <Btn onClick={save} disabled={busy || !edit.name.trim()}>{busy ? "Saving…" : edit.id ? "Save" : "Add sponsor"}</Btn>
            <Btn kind="ghost" onClick={() => setEdit(null)}>Cancel</Btn>
            {edit.id && <Btn kind="danger" className="ml-auto" onClick={async () => { if (confirm(`Remove ${edit.name}?`)) { await api.sponsors.remove(edit.id!); setEdit(null); load(); } }}>Remove</Btn>}
          </div>
        </div>
      )}
      {!rows ? <p className="text-sm text-[#7A7F96]">Loading…</p> : !rows.length ? (
        <p className="text-sm text-[#7A7F96]">No sponsors yet. Add one and its board shows along the bottom of the sites.</p>
      ) : (
        <div className="divide-y divide-white/5">
          {rows.map((r) => (
            <div key={r.id}>
              <div className="flex flex-wrap items-center gap-3 py-2.5 text-sm">
                {r.logo ? <img src={r.logo} alt="" className="h-6 w-12 object-contain" /> : <span className="w-12" />}
                <span className="font-semibold">{r.name}</span>
                <span className={`text-[10px] px-2 py-0.5 rounded-full ${r.running ? "bg-[#3DCC7E]/15 text-[#3DCC7E]" : "bg-white/5 text-[#7A7F96]"}`}>{r.running ? "on air" : "off"}</span>
                <span className="text-xs text-[#B9BDD0] truncate max-w-[280px]">{r.scope === "national" ? "National" : citiesText(r.cities)}</span>
                <span className="ml-auto font-mono text-xs text-[#C9CEDF]">{r.shows.toLocaleString()} views · {r.taps.toLocaleString()} taps</span>
                <button onClick={() => setStatsFor(statsFor === r.id ? null : r.id)} className="text-xs px-3 py-1 rounded-full border border-[#F5C842]/40 text-[#F5C842]">{statsFor === r.id ? "Hide" : "Where"}</button>
                <button onClick={() => open(r)} className="text-xs px-3 py-1 rounded-full border border-white/20 text-[#D6D8E2]">Edit</button>
              </div>
              {statsFor === r.id && <SponsorReach id={r.id} />}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

/** Where a board was seen: the dark map with a gold dot per city, and the top cities. */
function SponsorReach({ id }: { id: string }) {
  const el = useRef<HTMLDivElement>(null);
  const m = useRef<{ L: any; map: any } | null>(null);
  const layer = useRef<any>(null);
  const [days, setDays] = useState(30);
  const [s, setS] = useState<SponsorStats | null>(null);
  useEffect(() => { api.sponsors.stats(id, days).then(setS).catch(() => {}); }, [id, days]);
  useEffect(() => {
    let dead = false;
    if (!el.current) return;
    createDarkMap(el.current, () => dead).then((r) => { if (r && !dead) { m.current = r; layer.current = r.L.layerGroup().addTo(r.map); setS((x) => (x ? { ...x } : x)); } });
    return () => { dead = true; m.current?.map.remove(); m.current = null; };
  }, []);
  useEffect(() => {
    if (!m.current || !s) return;
    const { L } = m.current;
    layer.current.clearLayers();
    const max = Math.max(1, ...s.cities.map((c) => c.shows));
    for (const c of s.cities) {
      if (c.lat == null || c.lng == null) continue;
      const k = Math.sqrt(c.shows / max);
      L.circleMarker([c.lat, c.lng], { radius: 4 + 14 * k, stroke: false, fillColor: "#F5C842", fillOpacity: 0.25 + 0.4 * k })
        .bindTooltip(`<b>${c.city}</b> ${c.country ?? ""} · ${c.shows.toLocaleString()} views · ${c.taps} taps`, { className: "bazzy-tip" }).addTo(layer.current);
    }
  }, [s]);
  return (
    <div className="pb-4">
      <style>{MAP_CSS}</style>
      <div className="flex items-center gap-2 mb-2 text-xs">
        {[7, 30, 90, 365].map((d) => (
          <button key={d} onClick={() => setDays(d)} className={`px-3 py-1 rounded-full border ${days === d ? "border-[#F5C842] text-[#F5C842]" : "border-white/15 text-[#B9BDD0]"}`}>{d === 365 ? "Year" : `${d} days`}</button>
        ))}
        {s && <span className="ml-auto text-[#B9BDD0]">{s.totals.shows.toLocaleString()} views · {s.totals.taps.toLocaleString()} taps · {s.totals.cities} cities</span>}
      </div>
      <div className="grid md:grid-cols-3 gap-3">
        <div ref={el} className="md:col-span-2 relative z-0 isolate h-[300px] rounded-xl overflow-hidden border border-white/10" />
        <div className="text-xs space-y-1 max-h-[300px] overflow-y-auto">
          {(s?.cities ?? []).slice(0, 25).map((c) => (
            <div key={`${c.city}|${c.country}`} className="flex justify-between gap-2 border-b border-white/5 py-1">
              <span className="truncate">{c.city}<span className="text-[#7A7F96]"> {c.country}</span></span>
              <span className="font-mono text-[#F5C842]">{c.shows.toLocaleString()}</span>
            </div>
          ))}
          {s && !s.cities.length && <p className="text-[#7A7F96]">No views yet in this period.</p>}
          {s && Object.keys(s.by_site).length > 0 && <p className="text-[#7A7F96] pt-2">{Object.entries(s.by_site).map(([k, v]) => `${k}: ${v.toLocaleString()}`).join(" · ")}</p>}
        </div>
      </div>
    </div>
  );
}
