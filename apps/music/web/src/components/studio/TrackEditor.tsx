"use client";
import { useState } from "react";
import { api, CreditLine, PublishingLine, SplitSheet, SplitShareIn, Track } from "@/lib/api";
import { Btn, Field, inputCls, RowsEditor } from "./ui";

const ROLES = ["Primary artist", "Featured artist", "Vocals", "Background vocals", "Guitar", "Bass", "Drums", "Keys", "Piano",
  "Synth", "Horns", "Trumpet", "Saxophone", "Trombone", "Tuba", "Strings", "Percussion", "Producer", "Co-producer",
  "Recording engineer", "Mix engineer", "Mastering engineer", "Songwriter", "Composer", "Lyricist", "Arranger"];
type PubRow = Omit<PublishingLine, "percent"> & { percent: number | "" };
type ShareRow = Omit<SplitShareIn, "percent"> & { percent: number | "" };
const PROS = ["ASCAP", "BMI", "SESAC", "GMR", "SOCAN", "PRS", "APRA AMCOS", "GEMA", "SACEM", "JASRAC"];

/** Everything about one song: details, credits, publishing, and the split sheet that pays people. */
export function TrackEditor({ track, sheet, onSaved }: { track: Track; sheet: SplitSheet | null; onSaved: () => void }) {
  const [t, setT] = useState({
    title: track.title, isrc: track.isrc ?? "", explicit: track.explicit,
    play_credits: track.play_credits, buy_credits: track.buy_credits,
  });
  const [credits, setCredits] = useState<CreditLine[]>(track.credits);
  const [pub, setPub] = useState<PubRow[]>(track.publishing);
  const [shares, setShares] = useState<ShareRow[]>(sheet?.shares ?? []);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const pubTotal = pub.reduce((s, p) => s + (Number(p.percent) || 0), 0);
  const splitTotal = shares.reduce((s, p) => s + (Number(p.percent) || 0), 0);

  async function save() {
    setBusy(true);
    setMsg("");
    try {
      await api.music.editTrack(track.id, {
        ...t, isrc: t.isrc.trim(),
        credits: credits.filter((c) => c.name.trim() && c.role.trim()),
        publishing: pub.filter((p) => p.publisher.trim() && Number(p.percent) > 0).map((p) => ({ ...p, percent: Number(p.percent) })),
      });
      const clean = shares.filter((s) => s.email.trim()).map((s) => ({ ...s, email: s.email.trim(), percent: Number(s.percent) }));
      if (clean.length) {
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
    <div className="space-y-6 px-4 md:px-5 py-5 bg-black/30 border-t border-white/5">
      <datalist id="credit-roles">{ROLES.map((r) => <option key={r} value={r} />)}</datalist>
      <datalist id="pros">{PROS.map((r) => <option key={r} value={r} />)}</datalist>

      <div className="grid sm:grid-cols-2 md:grid-cols-5 gap-3">
        <div className="md:col-span-2"><Field label="Title"><input className={inputCls} value={t.title} onChange={(e) => setT({ ...t, title: e.target.value })} /></Field></div>
        <Field label="ISRC"><input className={inputCls} value={t.isrc} placeholder="USABC2600001" onChange={(e) => setT({ ...t, isrc: e.target.value })} /></Field>
        <Field label="Listen price" hint={`◈ credits · $${(t.play_credits / 100).toFixed(2)}`}>
          <input type="number" min={0} max={100} className={inputCls} value={t.play_credits} onChange={(e) => setT({ ...t, play_credits: Number(e.target.value) })} />
        </Field>
        <Field label="Keep-it price" hint={`$${(t.buy_credits / 100).toFixed(2)}`}>
          <input type="number" min={0} max={5000} className={inputCls} value={t.buy_credits} onChange={(e) => setT({ ...t, buy_credits: Number(e.target.value) })} />
        </Field>
      </div>
      <label className="flex items-center gap-2 text-sm text-[#A0A8C0]">
        <input type="checkbox" checked={t.explicit} onChange={(e) => setT({ ...t, explicit: e.target.checked })} /> Explicit lyrics
      </label>

      <div>
        <h4 className="text-sm font-bold mb-1">Credits</h4>
        <p className="text-xs text-[#5A607A] mb-3">Everyone who played, produced, engineered or wrote it. Shown under the song&apos;s Credits dropdown.</p>
        <RowsEditor<CreditLine> rows={credits} setRows={setCredits} blank={{ name: "", role: "" }} addLabel="Add a credit"
          cols={[{ key: "name", placeholder: "Name" }, { key: "role", placeholder: "Role", list: "credit-roles", width: "md:w-56" }]} />
      </div>

      <div>
        <h4 className="text-sm font-bold mb-1">Publishing <span className={`ml-2 text-xs font-mono ${pubTotal > 100 ? "text-[#FF8C8C]" : "text-[#5A607A]"}`}>{pubTotal}%</span></h4>
        <p className="text-xs text-[#5A607A] mb-3">Writers and publishers, their PRO and IPI number, and their share of the song.</p>
        <RowsEditor<PubRow> rows={pub} setRows={setPub} blank={{ publisher: "", company: "", pro: "", ipi: "", percent: "" }} addLabel="Add a writer / publisher"
          cols={[{ key: "publisher", placeholder: "Writer / publisher" }, { key: "company", placeholder: "Publishing company" },
                 { key: "pro", placeholder: "PRO", list: "pros", width: "md:w-28" }, { key: "ipi", placeholder: "IPI #", width: "md:w-32" },
                 { key: "percent", placeholder: "%", type: "number", width: "md:w-20" }]} />
      </div>

      <div>
        <h4 className="text-sm font-bold mb-1">
          Splits <span className={`ml-2 text-xs font-mono ${splitTotal && splitTotal !== 100 ? "text-[#FF8C8C]" : "text-[#5A607A]"}`}>{splitTotal}%</span>
        </h4>
        <p className="text-xs text-[#5A607A] mb-3">
          Who gets paid from every listen and purchase, by email. Must add up to 100%. Each cut lands in that person&apos;s Bazzy earnings
          the moment a fan plays; anyone not on Bazzy gets an email and their cut waits for them. Put yourself first. With no split, it all goes to you.
        </p>
        <RowsEditor<ShareRow> rows={shares} setRows={setShares} blank={{ email: "", name: "", role: "", percent: "" }} addLabel="Add someone to the split"
          cols={[{ key: "email", placeholder: "Email", type: "email" }, { key: "name", placeholder: "Name" },
                 { key: "role", placeholder: "Role", list: "credit-roles", width: "md:w-40" }, { key: "percent", placeholder: "%", type: "number", width: "md:w-20" }]} />
      </div>

      <div className="flex items-center gap-3">
        <Btn onClick={save} disabled={busy}>{busy ? "Saving…" : "Save song"}</Btn>
        {track.earned_credits !== undefined && (
          <span className="text-xs text-[#A0A8C0]">{track.plays.toLocaleString()} plays · ◈ {track.earned_credits.toLocaleString()} paid out</span>
        )}
        {msg && <span className={`text-sm ${msg === "Saved" ? "text-[#3DCC7E]" : "text-[#FF8C8C]"}`}>{msg}</span>}
      </div>
    </div>
  );
}
