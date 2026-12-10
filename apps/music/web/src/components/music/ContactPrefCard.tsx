"use client";
import { useEffect, useState } from "react";
import { api, ContactPref } from "@/lib/api";

const OPTIONS: { v: ContactPref; label: string; hint: string }[] = [
  { v: "message", label: "Bazzy message", hint: "Fans and artists write to you through Bazzy. Your email stays private." },
  { v: "email", label: "Show my email", hint: "Your Bazzy email shows when someone taps your name. They can still message you here too." },
  { v: "none", label: "Don't contact me", hint: "Your name still shows in credits, but nobody can reach you from it." },
];

/** How people reach you when you're credited on a song. */
export function ContactPrefCard() {
  const [pref, setPref] = useState<ContactPref | null>(null);
  const [email, setEmail] = useState("");
  const [msg, setMsg] = useState("");

  useEffect(() => {
    api.music.myContact().then((r) => { setPref(r.contact_pref); setEmail(r.email); }).catch(() => {});
  }, []);

  async function pick(v: ContactPref) {
    const was = pref;
    setPref(v); setMsg("");
    try { await api.music.setMyContact(v); setMsg("Saved"); } catch (e: any) { setPref(was); setMsg(e.message); }
  }

  if (!pref) return null;
  return (
    <section id="contact" className="rounded-2xl border border-white/8 bg-[#12151E] p-5 md:p-6 scroll-mt-24">
      <div className="flex items-start justify-between gap-4 mb-1">
        <h2 className="font-black text-lg">When you&apos;re in a song&apos;s credits</h2>
        {msg && <span className={`text-xs ${msg === "Saved" ? "text-[#3DCC7E]" : "text-[#FF8C8C]"}`}>{msg}</span>}
      </div>
      <p className="text-xs text-[#A0A8C0] mb-4">
        When an artist credits you with your Bazzy email ({email}), your name on the song becomes a link. Choose what it does.
      </p>
      <div className="grid sm:grid-cols-3 gap-2" role="radiogroup" aria-label="How people reach you">
        {OPTIONS.map((o) => (
          <button key={o.v} role="radio" aria-checked={pref === o.v} onClick={() => pick(o.v)}
                  className={`text-left rounded-xl border p-3 transition-colors ${pref === o.v ? "border-[#E8629A] bg-[#E8629A]/10" : "border-white/10 hover:border-white/25"}`}>
            <div className="text-sm font-semibold">{o.label}</div>
            <div className="text-[11px] text-[#A0A8C0] mt-1">{o.hint}</div>
          </button>
        ))}
      </div>
    </section>
  );
}
