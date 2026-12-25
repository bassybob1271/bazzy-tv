"use client";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, LabelDeal, LabelHome, LabelInfo, LabelKind, LabelMusic, LabelStatement, RosterRow, workAsLabel } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { credits, pct, Statement, thisMonth } from "@/components/label/bits";
import { OfferForm } from "@/components/label/OfferForm";
import { ReleasesEditor } from "@/components/studio/ReleasesEditor";
import { StudioAccess } from "@/components/studio/access";
import { Btn, Card, Field, inputCls } from "@/components/studio/ui";

type Tab = "roster" | "statements" | "team";
const PICKED = "bm_label";

function Apply({ was, onDone }: { was: LabelInfo | null; onDone: () => void }) {
  const [f, setF] = useState({ name: was?.name ?? "", kind: (was?.kind ?? "label") as LabelKind, website: was?.website ?? "", about: was?.about ?? "" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  async function send() {
    setBusy(true); setMsg("");
    try { await api.labels.apply(f); onDone(); } catch (e: any) { setMsg(e.message); setBusy(false); }
  }
  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_1.1fr]">
      <ul className="space-y-4 text-[#D6D8E2]">
        {[["Your roster in one place", "Invite artists already on Bazzy, or prepare pages for the ones who aren't."],
          ["You set the split", "For everything you release, one album or one song. The artist accepts it once, and new songs follow it."],
          ["Bring your whole catalog", "Drop in the folders your music already lives in. Titles, codes and credits come from the files."],
          ["Paid on every sale", "Songwriters, label and artist, the moment a fan listens or buys. Statements by artist, release and song."]].map(([a, b]) => (
          <li key={a}><b className="block text-lg font-black text-white">{a}</b>{b}</li>))}
      </ul>
      <Card title="Open a label account" sub="Bazzy checks every label by hand, so nobody can pose as one.">
        {was?.status === "declined" && <p className="mb-4 text-sm text-[#F5C842]">We couldn&apos;t confirm your label from the last application. Tell us more and send it again.</p>}
        <div className="space-y-3">
          <Field label="Name"><input className={inputCls} value={f.name} maxLength={200} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="You are a"><select className={inputCls} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as LabelKind })}><option value="label">Record label (you own the recordings)</option><option value="distributor">Distributor (the artist owns them)</option></select></Field>
          <Field label="Website"><input className={inputCls} value={f.website} placeholder="https://" onChange={(e) => setF({ ...f, website: e.target.value })} /></Field>
          <Field label="About you" hint="Your artists, your role, and how we can check it's you."><textarea className={`${inputCls} min-h-[110px]`} value={f.about} maxLength={3000} onChange={(e) => setF({ ...f, about: e.target.value })} /></Field>
          <div className="flex flex-wrap items-center gap-3"><Btn onClick={send} disabled={busy || f.name.trim().length < 2 || f.about.trim().length < 10}>{busy ? "Sending…" : "Send application"}</Btn>{msg && <span role="alert" className="text-sm text-[#FF8C8C]">{msg}</span>}</div>
        </div>
      </Card>
    </div>
  );
}

