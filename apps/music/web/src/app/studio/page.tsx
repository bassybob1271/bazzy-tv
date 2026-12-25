"use client";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, ArtistPage, MusicConfig, SplitSheet, TeamAccess, TeamOf } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { ProfileEditor } from "@/components/studio/ProfileEditor";
import { ReleasesEditor, type FromMazzy } from "@/components/studio/ReleasesEditor";
import { PressEditor } from "@/components/studio/PressEditor";
import { MyFans } from "@/components/studio/MyFans";
import { VipStudio } from "@/components/studio/VipStudio";
import { TeamEditor } from "@/components/studio/TeamEditor";
import { PlatformOverview } from "@/components/studio/PlatformOverview";
import { StudioAccess } from "@/components/studio/access";
import { CreditMatches } from "@/components/studio/CreditMatches";
import { LabelOffers } from "@/components/label/LabelOffers";
import { CreditInvites } from "@/components/studio/CreditInvites";
import { Backdrop, Hero, PhotoBackdrop } from "@/components/music/Hero";
import dynamic from "next/dynamic";

// The map needs the browser (Leaflet), so it loads on the client only
const FanMap = dynamic(() => import("@/components/studio/FanMap").then((m) => m.FanMap), {
  ssr: false, loading: () => <div className="h-[540px] rounded-2xl bg-[#0B0D14] grid place-items-center text-[#7A7F96]">Loading your map…</div>,
});

const TV = (process.env.NEXT_PUBLIC_BAZZY_TV_URL || "https://video.bazzy.tv").replace(/\/$/, "");
type Tab = "releases" | "fans" | "contacts" | "vip" | "profile" | "press" | "team" | "platform";
// Which tabs each kind of access sees. The artist (owner) sees them all, the team tab included.
const TABS: [Tab, string][] = [["releases", "Releases"], ["fans", "Fans & tours"], ["contacts", "My fans"], ["vip", "VIP & shows"], ["profile", "Profile & links"],
  ["press", "Reviews & videos"], ["team", "Team"], ["platform", "Platform"]];
const ALLOWED: Record<TeamAccess, Tab[]> = {
  owner: ["releases", "fans", "contacts", "vip", "profile", "press", "team"],
  full: ["releases", "fans", "contacts", "vip", "profile", "press"],
  shows: ["fans", "vip"],
  sync: ["fans"],
  staff: ["fans", "contacts", "vip", "releases", "profile", "press"],
  demo: ["fans", "contacts"],
  label: [],   // labels work from /label
};

/** BazzyBox's "Send to Bazzy Music" opens /studio?mazzy=<share link>&title=…&kind=single|ep|album. */
function readFromMazzy(): FromMazzy | null {
  if (typeof window === "undefined") return null;
  const q = new URLSearchParams(window.location.search);
  const link = q.get("mazzy")?.trim();
  if (!link) return null;
  const kind = q.get("kind") ?? "";
  return { link, title: (q.get("title") ?? "").slice(0, 200), kind: ["single", "ep", "album"].includes(kind) ? kind : "album" };
}

