"use client";
import { useState } from "react";
import { api, ArtistPage } from "@/lib/api";
import { Btn, Card, Field, inputCls } from "./ui";

export function PressEditor({ artist, onChange }: { artist: ArtistPage; onChange: () => void }) {
  const blankReview = { outlet: "", author: "", headline: "", excerpt: "", url: "", rating: "", published_on: "", release_id: "" };
  const [rv, setRv] = useState(blankReview);
  const [vd, setVd] = useState({ title: "", kind: "music_video", url: "", thumbnail: "" });
  const [msg, setMsg] = useState("");

  async function run(fn: () => Promise<any>, reset?: () => void) {
    setMsg("");
    try { await fn(); reset?.(); onChange(); } catch (e: any) { setMsg(e.message); }
  }

  const links = artist.videos.filter((v) => v.source === "link");
  const shows = artist.videos.filter((v) => v.source === "bazzy_live");

  return (
    <div className="space-y-6">
      <Card title="Reviews" sub="Recent press on your singles and albums. Fans see them under “Reviews”. Keep excerpts short and link to the full review.">
        <ul className="space-y-2 mb-5">
          {artist.reviews.map((r) => (
            <li key={r.id} className="flex items-start justify-between gap-3 rounded-lg border border-white/8 px-3 py-2">
              <div className="text-sm min-w-0">
                <span className="text-[#E8629A] font-semibold">{r.outlet}</span>{r.rating && <span className="ml-2 font-mono text-[#F5C842]">{r.rating}</span>}
                {r.headline && <div className="truncate">{r.headline}</div>}
              </div>
              <button onClick={() => run(() => api.music.deleteReview(r.id))} className="text-[#5A607A] hover:text-[#FF8C8C]" aria-label="Remove review">✕</button>
            </li>
          ))}
        </ul>
        <div className="grid md:grid-cols-3 gap-3">
          <Field label="Outlet"><input className={inputCls} value={rv.outlet} placeholder="OffBeat, Pitchfork…" onChange={(e) => setRv({ ...rv, outlet: e.target.value })} /></Field>
          <Field label="Writer"><input className={inputCls} value={rv.author} onChange={(e) => setRv({ ...rv, author: e.target.value })} /></Field>
          <Field label="Date"><input type="date" className={inputCls} value={rv.published_on} onChange={(e) => setRv({ ...rv, published_on: e.target.value })} /></Field>
          <div className="md:col-span-2"><Field label="Headline"><input className={inputCls} value={rv.headline} onChange={(e) => setRv({ ...rv, headline: e.target.value })} /></Field></div>
          <Field label="Rating"><input className={inputCls} value={rv.rating} placeholder="8.4 / 10" onChange={(e) => setRv({ ...rv, rating: e.target.value })} /></Field>
          <div className="md:col-span-2"><Field label="Link to the review"><input className={inputCls} value={rv.url} placeholder="https://…" onChange={(e) => setRv({ ...rv, url: e.target.value })} /></Field></div>
          <Field label="About">
            <select className={inputCls} value={rv.release_id} onChange={(e) => setRv({ ...rv, release_id: e.target.value })}>
              <option value="">The artist</option>
              {artist.releases.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
            </select>
          </Field>
          <div className="md:col-span-3"><Field label="Short excerpt" hint="A line or two, under 600 characters."><textarea maxLength={600} className={`${inputCls} min-h-[60px]`} value={rv.excerpt} onChange={(e) => setRv({ ...rv, excerpt: e.target.value })} /></Field></div>
        </div>
        <Btn className="mt-3" disabled={!rv.outlet.trim()}
             onClick={() => run(() => api.music.addReview({ ...rv, published_on: rv.published_on || null, release_id: rv.release_id || null }), () => setRv(blankReview))}>
          Add review
        </Btn>
      </Card>

      <Card title="Music videos & concerts" sub="YouTube, Vimeo, or a direct .mp4 / .m3u8 link. Your BazzyLive shows show up on your page by themselves.">
        <ul className="space-y-2 mb-5">
          {links.map((v) => (
            <li key={v.id} className="flex items-center justify-between gap-3 rounded-lg border border-white/8 px-3 py-2 text-sm">
              <span className="truncate">{v.title} <span className="text-[#5A607A]">· {v.kind === "concert" ? "concert" : "music video"}</span></span>
              <button onClick={() => run(() => api.music.deleteVideo(v.id))} className="text-[#5A607A] hover:text-[#FF8C8C]" aria-label="Remove video">✕</button>
            </li>
          ))}
          {shows.map((v) => (
            <li key={v.id} className="flex items-center justify-between gap-3 rounded-lg border border-white/5 px-3 py-2 text-sm text-[#A0A8C0]">
              <span className="truncate">{v.title} <span className="text-[#E05252]">· BazzyLive</span></span>
            </li>
          ))}
        </ul>
        <div className="grid md:grid-cols-[1fr_160px] gap-3">
          <Field label="Title"><input className={inputCls} value={vd.title} onChange={(e) => setVd({ ...vd, title: e.target.value })} /></Field>
          <Field label="Type">
            <select className={inputCls} value={vd.kind} onChange={(e) => setVd({ ...vd, kind: e.target.value })}>
              <option value="music_video">Music video</option><option value="concert">Concert</option>
            </select>
          </Field>
          <Field label="Link"><input className={inputCls} value={vd.url} placeholder="https://youtu.be/…" onChange={(e) => setVd({ ...vd, url: e.target.value })} /></Field>
          <Field label="Thumbnail (optional)"><input className={inputCls} value={vd.thumbnail} onChange={(e) => setVd({ ...vd, thumbnail: e.target.value })} /></Field>
        </div>
        <Btn className="mt-3" disabled={!vd.title.trim() || !vd.url.trim()}
             onClick={() => run(() => api.music.addVideo(vd), () => setVd({ title: "", kind: "music_video", url: "", thumbnail: "" }))}>
          Add video
        </Btn>
      </Card>
      {msg && <p className="text-sm text-[#FF8C8C]">{msg}</p>}
    </div>
  );
}
