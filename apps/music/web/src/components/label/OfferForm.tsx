"use client";
import { useEffect, useState } from "react";
import { api, Coverable, DealScope, FoundArtist, LabelInfo, RosterRow } from "@/lib/api";
import { Btn, Card, Field, inputCls } from "@/components/studio/ui";
import { SaleBar } from "./bits";

type Who = { kind: "found"; a: FoundArtist } | { kind: "new"; name: string; email: string } | { kind: "roster"; r: RosterRow };

/** Offer an artist a deal, or new terms to one on the roster. */
export function OfferForm({ label, row, onSent, onClose }: { label: LabelInfo; row?: RosterRow | null; onSent: (m: string) => void; onClose: () => void }) {
  const [who, setWho] = useState<Who | null>(row ? { kind: "roster", r: row } : null);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<FoundArtist[] | null>(null);
  const now = row?.deals.find((d) => d.status === "active") ?? row?.deals[0];
  const [scope, setScope] = useState<DealScope>(now?.scope ?? "label");
  const [scopeId, setScopeId] = useState(now?.scope_id ?? "");
  const [music, setMusic] = useState<Coverable[]>([]);
  const [existing, setExisting] = useState<string[]>([]);
  const [mine, setMine] = useState(String(now?.label_percent ?? (label.kind === "distributor" ? 15 : 50)));
  const [pub, setPub] = useState(String(now?.publishing_percent ?? 15));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    if (q.trim().length < 2) { setFound(null); return; }
    let on = true;
    const t = setTimeout(() => api.labels.find(q).then((r) => on && setFound(r)).catch((e) => on && setMsg(e.message)), 300);
    return () => { on = false; clearTimeout(t); };
  }, [q]);
  useEffect(() => {
    if (who?.kind === "found") setMusic(who.a.releases);
    else if (who?.kind === "roster" && who.r.joined) api.labels.covers(who.r.artist.id).then(setMusic).catch(() => setMusic([]));
    else setMusic([]);
  }, [who]);

  const name = who?.kind === "found" ? who.a.name : who?.kind === "roster" ? who.r.artist.name : who?.name.trim() || "The artist";
  const l = Number(mine), p = Number(pub);
  const good = l > 0 && l <= 95 && p >= 0 && p <= 50 && pub !== "";
  const ready = good && who && (who.kind !== "new" || (who.name.trim() && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(who.email.trim()))) && (scope === "label" || scopeId);

  async function send() {
    setBusy(true); setMsg("");
    try {
      await api.labels.offer({
        ...(who!.kind === "found" ? { artist_id: who!.a.id } : who!.kind === "roster" ? { artist_id: who!.r.artist.id } : { name: who!.name.trim(), email: who!.email.trim() }),
        scope, scope_id: scope === "label" ? undefined : scopeId, existing: scope === "label" ? existing : [], label_percent: l, publishing_percent: p, note: note.trim(),
      });
      onSent(who!.kind === "new" ? `Offer sent to ${name}. You can start adding their music now. It stays a draft until they accept.` : `Offer sent to ${name}. Nothing changes until they accept.`);
    } catch (e: any) { setMsg(e.message); setBusy(false); }
  }
  const radio = "flex items-start gap-2.5 rounded-xl border border-white/10 px-3 py-2.5 text-sm";
  return (
    <Card title={row ? `New terms for ${row.artist.name}` : "Offer an artist a deal"} sub="They get the full terms and have to accept from their own account."
          right={<button onClick={onClose} aria-label="Close" className="px-2 text-[#7A7F96] hover:text-white">✕</button>}>
      {!who ? (
        <div className="space-y-3">
          <Field label="Artist name"><input autoFocus className={inputCls} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search artists on Bazzy" /></Field>
          {found?.map((a) => (
            <button key={a.id} onClick={() => setWho({ kind: "found", a })} className="flex w-full items-center gap-3 rounded-xl border border-white/10 px-3 py-2.5 text-left hover:border-white/30">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {a.photo_url ? <img src={a.photo_url} alt="" className="h-9 w-9 rounded-full object-cover" /> : <span className="grid h-9 w-9 place-items-center rounded-full bg-white/10 text-sm font-bold">{a.name[0]}</span>}
              <span className="flex-1 font-semibold">{a.name}</span><span className="text-xs text-[#7A7F96]">{a.releases.length} releases</span>
            </button>
          ))}
          {found && <button onClick={() => setWho({ kind: "new", name: q.trim(), email: "" })} className="text-sm text-[#E8629A] hover:underline">{found.length ? "None of these." : "Nobody by that name yet."} Invite {q.trim()} by email</button>}
        </div>
      ) : (
        <div className="space-y-5">
          {who.kind === "new" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Artist name"><input className={inputCls} value={who.name} onChange={(e) => setWho({ ...who, name: e.target.value })} /></Field>
              <Field label="Their own email" hint="Only this person can accept, so use the artist's address, not yours."><input type="email" className={inputCls} value={who.email} onChange={(e) => setWho({ ...who, email: e.target.value })} /></Field>
            </div>
          ) : !row && <p className="text-sm">Artist: <b>{name}</b> <button onClick={() => { setWho(null); setScope("label"); setScopeId(""); setExisting([]); }} className="ml-2 text-[#E8629A] hover:underline">Change</button></p>}
          <fieldset className="space-y-2">
            <legend className="mb-1.5 text-xs font-semibold text-[#B9BDD0]">What it covers</legend>
            <label className={radio}><input type="radio" name="scope" className="mt-1 accent-[#E8629A]" checked={scope === "label"} onChange={() => setScope("label")} /><span><b>Everything you release for them</b><span className="block text-xs text-[#B9BDD0]">Music you add, now and later. Not what they release themselves.</span></span></label>
            {scope === "label" && music.some((r) => !r.ours) && (
              <div className="ml-6 rounded-xl bg-black/30 p-3 text-sm"><p className="mb-2 text-xs text-[#B9BDD0]">Also bring in music already on their page (optional)</p>
                {music.filter((r) => !r.ours).map((r) => <label key={r.id} className="flex items-center gap-2 py-1"><input type="checkbox" className="accent-[#E8629A]" checked={existing.includes(r.id)} onChange={(e) => setExisting(e.target.checked ? [...existing, r.id] : existing.filter((x) => x !== r.id))} />{r.title}</label>)}
              </div>)}
            {music.length > 0 && (["release", "track"] as const).map((s) => (
              <div key={s}>
                <label className={radio}><input type="radio" name="scope" className="mt-1 accent-[#E8629A]" checked={scope === s} onChange={() => { setScope(s); setScopeId(""); }} /><b>{s === "release" ? "One release" : "One song"}</b></label>
                {scope === s && <select aria-label={s === "release" ? "Which release" : "Which song"} className={`${inputCls} ml-6 mt-2 !w-[calc(100%-1.5rem)]`} value={scopeId} onChange={(e) => setScopeId(e.target.value)}>
                  <option value="">Choose…</option>
                  {s === "release" ? music.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)
                    : music.map((r) => <optgroup key={r.id} label={r.title}>{r.tracks.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</optgroup>)}
                </select>}
              </div>))}
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={`${label.name} gets (%)`} hint={good ? `${name} gets ${+(100 - l).toFixed(2)}%` : "Between 0.01 and 95"}><input type="number" min={0.01} max={95} step={0.5} className={`${inputCls} font-mono`} value={mine} onChange={(e) => setMine(e.target.value)} /></Field>
            <Field label="Songwriters are paid first (%)" hint="Goes to each song's publishers before you both. 15 is usual on Bazzy."><input type="number" min={0} max={50} step={0.5} className={`${inputCls} font-mono`} value={pub} onChange={(e) => setPub(e.target.value)} /></Field>
          </div>
          {good && <SaleBar terms={{ label_percent: l, artist_percent: 100 - l, publishing_percent: p }} labelName={label.name} artistName={name} />}
          <Field label="Note to the artist (optional)"><textarea className={`${inputCls} min-h-[70px]`} value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} /></Field>
          <p className="text-xs text-[#7A7F96]">Bazzy pays both of you on every sale. It doesn&apos;t hold back an artist&apos;s share to recover an advance.</p>
          <div className="flex flex-wrap items-center gap-3"><Btn onClick={send} disabled={!ready || busy}>{busy ? "Sending…" : "Send the offer"}</Btn>{msg && <span role="alert" className="text-sm text-[#FF8C8C]">{msg}</span>}</div>
        </div>
      )}
      {!who && msg && <p role="alert" className="mt-3 text-sm text-[#FF8C8C]">{msg}</p>}
    </Card>
  );
}
