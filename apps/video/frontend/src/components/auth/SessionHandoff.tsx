"use client";
/**
 * One Bazzy sign-in across sites. Bazzy TV (video) and Bazzy Live each keep their own session,
 * so when you arrive signed out but the shared `bazzy_member` marker on .bazzy.tv says you're signed in
 * somewhere, this asks the other site for its session once (/auth/handoff) and comes straight back.
 * If the other site isn't signed in either, it returns with ?sso=none and nothing else happens.
 */
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { useStore } from "@/store/useStore";

const LIVE_URL = (process.env.NEXT_PUBLIC_BAZZY_LIVE_URL ?? "https://live.bazzy.tv").replace(/\/$/, "");
const CHAT_URL = (process.env.NEXT_PUBLIC_BAZZY_CHAT_URL ?? "https://chat.bazzy.tv").replace(/\/$/, "");
const MUSIC_URL = (process.env.NEXT_PUBLIC_BAZZY_MUSIC_URL ?? "https://music.bazzy.tv").replace(/\/$/, "");

const SELF = "video";
const TRIED = "bz_sso_tried";

export function SessionHandoff() {
  const { hydrated, isAuthenticated } = useStore();
  const path = usePathname();
  useEffect(() => {
    if (!hydrated || isAuthenticated || path.startsWith("/auth/") || path.startsWith("/oauth/")) return;   // those pages ask by themselves
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get("sso") === "none") {
        sessionStorage.setItem(TRIED, String(Date.now()));
        url.searchParams.delete("sso");
        window.history.replaceState(null, "", url.pathname + url.search + url.hash);
        return;
      }
      if (Date.now() - Number(sessionStorage.getItem(TRIED) || 0) < 60_000) return;   // asked just now: never loop
      const marker = document.cookie.match(/(?:^|;\s*)bazzy_member=(video|live|box|chat|music)\b/)?.[1];
      if (!marker) return;
      sessionStorage.setItem(TRIED, String(Date.now()));
      const next = url.pathname + url.search;
      const peer = marker === "chat" ? CHAT_URL : marker === "music" ? MUSIC_URL : LIVE_URL;
      window.location.replace(`${peer}/auth/handoff?to=${SELF}&next=${encodeURIComponent(next)}`);
    } catch {
      /* storage blocked: stay signed out */
    }
  }, [hydrated, isAuthenticated, path]);
  return null;
}
