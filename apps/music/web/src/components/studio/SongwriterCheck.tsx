"use client";
import { useState } from "react";
import { api, Release, Track } from "@/lib/api";
import { SONGWRITING_TERMS } from "@/lib/terms";
import { useStudioAccess } from "./access";
import { Btn } from "./ui";

/** The exact statement someone confirms. Changing it means changing SONGWRITING_TERMS here and in the backend. */
export const ownStatement = (artist: string, isArtist: boolean) => !isArtist
  ? `${artist} wrote all of it, words and music, and owns 100% of the song. It isn't a cover, and it has no samples, co-writers or publisher. Bazzy has ${artist}'s permission to stream and sell it.`
  : "I wrote all of it, words and music, and I own 100% of the song. It isn't a cover, and it has no samples, co-writers or publisher. I give Bazzy permission to stream and sell it.";

export const allOwned = (r: Release) => r.tracks.length > 0 && r.tracks.every((t) => t.songwriting?.answer === "own");

/** Who wrote each song. A release can go out only when every song is fully owned by the artist. */
export function SongwriterCheck({ r, artistName, onSaved }: { r: Release; artistName: string; onSaved: () => void }) {
  const isArtist = useStudioAccess() === "owner";
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  if (!r.tracks.length) return null;
  const unanswered = r.tracks.filter((t) => !t.songwriting || t.songwriting.answer === "earlier");
  const others = r.tracks.filter((t) => t.songwriting?.answer === "others");
  const published = r.status === "published";

  async function answer(tracks: Track[], a: "own" | "others") {
    if (a === "others" && published && !confirm(`This takes "${r.title}" down from Bazzy until every song on it is fully owned. Continue?`)) return;
    setBusy(true);
    setMsg("");
    try {
      const done = await api.music.songwriting(r.id, tracks.map((t) => t.id), a, SONGWRITING_TERMS);
      if (done.taken_down) setMsg("Taken down. It's a draft again.");
      onSaved();
    } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }

  return (
    <section aria-label="Who wrote these songs" className="mt-6 rounded-xl border border-white/10 bg-[#07070A] p-4">
      <h4 className="text-sm font-bold">Who wrote these songs?</h4>
      <p className="mt-1 text-xs text-[#B9BDD0]">For now, Bazzy only releases songs the artist fully wrote and owns. Anything else stays a draft.</p>
      <p className="mt-3 text-sm text-[#D6D8E2]"><b>Fully owned</b> means: {ownStatement(artistName, isArtist)}</p>
      <ul className="mt-3 divide-y divide-white/5">
        {r.tracks.map((t) => (
          <li key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5">
            <span className="min-w-0 flex-1 basis-40 truncate text-sm">{t.title}</span>
            <span role="radiogroup" aria-label={`Who wrote ${t.title}`} className="flex gap-2">
              {([["own", "Fully owned"], ["others", "Someone else is involved"]] as const).map(([k, l]) => {
                const on = t.songwriting?.answer === k;
                return (
                  <button key={k} type="button" role="radio" aria-checked={on} disabled={busy} onClick={() => !on && answer([t], k)}
                          className={`rounded-full border px-3 py-1.5 text-xs disabled:opacity-50 ${on ? (k === "own" ? "border-[#3DCC7E] bg-[#3DCC7E]/15 font-bold text-[#3DCC7E]" : "border-[#FFB84D] bg-[#FFB84D]/15 font-bold text-[#FFB84D]") : "border-white/20 text-[#D6D8E2] hover:border-white/40"}`}>{l}</button>
                );
              })}
            </span>
          </li>
        ))}
      </ul>
      {unanswered.length > 1 && (
        <div className="mt-3"><Btn kind="ghost" disabled={busy} onClick={() => answer(unanswered, "own")}>
          {unanswered.length === r.tracks.length ? `All ${unanswered.length} songs are fully owned` : `The other ${unanswered.length} are fully owned`}
        </Btn></div>
      )}
      {others.length > 0 && (
        <p className="mt-3 text-xs text-[#FFB84D]">
          {others.length === 1 ? `“${others[0].title}” is` : `${others.length} songs are`} holding this release back. Remove {others.length === 1 ? "it" : "them"} to release the rest, or keep the draft: nothing is lost.
        </p>
      )}
      {msg && <p role="status" className="mt-2 text-sm text-[#FF8C8C]">{msg}</p>}
    </section>
  );
}
