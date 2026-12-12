"use client";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { api, Conversation, InboxItem } from "@/lib/api";
import { FanMessageActions } from "@/components/music/FanMessageActions";
import { useStore } from "@/store/useStore";

const BLUE = "#5B9BFF";

function when(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso), now = new Date();
  return d.toDateString() === now.toDateString()
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString([], { month: "short", day: "numeric" });
}

function Avatar({ name }: { name: string }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  return <div className="w-10 h-10 rounded-full grid place-items-center text-sm font-bold bg-[#5B9BFF]/20 text-[#8DB8FF] flex-shrink-0">{initials || "?"}</div>;
}

function KindTag({ kind }: { kind: string }) {
  if (kind === "sync") return <span className="text-[9px] uppercase tracking-wider font-bold px-1.5 py-0.5 rounded bg-[#F5C842]/15 text-[#F5C842]">Sync</span>;
  if (kind === "vip") return <span className="text-[9px] uppercase tracking-wider font-bold px-1.5 py-0.5 rounded bg-[#F5C842] text-black">VIP</span>;
  if (kind === "fans") return <span className="text-[9px] uppercase tracking-wider font-bold px-1.5 py-0.5 rounded bg-[#E8629A]/15 text-[#E8629A]">From the artist</span>;
  return null;
}

/** Message text with its Bazzy links tappable (sync requests, "Come to my city", presales). */
function Linked({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/[^\s]+)/g);
  return <>{parts.map((p, i) => {
    if (!/^https?:\/\//.test(p)) return <span key={i}>{p}</span>;
    let href = p;
    try { const u = new URL(p); if (u.hostname.startsWith("music.") || u.hostname === location.hostname) href = u.pathname + u.search; } catch {}
    const label = href.startsWith("/sync/") ? "Open the sync request →" : href.startsWith("/tour/") ? "Come to my city →" : href.startsWith("/presale/") ? "See the presale →" : href.startsWith("/pass/") ? "🎟 Show my backstage pass →" : href.startsWith("/a/") ? "Open their page →" : p;
    return <a key={i} href={href} className="underline font-semibold break-all">{label}</a>;
  })}</>;
}

function HireTag() {
  return <span className="text-[9px] uppercase tracking-wider font-bold px-1.5 py-0.5 rounded bg-[#F5C842]/15 text-[#F5C842]">Work inquiry</span>;
}

