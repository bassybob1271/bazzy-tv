"use client";
/** City Prizes: a city that passes 100,000 streams anoints one artist and one filmmaker, $1,000 each,
 *  by the votes of the people who live there. */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api, PrizeEntry, PrizeKind, PrizeRound, PrizesData } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { PageHero } from "@/components/music/Hero";

const GOLD = "#F5C842";
const PINK = "#E8629A";
const KINDS: [PrizeKind, string, string][] = [["music", "Music prize", "🎤"], ["film", "Film prize", "🎬"]];
const STATUS: Record<PrizeRound["status"], [string, string]> = {
  entries: ["Entries open", "#5B9BFF"], voting: ["Voting now", "#3DCC7E"], decided: ["Winners", GOLD],
};

export default function Prizes() {
  const { isAuthenticated } = useStore();
  const [d, setD] = useState<PrizesData | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(() => api.prizes.list().then(setD).catch((e) => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);

  return (
    <div>
      <PageHero photo={3} eyebrow="Bazzy · City Prizes" title="Your city anoints its own"
                lede={`When a city passes ${(d?.unlock_streams ?? 100000).toLocaleString()} streams, it unlocks its prize: one artist and one filmmaker from that city win $${(d?.prize_usd ?? 1000).toLocaleString()} each, picked by the people who live there. Voting is free.`} />
      <div className="max-w-5xl mx-auto px-4 md:px-8 space-y-8 pb-16">
        {err && <p className="text-sm text-[#FF8C8C]">{err}</p>}
        {!d ? <p className="text-[#7A7F96]">Loading…</p> : (
          <>
            {d.rounds.length === 0 && (
              <div className="rounded-2xl border border-white/10 bg-[#111118] p-6 text-[#B9BDD0]">
                No city has unlocked its prize yet this year. Here's the race: stream your city's artists to get there first.
              </div>
            )}
            {d.rounds.map((r) => <Round key={r.id} r={r} staff={d.staff} signedIn={isAuthenticated} onChange={load} />)}
            {d.race.length > 0 && (
              <section className="rounded-2xl border border-[#F5C842]/25 bg-gradient-to-br from-[#1A1508] to-[#0B0D14] p-5 md:p-6">
                <h2 className="font-black text-[#F5C842] mb-1">🏁 The race to {d.unlock_streams.toLocaleString()} streams · {d.year}</h2>
                <p className="text-xs text-[#B9BDD0] mb-4">Every play on Bazzy Music counts for the city it's played in.{d.you.city ? ` You're in ${d.you.city}.` : ""}</p>
                <div className="space-y-2">
                  {d.race.map((c) => (
                    <div key={`${c.city}|${c.country}`} className="flex items-center gap-3 text-sm">
                      <span className="w-36 truncate">{c.city}<span className="text-[#7A7F96]"> {c.country}</span></span>
                      <span className="flex-1 h-2 rounded-full bg-white/5 overflow-hidden">
                        <span className="block h-full bg-gradient-to-r from-[#B8860B] to-[#F5C842]" style={{ width: `${Math.min(100, (c.streams / d.unlock_streams) * 100)}%` }} />
                      </span>
                      <span className="w-40 text-right font-mono text-xs text-[#B9BDD0]">{c.streams.toLocaleString()} / {d.unlock_streams.toLocaleString()}</span>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Round({ r, staff, signedIn, onChange }: { r: PrizeRound; staff: boolean; signedIn: boolean; onChange: () => void }) {
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [presented, setPresented] = useState(r.presented_by ?? "");
  const act = async (f: () => Promise<unknown>) => { setBusy(true); setErr(""); try { await f(); onChange(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } };
  const [label, color] = STATUS[r.status];
  return (
    <section className="rounded-2xl border border-white/10 bg-[#111118] overflow-hidden">
      <div className="px-5 md:px-6 py-4 border-b border-white/5 flex flex-wrap items-center gap-3 bg-gradient-to-r from-[#1A1508] to-transparent">
        <h2 className="text-2xl font-black">🏆 {r.city}<span className="text-[#7A7F96] text-base font-semibold"> {r.country} · {r.year}</span></h2>
        <span className="text-[11px] font-bold px-2.5 py-1 rounded-full" style={{ color, background: `${color}22` }}>{label}</span>
        <span className="text-xs text-[#B9BDD0]">Unlocked at {r.streams.toLocaleString()} streams · ${r.prize_usd.toLocaleString()} each</span>
        {r.presented_by && <span className="ml-auto text-xs text-[#C9CEDF]">Presented by <b className="text-white">{r.presented_by}</b></span>}
      </div>
      <div className="p-5 md:p-6 space-y-5">
        {r.status === "voting" && (
          <p className="text-sm text-[#B9BDD0]">
            {r.here ? (signedIn ? `You're in ${r.city}: one vote for music, one for film.` : <><Link href={`/auth/login?redirect=/prizes`} className="underline text-white">Sign in</Link> to vote: you're in {r.city}.</>)
              : `Only people in ${r.city} can vote. Everyone can see who's in the running.`}
          </p>
        )}
        <div className="grid md:grid-cols-2 gap-5">
          {KINDS.map(([k, title, icon]) => (
            <div key={k}>
              <h3 className="font-bold mb-2">{icon} {title}</h3>
              {r.entries[k].length === 0 && <p className="text-sm text-[#7A7F96]">{r.status === "entries" ? "No entries yet." : "No entries."}</p>}
              <div className="space-y-2">
                {r.entries[k].map((e) => (
                  <Entry key={e.id} e={e} r={r} staff={staff} busy={busy} signedIn={signedIn}
                         onVote={() => act(() => api.prizes.vote(r.id, e.id))}
                         onReview={(s) => act(() => api.prizes.review(r.id, e.id, s))}
                         onPay={() => { if (confirm(`Pay ${e.name} $${r.prize_usd.toLocaleString()} to their Bazzy earnings?`)) act(() => api.prizes.pay(r.id, e.id)); }} />
                ))}
              </div>
            </div>
          ))}
        </div>
        {r.status === "entries" && <EnterForm r={r} signedIn={signedIn} onDone={onChange} />}
        {staff && (
          <div className="rounded-xl border border-[#F5C842]/30 bg-black/20 p-4 flex flex-wrap items-center gap-2 text-sm">
            <span className="text-xs font-bold text-[#F5C842] mr-1">Bazzy team</span>
            <input value={presented} onChange={(e) => setPresented(e.target.value)} placeholder="Presented by (a sponsor)"
                   className="rounded-full bg-[#07070A] border border-white/10 px-3 py-1.5 text-xs w-56" />
            <button disabled={busy} onClick={() => act(() => api.prizes.run(r.id, { presented_by: presented }))} className="text-xs px-3 py-1.5 rounded-full border border-white/20">Save</button>
            {r.status === "entries" && <button disabled={busy} onClick={() => act(() => api.prizes.run(r.id, { status: "voting" }))} className="text-xs px-3 py-1.5 rounded-full font-bold text-black bg-[#3DCC7E]">Open the vote</button>}
            {r.status === "voting" && <button disabled={busy} onClick={() => { if (confirm("Close the vote? The most votes win.")) act(() => api.prizes.run(r.id, { status: "decided" })); }} className="text-xs px-3 py-1.5 rounded-full font-bold text-black bg-[#F5C842]">Close the vote & name the winners</button>}
          </div>
        )}
        {err && <p className="text-sm text-[#FF8C8C]">{err}</p>}
      </div>
    </section>
  );
}

function Entry({ e, r, staff, busy, signedIn, onVote, onReview, onPay }: { e: PrizeEntry; r: PrizeRound; staff: boolean; busy: boolean; signedIn: boolean;
  onVote: () => void; onReview: (s: "approved" | "declined") => void; onPay: () => void }) {
  const voted = r.my_votes[e.kind];
  return (
    <div className={`rounded-xl border px-4 py-3 ${e.winner ? "border-[#F5C842] bg-[#F5C842]/10 shadow-[0_0_24px_rgba(245,200,66,.25)]" : voted === e.id ? "border-[#3DCC7E]/60 bg-[#3DCC7E]/5" : "border-white/10 bg-black/20"}`}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="font-bold">{e.winner && "🏆 "}{e.name}{e.status && e.status !== "approved" && <span className="ml-2 text-[10px] uppercase tracking-wider text-[#F5C842]">{e.status === "pending" ? "waiting for approval" : "not approved"}</span>}</div>
          <div className="text-sm text-[#C9CEDF]">{e.link ? <a href={e.link} target="_blank" rel="noopener" className="underline decoration-white/30 hover:decoration-white">{e.title}</a> : e.title}</div>
          {e.about && <p className="text-xs text-[#B9BDD0] mt-1">{e.about}</p>}
        </div>
        <div className="flex flex-col items-end gap-1.5 flex-shrink-0">
          {e.votes != null && <span className="font-mono text-sm" style={{ color: e.winner ? GOLD : "#B9BDD0" }}>{e.votes} vote{e.votes === 1 ? "" : "s"}</span>}
          {r.status === "voting" && r.here && signedIn && !e.mine && e.status !== "pending" && (
            voted === e.id ? <span className="text-xs font-bold text-[#3DCC7E]">✓ Your vote</span>
              : !voted && <button disabled={busy} onClick={onVote} className="text-xs px-3 py-1.5 rounded-full font-bold text-black" style={{ background: PINK }}>Vote</button>
          )}
          {staff && r.status !== "decided" && e.status !== "approved" && <button disabled={busy} onClick={() => onReview("approved")} className="text-[11px] px-2.5 py-1 rounded-full border border-[#3DCC7E]/50 text-[#3DCC7E]">Approve</button>}
          {staff && r.status !== "decided" && e.status !== "declined" && <button disabled={busy} onClick={() => onReview("declined")} className="text-[11px] px-2.5 py-1 rounded-full border border-white/15 text-[#B9BDD0]">Decline</button>}
          {staff && e.winner && (e.paid ? <span className="text-xs text-[#3DCC7E]">✓ Paid</span>
            : <button disabled={busy} onClick={onPay} className="text-xs px-3 py-1.5 rounded-full font-bold text-black bg-[#F5C842]">Pay ${r.prize_usd.toLocaleString()}</button>)}
        </div>
      </div>
    </div>
  );
}

function EnterForm({ r, signedIn, onDone }: { r: PrizeRound; signedIn: boolean; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ kind: "music" as PrizeKind, name: "", title: "", link: "", about: "", local: false });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const input = "w-full rounded-lg bg-[#07070A] border border-white/10 px-3 py-2 text-sm placeholder:text-[#7A7F96] focus:outline-none focus:border-[#E8629A]";
  if (!signedIn) return <p className="text-sm text-[#B9BDD0]">Artist or filmmaker from {r.city}? <Link href="/auth/login?redirect=/prizes" className="underline text-white">Sign in</Link> to enter.</p>;
  if (!open) return <button onClick={() => setOpen(true)} className="rounded-full px-4 py-2 text-sm font-bold text-black" style={{ background: GOLD }}>Enter {r.city}&apos;s prize</button>;
  async function send() {
    setBusy(true); setErr("");
    try { await api.prizes.enter(r.id, f); setOpen(false); onDone(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }
  return (
    <div className="rounded-xl border border-[#F5C842]/30 bg-black/20 p-4 space-y-3">
      <div className="flex gap-4 text-sm">
        {KINDS.map(([k, t, i]) => <label key={k} className="flex items-center gap-2"><input type="radio" checked={f.kind === k} onChange={() => setF({ ...f, kind: k })} /> {i} {t}</label>)}
      </div>
      <div className="grid md:grid-cols-2 gap-3">
        <input className={input} placeholder={f.kind === "music" ? "Artist name" : "Filmmaker name"} value={f.name} maxLength={120} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <input className={input} placeholder={f.kind === "music" ? "The song to judge you by" : "The film to judge you by"} value={f.title} maxLength={200} onChange={(e) => setF({ ...f, title: e.target.value })} />
        <input className={input} placeholder="Link (Bazzy Music, Bazzy TV, or anywhere)" value={f.link} onChange={(e) => setF({ ...f, link: e.target.value })} />
        <input className={input} placeholder="A line about you (optional)" value={f.about} maxLength={600} onChange={(e) => setF({ ...f, about: e.target.value })} />
      </div>
      <label className="flex items-center gap-2 text-sm text-[#C9CEDF]"><input type="checkbox" checked={f.local} onChange={(e) => setF({ ...f, local: e.target.checked })} /> I&apos;m based in {r.city}</label>
      <p className="text-[11px] text-[#7A7F96]">The Bazzy team checks each entry before the vote opens. One music and one film entry per person.</p>
      {err && <p className="text-sm text-[#FF8C8C]">{err}</p>}
      <div className="flex gap-2">
        <button disabled={busy || !f.name.trim() || !f.title.trim() || !f.local} onClick={send} className="rounded-full px-4 py-2 text-sm font-bold text-black disabled:opacity-40" style={{ background: GOLD }}>{busy ? "Sending…" : "Enter"}</button>
        <button onClick={() => setOpen(false)} className="rounded-full px-4 py-2 text-sm border border-white/20 text-[#B9BDD0]">Cancel</button>
      </div>
    </div>
  );
}