export default function Studio() {
  const router = useRouter();
  const { hydrated, isAuthenticated } = useStore();
  const [artist, setArtist] = useState<ArtistPage | null | undefined>(undefined);
  const [suggested, setSuggested] = useState("");
  const [earned, setEarned] = useState(0);
  const [cfg, setCfg] = useState<MusicConfig | null>(null);
  const [sheets, setSheets] = useState<SplitSheet[]>([]);
  const [tab, setTab] = useState<Tab>("releases");
  const [access, setAccess] = useState<TeamAccess>("owner");
  const [teams, setTeams] = useState<TeamOf[]>([]);
  const [staff, setStaff] = useState(false);
  const [making, setMaking] = useState(false);   // Bazzy staff setting up an artist page of their own
  const [demoLogin, setDemoLogin] = useState(false);
  const [allArtists, setAllArtists] = useState<{ slug: string; name: string }[]>([]);
  const openArtist = (slug: string) => {
    try { slug ? localStorage.setItem("bm_artist", slug) : localStorage.removeItem("bm_artist"); } catch {}
    window.location.hash = slug ? "#fans" : "";
    window.location.reload();
  };
  // #fans (Admin in the menu) and #vip open those tabs, also when you're already in the studio
  useEffect(() => {
    const go = () => {
      const h = window.location.hash;
      if (h === "#fans") setTab("fans");
      if (h === "#vip") setTab("vip");
    };
    go();
    window.addEventListener("hashchange", go);
    return () => window.removeEventListener("hashchange", go);
  }, []);
  const [fromMazzy, setFromMazzy] = useState<FromMazzy | null>(null);
  useEffect(() => setFromMazzy(readFromMazzy()), []);
  // Once the release is on its way, drop the link from the address bar so a reload doesn't fill the form again.
  const sent = useCallback(() => window.history.replaceState(null, "", "/studio"), []);

  const load = useCallback(async () => {
    const [s, c, sp] = await Promise.all([api.music.studio(), api.music.config(), api.splits.mine().catch(() => [])]);
    setArtist(s.artist);
    setAccess(s.access ?? "owner");
    setTeams(s.teams ?? []);
    setStaff(!!s.staff);
    setDemoLogin(!!s.demo);
    if (s.staff) {
      api.team.platform().then((p) => setAllArtists(p.artists.map((r) => ({ slug: r.artist.slug, name: r.artist.name })))).catch(() => {});
      if (!s.artist) setTab("platform");
    }
    if (s.access && s.access !== "owner") setTab((t) => (ALLOWED[s.access!].includes(t) ? t : ALLOWED[s.access!][0]));
    setSuggested(s.suggested_name ?? "");
    setEarned(s.earned_credits ?? 0);
    setCfg(c);
    setSheets(sp);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    if (!isAuthenticated) { router.push(`/auth/login?redirect=${encodeURIComponent("/studio" + window.location.search)}`); return; }
    load().catch(() => setArtist(null));
  }, [hydrated, isAuthenticated, load]);

  // Keep checking while a Mazzy import is copying songs over
  useEffect(() => {
    if (!artist?.releases.some((r) => r.status === "importing")) return;
    const id = setInterval(() => load().catch(() => {}), 4000);
    return () => clearInterval(id);
  }, [artist, load]);

  if (artist === undefined || !cfg) return <div className="h-[70vh] grid place-items-center text-[#7A7F96]">Loading your studio…</div>;

  return (
    <StudioAccess.Provider value={access}>
    <div>
      <Hero short backdrop={artist?.banner_url ? <Backdrop banner={artist.banner_url} genres={artist.genres} seedText={artist.slug} /> : <PhotoBackdrop n={6} />}>
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-6">
          <div>
            <p className="text-xs uppercase tracking-[0.25em] text-[#E8629A] mb-3">
              {!artist && staff ? "Bazzy admin" : access === "owner" ? "Artist studio" : access === "staff" ? "Bazzy admin" : `Admin · ${teams.find((t) => t.artist.slug === artist?.slug)?.role ?? "Team"}`}
            </p>
            {(teams.length > 0 || staff) && (
              // Working for one or more artists (or Bazzy staff): pick which back end to open
              <select aria-label="Working for" className="mb-3 rounded-full bg-black/50 border border-white/20 px-3 py-1.5 text-sm"
                      value={access === "owner" || !artist ? "" : artist.slug} onChange={(e) => openArtist(e.target.value)}>
                <option value="">{staff ? "Platform overview / my own page" : "My own page"}</option>
                {teams.map((t) => <option key={t.artist.slug} value={t.artist.slug}>{t.artist.name} · {t.role}</option>)}
                {staff && allArtists.filter((x) => !teams.some((t) => t.artist.slug === x.slug)).map((x) => <option key={x.slug} value={x.slug}>{x.name}</option>)}
              </select>
            )}
            <h1 className="text-5xl md:text-7xl font-black tracking-tight leading-[0.95] drop-shadow-[0_2px_24px_rgba(0,0,0,.6)]">{artist ? artist.name : staff ? "Platform" : "Release your music"}</h1>
            <p className="mt-4 max-w-xl text-[#C9CEDD]">
              Fans pay with Bazzy credits. You keep 80% after the 3% + 7% fees, the same as Bazzy TV filmmakers, paid to your earnings (or your split) the moment they play.
            </p>
          </div>
          {artist && access === "owner" && (
            <div className="rounded-2xl border border-white/15 bg-black/50 backdrop-blur px-5 py-4 md:text-right">
              <div className="text-xs text-[#B9BDD0]">Paid out from your songs</div>
              <div className="text-2xl font-black font-mono text-[#3DCC7E]">◈ {earned.toLocaleString()}</div>
              <a href={`${TV}/filmmaker`} className="text-xs text-[#B9BDD0] underline hover:text-white">Earnings & cash out on Bazzy TV</a>
            </div>
          )}
        </div>
      </Hero>
      <div className="max-w-6xl mx-auto px-4 md:px-8">

      {!artist && staff ? (
        making ? (
          <>
            <button onClick={() => setMaking(false)} className="mb-4 text-sm text-[#B9BDD0] hover:text-white">← Back to the platform</button>
            <ProfileEditor artist={null} suggested={suggested} cfg={cfg} onSaved={async () => { await load(); setTab("profile"); setMaking(false); }} />
          </>
        ) : (
          <>
            <div className="mb-6 rounded-2xl border border-white/10 bg-[#111118] p-5 flex flex-wrap items-center gap-4">
              <div className="flex-1 min-w-[14rem]">
                <h2 className="font-black text-lg">Release your own music</h2>
                <p className="text-xs text-[#B9BDD0] mt-1">Add an artist page to this login. You keep all your admin access.</p>
              </div>
              <button onClick={() => setMaking(true)} className="rounded-full bg-[#E8629A] px-5 py-2.5 text-sm font-bold text-black hover:bg-[#F27DB0]">Create my artist page</button>
            </div>
            <PlatformOverview onOpen={openArtist} />
          </>
        )
      ) : !artist ? (
        <>
          <LabelOffers brief onAnswered={load} />
          <ProfileEditor artist={null} suggested={suggested} cfg={cfg} onSaved={load} />
        </>
      ) : (
        <>
          <div className="flex gap-2 mb-6 border-b border-white/8 overflow-x-auto" role="tablist">
            {TABS.filter(([k]) => ALLOWED[access].includes(k) || (k === "platform" && (staff || demoLogin))).map(([k, l]) => (
              <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                      className={`px-4 py-2.5 text-sm -mb-px border-b-2 whitespace-nowrap ${tab === k ? "border-[#E8629A] text-white font-semibold" : "border-transparent text-[#B9BDD0] hover:text-white"}`}>
                {l}
              </button>
            ))}
          </div>
          {tab === "releases" && access === "owner" && <LabelOffers brief onAnswered={load} />}
          {tab === "releases" && <CreditMatches onLinked={load} />}
          {tab === "releases" && <CreditInvites onLinked={load} />}
          {tab === "releases" && <ReleasesEditor key={fromMazzy?.link ?? "new"} artist={artist} sheets={sheets} onChange={load} fromMazzy={fromMazzy} onSent={sent} />}
          {tab === "fans" && <FanMap artist={artist} demoLogin={demoLogin} canToggleDemo={staff} />}
          {tab === "contacts" && <MyFans artist={artist} demoLogin={demoLogin} canToggleDemo={staff} />}
          {tab === "vip" && <VipStudio />}
          {tab === "profile" && <ProfileEditor key={artist.id} artist={artist} cfg={cfg} onSaved={load} />}
          {tab === "press" && <PressEditor artist={artist} onChange={load} />}
          {tab === "team" && access === "owner" && <TeamEditor />}
          {tab === "platform" && (staff || demoLogin) && <PlatformOverview onOpen={openArtist} demoLogin={demoLogin && !staff} demoArtists={teams.map((t) => t.artist.name)} />}
        </>
      )}
      </div>
    </div>
    </StudioAccess.Provider>
  );
}
