"use client";
import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { api, Meeting } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { copyText, shareLink } from "@/lib/share";
import { googleCalendarUrl, icsUrl } from "@/lib/calendar";
import { shareMeeting } from "@/lib/invite";
import { SchedulePicker } from "@/components/meeting/SchedulePicker";
import { EditMeeting } from "@/components/meeting/EditMeeting";
import { Pricing } from "@/components/Pricing";

/** Pull a meeting code out of whatever was pasted: a code or a full chat.bazzy.tv/m/… link. */
function toCode(input: string) {
  const s = input.trim();
  const m = s.match(/\/m\/([a-z0-9-]+)/i);
  return (m ? m[1] : s).toLowerCase().replace(/[^a-z0-9-]/g, "");
}

function when(m: Meeting) {
  if (!m.starts_at) return "Instant meeting";
  return new Date(m.starts_at).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function CopyButton({ text, label = "Copy link", id, meeting }: { text: string; label?: string; id?: boolean; meeting?: Meeting }) {
  const [done, setDone] = useState(false);
  return (
    <button
      onClick={async () => { if ((await (id ? copyText(text, "Meeting ID:") : meeting ? shareMeeting(meeting) : shareLink(text))) === "copied") { setDone(true); setTimeout(() => setDone(false), 1600); } }}
      className="text-xs px-3 py-1.5 rounded-full border border-white/15 text-[#A0A8C0] hover:text-white hover:border-white/35 transition-colors whitespace-nowrap"
    >
      {done ? "Copied ✓" : label}
    </button>
  );
}

function CalendarButtons({ m }: { m: Meeting }) {
  const g = googleCalendarUrl(m);
  if (!g) return null;
  const cls = "text-xs px-3 py-1.5 rounded-full border border-[#F5C842]/40 text-[#F5C842] hover:bg-[#F5C842]/10 whitespace-nowrap";
  return (
    <>
      <a href={g} target="_blank" rel="noopener noreferrer" className={cls}>+ Google Calendar</a>
      <a href={icsUrl(m) ?? "#"} className={cls} title="Apple Calendar, Outlook and others">+ Apple / Outlook</a>
    </>
  );
}

function Home() {
  const router = useRouter();
  const params = useSearchParams();
  const { hydrated, isAuthenticated } = useStore();
  const [code, setCode] = useState("");
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [mine, setMine] = useState<Meeting[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showSchedule, setShowSchedule] = useState(false);
  const [sTitle, setSTitle] = useState("");
  const [sAt, setSAt] = useState<Date | null>(null);
  const [sGuests, setSGuests] = useState(true);
  const [created, setCreated] = useState<Meeting | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const autoStarted = useRef(false);

  useEffect(() => { api.chat.config().then((c) => setEnabled(c.enabled)).catch(() => setEnabled(false)); }, []);
  useEffect(() => {
    if (hydrated && isAuthenticated) api.chat.mine().then(setMine).catch(() => {});
  }, [hydrated, isAuthenticated]);

  const needSignIn = (to: string) => router.push(`/auth/login?redirect=${encodeURIComponent(to)}`);

  async function startNow() {
    if (!isAuthenticated) return needSignIn("/?new=1");
    setBusy(true); setError("");
    try {
      const m = await api.chat.create({});
      router.push(`/m/${m.code}`);
    } catch (e: any) {
      setError(e.message ?? "Couldn't start a meeting");
      setBusy(false);
    }
  }

  async function schedule(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      if (!sAt) { setError("Pick a day and a time for the meeting."); setBusy(false); return; }
      const m = await api.chat.create({ title: sTitle, starts_at: sAt.toISOString(), guests_allowed: sGuests });
      setCreated(m);
      setMine((x) => [m, ...x].sort((a, b) => (a.starts_at ?? "").localeCompare(b.starts_at ?? "")));
      setSTitle(""); setSAt(null);
    } catch (e: any) {
      setError(e.message ?? "Couldn't schedule the meeting");
    } finally {
      setBusy(false);
    }
  }

  // Header links: /?new=1 starts a meeting at once, /?schedule=1 opens the scheduler
  useEffect(() => {
    if (!hydrated) return;
    if (params.get("schedule")) {
      if (!isAuthenticated) return needSignIn("/?schedule=1");
      setShowSchedule(true);
      router.replace("/");
    } else if (params.get("new") && !autoStarted.current) {
      autoStarted.current = true;
      router.replace("/");
      startNow();
    }
  }, [hydrated, params]);

  const join = (e: React.FormEvent) => {
    e.preventDefault();
    const c = toCode(code);
    if (c) router.push(`/m/${c}`);
  };

  return (
    <div className="fade-up">
      {/* Hero */}
      <section className="relative overflow-hidden">
        <div aria-hidden className="absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_20%_10%,rgba(245,200,66,.16),transparent_55%),radial-gradient(ellipse_at_90%_60%,rgba(245,200,66,.07),transparent_50%)]" />
        <div className="max-w-[1200px] mx-auto px-5 md:px-8 pt-16 md:pt-24 pb-14 grid lg:grid-cols-[1.15fr_1fr] gap-12 items-center">
          <div>
            <p className="inline-flex items-center gap-2 text-sm font-semibold text-[#A0A8C0] mb-5">
              <span className="w-2 h-2 rounded-full bg-[#F5C842] shadow-[0_0_0_4px_rgba(245,200,66,.18)]" />
              Bazzy Chat · on the Bazzy TV platform
            </p>
            <h1 className="text-5xl md:text-7xl font-black leading-[.95] tracking-tight mb-6">
              Meet face to face.<br /><span className="text-[#F5C842]">Sound like the studio.</span>
            </h1>
            <p className="text-lg text-[#C9CDDB] max-w-xl mb-8">
              Video meetings for bands, crews and clients. One link, nothing to download, and music mode for
              playing instruments without the call chopping them up. Same Bazzy account and wallet as films, live shows and BazzyBox.
            </p>

            <div className="flex flex-col sm:flex-row gap-3 max-w-xl">
              <button
                onClick={startNow}
                disabled={busy || enabled === false}
                className="h-12 px-6 rounded-full bg-[#F5C842] text-black font-bold hover:bg-[#FFD966] transition-colors disabled:opacity-50 whitespace-nowrap"
              >
                {busy ? "Starting…" : "▶ New meeting"}
              </button>
              <form onSubmit={join} className="flex flex-1 gap-2">
                <input
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="Enter a code or link"
                  aria-label="Meeting code or link"
                  className="flex-1 h-12 bg-white/5 border border-white/15 rounded-full px-5 text-sm text-white placeholder-[#5A607A] focus:outline-none focus:border-[#F5C842]"
                />
                <button type="submit" disabled={!toCode(code)} className="h-12 px-5 rounded-full font-semibold text-[#F5C842] hover:bg-[#F5C842]/10 disabled:opacity-40">
                  Join
                </button>
              </form>
            </div>
            {isAuthenticated && (
              <button onClick={() => { setShowSchedule((v) => !v); setCreated(null); }} className="mt-4 text-sm text-[#A0A8C0] hover:text-white underline-offset-4 hover:underline">
                {showSchedule ? "Close scheduler" : "Schedule for later →"}
              </button>
            )}
            {error && <p className="mt-4 text-sm text-[#E05252]">{error}</p>}
            {enabled === false && (
              <p className="mt-5 text-sm px-4 py-3 rounded-xl border border-[#F5C842]/30 bg-[#F5C842]/5 text-[#E9D9A0] max-w-xl">
                Meetings switch on as soon as the meeting server is connected. You can sign in and look around now.
              </p>
            )}
          </div>

          {/* Visual: a gallery of tiles */}
          <div aria-hidden className="relative hidden lg:block">
            <div className="grid grid-cols-2 gap-3 p-3 rounded-3xl bg-[#12151E] border border-white/8 shadow-[0_40px_120px_-40px_rgba(245,200,66,.35)]">
              {["B", "G", "L", "K"].map((c, i) => (
                <div key={c} className={`aspect-video rounded-2xl relative grid place-items-center ${i === 0 ? "ring-2 ring-[#F5C842]" : ""}`}
                  style={{ background: `linear-gradient(135deg, hsl(${[42, 330, 265, 20][i]} 45% 22%), #0d0f17)` }}>
                  <span className="w-14 h-14 rounded-full grid place-items-center text-xl font-black bg-black/40">{c}</span>
                  <span className="absolute left-2 bottom-2 text-[11px] px-2 py-0.5 rounded bg-black/55">{["Bassy Bob", "Greenhouse BK", "LDStudios", "Guest"][i]}</span>
                </div>
              ))}
              <div className="col-span-2 flex justify-center gap-2 pt-1">
                {["🎙", "🎥", "🖥", "💬"].map((x) => <span key={x} className="w-10 h-10 rounded-full grid place-items-center bg-white/8 text-sm">{x}</span>)}
                <span className="h-10 px-4 rounded-full grid place-items-center bg-[#E05252] text-xs font-bold">Leave</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Scheduler */}
      {showSchedule && (
        <section className="max-w-[1200px] mx-auto px-5 md:px-8 mb-10">
          <div className="rounded-2xl bg-[#12151E] border border-[#F5C842]/25 p-6 md:p-8">
            {created ? (
              <div className="flex flex-col md:flex-row md:items-center gap-4 justify-between">
                <div>
                  <p className="text-xs uppercase tracking-wider text-[#F5C842] font-bold mb-1">Scheduled</p>
                  <p className="text-xl font-bold">{created.title}</p>
                  <p className="text-sm text-[#A0A8C0]">{when(created)} · <span className="font-mono">{created.link}</span></p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <CalendarButtons m={created} />
                  <CopyButton text={created.code} label="Copy ID" id />
                  <CopyButton text={created.link} label="Share invite" meeting={created} />
                  <button onClick={() => setCreated(null)} className="text-xs px-3 py-1.5 rounded-full text-[#A0A8C0] hover:text-white">Schedule another</button>
                </div>
              </div>
            ) : (
              <form onSubmit={schedule} className="space-y-4">
                <div className="grid md:grid-cols-[1fr_auto] gap-3 items-end">
                  <label className="block">
                    <span className="block text-xs text-[#5A607A] uppercase tracking-wider mb-1.5">Title</span>
                    <input value={sTitle} onChange={(e) => setSTitle(e.target.value)} placeholder="Mix notes with the band" maxLength={200}
                      className="w-full h-11 bg-[#0A0C14] border border-white/10 rounded-xl px-4 text-sm focus:outline-none focus:border-[#F5C842]" />
                  </label>
                  <label className="flex items-center gap-2 h-11 text-sm text-[#A0A8C0]">
                    <input type="checkbox" checked={sGuests} onChange={(e) => setSGuests(e.target.checked)} className="accent-[#F5C842] w-4 h-4" />
                    Guests can join
                  </label>
                </div>
                <div>
                  <span className="block text-xs text-[#5A607A] uppercase tracking-wider mb-1.5">Day and time</span>
                  <SchedulePicker value={sAt} onChange={setSAt} />
                </div>
                <div className="flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
                  <p className="text-sm text-[#A0A8C0]">
                    {sAt
                      ? <>Meeting on <span className="text-white font-semibold">{sAt.toLocaleString(undefined, { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" })}</span></>
                      : "Pick a day, then a time."}
                  </p>
                  <button disabled={busy || !sAt} className="h-11 px-8 rounded-xl bg-[#F5C842] text-black font-bold hover:bg-[#FFD966] disabled:opacity-50">
                    {busy ? "Saving…" : "Schedule"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </section>
      )}

      {/* Your meetings */}
      {isAuthenticated && mine.length > 0 && (
        <section className="max-w-[1200px] mx-auto px-5 md:px-8 mb-14">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-xl font-bold">Your meetings</h2>
            <button
              onClick={async () => {
                if (!window.confirm(`Remove all ${mine.length} meeting${mine.length === 1 ? "" : "s"}? Their links stop working.`)) return;
                try { await api.chat.clear(); setMine([]); } catch (e: any) { setError(e.message ?? "Couldn't clear them"); }
              }}
              className="text-xs px-3 py-1.5 rounded-full text-[#A0A8C0] hover:text-[#E05252] hover:bg-[#E05252]/10"
            >
              Clear all
            </button>
          </div>
          <div className="grid gap-3">
            {mine.map((m) => (
              <div key={m.code}
                onClick={(e) => {
                  // tapping anywhere on the bar opens the editor; buttons, links and the editor itself keep working normally
                  if ((e.target as HTMLElement).closest("button, a, form, input, label")) return;
                  setEditing(editing === m.code ? null : m.code);
                }}
                className={`flex flex-wrap items-center gap-3 p-4 rounded-xl bg-[#12151E] border cursor-pointer hover:border-white/20 ${editing === m.code ? "border-[#F5C842]/40" : "border-white/8"}`}>
                <div className="flex-1 min-w-[220px]">
                  <button type="button" onClick={() => setEditing(editing === m.code ? null : m.code)} title="Edit this meeting"
                    className="block max-w-full text-left font-semibold truncate hover:text-[#F5C842]">{m.title} <span className="text-[#5A607A] text-xs">✎</span></button>
                  <p className="text-xs text-[#5A607A]">{when(m)} · <span className="font-mono">{m.code}</span>{m.guests_allowed ? " · guests welcome" : " · members only"}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {m.starts_at && <CalendarButtons m={m} />}
                  <CopyButton text={m.code} label="Copy ID" id />
                  <CopyButton text={m.link} label="Share invite" meeting={m} />
                  <Link href={`/m/${m.code}`} className="text-xs px-4 py-1.5 rounded-full bg-[#F5C842] text-black font-bold hover:bg-[#FFD966]">Start</Link>
                  <button onClick={() => setEditing(editing === m.code ? null : m.code)} aria-expanded={editing === m.code}
                    className="text-xs px-3 py-1.5 rounded-full border border-white/10 text-[#A0A8C0] hover:text-white hover:border-white/35">
                    {editing === m.code ? "Close" : "Edit"}
                  </button>
                  <button
                    onClick={async () => {
                      if (!window.confirm(`Remove "${m.title}"? Its link stops working.`)) return;
                      try { await api.chat.end(m.code); setMine((x) => x.filter((y) => y.code !== m.code)); }
                      catch (e: any) { setError(e.message ?? "Couldn't remove it"); }
                    }}
                    aria-label={`Remove ${m.title}`}
                    title="Remove"
                    className="text-xs px-3 py-1.5 rounded-full border border-white/10 text-[#A0A8C0] hover:text-[#E05252] hover:border-[#E05252]/50"
                  >
                    Remove
                  </button>
                </div>
                {editing === m.code && (
                  <EditMeeting
                    m={m}
                    onCancel={() => setEditing(null)}
                    onSaved={(u) => {
                      setMine((x) => x.map((y) => (y.code === u.code ? u : y))
                        .sort((a, b) => (a.starts_at === null ? 1 : 0) - (b.starts_at === null ? 1 : 0) || (a.starts_at ?? "").localeCompare(b.starts_at ?? "")));
                      setEditing(null);
                    }}
                  />
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Why */}
      <section className="max-w-[1200px] mx-auto px-5 md:px-8 grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          ["No downloads", "Open the link in any browser, on a laptop or a phone, and you're in."],
          ["Music mode", "Turns off the call's noise and echo filters and sends full-band stereo, so instruments come through."],
          ["One Bazzy account", "The same sign-in and wallet as Bazzy TV, Bazzy Live and BazzyBox."],
          ["Guests welcome", "Clients and collaborators join with just their name; switch it off for members-only rooms."],
        ].map(([t, d]) => (
          <div key={t} className="p-5 rounded-2xl bg-[#12151E] border border-white/8">
            <p className="font-bold mb-1 text-[#F5C842]">{t}</p>
            <p className="text-sm text-[#A0A8C0]">{d}</p>
          </div>
        ))}
      </section>

      <Pricing />
    </div>
  );
}

export default function Page() {
  return <Suspense><Home /></Suspense>;
}
