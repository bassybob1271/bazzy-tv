"use client";
/**
 * The other Bazzy site asks for this site's session: /auth/handoff?to=video&next=/path.
 * Signed in here: send the session back to video's /auth/callback in the URL fragment (never sent to a server).
 * Signed out: go back with ?sso=none. Only ever redirects to the one fixed peer address.
 */
import { Suspense, useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { useStore } from "@/store/useStore";
import { BAZZY_TV_URL } from "@/lib/api";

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
    // only ever to a fixed peer: Bazzy TV, or this site's twin address (live.bazzy.tv ⇄ switcher.bazzy.tv)
    const to = params.get("to");
    const host = window.location.hostname;
    const twin = to === "switcher" && host.startsWith("live.") ? host.replace(/^live\./, "switcher.")
      : to === "live" && host.startsWith("switcher.") ? host.replace(/^switcher\./, "live.") : null;
    if (to !== "video" && !twin) { window.location.replace("/"); return; }
    const peer = twin ? `https://${twin}` : BAZZY_TV_URL.replace(/\/$/, "");
    const raw = params.get("next") ?? "/";
    const next = raw.startsWith("/") && !raw.startsWith("//") ? raw : "/";
    if (isAuthenticated && token && userId && role && stillValid(token)) {
      const f = new URLSearchParams({ token, user_id: userId, role, next });
      window.location.replace(`${peer}/auth/callback#${f}`);
    } else {
      window.location.replace(`${peer}${next}${next.includes("?") ? "&" : "?"}sso=none`);
    }
  }, [hydrated, isAuthenticated, token, userId, role, params]);
  return <div className="min-h-screen grid place-items-center bg-[#0A0C14] text-[#A0A8C0] text-sm">Signing you in…</div>;
}

export default function HandoffPage() {
  return <Suspense><Handoff /></Suspense>;
}
