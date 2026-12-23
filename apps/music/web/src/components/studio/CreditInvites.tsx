"use client";
import { useCallback, useEffect, useState } from "react";
import { api, CreditInvitee } from "@/lib/api";
import { Btn, inputCls } from "./ui";

const FIRST = 4;
const keyOf = (p: CreditInvitee) => `${p.name.toLowerCase()}|${p.email ?? ""}`;

/** People credited on your released songs who aren't on Bazzy yet: send each one an invitation to claim it. */
export function CreditInvites({ onLinked }: { onLinked: () => void }) {
  const [people, setPeople] = useState<CreditInvitee[]>([]);
  const [emails, setEmails] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ key?: string; ok: boolean; text: string } | null>(null);
  const [all, setAll] = useState(false);
  const load = useCallback(() => api.music.creditInvites().then(setPeople).catch(() => setPeople([])), []);
  useEffect(() => { load(); }, [load]);

  async function send(p: CreditInvitee) {
    const key = keyOf(p), email = (p.email ?? emails[key] ?? "").trim();
    setBusy(key); setMsg(null);
    try {
      const r = await api.music.inviteCredit(p.name, email);
      setMsg({ ok: true, text: r.status === "linked" ? `${p.name} is already on Bazzy. Their name is a link now.` : `Invitation sent to ${p.name}.` });
      await load();
      if (r.status === "linked") onLinked();
    } catch (e: any) {
      setMsg({ key, ok: false, text: e.message });
    } finally {
      setBusy(null);
    }
  }

  if (!people.length && !msg) return null;
  const shown = all ? people : people.slice(0, FIRST);
  return (
    <section className="mb-6 rounded-2xl border border-white/10 bg-[#111118] p-5">
      <h2 className="font-black text-lg">Invite the people in your credits</h2>
      <p className="text-xs text-[#B9BDD0] mt-1 mb-3">
        They aren&apos;t on Bazzy yet. When they join, their name turns <span className="text-[#5B9BFF]">blue</span> on your songs and people can message or hire them.
        Each person gets one email from you, and only when you press send. Fans never see the address.
      </p>
      {msg && !msg.key && <p role="status" className="mb-2 text-sm font-semibold text-[#3DCC7E]">✓ {msg.text}</p>}
      <ul>
        {shown.map((p) => {
          const key = keyOf(p);
          return (
            <li key={key} className="py-3 border-t border-white/[0.07] flex flex-wrap items-center gap-x-4 gap-y-2">
              <div className="min-w-[11rem] flex-1">
                <div className="text-sm font-semibold">{p.name}</div>
                <div className="text-xs text-[#8A8FA6]">{p.songs.slice(0, 2).map((s) => `${s.role} on “${s.title}”`).join(", ")}{p.songs.length > 2 && ` and ${p.songs.length - 2} more`}</div>
              </div>
              {p.invited_at ? (
                <span className="text-xs text-[#8A8FA6]">Invited {new Date(p.invited_at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>
              ) : (
                <form onSubmit={(e) => { e.preventDefault(); send(p); }} className="flex gap-2 w-full sm:w-auto">
                  <input type="email" required readOnly={!!p.email} value={p.email ?? emails[key] ?? ""} aria-label={`Email for ${p.name}`} placeholder="Their email"
                         onChange={(e) => setEmails({ ...emails, [key]: e.target.value })} className={`${inputCls} sm:w-60 ${p.email ? "opacity-70" : ""}`} />
                  <Btn type="submit" disabled={busy !== null} className="whitespace-nowrap">{busy === key ? "Sending…" : "Send invite"}</Btn>
                </form>
              )}
              {msg?.key === key && <p role="alert" className="w-full text-xs text-[#FF8C8C]">{msg.text}</p>}
            </li>
          );
        })}
      </ul>
      {people.length > FIRST && <button onClick={() => setAll(!all)} className="mt-2 text-sm font-semibold text-[#D6D8E2] hover:text-white">{all ? "Show fewer" : `Show all ${people.length}`}</button>}
    </section>
  );
}
