"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, SyncDeal } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { StatusTag } from "./status";

/** Every sync request I'm in: ones I sent, ones about my songs, ones waiting on my approval. */
export default function SyncDeals() {
  const router = useRouter();
  const { hydrated, isAuthenticated } = useStore();
  const [deals, setDeals] = useState<SyncDeal[] | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!hydrated) return;
    if (!isAuthenticated) { router.push("/auth/login?redirect=/sync"); return; }
    api.sync.deals().then(setDeals).catch((e) => setErr(e.message));
  }, [hydrated, isAuthenticated]);

  const groups: [string, (d: SyncDeal) => boolean][] = [
    ["Waiting on you", (d) => d.actions.some((a) => a !== "download" && a !== "withdraw" && a !== "decline") ],
    ["In progress", (d) => ["query", "open", "offered", "countered", "accepted"].includes(d.status)],
    ["Licensed", (d) => d.status === "licensed"],
    ["Closed", (d) => ["passed", "declined", "withdrawn"].includes(d.status)],
  ];
  const seen = new Set<string>();

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-8 pt-28 pb-24">
      <p className="text-xs uppercase tracking-[0.25em] text-[#F5C842] mb-2">Sync licensing</p>
      <h1 className="text-4xl md:text-5xl font-black tracking-tight">Sync</h1>
      <p className="mt-3 text-[#A0A8C0] max-w-2xl text-sm">
        Songs licensed straight from the people who made them. Offers are held from the client's wallet and paid to every rights holder
        the moment the last one approves. No agency in the middle.
      </p>
      {err && <p className="mt-6 text-[#FF8C8C]">{err}</p>}
      {deals === null && !err && <p className="mt-10 text-[#5A607A]">Loading…</p>}
      {deals && deals.length === 0 && (
        <div className="mt-10 rounded-2xl border border-white/8 bg-[#12151E] p-8 text-[#A0A8C0]">
          Nothing yet. Look for <span className="text-[#F5C842]">Sync this song</span> next to any song whose rights are cleared.
        </div>
      )}
      {deals && groups.map(([title, test]) => {
        const rows = deals.filter((d) => !seen.has(d.id) && test(d));
        rows.forEach((d) => seen.add(d.id));
        if (!rows.length) return null;
        return (
          <section key={title} className="mt-10">
            <h2 className="text-sm font-bold uppercase tracking-wider text-[#A0A8C0] mb-3">{title}</h2>
            <div className="divide-y divide-white/5 rounded-2xl border border-white/8 bg-[#12151E] overflow-hidden">
              {rows.map((d) => (
                <Link key={d.id} href={`/sync/${d.id}`} className="flex items-center gap-4 px-4 py-3 hover:bg-white/[0.03]">
                  <div className="w-12 h-12 rounded-lg bg-white/5 overflow-hidden flex-shrink-0">
                    {d.song.artwork_url && <img src={d.song.artwork_url} alt="" className="w-full h-full object-cover" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold truncate">{d.song.title} <span className="text-[#5A607A] font-normal">· {d.artist.name}</span></div>
                    <div className="text-xs text-[#A0A8C0] truncate">
                      {d.project} · {d.use_label} · {d.role === "client" ? "you asked" : d.role === "artist" ? `from ${d.client.name}${d.client.company ? ` (${d.client.company})` : ""}` : "your approval"}
                    </div>
                  </div>
                  {d.fee_credits !== null && <span className="hidden sm:block font-mono text-sm text-[#F5C842]">◈ {d.fee_credits.toLocaleString()}</span>}
                  <StatusTag s={d.status} />
                </Link>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
