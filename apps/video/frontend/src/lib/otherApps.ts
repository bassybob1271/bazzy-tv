/**
 * One sign-in for every Bazzy app. Bazzy TV is the one the other apps ask, but someone may have joined on
 * Music, Live or Chat first. The `bazzy_member` marker on .bazzy.tv names the app that signed in last, so
 * when Bazzy TV itself isn't signed in it asks that app before saying no.
 */
const URLS: Record<string, string> = {
  live: (process.env.NEXT_PUBLIC_BAZZY_LIVE_URL ?? "https://live.bazzy.tv").replace(/\/$/, ""),
  chat: (process.env.NEXT_PUBLIC_BAZZY_CHAT_URL ?? "https://chat.bazzy.tv").replace(/\/$/, ""),
  music: (process.env.NEXT_PUBLIC_BAZZY_MUSIC_URL ?? "https://music.bazzy.tv").replace(/\/$/, ""),
};
const ASKED = "bz_sso_asked";
// Already on the way to another app: say so again if the page's effect runs twice, so it can't change its mind.
let leaving = false;
if (typeof window !== "undefined") window.addEventListener("pageshow", () => { leaving = false; });

/** Goes to the app that's signed in, to come back to `here` (a path on this site) with its session.
 *  False when there's nobody to ask: no marker, it's the app that is asking us, or it was asked just now. */
export function askOtherApp(here: string, notApp?: string | null): boolean {
  if (leaving) return true;
  try {
    const marker = document.cookie.match(/(?:^|;\s*)bazzy_member=(video|live|box|chat|music)\b/)?.[1];
    if (!marker) return false;
    const app = URLS[marker] ? marker : "live";
    if (app === notApp || Date.now() - Number(sessionStorage.getItem(ASKED) || 0) < 60_000) return false;
    sessionStorage.setItem(ASKED, String(Date.now()));
    leaving = true;
    window.location.replace(`${URLS[app]}/auth/handoff?to=video&next=${encodeURIComponent(here)}`);
    return true;
  } catch {
    return false;
  }
}

/** Nobody is signed in after all: drop the marker, so the other apps stop asking until the next sign-in. */
export function clearMemberMarker() {
  if (/(^|\.)bazzy\.tv$/.test(location.hostname)) document.cookie = "bazzy_member=; Domain=.bazzy.tv; Path=/; Max-Age=0; SameSite=Lax; Secure";
}
