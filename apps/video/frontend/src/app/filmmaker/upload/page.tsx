"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, BoxPublishResult } from "@/lib/api";
import { useStore } from "@/store/useStore";

/** Publish to Bazzy TV from BazzyBox. BazzyBox's Publish button opens this page with ?box=<link>&title=…&dest=…
 *  Bazzy TV copies the video from the link, converts it and sends it to review before it goes live. */

type Dest = "live_concerts" | "films";
const FILM_CATEGORIES: [string, string][] = [
  ["new_releases", "New Releases"], ["documentary", "Documentary"], ["crime", "True Crime"], ["horror", "Horror"],
  ["comedy", "Comedy"], ["romance", "Romance"], ["classics", "Classics"], ["anime", "Anime"],
];
const BOX_URL = process.env.NEXT_PUBLIC_BOX_URL || "https://box.bazzy.tv";

const field = "w-full px-3 py-2 rounded-lg bg-[#0B0D14] border border-white/10 text-sm text-white focus:border-[#D4A373] outline-none";

type Song = { index: number; title: string; name: string };
const isShareLink = (s: string) => /^https:\/\/[^/]+\/p\/[\w-]{8,}\/?$/.test(s.trim());

/** A BazzyBox folder's name → who and when: "Chris Rob - 2026-05-02" or "05.02.26 Chris Rob". US date order. */
function fromFolderName(name: string): { artist: string; date: string } {
  const iso = name.match(/(20\d\d)[-._ ](\d{1,2})[-._ ](\d{1,2})(?!\d)/);
  const us = iso ? null : name.match(/(?<!\d)(\d{1,2})[-._/ ](\d{1,2})[-._/ ]((?:20)?\d\d)(?!\d)/);
  const [y, m, d] = iso ? [iso[1], iso[2], iso[3]] : us ? [us[3].length === 2 ? `20${us[3]}` : us[3], us[1], us[2]] : ["", "", ""];
  const real = +m >= 1 && +m <= 12 && +d >= 1 && +d <= 31;
  const found = (iso ?? us)?.[0];
  const artist = (real && found ? name.replace(found, " ") : name).replace(/[_\s]+/g, " ").replace(/^[\s\-–.]+|[\s\-–.]+$/g, "").trim();
  return { artist, date: real ? `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}` : "" };
}

const REPLAY_MIN = 500;   // the least a paid recorded show can cost, in credits ($5)

