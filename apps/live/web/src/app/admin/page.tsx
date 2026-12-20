"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, PlatformMetrics, OldClip } from "@/lib/api";
import { useStore } from "@/store/useStore";

type Tab = "queue" | "clips" | "metrics" | "ledger";

export default function AdminPage() {
  const router = useRouter();
  const { hydrated, isAuthenticated, role } = useStore();
  const [tab, setTab] = useState<Tab>("queue");
  const [queue, setQueue] = useState<any[]>([]);
  const [metrics, setMetrics] = useState<PlatformMetrics | null>(null);
  const [ledger, setLedger] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [scoring, setScoring] = useState<string | null>(null);

  useEffect(() => {
    if (!hydrated) return;
    if (!isAuthenticated || role !== "admin") { router.push("/"); return; }
    loadAll();
  }, [hydrated, isAuthenticated, role]);

  async function loadAll() {
    setLoading(true);
    try {
      const [q, m, l] = await Promise.all([
        api.admin.queue(),
        api.admin.metrics(),
        api.admin.ledger(),
      ]);
      setQueue(q);
      setMetrics(m);
      setLedger(l);
    } finally {
      setLoading(false);
    }
  }

  async function handleApprove(id: string, score: number) {
    setScoring(id);
    try {
      await api.admin.approve(id, score);
      await loadAll();
    } finally {
      setScoring(null);
    }
  }

  async function handleReject(id: string, reason: string) {
    await api.admin.reject(id, reason);
    await loadAll();
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-[80vh]">
        <div className="text-5xl animate-pulse">◈</div>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto px-6 py-12 fade-up">
      <div className="flex items-center gap-3 mb-8">
        <span className="text-2xl">🛡️</span>
        <h1 className="text-3xl font-black">Admin Panel</h1>
      </div>

      {/* Tabs */}
      <div className="flex gap-2 mb-8 border-b border-white/8 pb-0">
        {(["queue", "clips", "metrics", "ledger"] as Tab[]).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`px-5 py-3 text-sm font-semibold capitalize transition-all border-b-2 -mb-px
              ${tab === t ? "border-[#FF3D7F] text-white" : "border-transparent text-[#7A7F96] hover:text-[#B9BDD0]"}`}
          >
            {t === "queue" ? `Queue (${queue.length})` : t === "clips" ? "Old clips" : t.charAt(0).toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>

      {tab === "clips" && <OldClips />}

      {/* Content Queue */}
      {tab === "queue" && (
        <div>
          <h2 className="text-lg font-bold mb-5">Ingest Review Queue</h2>
          {queue.length === 0 ? (
            <div className="text-center py-16 text-[#7A7F96]">
              <p className="text-4xl mb-3">✅</p>
              <p>Queue is empty. All good!</p>
            </div>
          ) : (
            <div className="space-y-4">
              {queue.map((item) => (
                <div key={item.id} className="p-5 rounded-xl bg-[#111118] border border-white/8">
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex-1">
                      <h3 className="font-bold text-white mb-1">{item.title}</h3>
                      <p className="text-sm text-[#B9BDD0] mb-1">{item.synopsis}</p>
                      <div className="flex gap-3 text-xs text-[#7A7F96]">
                        <span>{item.category}</span>
                        {item.starts_at && <span>{new Date(item.starts_at).toLocaleString()}</span>}
                        <span>By: {item.performer_name ?? (item as any).filmmaker_name ?? "Unknown"}</span>
                      </div>
                    </div>
                    {item.poster_url && (
                      <img src={item.poster_url} alt="" className="w-16 h-24 rounded object-cover flex-shrink-0" />
                    )}
                  </div>

                  {/* Approve / reject */}
                  <div className="flex items-center gap-3 mt-4">
                    <select
                      id={`score-${item.id}`}
                      className="bg-[#16161F] border border-white/10 rounded-lg px-3 py-1.5 text-sm text-white"
                      defaultValue="0.7"
                    >
                      {[0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0].map((s) => (
                        <option key={s} value={s}>Editorial score: {s}</option>
                      ))}
                    </select>
                    <button
                      onClick={() => {
                        const sel = document.getElementById(`score-${item.id}`) as HTMLSelectElement;
                        handleApprove(item.id, parseFloat(sel.value));
                      }}
                      disabled={scoring === item.id}
                      className="px-4 py-1.5 bg-[#3DCC7E] text-black font-bold rounded-lg text-sm hover:bg-[#50DFA0] transition-colors"
                    >
                      {scoring === item.id ? "…" : "Approve"}
                    </button>
                    <button
                      onClick={() => handleReject(item.id, "Does not meet content guidelines")}
                      className="px-4 py-1.5 bg-[#E05252]/20 text-[#E05252] font-bold rounded-lg text-sm hover:bg-[#E05252]/30 transition-colors"
                    >
                      Reject
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Platform Metrics */}
      {tab === "metrics" && metrics && (
        <div>
          <h2 className="text-lg font-bold mb-5">Platform Overview</h2>
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 mb-8">
            {[
              { label: "Total Users", value: metrics.total_users.toLocaleString(), color: "#FF3D7F" },
              { label: "Live Titles", value: metrics.live_titles.toLocaleString(), color: "#3DCC7E" },
              { label: "Transactions", value: metrics.total_transactions.toLocaleString(), color: "#F5C842" },
              { label: "Total Credits Sold", value: `◈ ${metrics.total_credits_sold.toLocaleString()}`, color: "#9B72CF" },
              { label: "Paid to Artists", value: `$${metrics.total_filmmaker_paid_usd.toLocaleString()}`, color: "#E8629A" },
            ].map((m) => (
              <div key={m.label} className="p-5 rounded-xl bg-[#111118] border border-white/8">
                <p className="text-xs text-[#7A7F96] uppercase tracking-wider mb-2">{m.label}</p>
                <p className="text-2xl font-black font-mono" style={{ color: m.color }}>{m.value}</p>
              </div>
            ))}
          </div>

          {/* Payout waterfall reminder */}
          <div className="p-6 rounded-xl bg-[#16161F] border border-white/8 text-sm text-[#B9BDD0]">
            <h3 className="font-bold text-white mb-3">Payout Waterfall</h3>
            <div className="space-y-2">
              <div className="flex justify-between"><span>Payment processing</span><span className="text-[#E05252]">-3%</span></div>
              <div className="flex justify-between"><span>CDN / delivery</span><span className="text-[#E05252]">-7%</span></div>
              <div className="flex justify-between font-semibold text-white"><span>→ Performing artist</span><span className="text-[#3DCC7E]">80%</span></div>
              <div className="flex justify-between"><span>Platform ops</span><span className="text-[#FF3D7F]">10%</span></div>
              <div className="flex justify-between"><span>Reserve pool</span><span className="text-[#F5C842]">10%</span></div>
            </div>
          </div>
        </div>
      )}

      {/* Ledger */}
      {tab === "ledger" && (
        <div>
          <h2 className="text-lg font-bold mb-5">Credit Transaction Ledger</h2>
          {ledger.length === 0 ? (
            <p className="text-[#7A7F96]">No transactions yet.</p>
          ) : (
            <div className="rounded-xl border border-white/8 overflow-hidden">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-white/8 text-[#7A7F96] text-left">
                    <th className="px-5 py-3 font-medium">User</th>
                    <th className="px-5 py-3 font-medium">Type</th>
                    <th className="px-5 py-3 font-medium">Title</th>
                    <th className="px-5 py-3 font-medium text-right">Credits</th>
                    <th className="px-5 py-3 font-medium text-right">Date</th>
                  </tr>
                </thead>
                <tbody>
                  {ledger.map((tx, i) => (
                    <tr key={tx.id} className={`hover:bg-white/2 ${i > 0 ? "border-t border-white/5" : ""}`}>
                      <td className="px-5 py-3 text-[#B9BDD0]">{tx.user_email ?? tx.user_id}</td>
                      <td className="px-5 py-3">
                        <span className="text-xs px-2 py-0.5 rounded bg-white/8 text-[#B9BDD0] font-mono">
                          {tx.transaction_type}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-[#B9BDD0]">{tx.title ?? "—"}</td>
                      <td className={`px-5 py-3 text-right font-mono font-bold ${tx.amount > 0 ? "text-[#3DCC7E]" : "text-[#E05252]"}`}>
                        {tx.amount > 0 ? "+" : ""}◈ {tx.amount}
                      </td>
                      <td className="px-5 py-3 text-right text-[#7A7F96] text-xs">
                        {new Date(tx.created_at).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Old clips: every past livestream, oldest first. Tick the ones you don't want and press Remove.
 * Removing only takes them off the site (home, Discover, search); "Removed" lists them and Restore
 * brings any back. Quick picks select test streams (under 5 minutes) or anything older than 90 days.
 */
function OldClips() {
  const [removedView, setRemovedView] = useState(false);
  const [clips, setClips] = useState<OldClip[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  const load = async (removed = removedView) => {
    setClips(null);
    setPicked(new Set());
    try { setClips(await api.admin.replays(removed)); } catch (e: any) { setNote(e.message ?? "Couldn't load"); setClips([]); }
  };
  useEffect(() => { load(removedView); }, [removedView]);

  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const pickWhere = (f: (c: OldClip) => boolean) => setPicked(new Set((clips ?? []).filter(f).map((c) => c.id)));
  const ageDays = (c: OldClip) => (c.starts_at ? (Date.now() - new Date(c.starts_at).getTime()) / 864e5 : Infinity);

  async function act(ids: string[]) {
    if (!ids.length) return;
    if (!removedView && !window.confirm(`Remove ${ids.length} clip${ids.length > 1 ? "s" : ""} from the site? You can restore them later from "Removed".`)) return;
    setBusy(true);
    try {
      if (removedView) { const r = await api.admin.restoreReplays(ids); setNote(`Restored ${r.restored}.`); }
      else { const r = await api.admin.removeReplays(ids); setNote(`Removed ${r.removed}. They're under "Removed" if you change your mind.`); }
      await load();
    } catch (e: any) { setNote(e.message ?? "Something went wrong"); }
    finally { setBusy(false); }
  }

  const fmt = (d?: string | null) => (d ? new Date(d).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "—");

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <h2 className="text-lg font-bold">Old clips · past livestreams</h2>
        <div className="flex rounded-full border border-white/10 p-1 text-xs font-semibold">
          {[false, true].map((r) => (
            <button key={String(r)} onClick={() => setRemovedView(r)}
              className={`px-4 py-1.5 rounded-full ${removedView === r ? "bg-white text-black" : "text-[#B9BDD0] hover:text-white"}`}>
              {r ? "Removed" : "On the site"}
            </button>
          ))}
        </div>
      </div>

      {note && <p className="mb-4 text-sm text-[#3DCC7E]">{note}</p>}

      {clips && clips.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 mb-4 text-xs">
          <span className="text-[#7A7F96] mr-1">Select:</span>
          <button onClick={() => pickWhere(() => true)} className="px-3 py-1.5 rounded-full border border-white/15 hover:border-white/40">All</button>
          <button onClick={() => pickWhere((c) => (c.minutes ?? 0) < 5)} className="px-3 py-1.5 rounded-full border border-white/15 hover:border-white/40">Test streams (under 5 min)</button>
          <button onClick={() => pickWhere((c) => ageDays(c) > 90)} className="px-3 py-1.5 rounded-full border border-white/15 hover:border-white/40">Older than 90 days</button>
          <button onClick={() => setPicked(new Set())} className="px-3 py-1.5 rounded-full border border-white/15 hover:border-white/40">None</button>
          <button
            disabled={!picked.size || busy}
            onClick={() => act([...picked])}
            className={`ml-auto px-4 py-2 rounded-full text-sm font-bold disabled:opacity-40 ${
              removedView ? "bg-[#3DCC7E] text-black" : "bg-[#E05252] text-white"}`}
          >
            {busy ? "Working…" : `${removedView ? "Restore" : "Remove"} ${picked.size || ""} selected`}
          </button>
        </div>
      )}

      {!clips && <p className="text-[#7A7F96] py-10 text-center">Loading…</p>}
      {clips && clips.length === 0 && (
        <p className="text-[#7A7F96] py-16 text-center">{removedView ? "Nothing removed." : "No past livestreams on the site."}</p>
      )}

      {clips && clips.length > 0 && (
        <div className="rounded-xl border border-white/8 overflow-hidden divide-y divide-white/5">
          {clips.map((c) => (
            <label key={c.id} className={`flex items-center gap-4 px-4 py-3 cursor-pointer ${picked.has(c.id) ? "bg-white/5" : "hover:bg-white/[0.03]"}`}>
              <input type="checkbox" checked={picked.has(c.id)} onChange={() => toggle(c.id)} className="w-4 h-4 accent-[#E05252]" />
              {c.poster_url
                ? <img src={c.poster_url} alt="" className="w-16 h-9 rounded object-cover bg-white/5 flex-none" />
                : <div className="w-16 h-9 rounded bg-white/5 flex-none" />}
              <span className="flex-1 min-w-0">
                <span className="block text-sm font-semibold text-white truncate">{c.performer_name || c.title}</span>
                <span className="block text-xs text-[#7A7F96] truncate">{c.performer_name ? c.title : ""}</span>
              </span>
              <span className="hidden sm:block w-28 text-xs text-[#B9BDD0] text-right">{fmt(c.starts_at)}</span>
              <span className="w-16 text-xs text-right tabular-nums text-[#B9BDD0]">{c.minutes != null ? `${c.minutes} min` : "—"}</span>
              <span className="hidden sm:block w-16 text-xs text-right tabular-nums text-[#7A7F96]">{c.views} views</span>
              <button type="button" onClick={(e) => { e.preventDefault(); act([c.id]); }}
                className={`text-xs font-semibold px-3 py-1.5 rounded-full border ${
                  removedView ? "border-[#3DCC7E]/50 text-[#3DCC7E]" : "border-[#E05252]/50 text-[#E05252]"}`}>
                {removedView ? "Restore" : "Remove"}
              </button>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
