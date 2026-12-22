import type { Metadata } from "next";
import Link from "next/link";
import { LISTENING_TERMS } from "@/lib/terms";

export const metadata: Metadata = { title: "Listening terms — Bazzy Music" };

/** What a listen or a purchase covers, and what needs a sync license. */
export default function TermsPage() {
  return (
    <article className="max-w-2xl mx-auto px-4 md:px-8 py-12 text-[#C8CEE0] leading-relaxed space-y-5">
      <h1 className="text-3xl font-black text-white">Listening terms</h1>
      <p className="text-lg text-white">Listening on Bazzy is for personal enjoyment. Using a song in anything you make or sell takes a sync license.</p>

      <h2 className="text-xl font-bold text-white pt-4">When you play or buy a song</h2>
      <p>
        You receive a limited, nonexclusive, nontransferable license to stream the recording on Bazzy for personal, noncommercial enjoyment.
        A purchase keeps the song in your Bazzy library to stream. It does not include a download, and it does not transfer ownership of the
        recording or the composition.
      </p>
      <p>
        No right is granted to synchronize, publicly perform, reproduce, distribute, adapt, sample or sublicense the recording or the
        composition. All rights not expressly granted are reserved by the artist and rights holders.
      </p>

      <h2 className="text-xl font-bold text-white pt-4">When you want to use a song</h2>
      <p>
        Video, film, ads, social posts, podcasts, games and business use need a sync license. Open the song&apos;s credits and choose
        “License now” or “Sync this song” where the artist offers it. The master can be downloaded only with a completed license, and each
        license covers only the project, media, territory and term it states. All other uses require a separate license.
      </p>

      <p className="text-sm text-[#7A7F96] pt-4">Version {LISTENING_TERMS}. <Link href="/artists" className="underline">Back to the music</Link></p>
    </article>
  );
}