export default function PublishFromBoxPage() {
  const router = useRouter();
  const { hydrated, isAuthenticated, role } = useStore();
  const [link, setLink] = useState("");
  const [dest, setDest] = useState<Dest>("live_concerts");
  const [title, setTitle] = useState("");
  const [synopsis, setSynopsis] = useState("");
  const [performer, setPerformer] = useState("");
  const [venue, setVenue] = useState("");
  const [showDate, setShowDate] = useState("");
  const [category, setCategory] = useState("new_releases");
  const [rent, setRent] = useState(REPLAY_MIN);
  const [buy, setBuy] = useState(800);
  const [isFree, setIsFree] = useState(false);
  // A show cut up by song: every video in the link, in set order
  const [songs, setSongs] = useState<Song[]>([]);
  const [isos, setIsos] = useState<string[]>([]);
  const [asShow, setAsShow] = useState(false);
  const [firstFree, setFirstFree] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<BoxPublishResult | null>(null);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setLink(q.get("box") ?? "");
    setTitle(q.get("title") ?? "");
    if (q.get("dest") === "films") setDest("films");
    if (q.get("set") === "1") {
      const f = fromFolderName(q.get("title") ?? "");
      if (f.artist) { setPerformer(f.artist); setTitle(f.artist); }
      setShowDate(f.date);
    }
  }, []);

  // Recorded shows start at the replay price; films at $2
  useEffect(() => {
    setRent((r) => (dest === "films" ? (r === REPLAY_MIN ? 200 : r) : Math.max(r, REPLAY_MIN)));
  }, [dest]);
  const minPrice = dest === "live_concerts" && !isFree ? REPLAY_MIN : 0;

  // More than one video in the link: it's a show cut up by song
  useEffect(() => {
    setSongs([]); setIsos([]); setAsShow(false);
    if (!hydrated || !isAuthenticated || !isShareLink(link)) return;
    let off = false;
    api.titles.boxVideos(link.trim()).then((v) => {
      if (off) return;
      const finals = v.filter((x) => !x.iso);
      setSongs(finals.map(({ index, title, name }) => ({ index, title, name })));
      setIsos(v.filter((x) => x.iso).map((x) => x.name));
      setAsShow(v.length > 1);
    }).catch((e) => { if (!off) setError((e as Error).message); });
    return () => { off = true; };
  }, [link, hydrated, isAuthenticated]);

  const set = asShow && dest === "live_concerts";
  const move = (i: number, by: number) => setSongs((s) => {
    const n = [...s];
    if (!n[i + by]) return s;
    [n[i], n[i + by]] = [n[i + by], n[i]];
    return n;
  });

  useEffect(() => {
    if (hydrated && !isAuthenticated) {
      router.push(`/auth/login?redirect=${encodeURIComponent(window.location.pathname + window.location.search)}`);
    }
  }, [hydrated, isAuthenticated, router]);

  const canFilm = role === "filmmaker" || role === "admin";

  async function publish(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setDone(await api.titles.publishFromBox({
        url: link.trim(), title: title.trim(), synopsis, destination: dest,
        ...(dest === "films" ? { category } : { performer_name: performer, venue, show_date: showDate || undefined }),
        rent_credits: rent, buy_credits: buy, is_free: isFree,
        ...(set ? { songs: songs.map(({ index, title }) => ({ index, title })), first_song_free: firstFree } : {}),
      }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!hydrated || !isAuthenticated) return null;

  if (done) {
    return (
      <div className="max-w-xl mx-auto px-6 py-20 text-center">
        <p className="text-5xl mb-4">{done.destination === "live_concerts" ? "🎤" : "🎬"}</p>
        <h1 className="text-2xl font-black mb-3">On its way to Bazzy TV</h1>
        <p className="text-[#B9BDD0] mb-8">
          “{title}” is copying over from BazzyBox now{set ? `, ${songs.length} songs one after another` : ""}. Once it’s converted it goes to review, then
          {done.destination === "live_concerts" ? " into the Live Concerts row." : " into the catalog."} The file stays in your BazzyBox.
        </p>
        <div className="flex justify-center gap-3">
          <a href="/filmmaker" className="px-6 py-2.5 rounded-full bg-[#D4A373] text-black font-bold text-sm">Your titles</a>
          <a href={BOX_URL} className="px-6 py-2.5 rounded-full border border-white/15 text-sm font-semibold">Back to BazzyBox</a>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto px-6 py-12">
      <h1 className="text-3xl font-black mb-2">Publish to Bazzy TV</h1>
      <p className="text-[#B9BDD0] mb-8">
        From your BazzyBox. Bazzy TV copies the video, converts it for streaming and sends it to review before it goes live.
      </p>

      {!link && (
        <div className="mb-8 p-5 rounded-xl bg-[#111118] border border-white/8 text-sm text-[#B9BDD0]">
          Open <a className="text-[#D4A373] font-semibold" href={BOX_URL}>BazzyBox</a>, right-click a video and choose
          <b className="text-white"> Publish…</b> It comes back here with the video ready to go. Or paste a BazzyBox share link below.
        </div>
      )}

      <form onSubmit={publish} className="space-y-6">
        <div className="grid grid-cols-2 gap-3">
          {([["live_concerts", "🎤 Live Concerts", "A recorded show"], ["films", "🎬 Films", "Features, shorts, docs"]] as const).map(([v, label, sub]) => (
            <button type="button" key={v} onClick={() => setDest(v)}
              className={`p-4 rounded-xl border text-left transition-colors ${dest === v ? "border-[#D4A373] bg-[#D4A373]/10" : "border-white/10 hover:border-white/25"}`}>
              <p className="font-bold">{label}</p>
              <p className="text-xs text-[#7A8095]">{sub}</p>
            </button>
          ))}
        </div>
        {dest === "films" && !canFilm && (
          <p className="text-sm text-[#F7B84F]">Films need a filmmaker account. Concerts can be published from any account.</p>
        )}

        <label className="block text-sm"><span className="text-[#7A8095]">BazzyBox link</span>
          <input className={field} value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://box.bazzy.tv/p/…" required />
        </label>
        <label className="block text-sm"><span className="text-[#7A8095]">Title</span>
          <input className={field} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} required />
        </label>
        <label className="block text-sm"><span className="text-[#7A8095]">Description</span>
          <textarea className={field} rows={4} value={synopsis} onChange={(e) => setSynopsis(e.target.value)} maxLength={4000} />
        </label>

        {set && (
          <fieldset className="rounded-xl border border-white/10 p-4">
            <legend className="px-2 text-sm font-bold">The set · {songs.length} songs</legend>
            <p className="text-xs text-[#7A8095] mb-3">One card and one ticket for the whole show. Fix any names and put them in set order.</p>
            <ol className="space-y-2">
              {songs.map((s, i) => (
                <li key={s.index} className="flex items-center gap-2">
                  <span className="w-6 text-right text-sm font-bold text-[#D4A373] tabular-nums">{i + 1}</span>
                  <input className={field} value={s.title} maxLength={200} title={s.name} aria-label={`Song ${i + 1} name`}
                    onChange={(e) => setSongs((all) => all.map((x) => (x.index === s.index ? { ...x, title: e.target.value } : x)))} />
                  <button type="button" aria-label={`Move ${s.title} up`} disabled={i === 0} onClick={() => move(i, -1)} className="px-2 py-2 disabled:opacity-25">↑</button>
                  <button type="button" aria-label={`Move ${s.title} down`} disabled={i === songs.length - 1} onClick={() => move(i, 1)} className="px-2 py-2 disabled:opacity-25">↓</button>
                  <button type="button" aria-label={`Leave out ${s.title}`} onClick={() => setSongs((all) => all.filter((x) => x.index !== s.index))} className="px-2 py-2 text-[#FF6B6B]">✕</button>
                </li>
              ))}
            </ol>
          </fieldset>
        )}
        {isos.length > 0 && (
          <p className="text-sm text-[#F7B84F]">Left out, single-camera ISO: {isos.join(", ")}</p>
        )}

        {dest === "live_concerts" ? (
          <div className="grid sm:grid-cols-3 gap-3">
            <label className="block text-sm"><span className="text-[#7A8095]">Artist</span>
              <input className={field} value={performer} onChange={(e) => setPerformer(e.target.value)} placeholder="Your name" />
            </label>
            <label className="block text-sm"><span className="text-[#7A8095]">Venue</span>
              <input className={field} value={venue} onChange={(e) => setVenue(e.target.value)} placeholder="The Greenhouse" />
            </label>
            <label className="block text-sm"><span className="text-[#7A8095]">Show date</span>
              <input type="date" className={field} value={showDate} onChange={(e) => setShowDate(e.target.value)} />
            </label>
          </div>
        ) : (
          <label className="block text-sm"><span className="text-[#7A8095]">Category</span>
            <select className={field} value={category} onChange={(e) => setCategory(e.target.value)}>
              {FILM_CATEGORIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
        )}

        <div className="grid grid-cols-3 gap-3 items-end">
          <label className="block text-sm"><span className="text-[#7A8095]">Rent (credits{minPrice ? ", $5 minimum" : ""})</span>
            <input type="number" min={minPrice} className={field} value={rent} disabled={isFree} onChange={(e) => setRent(+e.target.value)} />
          </label>
          <label className="block text-sm"><span className="text-[#7A8095]">Buy (credits)</span>
            <input type="number" min={0} className={field} value={buy} disabled={isFree} onChange={(e) => setBuy(+e.target.value)} />
          </label>
          <label className="flex items-center gap-2 text-sm pb-2">
            <input type="checkbox" checked={isFree} onChange={(e) => setIsFree(e.target.checked)} /> Free to watch
          </label>
        </div>

        {set && !isFree && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={firstFree} onChange={(e) => setFirstFree(e.target.checked)} /> First song free, as a preview
          </label>
        )}

        {error && <p className="text-sm text-[#FF6B6B]">{error}</p>}
        <button disabled={busy || (set && songs.length === 0) || (dest === "films" && !canFilm)}
          className="w-full py-3 rounded-full bg-[#D4A373] text-black font-black disabled:opacity-50">
          {busy ? "Publishing…" : dest === "live_concerts" ? "Publish to Live Concerts" : "Publish film"}
        </button>
      </form>
    </div>
  );
}
