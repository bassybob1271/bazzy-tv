"use client";
import { useEffect, useState } from "react";
import { api, ContactPref, MyContact } from "@/lib/api";

const OPTIONS: { v: ContactPref; label: string; hint: string }[] = [
  { v: "message", label: "Private message", hint: "People write to you through Bazzy. Nobody sees your email, and you reply without showing yours." },
  { v: "email", label: "Show my email", hint: "Your Bazzy email shows when someone taps your name. Private messages still work too." },
  { v: "none", label: "Don't contact me", hint: "Your name still shows in credits, but nobody can reach you from it." },
];

/** How people reach you when you're credited on a song, and how many new messages a day you'll take. */
export function ContactPrefCard() {
  const [c, setC] = useState<MyContact | null>(null);
  const [msg, setMsg] = useState("");

  useEffect(() => { api.music.myContact().then(setC).catch(() => {}); }, []);

  async function save(data: Partial<Pick<MyContact, "contact_pref" | "contact_daily_limit" | "artist_messages">>) {
    if (!c) return;
    const was = c;
    setC({ ...c, ...data }); setMsg("");
    try { setC(await api.music.setMyContact(data)); setMsg("Saved"); } catch (e: any) { setC(was); setMsg(e.message); }
  }

  if (!c) return null;
  return (
    <section id="contact" className="rounded-2xl border border-white/8 bg-[#111118] p-5 md:p-6 scroll-mt-24">
      <div className="flex items-start justify-between gap-4 mb-1">
        <h2 className="font-black text-lg">When you&apos;re in a song&apos;s credits</h2>
        {msg && <span className={`text-xs ${msg === "Saved" ? "text-[#3DCC7E]" : "text-[#FF8C8C]"}`}>{msg}</span>}
      </div>
      <p className="text-xs text-[#B9BDD0] mb-4">
        When an artist credits you, your name on the song becomes a link. Choose what it does.
      </p>
      <div className="grid sm:grid-cols-3 gap-2" role="radiogroup" aria-label="How people reach you">
        {OPTIONS.map((o) => (
          <button key={o.v} role="radio" aria-checked={c.contact_pref === o.v} onClick={() => save({ contact_pref: o.v })}
                  className={`text-left rounded-xl border p-3 transition-colors ${c.contact_pref === o.v ? "border-[#E8629A] bg-[#E8629A]/10" : "border-white/10 hover:border-white/25"}`}>
            <div className="text-sm font-semibold">{o.label}</div>
            <div className="text-[11px] text-[#B9BDD0] mt-1">{o.hint}</div>
          </button>
        ))}
      </div>
      <label className="mt-5 flex items-start gap-3 rounded-xl border border-white/10 p-3 cursor-pointer">
        <input type="checkbox" className="mt-1" checked={c.artist_messages !== false} onChange={(e) => save({ artist_messages: e.target.checked })} />
        <span>
          <span className="block text-sm font-semibold">Messages from artists I listen to</span>
          <span className="block text-[11px] text-[#B9BDD0] mt-0.5">A hello, a new release, or “should I tour your city?”, in your Bazzy inbox only, never email. Artists see your city, never who you are, unless you choose Stay in touch on their page.</span>
        </span>
      </label>
      {c.contact_pref !== "none" && (
        <div className="mt-5">
          <div className="text-xs font-semibold text-[#B9BDD0] mb-2">New messages a day</div>
          <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="New messages a day">
            {c.limits.map((n) => (
              <button key={n} role="radio" aria-checked={c.contact_daily_limit === n} onClick={() => save({ contact_daily_limit: n })}
                      className={`rounded-full px-4 py-1.5 text-sm border ${c.contact_daily_limit === n ? "border-[#E8629A] bg-[#E8629A]/15 text-white font-semibold" : "border-white/15 text-[#B9BDD0] hover:border-white/35"}`}>
                {n}
              </button>
            ))}
            <span className="text-[11px] text-[#7A7F96] ml-1">After that, your link says to try tomorrow. Each person can write you once a day; replies always get through.</span>
          </div>
        </div>
      )}
    </section>
  );
}
