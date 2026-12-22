"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, WalletInfo, CreditTier } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { PageHero } from "@/components/music/Hero";

export default function WalletPage() {
  const router = useRouter();
  const { hydrated, isAuthenticated, wallet, fetchWallet } = useStore();
  const [tiers, setTiers] = useState<CreditTier[]>([]);
  const [transactions, setTransactions] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [purchasing, setPurchasing] = useState<string | null>(null);

  useEffect(() => {
    // Wait for the saved sign-in to load: coming back from Stripe is a fresh page load, and
    // before this the store briefly reads as signed out.
    if (!hydrated) return;
    if (!isAuthenticated) { router.push("/auth/login?redirect=/wallet"); return; }
    async function load() {
      try {
        const [t, tx] = await Promise.all([api.wallet.tiers(), api.wallet.transactions().catch(() => [])]);
        // The API sends {starter: {usd, credits, bonus}, …}: turn it into a list, cheapest first.
        const list = Array.isArray(t) ? t : Object.entries(t ?? {}).map(([id, v]: [string, any]) => ({
          id, label: id.charAt(0).toUpperCase() + id.slice(1), usd: v.usd, base_credits: v.credits, bonus_credits: v.bonus ?? 0,
        }));
        setTiers((list as any[]).sort((a, b) => (a.usd ?? 0) - (b.usd ?? 0)) as any);
        setTransactions(tx);
        await fetchWallet();
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [hydrated, isAuthenticated]);

  async function handleCheckout(tierId: string) {
    setPurchasing(tierId);
    try {
      const { checkout_url } = await api.wallet.checkout(tierId);
      window.location.href = checkout_url;
    } catch (e: any) {
      alert(e.message ?? "Checkout failed");
      setPurchasing(null);
    }
  }

  const tierColors: Record<string, string> = {
    starter: "#F5C842",
    plus: "#3DCC7E",
    pro: "#F5C842",
    cinephile: "#9B72CF",
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-[80vh]">
        <div className="text-5xl animate-pulse">◈</div>
      </div>
    );
  }

  return (
    <div>
      <PageHero photo={1} eyebrow="Credits" title="Wallet"
        lede="One wallet for every Bazzy app: films, live-show tickets, BazzyBox storage, Bazzy Chat and every song on Bazzy Music." />
      <div className="max-w-6xl mx-auto px-4 md:px-8 pb-12 fade-up">

      {/* Balance card */}
      {wallet && (
        <div className="mb-10 p-8 rounded-2xl bg-gradient-to-br from-[#16161F] to-[#111118] border border-white/8">
          <p className="text-sm text-[#7A7F96] mb-2 uppercase tracking-wider">Current Balance</p>
          <div className="flex items-baseline gap-3">
            <span className="text-6xl font-black font-mono" style={{ color: wallet.credit_balance < 100 ? "#E05252" : "#3DCC7E" }}>
              ◈ {wallet.credit_balance.toLocaleString()}
            </span>
            <span className="text-[#7A7F96]">credits</span>
          </div>
          <p className="text-sm text-[#7A7F96] mt-2">
            {wallet.credit_balance < 0
              ? "A card payment was refunded or disputed after its credits were spent. Add credits to bring your wallet above zero and keep using it."
              : <>≈ ${(wallet.credit_balance / 100).toFixed(2)} value · {wallet.credit_balance} minutes of streaming</>}
          </p>
        </div>
      )}

      {/* Credit tiers */}
      <section className="mb-12">
        <h2 className="text-xl font-bold mb-6">Add Credits</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {(tiers as any[]).map((tier: any) => {
            const color = tierColors[tier.id] ?? "#F5C842";
            const hasBonus = (tier.bonus_credits ?? tier.bonus ?? 0) > 0;
            const baseCredits = tier.base_credits ?? tier.credits ?? 0;
            const bonusCredits = tier.bonus_credits ?? tier.bonus ?? 0;
            return (
              <div
                key={tier.id}
                className="relative rounded-2xl border p-6 flex flex-col gap-4 hover:border-opacity-60 transition-all"
                style={{ borderColor: `${color}30`, background: `${color}08` }}
              >
                {hasBonus && (
                  <span className="absolute -top-3 left-1/2 -translate-x-1/2 text-xs font-bold px-3 py-1 rounded-full text-black"
                    style={{ background: color }}>
                    +{bonusCredits.toLocaleString()} BONUS
                  </span>
                )}
                <div>
                  <p className="text-sm font-bold uppercase tracking-wider mb-1" style={{ color }}>
                    {tier.label ?? tier.id}
                  </p>
                  <p className="text-3xl font-black font-mono" style={{ color }}>
                    ◈ {baseCredits.toLocaleString()}
                  </p>
                  {hasBonus && (
                    <p className="text-xs text-[#7A7F96]">+ {bonusCredits.toLocaleString()} bonus = {(baseCredits + bonusCredits).toLocaleString()} total</p>
                  )}
                </div>
                <button
                  onClick={() => handleCheckout(tier.id)}
                  disabled={purchasing === tier.id}
                  className="mt-auto w-full py-2.5 rounded-xl font-bold text-sm transition-all"
                  style={{ background: color, color: "#000" }}
                >
                  {purchasing === tier.id ? "Redirecting…" : `$${(tier.usd ?? 0).toFixed(2)}`}
                </button>
              </div>
            );
          })}
        </div>
        <p className="text-xs text-[#7A7F96] mt-4">
          Payments processed securely by Stripe. Credits are non-refundable once used.
        </p>
      </section>

      {/* Transaction history */}
      <section>
        <h2 className="text-xl font-bold mb-6">Transaction History</h2>
        {transactions.length === 0 ? (
          <p className="text-[#7A7F96]">No transactions yet.</p>
        ) : (
          <div className="rounded-xl border border-white/8 overflow-hidden">
            {transactions.map((tx, i) => (
              <div key={tx.id} className={`flex items-center justify-between px-5 py-4 ${i > 0 ? "border-t border-white/5" : ""}`}>
                <div>
                  <p className="text-sm font-medium text-white">{tx.description ?? tx.transaction_type}</p>
                  <p className="text-xs text-[#7A7F96]">{new Date(tx.created_at).toLocaleString()}</p>
                </div>
                <span className={`font-mono font-bold text-sm ${tx.credits_delta > 0 ? "text-[#3DCC7E]" : "text-[#E05252]"}`}>
                  {tx.credits_delta > 0 ? "+" : ""}◈ {(tx.credits_delta ?? 0).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
      </div>
    </div>
  );
}
