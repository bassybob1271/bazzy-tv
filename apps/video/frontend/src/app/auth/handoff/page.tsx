"use client";
/**
 * Another Bazzy site asks for this site's session: /auth/handoff?to=live|chat|music|switcher|vault|team&next=/path.
 * to=home is the Join / Sign in buttons on bazzy.tv: sign in here (join=1: sign up), then back to that page. No session is sent.
 * Signed in here: send the session back to that site's /auth/callback in the URL fragment (never sent to a server).
 * Signed out: ask the app that signed in last (lib/otherApps), then go back with ?sso=none. Only ever redirects to the one fixed peer address.
 */
import { Suspense, useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { useStore } from "@/store/useStore";
import { askOtherApp, clearMemberMarker } from "@/lib/otherApps";

const PEERS: Record<string, string> = {
  live: (process.env.NEXT_PUBLIC_BAZZY_LIVE_URL ?? "https://live.bazzy.tv").replace(/\/$/, ""),
  chat: (process.env.NEXT_PUBLIC_BAZZY_CHAT_URL ?? "https://chat.bazzy.tv").replace(/\/$/, ""),
  music: (process.env.NEXT_PUBLIC_BAZZY_MUSIC_URL ?? "https://music.bazzy.tv").replace(/\/$/, ""),
  switcher: (process.env.NEXT_PUBLIC_BAZZY_SWITCHER_URL ?? "https://switcher.bazzy.tv").replace(/\/$/, ""),
  vault: (process.env.NEXT_PUBLIC_BAZZY_VAULT_URL ?? "https://bazzy.tv/vault").replace(/\/$/, ""),
  team: (process.env.NEXT_PUBLIC_BAZZY_TEAM_URL ?? "https://bazzy.tv/team").replace(/\/$/, ""),
};

const HOME = process.env.NEXT_PUBLIC_BAZZY_HOME_URL ?? "https://bazzy.tv/?home";

function stillValid(token: string) {
  try {
    const p = JSON.parse(atob(token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/")));
    return !p.typ && typeof p.exp === "number" && p.exp * 1000 > Date.now() + 60_000;
  } catch {
    return false;
  }
}

function Handoff() {
  const params = useSearchParams();
  const { hydrated, isAuthenticated, token, userId, role } = useStore();
  useEffect(() => {
    if (!hydrated) return;
    if (params.get("to") === "home") {
      const join = params.get("join") === "1";
      const here = `/auth/handoff?to=home${join ? "&join=1" : ""}`;
      if (isAuthenticated && token && stillValid(token)) window.location.replace(HOME);
      else if (params.get("sso") === "none" || !askOtherApp(here)) window.location.replace(`/auth/${join ? "register" : "login"}?redirect=${encodeURIComponent(here)}`);
      return;
    }
    const peer = PEERS[params.get("to") ?? ""];
    if (!peer) { window.location.replace("/"); return; }
    const raw = params.get("next") ?? "/";
    const next = raw.startsWith("/") && !raw.startsWith("//") ? raw : "/";
    if (isAuthenticated && token && userId && role && stillValid(token)) {
      const f = new URLSearchParams({ token, user_id: userId, role, next });
      window.location.replace(`${peer}/auth/callback#${f}`);
      return;
    }
    const to = params.get("to") ?? "", login = params.get("login") === "1";
    const here = `/auth/handoff?to=${encodeURIComponent(to)}&next=${encodeURIComponent(next)}${login ? "&login=1" : ""}`;
    if (params.get("sso") !== "none" && askOtherApp(here, to)) return;
    if (login) {
      // Not signed in here yet: sign in (Google, Apple or password), then come back through this handoff
      window.location.replace(`/auth/login?redirect=${encodeURIComponent(here)}`);
    } else {
      clearMemberMarker();
      window.location.replace(`${peer}${next}${next.includes("?") ? "&" : "?"}sso=none`);
    }
  }, [hydrated, isAuthenticated, token, userId, role, params]);
  return <div className="min-h-screen grid place-items-center bg-[#07070A] text-[#B9BDD0] text-sm">Signing you in…</div>;
}

export default function HandoffPage() {
  return <Suspense><Handoff /></Suspense>;
}
