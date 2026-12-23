"use client";
/** Once, right after signing up: welcome, plus an optional mobile for people who came in with Google or Apple. */
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { api, MyMobile } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { MobileField } from "@/components/auth/MobileField";
import { PhotoBackdrop } from "@/components/music/Hero";

function Welcome() {
  const router = useRouter();
  const raw = useSearchParams().get("next") ?? "/";
  const next = raw.startsWith("/") && !raw.startsWith("//") ? raw : "/";
  const { hydrated, isAuthenticated } = useStore();
  const [me, setMe] = useState<MyMobile | null>(null);
  const [mobile, setMobile] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!hydrated) return;
    if (!isAuthenticated) { router.replace("/"); return; }
    api.auth.mobile().then(setMe).catch(() => router.replace(next));
  }, [hydrated, isAuthenticated]); // eslint-disable-line react-hooks/exhaustive-deps

  async function go(value: string) {
    setBusy(true); setErr("");
    try {
      if (me?.ask) await api.auth.setMobile(value);    // skipping counts as answering: it never asks again
      router.push(next);
    } catch (e: any) { setErr(e.message); setBusy(false); }
  }

  if (!me) return <div className="h-[70vh]" />;
  return (
    <div className="relative min-h-[85vh] flex items-center justify-center px-4 py-12">
      <div className="absolute inset-0 overflow-hidden" aria-hidden="true">
        <PhotoBackdrop n={2} /><div className="absolute inset-0 bg-[#07070A]/75" />
        <div className="absolute inset-x-0 bottom-0 h-1/3 bg-gradient-to-b from-transparent to-[#07070A]" />
      </div>
      <form onSubmit={(e) => { e.preventDefault(); go(mobile); }} className="relative w-full max-w-md rounded-2xl border border-white/8 bg-[#111118] p-8">
        <h1 className="text-3xl font-black leading-tight">Welcome to Bazzy, where the artist always comes first.</h1>
        <p className="mt-3 text-lg text-[#F28BB8] font-semibold">You just joined the revolution.</p>
        {!me.email_confirmed && <p className="mt-5 text-sm text-[#D6D8E2]">We sent a link to <b className="text-white break-all">{me.email}</b>. Tap it to confirm your email.</p>}
        {me.ask && <div className="mt-6"><MobileField value={mobile} onChange={setMobile} /></div>}
        {err && <p role="alert" className="mt-3 text-sm text-[#FF8C8C]">{err}</p>}
        <button disabled={busy || (me.ask && !mobile.trim())} className="mt-6 w-full rounded-xl py-3 font-bold bg-[#E8629A] hover:bg-[#F27DB0] text-black disabled:opacity-40">
          {me.ask ? "Save and start listening" : "Start listening"}
        </button>
        {me.ask && <button type="button" onClick={() => go("")} disabled={busy} className="mt-2 w-full py-3 text-sm text-[#B9BDD0] hover:text-white">Skip</button>}
      </form>
    </div>
  );
}

export default function WelcomePage() { return <Suspense><Welcome /></Suspense>; }
