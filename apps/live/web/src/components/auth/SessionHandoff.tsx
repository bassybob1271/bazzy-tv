"use client";
/**
 * One Bazzy sign-in across sites. Bazzy TV (video.bazzy.tv) and Bazzy Live each keep their own session,
 * so when you arrive signed out but the shared `bazzy_member` marker on .bazzy.tv says you're signed in
 * somewhere, this asks the other site for its session once (/auth/handoff) and comes straight back.
 * If the other site isn't signed in either, it returns with ?sso=none and nothing else happens.
 */
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { useStore } from "@/store/useStore";
import { BAZZY_TV_URL } from "@/lib/api";

// switcher.bazzy.tv is this same site under the Bazzy Switch's own address
const self = () => (window.location.hostname.startsWith("switcher.") ? "switcher" : "live");
const TRIED = "bz_sso_tried";

export function SessionHandoff() {
  const { hydrated, isAuthenticated } = useStore();
  const path = usePathname();
  useEffect(() => {
    // /phone carries a band phone's camera address in its #fragment: never send that page away
    if (!hydrated || isAuthenticated || path.startsWith("/auth/") || path.startsWith("/phone")) return;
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
      // signed in on the twin address (live.bazzy.tv ⇄ switcher.bazzy.tv)? ask it; otherwise ask Bazzy TV
      const host = window.location.hostname;
      const twin = host.startsWith("switcher.") ? host.replace(/^switcher\./, "live.") : host.startsWith("live.") ? host.replace(/^live\./, "switcher.") : null;
      const from = marker === "live" && twin ? `https://${twin}` : BAZZY_TV_URL;
      window.location.replace(`${from}/auth/handoff?to=${self()}&next=${encodeURIComponent(next)}`);
    } catch {
      /* storage blocked: stay signed out */
    }
  }, [hydrated, isAuthenticated, path]);
  return null;
}
