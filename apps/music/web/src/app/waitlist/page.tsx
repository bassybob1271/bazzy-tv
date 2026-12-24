"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { PhotoBackdrop } from "@/components/music/Hero";

const input = "w-full bg-[#07070A] border border-white/10 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-[#E8629A]";

export default function Waitlist() {
  const [email, setEmail] = useState("");
  const [mobile, setMobile] = useState("");
  const [textOk, setTextOk] = useState(false);
  const [wording, setWording] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { api.waitlist.config().then((c) => setWording(c.text_wording)).catch(() => {}); }, []);

  async function join(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr("");
    try { await api.waitlist.join({ email, mobile, text_ok: textOk }); setDone(true); }
    catch (x: any) { setErr(x.message); } finally { setBusy(false); }
  }

  return (
    <div className="relative min-h-[85vh] flex items-center justify-center px-4 py-12">
      <div className="absolute inset-0 overflow-hidden" aria-hidden="true">
        <PhotoBackdrop n={2} /><div className="absolute inset-0 bg-[#07070A]/75" />
        <div className="absolute inset-x-0 bottom-0 h-1/3 bg-gradient-to-b from-transparent to-[#07070A]" />
      </div>
      <div className="relative w-full max-w-md rounded-2xl border border-white/8 bg-[#111118] p-8">
        {done ? (
          <div role="status">
            <h1 className="text-3xl font-black">You&apos;re on the list.</h1>
            <p className="mt-3 text-[#D6D8E2]">We&apos;ll email your invite when the beta opens.</p>
          </div>
        ) : (
          <form onSubmit={join} className="space-y-4">
            <div>
              <h1 className="text-3xl font-black leading-tight">Music where the artist always comes first.</h1>
              <p className="mt-3 text-[#D6D8E2]">The beta opens soon. Leave your email and we&apos;ll send you an invite.</p>
            </div>
            <div>
              <label htmlFor="w-email" className="block text-xs text-[#9BA0B8] uppercase tracking-wider mb-1.5">Email</label>
              <input id="w-email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} className={input} placeholder="you@example.com" />
            </div>
            <div>
              <label htmlFor="w-mobile" className="block text-xs text-[#9BA0B8] uppercase tracking-wider mb-1.5">Mobile <span className="normal-case tracking-normal">(optional)</span></label>
              <input id="w-mobile" type="tel" autoComplete="tel" maxLength={40} value={mobile} onChange={(e) => { setMobile(e.target.value); if (!e.target.value.trim()) setTextOk(false); }} className={input} placeholder="(555) 555-0100" />
            </div>
            {wording && mobile.trim() && (
              <label className="flex items-start gap-3 text-sm text-[#D6D8E2]">
                <input type="checkbox" className="mt-1 w-4 h-4 accent-[#E8629A]" checked={textOk} onChange={(e) => setTextOk(e.target.checked)} />
                <span>{wording}</span>
              </label>
            )}
            <p className="text-xs text-[#B9BDD0]"><a href="https://bazzy.tv/texting/" target="_blank" rel="noopener" className="underline hover:text-white">Texting terms</a> · <a href="https://bazzy.tv/privacy/" target="_blank" rel="noopener" className="underline hover:text-white">Privacy policy</a></p>
            {err && <p role="alert" className="text-sm text-[#FF8C8C]">{err}</p>}
            <button disabled={busy} className="w-full rounded-xl py-3 font-bold bg-[#E8629A] hover:bg-[#F27DB0] text-black disabled:opacity-40">{busy ? "Joining…" : "Join the waitlist"}</button>
          </form>
        )}
      </div>
    </div>
  );
}
