"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { api, CreditLine, MemberContact } from "@/lib/api";
import { useStore } from "@/store/useStore";

/**
 * A credited person who's on Bazzy: their name is a link. It opens a small card to reach them the way
 * they chose: a message through Bazzy (their email stays private), their email, or not at all.
 */
export function CreditContact({ credit, trackId, trackTitle }: { credit: CreditLine; trackId: string; trackTitle: string }) {
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<MemberContact | null>(null);
  const [err, setErr] = useState("");
  const [text, setText] = useState("");
  const [kind, setKind] = useState<"message" | "hire">("message");
  const [subject, setSubject] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const { isAuthenticated, userId } = useStore();
  const box = useRef<HTMLSpanElement>(null);
  const [right, setRight] = useState(false); // open toward the left when the card would run off the screen

  useEffect(() => {
    if (!open || info || !credit.member_id) return;
    api.music.memberContact(credit.member_id).then(setInfo).catch((e) => setErr(e.message));
  }, [open, info, credit.member_id]);

  // Close on a click outside or Escape
  useEffect(() => {
    if (!open) return;
    const click = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", click);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", click); document.removeEventListener("keydown", key); };
  }, [open]);

  async function send() {
    if (!credit.member_id || !text.trim()) return;
    setState("sending");
    setErr("");
    try {
      await api.music.messageMember(credit.member_id, text.trim(), trackId, kind, subject.trim());
      setState("sent");
      setText("");
    } catch (e: any) {
      setErr(e.message);
      setState("idle");
    }
  }

  const itsMe = !!userId && userId === credit.member_id;
  const back = typeof window !== "undefined" ? window.location.pathname : "/";

  return (
    <span ref={box} className="relative inline-block">
      <button
        onClick={() => {
          const x = box.current?.getBoundingClientRect().left ?? 0;
          setRight(x + 300 > window.innerWidth && x > 200);
          setOpen(!open);
        }}
        aria-expanded={open}
        title={`${credit.name} is on Bazzy. Get in touch.`}
        className="font-medium text-[#5B9BFF] underline decoration-[#5B9BFF]/40 decoration-1 underline-offset-[5px] hover:text-[#8DB8FF] hover:decoration-[#8DB8FF]"
      >
        {credit.name}
      </button>
      {open && (
        <span role="dialog" aria-label={`Contact ${credit.name}`}
              className={`absolute z-30 ${right ? "right-0" : "left-0"} top-full mt-2 w-72 block rounded-xl border border-white/12 bg-[#0D0F18] shadow-2xl shadow-black/60 p-4 text-left text-sm font-normal`}>
          <span className="flex items-center justify-between mb-2">
            <span className="font-semibold">{credit.name}</span>
            <span className="text-[10px] uppercase tracking-wider text-[#5B9BFF]">On Bazzy</span>
          </span>
          <span className="block text-xs text-[#7A7F96] mb-3">{credit.role} on “{trackTitle}”</span>

          {!info && !err && <span className="block text-xs text-[#B9BDD0]">Loading…</span>}
          {err && <span className="block text-xs text-[#FF8C8C] mb-2">{err}</span>}

          {info && itsMe && <span className="block text-xs text-[#B9BDD0]">That&apos;s you. Change how people reach you in <Link href="/library#contact" className="underline">My music</Link>.</span>}

          {info && !itsMe && info.via === "none" && (
            <span className="block text-xs text-[#B9BDD0]">{info.name} isn&apos;t taking messages right now.</span>
          )}

          {info && !itsMe && info.via === "email" && info.email && (
            <a href={`mailto:${info.email}?subject=${encodeURIComponent(`About “${trackTitle}”`)}`}
               className="block text-center rounded-full bg-[#E8629A] text-black font-bold text-sm py-2 mb-2 hover:bg-[#F27DB0]">
              Email {info.email}
            </a>
          )}

          {info && !itsMe && info.via !== "none" && !info.open && state !== "sent" && (
            <span className="block text-xs text-[#B9BDD0]">
              {info.reason === "sent_today"
                ? <>You&apos;ve written to {info.name} today. If they reply, you can keep talking from the email.</>
                : <>{info.name} has had all the messages they take today. Try again tomorrow.</>}
            </span>
          )}

          {info && !itsMe && info.via !== "none" && (info.open || state === "sent") && (
            state === "sent" ? (
              <span className="block text-xs text-[#3DCC7E]">Sent. {info.name}&apos;s reply will be in your <Link href="/messages" className="underline">Messages</Link> and your email. Neither of you sees the other&apos;s address.</span>
            ) : !isAuthenticated ? (
              <Link href={`/auth/login?redirect=${encodeURIComponent(back)}`}
                    className="block text-center rounded-full border border-white/20 text-sm py-2 hover:border-white/40">
                Sign in to message {info.name}
              </Link>
            ) : (
              <span className="block">
                <span className="flex gap-1 mb-2" role="radiogroup" aria-label="Kind of message">
                  {([["message", "Message"], ["hire", "Hire / book"]] as const).map(([k, l]) => (
                    <button key={k} role="radio" aria-checked={kind === k} onClick={() => setKind(k)}
                            className={`flex-1 rounded-full text-xs py-1 border ${kind === k ? "border-[#5B9BFF] bg-[#5B9BFF]/15 text-white" : "border-white/15 text-[#B9BDD0]"}`}>{l}</button>
                  ))}
                </span>
                <input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={150}
                       placeholder={kind === "hire" ? "What's the gig? e.g. Session trumpet, April" : "Subject (optional)"} aria-label="Subject"
                       className="w-full mb-2 rounded-lg bg-[#07070A] border border-white/10 px-3 py-1.5 text-sm placeholder:text-[#7A7F96] focus:outline-none focus:border-[#5B9BFF]" />
                <textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} rows={3}
                          placeholder={kind === "hire" ? `Dates, budget, what you need from ${info.name}…` : `Message ${info.name} on Bazzy…`} aria-label={`Message ${info.name}`}
                          className="w-full rounded-lg bg-[#07070A] border border-white/10 px-3 py-2 text-sm placeholder:text-[#7A7F96] focus:outline-none focus:border-[#E8629A]" />
                <span className="flex items-center justify-between mt-2">
                  <span className="text-[10px] text-[#7A7F96]">Private both ways · one message a day</span>
                  <button onClick={send} disabled={!text.trim() || state === "sending"}
                          className="rounded-full px-4 py-1.5 text-sm font-bold disabled:opacity-40 bg-[#5B9BFF] text-black hover:bg-[#8DB8FF]">
                    {state === "sending" ? "Sending…" : "Send"}
                  </button>
                </span>
              </span>
            )
          )}

          {info?.artist_slug && !itsMe && (
            <Link href={`/a/${info.artist_slug}`} className="block mt-3 text-xs text-[#B9BDD0] hover:text-white">See their artist page →</Link>
          )}
        </span>
      )}
    </span>
  );
}