function Roster({ home, can, onMusic, reload }: { home: LabelHome; can: boolean; onMusic: ((r: RosterRow) => void) | null; reload: () => Promise<void> }) {
  const [form, setForm] = useState<RosterRow | "new" | null>(null);
  const [ending, setEnding] = useState<{ d: LabelDeal; r: RosterRow } | null>(null);
  const [msg, setMsg] = useState("");
  const run = async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); setMsg(ok); setEnding(null); await reload(); } catch (e: any) { setMsg(e.message); } };
  const label = home.label!;
  return (
    <div className="space-y-6">
      {can && !form && <Btn onClick={() => { setForm("new"); setMsg(""); }}>+ Offer an artist a deal</Btn>}
      {form && <OfferForm key={form === "new" ? "new" : form.artist.id} label={label} row={form === "new" ? null : form} onClose={() => setForm(null)} onSent={(m) => { setForm(null); setMsg(m); reload(); }} />}
      {msg && <p role="status" className="text-sm text-[#D6D8E2]">{msg}</p>}
      {!home.roster.length && !form && <p className="text-[#B9BDD0]">No artists yet. Your roster starts with your first offer.</p>}
      {home.roster.map((r) => (
        <Card key={r.artist.id} title={r.artist.name} sub={`${r.joined ? "On Bazzy" : `Hasn't joined yet · ${r.email}`} · ${r.releases} release${r.releases === 1 ? "" : "s"} · label ${credits(r.label_credits)} · artist ${credits(r.artist_credits)}`}
              right={<div className="flex flex-wrap justify-end gap-2">{onMusic && (r.active || r.can_add) && <Btn onClick={() => onMusic(r)}>Music</Btn>}{can && <Btn kind="ghost" onClick={() => { setForm(r); setMsg(""); window.scrollTo({ top: 200, behavior: "smooth" }); }}>New terms</Btn>}</div>}>
          <ul className="divide-y divide-white/[0.07] text-sm">
            {r.deals.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2.5">
                <span className="min-w-[13rem] flex-1">{d.scope === "label" ? "Everything you release for them" : `“${d.covers}”`}<span className="block text-xs text-[#7A7F96]">{label.name} {pct(d.label_percent)} · {r.artist.name} {pct(d.artist_percent)} · songwriters first {pct(d.publishing_percent)}</span></span>
                <span className={`text-xs font-bold ${d.status === "active" ? "text-[#3DCC7E]" : d.status === "offered" ? "text-[#F5C842]" : "text-[#7A7F96]"}`}>{d.status === "active" ? "Accepted" : d.status === "offered" ? (d.before ? "New terms, waiting" : "Waiting for them") : d.status[0].toUpperCase() + d.status.slice(1)}</span>
                {can && d.status === "offered" && <button onClick={() => run(() => api.labels.withdraw(d.id), "Offer withdrawn.")} className="text-xs text-[#FF8C8C]">Withdraw</button>}
                {can && d.status === "active" && <button onClick={() => setEnding({ d, r })} className="text-xs text-[#FF8C8C]">End deal</button>}
                {ending?.d.id === d.id && (
                  <div className="w-full rounded-xl border border-[#E05252]/50 p-4">
                    <p className="font-semibold">End this deal with {r.artist.name}?</p>
                    <p className="mt-1 text-xs text-[#B9BDD0]">New sales stop paying {label.name}. Past sales don&apos;t change. This can&apos;t be undone without a new offer. What happens to the music you added?</p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Btn kind="danger" onClick={() => run(() => api.labels.end(d.id, "artist"), "Deal ended. The music is theirs now.")}>End it, they keep the music up</Btn>
                      {d.scope === "label" && <Btn kind="danger" onClick={() => run(() => api.labels.end(d.id, "down"), "Deal ended. The music you added is down.")}>End it, take our music down</Btn>}
                      <Btn kind="ghost" onClick={() => setEnding(null)}>Keep the deal</Btn>
                    </div>
                  </div>)}
              </li>))}
          </ul>
        </Card>
      ))}
    </div>
  );
}

