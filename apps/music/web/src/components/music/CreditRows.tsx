"use client";
import type { ReactNode } from "react";
import Link from "next/link";
import { ArtistCard, Track } from "@/lib/api";
import { byRole } from "@/lib/credits";
import { CreditContact } from "./CreditContact";

const same = (a: string, b?: string) => !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** The small caps label every part of the credits uses. */
export function Label({ children }: { children: ReactNode }) {
  return <div className="text-[11px] leading-4 uppercase tracking-[0.14em] text-[#8A8FA6]">{children}</div>;
}

/** Role above, names below, a hairline between. `columns` puts them side by side where there's room. */
export function CreditRows({ track, columns = false, artist, hideArtistRole = false }: {
  track: Track; columns?: boolean; artist?: ArtistCard; hideArtistRole?: boolean;
}) {
  // The page already names the artist: don't say it again above their vocals.
  const rows = byRole(track.credits).filter((r) => !(hideArtistRole && r.role === "Artist" && r.people.every((p) => same(p.name, artist?.name))));
  return (
    <dl className={columns ? "grid sm:grid-cols-2 gap-x-10" : ""}>
      {rows.map((r) => (
        <div key={r.role} className="py-3.5 border-b border-white/[0.07]">
          <dt><Label>{r.role}</Label></dt>
          <dd className="mt-1.5 text-[15px] leading-6 font-medium text-white">
            {r.people.map((p, i) => (
              <span key={i}>
                {/* The artist's own name goes to their page; anyone else on Bazzy opens a way to reach them. */}
                {artist && same(p.name, artist.name) ? (
                  <Link href={`/a/${artist.slug}`} className="text-[#5B9BFF] underline decoration-[#5B9BFF]/40 decoration-1 underline-offset-[5px] hover:text-[#8DB8FF] hover:decoration-[#8DB8FF]">{p.name}</Link>
                ) : p.member_id ? <CreditContact credit={p} trackId={track.id} trackTitle={track.title} /> : p.name}
                {i < r.people.length - 1 && ", "}
              </span>
            ))}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Name on the left, share on the right: publishing and splits read the same way. */
function ShareRow({ name, detail, percent }: { name: string; detail?: string; percent: number }) {
  return (
    <li className="py-3 border-b border-white/[0.07] flex items-baseline gap-4">
      <div className="min-w-0 flex-1">
        <div className="text-[15px] leading-6 font-medium text-white">{name}</div>
        {detail && <div className="text-xs text-[#8A8FA6] mt-0.5">{detail}</div>}
      </div>
      <div className="text-sm tabular-nums text-[#C9CEDD]">{percent}%</div>
    </li>
  );
}

export function Publishing({ track, columns = false }: { track: Track; columns?: boolean }) {
  if (!track.publishing.length) return null;
  return (
    <section>
      <Label>Publishing</Label>
      <ul className={`mt-1 ${columns ? "grid sm:grid-cols-2 gap-x-10" : ""}`}>
        {track.publishing.map((p, i) => (
          <ShareRow key={i} name={p.publisher} percent={p.percent}
                    detail={[p.company, p.pro, p.ipi && `IPI ${p.ipi}`].filter(Boolean).join(" · ")} />
        ))}
      </ul>
    </section>
  );
}

export function Splits({ track, columns = false }: { track: Track; columns?: boolean }) {
  if (!track.splits.length) return null;
  return (
    <section>
      <Label>Who&apos;s paid from every listen</Label>
      <ul className={`mt-1 ${columns ? "grid sm:grid-cols-2 gap-x-10" : ""}`}>
        {track.splits.map((s, i) => <ShareRow key={i} name={s.name} detail={s.role} percent={s.percent} />)}
      </ul>
    </section>
  );
}

/** The legal line at the foot of a song. */
export function SongFacts({ track }: { track: Track }) {
  const facts = [track.p_line && `℗ ${track.p_line}`, track.c_line && `© ${track.c_line}`,
    track.isrc && `ISRC ${track.isrc}`, track.iswc && `ISWC ${track.iswc}`].filter(Boolean) as string[];
  if (!facts.length) return null;
  return <p className="text-xs leading-5 text-[#8A8FA6]">{facts.join("  ·  ")}</p>;
}

export function OnBazzyNote({ tracks }: { tracks: Track[] }) {
  if (!tracks.some((t) => t.credits.some((c) => c.member_id))) return null;
  return (
    <p className="text-xs text-[#8A8FA6]">
      Names in <span className="text-[#5B9BFF] underline decoration-[#5B9BFF]/40 decoration-1 underline-offset-[5px]">blue</span> are on Bazzy. Tap one to message or hire them.
    </p>
  );
}
