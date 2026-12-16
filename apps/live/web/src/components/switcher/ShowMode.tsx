"use client";
/**
 * Show mode in one tap, from the switcher. While the stream is rolling a ★ SHOW MODE button sits in the header:
 * it starts Bazzy Music's show mode for the artist (VIP song requests, meet requests, tonight's door code) and
 * then shows the code. Once on, it stays until the show is ended, also after the stream stops, because the
 * door still needs the code for the meet passes.
 *
 * Everything goes through the /music API as the signed-in person, with X-Bazzy-Artist saying which artist.
 */
import { useCallback, useEffect, useRef, useState } from "react";

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "/api/v1";
const MUSIC_URL = (process.env.NEXT_PUBLIC_BAZZY_MUSIC_URL ?? "https://music.bazzy.tv").replace(/\/$/, "");
const GOLD = "#F5C842";
const REMEMBER = "bb_show_artist";   // the artist picked last, on this device

type Artist = { slug: string; name: string };
type Night = { id: string; title: string | null; door_code: string };
type Role = { artist_slug: string | null; staff: boolean; teams: { artist: Artist; access: string }[] };

async function call<T>(token: string, path: string, artist?: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}/music${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...(artist ? { "X-Bazzy-Artist": artist } : {}),
    },
  });
  if (!res.ok) {
    const d = (await res.json().catch(() => ({}))).detail;
    throw new Error(typeof d === "string" ? d : "Show mode didn't answer. Try again.");
  }
  return res.json();
}

/** The artists this person can run a show for: their own page, teams with shows access, and for staff everyone. */
async function myArtists(token: string): Promise<Artist[]> {
  const r = await call<Role>(token, "/me/role");
  const list: Artist[] = [];
  const add = (a: Artist) => { if (!list.some((x) => x.slug === a.slug)) list.push({ slug: a.slug, name: a.name }); };
  if (r.artist_slug) {
    const me = await call<{ artist: Artist }>(token, "/me", r.artist_slug);
    add(me.artist);
  }
  r.teams.filter((t) => t.access === "full" || t.access === "shows").forEach((t) => add(t.artist));
  if (r.staff) {
    const p = await call<{ artists: { artist: Artist }[] }>(token, "/team/platform");
    p.artists.forEach((x) => add(x.artist));
  }
  return list;
}

const remembered = () => { try { return localStorage.getItem(REMEMBER); } catch { return null; } };
const remember = (slug: string) => { try { localStorage.setItem(REMEMBER, slug); } catch {} };

export function ShowMode({ token, rolling, title, onError }: {
  token: string; rolling: boolean; title: string; onError: (m: string) => void;
}) {
  const [artists, setArtists] = useState<Artist[] | null>(null);
  const [slug, setSlug] = useState<string | null>(null);
  const [night, setNight] = useState<Night | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let dead = false;
    myArtists(token).then((list) => {
      if (dead) return;
      setArtists(list);
      const last = remembered();
      setSlug(list.find((a) => a.slug === last)?.slug ?? (list.length === 1 ? list[0]!.slug : null));
    }).catch(() => { if (!dead) setArtists([]); });
    return () => { dead = true; };
  }, [token]);

  // Already on (started in the studio, or on another iPad)? Show that instead of a start button.
  useEffect(() => {
    if (!slug) { setNight(null); return; }
    let dead = false;
    const check = () => call<{ show: Night | null }>(token, "/vip/stage", slug)
      .then((s) => { if (!dead) setNight(s.show); }).catch(() => {});
    check();
    const t = setInterval(check, 15000);
    return () => { dead = true; clearInterval(t); };
  }, [token, slug, rolling]);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  const start = useCallback(async (artist: string) => {
    setBusy(true);
    try {
      const n = await call<Night>(token, "/vip/show", artist, { method: "POST", body: JSON.stringify({ title: title.slice(0, 200) }) });
      remember(artist);
      setSlug(artist);
      setNight(n);
      setOpen(true);
    } catch (e: any) { onError(e.message); }
    finally { setBusy(false); }
  }, [token, title, onError]);

  const end = async () => {
    if (!slug || !confirm("End show mode? Tonight's passes stop working. The stream keeps going.")) return;
    setBusy(true);
    try {
      await call(token, "/vip/show", slug, { method: "PATCH", body: JSON.stringify({ end: true }) });
      setNight(null);
      setOpen(false);
    } catch (e: any) { onError(e.message); }
    finally { setBusy(false); }
  };

  if (!artists?.length || (!rolling && !night)) return null;
  const name = artists.find((a) => a.slug === slug)?.name;

  return (
    <div ref={box} className="relative">
      <div className="flex rounded-xl border overflow-hidden text-[12px] sm:text-[14px] font-bold whitespace-nowrap"
        style={night ? { background: "#14161b", borderColor: GOLD, color: GOLD } : { background: GOLD, borderColor: GOLD, color: "#111" }}>
        <button type="button" disabled={busy} aria-expanded={night || !slug ? open : undefined}
          onClick={() => { if (night || !slug) setOpen((v) => !v); else start(slug); }}
          className="px-3 sm:px-4 py-2 active:scale-[.97] transition-transform disabled:opacity-60">
          {busy ? "★ …" : night ? <>★ DOOR <span className="font-mono tracking-[.15em]">{night.door_code}</span></> : (
            <>★ SHOW MODE{artists.length > 1 && name && <span className="block text-[10px] leading-tight font-semibold opacity-70 max-w-[130px] truncate">{name}</span>}</>
          )}
        </button>
        {!night && slug && artists.length > 1 && (
          <button type="button" disabled={busy} aria-label="Choose a different artist" aria-expanded={open}
            onClick={() => setOpen((v) => !v)} className="px-2.5 border-l border-black/20">▾</button>
        )}
      </div>

      {/* The panel is fixed with no top: it drops right under the button, and stays on screen when the header wraps */}
      {open && (
        <div className="fixed right-3 mt-2 z-50 w-[min(300px,calc(100vw-24px))] rounded-2xl border border-[#2a2f37] bg-[#14161b] p-4 shadow-2xl text-left">
          {night ? (
            <>
              <p className="text-[11px] font-bold tracking-[.12em] text-[#8b929c]">SHOW MODE IS ON</p>
              <p className="text-sm font-bold mt-1 truncate">{[name, night.title].filter(Boolean).join(" · ")}</p>
              <p className="text-[11px] text-[#8b929c] mt-3">Tonight&apos;s door code</p>
              <p className="font-mono text-4xl font-black tracking-[.2em]">{night.door_code}</p>
              <a href={`${MUSIC_URL}/stage?artist=${encodeURIComponent(slug!)}`} target="_blank" rel="noopener"
                className="block text-center mt-3 py-2.5 rounded-xl text-sm font-black text-[#111]" style={{ background: GOLD }}>Open the stage screen ↗</a>
              <button type="button" onClick={end} disabled={busy} className="w-full mt-2 py-2 rounded-xl text-xs font-bold border border-[#2a2f37] text-[#8b929c]">End show mode</button>
            </>
          ) : (
            <>
              <p className="text-sm font-bold">Whose show is it?</p>
              <p className="text-[11px] text-[#8b929c] mt-0.5">Tap to start. This iPad remembers for next time.</p>
              <div className="mt-3 max-h-[45vh] overflow-y-auto flex flex-col gap-1.5">
                {artists.map((a) => (
                  <button key={a.slug} type="button" disabled={busy} onClick={() => start(a.slug)}
                    className="text-left px-3 py-2.5 rounded-xl border border-[#2a2f37] text-sm font-bold truncate active:scale-[.98]">{a.name}</button>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
