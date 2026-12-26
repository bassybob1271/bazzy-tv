"use client";
import { useEffect, useRef, useState } from "react";
import { api, TextCampaign, TextPreview, TextsOverview } from "@/lib/api";
import { Btn, Card, inputCls } from "./ui";

const when = (s: string) => new Date(s).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const ppl = (n: number) => `${n.toLocaleString()} ${n === 1 ? "person" : "people"}`;
const STATUS = { sending: "Sending…", paused: "Paused", stopped: "Stopped", done: "Sent" } as const;

function tally(c: TextCampaign) {
  const n = (k: keyof TextCampaign["counts"]) => c.counts[k] ?? 0;
  const went = n("sent") + n("delivered") + n("unknown");
  return [`${went.toLocaleString()} sent`, n("delivered") && `${n("delivered").toLocaleString()} delivered`, n("failed") && `${n("failed").toLocaleString()} didn't arrive`,
    n("queued") + n("sending") && `${(n("queued") + n("sending")).toLocaleString()} ${c.status === "stopped" ? "not sent" : "to go"}`,
    n("skipped") && `${n("skipped").toLocaleString()} opted out first`].filter(Boolean).join(" · ");
}

/** Bazzy staff: write a text, check it, send it to everyone who agreed. */
export function TextsCard() {
  const [o, setO] = useState<TextsOverview | null>(null);
  const [message, setMessage] = useState("");
  const [p, setP] = useState<TextPreview | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const id = useRef<string | null>(null);        // one id per message, so a double tap can't send twice
  const load = () => api.texts.get().then(setO).catch(() => {});
  useEffect(() => { load(); }, []);
  const moving = o?.campaigns.some((c) => c.status === "sending");
  useEffect(() => { if (!moving) return; const t = setInterval(load, 4000); return () => clearInterval(t); }, [moving]);
  useEffect(() => {
    id.current = null; setP(null); setProblem("");
    if (!message.trim()) return;
    let old = false;
    const t = setTimeout(() => api.texts.preview(message).then((r) => { if (!old) setP(r); }).catch((e) => { if (!old) setProblem(e.message); }), 400);
    return () => { old = true; clearTimeout(t); };
  }, [message]);
  if (!o) return null;

  async function run(what: () => Promise<unknown>, done: string) {
    setBusy(true); setMsg("");
    try { await what(); setMsg(done); } catch (e: any) { setMsg(e.message); } finally { setBusy(false); load(); }
  }
  async function send() {
    if (!p || !confirm(`Text ${ppl(p.people)} now? It costs about $${p.cost_usd.toFixed(2)} and can't be taken back.\n\n${p.text}`)) return;
    id.current ??= crypto.randomUUID();
    const key = id.current;
    await run(async () => {
      try { await api.texts.send(key, message, p.people); setMessage(""); }
      catch (e) { api.texts.preview(message).then(setP).catch(() => {}); throw e; }      // the count may have moved
    }, "It's on its way.");
  }

  return (
    <Card title="Texts" sub="Goes only to people who ticked the texts box at bazzy.tv/list. Anyone who replies STOP comes off by themselves."
          right={<span className={`shrink-0 rounded-full px-3 py-1 text-xs font-bold ${o.on ? "bg-[#3DCC7E]/15 text-[#3DCC7E]" : "bg-white/10 text-[#D6D8E2]"}`}>{o.on ? "On" : "Off"}</span>}>
      {!o.on && <p className="mb-4 rounded-lg bg-white/5 px-3 py-2 text-sm text-[#D6D8E2]">Texts are off until Twilio approves Bazzy. You can write and preview one, but nothing can be sent.</p>}
      <p className="text-sm text-[#D6D8E2]"><b className="text-white">{o.people.toLocaleString()}</b> agreed to texts · {o.stopped.toLocaleString()} opted out</p>
      <label className="mt-4 block">
        <span className="mb-1 block text-xs font-semibold text-[#B9BDD0]">Your message</span>
        <textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={3} maxLength={1000} placeholder="New live show this Friday at 8pm ET. Watch: https://live.bazzy.tv" className={inputCls} />
      </label>
      {problem && <p role="alert" className="mt-2 text-sm text-[#FF8C8C]">{problem}</p>}
      {p && (
        <div className="mt-4" aria-live="polite">
          <p className="mb-1 text-xs font-semibold text-[#B9BDD0]">What they'll get</p>
          <p className="max-w-sm whitespace-pre-wrap break-words rounded-2xl rounded-bl-md bg-[#26262E] px-4 py-3 text-[15px] leading-snug">{p.text}</p>
          <p className="mt-2 text-xs text-[#B9BDD0]">{ppl(p.people)} · {p.parts === 1 ? "1 text each" : `counts as ${p.parts} texts each`} · about ${p.cost_usd.toFixed(2)}</p>
        </div>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Btn kind="ghost" onClick={() => run(() => api.texts.test(message), "Test sent to your phone.")} disabled={busy || !p || !o.on || !o.my_mobile}>Text it to me first</Btn>
        <Btn onClick={send} disabled={busy || !p || !p.people || !o.on || !o.open_now}>{p?.people ? `Send to ${ppl(p.people)}` : "Send"}</Btn>
        {msg && <span role="status" className="text-sm text-[#B9BDD0]">{msg}</span>}
      </div>
      <p className="mt-2 text-xs text-[#7A7F96]">Texts go out between 1pm and 8pm Eastern.{!o.my_mobile && " To test on your own phone, add your mobile to your Bazzy account."}</p>

      {o.campaigns.length > 0 && (
        <div className="mt-6">
          <h3 className="mb-2 text-sm font-bold">Sent before</h3>
          <ul className="divide-y divide-white/8">
            {o.campaigns.map((c) => (
              <li key={c.id} className="py-3">
                <p className="break-words text-sm">{c.body}</p>
                <p className="mt-1 text-xs text-[#B9BDD0]">{STATUS[c.status]} · {when(c.created_at)} · {tally(c)}</p>
                {c.note && <p className="mt-1 text-xs text-[#F5C46B]">{c.note}</p>}
                {(c.status === "sending" || c.status === "paused") && (
                  <div className="mt-2 flex gap-2">
                    {c.status === "paused" && <Btn kind="ghost" onClick={() => run(() => api.texts.resume(c.id), "Sending the rest.")} disabled={busy || !o.on || !o.open_now}>Resume</Btn>}
                    <Btn kind="danger" onClick={() => run(() => api.texts.stop(c.id), "Stopped. Texts already sent can't be taken back.")} disabled={busy}>Stop sending</Btn>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {o.replies.length > 0 && (
        <div className="mt-6">
          <h3 className="mb-2 text-sm font-bold">Replies</h3>
          <ul className="divide-y divide-white/8">
            {o.replies.map((r) => (
              <li key={r.id} className="flex items-start justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="break-words text-sm">{r.body || "(picture)"}</p>
                  <p className="mt-1 text-xs text-[#B9BDD0]">{r.mobile} · {when(r.at)}</p>
                </div>
                {r.stopped ? <span className="shrink-0 text-xs text-[#B9BDD0]">Opted out</span>
                  : <Btn kind="ghost" className="shrink-0" disabled={busy} onClick={() => confirm(`Stop all Bazzy texts to ${r.mobile}?`) && run(() => api.texts.optOut(r.mobile), "They won't get any more texts.")}>Opt out</Btn>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