function Music({ label, row, onBack }: { label: LabelInfo; row: RosterRow; onBack: () => void }) {
  const [m, setM] = useState<LabelMusic | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(() => api.labels.music(row.artist.id).then(setM).catch((e) => setErr(e.message)), [row]);
  useEffect(() => { load(); }, [load]);
  const importing = m?.releases.some((r) => r.status === "importing");
  useEffect(() => { if (!importing) return; const t = setInterval(load, 4000); return () => clearInterval(t); }, [importing, load]);
  return (
    <div className="space-y-6">
      <button onClick={onBack} className="text-sm text-[#B9BDD0] hover:text-white">← Roster</button>
      <h2 className="text-3xl font-black">{row.artist.name}</h2>
      {m && !m.joined && <p className="rounded-xl border border-[#F5C842]/40 bg-[#F5C842]/10 px-4 py-3 text-sm">Everything here is a draft until {row.artist.name} accepts your deal. Then you can release it.</p>}
      {m && m.joined && !m.public && <p className="rounded-xl border border-[#F5C842]/40 bg-[#F5C842]/10 px-4 py-3 text-sm">{row.artist.name}&apos;s page is still private. Fans can&apos;t find the music until the artist turns it on.</p>}
      {!row.can_add && <p className="text-sm text-[#B9BDD0]">This deal covers specific music. To add new releases, offer {row.artist.name} a deal for everything you release.</p>}
      {err && <p role="alert" className="text-sm text-[#FF8C8C]">{err}</p>}
      {m && <StudioAccess.Provider value="label"><ReleasesEditor artist={m} sheets={[]} onChange={load} canAdd={row.can_add} /></StudioAccess.Provider>}
      {m && <p className="text-xs text-[#7A7F96]">Only music under your deal is shown. {row.artist.name}&apos;s own music, page and fans stay theirs.</p>}
    </div>
  );
}

function Team({ home, reload }: { home: LabelHome; reload: () => Promise<void> }) {
  const [f, setF] = useState({ email: "", name: "", access: "catalog" });
  const [msg, setMsg] = useState("");
  const what: Record<string, string> = { admin: "Deals, music and statements. Not this list.", catalog: "The music only. No statements or deals.", accounting: "Statements only." };
  const run = async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); setMsg(ok); await reload(); } catch (e: any) { setMsg(e.message); } };
  return (
    <Card title="Your team" sub="Each person signs in with their own email. The label's money always goes to your Bazzy earnings.">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Email"><input type="email" className={inputCls} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Name (optional)"><input className={inputCls} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Access" hint={what[f.access]}><select className={inputCls} value={f.access} onChange={(e) => setF({ ...f, access: e.target.value })}><option value="admin">Admin</option><option value="catalog">Music (A&amp;R, catalog)</option><option value="accounting">Accounting</option></select></Field>
      </div>
      <div className="mt-3 flex items-center gap-3"><Btn disabled={!f.email.includes("@")} onClick={() => run(async () => { await api.labels.addStaff(f); setF({ ...f, email: "", name: "" }); }, "Added. We've emailed them.")}>Add</Btn>{msg && <span role="status" className="text-sm text-[#B9BDD0]">{msg}</span>}</div>
      <ul className="mt-4 divide-y divide-white/5 text-sm">{home.staff.map((s) => (
        <li key={s.id} className="flex flex-wrap items-center gap-3 py-2.5"><span className="flex-1"><b>{s.name || s.email}</b> <span className="text-[#7A7F96]">· {s.access}</span><span className="block text-xs text-[#7A7F96]">{s.email} · {s.joined ? "signed in" : "invited"}</span></span>
          <button className="text-xs text-[#FF8C8C]" onClick={() => confirm(`Remove ${s.name || s.email}?`) && run(() => api.labels.removeStaff(s.id), "Removed.")}>Remove</button></li>))}</ul>
    </Card>
  );
}

function Statements() {
  const [month, setMonth] = useState(thisMonth);
  const [s, setS] = useState<LabelStatement | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { let on = true; setS(null); setErr(""); api.labels.statement(month).then((x) => on && setS(x)).catch((e) => on && setErr(e.message)); return () => { on = false; }; }, [month]);
  return <Card title="Statements" sub="Every sale under your deals. Your share is already in the owner's Bazzy earnings, ready to cash out.">{err ? <p role="alert" className="text-sm text-[#FF8C8C]">{err}</p> : <Statement s={s} month={month} setMonth={setMonth} mine="label" />}</Card>;
}

