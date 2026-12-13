"use client";
import { GoldSeal } from "@/components/music/GoldSeal";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { api, SyncDeal } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { StatusTag } from "../status";

const GOLD = "#F5C842";
const input = "w-full rounded-lg bg-[#0A0C14] border border-white/10 px-3 py-2 text-sm placeholder:text-[#5A607A] focus:outline-none focus:border-[#F5C842]";
const usd = (c: number) => `$${(c / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtDur = (s: number | null) => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "—");

const EVENT: Record<string, string> = {
  query: "asked about the song", interested: "said they're interested", passed: "passed", offer: "offered", counter: "countered",
  accepted: "accepted", approved: "approved", instant: "licensed instantly (pre-cleared)", declined: "declined", withdrawn: "withdrew", licensed: "Licensed and paid out",
};

export default function SyncDealPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { hydrated, isAuthenticated, fetchWallet } = useStore();
  const [d, setD] = useState<SyncDeal | null>(null);
  const [err, setErr] = useState("");
  const [fee, setFee] = useState<number | "">("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.sync.deal(id).then(setD).catch((e) => setErr(e.message)), [id]);
  useEffect(() => {
    if (!hydrated) return;
    if (!isAuthenticated) { router.push(`/auth/login?redirect=/sync/${id}`); return; }
    load();
  }, [hydrated, isAuthenticated, load]);

  async function act(action: Parameters<typeof api.sync.act>[1], body: Record<string, any> = {}, ask?: string) {
    if (ask && !confirm(ask)) return;
    setBusy(true);
    setErr("");
    try {
      setD(await api.sync.act(id, action, { note, ...body }));
      setNote("");
      setFee("");
      fetchWallet?.();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function download() {
    const f = await api.sync.download(id);
    window.open(f.url, "_blank");
  }

  if (!d) return <div className="h-[70vh] grid place-items-center text-[#5A607A]">{err || "Loading…"}</div>;
  const can = (a: string) => d.actions.includes(a);
  const feeOk = typeof fee === "number" && fee > 0;

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-8 pt-28 pb-24 print:pt-4">
      <Link href="/sync" className="text-xs text-[#A0A8C0] hover:text-white print:hidden">← All sync requests</Link>
      <div className="mt-4 flex flex-col md:flex-row gap-6 md:items-end print:hidden">
        <div className="w-28 h-28 rounded-xl bg-white/5 overflow-hidden flex-shrink-0">
          {d.song.artwork_url && <img src={d.song.artwork_url} alt="" className="w-full h-full object-cover" />}
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-xs uppercase tracking-[0.25em]" style={{ color: GOLD }}>Sync · {d.number}</p>
          <h1 className="text-3xl md:text-5xl font-black tracking-tight">{d.song.title}</h1>
          <p className="text-[#A0A8C0] mt-1">
            <Link href={`/a/${d.artist.slug}`} className="hover:text-white">{d.artist.name}</Link> → {d.client.name}{d.client.company ? `, ${d.client.company}` : ""}
          </p>
        </div>
        <div className="md:text-right">
          <StatusTag s={d.status} />
          {d.fee_credits !== null && (
            <div className="mt-2">
              <div className="text-3xl font-black font-mono" style={{ color: GOLD }}>◈ {d.fee_credits.toLocaleString()}</div>
              <div className="text-xs text-[#A0A8C0]">{usd(d.fee_credits)} · {d.offer_by === "artist" ? "artist's counter" : "client's offer"}</div>
            </div>
          )}
        </div>
      </div>

      <div className="mt-8 grid lg:grid-cols-[1fr_340px] gap-6 print:block">
        <div className="space-y-6 min-w-0">
          {d.license && <LicenseDoc d={d} onDownload={download} />}

          <section className="rounded-2xl border border-white/8 bg-[#12151E] p-5 print:hidden">
            <h2 className="font-bold mb-3">The request</h2>
            <dl className="grid sm:grid-cols-2 gap-x-6 gap-y-3 text-sm">
              {[["Project", d.project], ["Use", d.use_label], ["How it's used", d.use_detail], ["Media", d.media], ["Territory", d.territory], ["Term", d.term]]
                .filter(([, v]) => v).map(([k, v]) => (
                  <div key={k as string}><dt className="text-[11px] uppercase tracking-wider text-[#5A607A]">{k}</dt><dd>{v}</dd></div>
                ))}
            </dl>
          </section>

          <section className="rounded-2xl border border-white/8 bg-[#12151E] p-5 print:hidden">
            <h2 className="font-bold mb-3">History</h2>
            <ol className="space-y-3">
              {d.history.map((h, i) => (
                <li key={i} className="flex gap-3 text-sm">
                  <span className="mt-1.5 w-2 h-2 rounded-full flex-shrink-0" style={{ background: h.event === "licensed" ? "#3DCC7E" : GOLD }} />
                  <div>
                    <span className="font-semibold">{h.by === "client" ? d.client.name : h.by === "artist" ? d.artist.name : h.by === "approver" ? "A rights holder" : "Bazzy"}</span>{" "}
                    {EVENT[h.event] ?? h.event}{h.fee !== undefined && <span className="font-mono" style={{ color: GOLD }}> ◈ {h.fee.toLocaleString()}</span>}
                    <span className="text-[11px] text-[#5A607A] ml-2">{new Date(h.at).toLocaleString()}</span>
                    {h.note && <p className="text-[#A0A8C0] whitespace-pre-wrap mt-0.5">{h.note}</p>}
                  </div>
                </li>
              ))}
            </ol>
          </section>
        </div>

        <aside className="space-y-4 print:hidden">
          {d.approvals.length > 0 && (
            <section className="rounded-2xl border border-white/8 bg-[#12151E] p-5">
              <h2 className="font-bold mb-1">Rights holders</h2>
              <p className="text-[11px] text-[#5A607A] mb-3">Everyone on the master and the publishing says yes before it closes.</p>
              <ul className="space-y-2 text-sm">
                {d.approvals.map((a, i) => (
                  <li key={i} className="flex items-center gap-2">
                    <span className={a.state === "approved" ? "text-[#3DCC7E]" : a.state === "declined" ? "text-[#FF8C8C]" : "text-[#5A607A]"}>
                      {a.state === "approved" ? "✓" : a.state === "declined" ? "✕" : "○"}
                    </span>
                    <span className="flex-1 truncate">{a.name}</span>
                    <span className="text-[10px] uppercase tracking-wider text-[#5A607A]">{a.side}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {d.actions.filter((a) => a !== "download").length > 0 && (
            <section className="rounded-2xl border border-[#F5C842]/25 bg-[#12151E] p-5 space-y-3">
              <h2 className="font-bold">{d.role === "approver" ? "Your approval" : "Your move"}</h2>
              {d.role === "client" && d.held_credits !== undefined && d.held_credits > 0 && (
                <p className="text-xs text-[#A0A8C0]">◈ {d.held_credits.toLocaleString()} held from your wallet. Back to you if it doesn't close.</p>
              )}
              {(can("offer") || can("counter")) && (
                <label className="block">
                  <span className="text-xs font-semibold text-[#A0A8C0]">{can("counter") ? "Counter with (credits)" : d.status === "open" ? "Your offer (credits)" : "New offer (credits)"}</span>
                  <input type="number" min={1} step={1} className={`${input} font-mono`} value={fee} placeholder="e.g. 150000 = $1,500"
                         onChange={(e) => setFee(e.target.value === "" ? "" : Number(e.target.value))} />
                  {feeOk && <span className="text-[11px] text-[#5A607A]">{usd(fee as number)}</span>}
                </label>
              )}
              <textarea rows={2} maxLength={2000} className={`${input} resize-none`} placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
              <div className="flex flex-wrap gap-2">
                {can("respond") && <>
                  <Gold onClick={() => act("respond", { interested: true })} disabled={busy}>I'm interested</Gold>
                  <Ghost onClick={() => act("respond", { interested: false }, "Pass on this request?")} disabled={busy}>Pass</Ghost>
                </>}
                {can("offer") && <Gold onClick={() => act("offer", { fee_credits: fee })} disabled={busy || !feeOk}>{d.status === "open" ? "Make offer" : "Send new offer"}</Gold>}
                {can("counter") && <Ghost onClick={() => act("counter", { fee_credits: fee })} disabled={busy || !feeOk}>Counter</Ghost>}
                {can("accept") && d.fee_credits !== null && (
                  <Gold onClick={() => act("accept", {}, d.role === "client"
                    ? `Accept ◈ ${d.fee_credits!.toLocaleString()} (${usd(d.fee_credits!)})? Your held credits are adjusted to match.`
                    : `Accept ◈ ${d.fee_credits!.toLocaleString()} (${usd(d.fee_credits!)})? The rights holders are asked to approve next.`)} disabled={busy}>
                    Accept ◈ {d.fee_credits.toLocaleString()}
                  </Gold>
                )}
                {can("approve") && <Gold onClick={() => act("approve", {}, `Approve this license at ◈ ${d.fee_credits?.toLocaleString()}?`)} disabled={busy}>Approve</Gold>}
                {can("decline") && <Ghost onClick={() => act("decline", {}, "Decline this deal? Any held credits go back to the client.")} disabled={busy}>Decline</Ghost>}
                {can("withdraw") && <Ghost onClick={() => act("withdraw", {}, "Withdraw your request? Held credits come back to you.")} disabled={busy}>Withdraw</Ghost>}
              </div>
              {err && <p className="text-sm text-[#FF8C8C]">{err}</p>}
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}

function Gold(p: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button {...p} className="rounded-full px-4 py-2 text-sm font-bold text-black disabled:opacity-40" style={{ background: GOLD }} />;
}
function Ghost(p: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button {...p} className="rounded-full px-4 py-2 text-sm border border-white/20 text-[#C8CDE0] hover:border-white/40 disabled:opacity-40" />;
}

/** The license and the cue sheet, printable (Print → Save as PDF). */
function LicenseDoc({ d, onDownload }: { d: SyncDeal; onDownload: () => void }) {
  const L = d.license!;
  const row = (k: string, v?: string | number | null) => v ? <tr><td className="py-1 pr-4 text-[#5A607A] print:text-gray-500 align-top whitespace-nowrap">{k}</td><td className="py-1">{v}</td></tr> : null;
  return (
    <section className="rounded-2xl border border-[#3DCC7E]/30 bg-[#12151E] p-6 print:border-0 print:bg-white print:text-black print:p-0">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-[11px] uppercase tracking-[0.25em] text-[#3DCC7E] print:text-black">Bazzy Music · Sync license</p>
          <h2 className="text-2xl font-black">{L.number}</h2>
          <p className="text-xs text-[#A0A8C0] print:text-gray-600">Issued {L.date}</p>
          <div className="flex flex-wrap gap-2 mt-4 print:hidden">
            <button onClick={onDownload} className="rounded-full px-4 py-2 text-sm font-bold text-black bg-[#3DCC7E]">Download master</button>
            <button onClick={() => window.print()} className="rounded-full px-4 py-2 text-sm border border-white/20">Print / PDF</button>
          </div>
        </div>
        <GoldSeal year={(L.date || "").slice(0, 4) || new Date().getFullYear()} size={128}
                  className="shrink-0 -mt-1 -mr-1 drop-shadow-[0_6px_18px_rgba(245,200,66,0.25)] w-24 h-24 sm:w-32 sm:h-32" />
      </div>
      <table className="mt-5 text-sm w-full">
        <tbody>
          {row("Song", `“${L.song.title}” by ${L.song.artist}`)}
          {row("Release", L.song.release)}
          {row("ISRC", L.song.isrc)}
          {row("ISWC", L.song.iswc)}
          {row("℗", L.song.p_line)}
          {row("©", L.song.c_line)}
          {row("Master owner", L.licensor.master_owner)}
          {row("Licensee", `${L.licensee.name}${L.licensee.company ? `, ${L.licensee.company}` : ""}`)}
          {row("Project", L.grant.project)}
          {row("Use", `${L.grant.use}${L.grant.use_detail ? ` · ${L.grant.use_detail}` : ""}`)}
          {row("Media", L.grant.media)}
          {row("Territory", L.grant.territory)}
          {row("Term", L.grant.term)}
          {row("Fee", `◈ ${L.fee_credits.toLocaleString()} credits (${usd(L.fee_credits)}), paid in full`)}
        </tbody>
      </table>
      {L.clearance && (
        <div className="mt-4 rounded-xl border border-[#3DCC7E]/30 bg-[#3DCC7E]/[0.06] p-3 print:border-gray-300 print:bg-white">
          <p className="text-[11px] uppercase tracking-wider text-[#3DCC7E] print:text-black font-bold">
            {L.royalty_free ? "Royalty-free · paid in full · " : ""}Clearance code
          </p>
          <p className="font-mono text-lg font-black mt-0.5 select-all">{L.clearance.code}</p>
          <p className="text-xs text-[#A0A8C0] print:text-gray-700 mt-1">
            If YouTube, Instagram or TikTok claims the music, dispute it with this code. Anyone can check it at{" "}
            <a href={L.clearance.verify_url} className="underline break-all">{L.clearance.verify_url}</a>
          </p>
        </div>
      )}
      <p className="mt-4 text-xs text-[#A0A8C0] print:text-gray-700 leading-relaxed">{L.rights}</p>

      <h3 className="mt-6 font-bold">Cue sheet{L.royalty_free && <span className="ml-2 text-xs font-normal text-[#5A607A]">for your records — not required for a royalty-free license</span>}</h3>
      <div className="overflow-x-auto">
        <table className="mt-2 text-xs w-full border-collapse">
          <thead><tr className="text-left text-[#5A607A] print:text-gray-500">
            <th className="py-1 pr-3">Title</th><th className="py-1 pr-3">Writers</th><th className="py-1 pr-3">Publisher</th>
            <th className="py-1 pr-3">PRO</th><th className="py-1 pr-3">IPI</th><th className="py-1 pr-3">Share</th><th className="py-1 pr-3">Use</th><th className="py-1">Duration</th>
          </tr></thead>
          <tbody>
            {L.licensor.publishers.map((p, i) => (
              <tr key={i} className="border-t border-white/5 print:border-gray-200">
                <td className="py-1 pr-3">{i === 0 ? L.song.title : ""}</td>
                <td className="py-1 pr-3">{i === 0 ? L.song.writers.map((w) => w.name).join(", ") || "—" : ""}</td>
                <td className="py-1 pr-3">{p.company || p.publisher}</td>
                <td className="py-1 pr-3">{p.pro || "—"}</td>
                <td className="py-1 pr-3 font-mono">{p.ipi || "—"}</td>
                <td className="py-1 pr-3">{p.percent}%</td>
                <td className="py-1 pr-3">{i === 0 ? L.grant.use : ""}</td>
                <td className="py-1">{i === 0 ? fmtDur(L.song.duration_sec) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-4 text-[11px] text-[#5A607A] print:text-gray-500">
        Approved by {L.approved_by.map((a) => `${a.name} (${a.side})`).join(", ")}.
      </p>
    </section>
  );
}
