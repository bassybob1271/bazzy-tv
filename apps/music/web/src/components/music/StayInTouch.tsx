"use client";
/** Stay in touch: a fan shares their email, gets texts through Bazzy, or neither, for this artist only. Both boxes start
 *  unticked, and the words shown come from the server, which keeps them with the yes. */
import { useCallback, useEffect, useRef, useState } from "react";
import { api, StayInfo, StaySource } from "@/lib/api";
import { useStore } from "@/store/useStore";

/** After a purchase: only offer it to someone who hasn't already answered for this artist. */
export async function stayOffered(slug: string): Promise<boolean> {
  try {
    if (localStorage.getItem(`bm_stay_${slug}`)) return false;
    const s = await api.stay.get(slug);
    return !s.email && !s.text && !s.muted;
  } catch { return false; }
}

export function StayInTouch({ slug, name, preview = false }: { slug: string; name: string; preview?: boolean }) {
  const { hydrated, isAuthenticated } = useStore();
  const [open, setOpen] = useState<StaySource | null>(null);
  const [on, setOn] = useState(false);
  const check = useCallback(() => { if (isAuthenticated) api.stay.get(slug).then((s) => setOn(s.email || s.text)).catch(() => {}); }, [slug, isAuthenticated]);
  useEffect(() => { if (hydrated) check(); }, [hydrated, check]);
  // The link and QR code for shows: /a/<artist>?stay=show
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("stay");
    if (hydrated && q) setOpen(q === "show" ? "show" : "artist_page");
  }, [hydrated]);
  return (
    <>
      <button onClick={() => setOpen("artist_page")} className="rounded-full border border-white/40 bg-black/30 px-5 py-2.5 text-sm font-bold text-white hover:border-white">
        {on ? "✓ In touch" : "Stay in touch"}
      </button>
      {open && <StayDialog slug={slug} source={open} preview={preview} onClose={() => { setOpen(null); check(); }} lead={open === "show" ? `Thanks for coming out to see ${name}.` : undefined} />}
    </>
  );
}

