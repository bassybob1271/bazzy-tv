"use client";
import { LabelStatement, LabelTerms } from "@/lib/api";
import { inputCls } from "@/components/studio/ui";

export const pct = (n: number) => `${+n.toFixed(2)}%`;
export const credits = (n: number) => `◈ ${n.toLocaleString(undefined, { maximumFractionDigits: 3 })}`;
export const thisMonth = () => new Date().toISOString().slice(0, 7);

/** Where a $1.00 sale goes under these terms: Bazzy's fees and share, songwriters, label, artist. */
export function shares(t: LabelTerms) {
  const all = 72;                                     // what creators get of 100 credits: 80% after the 3% + 7% fees
  const pub = (all * t.publishing_percent) / 100;
  const label = ((all - pub) * t.label_percent) / 100;
  return { bazzy: 100 - all, pub, label, artist: all - pub - label };
}

export function SaleBar({ terms, labelName, artistName }: { terms: LabelTerms; labelName: string; artistName: string }) {
  const s = shares(terms);
  const rows: [string, number, string][] = [["Songwriters", s.pub, "#F5C842"], [labelName, s.label, "#5B9BFF"], [artistName, s.artist, "#E8629A"], ["Bazzy and fees", s.bazzy, "#4A4E63"]];
  return (
    <div>
      <p className="mb-2 text-xs text-[#B9BDD0]">Where each $1.00 a fan spends goes</p>
      <div className="flex h-3 overflow-hidden rounded-full" aria-hidden="true">
        {rows.map(([k, v, c]) => <span key={k} style={{ width: `${v}%`, background: c }} />)}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm">
        {rows.map(([k, v, c]) => (
          <li key={k} className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full" style={{ background: c }} />{k} <b className="font-mono">{v.toFixed(1)}¢</b></li>
        ))}
      </ul>
      <p className="mt-2 text-[11px] text-[#7A7F96]">When a song&apos;s publishers aren&apos;t filled in, the songwriters&apos; part is shared by the label and the artist too.</p>
    </div>
  );
}

export function Statement({ s, month, setMonth, mine }: { s: LabelStatement | null; month: string; setMonth: (m: string) => void; mine: "label" | "artist" }) {
  function download() {
    const cell = (v: string | number) => {
      const t = String(v);
      return `"${(typeof v === "string" && /^[=+\-@\t\r]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"`;   // a title can't run as a spreadsheet formula
    };
    const rows = [["Artist", "Release", "Song", "Listens", "Purchases", "Sync licenses", "Label credits", "Artist credits"],
      ...s!.lines.map((l) => [l.artist, l.release, l.song, l.plays, l.sales, l.licenses, l.label_credits, l.artist_credits])];
    const url = URL.createObjectURL(new Blob(["\ufeff" + rows.map((r) => r.map(cell).join(",")).join("\r\n")], { type: "text/csv" }));
    Object.assign(document.createElement("a"), { href: url, download: `bazzy-statement-${s!.month}.csv` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const num = "py-2 pl-3 text-right font-mono whitespace-nowrap";
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end gap-4">
        <label className="block text-xs font-semibold text-[#B9BDD0]">Month<br />
          <input type="month" value={month} max={thisMonth()} onChange={(e) => e.target.value && setMonth(e.target.value)} className={`${inputCls} mt-1 !w-44`} />
        </label>
        {s && <p className="text-sm">{mine === "label" ? "Label" : "You"} <b className="font-mono text-[#3DCC7E]">{credits(mine === "label" ? s.label_credits : s.artist_credits)}</b>
          <span className="text-[#7A7F96]"> · {mine === "label" ? "artists" : "label"} {credits(mine === "label" ? s.artist_credits : s.label_credits)}</span></p>}
        {!!s?.lines.length && <button onClick={download} className="ml-auto text-sm text-[#E8629A] hover:underline">Download for a spreadsheet</button>}
      </div>
      {!!s?.waiting_credits && <p className="mb-3 text-sm text-[#F5C842]">{credits(s.waiting_credits)} of the label&apos;s share is on hold while the account is suspended.</p>}
      {!s ? <p className="text-sm text-[#7A7F96]">Loading…</p> : !s.lines.length ? <p className="text-sm text-[#7A7F96]">No sales under a deal in this month.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-[11px] uppercase tracking-wider text-[#7A7F96]">
              <th className="py-2">Song</th><th className="py-2 pl-3 text-right">Listens</th><th className="py-2 pl-3 text-right">Purchases</th><th className="py-2 pl-3 text-right">Sync</th>
              <th className="py-2 pl-3 text-right">Label</th><th className="py-2 pl-3 text-right">Artist</th>
            </tr></thead>
            <tbody>{s.lines.map((l, i) => (
              <tr key={i} className="border-t border-white/5">
                <td className="py-2 min-w-[10rem]"><span className="font-semibold">{l.song}</span><span className="block text-xs text-[#7A7F96]">{l.artist} · {l.release}</span></td>
                <td className={num}>{l.plays}</td><td className={num}>{l.sales}</td><td className={num}>{l.licenses}</td>
                <td className={num}>{credits(l.label_credits)}</td><td className={num}>{credits(l.artist_credits)}</td>
              </tr>))}</tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-[11px] text-[#7A7F96]">100 credits = $1. Songwriters are paid before these amounts. Months are in UTC.</p>
    </div>
  );
}
