"use client";
import { useState, type ReactNode } from "react";
import { ArtistCard, Track } from "@/lib/api";
import { CreditRows, OnBazzyNote, Publishing, SongFacts, Splits } from "./CreditRows";

/** The credits that open under a song: who made it, then publishing and splits one tap away. */
export function SongCredits({ track, artist, actions }: { track: Track; artist?: ArtistCard; actions?: ReactNode }) {
  const [money, setMoney] = useState(false);
  const hasMoney = track.publishing.length > 0 || track.splits.length > 0;
  return (
    <div className="px-4 md:px-8 pt-5 pb-7 bg-black/30 border-t border-white/5">
      {actions && <div className="flex flex-wrap items-center gap-2 mb-4">{actions}</div>}
      {track.credits.length > 0 ? <CreditRows track={track} artist={artist} columns /> : <p className="text-sm text-[#8A8FA6]">No credits added yet.</p>}

      {hasMoney && (
        <button onClick={() => setMoney(!money)} aria-expanded={money}
                className="mt-6 text-sm font-semibold text-white hover:text-[#E8629A]">
          Publishing and splits {money ? "▴" : "▾"}
        </button>
      )}
      {money && <div className="mt-5 space-y-8"><Publishing track={track} columns /><Splits track={track} columns /></div>}

      <div className="mt-6 space-y-3"><OnBazzyNote tracks={[track]} /><SongFacts track={track} /></div>
    </div>
  );
}
