"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api, MyMobile, StayArtist } from "@/lib/api";
import { StayDialog } from "./StayInTouch";

/** My music → who can reach me: my mobile, and each artist I share my email with, get texts about, or have muted. */
export function MyArtists() {
  const [me, setMe] = useState<MyMobile | null>(null);
  const [rows, setRows] = useState<StayArtist[]>([]);
  const [mobile, setMobile] = useState("");
  const [msg, setMsg] = useState("");
  const [bad, setBad] = useState(false);
  const [edit, setEdit] = useState<string | null>(null);
  const load = useCallback(() => {
    api.stay.mine().then(setRows).catch(() => {});
    api.auth.mobile().then((m) => { setMe(m); setMobile(m.mobile ?? ""); }).catch(() => {});
  }, []);
  useEffect(load, [load]);
  if (!me) return null;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    try {
      const r = await api.auth.setMobile(mobile);
      setBad(false);
      setMsg(r.texts_ended ? "Saved. Texts were for your old number, so turn them back on below for each artist you want." : "Saved");
      load();
    } catch (x: any) { setBad(true); setMsg(x.message); }
  }

  return (
    <section id="artists" className="rounded-2xl border border-white/8 bg-[#111118] p-5 md:p-6 scroll-mt-24">
      <h2 className="font-black text-lg">Artists who can reach you</h2>
      <p className="text-xs text-[#B9BDD0] mt-1 mb-4">Artists see your email only if you share it with them, and never your mobile. Tap Change to pick what an artist gets.</p>
      {rows.length === 0 ? <p className="text-sm text-[#B9BDD0]">No one yet. Tap Stay in touch on an artist&apos;s page to add one.</p> : (
        <ul className="divide-y divide-white/5">
          {rows.map((r) => (
            <li key={r.artist.slug} className="py-3 flex flex-wrap items-center gap-x-3 gap-y-2">
              <div className="flex-1 min-w-[160px]">
                <Link href={`/a/${r.artist.slug}`} className="font-semibold text-sm hover:underline">{r.artist.name}</Link>
                <div className="text-xs text-[#B9BDD0]">{[r.email && "Email", r.text && "Texts", r.muted && "Bazzy messages muted"].filter(Boolean).join(" · ")}</div>
              </div>
              <button onClick={() => setEdit(r.artist.slug)} className="rounded-full border border-white/20 px-3 py-1.5 text-xs hover:border-white/50">Change</button>
              <button onClick={() => api.stay.mute(r.artist.slug, { on: !r.muted }).then(load).catch((x) => { setBad(true); setMsg(x.message); })}
                      className="rounded-full border border-white/20 px-3 py-1.5 text-xs hover:border-white/50">{r.muted ? "Unmute" : "Mute"}</button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={save} className="mt-5 pt-5 border-t border-white/8">
        <label htmlFor="my-mobile" className="block text-xs font-semibold text-[#B9BDD0] mb-1">Your mobile (optional)</label>
        <div className="flex gap-2 max-w-sm">
          <input id="my-mobile" type="tel" autoComplete="tel" maxLength={40} value={mobile} onChange={(e) => setMobile(e.target.value)} placeholder="(555) 555-0100"
                 className="flex-1 min-w-0 rounded-lg bg-[#07070A] border border-white/10 px-3 py-2 text-sm focus:outline-none focus:border-[#E8629A]" />
          <button disabled={mobile.trim() === (me.mobile ?? "")} className="rounded-full px-4 text-sm font-bold bg-[#E8629A] text-black disabled:opacity-40">Save</button>
        </div>
        {me.mobile && <ConfirmMobile key={me.mobile} />}
        {msg && <p role="status" className={`mt-2 text-xs ${bad ? "text-[#FF8C8C]" : "text-[#3DCC7E]"}`}>{msg}</p>}
      </form>
      {edit && <StayDialog slug={edit} source="artist_page" onClose={() => { setEdit(null); load(); }} />}
    </section>
  );
}

/** A texted code proves the number is theirs. Shown only once the server can send codes. */
function ConfirmMobile() {
  const [s, setS] = useState<{ confirmed: boolean; can_confirm: boolean } | null>(null);
  const [code, setCode] = useState("");
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { api.texts.me().then(setS).catch(() => {}); }, []);
  if (!s || (!s.confirmed && !s.can_confirm)) return null;
  if (s.confirmed) return <p className="mt-2 text-xs text-[#3DCC7E]">✓ Number confirmed</p>;

  async function run(f: () => Promise<void>) {
    setBusy(true); setErr("");
    try { await f(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }
  const send = () => run(async () => { await api.texts.code(); setAsked(true); });
  const check = () => run(async () => { await api.texts.confirm(code.trim()); setS({ confirmed: true, can_confirm: false }); });

  return (
    <div className="mt-3">
      {!asked ? (
        <button type="button" onClick={send} disabled={busy} className="rounded-full border border-white/20 px-3 py-1.5 text-xs hover:border-white/50 disabled:opacity-40">{busy ? "Sending…" : "Text me a code to confirm it"}</button>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <input inputMode="numeric" autoComplete="one-time-code" maxLength={10} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} aria-label="Code from the text" placeholder="Code"
                 onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (code.length >= 4) check(); } }}
                 className="w-28 rounded-lg bg-[#07070A] border border-white/10 px-3 py-2 text-sm focus:outline-none focus:border-[#E8629A]" />
          <button type="button" onClick={check} disabled={busy || code.length < 4} className="rounded-full px-4 py-2 text-xs font-bold bg-[#E8629A] text-black disabled:opacity-40">Confirm</button>
          <button type="button" onClick={send} disabled={busy} className="px-2 py-2 text-xs text-[#B9BDD0] underline">Send it again</button>
        </div>
      )}
      {err && <p role="alert" className="mt-2 text-xs text-[#FF8C8C]">{err}</p>}
    </div>
  );
}