export function StayDialog({ slug, source, lead, preview = false, onClose }: {
  slug: string; source: StaySource; lead?: string; preview?: boolean; onClose: () => void;
}) {
  const { isAuthenticated } = useStore();
  const [s, setS] = useState<StayInfo | null>(null);
  const [email, setEmail] = useState(false);
  const [text, setText] = useState(false);
  const [mobile, setMobile] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    api.stay.get(slug).then((x) => { setS(x); setEmail(x.email); setText(x.text); }).catch((e) => setErr(e.message));
  }, [slug]);
  useEffect(() => {
    const was = document.activeElement as HTMLElement | null;
    box.current?.focus();
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
      if (e.key !== "Tab" || !box.current) return;
      const f = Array.from(box.current.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), a[href]"));
      if (!f.length) return;
      const at = document.activeElement;
      if (e.shiftKey && (at === f[0] || at === box.current)) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && at === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    };
    window.addEventListener("keydown", k);
    return () => { window.removeEventListener("keydown", k); was?.focus?.(); };
  }, []);

  const name = s?.artist.name ?? "this artist";
  const back = `/a/${slug}?stay=${source === "show" ? "show" : "1"}`;

  async function save() {
    if (!s) return;
    setBusy(true); setErr("");
    try {
      const r = await api.stay.set(slug, { email, text, mobile: text && !s.mobile ? mobile : undefined, source, version: s.version });
      try { localStorage.setItem(`bm_stay_${slug}`, "1"); } catch {}
      setDone(r.demo ? "This is a demo artist, so nothing was saved or shared."
        : r.email || r.text ? `Done. ${name} can reach you by ${[r.email && "email", r.text && "text"].filter(Boolean).join(" and ")}.` : `Done. ${name} can't see your email, and you won't get texts about them.`);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }
  function notNow() { try { if (source === "purchase") localStorage.setItem(`bm_stay_${slug}`, "1"); } catch {} onClose(); }

  const changed = !!s && (email !== s.email || text !== s.text);
  return (
    <div className="fixed inset-0 z-[80] bg-black/70 backdrop-blur-sm grid place-items-center p-4 overflow-y-auto" onClick={notNow}>
      <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="stay-title" onClick={(e) => e.stopPropagation()}
           className="w-full max-w-md rounded-2xl border border-white/10 bg-[#111118] p-6 shadow-2xl outline-none text-left">
        {lead && !done && <p className="mb-2 text-sm text-[#3DCC7E]">{lead}</p>}
        <h2 id="stay-title" className="text-xl font-black">Stay in touch with {name}</h2>
        {done ? (
          <>
            <p role="status" className="mt-3 text-sm text-[#D6D8E2]">{done}</p>
            <button onClick={onClose} className="mt-5 w-full rounded-full py-2.5 text-sm font-bold text-black bg-[#E8629A]">Close</button>
          </>
        ) : !isAuthenticated ? (
          <>
            <p className="mt-2 text-sm text-[#D6D8E2]">Sign in, then choose email, texts, or both. {name} sees nothing until you do.</p>
            <a href={`/auth/register?redirect=${encodeURIComponent(back)}`} className="mt-5 block text-center rounded-full py-2.5 text-sm font-bold text-black bg-[#E8629A]">Create an account</a>
            <a href={`/auth/login?redirect=${encodeURIComponent(back)}`} className="mt-2 block text-center rounded-full py-2.5 text-sm font-semibold border border-white/20">Sign in</a>
          </>
        ) : !s ? <p className="mt-3 text-sm text-[#B9BDD0]">{err || "Loading…"}</p> : (
          <>
            <p className="mt-2 text-sm text-[#D6D8E2]">This is just for {name}. Change it any time in My music.</p>
            <Choice on={email} set={setEmail} title="Email" detail={s.my_email} words={s.wording.email} />
            {email && !s.email_confirmed && <p className="mt-2 text-xs text-[#F5C842]">Confirm your email first. The link is in your inbox.</p>}
            <Choice on={text} set={setText} title="Text alerts" detail={s.mobile ?? undefined} words={s.wording.text} />
            {text && !s.mobile && (
              <label className="mt-3 block text-xs text-[#B9BDD0]">Your mobile
                <input type="tel" autoComplete="tel" maxLength={40} value={mobile} onChange={(e) => setMobile(e.target.value)} placeholder="(555) 555-0100"
                       className="mt-1 w-full rounded-lg bg-[#07070A] border border-white/15 px-3 py-2.5 text-sm text-white focus:outline-none focus:border-[#E8629A]" />
              </label>
            )}
            <p className="mt-3 text-xs text-[#B9BDD0]"><a href="https://bazzy.tv/texting/" target="_blank" rel="noopener" className="underline hover:text-white">Texting terms</a> · <a href="https://bazzy.tv/privacy/" target="_blank" rel="noopener" className="underline hover:text-white">Privacy policy</a></p>
            {err && <p role="alert" className="mt-3 text-sm text-[#FF8C8C]">{err}</p>}
            {preview && <p className="mt-3 text-xs text-[#F5C842]">This is what fans see on this page.</p>}
            <div className="mt-5 flex gap-2">
              <button onClick={save} disabled={busy || preview || !changed || (text && !s.mobile && !mobile.trim())} className="flex-1 rounded-full py-2.5 text-sm font-bold text-black bg-[#E8629A] disabled:opacity-40">{busy ? "Saving…" : "Save"}</button>
              <button onClick={notNow} className="flex-1 rounded-full py-2.5 text-sm font-semibold border border-white/20 text-[#D6D8E2]">Not now</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Choice({ on, set, title, detail, words }: { on: boolean; set: (v: boolean) => void; title: string; detail?: string; words: string }) {
  return (
    <label className={`mt-3 flex items-start gap-3 rounded-xl border p-3 cursor-pointer ${on ? "border-[#E8629A] bg-[#E8629A]/10" : "border-white/15"}`}>
      <input type="checkbox" className="mt-0.5 w-5 h-5 shrink-0 accent-[#E8629A]" checked={on} onChange={(e) => set(e.target.checked)} />
      <span className="min-w-0">
        <span className="block text-sm font-semibold">{title}{detail && <span className="font-normal text-[#B9BDD0] break-all"> · {detail}</span>}</span>
        <span className="block mt-1 text-xs leading-relaxed text-[#C8CEE0]">{words}</span>
      </span>
    </label>
  );
}
