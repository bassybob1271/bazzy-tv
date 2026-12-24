"use client";
import { useCallback, useEffect, useState } from "react";
import { api, TextsStatus } from "@/lib/api";
import { plainText, textFit } from "@/lib/texts";
import { Btn, Card, inputCls } from "./ui";

/** Bazzy staff: news texts to people who ticked the box. The server adds the name and STOP line, and keeps to
 *  two a month and 10am to 8pm where each person is. */
export function TextsCard() {
  const [s, setS] = useState<TextsStatus | null>(null);
  const [t, setT] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const load = useCallback(() => { api.texts.status().then(setS).catch(() => {}); }, []);
  useEffect(load, [load]);
  if (!s) return null;

  const full = `Bazzy: ${plainText(t) || "…"} Reply STOP to opt out`;
  const { plain, left, segments } = textFit(full);
  const cost = s.audience * segments * s.segment_usd;
  const people = `${s.audience.toLocaleString()} ${s.audience === 1 ? "person" : "people"}`;
  const ready = s.on && plainText(t).length >= 2 && !busy;

  async function run(f: () => Promise<string>) {
    setBusy(true); setMsg("");
    try { setMsg(await f()); load(); } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }
  function send() {
    if (!confirm(`Text ${people}? About $${cost.toFixed(2)}.\n\n${full}`)) return;
    run(async () => { const r = await api.texts.news(t); setT(""); return `On its way to ${r.queued.toLocaleString()}. Anyone it's too early or late for gets it when it's 10am where they are.`; });
  }

  return (
    <Card title="Texts" sub="Bazzy news, to people who ticked the box on the waitlist."
          right={<span className={`text-xs font-bold px-2 py-1 rounded whitespace-nowrap ${s.on ? "bg-[#3DCC7E]/15 text-[#3DCC7E]" : "bg-[#F5C842]/15 text-[#F5C842]"}`}>{s.on ? "On" : "Off"}</span>}>
      {!s.on && (
        <div className="mb-4 rounded-xl border border-white/10 bg-black/30 p-3 text-sm text-[#D6D8E2]">
          <p>Nothing is sent while this is off. Still needed on the server:</p>
          <ul className="mt-2 list-disc pl-5">
            {!s.setup.account && <li>Twilio account keys</li>}
            {!s.setup.service && <li>Messaging Service ID</li>}
            {!s.setup.codes && <li>Verify Service ID, for confirming mobiles</li>}
            <li>Campaign approval, then switch texts on</li>
          </ul>
        </div>
      )}
      <p className="text-sm text-[#D6D8E2] mb-3"><b className="text-white">{people}</b> can get a text now. Each person gets {s.a_month} a month at most.</p>
      <textarea rows={3} value={t} onChange={(e) => setT(e.target.value)} maxLength={400} aria-label="Your text" className={`${inputCls} resize-none`} placeholder="4K music videos are here. Watch at https://music.bazzy.tv/videos" />
      <p className="mt-1 text-xs text-[#B9BDD0]">
        {left >= 0 ? `${left} characters left` : `Counts as ${segments} texts each`}{!plain && ". Emojis cut a text to 70 characters."}{s.audience > 0 && ` · About $${cost.toFixed(2)} to send`}
      </p>
      <div className="mt-3 max-w-sm rounded-2xl rounded-bl-sm bg-[#26262F] px-4 py-3 text-sm break-words">{full}</div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Btn onClick={send} disabled={!ready || !s.audience}>{busy ? "Working…" : `Send to ${people}`}</Btn>
        <Btn kind="ghost" onClick={() => run(async () => { await api.texts.test(t); return "Test on its way to your mobile."; })} disabled={!ready || !s.my_mobile}>Text it to me first</Btn>
      </div>
      {s.on && !s.my_mobile && <p className="mt-2 text-xs text-[#B9BDD0]">To send yourself a test, confirm your mobile in My music.</p>}
      {msg && <p role="status" className="mt-3 text-sm text-[#D6D8E2]">{msg}</p>}
      {s.sent.length > 0 && (
        <ul className="mt-5 pt-2 border-t border-white/8 divide-y divide-white/5">
          {s.sent.map((b) => (
            <li key={b.id} className="py-3 text-sm">
              <p className="break-words">{b.body}</p>
              <p className="mt-1 text-xs text-[#B9BDD0]">
                {new Date(b.at).toLocaleString()} · {b.sent.toLocaleString()} of {b.total.toLocaleString()} sent, {b.delivered.toLocaleString()} delivered{b.failed > 0 && `, ${b.failed.toLocaleString()} failed`}
                {b.waiting > 0 && <> · {b.waiting.toLocaleString()} waiting <button onClick={() => run(async () => `Stopped ${(await api.texts.cancel(b.id)).cancelled} before they left.`)} className="ml-1 underline hover:text-white">Stop these</button></>}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
