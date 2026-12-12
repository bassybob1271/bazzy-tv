"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError, Track } from "@/lib/api";
import { useStore } from "@/store/useStore";

const GOLD = "#F5C842";
const input = "w-full rounded-lg bg-[#0A0C14] border border-white/10 px-3 py-2 text-sm placeholder:text-[#5A607A] focus:outline-none focus:border-[#F5C842]";
const USES = [
  { value: "film", label: "Film" }, { value: "tv", label: "TV" }, { value: "ad", label: "Advertising" },
  { value: "trailer", label: "Trailer / promo" }, { value: "game", label: "Video game" }, { value: "web", label: "Online / social" },
  { value: "podcast", label: "Podcast" }, { value: "live", label: "Live event" }, { value: "other", label: "Other" },
];

/** The "Sync this song" button. Only shown on songs whose master and publishing rights are set. */
export function SyncButton({ track, artistName, compact, big }: { track: Track; artistName: string; compact?: boolean; big?: boolean }) {
  const [open, setOpen] = useState(false);
  const { isAuthenticated } = useStore();
  if (!track.sync_ready || track.access?.kind === "owner") return null;
  return (
    <>
      <button
        onClick={() => {
          if (!isAuthenticated) { window.location.href = `/auth/login?redirect=${encodeURIComponent(location.pathname)}`; return; }
          setOpen(true);
        }}
        title="License this song for film, TV, ads, games…"
        className={big ? "inline-flex items-center gap-1.5 text-sm font-bold px-4 py-2 rounded-full border-2 border-[#F5C842] text-[#F5C842] hover:bg-[#F5C842] hover:text-black transition-colors whitespace-nowrap"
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
            className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-[#F5C842]/25 bg-[#12151E] p-5 md:p-6 shadow-2xl">
        <p className="text-[11px] uppercase tracking-[0.25em]" style={{ color: GOLD }}>Sync this song</p>
        <h2 className="text-2xl font-black mt-1">{track.title}</h2>
        <p className="text-sm text-[#A0A8C0] mt-1">
          Tell {artistName} what it's for. Once they say they're interested, you make an offer in credits. It's held from your wallet and
          only paid when every rights holder has approved. Then you get the license, the cue sheet and the master.
        </p>
        <div className="mt-5 space-y-3">
          <label className="block"><span className="text-xs font-semibold text-[#A0A8C0]">Project *</span>
            <input required minLength={2} maxLength={300} className={input} value={f.project} onChange={set("project")} placeholder="Film, show, campaign, game…" /></label>
          <div className="grid sm:grid-cols-2 gap-3">
            <label className="block"><span className="text-xs font-semibold text-[#A0A8C0]">Company / production</span>
              <input maxLength={200} className={input} value={f.company} onChange={set("company")} /></label>
            <label className="block"><span className="text-xs font-semibold text-[#A0A8C0]">Use</span>
              <select className={input} value={f.use_type} onChange={set("use_type")}>{USES.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}</select></label>
          </div>
          <label className="block"><span className="text-xs font-semibold text-[#A0A8C0]">How it's used</span>
            <input maxLength={2000} className={input} value={f.use_detail} onChange={set("use_detail")} placeholder="Scene, length of the cue, background or featured…" /></label>
          <div className="grid sm:grid-cols-3 gap-3">
            <label className="block"><span className="text-xs font-semibold text-[#A0A8C0]">Media</span>
              <input maxLength={300} className={input} value={f.media} onChange={set("media")} placeholder="Streaming, broadcast…" /></label>
            <label className="block"><span className="text-xs font-semibold text-[#A0A8C0]">Territory</span>
              <input required minLength={2} maxLength={120} className={input} value={f.territory} onChange={set("territory")} /></label>
            <label className="block"><span className="text-xs font-semibold text-[#A0A8C0]">Term</span>
              <input required minLength={2} maxLength={60} className={input} value={f.term} onChange={set("term")} /></label>
          </div>
          <label className="block"><span className="text-xs font-semibold text-[#A0A8C0]">Note to the artist</span>
            <textarea rows={3} maxLength={2000} className={`${input} resize-none`} value={f.note} onChange={set("note")} /></label>
        </div>
        {err && <p className="mt-3 text-sm text-[#FF8C8C]">{err}</p>}
        <div className="mt-5 flex gap-3">
          <button type="submit" disabled={busy || f.project.trim().length < 2}
                  className="rounded-full px-5 py-2 text-sm font-bold text-black disabled:opacity-40" style={{ background: GOLD }}>
            {busy ? "Sending…" : "Send request"}
          </button>
          <button type="button" onClick={onClose} className="rounded-full px-4 py-2 text-sm border border-white/20 text-[#C8CDE0]">Cancel</button>
        </div>
      </form>
    </div>
  );
}
