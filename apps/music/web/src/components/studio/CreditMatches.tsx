"use client";
import { useCallback, useEffect, useState } from "react";
import { api, CreditMatch } from "@/lib/api";

const HIDE_KEY = "bm_hidden_credit_matches";

function hidden(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(HIDE_KEY) || "[]")); } catch { return new Set(); }
}

/**
 * People who've joined Bazzy with the same name as someone in your credits. Confirm it's them and their
 * name on the song becomes a link fans can use to reach them (Bazzy passes messages on; their email stays
 * private). Credits saved with an email link on their own as soon as that person signs up.
 */
export function CreditMatches({ onLinked }: { onLinked: () => void }) {
  const [matches, setMatches] = useState<CreditMatch[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [skip, setSkip] = useState<Set<string>>(new Set());

  const load = useCallback(() => { api.music.creditMatches().then(setMatches).catch(() => setMatches([])); }, []);
  useEffect(() => { setSkip(hidden()); load(); }, [load]);

  async function link(m: CreditMatch, memberId: string) {
    setBusy(m.name + memberId);
    try {
      for (const s of m.songs) await api.music.linkCreditMatch(s.track_id, m.name, memberId);
      load();
      onLinked();
    } catch (e: any) {
      alert(e.message);
    } finally {
      setBusy(null);
    }
  }

  function notThem(m: CreditMatch, memberId: string) {
    const next = new Set(skip).add(`${m.name.toLowerCase()}|${memberId}`);
    setSkip(next);
    try { localStorage.setItem(HIDE_KEY, JSON.stringify(Array.from(next))); } catch {}
  }

  const shown = matches
    .map((m) => ({ ...m, candidates: m.candidates.filter((c) => !skip.has(`${m.name.toLowerCase()}|${c.member_id}`)) }))
    .filter((m) => m.candidates.length);
  if (!shown.length) return null;

  return (
    <section className="mb-6 rounded-2xl border border-[#E8629A]/40 bg-gradient-to-br from-[#E8629A]/10 to-transparent p-5">
      <h2 className="font-black text-lg">People from your credits are on Bazzy</h2>
      <p className="text-xs text-[#A0A8C0] mt-1 mb-4">
        Is it them? Link them and their name on your songs becomes a way for fans to reach them. Bazzy passes the message on; their email stays private.
      </p>
      <ul className="space-y-3">
        {shown.map((m) => (
          <li key={m.name} className="rounded-xl border border-white/10 bg-black/30 p-3">
            <div className="text-sm">
              <span className="font-semibold">{m.name}</span>
              <span className="text-[#5A607A]"> · {m.songs.map((s) => `${s.role} on “${s.title}”`).join(", ")}</span>
            </div>
            <div className="mt-2 flex flex-col gap-2">
              {m.candidates.map((c) => (
                <div key={c.member_id} className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-[#C9CEDD] flex-1 min-w-[10rem]">
                    <span className="inline-block w-1.5 h-1.5 rounded-full bg-[#E8629A] align-middle mr-1.5" aria-hidden />
                    {c.name} on Bazzy
                    {c.artist_slug && <> · <a href={`/a/${c.artist_slug}`} target="_blank" rel="noreferrer" className="underline hover:text-white">artist page</a></>}
                  </span>
                  <button onClick={() => link(m, c.member_id)} disabled={busy !== null}
                          className="rounded-full bg-[#E8629A] text-black font-bold px-4 py-1.5 text-xs disabled:opacity-40 hover:bg-[#F27DB0]">
                    {busy === m.name + c.member_id ? "Linking…" : "That's them, link"}
                  </button>
                  <button onClick={() => notThem(m, c.member_id)} className="rounded-full border border-white/20 px-3 py-1.5 text-xs hover:border-white/40">
                    Not them
                  </button>
                </div>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
