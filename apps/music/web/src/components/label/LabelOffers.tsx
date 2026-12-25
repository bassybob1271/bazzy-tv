"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, ArtistDeal } from "@/lib/api";
import { Btn, Card } from "@/components/studio/ui";
import { pct, SaleBar } from "./bits";

function Offer({ d, onAnswered }: { d: ArtistDeal; onAnswered: (m: string) => void }) {
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const what = d.label.kind === "distributor" ? "distributor" : "label";
  async function answer(yes: boolean) {
    if (!yes && !confirm(`Say no to this offer from ${d.label.name}?`)) return;
    setBusy(true); setErr("");
    try {
      const r = await api.labels.answer(d.id, yes);
      onAnswered(!yes ? `You said no to ${d.label.name}.` : `You accepted the deal with ${d.label.name}.${r.page_public ? "" : " Turn your artist page on in your studio, under Profile & links, so fans can find the music."}`);
    } catch (e: any) { setErr(e.message); setBusy(false); }
  }
  const line = "flex flex-wrap justify-between gap-x-6 gap-y-1 border-t border-white/[0.07] py-2.5";
  return (
    <Card title={d.before ? `New terms from ${d.label.name}` : `${d.label.name} is offering you a deal`} sub={d.label.kind === "distributor" ? "Distributor" : "Record label"}>
      <dl className="text-sm">
        <div className={line}><dt className="text-[#B9BDD0]">You get</dt><dd className="font-black">{pct(d.artist_percent)}{d.before && <span className="font-normal text-[#7A7F96]"> · now {pct(d.before.artist_percent)}</span>}</dd></div>
        <div className={line}><dt className="text-[#B9BDD0]">{d.label.name} gets</dt><dd className="font-black">{pct(d.label_percent)}{d.before && <span className="font-normal text-[#7A7F96]"> · now {pct(d.before.label_percent)}</span>}</dd></div>
        <div className={line}><dt className="text-[#B9BDD0]">Songwriters are paid first</dt><dd className="font-black">{pct(d.publishing_percent)}{d.before && <span className="font-normal text-[#7A7F96]"> · now {pct(d.before.publishing_percent)}</span>}</dd></div>
        <div className={line}><dt className="text-[#B9BDD0]">It covers</dt><dd className="font-semibold sm:text-right">
          {d.scope === "label" ? `Everything ${d.label.name} releases for you on Bazzy, now and later` : `${d.scope === "release" ? "The release" : "The song"} “${d.covers}”`}
          {d.existing.length > 0 && <span className="block font-normal text-[#F5C842]">And these, already on your page: {d.existing.map((x) => x.title).join(", ")}</span>}
        </dd></div>
        {d.note && <div className="border-t border-white/[0.07] py-2.5"><dt className="text-[#B9BDD0]">Note from {d.label.name}</dt><dd className="mt-1 whitespace-pre-line">{d.note}</dd></div>}
      </dl>
      <div className="mt-4"><SaleBar terms={d} labelName={d.label.name} artistName="You" /></div>
      <ul className="mt-5 list-disc space-y-1.5 pl-5 text-sm text-[#D6D8E2]">
        <li>{d.scope === "label" && !d.existing.length ? "Music you release yourself stays yours, and this deal doesn't touch it." : "Your other music stays yours, and this deal doesn't touch it."}</li>
        {d.label.kind === "label" && <li>{d.label.name} is listed as the owner of these recordings, and approves each sync license.</li>}
        <li>{d.label.name} sets the price of this music, and releases it or takes it down.</li>
        <li>You can&apos;t end the deal alone. The {what} ends it, or you both agree new terms.</li>
        <li>It applies to new sales only.</li>
        {d.joins_page && <li>Music they prepared under the name {d.artist_name} joins your page, {d.joins_page}.</li>}
        {d.new_page && <li>You get the artist page they started for you, {d.artist_name}. It&apos;s yours to run.</li>}
      </ul>
      <label className="mt-5 flex items-start gap-3 text-sm">
        <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} className="mt-0.5 h-5 w-5 flex-none accent-[#E8629A]" />
        <span>I&apos;ve read these terms and I agree to them. If I have a manager, lawyer, or another label or distributor, I&apos;ve checked that I can.</span>
      </label>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Btn onClick={() => answer(true)} disabled={!ok || busy}>{busy ? "Saving…" : "Accept the deal"}</Btn>
        <Btn kind="ghost" onClick={() => answer(false)} disabled={busy}>No thanks</Btn>
        {err && <span role="alert" className="text-sm text-[#FF8C8C]">{err}</span>}
      </div>
    </Card>
  );
}

/** Deals labels have offered this artist, and the ones they have. `brief` (the studio) only points to them. */
export function LabelOffers({ brief = false, onAnswered }: { brief?: boolean; onAnswered?: () => void }) {
  const [d, setD] = useState<{ email: string; confirmed: boolean; deals: ArtistDeal[] } | null>(null);
  const [msg, setMsg] = useState("");
  const load = useCallback(() => api.labels.offers().then(setD).catch((e) => { if (!brief) setMsg(e.message); }), [brief]);
  useEffect(() => { load(); }, [load]);
  const open = d?.deals.filter((x) => x.status === "offered") ?? [], have = d?.deals.filter((x) => x.status === "active") ?? [];
  if (brief) {
    if (!open.length && !have.length) return null;
    return (
      <Link href="/label/offers" className={`mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border p-5 ${open.length ? "border-[#5B9BFF]/60 bg-[#5B9BFF]/10" : "border-white/10 bg-[#111118]"}`}>
        <span className="min-w-[14rem] flex-1"><b className="block text-lg font-black">{open.length ? `${open[0].label.name} sent you a deal` : `Your deal${have.length > 1 ? "s" : ""} with ${[...new Set(have.map((x) => x.label.name))].join(", ")}`}</b>
          <span className="text-sm text-[#B9BDD0]">{open.length ? "Nothing changes unless you accept it." : "Terms and statements."}</span></span>
        <span className="rounded-full bg-[#E8629A] px-4 py-2 text-sm font-bold text-black">{open.length ? "Read the offer" : "Open"}</span>
      </Link>
    );
  }
  if (!d) return <p className="text-sm text-[#7A7F96]">{msg || "Loading…"}</p>;
  return (
    <div className="space-y-6">
      {msg && <p role="status" className="rounded-xl border border-[#3DCC7E]/40 bg-[#3DCC7E]/10 px-4 py-3 text-sm">{msg} <Link href="/studio" className="underline">Open your studio</Link></p>}
      {!d.confirmed && <p className="rounded-xl border border-[#F5C842]/40 bg-[#F5C842]/10 px-4 py-3 text-sm">Confirm {d.email} first, using the link we emailed you. Offers sent to that address show up here after that.</p>}
      {open.map((x) => <Offer key={x.id} d={x} onAnswered={(m) => { setMsg(m); load(); onAnswered?.(); }} />)}
      {have.map((x) => (
        <Card key={x.id} title={`Your deal with ${x.label.name}`} sub={x.scope === "label" ? "Everything they release for you" : `“${x.covers}”`}>
          <SaleBar terms={x} labelName={x.label.name} artistName="You" />
        </Card>
      ))}
      {d.confirmed && !open.length && !have.length && <p className="text-sm text-[#B9BDD0]">No offers right now. A label can send one to {d.email}, or find you by your artist name.</p>}
    </div>
  );
}
