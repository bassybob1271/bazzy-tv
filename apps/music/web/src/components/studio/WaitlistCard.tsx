"use client";
import { useEffect, useState } from "react";
import { api, WaitlistStats } from "@/lib/api";
import { Btn, Card, inputCls } from "./ui";

/** Bazzy staff: who's waiting, and invites to the next in line. */
export function WaitlistCard() {
  const [s, setS] = useState<WaitlistStats | null>(null);
  const [n, setN] = useState(25);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const load = () => api.waitlist.stats().then(setS).catch(() => {});
  useEffect(() => { load(); }, []);
  if (!s) return null;
  async function send() {
    const k = Math.min(n, s!.waiting);
    if (!confirm(`Email an invite to the next ${k} ${k === 1 ? "person" : "people"} on the waitlist?`)) return;
    setBusy(true); setMsg("");
    try { const r = await api.waitlist.send(n); setMsg(`Sent ${r.sent}.${r.failed ? ` ${r.failed} couldn't be sent and are still in line.` : ""}`); load(); }
    catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }
  async function download() {
    setMsg("");
    try {
      const url = URL.createObjectURL(await api.waitlist.csv());
      const a = document.createElement("a"); a.href = url; a.download = "bazzy-list.csv"; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e: any) { setMsg(e.message); }
  }
  return (
    <Card title="Waitlist" sub="People join at bazzy.tv/list. Add ?from=story (or bio, dm…) to a link to see where they came from.">
      <p className="text-sm text-[#D6D8E2]"><b className="text-white">{s.waiting.toLocaleString()}</b> waiting · {s.invited.toLocaleString()} invited · {s.joined.toLocaleString()} joined · {s.want_text.toLocaleString()} want a text</p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <input type="number" min={1} max={200} value={n} onChange={(e) => setN(Math.min(200, Math.max(1, Number(e.target.value) || 1)))} aria-label="How many invites" className={`${inputCls} !w-24 font-mono`} />
        <Btn onClick={send} disabled={busy || !s.waiting}>{busy ? "Sending…" : "Send invites"}</Btn>
        <Btn onClick={download} disabled={!s.total}>Download the list</Btn>
        {msg && <span role="status" className="text-sm text-[#B9BDD0]">{msg}</span>}
      </div>
    </Card>
  );
}