/** Bazzy messages, like a LinkedIn inbox: conversations on the left, the open one on the right. */
function Messages() {
  const router = useRouter();
  const params = useSearchParams();
  const open = params.get("with");
  const { hydrated, isAuthenticated } = useStore();
  const [list, setList] = useState<InboxItem[] | null>(null);
  const [tab, setTab] = useState<"all" | "vip">("all");
  const [convo, setConvo] = useState<Conversation | null>(null);
  const [text, setText] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);

  const loadList = useCallback(() => api.music.inbox().then(setList).catch(() => setList([])), []);
  const loadConvo = useCallback((id: string) => api.music.conversation(id).then((c) => { setConvo(c); loadList(); window.dispatchEvent(new Event("bazzy-unread")); }).catch((e) => setErr(e.message)), [loadList]);

  useEffect(() => {
    if (!hydrated) return;
    if (!isAuthenticated) { router.push("/auth/login?redirect=/messages"); return; }
    loadList();
  }, [hydrated, isAuthenticated, loadList]);

  useEffect(() => {
    setConvo(null); setErr(""); setText("");
    if (open && isAuthenticated) loadConvo(open);
  }, [open, isAuthenticated, loadConvo]);

  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [convo?.messages.length]);

  async function send() {
    if (!open || !text.trim()) return;
    setBusy(true); setErr("");
    try {
      await api.music.sendInInbox(open, { text: text.trim() });
      setText("");
      await loadConvo(open);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  const first = convo?.messages.find((m) => m.subject);
  const canWrite = convo && (convo.can_reply || (convo.contact?.via !== "none" && convo.contact?.open));

  return (
    <div className="pt-24 pb-16 max-w-6xl mx-auto px-4 md:px-8">
      <div className="flex items-end justify-between mb-5">
        <div>
          <p className="text-xs uppercase tracking-[0.25em] text-[#5B9BFF] mb-2">Private · nobody sees your email</p>
          <h1 className="text-4xl md:text-5xl font-black tracking-tight">Messages</h1>
        </div>
        <Link href="/library#contact" className="text-xs text-[#A0A8C0] hover:text-white underline">Who can reach me</Link>
      </div>

      <div className="grid md:grid-cols-[340px_1fr] rounded-2xl border border-white/8 bg-[#12151E] overflow-hidden min-h-[60vh]">
        {/* Conversations */}
        <aside className={`border-r border-white/8 ${open ? "hidden md:block" : ""}`}>
          {list && list.some((c) => c.vip) && (
            <div className="flex gap-1 p-2 border-b border-white/8" role="tablist">
              {(["all", "vip"] as const).map((t) => (
                <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
                        className={`flex-1 text-xs py-1.5 rounded-full ${tab === t ? "bg-white/10 text-white font-semibold" : "text-[#A0A8C0]"}`}>
                  {t === "all" ? "All" : `★ VIP (${list.filter((c) => c.vip).length})`}
                </button>
              ))}
            </div>
          )}
          {list === null && <div className="p-6 text-sm text-[#5A607A]">Loading…</div>}
          {list && list.length === 0 && (
            <div className="p-6 text-sm text-[#A0A8C0]">
              No messages yet. Names in <span style={{ color: BLUE }}>blue</span> in a song&apos;s Credits are people on Bazzy: tap one to message them or ask to hire them.
            </div>
          )}
          <ul>
            {(list ?? []).filter((c) => tab === "all" || c.vip).map((c) => {
              const active = c.with.member_id === open;
              return (
                <li key={c.with.member_id}>
                  <Link href={`/messages?with=${c.with.member_id}`}
                        className={`flex gap-3 px-4 py-3 border-b border-white/5 ${active ? "bg-[#5B9BFF]/10" : "hover:bg-white/[0.03]"}`}>
                    <Avatar name={c.with.name} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className={`truncate text-sm ${c.unread ? "font-bold text-white" : "font-medium"}`}>{c.with.name}</span>
                        <span className="ml-auto text-[10px] text-[#5A607A] flex-shrink-0">{when(c.last.at)}</span>
                      </div>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        {c.hire && <HireTag />}
                        {c.vip && <span className="text-[9px] uppercase tracking-wider font-bold px-1.5 py-0.5 rounded bg-[#F5C842] text-black">VIP</span>}
                        {c.with.demo && <span className="text-[9px] uppercase tracking-wider text-[#5A607A]">demo</span>}
                      </div>
                      <div className={`text-xs truncate mt-0.5 ${c.unread ? "text-white" : "text-[#A0A8C0]"}`}>
                        {c.last.from_me && "You: "}{c.last.subject ? `${c.last.subject} · ` : ""}{c.last.text}
                      </div>
                    </div>
                    {c.unread > 0 && <span className="self-center w-2.5 h-2.5 rounded-full" style={{ background: BLUE }} aria-label={`${c.unread} unread`} />}
                  </Link>
                </li>
              );
            })}
          </ul>
        </aside>

        {/* Open conversation */}
        <section className={`flex flex-col ${open ? "" : "hidden md:flex"}`}>
          {!open && <div className="m-auto text-sm text-[#5A607A] p-8 text-center">Pick a conversation.</div>}
          {open && !convo && !err && <div className="m-auto text-sm text-[#5A607A]">Loading…</div>}
          {open && err && !convo && <div className="m-auto text-sm text-[#FF8C8C] p-8">{err}</div>}
          {convo && (
            <>
              <header className="flex items-center gap-3 px-5 py-4 border-b border-white/8">
                <Link href="/messages" className="md:hidden text-[#A0A8C0] pr-1" aria-label="Back to conversations">←</Link>
                <Avatar name={convo.with.name} />
                <div className="min-w-0">
                  <div className="font-semibold truncate">{convo.with.name}</div>
                  <div className="text-[11px] text-[#5A607A] truncate">
                    {first?.subject ?? "Conversation"}
                    {convo.with.artist_slug && <> · <Link href={`/a/${convo.with.artist_slug}`} className="underline hover:text-white">artist page</Link></>}
                  </div>
                </div>
              </header>
              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3 max-h-[55vh]">
                {convo.messages.map((m) => (
                  <div key={m.id} className={`flex ${m.from_me ? "justify-end" : "justify-start"}`}>
                    <div className={`max-w-[80%] rounded-2xl px-4 py-2.5 text-sm ${m.from_me ? "bg-[#5B9BFF] text-black rounded-br-md" : "bg-white/8 text-[#E8ECF7] rounded-bl-md"}`}>
                      {(m.kind === "hire" || m.subject || m.track_title) && !m.from_me && (
                        <div className="flex flex-wrap items-center gap-1.5 mb-1">
                          {m.kind === "hire" && <HireTag />}
                          <KindTag kind={m.kind} />
                          {m.subject && <span className="font-semibold">{m.subject}</span>}
                        </div>
                      )}
                      {m.from_me && m.subject && <div className="font-semibold mb-1">{m.kind === "hire" ? "Work inquiry · " : ""}{m.subject}</div>}
                      <div className="whitespace-pre-wrap"><Linked text={m.text} /></div>
                      {m.kind === "fans" && m.blast_id && !m.from_me && <FanMessageActions blastId={m.blast_id} />}
                      <div className={`text-[10px] mt-1 ${m.from_me ? "text-black/60" : "text-[#5A607A]"}`}>
                        {when(m.at)}{m.track_title ? ` · about “${m.track_title}”` : ""}
                      </div>
                    </div>
                  </div>
                ))}
                <div ref={end} />
              </div>
              <footer className="border-t border-white/8 p-4">
                {canWrite ? (
                  <form onSubmit={(e) => { e.preventDefault(); send(); }} className="flex gap-2 items-end">
                    <textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} rows={2}
                              onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send(); }}
                              placeholder={`Write to ${convo.with.name}…`} aria-label={`Write to ${convo.with.name}`}
                              className="flex-1 rounded-xl bg-[#0A0C14] border border-white/10 px-3 py-2 text-sm placeholder:text-[#5A607A] focus:outline-none focus:border-[#5B9BFF] resize-none" />
                    <button type="submit" disabled={!text.trim() || busy}
                            className="rounded-full font-bold px-5 py-2 text-sm text-black disabled:opacity-40" style={{ background: BLUE }}>
                      {busy ? "…" : "Send"}
                    </button>
                  </form>
                ) : (
                  <p className="text-xs text-[#A0A8C0]">
                    {convo.contact?.via === "none" ? `${convo.with.name} isn't taking messages right now.`
                      : convo.contact?.reason === "sent_today" ? `You've written to ${convo.with.name} today. When they reply, you can keep talking here.`
                      : convo.contact?.reason === "busy" ? `${convo.with.name} has had all the messages they take today. Try again tomorrow.`
                      : "You can't write here right now."}
                  </p>
                )}
                {err && <p className="text-xs text-[#FF8C8C] mt-2">{err}</p>}
              </footer>
            </>
          )}
        </section>
      </div>
      <p className="mt-3 text-[11px] text-[#5A607A]">Messages are also emailed with a private reply link. Each person can start one conversation with you a day, up to your daily limit; replies always get through.</p>
    </div>
  );
}

export default function MessagesPage() {
  return <Suspense fallback={<div className="h-[60vh] grid place-items-center text-[#5A607A]">Loading…</div>}><Messages /></Suspense>;
}
