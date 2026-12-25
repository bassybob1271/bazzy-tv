"use client";
import { useEffect, useRef, useState } from "react";
import { api, ArtistPage, Release, SplitSheet } from "@/lib/api";
import { fmtTime } from "@/store/usePlayer";
import { CatalogImport } from "./CatalogImport";
import { ReleaseCredits } from "./ReleaseCredits";
import { allOwned, ownStatement, SongwriterCheck } from "./SongwriterCheck";
import { SONGWRITING_TERMS } from "@/lib/terms";
import { TrackEditor } from "./TrackEditor";
import { useStudioAccess } from "./access";
import { Btn, Card, Field, inputCls } from "./ui";

const BOX = process.env.NEXT_PUBLIC_BAZZYBOX_URL ?? "https://box.bazzy.tv";

const AUDIO = "audio/*,.wav,.flac,.aif,.aiff,.mp3,.m4a,.aac,.ogg,.opus,.qta";
/** Where songs can come from. iPhones and iPads name the places people keep them. A website can't open Google Drive or
    Voice Memos itself there, only the Files window, so those two say the step that gets a song into it. */
type Source = "mazzy" | "drive" | "files" | "memos";
const IOS_SOURCES: [Source, string][] = [["mazzy", "Mazzy"], ["drive", "Google Drive"], ["files", "Files"], ["memos", "Voice Memos"]];
const SOURCES: [Source, string][] = [["mazzy", "From Mazzy"], ["files", "Upload files"]];
const STEPS: Partial<Record<Source, string[]>> = {
  drive: [
    "One time only: with the Google Drive app installed and signed in, open the Files app, tap Browse, then the ••• button, then Edit, and turn on Drive.",
    "Tap Open Files below, tap Browse, then Drive, and pick your songs.",
  ],
  memos: [
    "In Voice Memos, open the recording, tap •••, then Save to Files, and save it.",
    "Come back here, tap Open Files below and pick it.",
    "Tap Create release. The song isn't on Bazzy until you do.",
  ],
};
const byName = (files: FileList) => Array.from(files).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
const size = (n: number) => (n < 1_048_576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${Math.round(n / 1_048_576)} MB`);

/** What BazzyBox's "Send to Bazzy Music" button passes in the studio link (?mazzy=&title=&kind=). */
export type FromMazzy = { link: string; title: string; kind: string };

function NewRelease({ releases, onDone, fromMazzy, onSent }: { releases: Release[]; onDone: () => void; fromMazzy?: FromMazzy | null; onSent?: () => void }) {
  const [mode, setMode] = useState<Source>("mazzy");
  const [title, setTitle] = useState(fromMazzy?.title ?? "");
  const [kind, setKind] = useState(fromMazzy?.kind ?? "album");
  const [link, setLink] = useState(fromMazzy?.link ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [ios, setIos] = useState(false);
  useEffect(() => {
    // iPads say they are Macs; Macs have no touch screen
    setIos(/iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));
  }, []);
  const [songs, setSongs] = useState<File[]>([]);
  const [art, setArt] = useState<File | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [made, setMade] = useState("");
  // Bring the new release into view once the page has it, so it's clear where the songs went
  useEffect(() => {
    const card = made && document.getElementById(`release-${made}`);
    if (!card) return;
    card.scrollIntoView({ behavior: "smooth", block: "start" });
    setMade("");
  }, [made, releases]);

  function pick(files: FileList | null) {
    if (!files?.length) return;
    const list = byName(files);
    setSongs((had) => [...had, ...list.filter((f) => !had.some((h) => h.name === f.name && h.size === f.size))]);
    if (!title.trim() && list.length === 1) setTitle(list[0].name.replace(/\.[^.]+$/, ""));
    setMsg("");
  }

  async function go() {
    setBusy(true);
    setMsg("");
    try {
      if (mode === "mazzy") {
        const r = await api.music.importMazzy(link.trim(), title.trim(), kind);
        setMsg(`Copying ${r.songs} songs from Mazzy… they appear below as they land.`);
        onSent?.();
      } else {
        const made = await api.music.createRelease({ title: title.trim(), kind });
        const failed: string[] = [];
        if (art) await api.music.artwork(made.id, art).catch((e) => failed.push(`Artwork: ${e.message}`));
        for (let i = 0; i < songs.length; i++) {
          setMsg(`Uploading song ${i + 1} of ${songs.length}… keep this page open.`);
          await api.music.addTrack(made.id, songs[i]).catch((e) => failed.push(`${songs[i].name}: ${e.message}`));
        }
        setMade(made.id);
        setSongs([]);
        setArt(null);
        setMsg(failed.length ? `Release created, but some files didn't upload. Add them again below. ${failed.join(" · ")}`
          : "Release created as a draft, so only you can see it. Add artwork and say who wrote the songs below, then press Release it.");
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
      {fromMazzy && link === fromMazzy.link && (
        <p className="mb-4 rounded-xl border border-[#E8629A]/40 bg-[#E8629A]/10 px-4 py-3 text-sm text-[#F3C2D7]">
          Sent from Mazzy. Check the title and type, then tap <b>Bring it over</b>.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <div className="contents" role="tablist">
        {(ios ? IOS_SOURCES : SOURCES).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={mode === k} disabled={busy} onClick={() => { setMode(k); if (k === "files" && !songs.length) picker.current?.click(); }}
                  className={`rounded-full px-4 py-1.5 text-sm ${mode === k ? "bg-[#E8629A] text-black font-bold" : "border border-white/15 text-[#B9BDD0]"}`}>{l}</button>
        ))}
        </div>
        {/* A new tab, so anything already filled in here stays put */}
        <a href={`${BOX}/browse?record`} target="_blank" rel="noopener"
           className="inline-flex items-center gap-2 rounded-full border border-[#FF3D5A] px-4 py-1.5 text-sm font-bold text-[#FF6B81] hover:bg-[#FF3D5A] hover:text-white">
          <span className="h-2.5 w-2.5 rounded-full bg-current" aria-hidden="true" />Record a demo<span className="sr-only"> in BazzyBox (new tab)</span>
        </a>
      </div>
      <p className="mt-2 mb-4 text-xs text-[#7A7F96]">Record a demo opens BazzyBox and saves to a Mazzy playlist. When the playlist is ready, send it here from Mazzy.</p>
      <div className="grid md:grid-cols-[1fr_140px] gap-3">
        <Field label="Release title"><input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Type">
          <select className={inputCls} value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="single">Single</option><option value="ep">EP</option><option value="album">Album</option>
          </select>
        </Field>
      </div>
      <input ref={picker} type="file" multiple accept={AUDIO} className="hidden" aria-label="Choose songs"
             onChange={(e) => { pick(e.target.files); e.target.value = ""; }} />
      {mode !== "mazzy" && (
        <div className="mt-4 rounded-xl border border-dashed border-white/15 p-4">
          {STEPS[mode] && (
            <ol className="mb-4 list-decimal pl-5 space-y-1.5 text-sm text-[#D6D8E2]">
              {STEPS[mode]!.map((t) => <li key={t}>{t}</li>)}
            </ol>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Btn type="button" kind="ghost" disabled={busy} onClick={() => picker.current?.click()}>{songs.length ? "+ Add more songs" : STEPS[mode] ? "Open Files" : "Choose songs"}</Btn>
            <label className={`rounded-full px-4 py-2 text-sm border border-white/20 text-[#D6D8E2] cursor-pointer hover:border-white/40 focus-within:border-white ${busy ? "opacity-40 pointer-events-none" : ""}`}>
              {art ? "Change artwork" : "Choose artwork"}
              <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" disabled={busy}
                     onChange={(e) => { if (e.target.files?.[0]) setArt(e.target.files[0]); }} />
            </label>
            {art && <span className="text-xs text-[#B9BDD0] break-all">{art.name}</span>}
          </div>
          <p className="mt-2 text-[11px] text-[#7A7F96]">
            WAV, FLAC, AIFF, MP3, M4A, AAC, OGG, Opus or iPhone voice memos, up to 600 MB each. Artwork: JPG, PNG or WebP, square.
          </p>
          {songs.length > 0 && !busy && (
            <p className="mt-3 text-sm text-[#F3C2D7]">Not uploaded yet. {title.trim() ? "Tap" : "Add a release title above, then tap"} <b>Create release</b> below.</p>
          )}
          {songs.length > 0 && (
            <ol className="mt-3 divide-y divide-white/5">
              {songs.map((f, i) => (
                <li key={`${f.name}-${f.size}`} className="flex items-center gap-3 py-2 text-sm">
                  <span className="w-5 text-right text-xs text-[#7A7F96]">{i + 1}</span>
                  <span className="flex-1 min-w-0 truncate">{f.name}</span>
                  <span className="text-xs text-[#7A7F96]">{size(f.size)}</span>
                  <button type="button" disabled={busy} onClick={() => setSongs(songs.filter((x) => x !== f))} aria-label={`Remove ${f.name}`} className="px-1 text-[#7A7F96] hover:text-[#FF8C8C]">✕</button>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
      {mode === "mazzy" && (
        <div className="mt-3">
          <Field label="Mazzy playlist link" hint={`In BazzyBox, open the playlist in Mazzy and turn on its share link. The songs come over in order and the playlist cover becomes the artwork.`}>
            <input className={inputCls} value={link} placeholder={`${BOX}/p/…`} onChange={(e) => setLink(e.target.value)} />
          </Field>
        </div>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Btn onClick={go} disabled={busy || !title.trim() || (mode === "mazzy" && !link.trim())}>
          {busy ? "Working…" : mode === "mazzy" ? "Bring it over" : songs.length ? `Create release with ${songs.length} song${songs.length > 1 ? "s" : ""}` : "Create release"}
        </Btn>
        <a href={BOX} className="text-xs text-[#B9BDD0] underline hover:text-white">Open BazzyBox</a>
        {msg && <span role="status" className="text-sm text-[#B9BDD0]">{msg}</span>}
      </div>
    </Card>
  );
}

function ReleaseCard({ r, sheets, artistName, onChange, picked = false }: { r: Release; sheets: SplitSheet[]; artistName: string; onChange: () => void; picked?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  const [uploading, setUploading] = useState(0);
  const [meta, setMeta] = useState({ title: r.title, release_date: r.release_date ?? "", label: r.label ?? "", upc: r.upc ?? "", description: r.description ?? "" });
  const [msg, setMsg] = useState("");

  const published = r.status === "published";
  const access = useStudioAccess();
  const isLabel = access === "label";

  async function run(fn: () => Promise<any>) {
    setMsg("");
    try { await fn(); onChange(); } catch (e: any) { setMsg(e.message); }
  }

  async function addFiles(files: FileList | null) {
    if (!files?.length) return;
    const list = byName(files);
    // This release is already out, so new songs would be too: ask before they go up
    if (published && !confirm(`"${r.title}" is out, so ${list.length === 1 ? "this song goes" : "these songs go"} live right away. OK means this is true of ${list.length === 1 ? "it" : "every one"}:\n\n${ownStatement(artistName, access === "owner")}`)) return;
    setUploading(list.length);
    for (const f of list) {
      try { await api.music.addTrack(r.id, f, "", published ? SONGWRITING_TERMS : ""); } catch (e: any) { setMsg(`${f.name}: ${e.message}`); }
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

  const held = !isLabel && !!r.label_release;                          // the label releases it, takes it down and adds songs
  return (
    <Card
      title={r.title}
      sub={`${r.kind === "ep" ? "EP" : r.kind} · ${r.tracks.length} songs · ${r.status === "importing" ? "importing from Mazzy…" : r.status}`}
      right={
        <div className="flex gap-2">
          {published && !isLabel && (picked
            ? <Btn kind="ghost" title="Shown as the Artist pick on your page. Click to unpin." onClick={() => run(() => api.music.setPick({}))}>📌 Artist pick ✓</Btn>
            : <Btn kind="ghost" title="Pin this as the Artist pick on your page" onClick={() => {
                const note = prompt("A short note for your pick (optional), e.g. \"New album out now\"", "") ?? null;
                if (note !== null) run(() => api.music.setPick({ kind: "release", id: r.id, note }));
              }}>📌 Pin as pick</Btn>)}
          {held ? <span className="self-center rounded-full bg-[#5B9BFF]/15 px-3 py-1 text-xs font-semibold text-[#8FBBFF]">Released by {r.label_release}</span>
            : published ? <Btn kind="ghost" onClick={() => run(() => api.music.publish(r.id, false))}>Unpublish</Btn>
            : <Btn onClick={() => run(() => api.music.publish(r.id, true))} disabled={r.status === "importing" || (r.tracks.length > 0 && !allOwned(r))}
                   title={r.tracks.length > 0 && !allOwned(r) ? "First say who wrote each song, below" : undefined}>Release it</Btn>}
        </div>
      }
    >
      <div className="grid md:grid-cols-[160px_1fr] gap-5">
        <div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {r.artwork_url ? <img src={r.artwork_url} alt="" className="w-40 h-40 rounded-lg object-cover" /> : <div className="w-40 h-40 rounded-lg bg-[#07070A] border border-dashed border-white/15 grid place-items-center text-xs text-[#7A7F96]">No artwork</div>}
          <label className="mt-2 block text-xs text-[#E8629A] cursor-pointer hover:underline">
            {r.artwork_url ? "Replace artwork" : "Add artwork"}
            <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden"
                   onChange={(e) => e.target.files?.[0] && run(() => api.music.artwork(r.id, e.target.files![0]))} />
          </label>
          <p className="text-[10px] text-[#7A7F96] mt-1">Square, 3000×3000 is best.</p>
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
            {!published && !held && <Btn kind="danger" onClick={() => confirm(`Delete "${r.title}"?`) && run(() => api.music.deleteRelease(r.id))}>Delete</Btn>}
          </div>
        </div>
      </div>

      <ReleaseCredits r={r} artistName={artistName} songOpen={!!open} onSaved={onChange} />

      <SongwriterCheck r={r} artistName={artistName} onSaved={onChange} />

      <ol className="mt-6 divide-y divide-white/5 rounded-xl border border-white/8">
        {r.tracks.length > 0 && (
          <li className="px-3 py-2 text-[11px] text-[#7A7F96]">Click a song to fill in its codes, copyright, credits, publishing and splits.</li>
        )}
        {r.tracks.map((t, i) => {
          const done = [!!t.isrc, !!(t.p_line || t.c_line), t.credits.length > 1, t.publishing.length > 0, t.splits.length > 0];
          const isOpen = open === t.id;
          return (
          <li key={t.id}>
            <div
              role="button"
              tabIndex={0}
              aria-expanded={isOpen}
              onClick={() => setOpen(isOpen ? null : t.id)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOpen(isOpen ? null : t.id); } }}
              className={`flex items-center gap-2 px-3 py-3 cursor-pointer select-none transition-colors ${isOpen ? "bg-[#E8629A]/10" : "hover:bg-white/[0.04]"}`}
            >
              <div className="flex flex-col text-[10px] text-[#7A7F96]" onClick={(e) => e.stopPropagation()}>
                <button onClick={() => move(i, -1)} aria-label="Move up" className="hover:text-white">▲</button>
                <button onClick={() => move(i, 1)} aria-label="Move down" className="hover:text-white">▼</button>
              </div>
              <span className="w-5 text-right text-xs font-mono text-[#7A7F96]">{i + 1}</span>
              <span className={`flex-1 min-w-0 text-sm truncate ${isOpen ? "text-[#E8629A] font-semibold" : "font-medium"}`}>{t.title}</span>
              <span className="hidden sm:flex items-center gap-1.5 text-[10px] text-[#7A7F96]" title="Codes · Copyright · Credits · Publishing · Splits">
                {["ISRC", "©", "Credits", "Pub", "Split"].map((l, k) => (
                  <span key={l} className={`rounded px-1.5 py-0.5 ${done[k] ? "bg-[#3DCC7E]/15 text-[#3DCC7E]" : "bg-white/5"}`}>{l}</span>
                ))}
              </span>
              <span className="w-11 text-right text-xs font-mono text-[#7A7F96]">{fmtTime(t.duration_sec)}</span>
              <span className="text-[#B9BDD0] text-xs w-4 text-center">{isOpen ? "▴" : "▾"}</span>
              {!published && !held && (
                <button onClick={(e) => { e.stopPropagation(); if (confirm(`Remove "${t.title}"?`)) run(() => api.music.deleteTrack(t.id)); }}
                        aria-label="Remove song" className="text-[#7A7F96] hover:text-[#FF8C8C] px-1">✕</button>
              )}
            </div>
            {isOpen && (
              <TrackEditor track={t} artistName={artistName} onClose={() => setOpen(null)}
                           sheet={sheets.find((s) => s.app === "music" && s.source_ref === t.id && s.owner) ?? null} onSaved={onChange} />
            )}
          </li>
          );
        })}
        {!held && <li className="px-3 py-3">
          <label className="text-sm text-[#E8629A] cursor-pointer hover:underline">
            {uploading ? `Uploading… ${uploading} left` : "+ Add songs (WAV, FLAC, AIFF, MP3, M4A)"}
            <input type="file" multiple accept={AUDIO} className="hidden" disabled={!!uploading}
                   onChange={(e) => addFiles(e.target.files)} />
          </label>
        </li>}
      </ol>
      {msg && <p className="mt-3 text-sm text-[#FF8C8C]">{msg}</p>}
    </Card>
  );
}

export function ReleasesEditor({ artist, sheets, onChange, fromMazzy, onSent, canAdd = true }: { artist: ArtistPage; sheets: SplitSheet[]; onChange: () => void; fromMazzy?: FromMazzy | null; onSent?: () => void; canAdd?: boolean }) {
  return (
    <div className="space-y-6">
      {!fromMazzy && canAdd && <CatalogImport onDone={onChange} />}
      {canAdd && <NewRelease releases={artist.releases} onDone={onChange} fromMazzy={fromMazzy} onSent={onSent} />}
      {artist.releases.map((r) => <div key={r.id} id={`release-${r.id}`} className="scroll-mt-24"><ReleaseCard key={`${r.id}-${r.tracks.length}-${r.status}`} r={r} sheets={sheets} artistName={artist.name} onChange={onChange} picked={artist.pick?.kind === "release" && artist.pick.id === r.id} /></div>)}
    </div>
  );
}
