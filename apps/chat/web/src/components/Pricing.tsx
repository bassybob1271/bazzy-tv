"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { api, ChatPassInfo } from "@/lib/api";
import { useStore } from "@/store/useStore";

const usd = (credits: number) => `$${(credits / 100).toFixed(credits % 100 ? 2 : 0)}`;
const DEFAULT_BANDS = [
  { up_to: 2, credits_per_hour: 25 }, { up_to: 5, credits_per_hour: 75 }, { up_to: 10, credits_per_hour: 150 },
  { up_to: 25, credits_per_hour: 300 }, { up_to: 50, credits_per_hour: 600 }, { up_to: null, credits_per_hour: 1200 },
];

/** Free 30 minutes, keep going with credits, or a Chat Pass. Shown on the home page (#pass). */
export function Pricing() {
  const { hydrated, isAuthenticated, fetchWallet } = useStore();
  const [info, setInfo] = useState<ChatPassInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [short, setShort] = useState(false);

  useEffect(() => {
    if (hydrated && isAuthenticated) api.chat.pass().then(setInfo).catch(() => {});
  }, [hydrated, isAuthenticated]);

  const price = info?.credits ?? 599;
  const bands = info?.bands ?? DEFAULT_BANDS;
  const free = info?.free_minutes ?? 30;

  async function buy() {
    if (!isAuthenticated) { window.location.href = `/auth/login?redirect=${encodeURIComponent("/#pass")}`; return; }
    const renew = info?.active;
    if (!window.confirm(`${renew ? "Add 30 more days to your Chat Pass" : "Get a Chat Pass: 30 days with no time limit"} for ${price} credits (${usd(price)}) from your wallet? It doesn't renew by itself.`)) return;
    setBusy(true); setError(""); setShort(false);
    try {
      await api.chat.buyPass();
      setInfo(await api.chat.pass());
      fetchWallet?.();
    } catch (e: any) {
      setError(e.message ?? "Couldn't get the pass");
      if (/credits/i.test(e.message ?? "")) setShort(true);
    } finally { setBusy(false); }
  }

  const until = info?.expires_at ? new Date(info.expires_at).toLocaleDateString(undefined, { month: "long", day: "numeric" }) : "";

  return (
    <section id="pass" className="max-w-[1200px] mx-auto px-5 md:px-8 mt-14 scroll-mt-24">
      <p className="text-xs uppercase tracking-[.14em] font-bold text-[#F5C842] mb-2">Pricing</p>
      <h2 className="text-2xl md:text-3xl font-black mb-2">Free to start. No subscription.</h2>
      <p className="text-[#A0A8C0] mb-6 max-w-2xl">Pay from the same Bazzy wallet as films, shows and BazzyBox. Nothing renews by itself, and guests never pay.</p>

      <div className="grid md:grid-cols-3 gap-4">
        <div className="p-6 rounded-2xl bg-[#12151E] border border-white/8">
          <p className="font-bold text-lg">Free</p>
          <p className="text-3xl font-black mt-1">$0</p>
          <ul className="text-sm text-[#A0A8C0] mt-4 space-y-2">
            <li>✓ One {free}-minute meeting a day</li>
            <li>✓ Guests join with just their name</li>
            <li>✓ Music mode, screen share, chat</li>
          </ul>
          {info && !info.active && (
            <p className={`mt-5 text-sm font-semibold ${info.free_today_available ? "text-[#4ADE80]" : "text-[#A0A8C0]"}`}>
              {info.free_today_available ? "✓ Today's free meeting is ready" : "Today's free meeting is used. Back at midnight (Eastern)."}
            </p>
          )}
        </div>

        <div className="p-6 rounded-2xl bg-[#12151E] border border-white/8">
          <p className="font-bold text-lg">Keep going</p>
          <p className="text-3xl font-black mt-1">from 25¢<span className="text-base font-semibold text-[#A0A8C0]">/hour</span></p>
          <p className="text-sm text-[#A0A8C0] mt-2">After the free meeting, or when its time runs low, the host taps +15 min, +30 min or +1 hr. Priced by who's in the room:</p>
          <table className="w-full text-sm mt-3">
            <tbody>
              {bands.map((b) => (
                <tr key={b.up_to ?? "more"} className="border-t border-white/5">
                  <td className="py-1.5 text-[#A0A8C0]">{b.up_to === 2 ? "One-to-one" : b.up_to ? `Up to ${b.up_to} people` : "More than 50"}</td>
                  <td className="py-1.5 text-right font-mono">{usd(b.credits_per_hour)}/hr</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="p-6 rounded-2xl bg-gradient-to-b from-[#F5C842]/15 to-[#12151E] border border-[#F5C842]/50 relative">
          <span className="absolute -top-3 left-6 text-[11px] font-bold px-2.5 py-1 rounded-full bg-[#F5C842] text-black">BEST FOR REGULARS</span>
          <p className="font-bold text-lg">Chat Pass</p>
          <p className="text-3xl font-black mt-1">{usd(price)}<span className="text-base font-semibold text-[#A0A8C0]"> / 30 days</span></p>
          <ul className="text-sm text-[#A0A8C0] mt-4 space-y-2">
            <li>✓ No time limit on any meeting you host</li>
            <li>✓ Bring the whole band, the client, the crew</li>
            <li>✓ Doesn't renew: buy again when you want it</li>
          </ul>
          {info?.active ? (
            <p className="mt-5 text-sm font-semibold text-[#F5C842]">✓ Your pass runs until {until}</p>
          ) : null}
          <button onClick={buy} disabled={busy}
            className="mt-4 w-full h-11 rounded-xl bg-[#F5C842] text-black font-bold hover:bg-[#FFD966] disabled:opacity-50">
            {busy ? "…" : info?.active ? "Add 30 more days" : isAuthenticated ? `Get Chat Pass · ${price} credits` : "Sign in to get Chat Pass"}
          </button>
          {error && <p className="text-xs text-[#E05252] mt-2">{error}</p>}
          {short && <Link href="/wallet" className="block text-xs text-[#F5C842] font-bold mt-1 hover:underline">Add credits →</Link>}
        </div>
      </div>
    </section>
  );
}
