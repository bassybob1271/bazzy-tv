"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError, Track } from "@/lib/api";
import { useStore } from "@/store/useStore";

const GOLD = "#F5C842";
const input = "w-full rounded-lg bg-[#07070A] border border-white/10 px-3 py-2 text-sm placeholder:text-[#7A7F96] focus:outline-none focus:border-[#F5C842]";
const USES = [
  { value: "film", label: "Film" }, { value: "tv", label: "TV" }, { value: "ad", label: "Advertising" },
  { value: "trailer", label: "Trailer / promo" }, { value: "game", label: "Video game" }, { value: "web", label: "Online / social" },
  { value: "podcast", label: "Podcast" }, { value: "live", label: "Live event" }, { value: "other", label: "Other" },
];

/** The "Sync this song" button. Only shown on songs whose master and publishing rights are set. */
export function SyncButton({ track, artistName, compact, big }: { track: Track; artistName: string; compact?: boolean; big?: boolean }) {
  const [open, setOpen] = useState(false);
  const { isAuthenticated } = useStore();
  if (!track.sync_ready) return null;
  const own = track.access?.kind === "owner";   // the artist sees it as fans do, but can't sync their own song
  return (
    <>
      <button
        disabled={own}
        onClick={() => {
          if (!isAuthenticated) { window.location.href = `/auth/login?redirect=${encodeURIComponent(location.pathname)}`; return; }
          setOpen(true);
        }}
        title={own ? "Fans see this on your song" : "License this song for film, TV, ads, games…"}
        className={big ? "inline-flex items-center gap-1.5 text-sm font-bold px-4 py-2 rounded-full border-2 border-[#F5C842] text-[#F5C842] hover:bg-[#F5C842] hover:text-black transition-colors whitespace-nowrap disabled:opacity-60 disabled:hover:bg-transparent disabled:hover:text-[#F5C842] disabled:cursor-default"
                       : `${compact ? "" : "hidden sm:inline-flex"} text-[11px] px-2.5 py-1 rounded-full border border-[#F5C842]/40 text-[#F5C842] hover:bg-[#F5C842]/10 whitespace-nowrap`}
      >
        {big ? "🎬 Sync this song" : "Sync this song"}
      </button>
      {open && <SyncDialog track={track} artistName={artistName} onClose={() => setOpen(false)} />}
    </>
  );
}

