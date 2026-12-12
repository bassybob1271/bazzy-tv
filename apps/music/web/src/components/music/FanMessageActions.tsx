"use client";
import { useEffect, useState } from "react";
import { api, FanMessageMine } from "@/lib/api";

/** Under an artist's message to their listeners: one-tap reactions and, when the artist asked, one short reply.
 *  Messages to all listeners are one-way, like a broadcast channel. */
export function FanMessageActions({ blastId }: { blastId: string }) {
  const [m, setM] = useState<FanMessageMine | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { api.fans.mine(blastId).then(setM).catch(() => setM(null)); }, [blastId]);
  if (!m) return null;

  async function react(e: string) {
    try { const r = await api.fans.react(blastId, e); setM((x) => x && { ...x, my_reaction: r.my_reaction }); } catch (x: any) { setErr(x.message); }
  }
  async function reply() {
    setBusy(true);
    setErr("");
    try { const r = await api.fans.reply(blastId, text.trim()); setM((x) => x && { ...x, my_reply: r.my_reply }); setText(""); }
    catch (x: any) { setErr(x.message); } finally { setBusy(false); }
  }

  return (
    <div className="mt-3 pt-3 border-t border-white/10 space-y-2">
      <div className="flex items-center gap-1.5">
        {m.reactions.map((e) => (
          <button key={e} onClick={() => react(e)} aria-pressed={m.my_reaction === e}
                  className={`text-lg w-10 h-9 rounded-full border transition-colors ${m.my_reaction === e ? "border-[#E8629A] bg-[#E8629A]/20" : "border-white/10 hover:border-white/30"}`}>
            {e}
          </button>
        ))}
        {!m.allow_replies && <span className="ml-2 text-[10px] text-[#5A607A]">Sent to all listeners · react to answer</span>}
      </div>
      {m.allow_replies && (m.my_reply ? (
        <p className="text-xs text-[#A0A8C0]">You replied: <span className="text-white">“{m.my_reply}”</span></p>
      ) : (
        <div className="flex gap-2">
          <input value={text} onChange={(e) => setText(e.target.value)} maxLength={m.reply_max} placeholder="One reply to the artist…"
                 className="flex-1 min-w-0 rounded-full bg-[#0A0C14] border border-white/10 px-3 py-1.5 text-sm placeholder:text-[#5A607A] focus:outline-none focus:border-[#E8629A]" />
          <button onClick={reply} disabled={busy || !text.trim()} className="rounded-full px-3 py-1.5 text-xs font-bold bg-[#E8629A] text-black disabled:opacity-40">Send</button>
        </div>
      ))}
      {err && <p className="text-xs text-[#FF8C8C]">{err}</p>}
    </div>
  );
}
