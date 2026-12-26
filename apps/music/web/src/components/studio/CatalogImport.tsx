"use client";
import { useEffect, useRef, useState } from "react";
import { api, CatalogSong } from "@/lib/api";
import { Btn, Card, inputCls } from "./ui";

const SONG = /\.(wav|flac|aiff?|mp3|m4a|aac|ogg|opus|qta)$/i;
const PICTURE = /\.(jpe?g|png|webp)$/i;
const DISC = /^(cd|dis[ck])\s*[-_ ]?\d{1,2}$/i;
const MAX = 600 * 1024 * 1024;

type Found = { file: File; folder: string };
/** One folder of songs. `title` is what the artist typed; empty means use what the files say. */
type Group = { folder: string; songs: File[]; cover: File | null; title: string; singles: boolean; on: boolean };

/** Everything inside a dropped folder. Browsers hand over at most 100 entries at a time, so keep asking. */
async function walk(entry: any, folder: string): Promise<Found[]> {
  if (entry.isFile) return [{ file: await new Promise<File>((ok, no) => entry.file(ok, no)), folder }];
  const reader = entry.createReader();
  const out: Found[] = [];
  for (;;) {
    const some: any[] = await new Promise((ok, no) => reader.readEntries(ok, no));
    if (!some.length) return out;
    for (const e of some) out.push(...(await walk(e, folder ? `${folder}/${entry.name}` : entry.name)));
  }
}

/** Songs by folder, with disc folders ("CD 1") joined to the album above them. */
function groupUp(found: Found[]): Group[] {
  const by = new Map<string, Found[]>();
  for (const f of found) {
    if (f.file.name.startsWith(".")) continue;
    const parts = f.folder.split("/").filter(Boolean);
    while (parts.length > 1 && DISC.test(parts[parts.length - 1])) parts.pop();
    const key = parts.join("/");
    by.set(key, [...(by.get(key) ?? []), f]);
  }
  return [...by].map(([folder, all]) => {
    const pictures = all.filter((f) => PICTURE.test(f.file.name) && f.file.size <= 15 * 1024 * 1024).map((f) => f.file);
    return {
      folder, title: "", singles: !folder, on: true,
      songs: all.filter((f) => SONG.test(f.file.name))
        .sort((a, b) => `${a.folder}/${a.file.name}`.localeCompare(`${b.folder}/${b.file.name}`, undefined, { numeric: true }))
        .map((f) => { folders.set(f.file, f.folder); return f.file; }),
      cover: pictures.find((p) => /cover|front|folder|art/i.test(p.name)) ?? pictures[0] ?? null,
    };
  }).filter((g) => g.songs.length).sort((a, b) => a.folder.localeCompare(b.folder, undefined, { numeric: true }));
}
const folders = new WeakMap<File, string>();    // a song's own folder, disc folder included
const uploads = new WeakMap<File, string>();    // so trying again carries on instead of starting over

const mb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

type Result = { added: number; already: number; failed: { group: Group; file: File; why: string }[]; drafts: Set<string>; others: Set<string> };

