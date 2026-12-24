"use client";
import { PayoutsSetup } from "@/components/PayoutsSetup";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, FilmmakerDashboard, Payout } from "@/lib/api";
import { useStore } from "@/store/useStore";

function StatCard({ label, value, sub, color = "#FF8A3D" }: { label: string; value: string; sub?: string; color?: string }) {
  return (
    <div className="p-6 rounded-xl bg-[#111118] border border-white/8">
      <p className="text-xs text-[#7A7F96] uppercase tracking-wider mb-2">{label}</p>
      <p className="text-3xl font-black font-mono" style={{ color }}>{value}</p>
      {sub && <p className="text-xs text-[#7A7F96] mt-1">{sub}</p>}
    </div>
  );
}

export default function FilmmakerPage() {
  const router = useRouter();
  const { hydrated, isAuthenticated, role } = useStore();
  const [dash, setDash] = useState<FilmmakerDashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [requestingPayout, setRequestingPayout] = useState(false);
  const [moving, setMoving] = useState(false);
  const [connectingStripe, setConnectingStripe] = useState(false);
  const [payouts, setPayouts] = useState<Payout[]>([]);
  const [payoutMsg, setPayoutMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!hydrated) return;
    if (!isAuthenticated) { router.push("/auth/login"); return; }

    async function load() {
      try {
        // Returning from Stripe Connect OAuth with ?code=
        const code = new URLSearchParams(window.location.search).get("code");
        if (code) {
          await api.filmmaker.connectStripe(code).catch((e) => alert(e.message ?? "Stripe connect failed"));
          window.history.replaceState(null, "", "/filmmaker");
        }
        const [d, p] = await Promise.all([api.filmmaker.dashboard(), api.filmmaker.payoutHistory()]);
        setDash(d);
        setPayouts(p);
      } catch {
        router.push("/"); // no filmmaker or musician earnings on this account
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [hydrated, isAuthenticated, role]);

  async function handleMoveToWallet() {
    if (!dash || dash.unsettled_credits <= 0) return;
    if (!confirm(`This can't be undone. ${dash.unsettled_credits.toLocaleString()} credits ($${dash.unsettled_usd.toFixed(2)}) will move to your Bazzy wallet to spend on Bazzy, and can NOT be withdrawn to your bank.\n\nTo get paid in cash, press Cancel and use Request Payout.`)) return;
    setMoving(true);
    try {
      await api.filmmaker.earningsToWallet();
      setDash(await api.filmmaker.dashboard());
    } catch (e: any) {
      alert(e.message ?? "Couldn't move your earnings");
    } finally {
      setMoving(false);
    }
  }

  async function handlePayout() {
    setRequestingPayout(true);
    setPayoutMsg(null);
    try {
      const r = await api.filmmaker.requestPayout();
      setPayoutMsg({ ok: true, text: `$${r.amount_usd.toFixed(2)} is on its way. Stripe sends it on to your bank, usually within a few business days.` });
      const [d, p] = await Promise.all([api.filmmaker.dashboard(), api.filmmaker.payoutHistory()]);
      setDash(d);
      setPayouts(p);
    } catch (e: any) {
      setPayoutMsg({ ok: false, text: e.message ?? "The payout didn't go through. Your earnings are still here." });
    } finally {
      setRequestingPayout(false);
    }
  }

  async function handleStripeConnect() {
    setConnectingStripe(true);
    try {
      const clientId = process.env.NEXT_PUBLIC_STRIPE_CONNECT_CLIENT_ID;
      if (!clientId) throw new Error("Stripe Connect isn't configured (NEXT_PUBLIC_STRIPE_CONNECT_CLIENT_ID).");
      const redirect = `${window.location.origin}/filmmaker`;
      window.location.href =
        `https://connect.stripe.com/oauth/authorize?response_type=code&scope=read_write` +
        `&client_id=${clientId}&redirect_uri=${encodeURIComponent(redirect)}`;
    } catch (e: any) {
      alert(e.message ?? "Stripe connect failed");
      setConnectingStripe(false);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-[80vh]">
        <div className="text-5xl animate-pulse">◈</div>
      </div>
    );
  }

  if (!dash) return null;

  const payoutReady = dash.payout_ready;
  const liveCount = dash.titles.filter((t: any) => t.status === "live").length;
  const totalViews = dash.titles.reduce((n: number, t: any) => n + (t.view_count ?? 0), 0);

  return (
    <div className="max-w-5xl mx-auto px-6 py-12 fade-up">
      <div className="flex items-start justify-between mb-10">
        <div>
          <h1 className="text-3xl font-black mb-1">Filmmaker Dashboard</h1>
          <p className="text-[#B9BDD0]">Your earnings, analytics, and payout management.</p>
        </div>
      </div>

      {/* Stats row */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-10">
        <StatCard label="Total Earned" value={`◈ ${dash.total_earned_credits.toLocaleString()}`} sub={`$${dash.total_paid_out_usd.toFixed(2)} paid out`} color="#3DCC7E" />
        <StatCard label="Pending Payout" value={`$${dash.unsettled_usd.toFixed(2)}`} sub={`$${dash.payable_usd.toFixed(2)} ready to withdraw`} color={payoutReady ? "#F5C842" : "#7A7F96"} />
        <StatCard label="Titles" value={String(dash.titles.length)} sub={`${liveCount} live`} />
        <StatCard label="Total Views" value={totalViews.toLocaleString()} sub="All time" color="#FF8A3D" />
      </div>

      {/* Spend earnings: one wallet for films, Live and Box */}
      <div className="mb-4 p-6 rounded-xl bg-[#16161F] border border-[#FF8A3D]/25">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="font-bold mb-1">Spend your earnings</h2>
            <p className="text-sm text-[#B9BDD0]">
              Move earned credits into your Bazzy wallet to rent and buy films, get into Bazzy Live concerts and pay for BazzyBox storage.
              {typeof dash.wallet_credits === "number" && ` Wallet: ${dash.wallet_credits.toLocaleString()} credits.`}
            </p>
          </div>
          <button
            onClick={handleMoveToWallet}
            disabled={dash.unsettled_credits <= 0 || moving}
            className={`flex-shrink-0 px-6 py-2.5 rounded-full font-bold text-sm transition-all
              ${dash.unsettled_credits > 0 ? "bg-[#FF8A3D] text-[#07070A] hover:bg-[#FFA463]" : "bg-white/10 text-[#7A7F96] cursor-not-allowed"}`}
          >
            {moving ? "Moving…" : `Move ${dash.unsettled_credits.toLocaleString()} credits →`}
          </button>
        </div>
        <p className="mt-3 text-xs text-[#F5C842]">One way: credits you move here can&apos;t be withdrawn to your bank. To get paid in cash, use Request Payout below.</p>
      </div>

      <PayoutsSetup />

      {/* Payout action */}
      <div className="mb-10 p-6 rounded-xl bg-[#16161F] border border-[#F5C842]/20">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="font-bold mb-1">Request Payout</h2>
            <p className="text-sm text-[#B9BDD0]">
              {payoutReady
                ? `You have $${dash.payable_usd.toFixed(2)} ready to withdraw. `
                : `You can withdraw from $25. You have $${dash.payable_usd.toFixed(2)} ready. `}
              New earnings can be withdrawn after {dash.hold_days} days.
              {(dash.wallet_credits ?? 0) < 0 && " Your wallet is below zero after a refund or card dispute: clear it first."}
            </p>
          </div>
          <button
            onClick={handlePayout}
            disabled={!payoutReady || !dash.stripe_connected || requestingPayout}
            className={`flex-shrink-0 px-6 py-2.5 rounded-full font-bold text-sm transition-all
              ${payoutReady && dash.stripe_connected ? "bg-[#F5C842] text-black hover:bg-[#FFDA50]" : "bg-white/10 text-[#7A7F96] cursor-not-allowed"}`}
          >
            {requestingPayout ? "Processing…" : "Withdraw →"}
          </button>
        </div>
        {payoutMsg && (
          <p role="status" className={`mt-4 rounded-lg border px-4 py-3 text-sm font-semibold ${payoutMsg.ok ? "border-[#3DCC7E]/40 bg-[#3DCC7E]/10 text-[#3DCC7E]" : "border-[#E05252]/40 bg-[#E05252]/10 text-[#FF8C8C]"}`}>
            {payoutMsg.ok ? "✓ " : ""}{payoutMsg.text}
          </p>
        )}
        {!dash.stripe_connected && (
          <p className="text-xs text-[#E05252] mt-3">⚠ Set up payouts above to withdraw.</p>
        )}
      </div>

      {/* Title analytics */}
      <section>
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-xl font-bold">Your Titles</h2>
          <a href="/filmmaker/upload" className="text-sm px-4 py-2 rounded-full border border-[#FF8A3D]/40 text-[#FF8A3D] hover:bg-[#FF8A3D]/10 transition-colors">
            + Upload New
          </a>
        </div>

        {dash.titles.length === 0 ? (
          <div className="text-center py-16 text-[#7A7F96]">
            <p className="text-4xl mb-3">🎬</p>
            <p>No titles uploaded yet.</p>
          </div>
        ) : (
          <div className="rounded-xl border border-white/8 overflow-hidden">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-white/8 text-[#7A7F96] text-left">
                  <th className="px-5 py-3 font-medium">Title</th>
                  <th className="px-5 py-3 font-medium">Status</th>
                  <th className="px-5 py-3 font-medium text-right">Views</th>
                  <th className="px-5 py-3 font-medium text-right">Earned</th>
                  <th className="px-5 py-3 font-medium text-right">Completion</th>
                </tr>
              </thead>
              <tbody>
                {dash.titles.map((t: any, i: number) => (
                  <tr key={t.id} className={`border-b border-white/5 hover:bg-white/2 ${i === dash.titles.length - 1 ? "border-b-0" : ""}`}>
                    <td className="px-5 py-4 font-medium text-white">
                      {t.title}
                      {t.track_count ? (
                        <span className="block text-xs font-normal text-[#7A7F96]">
                          {t.tracks_ready < t.track_count ? `${t.tracks_ready} of ${t.track_count} songs ready` : `${t.track_count} songs`}
                        </span>
                      ) : null}
                      {t.import_stopped && (
                        <button className="block text-xs font-semibold text-[#F5C842] hover:underline"
                          onClick={() => api.titles.retryImport(t.id).then(() => api.filmmaker.dashboard()).then(setDash).catch((e) => alert(e.message))}>
                          Copy from BazzyBox stopped. Try again
                        </button>
                      )}
                    </td>
                    <td className="px-5 py-4">
                      <span className={`text-xs px-2 py-0.5 rounded font-bold uppercase
                        ${t.status === "live" ? "bg-[#3DCC7E]/20 text-[#3DCC7E]"
                        : t.status === "transcoding" ? "bg-[#F5C842]/20 text-[#F5C842]"
                        : "bg-white/10 text-[#7A7F96]"}`}>
                        {t.status === "takedown" ? "Removed" : t.status}
                      </span>
                    </td>
                    <td className="px-5 py-4 text-right text-[#B9BDD0]">{(t.view_count ?? 0).toLocaleString()}</td>
                    <td className="px-5 py-4 text-right text-[#3DCC7E] font-mono">◈ {(t.total_credits_earned ?? 0).toLocaleString()}</td>
                    <td className="px-5 py-4 text-right text-[#B9BDD0]">{Math.round((t.completion_rate ?? 0) * 100)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Payout history */}
      {payouts.length > 0 && (
        <section className="mt-10">
          <h2 className="text-xl font-bold mb-5">Payout History</h2>
          <div className="rounded-xl border border-white/8 overflow-hidden">
            {payouts.map((p, i) => (
              <div key={p.id} className={`flex items-center justify-between px-5 py-4 ${i > 0 ? "border-t border-white/5" : ""}`}>
                <div>
                  <p className="text-sm font-medium text-white capitalize">{p.status}</p>
                  <p className="text-xs text-[#7A7F96]">{new Date(p.created_at).toLocaleString()}</p>
                </div>
                <div className="text-right">
                  <p className="font-mono font-bold text-[#3DCC7E] text-sm">${p.amount_usd.toFixed(2)}</p>
                  {p.paid_at && <p className="text-xs text-[#7A7F96]">Paid {new Date(p.paid_at).toLocaleDateString()}</p>}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
