"use client";
/**
 * Artist dashboard: schedule livestreams and connect the ATEM switcher.
 *
 * ATEM Software Control → Output → Live Stream:
 *   Platform: Bazzy Live (after loading the downloaded Streaming.xml) or Custom
 *   Server:   the RTMP URL shown here
 *   Key:      the stream key shown here
 * Then press ON AIR on the ATEM: the show goes live on Bazzy Live.
 */
import { useEffect, useRef, useState } from "react";
import { api, MyLivestream, listSplits, type SplitSummary, type IngestInfo, type SrtInfo } from "@/lib/api";
import { CATEGORIES, LIVE_RED, showTime } from "@/lib/live";
import { ShareButton } from "@/components/ui/ShareButton";

/** Lowest price for a paid ticket, in credits ($10). The API enforces the same (CREDITS_TICKET_MIN). */
const TICKET_MIN = 1000;

const STATE_STYLE: Record<string, string> = {
  on_air: "text-white",
  scheduled: "bg-[#3DCC7E]/20 text-[#3DCC7E]",
  ended: "bg-white/10 text-[#7A7F96]",
};

function CopyField({ label, value, secret = false }: { label: string; value: string; secret?: boolean }) {
  const [shown, setShown] = useState(!secret);
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <p className="text-[11px] uppercase tracking-wider text-[#7A7F96] mb-1">{label}</p>
      <div className="flex items-center gap-2">
        <code className="flex-1 min-w-0 truncate px-3 py-2 rounded-lg bg-black/40 border border-white/10 text-xs text-white font-mono">
          {shown ? value : "•".repeat(Math.min(value.length, 32))}
        </code>
        {secret && (
          <button onClick={() => setShown(!shown)} className="text-xs text-[#B9BDD0] hover:text-white px-2">
            {shown ? "Hide" : "Show"}
          </button>
        )}
        <button
          onClick={() => {
            navigator.clipboard?.writeText(value).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
          className="text-xs px-3 py-2 rounded-lg border border-white/15 text-white hover:bg-white/5"
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

function AtemSetup({ show, onChange }: { show: MyLivestream; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  if (!show.ingest) return null;

  async function downloadXml() {
    try {
      const blob = await api.live.atemXml(show.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "BazzyLive-Streaming.xml";
      a.click();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      alert(e.message);
    }
  }

  async function rotate() {
    if (!confirm("Make a new stream key? The old one stops working, so update the ATEM afterwards.")) return;
    setBusy(true);
    try { await api.live.rotateKey(show.id); onChange(); } finally { setBusy(false); }
  }

  async function end() {
    if (!confirm("End this livestream? It moves to Previous Livestreams and the ATEM can't go live on it again.")) return;
    setBusy(true);
    try { await api.live.end(show.id); onChange(); } finally { setBusy(false); }
  }

  return (
    <div className="mt-4 p-5 rounded-xl bg-black/30 border border-white/8 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h4 className="font-bold text-sm">Stream setup · OBS or ATEM</h4>
        <button onClick={downloadXml} className="text-xs px-3 py-1.5 rounded-full bg-white text-black font-semibold hover:bg-[#E0E0E0]">
          ⬇ Download ATEM streaming file
        </button>
      </div>
      <CopyField label="Server (RTMP)" value={show.ingest.server_url} />
      {(show.ingest.other_servers ?? []).map((u) => (
        <CopyField key={u} label="Server for other Macs in the studio" value={u} />
      ))}
      <CopyField label="Stream key" value={show.ingest.stream_key} secret />
      <p className="text-xs font-semibold text-white">OBS (any Mac in the studio)</p>
      <ol className="text-xs text-[#B9BDD0] space-y-1 list-decimal list-inside">
        <li>OBS → <b className="text-white">Settings → Stream</b>: Service <b className="text-white">Custom</b>, paste the server and the whole stream key.</li>
        <li>Output: about 5,000 kbps video, <b className="text-white">keyframe interval 2 s</b>, <b className="text-white">AAC 320 kbps, 48 kHz audio</b> (music is the show).</li>
        <li>Press <b className="text-white">Start Streaming</b>. The show goes LIVE NOW here within a few seconds.</li>
      </ol>
      {show.ingest.srt && <SrtSetup srt={show.ingest.srt} />}
      <PhoneSetup ingest={show.ingest} />
      <p className="text-xs font-semibold text-white">ATEM switcher</p>
      <ol className="text-xs text-[#B9BDD0] space-y-1 list-decimal list-inside">
        <li>In ATEM Software Control, open <b className="text-white">Output → Live Stream</b>.</li>
        <li>Platform: load the downloaded file and pick <b className="text-white">Bazzy Live</b> (or choose Custom and paste the server).</li>
        <li>Paste the stream key, pick a quality, and press <b className="text-white">ON AIR</b>. The show goes live here within a few seconds.</li>
      </ol>
      <div className="flex gap-3 pt-1">
        <button onClick={rotate} disabled={busy} className="text-xs px-3 py-1.5 rounded-full border border-white/15 text-[#B9BDD0] hover:text-white">
          New stream key
        </button>
        {show.live_state !== "ended" && (
          <button onClick={end} disabled={busy} className="text-xs px-3 py-1.5 rounded-full border border-[#E33B3B]/40 text-[#E33B3B] hover:bg-[#E33B3B]/10">
            End livestream
          </button>
        )}
      </div>
    </div>
  );
}

/** SRT: for a YoloBox or OBS on shaky venue internet. Same show and key; lost packets are resent instead of stalling. */
function SrtSetup({ srt }: { srt: SrtInfo }) {
  return (
    <div className="space-y-2">
      <p className="text-xs font-semibold text-white">YoloBox or OBS on shaky internet (SRT)</p>
      <CopyField label="SRT host" value={srt.host} />
      <CopyField label="Port" value={String(srt.port)} />
      <CopyField label="Stream ID" value={srt.streamid} secret />
      <CopyField label="Latency (ms)" value={String(srt.latency_ms)} />
      <CopyField label="Full SRT address (OBS, ffmpeg)" value={srt.url} secret />
      <ol className="text-xs text-[#B9BDD0] space-y-1 list-decimal list-inside">
        <li>YoloBox: <b className="text-white">Live → Add destination → SRT</b>, mode <b className="text-white">Caller</b>; fill in the host, port, Stream ID and latency. No passphrase.</li>
        <li>Stream <b className="text-white">1080p</b> (about 6,000 kbps, H.265 if offered) and record 4K on the box: the 4K goes up after the show for the replay.</li>
        <li>Turn on <b className="text-white">network bonding</b> if you have it (venue Ethernet + cellular). Raise latency to 3000–4000 ms on a rough connection.</li>
      </ol>
    </div>
  );
}

/** Stream from a phone with Larix Broadcaster (free, iPhone and Android): one tap imports the connection. */
function PhoneSetup({ ingest }: { ingest: IngestInfo }) {
  const server = (ingest.public_server || ingest.server_url).replace(/\/+$/, "");
  const full = `${server}/${ingest.stream_key}`;
  const larix = `larix://set/v1?conn[][url]=${encodeURIComponent(full)}&conn[][name]=${encodeURIComponent("Bazzy Live")}&conn[][overwrite]=on`;
  return (
    <div className="space-y-2">
      <p className="text-xs font-semibold text-white">Phone (Larix Broadcaster, free on iPhone and Android)</p>
      {!ingest.public_server && (
        <p className="text-xs text-[#F5C842]">Phones need to be on the studio Wi-Fi for now (no public stream address is set up yet).</p>
      )}
      <ol className="text-xs text-[#B9BDD0] space-y-1 list-decimal list-inside">
        <li>Install <b className="text-white">Larix Broadcaster</b> from the App Store or Google Play.</li>
        <li>Open this page on the phone and tap <b className="text-white">Add to Larix</b> (or copy the URL into Larix → Settings → Connections → +).</li>
        <li>In Larix, turn the phone sideways and tap the big red button. You&apos;re LIVE NOW within a few seconds.</li>
      </ol>
      <div className="flex flex-wrap gap-2">
        <a href={larix} className="text-xs px-3 py-1.5 rounded-full font-bold text-white" style={{ background: LIVE_RED }}>📱 Add to Larix</a>
      </div>
      <CopyField label="Larix connection URL" value={full} secret />
    </div>
  );
}

/** Instant stream: one tap makes a show that starts now and opens its stream setup. */
function GoLiveForm({ onDone }: { onDone: (id: string, status: string) => void }) {
  const [title, setTitle] = useState("");
  const [free, setFree] = useState(true);
  const [price, setPrice] = useState(TICKET_MIN);
  const [busy, setBusy] = useState(false);
  async function go(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api.live.goLiveNow({ title: title.trim() || undefined, is_free: free, rent_credits: price });
      onDone(r.title_id, r.status);
    } catch (err: any) {
      alert(err.message ?? "Couldn't start the show");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={go} className="mb-6 p-5 rounded-xl bg-[#111118] border border-[#E33B3B]/30 space-y-3">
      <p className="text-sm text-[#B9BDD0]">A show that starts now. It appears in your list below; press its Go live button when you&apos;re ready.</p>
      <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Show name (optional)"
        className="w-full bg-black/40 border border-white/10 rounded-lg px-3 py-2 text-sm text-white placeholder-[#7A7F96]" />
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2"><input type="radio" checked={free} onChange={() => setFree(true)} /> Free</label>
        <label className="flex items-center gap-2"><input type="radio" checked={!free} onChange={() => setFree(false)} /> Ticket</label>
        {!free && (
          <label className="flex items-center gap-2 text-[#B9BDD0]">◈
            <input type="number" min={TICKET_MIN} step={100} value={price} onChange={(e) => setPrice(Number(e.target.value))}
              className="w-24 bg-black/40 border border-white/10 rounded-lg px-2 py-1 text-white" /> credits (${(price / 100).toFixed(2)})
          </label>
        )}
        <button disabled={busy} className="ml-auto px-5 py-2 rounded-full font-bold text-white disabled:opacity-60" style={{ background: LIVE_RED }}>
          {busy ? "Making the show…" : "Make the show"}
        </button>
      </div>
    </form>
  );
}

/** Local date and time pieces ("2026-12-04", "20:00") for the inputs, from a Date. */
const pad = (n: number) => String(n).padStart(2, "0");
const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Pick the show's photo from the phone or computer, with a preview. */
function PosterPicker({ file, current, onPick }: { file: File | null; current?: string | null; onPick: (f: File | null) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!file) { setPreview(null); return; }
    const u = URL.createObjectURL(file);
    setPreview(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  const src = preview ?? current;
  return (
    <div className="flex items-center gap-3">
      {src
        ? <img src={src} alt="" className="w-16 h-20 rounded-lg object-cover bg-white/5 shrink-0" />
        : <div className="w-16 h-20 rounded-lg border border-dashed border-white/20 grid place-items-center text-xl shrink-0">🖼</div>}
      {/* These types make an iPhone hand over its HEIC photos as JPEG */}
      <input ref={ref} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" aria-label="Show photo"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) onPick(f); e.target.value = ""; }} />
      <div className="min-w-0">
        <button type="button" onClick={() => ref.current?.click()}
          className="px-3 py-2 rounded-lg border border-white/15 text-xs text-white hover:border-white/30">
          {src ? "Change photo" : "Add photo"}
        </button>
        <p className="text-[11px] text-[#7A7F96] mt-1 truncate">{file ? file.name : "JPG, PNG or WebP, up to 15 MB"}</p>
      </div>
    </div>
  );
}

/** Schedules a new show, or edits one when given `show`. */
function ShowForm({ show, onDone }: { show?: MyLivestream; onDone: () => void }) {
  // Separate date and time fields: every browser handles these, unlike datetime-local
  // (Safari and DuckDuckGo make its time part hard to set).
  const soon = new Date(Date.now() + 60 * 60 * 1000);
  soon.setMinutes(0, 0, 0);
  const start = show?.starts_at ? new Date(show.starts_at) : soon;
  const startPrice = show && !show.is_free ? show.rent_credits : TICKET_MIN;   // a free show has no price yet
  const [form, setForm] = useState({
    title: show?.title ?? "", performer_name: show?.performer_name ?? "", venue: show ? show.venue ?? "" : "Greenhouse BK",
    synopsis: show?.synopsis ?? "", category: show?.category ?? "concerts",
    date: localDate(start), time: localTime(start), rent_credits: startPrice,
  });
  const [free, setFree] = useState(!!show?.is_free);
  const [photo, setPhoto] = useState<File | null>(null);
  const started = !!show && show.live_state !== "scheduled";
  const [saving, setSaving] = useState(false);
  const set = (k: string, v: string | number) => setForm((f) => ({ ...f, [k]: v }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const { date, time, ...rest } = form;
      const at = new Date(`${date}T${time || "00:00"}`); // local time on this computer
      if (isNaN(at.getTime())) throw new Error("Pick a start date and time");
      const moved = !show || date !== localDate(start) || time !== localTime(start);
      const id = show
        ? (await api.live.edit(show.id, { ...rest, is_free: free, ...(moved && !started ? { starts_at: at.toISOString() } : {}) })).title_id
        : (await api.live.schedule({ ...rest, is_free: free, starts_at: at.toISOString() })).title_id;
      if (photo) {
        try {
          await api.live.uploadPoster(id, photo);
        } catch (err: any) {
          // The show itself is saved: a new one closes the form, so a second try can't schedule it twice
          alert(`The show is saved, but the photo didn't upload: ${err.message}${show ? "" : " Press Edit on the show to add it."}`);
          if (show) return;
        }
      }
      onDone();
    } catch (e: any) {
      alert(e.message ?? (show ? "Couldn't save the show" : "Couldn't schedule the livestream"));
    } finally {
      setSaving(false);
    }
  }

  const input = "w-full bg-[#07070A] border border-white/10 rounded-lg px-3 py-2 text-sm text-white placeholder-[#7A7F96] focus:outline-none focus:border-[#E33B3B]";
  return (
    <form onSubmit={submit} className="p-4 md:p-6 rounded-xl bg-[#111118] border border-white/8 grid grid-cols-1 gap-4 md:grid-cols-2 mb-6">
      <input className={input} placeholder="Show title" required value={form.title} onChange={(e) => set("title", e.target.value)} />
      <input className={input} placeholder="Performing artist(s)" value={form.performer_name} onChange={(e) => set("performer_name", e.target.value)} />
      <div className="flex flex-wrap gap-2 items-center">
        <input className={`${input} !w-auto flex-1 min-w-[8.5rem]`} type="date" required value={form.date} onChange={(e) => set("date", e.target.value)} disabled={started} aria-label="Start date" />
        <input className={`${input} !w-32`} type="time" step={300} required value={form.time} onChange={(e) => set("time", e.target.value)} disabled={started} aria-label="Start time" />
        {!show && <button type="button" onClick={() => { const n = new Date(); set("date", localDate(n)); set("time", localTime(n)); }}
          className="shrink-0 px-3 py-2 rounded-lg border border-white/15 text-xs text-[#B9BDD0] hover:text-white hover:border-white/30">
          Start now
        </button>}
      </div>
      <select className={input} value={form.category} onChange={(e) => set("category", e.target.value)} aria-label="Category">
        {CATEGORIES.map((c) => <option key={c.slug} value={c.slug}>{c.emoji} {c.label}</option>)}
      </select>
      <input className={input} placeholder="Venue" value={form.venue} onChange={(e) => set("venue", e.target.value)} />
      <PosterPicker file={photo} current={show?.poster_url} onPick={setPhoto} />
      <textarea className={`${input} md:col-span-2`} rows={2} placeholder="About the show" value={form.synopsis} onChange={(e) => set("synopsis", e.target.value)} />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-[#B9BDD0]">
        <label className="flex items-center gap-2"><input type="radio" name={`ticket-kind-${show?.id ?? "new"}`} checked={free} onChange={() => setFree(true)} /> Free</label>
        <label className="flex items-center gap-2"><input type="radio" name={`ticket-kind-${show?.id ?? "new"}`} checked={!free} onChange={() => setFree(false)} /> Ticket</label>
        {!free && (
          <label className="flex items-center gap-2">
            {/* An older show can keep its lower price; a new price starts at the minimum. */}
            <input className={`${input} !w-24`} type="number" min={Math.min(TICKET_MIN, startPrice)} value={form.rent_credits}
              onChange={(e) => set("rent_credits", Number(e.target.value))} aria-label="Ticket price in credits" />
            credits (${(form.rent_credits / 100).toFixed(2)})
          </label>
        )}
      </div>
      <button type="submit" disabled={saving} className="md:justify-self-end px-6 py-2.5 rounded-full font-bold text-sm text-white" style={{ background: LIVE_RED }}>
        {show ? (saving ? "Saving…" : "Save changes") : saving ? "Scheduling…" : "Schedule livestream"}
      </button>
      <p className="md:col-span-2 text-xs text-[#7A7F96]">
        {show
          ? "The show's link and stream key stay the same. A new ticket price applies to tickets sold from now on. After the show, the replay of a paid show costs $5."
          : "New shows are listed once an admin approves them. 80% of every ticket, after fees, goes to you."}
      </p>
    </form>
  );
}

const BAZZY_TV = (process.env.NEXT_PUBLIC_BAZZY_TV_URL || "https://video.bazzy.tv").replace(/\/$/, "");

export function LivestreamManager() {
  const [shows, setShows] = useState<MyLivestream[]>([]);
  const [splits, setSplits] = useState<Record<string, SplitSummary>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [scheduling, setScheduling] = useState(false);
  const [goingLive, setGoingLive] = useState(false);
  // Opening or refreshing the dashboard does nothing on its own: nothing opens, nothing starts.
  // Old "Go live" links carried ?golive=1; drop it from the address so it can't linger.
  useEffect(() => {
    const u = new URL(window.location.href);
    if (u.searchParams.has("golive")) {
      u.searchParams.delete("golive");
      history.replaceState(null, "", u.pathname + u.search + u.hash);
    }
  }, []);

  const load = () => {
    api.live.mine().then(setShows).catch(() => {});
    listSplits()
      .then((list) => setSplits(Object.fromEntries(list.filter((x) => x.app === "live").map((x) => [x.source_ref, x]))))
      .catch(() => {});
  };
  useEffect(() => { load(); }, []);
  // Keep the list fresh so the top button turns into Stop show as soon as the stream goes live
  useEffect(() => { const t = setInterval(() => api.live.mine().then(setShows).catch(() => {}), 10_000); return () => clearInterval(t); }, []);
  const onAir = shows.find((s) => s.live_state === "on_air");
  async function stopShow() {
    if (!onAir) return;
    if (!confirm(`Stop "${onAir.title}"? Viewers see the end card, and the replay is built from the recording. Stop the stream on the ATEM too.`)) return;
    try { await api.live.end(onAir.id); load(); } catch (e: any) { alert(e.message ?? "Couldn't stop the show"); }
  }

  return (
    <section>
      <div className="flex items-center justify-between mb-5">
        <h2 className="text-xl font-bold">Your Livestreams</h2>
        <div className="flex flex-wrap gap-2 justify-end">
        {/* A show on air: the Instant show button becomes Stop show for it */}
        {onAir ? (
          <button
            onClick={stopShow}
            title={`Ends "${onAir.title}"`}
            className="text-sm px-4 py-2 rounded-full font-bold text-white hover:brightness-110 transition flex items-center gap-1.5"
            style={{ background: LIVE_RED }}
          >
            <span className="w-2 h-2 rounded-full bg-white animate-pulse" /> ■ Stop show
          </button>
        ) : (
        <button
          onClick={() => { setGoingLive(!goingLive); setScheduling(false); }}
          className="text-sm px-4 py-2 rounded-full border border-[#E33B3B]/40 text-[#E33B3B] hover:bg-[#E33B3B]/10 transition-colors"
        >
          {goingLive ? "Cancel" : "+ Instant show"}
        </button>
        )}
        <button
          onClick={() => { setScheduling(!scheduling); setGoingLive(false); }}
          className="text-sm px-4 py-2 rounded-full border border-[#E33B3B]/40 text-[#E33B3B] hover:bg-[#E33B3B]/10 transition-colors"
        >
          {scheduling ? "Cancel" : "+ Schedule livestream"}
        </button>
        </div>
      </div>

      {goingLive && (
        <GoLiveForm
          onDone={(id, status) => {
            setGoingLive(false);
            load();
            setOpen(id);
            if (status === "review") alert("Your show is waiting for approval. It can go live once an admin approves it.");
          }}
        />
      )}
      {scheduling && <ShowForm onDone={() => { setScheduling(false); load(); }} />}

      {shows.length === 0 ? (
        <div className="text-center py-16 text-[#7A7F96]">
          <p className="text-4xl mb-3">🎤</p>
          <p>No livestreams scheduled yet.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {shows.map((s) => (
            <div key={s.id} className="p-5 rounded-xl bg-[#111118] border border-white/8">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                {/* Its own line: sharing a row with the buttons squeezed the title down to a few letters */}
                <div className="basis-full min-w-0">
                  <p className="font-semibold text-white break-words">{s.title}</p>
                  <p className="text-xs text-[#7A7F96]">
                    {showTime(s.starts_at)}{s.status !== "live" && ` · ${s.status === "review" ? "awaiting approval" : s.status === "takedown" ? "removed from the site" : s.status}`}
                  </p>
                </div>
                <span
                  className={`text-xs px-2 py-0.5 rounded font-bold uppercase ${STATE_STYLE[s.live_state] ?? ""}`}
                  style={s.live_state === "on_air" ? { background: LIVE_RED } : undefined}
                >
                  {s.live_state === "on_air" ? "● On air" : s.live_state}
                </span>
                {s.live_state === "scheduled" && s.status === "live" && s.ingest && (
                  <button
                    onClick={() => setOpen(s.id)}
                    title="Opens this show's stream setup: press ON AIR on the ATEM (or Start Streaming in OBS, or the red button in Larix) and it goes live"
                    className="text-xs px-4 py-1.5 rounded-full font-bold text-white hover:brightness-110 transition"
                    style={{ background: LIVE_RED }}
                  >
                    ● Go live
                  </button>
                )}
                {s.live_state === "on_air" && (
                  <button
                    onClick={async () => {
                      if (!confirm(`End "${s.title}"? Stop the stream on the ATEM too. The replay is built from the recording.`)) return;
                      try { await api.live.end(s.id); load(); } catch (e: any) { alert(e.message ?? "Couldn't end the show"); }
                    }}
                    className="text-xs px-4 py-1.5 rounded-full font-bold border border-[#E33B3B] text-[#E33B3B] hover:bg-[#E33B3B]/10"
                  >
                    ■ End show
                  </button>
                )}
                <span className="text-xs text-[#F5C842] font-mono">{s.is_free ? "Free" : <>◈ {s.rent_credits}</>}</span>
                {(() => {
                  const sp = splits[s.id];
                  const href = sp
                    ? `${BAZZY_TV}/splits?sheet=${encodeURIComponent(sp.id)}`
                    : `${BAZZY_TV}/splits?show=${encodeURIComponent(s.id)}&name=${encodeURIComponent(s.title)}`;
                  return (
                    <>
                      <span className={`text-xs ${sp ? "text-[#3DCC7E]" : "text-[#7A7F96]"}`}>
                        {sp ? `Split: ${sp.shares.length} ${sp.shares.length === 1 ? "person" : "people"}` : "No split · 100% to you"}
                      </span>
                      <a href={href} className="text-xs px-3 py-1.5 rounded-full border border-white/15 text-white hover:bg-white/5">
                        {sp ? (sp.owner ? "Edit split" : "View split") : "Set up split"}
                      </a>
                    </>
                  );
                })()}
                <button
                  onClick={() => setEditing(editing === s.id ? null : s.id)}
                  className="text-xs px-3 py-1.5 rounded-full border border-white/15 text-white hover:bg-white/5"
                >
                  {editing === s.id ? "Close edit" : "Edit"}
                </button>
                {s.status === "live" && (
                  <ShareButton slug={s.slug} title={s.title}
                    className="text-xs px-3 py-1.5 rounded-full border border-white/15 text-white hover:bg-white/5" />
                )}
                {s.ingest && (
                  <button
                    onClick={() => setOpen(open === s.id ? null : s.id)}
                    className="text-xs px-3 py-1.5 rounded-full border border-white/15 text-white hover:bg-white/5"
                  >
                    {open === s.id ? "Close" : "Stream setup"}
                  </button>
                )}
                {s.live_state === "scheduled" && s.status === "live" && (
                  <button
                    onClick={async () => { try { await api.live.setSlider(s.id, !s.on_slider); load(); } catch (e: any) { alert(e.message ?? "Couldn't change the slider"); } }}
                    title="Once any show is on the slider, only promoted shows (and whatever is on air) appear there"
                    className={`text-xs px-3 py-1.5 rounded-full border ${s.on_slider ? "border-[#3DCC7E] bg-[#3DCC7E]/15 text-[#3DCC7E] font-semibold" : "border-white/15 text-[#B9BDD0] hover:text-white"}`}
                  >
                    {s.on_slider ? "★ On slider" : "☆ Add to slider"}
                  </button>
                )}
                {s.live_state !== "on_air" && (
                  <button
                    onClick={async () => {
                      if (!window.confirm(`Delete "${s.title}"? It comes off Bazzy Live and out of this list. To do it again, just make a new show.`)) return;
                      try { await api.live.remove(s.id); load(); } catch (e: any) { alert(e.message ?? "Couldn't delete it"); }
                    }}
                    className="text-xs px-3 py-1.5 rounded-full border border-white/15 text-[#B9BDD0] hover:text-[#E33B3B] hover:border-[#E33B3B]/40"
                  >
                    Delete
                  </button>
                )}
              </div>
              {!splits[s.id] && s.live_state === "scheduled" && (
                <p className="text-xs text-[#F5C842] mt-3">
                  Playing with others? Set up the split before tickets sell: each sale is paid out under the split in place at that moment.
                </p>
              )}
              {editing === s.id && <div className="mt-4"><ShowForm show={s} onDone={() => { setEditing(null); load(); }} /></div>}
              {open === s.id && <AtemSetup show={s} onChange={load} />}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
