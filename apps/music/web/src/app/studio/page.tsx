"use client";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, ArtistPage, MusicConfig, SplitSheet } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { ProfileEditor } from "@/components/studio/ProfileEditor";
import { ReleasesEditor } from "@/components/studio/ReleasesEditor";
import { PressEditor } from "@/components/studio/PressEditor";

const TV = (process.env.NEXT_PUBLIC_BAZZY_TV_URL || "https://video.bazzy.tv").replace(/\/$/, "");
type Tab = "releases" | "profile" | "press";

export default function Studio() {
  const router = useRouter();
  const { hydrated, isAuthenticated } = useStore();
  const [artist, setArtist] = useState<ArtistPage | null | undefined>(undefined);
  const [suggested, setSuggested] = useState("");
  const [earned, setEarned] = useState(0);
  const [cfg, setCfg] = useState<MusicConfig | null>(null);
  const [sheets, setSheets] = useState<SplitSheet[]>([]);
  const [tab, setTab] = useState<Tab>("releases");

  const load = useCallback(async () => {
    const [s, c, sp] = await Promise.all([api.music.studio(), api.music.config(), api.splits.mine().catch(() => [])]);
    setArtist(s.artist);
    setSuggested(s.suggested_name ?? "");
    setEarned(s.earned_credits ?? 0);
    setCfg(c);
    setSheets(sp);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    if (!isAuthenticated) { router.push("/auth/login?redirect=/studio"); return; }
    load().catch(() => setArtist(null));
  }, [hydrated, isAuthenticated, load]);

  // Keep checking while a Mazzy import is copying songs over
  useEffect(() => {
    if (!artist?.releases.some((r) => r.status === "importing")) return;
    const id = setInterval(() => load().catch(() => {}), 4000);
    return () => clearInterval(id);
  }, [artist, load]);

  if (artist === undefined || !cfg) return <div className="h-[70vh] grid place-items-center text-[#5A607A]">Loading your studio…</div>;

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-8 pt-12">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-8">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-[#E8629A]">Artist studio</p>
          <h1 className="text-3xl md:text-4xl font-black">{artist ? artist.name : "Release your music"}</h1>
          <p className="text-sm text-[#A0A8C0] mt-1 max-w-xl">
            Fans pay with Bazzy credits. You keep 80% after the 3% + 7% fees, the same as Bazzy TV filmmakers, paid to your earnings (or your split) the moment they play.
          </p>
        </div>
        {artist && (
          <div className="rounded-2xl border border-white/8 bg-[#12151E] px-5 py-4 text-right">
            <div className="text-xs text-[#A0A8C0]">Paid out from your songs</div>
            <div className="text-2xl font-black font-mono text-[#3DCC7E]">◈ {earned.toLocaleString()}</div>
            <a href={`${TV}/filmmaker`} className="text-xs text-[#A0A8C0] underline hover:text-white">Earnings & cash out on Bazzy TV</a>
          </div>
        )}
      </div>

      {!artist ? (
        <ProfileEditor artist={null} suggested={suggested} cfg={cfg} onSaved={load} />
      ) : (
        <>
          <div className="flex gap-2 mb-6 border-b border-white/8" role="tablist">
            {([["releases", "Releases"], ["profile", "Profile, team & links"], ["press", "Reviews & videos"]] as const).map(([k, l]) => (
              <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                      className={`px-4 py-2.5 text-sm -mb-px border-b-2 ${tab === k ? "border-[#E8629A] text-white font-semibold" : "border-transparent text-[#A0A8C0] hover:text-white"}`}>
                {l}
              </button>
            ))}
          </div>
          {tab === "releases" && <ReleasesEditor artist={artist} sheets={sheets} onChange={load} />}
          {tab === "profile" && <ProfileEditor key={artist.id} artist={artist} cfg={cfg} onSaved={load} />}
          {tab === "press" && <PressEditor artist={artist} onChange={load} />}
        </>
      )}
    </div>
  );
}
