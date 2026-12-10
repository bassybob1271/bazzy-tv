"use client";
import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { api, ReplyView } from "@/lib/api";
import { PageHero } from "@/components/music/Hero";

/** The link in a message email: read it and answer, with neither side's email showing. No sign-in needed. */
function Reply() {
  const t = useSearchParams().get("t") ?? "";
  const [v, setV] = useState<ReplyView | null>(null);
  const [err, setErr] = useState("");
  const [text, setText] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");

  useEffect(() => {
    if (!t) { setErr("This reply link isn't valid."); return; }
    api.music.replyView(t).then(setV).catch((e) => setErr(e.message));
  }, [t]);

  async function send() {
    if (!text.trim()) return;
    setState("sending"); setErr("");
    try { await api.music.reply(t, text.trim()); setState("sent"); } catch (e: any) { setErr(e.message); setState("idle"); }
  }

  return (
    <div>
      <PageHero photo={3} eyebrow="Private message" title={v ? `From ${v.from_name}` : "Message"}
        lede={v?.track_title ? <>About “{v.track_title}” on Bazzy Music</> : undefined} />
      <div className="max-w-2xl mx-auto px-4 md:px-8 pb-16">
        {err && <p className="text-[#FF8C8C] mb-4">{err}</p>}
        {!v && !err && <p className="text-[#5A607A]">Loading…</p>}
        {v && (
          <>
            <blockquote className="rounded-2xl border border-white/10 bg-[#12151E] p-5 whitespace-pre-wrap text-[#E8ECF7]">{v.text}</blockquote>
            {state === "sent" ? (
              <div className="mt-6 rounded-2xl border border-[#3DCC7E]/40 bg-[#3DCC7E]/10 p-5 text-sm">
                Sent to {v.from_name}. Their reply will come to your email the same way.
                <div className="mt-3"><Link href="/" className="underline">Go to Bazzy Music</Link></div>
              </div>
            ) : (
              <div className="mt-6">
                <textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} rows={5} aria-label={`Reply to ${v.from_name}`}
                          placeholder={`Reply to ${v.from_name}…`}
                          className="w-full rounded-xl bg-[#0A0C14] border border-white/10 px-4 py-3 text-sm placeholder:text-[#5A607A] focus:outline-none focus:border-[#E8629A]" />
                <div className="mt-3 flex items-center justify-between gap-4">
                  <span className="text-[11px] text-[#5A607A]">Bazzy passes it on. Neither of you sees the other&apos;s email.</span>
                  <button onClick={send} disabled={!text.trim() || state === "sending"}
                          className="rounded-full bg-[#E8629A] text-black font-bold px-6 py-2 disabled:opacity-40 hover:bg-[#F27DB0]">
                    {state === "sending" ? "Sending…" : "Send reply"}
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export default function ReplyPage() {
  return <Suspense fallback={<div className="h-[60vh] grid place-items-center text-[#5A607A]">Loading…</div>}><Reply /></Suspense>;
}
