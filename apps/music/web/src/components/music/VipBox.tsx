"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api, VipMine } from "@/lib/api";
import { useStore } from "@/store/useStore";

const GOLD = "#F5C842";
const input = "w-full rounded-lg bg-[#0A0C14] border border-white/10 px-3 py-2 text-sm placeholder:text-[#5A607A] focus:outline-none focus:border-[#F5C842]";

/** On an artist's page: enter a VIP code, or, for VIPs, a direct line to the artist, song requests during a
 *  show, and "meet after the show". */
export function VipBox({ slug, artistName, owner }: { slug: string; artistName: string; owner: boolean }) {
  const { isAuthenticated, hydrated } = useStore();
  const [v, setV] = useState<VipMine | null>(null);
  const [code, setCode] = useState("");
  const [text, setText] = useState("");
  const [song, setSong] = useState("");
  const [other, setOther] = useState("");
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.vip.mine(slug).then(setV).catch(() => setV(null)), [slug]);
  useEffect(() => { if (hydrated) load(); }, [hydrated, isAuthenticated, load]);
  // During a show, keep requests and the meet pass fresh
  useEffect(() => {
    if (!v?.show) return;
    const id = setInterval(load, 8000);
    return () => clearInterval(id);
  }, [v?.show, load]);

  async function run(f: () => Promise<any>, ok: string) {
    setBusy(true);
    setMsg("");
    try { await f(); setMsg(ok); await load(); } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }

  if (owner || !v) return null;

  if (!v.vip) {
    return (
      <details className="rounded-2xl border border-white/8 bg-[#12151E] px-4 py-3 group">
        <summary className="cursor-pointer text-sm text-[#A0A8C0] list-none flex items-center gap-2">
          <span style={{ color: GOLD }}>★</span> Have a VIP code from {artistName}?
        </summary>
        <form className="mt-3 flex gap-2" onSubmit={(e) => {
          e.preventDefault();
          if (!isAuthenticated) { window.location.href = `/auth/login?redirect=/a/${slug}`; return; }
          run(() => api.vip.redeem(code), "You're in. Welcome to the VIP list.");
        }}>
          <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="VIP-XXXX-XXXX" className={`${input} font-mono`} aria-label="VIP code" />
          <button disabled={busy || code.trim().length < 3} className="rounded-full px-4 text-sm font-bold text-black disabled:opacity-40" style={{ background: GOLD }}>Enter</button>
        </form>
        {msg && <p className="mt-2 text-sm text-[#FF8C8C]">{msg}</p>}
      </details>
    );
  }

  const s = v.show;
  return (
    <section className="rounded-2xl border border-[#F5C842]/35 bg-gradient-to-br from-[#F5C842]/10 to-transparent p-5 space-y-5">
      <div className="flex items-center gap-2">
        <span className="text-[10px] uppercase tracking-[0.25em] font-bold px-2 py-1 rounded bg-[#F5C842] text-black">VIP</span>
        <span className="text-sm text-[#C8CDE0]">You're one of {artistName}'s VIPs.</span>
        <Link href={v.artist_member_id ? `/messages?with=${v.artist_member_id}` : "/messages"} className="ml-auto text-xs text-[#A0A8C0] underline hover:text-white">Your messages</Link>
      </div>

      {s && (
        <div className="rounded-xl border border-white/10 bg-black/30 p-4 space-y-4">
          <div className="flex items-center gap-2">
            <span className="relative flex w-2 h-2"><span className="absolute inline-flex w-full h-full rounded-full bg-[#FF4D6D] opacity-75 animate-ping" /><span className="relative inline-flex w-2 h-2 rounded-full bg-[#FF4D6D]" /></span>
            <span className="text-xs uppercase tracking-[0.2em] text-[#FF8CA3] font-bold">Show on now</span>
            {s.title && <span className="text-sm text-[#C8CDE0]">· {s.title}</span>}
          </div>
          {s.requests_open && (
            <div>
              <div className="text-sm font-bold mb-2">Request a song</div>
              <div className="grid sm:grid-cols-[1fr_1fr] gap-2">
                <select value={song} onChange={(e) => setSong(e.target.value)} className={input} aria-label="Song">
                  <option value="">Pick a song…</option>
                  {s.songs.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
                  <option value="__other">Something else…</option>
                </select>
                {song === "__other"
                  ? <input value={other} onChange={(e) => setOther(e.target.value)} placeholder="Song title" className={input} maxLength={200} />
                  : <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional): it's my birthday!" className={input} maxLength={200} />}
              </div>
              <button disabled={busy || !song || (song === "__other" && other.trim().length < 2)}
                      onClick={() => run(() => api.vip.request(slug, song === "__other" ? { title: other, note } : { track_id: song, note }), "Requested! You'll hear back if it's played.")
                        .then(() => { setSong(""); setOther(""); setNote(""); })}
                      className="mt-2 rounded-full px-5 py-2 text-sm font-bold text-black disabled:opacity-40" style={{ background: GOLD }}>
                Send request
              </button>
              {s.my_requests.length > 0 && (
                <ul className="mt-3 space-y-1 text-xs">
                  {s.my_requests.map((r) => (
                    <li key={r.id} className="flex gap-2">
                      <span>{r.state === "played" ? "🎶" : r.state === "skipped" ? "·" : "⏳"}</span>
                      <span className="text-[#C8CDE0]">{r.song_title}</span>
                      <span className="text-[#5A607A]">{r.state === "played" ? "played for you" : r.state === "skipped" ? "not tonight" : "waiting"}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {(s.meet_open || s.meet) && (
            <div className="pt-3 border-t border-white/10">
              {!s.meet && (
                <button disabled={busy} onClick={() => run(() => api.vip.meet(slug), "Asked. You'll get a pass here if they can.")}
                        className="rounded-full px-5 py-2 text-sm font-bold border border-[#F5C842] text-[#F5C842] hover:bg-[#F5C842]/10 disabled:opacity-40">
                  Meet after the show
                </button>
              )}
              {s.meet?.state === "pending" && <p className="text-sm text-[#C8CDE0]">⏳ You asked to meet after the show. Hang tight.</p>}
              {s.meet?.state === "declined" && <p className="text-sm text-[#A0A8C0]">No meet & greets tonight. Next time!</p>}
              {(s.meet?.state === "accepted" || s.meet?.state === "admitted") && s.meet.pass_url && (
                <Link href={new URL(s.meet.pass_url).pathname} className="inline-flex items-center gap-2 rounded-full px-5 py-2 text-sm font-black text-black bg-[#3DCC7E]">
                  🎟 {s.meet.state === "admitted" ? "Pass used. Enjoy!" : "Show my backstage pass"}
                </Link>
              )}
            </div>
          )}
        </div>
      )}

      <div>
        <div className="text-sm font-bold mb-2">Message {artistName}</div>
        {v.paused ? <p className="text-sm text-[#A0A8C0]">{artistName} has paused VIP messages for now.</p> : (
          <>
            <textarea rows={2} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} className={`${input} resize-none`} placeholder="Straight to them. Your email stays private." />
            <div className="mt-2 flex items-center gap-3">
              <button disabled={busy || !text.trim()} onClick={() => run(() => api.vip.message(slug, text), "Sent.").then(() => setText(""))}
                      className="rounded-full px-5 py-2 text-sm font-bold text-black disabled:opacity-40" style={{ background: GOLD }}>Send</button>
              <span className="text-[11px] text-[#5A607A]">Up to {v.daily_limit} a day</span>
            </div>
          </>
        )}
      </div>
      {msg && <p className="text-sm text-[#C8CDE0]">{msg}</p>}
    </section>
  );
}
