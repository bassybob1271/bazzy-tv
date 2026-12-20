"use client";
import type { ReactNode } from "react";
import { CreditLine, Track } from "@/lib/api";
import { CreditContact } from "./CreditContact";

const GROUPS: { key: string; label: string; test: (r: string) => boolean }[] = [
  { key: "artists", label: "Artists", test: (r) => /primary|featur|artist/.test(r) },
  { key: "musicians", label: "Musicians", test: (r) => /vocal|instrument|guitar|bass|drum|keys|piano|synth|horn|sax|trumpet|cornet|trombone|tuba|clarinet|violin|cello|string|percussion|organ|banjo|washboard/.test(r) },
  { key: "producers", label: "Producers", test: (r) => /produc/.test(r) },
  { key: "engineers", label: "Engineers", test: (r) => /engineer|mix|master|record/.test(r) },
  { key: "writers", label: "Writers", test: (r) => /writ|lyric|compos|arrang/.test(r) },
];

function grouped(credits: CreditLine[]) {
  const out: Record<string, CreditLine[]> = {};
  for (const c of credits) {
    const r = c.role.toLowerCase();
    const g = GROUPS.find((x) => x.test(r))?.key ?? "other";
    (out[g] ||= []).push(c);
  }
  return out;
}

/** The "Credits" dropdown under a song: who played and made it, publishing, and how sales are split. */
export function SongCredits({ track, actions }: { track: Track; actions?: ReactNode }) {
  const g = grouped(track.credits);
  const labels = [...GROUPS.map((x) => [x.key, x.label]), ["other", "Other credits"]];
  return (
    <div className="px-4 md:px-6 py-5 bg-black/30 border-t border-white/5 text-sm">
      {/* Buy and Sync, up top on the right where they're easy to find */}
      {actions && (
        <div className="flex flex-wrap items-center gap-3 mb-5 pb-4 border-b border-white/5">
          <div className="min-w-0">
            <div className="text-[11px] uppercase tracking-wider text-[#7A7F96]">Credits</div>
            <div className="font-bold truncate">{track.title}</div>
          </div>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">{actions}</div>
        </div>
      )}
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
        {labels.map(([k, label]) =>
          g[k]?.length ? (
            <div key={k}>
              <h6 className="text-[11px] uppercase tracking-wider text-[#E8629A] mb-2">{label}</h6>
              <ul className="space-y-1">
                {g[k].map((c, i) => (
                  <li key={i}>
                    {c.member_id
                      ? <CreditContact credit={c} trackId={track.id} trackTitle={track.title} />
                      : <span className="font-medium">{c.name}</span>}{" "}
                    <span className="text-[#7A7F96]">— {c.role}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null,
        )}
        {(track.isrc || track.iswc || track.p_line || track.c_line || track.plays > 0) && (
          <div>
            <h6 className="text-[11px] uppercase tracking-wider text-[#E8629A] mb-2">Song</h6>
            <ul className="space-y-1 text-[#B9BDD0]">
              {track.isrc && <li>ISRC <span className="font-mono text-white">{track.isrc}</span></li>}
              {track.iswc && <li>ISWC <span className="font-mono text-white">{track.iswc}</span></li>}
              {track.p_line && <li>℗ {track.p_line}</li>}
              {track.c_line && <li>© {track.c_line}</li>}
              <li>{track.plays.toLocaleString()} plays</li>
              <li>Listen ◈ {track.play_credits} · Keep ◈ {track.buy_credits}</li>
            </ul>
          </div>
        )}
      </div>
      {track.credits.some((c) => c.member_id) && (
        <p className="mt-4 text-[11px] text-[#7A7F96]">
          Names in <span className="text-[#5B9BFF]">blue</span> are on Bazzy: tap one to message them or ask to hire them.
        </p>
      )}

      {track.publishing.length > 0 && (
        <div className="mt-6">
          <h6 className="text-[11px] uppercase tracking-wider text-[#E8629A] mb-2">Publishing</h6>
          <div className="overflow-x-auto rounded-lg border border-white/8">
            <table className="w-full text-xs">
              <thead className="text-[#7A7F96] uppercase tracking-wider">
                <tr className="border-b border-white/8">
                  <th className="text-left font-medium px-3 py-2">Writer / publisher</th>
                  <th className="text-left font-medium px-3 py-2">Share</th>
                  <th className="text-left font-medium px-3 py-2">Publishing co.</th>
                  <th className="text-left font-medium px-3 py-2">PRO</th>
                  <th className="text-left font-medium px-3 py-2">IPI #</th>
                </tr>
              </thead>
              <tbody>
                {track.publishing.map((p, i) => (
                  <tr key={i} className="border-b border-white/5 last:border-0">
                    <td className="px-3 py-2 font-medium">{p.publisher}</td>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-2">
                        <div className="w-14 h-1.5 rounded-full bg-white/10"><div className="h-1.5 rounded-full bg-[#E8629A]" style={{ width: `${p.percent}%` }} /></div>
                        <span className="font-semibold text-[#E8629A]">{p.percent}%</span>
                      </div>
                    </td>
                    <td className="px-3 py-2 text-[#B9BDD0]">{p.company || "—"}</td>
                    <td className="px-3 py-2 text-[#B9BDD0]">{p.pro || "—"}</td>
                    <td className="px-3 py-2 text-[#B9BDD0] font-mono">{p.ipi || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {track.splits.length > 0 && (
        <div className="mt-6">
          <h6 className="text-[11px] uppercase tracking-wider text-[#E8629A] mb-2">Splits · who&apos;s paid from every listen</h6>
          <div className="flex flex-wrap gap-2">
            {track.splits.map((s, i) => (
              <span key={i} className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs">
                <span className="font-medium">{s.name}</span>
                <span className="text-[#7A7F96]">{s.role}</span>
                <span className="font-mono text-[#3DCC7E]">{s.percent}%</span>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
