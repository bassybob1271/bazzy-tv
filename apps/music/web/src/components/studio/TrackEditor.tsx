"use client";
import { useState } from "react";
import { api, CreditLine, InstantTierKey, PublishingLine, SplitSheet, SplitShareIn, Track } from "@/lib/api";
import { Btn, Field, inputCls, RowsEditor } from "./ui";
import { useStudioAccess } from "./access";

type PubRow = Omit<PublishingLine, "percent"> & { percent: number | "" };
type ShareRow = Omit<SplitShareIn, "percent"> & { percent: number | "" };

export const ROLES = ["Primary artist", "Featured artist", "Vocals", "Background vocals", "Guitar", "Bass", "Drums", "Keys", "Piano",
  "Synth", "Horns", "Trumpet", "Saxophone", "Trombone", "Tuba", "Strings", "Percussion", "Producer", "Co-producer",
  "Recording engineer", "Mix engineer", "Mastering engineer", "Songwriter", "Composer", "Lyricist", "Arranger"];
const PROS = ["ASCAP", "BMI", "SESAC", "GMR", "SOCAN", "PRS", "APRA AMCOS", "GEMA", "SACEM", "JASRAC"];

function Section({ n, title, help, children, badge }: { n: number; title: string; help: string; children: React.ReactNode; badge?: React.ReactNode }) {
  return (
    <section className="grid md:grid-cols-[200px_1fr] gap-3 md:gap-6 py-5 border-b border-white/5">
      <div>
        <div className="flex items-center gap-2">
          <span className="w-5 h-5 rounded-full bg-[#E8629A]/20 text-[#E8629A] text-[11px] font-bold grid place-items-center">{n}</span>
          <h4 className="text-sm font-bold">{title}</h4>
          {badge}
        </div>
        <p className="text-[11px] text-[#7A7F96] mt-1 leading-relaxed">{help}</p>
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

const year = new Date().getFullYear();

/** Everything about one song in one panel: codes, copyright, credits, publishing, splits and price. */
export function TrackEditor({ track, sheet, artistName, onSaved, onClose }: {
  track: Track; sheet: SplitSheet | null; artistName: string; onSaved: () => void; onClose: () => void;
}) {
  const [t, setT] = useState({
    title: track.title, isrc: track.isrc ?? "", iswc: track.iswc ?? "",
    p_line: track.p_line ?? "", c_line: track.c_line ?? "", explicit: track.explicit,
    play_credits: track.play_credits, buy_credits: track.buy_credits,
  });
  const [credits, setCredits] = useState<CreditLine[]>(track.credits);
  const [pub, setPub] = useState<PubRow[]>(track.publishing);
  const [shares, setShares] = useState<ShareRow[]>(sheet?.shares ?? []);
  const [master, setMaster] = useState({ owner: track.master?.owner ?? "", email: track.master?.email ?? "", percent: track.master?.percent ?? 50 });
  const [pubShare, setPubShare] = useState<number>(track.publishing_share ?? 15);
  const [busy, setBusy] = useState(false);
  const access = useStudioAccess();
  const isOwner = access === "owner";   // splits are the artist's alone
  const isLabel = access === "label";
  const deal = track.deal;              // under a label deal, neither side moves the money terms
  const fixedMaster = isLabel || deal?.kind === "label";
  const [msg, setMsg] = useState("");

  const pubTotal = pub.reduce((s, p) => s + (Number(p.percent) || 0), 0);
  const splitTotal = shares.reduce((s, p) => s + (Number(p.percent) || 0), 0);
  const total = (v: number, need100: boolean) => (
    <span className={`text-[11px] font-mono ${v > 100 || (need100 && v && v !== 100) ? "text-[#FF8C8C]" : v === 100 ? "text-[#3DCC7E]" : "text-[#7A7F96]"}`}>{v}%</span>
  );

  async function save() {
    setBusy(true);
    setMsg("");
    try {
      await api.music.editTrack(track.id, {
        ...t, isrc: t.isrc.trim(), iswc: t.iswc.trim(), p_line: t.p_line.trim(), c_line: t.c_line.trim(),
        credits: credits.filter((c) => c.name.trim() && c.role.trim())
          .map((c) => ({ name: c.name, role: c.role, email: (c.email ?? "").trim() || undefined, member_id: c.member_id })),
        publishing: pub.filter((p) => p.publisher.trim() && Number(p.percent) > 0)
          .map((p) => ({ ...p, percent: Number(p.percent), email: (p.email ?? "").trim() || undefined })),
        master: { owner: master.owner.trim(), email: master.email.trim() || undefined, percent: Number(master.percent) },
        publishing_share: Number(pubShare),
      });
      const clean = shares.filter((s) => s.email.trim()).map((s) => ({ ...s, email: s.email.trim(), percent: Number(s.percent) }));
      if (clean.length && isOwner) {
        if (sheet) await api.splits.edit(sheet.id, { name: t.title, shares: clean });
        else await api.splits.create({ name: t.title, app: "music", source_ref: track.id, shares: clean });
      }
      setMsg("Saved");
      onSaved();
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="px-4 md:px-6 bg-black/30 border-t border-[#E8629A]/30">
      <datalist id="credit-roles">{ROLES.map((r) => <option key={r} value={r} />)}</datalist>
      <datalist id="pros">{PROS.map((r) => <option key={r} value={r} />)}</datalist>

      <Section n={1} title="Song & codes" help="The title fans see, and the codes that identify the recording (ISRC) and the composition (ISWC).">
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="sm:col-span-2"><Field label="Title"><input className={inputCls} value={t.title} onChange={(e) => setT({ ...t, title: e.target.value })} /></Field></div>
          <Field label="ISRC" hint="Recording, e.g. USABC2600001"><input className={`${inputCls} font-mono`} value={t.isrc} onChange={(e) => setT({ ...t, isrc: e.target.value })} /></Field>
          <Field label="ISWC" hint="Composition, e.g. T-123.456.789-0"><input className={`${inputCls} font-mono`} value={t.iswc} onChange={(e) => setT({ ...t, iswc: e.target.value })} /></Field>
        </div>
        <label className="mt-3 flex items-center gap-2 text-sm text-[#B9BDD0]">
          <input type="checkbox" checked={t.explicit} onChange={(e) => setT({ ...t, explicit: e.target.checked })} /> Explicit lyrics
        </label>
      </Section>

      <Section n={2} title="Copyright" help="℗ is the sound recording (the master); © is the composition (the song itself). Year and owner.">
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="℗ Sound recording" hint={`e.g. ${year} ${artistName}`}>
            <input className={inputCls} value={t.p_line} placeholder={`${year} ${artistName}`} onChange={(e) => setT({ ...t, p_line: e.target.value })} />
          </Field>
          <Field label="© Composition" hint={`e.g. ${year} Your Publishing (BMI)`}>
            <input className={inputCls} value={t.c_line} placeholder={`${year} …`} onChange={(e) => setT({ ...t, c_line: e.target.value })} />
          </Field>
        </div>
        {!t.p_line && (
          <button onClick={() => setT({ ...t, p_line: `${year} ${artistName}` })} className="mt-2 text-xs text-[#E8629A] hover:underline">
            Fill in ℗ {year} {artistName}
          </button>
        )}
      </Section>

      <Section n={3} title="Credits" help="Everyone who played, produced, engineered or wrote it. Fans see these under the song's Credits dropdown. Add someone's email (optional, never shown) and if they're on Bazzy their name becomes a link fans can use to reach them.">
        <RowsEditor<CreditLine> rows={credits} setRows={setCredits} blank={{ name: "", role: "", email: "" }} addLabel="Add a credit"
          cols={[{ key: "name", placeholder: "Name" }, { key: "role", placeholder: "Role (pick or type)", list: "credit-roles", width: "md:w-56" },
                 { key: "email", placeholder: "Email (private, optional)", type: "email", width: "md:w-60" }]} />
        {credits.some((c) => c.member_id) && (
          <p className="text-[11px] text-[#7A7F96] mt-2">
            On Bazzy: {credits.filter((c) => c.member_id).map((c) => c.name).join(", ")}
          </p>
        )}
      </Section>

      <Section n={4} title="Publishing" badge={total(pubTotal, false)}
               help="Writers and publishers, their PRO and IPI number, and each one's share of the song. Add each one's email (private) and Bazzy pays them their publishing share of every listen directly, before anything else.">
        <RowsEditor<PubRow> rows={pub} setRows={setPub} blank={{ publisher: "", company: "", pro: "", ipi: "", percent: "", email: "" }} addLabel="Add a writer / publisher"
          cols={[{ key: "publisher", placeholder: "Writer / publisher" }, { key: "company", placeholder: "Publishing company" },
                 { key: "pro", placeholder: "PRO", list: "pros", width: "md:w-24" }, { key: "ipi", placeholder: "IPI #", width: "md:w-28" },
                 { key: "email", placeholder: "Email (private)", type: "email", width: "md:w-52" },
                 { key: "percent", placeholder: "%", type: "number", width: "md:w-20" }]} />
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-white/8 bg-black/20 px-3 py-2.5">
          <label className="flex items-center gap-2 text-sm text-[#B9BDD0]">
            Publishers are paid
            <input type="number" min={0} max={100} step={0.5} value={pubShare} disabled={!!deal || isLabel} onChange={(e) => setPubShare(Number(e.target.value))}
                   className={`${inputCls} !w-20 font-mono`} aria-label="Publishing share of each listen" />
            % of every listen and purchase, first
          </label>
          {track.publishers_paid
            ? <span className="text-[11px] text-[#3DCC7E]">● Paying publishers directly</span>
            : <span className="text-[11px] text-[#F5C842]">Add an email for every publisher (adding up to 100%) and they're paid automatically. Until then it all goes to {isLabel || deal ? "the label and the artist" : "you"}.</span>}
          {(deal || isLabel) && <span className="w-full text-[11px] text-[#7A7F96]">This percentage is part of the deal. It changes only when both sides agree new terms.</span>}
        </div>
      </Section>

      <Section n={5} title="Master & sync" badge={track.sync_ready
                 ? <span className="text-[10px] uppercase tracking-wider font-bold px-1.5 py-0.5 rounded bg-[#3DCC7E]/15 text-[#3DCC7E]">Sync on</span>
                 : <span className="text-[10px] uppercase tracking-wider font-bold px-1.5 py-0.5 rounded bg-white/10 text-[#B9BDD0]">Sync off</span>}
               help="Who owns the recording. With the master owner, the ISRC and publishing (with emails) filled in, fans see “Sync this song” and supervisors can license it. Every rights holder approves a deal before it closes.">
        <div className="grid sm:grid-cols-[1fr_1fr_120px] gap-3">
          <Field label="Master owner" hint="Who owns the sound recording: you, your label…">
            <input className={`${inputCls} disabled:opacity-60`} disabled={fixedMaster} value={master.owner} placeholder={artistName} onChange={(e) => setMaster({ ...master, owner: e.target.value })} />
          </Field>
          <Field label="Approver email (private)" hint="Who says yes for the master. Empty: you.">
            <input type="email" className={`${inputCls} disabled:opacity-60`} disabled={fixedMaster} value={master.email} onChange={(e) => setMaster({ ...master, email: e.target.value })} />
          </Field>
          <Field label="Master % of a sync fee" hint={`Publishing gets ${100 - Number(master.percent || 0)}%`}>
            <input type="number" min={0} max={100} className={`${inputCls} font-mono disabled:opacity-60`} disabled={fixedMaster} value={master.percent} onChange={(e) => setMaster({ ...master, percent: Number(e.target.value) })} />
          </Field>
        </div>
        {!master.owner && !fixedMaster && (
          <button onClick={() => setMaster({ ...master, owner: artistName })} className="mt-2 text-xs text-[#E8629A] hover:underline">I own the master ({artistName})</button>
        )}
        {!track.sync_ready && (track.sync_missing?.length ?? 0) > 0 && (
          <p className="mt-2 text-[11px] text-[#B9BDD0]">To turn sync on, add: {track.sync_missing!.join(", ")}.</p>
        )}
        {deal?.kind === "label" && <p className="mt-2 text-[11px] text-[#B9BDD0]">{deal.label} owns this recording under your deal, and says yes or no to each sync license.</p>}
        {track.sync_ready && !fixedMaster && <InstantLicenses track={track} />}
      </Section>

{isOwner && (
      <Section n={6} title="Splits" badge={total(splitTotal, true)}
               help="The master side: who gets paid from every listen and sale after the publishers, by email, adding up to 100%. Paid the moment a fan plays. People not on Bazzy get an email and their cut waits for them. No split: it all goes to you.">
        {deal && <p className="mb-3 rounded-lg border border-[#5B9BFF]/40 bg-[#5B9BFF]/10 px-3 py-2 text-sm">After the songwriters, <b>{deal.label}</b> gets {deal.label_percent}% and you get <b>{deal.artist_percent}%</b>. The split below divides your {deal.artist_percent}% with your band or producers. It doesn&apos;t change the label&apos;s part.</p>}
        <RowsEditor<ShareRow> rows={shares} setRows={setShares} blank={{ email: "", name: "", role: "", percent: "" }} addLabel="Add someone to the split"
          cols={[{ key: "email", placeholder: "Email", type: "email" }, { key: "name", placeholder: "Name" },
                 { key: "role", placeholder: "Role", list: "credit-roles", width: "md:w-40" }, { key: "percent", placeholder: "%", type: "number", width: "md:w-20" }]} />
      </Section>
      )}

      <Section n={7} title="Price" help={deal ? `${deal.label} sets the price under your deal.` : `What a fan pays from their wallet. 1 credit = 1¢, to the thousandth. ${isLabel ? "80% after the 3% + 7% fees is shared by the songwriters, you and the artist" : "You keep 80% after the 3% + 7% fees"}, paid to the millicredit.`}>
        <div className="grid grid-cols-2 gap-3 max-w-md">
          <Field label="Listen (replays free 24 h)" hint={`${+t.play_credits.toFixed(3)}¢ a listen · fractions OK, e.g. 1.5`}>
            <input type="number" min={0} max={100} step={0.001} disabled={!!deal} className={`${inputCls} disabled:opacity-60`} value={t.play_credits} onChange={(e) => setT({ ...t, play_credits: Number(e.target.value) })} />
          </Field>
          <Field label="Keep it forever" hint={`$${(t.buy_credits / 100).toFixed(2)}`}>
            <input type="number" min={0} max={5000} step={0.001} disabled={!!deal} className={`${inputCls} disabled:opacity-60`} value={t.buy_credits} onChange={(e) => setT({ ...t, buy_credits: Number(e.target.value) })} />
          </Field>
        </div>
      </Section>

      <div className="sticky bottom-24 z-10 -mx-4 md:-mx-6 px-4 md:px-6 py-3 bg-[#111118]/95 backdrop-blur border-t border-white/10 flex flex-wrap items-center gap-3">
        <Btn onClick={save} disabled={busy}>{busy ? "Saving…" : "Save song"}</Btn>
        <Btn kind="ghost" onClick={onClose}>Close</Btn>
        {track.earned_credits !== undefined && (
          <span className="text-xs text-[#B9BDD0]">{track.plays.toLocaleString()} plays · ◈ {track.earned_credits.toLocaleString()} paid out</span>
        )}
        {msg && <span className={`text-sm ${msg === "Saved" ? "text-[#3DCC7E]" : "text-[#FF8C8C]"}`}>{msg}</span>}
      </div>
    </div>
  );
}


/** Instant licenses: pre-cleared, fixed price. The artist turns each one on for the song. */
const INSTANT_OPTS: { key: InstantTierKey; name: string; usd: number; what: string }[] = [
  { key: "campaign", name: "Campaign", usd: 250, what: "Small businesses, brands and creators: social posts, reels, online ads · worldwide · 1 year" },
  { key: "indie_film", name: "Indie film", usd: 500, what: "One independent film (budget under $1M) with its trailer: festivals, online, streaming · worldwide · perpetuity" },
];

function InstantLicenses({ track }: { track: Track }) {
  const [on, setOn] = useState<InstantTierKey[]>(track.instant ?? []);
  const [pick, setPick] = useState<InstantTierKey[]>(track.instant ?? []);
  const [confirm, setConfirm] = useState(false);
  const [direct, setDirect] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const changed = [...pick].sort().join() !== [...on].sort().join();
  const turningOn = pick.some((k) => !on.includes(k));
  async function save() {
    setBusy(true); setMsg("");
    try {
      const r = await api.sync.setInstant(track.id, pick, confirm, direct);
      setOn(r.instant); setPick(r.instant); setConfirm(false); setDirect(false);
      setMsg(r.instant.length ? "Saved: fans can license this song instantly." : "Instant licenses are off for this song.");
    } catch (x: any) { setMsg(x.message); }
    setBusy(false);
  }
  return (
    <div className="mt-4 rounded-xl border border-[#3DCC7E]/25 bg-[#3DCC7E]/[0.04] p-3">
      <div className="flex items-center gap-2">
        <span className="font-bold text-sm">⚡ Instant licenses</span>
        <span className="text-[11px] text-[#B9BDD0]">Fixed price, royalty-free for the buyer, no back and forth. You're paid the moment it sells, publishers first: no waiting a year on collection societies.</span>
      </div>
      <div className="mt-2 space-y-2">
        {INSTANT_OPTS.map((o) => (
          <label key={o.key} className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1 accent-[#3DCC7E]" checked={pick.includes(o.key)}
                   onChange={(e) => setPick(e.target.checked ? [...pick, o.key] : pick.filter((k) => k !== o.key))} />
            <span><b>{o.name} · ${o.usd}</b> <span className="text-[#B9BDD0]">— {o.what}</span></span>
          </label>
        ))}
      </div>
      {turningOn && (
        <label className="mt-3 flex items-start gap-2 text-xs text-[#F5C842]">
          <input type="checkbox" className="mt-0.5 accent-[#F5C842]" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
          <span>Every rights holder on this song (master owner and each publisher) agrees to these instant licenses at these prices.</span>
        </label>
      )}
      {turningOn && (
        <label className="mt-2 flex items-start gap-2 text-xs text-[#F5C842]">
          <input type="checkbox" className="mt-0.5 accent-[#F5C842]" checked={direct} onChange={(e) => setDirect(e.target.checked)} />
          <span>
            We can license this song directly: the buyer pays once and owes no performance royalties, fees or cue sheets.
            (Fine with BMI/ASCAP in the US, whose memberships are non-exclusive. If a writer is with a society that controls all their
            rights, like PRS or SACEM, check with them first.)
          </span>
        </label>
      )}
      <div className="mt-3 flex items-center gap-3">
        <Btn onClick={save} disabled={busy || !changed || (turningOn && (!confirm || !direct))}>{busy ? "Saving…" : "Save instant licenses"}</Btn>
        {msg && <span className="text-xs text-[#B9BDD0]">{msg}</span>}
      </div>
    </div>
  );
}
