"use client";
import { useState } from "react";
import { api, Presale } from "@/lib/api";
import { useStore } from "@/store/useStore";

const GOLD = "#F5C842";
const PINK = "#E8629A";
const usd = (c: number) => `$${(c / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** A tour presale fans can commit to: credits held now, paid if the show goes ahead, refunded if it doesn't. */
export function PresaleCard({ p: p0 }: { p: Presale }) {
  const [p, setP] = useState(p0);
  const [n, setN] = useState(1);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const { isAuthenticated, fetchWallet } = useStore();
  const pct = Math.min(100, Math.round((p.committed / p.goal) * 100));
  const left = Math.max(0, Math.ceil((new Date(p.deadline).getTime() - Date.now()) / 86_400_000));

  async function commit() {
    if (!isAuthenticated) { window.location.href = `/auth/login?redirect=${encodeURIComponent(location.pathname)}`; return; }
    if (!confirm(`Hold ◈ ${(p.price_credits * n).toLocaleString()} (${usd(p.price_credits * n)}) for ${n} ticket${n > 1 ? "s" : ""}? If the show doesn't happen you get it all back.`)) return;
    setBusy(true);
    setMsg("");
    try {
      setP(await api.fans.commit(p.id, n));
      setMsg("You're in. Your credits are held until the show is confirmed.");
      fetchWallet?.();
    } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }
  async function letGo() {
    if (!confirm("Let your tickets go? Your held credits come back.")) return;
    setBusy(true);
    try { setP(await api.fans.release(p.id)); setMsg("Released. Your credits are back."); fetchWallet?.(); }
    catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }

  return (
    <div className="rounded-2xl border border-[#F5C842]/25 bg-[#12151E] p-5">
      <div className="flex flex-wrap items-baseline gap-2">
        <p className="text-[11px] uppercase tracking-[0.25em]" style={{ color: GOLD }}>Tour presale</p>
        <span className={`ml-auto text-[10px] uppercase tracking-wider font-bold px-2 py-0.5 rounded ${
          p.status === "confirmed" ? "bg-[#3DCC7E]/15 text-[#3DCC7E]" : p.status === "open" ? "bg-[#F5C842]/15 text-[#F5C842]" : "bg-white/10 text-[#A0A8C0]"}`}>
          {p.status === "open" ? `${left} day${left === 1 ? "" : "s"} left` : p.status === "confirmed" ? "It's on!" : p.status}
        </span>
      </div>
      <h3 className="text-2xl font-black mt-1">{p.artist.name} in {p.city}</h3>
      <p className="text-sm text-[#A0A8C0]">{[p.venue, p.show_date].filter(Boolean).join(" · ") || "Venue and date once it's on"}</p>
      {p.note && <p className="text-sm text-[#C8CDE0] mt-2 whitespace-pre-wrap">{p.note}</p>}
      <div className="mt-4 h-2.5 rounded-full bg-white/10 overflow-hidden">
        <div className="h-full rounded-full transition-all" style={{ width: `${pct}%`, background: pct >= 100 ? "#3DCC7E" : `linear-gradient(90deg, ${PINK}, ${GOLD})` }} />
      </div>
      <div className="mt-2 text-xs text-[#A0A8C0]">
        <b className="text-white">{p.committed}</b> of {p.goal} fans needed · ◈ {p.price_credits.toLocaleString()} ({usd(p.price_credits)}) a ticket
        {p.capacity ? ` · ${Math.max(0, p.capacity - p.committed)} left` : ""}
      </div>
      {(p.my_tickets ?? 0) > 0 && <p className="mt-2 text-sm text-[#3DCC7E]">You have {p.my_tickets} ticket{p.my_tickets === 1 ? "" : "s"}{p.status === "open" ? " (held)" : ""}.</p>}
      {p.status === "open" && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <select value={n} onChange={(e) => setN(Number(e.target.value))} aria-label="Tickets"
                  className="rounded-lg bg-[#0A0C14] border border-white/10 px-2 py-2 text-sm">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
          <button onClick={commit} disabled={busy} className="rounded-full px-5 py-2 text-sm font-bold text-black disabled:opacity-40" style={{ background: GOLD }}>
            {busy ? "…" : `I'm in · ◈ ${(p.price_credits * n).toLocaleString()}`}
          </button>
          {(p.my_tickets ?? 0) > 0 && <button onClick={letGo} disabled={busy} className="text-xs text-[#A0A8C0] underline">Let mine go</button>}
        </div>
      )}
      <p className="mt-3 text-[11px] text-[#5A607A]">Nothing is charged for good unless {p.goal} fans commit by {new Date(p.deadline).toLocaleDateString()}. If not, every credit comes back automatically.</p>
      {msg && <p className="mt-2 text-sm text-[#C8CDE0]">{msg}</p>}
    </div>
  );
}