function SyncDialog({ track, artistName, onClose }: { track: Track; artistName: string; onClose: () => void }) {
  const router = useRouter();
  const [f, setF] = useState({ project: "", company: "", use_type: "film", use_detail: "", media: "", territory: "Worldwide", term: "Perpetuity", note: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      const d = await api.sync.ask(track.id, f);
      router.push(`/sync/${d.id}`);
    } catch (x: any) {
      if (x instanceof ApiError && x.detail?.deal_id) { router.push(`/sync/${x.detail.deal_id}`); return; }
      setErr(x.message);
      setBusy(false);
    }
  }

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  return (
    <div className="fixed inset-0 z-[80] bg-black/70 backdrop-blur-sm grid place-items-center p-4" onClick={onClose} role="dialog" aria-modal="true" aria-label="Sync this song">
      <form onSubmit={send} onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-[#F5C842]/25 bg-[#111118] p-5 md:p-6 shadow-2xl">
        <p className="text-[11px] uppercase tracking-[0.25em]" style={{ color: GOLD }}>Sync this song</p>
        <h2 className="text-2xl font-black mt-1">{track.title}</h2>
        <p className="text-sm text-[#B9BDD0] mt-1">
          Tell {artistName} what it's for. Once they say they're interested, you make an offer in credits. It's held from your wallet and
          only paid when every rights holder has approved. Then you get the license, the cue sheet and the master.
        </p>
        <div className="mt-5 space-y-3">
          <label className="block"><span className="text-xs font-semibold text-[#B9BDD0]">Project *</span>
            <input required minLength={2} maxLength={300} className={input} value={f.project} onChange={set("project")} placeholder="Film, show, campaign, game…" /></label>
          <div className="grid sm:grid-cols-2 gap-3">
            <label className="block"><span className="text-xs font-semibold text-[#B9BDD0]">Company / production</span>
              <input maxLength={200} className={input} value={f.company} onChange={set("company")} /></label>
            <label className="block"><span className="text-xs font-semibold text-[#B9BDD0]">Use</span>
              <select className={input} value={f.use_type} onChange={set("use_type")}>{USES.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}</select></label>
          </div>
          <label className="block"><span className="text-xs font-semibold text-[#B9BDD0]">How it's used</span>
            <input maxLength={2000} className={input} value={f.use_detail} onChange={set("use_detail")} placeholder="Scene, length of the cue, background or featured…" /></label>
          <div className="grid sm:grid-cols-3 gap-3">
            <label className="block"><span className="text-xs font-semibold text-[#B9BDD0]">Media</span>
              <input maxLength={300} className={input} value={f.media} onChange={set("media")} placeholder="Streaming, broadcast…" /></label>
            <label className="block"><span className="text-xs font-semibold text-[#B9BDD0]">Territory</span>
              <input required minLength={2} maxLength={120} className={input} value={f.territory} onChange={set("territory")} /></label>
            <label className="block"><span className="text-xs font-semibold text-[#B9BDD0]">Term</span>
              <input required minLength={2} maxLength={60} className={input} value={f.term} onChange={set("term")} /></label>
          </div>
          <label className="block"><span className="text-xs font-semibold text-[#B9BDD0]">Note to the artist</span>
            <textarea rows={3} maxLength={2000} className={`${input} resize-none`} value={f.note} onChange={set("note")} /></label>
        </div>
        {err && <p className="mt-3 text-sm text-[#FF8C8C]">{err}</p>}
        <div className="mt-5 flex gap-3">
          <button type="submit" disabled={busy || f.project.trim().length < 2}
                  className="rounded-full px-5 py-2 text-sm font-bold text-black disabled:opacity-40" style={{ background: GOLD }}>
            {busy ? "Sending…" : "Send request"}
          </button>
          <button type="button" onClick={onClose} className="rounded-full px-4 py-2 text-sm border border-white/20 text-[#D6D8E2]">Cancel</button>
        </div>
      </form>
    </div>
  );
}

const MINT = "#3DCC7E";

/** "License now": the pre-cleared, fixed-price licenses ($250 campaign, $500 indie film). No back and forth:
 *  pay from the wallet and the license, cue sheet and master are ready straight away. */
export function LicenseNowButton({ track, big }: { track: Track; big?: boolean }) {
  const [open, setOpen] = useState(false);
  const { isAuthenticated } = useStore();
  const tiers = track.instant ?? [];
  if (!tiers.length) return null;
  const own = track.access?.kind === "owner";
  return (
    <>
      <button
        disabled={own}
        onClick={() => {
          if (!isAuthenticated) { window.location.href = `/auth/login?redirect=${encodeURIComponent(location.pathname)}`; return; }
          setOpen(true);
        }}
        title={own ? "Fans see this on your song" : "Pre-cleared license, fixed price, ready to download"}
        className={big ? "inline-flex items-center gap-1.5 text-sm font-bold px-4 py-2 rounded-full text-black hover:brightness-110 whitespace-nowrap disabled:opacity-60 disabled:cursor-default"
                       : "inline-flex text-[11px] px-2.5 py-1 rounded-full font-bold text-black whitespace-nowrap"}
        style={{ background: MINT }}
      >
        ⚡ License now · from ${tiers.includes("campaign") ? 250 : 500}
      </button>
      {open && <LicenseNowDialog track={track} onClose={() => setOpen(false)} />}
    </>
  );
}

function LicenseNowDialog({ track, onClose }: { track: Track; onClose: () => void }) {
  const router = useRouter();
  const [tiers, setTiers] = useState<import("@/lib/api").InstantTier[]>([]);
  const offered = track.instant ?? [];
  const [tier, setTier] = useState(offered[0]);
  const [f, setF] = useState({ project: "", company: "" });
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => { api.sync.config().then((c) => setTiers(c.instant.filter((t) => offered.includes(t.key)))).catch(() => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  const t = tiers.find((x) => x.key === tier);

  async function buy(e: React.FormEvent) {
    e.preventDefault();
    if (!tier) return;
    setBusy(true); setErr("");
    try {
      const d = await api.sync.instant(track.id, { tier, project: f.project.trim(), company: f.company.trim(), agree });
      router.push(`/sync/${d.id}`);
    } catch (x: any) {
      setErr(x instanceof ApiError && x.status === 402
        ? `You need ◈ ${(t?.credits ?? 0).toLocaleString()} credits ($${t?.usd}). Add credits to your wallet, then come back.`
        : x.message);
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[80] bg-black/70 backdrop-blur-sm grid place-items-center p-4" onClick={onClose} role="dialog" aria-modal="true" aria-label="License now">
      <form onSubmit={buy} onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-[#3DCC7E]/30 bg-[#111118] p-5 md:p-6 shadow-2xl">
        <p className="text-[11px] uppercase tracking-[0.25em]" style={{ color: MINT }}>⚡ License now</p>
        <h2 className="text-2xl font-black mt-1">{track.title}</h2>
        <p className="text-sm text-[#B9BDD0] mt-1">
          Royalty-free: pay once, nothing more owed. No cue sheets, no reporting. Pre-cleared by every rights holder, and the license, master
          and a clearance code for any platform claim are yours straight away. Human music, and the artist keeps most of the fee.
        </p>
        <div className="mt-4 grid sm:grid-cols-2 gap-3">
          {tiers.map((x) => (
            <button type="button" key={x.key} onClick={() => setTier(x.key)}
                    className={`text-left rounded-xl border p-3 transition ${tier === x.key ? "border-[#3DCC7E] bg-[#3DCC7E]/10" : "border-white/10 hover:border-white/25"}`}>
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-bold">{x.name}</span>
                <span className="text-xl font-black" style={{ color: MINT }}>${x.usd}</span>
              </div>
              <p className="text-xs text-[#B9BDD0] mt-1">{x.for}</p>
            </button>
          ))}
          {!tiers.length && <p className="text-sm text-[#7A7F96]">Loading…</p>}
        </div>
        {t && (
          <dl className="mt-4 rounded-xl bg-[#07070A] border border-white/5 p-3 text-xs grid grid-cols-[88px_1fr] gap-x-3 gap-y-1.5">
            <dt className="text-[#7A7F96]">Covers</dt><dd className="text-[#C8CEE0]">{t.use}</dd>
            <dt className="text-[#7A7F96]">Media</dt><dd className="text-[#C8CEE0]">{t.media}</dd>
            <dt className="text-[#7A7F96]">Territory</dt><dd className="text-[#C8CEE0]">{t.territory}</dd>
            <dt className="text-[#7A7F96]">Term</dt><dd className="text-[#C8CEE0]">{t.term}</dd>
            <dt className="text-[#7A7F96]">Not covered</dt><dd className="text-[#C8CEE0]">{t.not_covered}</dd>
          </dl>
        )}
        <div className="mt-4 space-y-3">
          <label className="block"><span className="text-xs font-semibold text-[#B9BDD0]">{tier === "indie_film" ? "Film title *" : "Campaign or project *"}</span>
            <input required minLength={2} maxLength={300} className={input.replace("#F5C842", "#3DCC7E")} value={f.project}
                   onChange={(e) => setF({ ...f, project: e.target.value })} placeholder={tier === "indie_film" ? "Bayou Nights (short)" : "Spring menu launch"} /></label>
          <label className="block"><span className="text-xs font-semibold text-[#B9BDD0]">Business, brand or production</span>
            <input maxLength={200} className={input.replace("#F5C842", "#3DCC7E")} value={f.company} onChange={(e) => setF({ ...f, company: e.target.value })} /></label>
          <label className="flex items-start gap-2 text-sm text-[#C8CEE0]">
            <input type="checkbox" className="mt-1 accent-[#3DCC7E]" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
            <span>I'll use “{track.title}” only as described above{t ? ` (${t.name.toLowerCase()} license)` : ""}.</span>
          </label>
        </div>
        {err && <p className="mt-3 text-sm text-[#FF8C8C]">{err}</p>}
        <div className="mt-5 flex gap-3 items-center">
          <button type="submit" disabled={busy || !t || !agree || f.project.trim().length < 2}
                  className="rounded-full px-5 py-2 text-sm font-bold text-black disabled:opacity-40" style={{ background: MINT }}>
            {busy ? "Licensing…" : t ? `Pay $${t.usd} · ◈ ${t.credits.toLocaleString()}` : "Pay"}
          </button>
          <button type="button" onClick={onClose} className="rounded-full px-4 py-2 text-sm border border-white/20 text-[#D6D8E2]">Cancel</button>
        </div>
        <p className="mt-3 text-[11px] text-[#7A7F96]">Need TV, a big-budget film or something custom? Use “Sync this song” to make an offer instead.</p>
      </form>
    </div>
  );
}
