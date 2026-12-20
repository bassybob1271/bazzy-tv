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
  const [rent, setRent] = useState(200);
  const [buy, setBuy] = useState(800);
  const [isFree, setIsFree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<BoxPublishResult | null>(null);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setLink(q.get("box") ?? "");
    setTitle(q.get("title") ?? "");
    if (q.get("dest") === "films") setDest("films");
  }, []);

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
          “{title}” is copying over from BazzyBox now. Once it’s converted it goes to review, then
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
          <label className="block text-sm"><span className="text-[#7A8095]">Rent (credits)</span>
            <input type="number" min={0} className={field} value={rent} disabled={isFree} onChange={(e) => setRent(+e.target.value)} />
          </label>
          <label className="block text-sm"><span className="text-[#7A8095]">Buy (credits)</span>
            <input type="number" min={0} className={field} value={buy} disabled={isFree} onChange={(e) => setBuy(+e.target.value)} />
          </label>
          <label className="flex items-center gap-2 text-sm pb-2">
            <input type="checkbox" checked={isFree} onChange={(e) => setIsFree(e.target.checked)} /> Free to watch
          </label>
        </div>

        {error && <p className="text-sm text-[#FF6B6B]">{error}</p>}
        <button disabled={busy || (dest === "films" && !canFilm)}
          className="w-full py-3 rounded-full bg-[#D4A373] text-black font-black disabled:opacity-50">
          {busy ? "Publishing…" : dest === "live_concerts" ? "Publish to Live Concerts" : "Publish film"}
        </button>
      </form>
    </div>
  );
}
