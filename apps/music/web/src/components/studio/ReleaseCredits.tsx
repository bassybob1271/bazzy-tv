"use client";
import { useState } from "react";
import { api, CreditLine, Release } from "@/lib/api";
import { ROLES } from "./TrackEditor";
import { Btn, Field, inputCls, RowsEditor } from "./ui";

/** Fill in the people once and put them on every song of the release. */
export function ReleaseCredits({ r, artistName, songOpen, onSaved }: { r: Release; artistName: string; songOpen: boolean; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [people, setPeople] = useState<CreditLine[]>([{ name: "", role: "", email: "" }]);
  const year = r.release_date?.slice(0, 4) || String(new Date().getFullYear());
  const [lines, setLines] = useState({ p_line: "", c_line: "", master_owner: "" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const credits = people.filter((c) => c.name.trim() && c.role.trim());
  const half = people.some((c) => !!c.name.trim() !== !!c.role.trim());

  async function save() {
    setBusy(true);
    setMsg("");
    try {
      await api.music.creditRelease(r.id, { ...lines, credits: credits.map((c) => ({ name: c.name, role: c.role, email: (c.email ?? "").trim() || undefined })) });
      setPeople([{ name: "", role: "", email: "" }]);
      setMsg(`Added to all ${r.tracks.length} songs.`);
      onSaved();
    } catch (e: any) { setMsg(e.message); }
    setBusy(false);
  }

  if (r.tracks.length < 2) return null;
  return (
    <div className="mt-6 rounded-xl border border-[#E8629A]/30">
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="w-full flex items-center justify-between px-4 py-3 text-sm font-semibold text-left">
        Credit the whole release <span className="text-xs text-[#B9BDD0]">{open ? "▴" : "▾"}</span>
      </button>
      {open && (
        <div className="px-4 pb-4 space-y-4">
          <datalist id="release-credit-roles">{ROLES.map((x) => <option key={x} value={x} />)}</datalist>
          <p className="text-xs text-[#B9BDD0]">These people go on all {r.tracks.length} songs. Add someone&apos;s email (private) and their name becomes a link once they&apos;re on Bazzy. Nothing you already filled in changes, and you can still edit each song.</p>
          <RowsEditor<CreditLine> rows={people} setRows={setPeople} blank={{ name: "", role: "", email: "" }} addLabel="Add a person"
            cols={[{ key: "name", placeholder: "Name" }, { key: "role", placeholder: "Role (pick or type)", list: "release-credit-roles", width: "md:w-56" },
                   { key: "email", placeholder: "Email (private, optional)", type: "email", width: "md:w-60" }]} />
          <div className="grid sm:grid-cols-3 gap-3">
            <Field label="℗ Sound recording"><input className={inputCls} value={lines.p_line} placeholder={`${year} ${artistName}`} onChange={(e) => setLines({ ...lines, p_line: e.target.value })} /></Field>
            <Field label="© Composition"><input className={inputCls} value={lines.c_line} placeholder={`${year} …`} onChange={(e) => setLines({ ...lines, c_line: e.target.value })} /></Field>
            <Field label="Master owner"><input className={inputCls} value={lines.master_owner} placeholder={artistName} onChange={(e) => setLines({ ...lines, master_owner: e.target.value })} /></Field>
          </div>
          <p className="text-[11px] text-[#7A7F96]">Publishing shares and splits are about money, so those stay song by song.</p>
          <div className="flex flex-wrap items-center gap-3">
            <Btn onClick={save} disabled={busy || half || songOpen || (!credits.length && !Object.values(lines).some((v) => v.trim()))}>{busy ? "Adding…" : `Add to all ${r.tracks.length} songs`}</Btn>
            {/* an open song still holds its old credits, and saving it would put them back */}
            {songOpen && <span className="text-xs text-[#F5C842]">Save or close the open song below first.</span>}
            {half && !songOpen && <span className="text-xs text-[#F5C842]">Each person needs a name and a role.</span>}
          </div>
        </div>
      )}
      {msg && <p role="status" className="px-4 pb-3 text-sm text-[#B9BDD0]">{msg}</p>}
    </div>
  );
}
