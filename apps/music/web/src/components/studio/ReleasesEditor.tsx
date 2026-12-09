"use client";
import { useState } from "react";
import { api, ArtistPage, Release, SplitSheet } from "@/lib/api";
import { fmtTime } from "@/store/usePlayer";
import { TrackEditor } from "./TrackEditor";
import { Btn, Card, Field, inputCls } from "./ui";

const BOX = process.env.NEXT_PUBLIC_BAZZYBOX_URL ?? "https://box.bazzy.tv";

function NewRelease({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<"mazzy" | "upload">("mazzy");
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState("album");
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  async function go() {
    setBusy(true);
    setMsg("");
    try {
      if (mode === "mazzy") {
        const r = await api.music.importMazzy(link.trim(), title.trim(), kind);
        setMsg(`Copying ${r.songs} songs from Mazzy… they appear below as they land.`);
      } else {
        await api.music.createRelease({ title: title.trim(), kind });
        setMsg("");
      }
      setTitle("");
      setLink("");
      onDone();
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="New release" sub="Push a finished Mazzy playlist from BazzyBox, or start one and upload the masters here.">
      <div className="flex gap-2 mb-4" role="tablist">
        {([["mazzy", "From Mazzy"], ["upload", "Upload files"]] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={mode === k} onClick={() => setMode(k)}
                  className={`rounded-full px-4 py-1.5 text-sm ${mode === k ? "bg-[#E8629A] text-black font-bold" : "border border-white/15 text-[#A0A8C0]"}`}>{l}</button>
        ))}
      </div>
      <div className="grid md:grid-cols-[1fr_140px] gap-3">
        <Field label="Release title"><input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Type">
          <select className={inputCls} value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="single">Single</option><option value="ep">EP</option><option value="album">Album</option>
          </select>
        </Field>
      </div>
      {mode === "mazzy" && (
        <div className="mt-3">
          <Field label="Mazzy playlist link" hint={`In BazzyBox, open the playlist in Mazzy and turn on its share link. The songs come over in order and the playlist cover becomes the artwork.`}>
            <input className={inputCls} value={link} placeholder={`${BOX}/p/…`} onChange={(e) => setLink(e.target.value)} />
          </Field>
        </div>
      )}
      <div className="mt-4 flex items-center gap-3">
        <Btn onClick={go} disabled={busy || !title.trim() || (mode === "mazzy" && !link.trim())}>
          {busy ? "Working…" : mode === "mazzy" ? "Bring it over" : "Create release"}
        </Btn>
        <a href={BOX} className="text-xs text-[#A0A8C0] underline hover:text-white">Open BazzyBox</a>
        {msg && <span className="text-sm text-[#A0A8C0]">{msg}</span>}
      </div>
    </Card>
  );
}

function ReleaseCard({ r, sheets, onChange }: { r: Release; sheets: SplitSheet[]; onChange: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [uploading, setUploading] = useState(0);
  const [meta, setMeta] = useState({ title: r.title, release_date: r.release_date ?? "", label: r.label ?? "", upc: r.upc ?? "", description: r.description ?? "" });
  const [msg, setMsg] = useState("");

  async function run(fn: () => Promise<any>) {
    setMsg("");
    try { await fn(); onChange(); } catch (e: any) { setMsg(e.message); }
  }

  async function addFiles(files: FileList | null) {
    if (!files?.length) return;
    const list = Array.from(files).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    setUploading(list.length);
    for (const f of list) {
      try { await api.music.addTrack(r.id, f); } catch (e: any) { setMsg(`${f.name}: ${e.message}`); }
      setUploading((n) => n - 1);
    }
    onChange();
  }

  function move(i: number, d: number) {
    const ids = r.tracks.map((t) => t.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    run(() => api.music.editRelease(r.id, { track_order: ids }));
  }

  const published = r.status === "published";
  return (
    <Card
      title={r.title}
      sub={`${r.kind === "ep" ? "EP" : r.kind} · ${r.tracks.length} songs · ${r.status === "importing" ? "importing from Mazzy…" : r.status}`}
      right={
        <div className="flex gap-2">
          {published ? <Btn kind="ghost" onClick={() => run(() => api.music.publish(r.id, false))}>Unpublish</Btn>
            : <Btn onClick={() => run(() => api.music.publish(r.id, true))} disabled={r.status === "importing"}>Release it</Btn>}
        </div>
      }
    >
      <div className="grid md:grid-cols-[160px_1fr] gap-5">
        <div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {r.artwork_url ? <img src={r.artwork_url} alt="" className="w-40 h-40 rounded-lg object-cover" /> : <div className="w-40 h-40 rounded-lg bg-[#0A0C14] border border-dashed border-white/15 grid place-items-center text-xs text-[#5A607A]">No artwork</div>}
          <label className="mt-2 block text-xs text-[#E8629A] cursor-pointer hover:underline">
            {r.artwork_url ? "Replace artwork" : "Add artwork"}
            <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden"
                   onChange={(e) => e.target.files?.[0] && run(() => api.music.artwork(r.id, e.target.files![0]))} />
          </label>
          <p className="text-[10px] text-[#5A607A] mt-1">Square, 3000×3000 is best.</p>
        </div>
        <div className="space-y-3">
          <div className="grid sm:grid-cols-2 md:grid-cols-4 gap-3">
            <div className="md:col-span-2"><Field label="Title"><input className={inputCls} value={meta.title} onChange={(e) => setMeta({ ...meta, title: e.target.value })} /></Field></div>
            <Field label="Release date"><input type="date" className={inputCls} value={meta.release_date} onChange={(e) => setMeta({ ...meta, release_date: e.target.value })} /></Field>
            <Field label="UPC"><input className={inputCls} value={meta.upc} onChange={(e) => setMeta({ ...meta, upc: e.target.value })} /></Field>
            <div className="md:col-span-2"><Field label="Label / ℗"><input className={inputCls} value={meta.label} onChange={(e) => setMeta({ ...meta, label: e.target.value })} /></Field></div>
          </div>
          <Field label="About this release"><textarea className={`${inputCls} min-h-[70px]`} value={meta.description} onChange={(e) => setMeta({ ...meta, description: e.target.value })} /></Field>
          <div className="flex gap-2">
            <Btn kind="ghost" onClick={() => run(() => api.music.editRelease(r.id, meta))}>Save details</Btn>
            {!published && <Btn kind="danger" onClick={() => confirm(`Delete "${r.title}"?`) && run(() => api.music.deleteRelease(r.id))}>Delete</Btn>}
          </div>
        </div>
      </div>

      <ol className="mt-6 divide-y divide-white/5 rounded-xl border border-white/8">
        {r.tracks.map((t, i) => (
          <li key={t.id}>
            <div className="flex items-center gap-2 px-3 py-2">
              <div className="flex flex-col text-[10px] text-[#5A607A]">
                <button onClick={() => move(i, -1)} aria-label="Move up" className="hover:text-white">▲</button>
                <button onClick={() => move(i, 1)} aria-label="Move down" className="hover:text-white">▼</button>
              </div>
              <span className="w-5 text-right text-xs font-mono text-[#5A607A]">{i + 1}</span>
              <span className="flex-1 min-w-0 text-sm truncate">{t.title}</span>
              <span className="hidden sm:block text-[11px] text-[#5A607A]">
                {t.credits.length} credits · {t.publishing.length ? `${t.publishing.reduce((s, p) => s + p.percent, 0)}% published` : "no publishing"} · {t.splits.length ? `${t.splits.length}-way split` : "no split"}
              </span>
              <span className="w-11 text-right text-xs font-mono text-[#5A607A]">{fmtTime(t.duration_sec)}</span>
              <button onClick={() => setOpen(open === t.id ? null : t.id)} className="text-xs rounded-full border border-white/15 px-3 py-1 hover:border-[#E8629A]">
                {open === t.id ? "Close" : "Edit"}
              </button>
              {!published && (
                <button onClick={() => confirm(`Remove "${t.title}"?`) && run(() => api.music.deleteTrack(t.id))} aria-label="Remove song" className="text-[#5A607A] hover:text-[#FF8C8C] px-1">✕</button>
              )}
            </div>
            {open === t.id && (
              <TrackEditor track={t} sheet={sheets.find((s) => s.app === "music" && s.source_ref === t.id && s.owner) ?? null} onSaved={onChange} />
            )}
          </li>
        ))}
        <li className="px-3 py-3">
          <label className="text-sm text-[#E8629A] cursor-pointer hover:underline">
            {uploading ? `Uploading… ${uploading} left` : "+ Add songs (WAV, FLAC, AIFF, MP3, M4A)"}
            <input type="file" multiple accept="audio/*,.wav,.flac,.aif,.aiff,.mp3,.m4a" className="hidden" disabled={!!uploading}
                   onChange={(e) => addFiles(e.target.files)} />
          </label>
        </li>
      </ol>
      {msg && <p className="mt-3 text-sm text-[#FF8C8C]">{msg}</p>}
    </Card>
  );
}

export function ReleasesEditor({ artist, sheets, onChange }: { artist: ArtistPage; sheets: SplitSheet[]; onChange: () => void }) {
  return (
    <div className="space-y-6">
      <NewRelease onDone={onChange} />
      {artist.releases.map((r) => <ReleaseCard key={`${r.id}-${r.tracks.length}-${r.status}`} r={r} sheets={sheets} onChange={onChange} />)}
    </div>
  );
}
