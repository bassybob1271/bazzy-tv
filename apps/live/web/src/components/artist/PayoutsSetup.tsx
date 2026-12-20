"use client";
/**
 * Where creators get paid: Stripe's embedded onboarding on our own page (Accounts v2 recipient
 * accounts, Express Dashboard), as Stripe recommends for a marketplace. Shows the payout status,
 * runs onboarding in place, keeps Stripe's notification banner up so accounts stay enabled, and
 * links to the Express Dashboard once payouts are on.
 */
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";

declare global {
  interface Window { StripeConnect?: any }
}

const SCRIPT = "https://connect-js.stripe.com/v1.0/connect.js";
function loadConnect(): Promise<any> {
  return new Promise((resolve, reject) => {
    if (window.StripeConnect?.init) return resolve(window.StripeConnect);
    window.StripeConnect = window.StripeConnect || {};
    window.StripeConnect.onLoad = () => resolve(window.StripeConnect);
    if (!document.querySelector(`script[src="${SCRIPT}"]`)) {
      const s = document.createElement("script");
      s.src = SCRIPT; s.async = true; s.onerror = () => reject(new Error("Couldn't load Stripe"));
      document.head.appendChild(s);
    }
  });
}

const LABEL: Record<string, string> = {
  not_started: "Not set up",
  pending: "Stripe is checking your details",
  restricted: "Stripe needs more details",
  unsupported: "Not available for this account",
  active: "Payouts on",
  legacy: "Connected (older Stripe link)",
};

export function PayoutsSetup({ onChange }: { onChange?: () => void }) {
  const [status, setStatus] = useState<string>("…");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const banner = useRef<HTMLDivElement>(null);

  const refresh = () => api.filmmaker.payoutsStatus().then((r) => { setStatus(r.status); onChange?.(); }).catch(() => setStatus("not_started"));
  useEffect(() => { refresh(); }, []);

  async function mount(kind: "account-onboarding" | "notification-banner", into: HTMLDivElement | null) {
    if (!into) return;
    const first = await api.filmmaker.payoutsSession();
    const SC = await loadConnect();
    const instance = SC.init({
      publishableKey: first.publishable_key,
      fetchClientSecret: async () => (await api.filmmaker.payoutsSession()).client_secret,
      appearance: { overlays: "dialog", variables: { colorPrimary: "#3DCC7E", colorBackground: "#111118", colorText: "#FFFFFF", colorSecondaryText: "#B9BDD0", borderRadius: "12px", fontFamily: "inherit" } },
    });
    const el = instance.create(kind);
    if (kind === "account-onboarding") el.setOnExit(() => { setOpen(false); refresh(); });
    into.innerHTML = "";
    into.appendChild(el);
  }

  // Keep Stripe's banner up whenever an account exists, so missing details get noticed.
  useEffect(() => {
    if (["pending", "restricted", "active"].includes(status)) mount("notification-banner", banner.current).catch(() => {});
  }, [status]);

  async function start() {
    setBusy(true); setErr("");
    try { setOpen(true); await mount("account-onboarding", box.current); }
    catch (e: any) { setErr(e.message ?? "Couldn't start payout setup"); setOpen(false); }
    finally { setBusy(false); }
  }

  async function dashboard() {
    try { window.open((await api.filmmaker.payoutsDashboardLink()).url, "_blank", "noopener"); }
    catch (e: any) { setErr(e.message ?? "Couldn't open the payout dashboard"); }
  }

  const on = status === "active" || status === "legacy";
  return (
    <section className="mb-10 p-6 rounded-xl bg-[#111118] border border-white/8">
      <div ref={banner} className="mb-3 empty:hidden" />
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex-1 min-w-[200px]">
          <h2 className="font-bold mb-1">Payouts</h2>
          <p className="text-sm text-[#B9BDD0]">
            <span className={on ? "text-[#3DCC7E]" : "text-[#F5C842]"}>● {LABEL[status] ?? status}</span>
            {!on && " · Add your bank details with Stripe to get paid what you earn, including split shares."}
          </p>
        </div>
        {on ? (
          <button onClick={dashboard} className="px-5 py-2.5 rounded-full border border-white/15 text-sm font-semibold hover:border-white/30">Payout dashboard ↗</button>
        ) : (
          <button onClick={start} disabled={busy || open}
            className="px-5 py-2.5 bg-[#3DCC7E] text-[#07070A] font-bold rounded-full text-sm hover:bg-[#5FD995] disabled:opacity-60">
            {busy ? "Opening…" : status === "not_started" ? "Set up payouts" : "Finish payout setup"}
          </button>
        )}
      </div>
      {err && <p className="text-sm text-[#E05252] mt-3">{err}</p>}
      <div ref={box} className={open ? "mt-5" : "hidden"} />
    </section>
  );
}