/** Bazzy for Labels: apply, then the roster, its music, statements and the label's own team. */
export default function LabelPage() {
  const router = useRouter();
  const { hydrated, isAuthenticated } = useStore();
  const [home, setHome] = useState<LabelHome | null>(null);
  const [tab, setTab] = useState<Tab>("roster");
  const [open, setOpen] = useState<RosterRow | null>(null);
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    try {
      let want: string | null = null;
      try { want = localStorage.getItem(PICKED); } catch {}
      workAsLabel(want);
      const h = await api.labels.me();
      workAsLabel(h.label?.id ?? null);
      setHome(h);
      if (h.label?.access === "accounting") setTab("statements");
    } catch (e: any) { setErr(e.message); }
  }, []);
  useEffect(() => {
    if (!hydrated) return;
    if (!isAuthenticated) { router.push("/auth/login?redirect=/label"); return; }
    load();
    return () => workAsLabel(null);    // everywhere else on the site you're yourself
  }, [hydrated, isAuthenticated, load, router]);

  if (err) return <p className="px-4 pt-32 text-center text-[#FF8C8C]">{err}</p>;
  if (!home) return <div className="grid h-[70vh] place-items-center text-[#7A7F96]">Loading…</div>;
  const lb = home.label, access = lb?.access;
  const show = (r: RosterRow | null) => { workAsLabel(lb!.id, r?.artist.slug); setOpen(r); if (!r) load(); window.scrollTo(0, 0); };   // before the editor mounts
  const tabs: [Tab, string][] = [];
  if (lb && access !== "accounting") tabs.push(["roster", "Roster"]);
  if (lb && access !== "catalog") tabs.push(["statements", "Statements"]);
  if (access === "owner") tabs.push(["team", "Team"]);
  const running = lb?.status === "approved" || lb?.status === "suspended";
  return (
    <div className="mx-auto max-w-6xl px-4 pb-24 pt-6 md:px-8">
      <p className="mb-2 text-xs uppercase tracking-[0.25em] text-[#5B9BFF]">Bazzy for Labels</p>
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-4xl font-black tracking-tight md:text-6xl">{running ? lb!.name : "Your roster, your splits"}</h1>
        {home.labels.length > 1 && <select aria-label="Label" className="rounded-full border border-white/20 bg-black/50 px-3 py-1.5 text-sm" value={lb!.id} onChange={(e) => { try { localStorage.setItem(PICKED, e.target.value); } catch {} setOpen(null); setTab("roster"); load(); }}>{home.labels.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}
      </div>
      {!lb || lb.status === "declined" ? <Apply was={lb} onDone={load} />
        : lb.status === "pending" ? <Card title={`We're checking ${lb.name}`} sub="Bazzy looks at every label by hand."><p className="text-sm text-[#D6D8E2]">We&apos;ll email you when it&apos;s approved. If we need anything to confirm it&apos;s you, we&apos;ll write to the address you signed up with.</p></Card>
        : open ? <Music label={lb} row={open} onBack={() => show(null)} />
        : (
          <>
            {lb.status === "suspended" && <p className="mb-6 rounded-xl border border-[#F5C842]/40 bg-[#F5C842]/10 px-4 py-3 text-sm">This account is on hold. Your artists are still paid, and your share of new sales is kept aside. Write to hello@bazzy.tv.</p>}
            <div className="mb-6 flex gap-2 overflow-x-auto overflow-y-hidden border-b border-white/8" role="tablist">
              {tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`-mb-px whitespace-nowrap border-b-2 px-4 py-2.5 text-sm ${tab === k ? "border-[#5B9BFF] font-semibold text-white" : "border-transparent text-[#B9BDD0] hover:text-white"}`}>{l}</button>)}
            </div>
            {tab === "roster" && <Roster home={home} can={lb.status === "approved" && (access === "owner" || access === "admin")} onMusic={lb.status === "approved" && access !== "accounting" ? show : null} reload={load} />}
            {tab === "statements" && <Statements />}
            {tab === "team" && <Team home={home} reload={load} />}
          </>)}
    </div>
  );
}
