"use client";
/** The artist's Reviews / Team / Links menus and the sidebar (videos, team, about), shared by artist and release pages. */
import { ArtistPage, Video } from "@/lib/api";
import { Dropdown } from "@/components/music/Dropdown";
import { VideoStage, VideoThumb } from "@/components/music/VideoPlayer";

const SOCIAL_LABEL: Record<string, string> = {
  instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube", x: "X", facebook: "Facebook", threads: "Threads",
  spotify: "Spotify", apple_music: "Apple Music", bandcamp: "Bandcamp", soundcloud: "SoundCloud", website: "Website",
};

export function ArtistMenus({ a, inlineIn }: { a: ArtistPage; inlineIn?: string }) {
  const socials = Object.entries(a.socials);
  const titleOf = (rid: string | null) => a.releases.find((r) => r.id === rid)?.title;
  return (
    <>
      <Dropdown label="Reviews" count={a.reviews.length} wide inlineIn={inlineIn}>
        {a.reviews.length === 0 ? <p className="text-sm text-[#7A7F96]">No reviews yet.</p> : (
          <ul className="space-y-4">
            {a.reviews.map((r) => (
              <li key={r.id} className="border-b border-white/5 pb-4 last:border-0 last:pb-0">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-xs uppercase tracking-wider text-[#E8629A] font-semibold">{r.outlet}</span>
                  <span className="text-[11px] text-[#7A7F96]">
                    {r.rating && <span className="font-mono text-[#F5C842] mr-2">{r.rating}</span>}
                    {r.published_on}
                  </span>
                </div>
                {r.headline && <p className="font-semibold mt-1">{r.headline}</p>}
                {r.excerpt && <p className="text-sm text-[#B9BDD0] mt-1">&ldquo;{r.excerpt}&rdquo;</p>}
                <p className="text-[11px] text-[#7A7F96] mt-1">
                  {[r.author, titleOf(r.release_id) && `on ${titleOf(r.release_id)}`].filter(Boolean).join(" · ")}
                  {r.url && <> · <a href={r.url} target="_blank" rel="noopener noreferrer" className="underline hover:text-white">Read the review ↗</a></>}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Dropdown>
      <Dropdown label="Team" count={a.representation.length} inlineIn={inlineIn}>
        {a.representation.length === 0 ? <p className="text-sm text-[#7A7F96]">No team listed.</p> : (
          <ul className="space-y-3">
            {a.representation.map((r, i) => (
              <li key={i}>
                <div className="text-[11px] uppercase tracking-wider text-[#E8629A]">{r.role}{r.territory ? ` · ${r.territory}` : ""}</div>
                <div className="font-semibold">{r.name}{r.company ? <span className="font-normal text-[#B9BDD0]"> — {r.company}</span> : null}</div>
                <div className="text-xs text-[#B9BDD0] flex flex-wrap gap-x-3">
                  {r.email && <a href={`mailto:${r.email}`} className="hover:text-white underline">{r.email}</a>}
                  {r.phone && <a href={`tel:${r.phone}`} className="hover:text-white">{r.phone}</a>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Dropdown>
      <Dropdown label="Links" count={socials.length} inlineIn={inlineIn}>
        {socials.length === 0 ? <p className="text-sm text-[#7A7F96]">No links yet.</p> : (
          <ul className="grid grid-cols-2 gap-2">
            {socials.map(([k, url]) => (
              <li key={k}>
                <a href={url} target="_blank" rel="noopener noreferrer"
                   className="block rounded-lg border border-white/10 px-3 py-2 text-sm hover:border-[#E8629A] hover:text-[#E8629A]">
                  {SOCIAL_LABEL[k] ?? k} ↗
                </a>
              </li>
            ))}
          </ul>
        )}
      </Dropdown>
    </>
  );
}

export function ArtistSidebar({ a, video, setVideo }: { a: ArtistPage; video: Video | null; setVideo: (v: Video) => void }) {
  return (
    <aside className="space-y-8 lg:sticky lg:top-20 self-start">
      {a.videos.length > 0 && (
        <section>
          <h2 className="text-sm uppercase tracking-wider text-[#B9BDD0] mb-3">Videos & concerts</h2>
          <VideoStage video={video} />
          {a.videos.length > 1 && (
            <div className="mt-4 grid grid-cols-2 gap-3">
              {a.videos.map((v) => <VideoThumb key={v.id} video={v} active={video?.id === v.id} onClick={() => setVideo({ ...v, picked: true })} />)}
            </div>
          )}
        </section>
      )}
      {a.representation.length > 0 && (
        <section>
          <h2 className="text-sm uppercase tracking-wider text-[#B9BDD0] mb-3">Team</h2>
          <ul className="rounded-xl border border-white/8 bg-[#111118] divide-y divide-white/5">
            {a.representation.map((r, i) => (
              <li key={i} className="px-4 py-3">
                <div className="text-[11px] uppercase tracking-wider text-[#E8629A]">{r.role}{r.territory ? ` · ${r.territory}` : ""}</div>
                <div className="font-semibold text-sm">{r.name}{r.company ? <span className="font-normal text-[#B9BDD0]"> — {r.company}</span> : null}</div>
                <div className="text-xs text-[#B9BDD0] flex flex-wrap gap-x-3">
                  {r.email && <a href={`mailto:${r.email}`} className="hover:text-white underline">{r.email}</a>}
                  {r.phone && <a href={`tel:${r.phone}`} className="hover:text-white">{r.phone}</a>}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {a.bio && (
        <section>
          <h2 className="text-sm uppercase tracking-wider text-[#B9BDD0] mb-3">About</h2>
          <p className="text-sm text-[#D6D8E2] whitespace-pre-line leading-relaxed">{a.bio}</p>
        </section>
      )}
    </aside>
  );
}
