"use client";
import { useEffect, useState } from "react";
import { api, PlatformData } from "@/lib/api";
import { Card } from "./ui";
import dynamic from "next/dynamic";
import { TextsCard } from "./TextsCard";
import { WaitlistCard } from "./WaitlistCard";
import { LabelReviewCard } from "@/components/label/LabelReviewCard";

const SponsorsAdmin = dynamic(() => import("@/components/sponsors/SponsorsAdmin").then((m) => m.SponsorsAdmin), { ssr: false });
const PlatformMap = dynamic(() => import("./PlatformMap").then((m) => m.PlatformMap), {
  ssr: false, loading: () => <div className="h-[560px] rounded-2xl bg-[#0B0D14] grid place-items-center text-[#7A7F96]">Loading the world…</div>,
});

const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 3 });
const usd = (c: number) => `$${(c / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** For the Bazzy team: every artist's numbers and the platform's totals. Open any artist's back end from here. */
export function PlatformOverview({ onOpen, demoLogin = false, demoArtists = [] }: { onOpen: (slug: string) => void; demoLogin?: boolean; demoArtists?: string[] }) {
  const [p, setP] = useState<PlatformData | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { if (!demoLogin) api.team.platform().then(setP).catch((e) => setErr(e.message)); }, [demoLogin]);
  // The demo login sees the worldwide map running on simulated streams, and nothing real
  if (demoLogin) return <div className="pb-16"><PlatformMap demoLogin artistNames={demoArtists} /></div>;
  if (err) return <p className="text-sm text-[#FF8C8C]">{err}</p>;
  if (!p) return <p className="text-sm text-[#7A7F96]">Loading the platform…</p>;
  const t = p.totals;
  return (
    <div className="space-y-6 pb-16">
      <PlatformMap artistNames={p.artists.map((r) => r.artist.name)} />
      <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
        {[["Artists", `${t.published} / ${t.artists}`, "live / total"], ["Fans spent", `◈ ${fmt(t.gross_credits)}`, usd(t.gross_credits)],
          ["Paid to creators", `◈ ${fmt(t.paid_credits)}`, usd(t.paid_credits)], ["Plays", fmt(t.plays), "all time"],
          ["Sync licensed", `◈ ${fmt(t.sync_credits)}`, usd(t.sync_credits)], ["Today", fmt(t.today_listens), `listens · ◈ ${fmt(t.today_credits)}`]]
          .map(([k, v, sub]) => (
            <div key={k} className="rounded-xl border border-white/8 bg-[#111118] px-4 py-3">
              <div className="text-[10px] uppercase tracking-wider text-[#7A7F96]">{k}</div>
              <div className="text-xl font-black font-mono text-[#F5C842]">{v}</div>
              <div className="text-[11px] text-[#7A7F96]">{sub}</div>
            </div>
          ))}
      </div>
      <Card title="Every artist" sub="Sorted by what fans have spent. Open any artist's back end: heat map, VIP, sync, releases.">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-[11px] uppercase tracking-wider text-[#7A7F96]">
              <th className="py-2 pr-3">Artist</th><th className="py-2 pr-3 text-right">Fans spent</th><th className="py-2 pr-3 text-right">Paid out</th>
              <th className="py-2 pr-3 text-right">Plays</th><th className="py-2 pr-3 text-right">Listeners</th><th className="py-2 pr-3 text-right">VIPs</th>
              <th className="py-2 pr-3 text-right">Sync</th><th />
            </tr></thead>
            <tbody>
              {p.artists.map((r) => (
                <tr key={r.artist.slug} className="border-t border-white/5">
                  <td className="py-2 pr-3"><span className="font-semibold">{r.artist.name}</span>{!r.published && <span className="ml-2 text-[10px] text-[#F5C842]">draft</span>}</td>
                  <td className="py-2 pr-3 text-right font-mono">◈ {fmt(r.gross_credits)}</td>
                  <td className="py-2 pr-3 text-right font-mono text-[#3DCC7E]">◈ {fmt(r.paid_credits)}</td>
                  <td className="py-2 pr-3 text-right font-mono">{fmt(r.plays)}</td>
                  <td className="py-2 pr-3 text-right font-mono">{fmt(r.listeners)}</td>
                  <td className="py-2 pr-3 text-right font-mono">{r.vips}</td>
                  <td className="py-2 pr-3 text-right font-mono">◈ {fmt(r.sync_credits)}</td>
                  <td className="py-2 text-right"><button onClick={() => onOpen(r.artist.slug)} className="text-xs px-3 py-1 rounded-full border border-[#E8629A]/40 text-[#E8629A]">Open</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <LabelReviewCard />
      <WaitlistCard />
      <TextsCard />
      <SponsorsAdmin />
    </div>
  );
}