/** Bring your catalog: drop in the folders your music already lives in, get draft releases back. */
export function CatalogImport({ onDone }: { onDone: () => void }) {
  const [groups, setGroups] = useState<Group[]>([]);
  const [rights, setRights] = useState(false);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState({ n: 0, of: 0, name: "", sent: 0, total: 0 });
  const [result, setResult] = useState<Result | null>(null);
  const [msg, setMsg] = useState("");
  const [over, setOver] = useState(false);
  const [canPickFolder, setCanPickFolder] = useState(false);
  const stop = useRef(false);
  const folderInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // Phones can't hand over a folder; they pick songs instead
    setCanPickFolder("webkitdirectory" in document.createElement("input") && !matchMedia("(pointer: coarse)").matches);
    return () => { stop.current = true; };
  }, []);
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  function take(found: Found[]) {
    const fresh = groupUp(found);
    setResult(null);
    setMsg(fresh.length ? "" : "No songs in there. Bazzy takes WAV, FLAC, AIFF, MP3, M4A, AAC, OGG and Opus.");
    setGroups((had) => [...had.filter((g) => !fresh.some((f) => f.folder === g.folder)), ...fresh]);
  }
  const picked = (list: FileList | null) =>
    list?.length && take(Array.from(list).map((file) => ({ file, folder: file.webkitRelativePath.split("/").slice(0, -1).join("/") })));
  async function dropped(e: React.DragEvent) {
    e.preventDefault();
    setOver(false);
    if (busy) return;
    const entries = Array.from(e.dataTransfer.items).map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
    try { take((await Promise.all(entries.map((x) => walk(x, "")))).flat()); }
    catch { setMsg("The browser couldn't read that folder. Try Choose a folder instead."); }
  }
  const edit = (i: number, patch: Partial<Group>) => setGroups(groups.map((g, j) => (j === i ? { ...g, ...patch } : g)));

  async function go(jobs: { group: Group; file: File }[]) {
    setBusy(true);
    setMsg("");
    stop.current = false;
    const res: Result = { added: 0, already: 0, failed: [], drafts: new Set(), others: new Set() };
    const made = new Map<string, CatalogSong[]>();
    const total = jobs.reduce((s, j) => s + j.file.size, 0);
    const art = new Set<string>();
    let before = 0;
    for (let i = 0; i < jobs.length && !stop.current; i++) {
      const { group, file } = jobs[i];
      const show = (sent: number) => setNow({ n: i + 1, of: jobs.length, name: file.name, sent: before + sent, total });
      show(0);
      try {
        if (file.size > MAX) throw new Error("it's over 600 MB");
        let id = uploads.get(file);
        if (!id) { id = crypto.randomUUID().replace(/-/g, ""); uploads.set(file, id); }
        await api.music.catalogUpload(id, file, show);
        const s = await api.music.catalogSong({ upload_id: id, name: file.name, folder: folders.get(file) ?? "", size: file.size,
          release: group.singles ? "" : group.title.trim(), kind: group.singles ? "single" : "auto", rights });
        uploads.delete(file);
        if (s.status === "added") { res.added++; res.drafts.add(s.release_id); } else res.already++;
        if (s.draft) {
          made.set(s.release_id, [...(made.get(s.release_id) ?? []), s]);
          // A picture in the folder is usually the full-size cover
          if (group.cover && !group.singles && !s.has_artwork && !art.has(s.release_id)) {
            art.add(s.release_id);
            await api.music.artwork(s.release_id, group.cover).catch(() => {});
          }
        }
        if (s.tagged_artist) res.others.add(s.tagged_artist);
      } catch (e: any) {
        uploads.delete(file);
        res.failed.push({ group, file, why: e.message });
        if (e.status === 401 || e.status === 403 || e.status === 404) { setMsg(e.message); break; }
      }
      before += file.size;
    }
    // Track numbers in the files win over the order they arrived in
    for (const [id, songs] of made) {
      const ids = [...new Map(songs.map((s) => [s.track_id, s])).values()];
      if (ids.length > 1 && ids.some((s) => s.order)) {
        ids.sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9));
        await api.music.editRelease(id, { track_order: ids.map((s) => s.track_id) }).catch(() => {});
      }
    }
    setResult(res);
    if (!stop.current) setGroups([]);
    setBusy(false);
    onDone();
  }

  const chosen = groups.filter((g) => g.on);
  const jobs = chosen.flatMap((group) => group.songs.map((file) => ({ group, file })));
  const size = jobs.reduce((s, j) => s + j.file.size, 0);

  return (
    <Card title="Bring your catalog" sub="Drop in the folders your music already lives in. Bazzy sorts the songs into releases and fills in what your files know. Everything stays a draft until you release it.">
      <input ref={folderInput} type="file" multiple className="hidden" aria-label="Choose a folder of music" {...({ webkitdirectory: "" } as any)}
             onChange={(e) => { picked(e.target.files); e.target.value = ""; }} />
      <input ref={fileInput} type="file" multiple accept="audio/*,.wav,.flac,.aif,.aiff,.mp3,.m4a,.aac,.ogg,.opus,.qta" className="hidden" aria-label="Choose songs to bring in"
             onChange={(e) => { picked(e.target.files); e.target.value = ""; }} />

      {!busy && !groups.length && !result && (
        <p className="mb-4 text-lg md:text-xl font-black leading-snug">
          Earn from the first play. <span className="text-[#E8629A]">No 3 to 6 month wait.</span>
        </p>
      )}
      {!busy && (
        <div onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={dropped}
             className={`rounded-xl border-2 border-dashed p-6 text-center transition-colors ${over ? "border-[#E8629A] bg-[#E8629A]/10" : "border-white/15"}`}>
          {canPickFolder && <p className="mb-3 font-semibold">Drop your music folders here</p>}
          <div className="flex flex-wrap justify-center gap-2">
            {canPickFolder && <Btn kind={groups.length ? "ghost" : "pink"} onClick={() => folderInput.current?.click()}>Choose a folder</Btn>}
            <Btn kind={canPickFolder || groups.length ? "ghost" : "pink"} onClick={() => fileInput.current?.click()}>Choose songs</Btn>
          </div>
        </div>
      )}

      {!busy && !groups.length && !result && (
        <details className="mt-4 text-sm text-[#D6D8E2]">
          <summary className="cursor-pointer text-[#E8629A]">Is your music on Spotify or Apple Music?</summary>
          <p className="mt-2">They can&apos;t hand your songs back, but it works with any distributor. Get your original files from one of these:</p>
          <ul className="mt-2 list-disc pl-5 space-y-1.5">
            <li><b>Any distributor</b> (DistroKid, Symphonic, TuneCore, CD Baby, UnitedMasters and the rest): sign in, open the release and look for a download button. If there isn&apos;t one, ask their support for your original files and ISRC codes.</li>
            <li><b>On DistroKid:</b> the download button is next to each song on the album page. For releases you took down, go to distrokid.com/vault.</li>
            <li><b>On Symphonic:</b> use your own masters, or ask their support for your original files. For your ISRC codes, go to Catalog, then Releases, and choose Export Full Catalog. Their deals can be exclusive, so check your agreement or ask them before you release here.</li>
            <li><b>Your studio or engineer:</b> the finished masters they sent you work too.</li>
            <li><b>Dropbox or Google Drive:</b> download the folder to your computer, then drop it here.</li>
            <li><b>BazzyBox:</b> make a Mazzy playlist and use From Mazzy below.</li>
          </ul>
          <p className="mt-2">Releasing on Bazzy doesn&apos;t take your music down anywhere else. If you signed with a label or an exclusive distributor, check that you&apos;re allowed to.</p>
        </details>
      )}

      {!busy && groups.length > 0 && (
        <>
          <ul className="mt-4 divide-y divide-white/5 rounded-xl border border-white/8">
            {groups.map((g, i) => (
              <li key={g.folder} className={`p-3 flex flex-wrap items-center gap-3 ${g.on ? "" : "opacity-50"}`}>
                <input type="checkbox" checked={g.on} onChange={(e) => edit(i, { on: e.target.checked })} aria-label={`Bring in ${g.folder || "these songs"}`} className="h-5 w-5 accent-[#E8629A]" />
                <div className="flex-1 min-w-[12em]">
                  <div className="text-sm font-semibold break-words">{g.folder.split("/").pop() || "Songs you picked"}</div>
                  <div className="text-xs text-[#B9BDD0]">{count(g.songs.length, "song")} · {mb(g.songs.reduce((s, f) => s + f.size, 0))}{g.cover ? " · cover found" : ""}</div>
                </div>
                {!g.singles && (
                  <input className={`${inputCls} sm:!w-60`} value={g.title} onChange={(e) => edit(i, { title: e.target.value })}
                         aria-label={`Release title for ${g.folder}`} placeholder="Title (blank: from the files)" />
                )}
                <label className="flex items-center gap-2 text-xs text-[#D6D8E2]">
                  <input type="checkbox" checked={g.singles} onChange={(e) => edit(i, { singles: e.target.checked })} className="accent-[#E8629A]" />
                  Separate singles
                </label>
              </li>
            ))}
          </ul>
          <label className="mt-4 flex items-start gap-3 text-sm text-[#D6D8E2]">
            <input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} className="mt-0.5 h-5 w-5 accent-[#E8629A]" />
            <span>I own these recordings, or I have permission to release them on Bazzy.</span>
          </label>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Btn disabled={!rights || !jobs.length} onClick={() => go(jobs)}>Bring in {count(jobs.length, "song")}</Btn>
            <Btn kind="ghost" onClick={() => { setGroups([]); setMsg(""); }}>Clear</Btn>
            <span className="text-xs text-[#B9BDD0]">{mb(size)} to upload</span>
          </div>
        </>
      )}

      {busy && (
        <div role="status" className="mt-2">
          <p className="text-sm">Song {now.n} of {now.of}: <b className="break-words">{now.name}</b></p>
          <div className="mt-2 h-2 rounded-full bg-white/10 overflow-hidden"><div className="h-full bg-[#E8629A] transition-all" style={{ width: `${now.total ? (now.sent / now.total) * 100 : 0}%` }} /></div>
          <p className="mt-2 text-xs text-[#B9BDD0]">{mb(now.sent)} of {mb(now.total)}. Keep this page open. If it stops, bring in the same folder again and it skips what&apos;s already here.</p>
          <Btn kind="ghost" className="mt-3" onClick={() => { stop.current = true; setMsg("Stopping after this song…"); }}>Stop</Btn>
        </div>
      )}

      {result && !busy && (
        <div role="status" className="mt-4 rounded-xl border border-white/10 bg-black/20 p-4 text-sm space-y-2">
          <p className="font-semibold">
            {result.added ? `${count(result.added, "song")} brought in, on ${count(result.drafts.size, "draft release")} below.` : "Nothing new was brought in."}
            {result.already > 0 && ` ${count(result.already, "song")} already here.`}
          </p>
          {result.added > 0 && <p className="text-[#D6D8E2]">Next: open each release, check the date and artwork, tap <b>Credit the whole release</b>, then <b>Release it</b>.</p>}
          {result.others.size > 0 && (
            <p className="text-[#F5C842]">Some files say they&apos;re by {[...result.others].slice(0, 4).join(", ")}. Make sure you have the rights before you release them.</p>
          )}
          {result.failed.length > 0 && (
            <div className="text-[#FF8C8C]">
              <p>{count(result.failed.length, "song")} didn&apos;t come over:</p>
              <ul className="list-disc pl-5">{result.failed.slice(0, 8).map((f) => <li key={`${f.group.folder}/${f.file.name}`} className="break-words">{f.file.name}: {f.why}</li>)}</ul>
              <Btn className="mt-2" kind="ghost" onClick={() => go(result.failed)}>Try those again</Btn>
            </div>
          )}
        </div>
      )}
      {msg && <p role="status" className="mt-3 text-sm text-[#F5C842]">{msg}</p>}
    </Card>
  );
}
