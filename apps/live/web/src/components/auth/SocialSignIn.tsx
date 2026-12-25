"use client";
/**
 * "Continue with Apple / Google" on Bazzy Live. One Bazzy account: the sign-in runs on Bazzy TV
 * (the address registered with Google and Apple) and returns to this site's /auth/callback.
 * Apple and Google show once the API says they are configured; "Sign in with Bazzy TV" is always there.
 */
import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { api, BAZZY_TV_URL } from "@/lib/api";

type Session = { access_token: string; user_id: string; role: string };

export function SocialSignIn({
  label = "signin",
}: {
  onSignedIn?: (s: Session) => void; // kept for the pages that pass it; the redirect lands on /auth/callback
  label?: "signin" | "signup";
}) {
  const [providers, setProviders] = useState<{ google: boolean; apple: boolean } | null>(null);
  const params = useSearchParams();
  const raw = params.get("redirect") ?? "/";
  const next = raw.startsWith("/") && !raw.startsWith("//") ? raw : "/";
  const verb = label === "signup" ? "Sign up" : "Continue";

  useEffect(() => {
    api.auth.providers().then(setProviders).catch(() => setProviders({ google: false, apple: false }));
  }, []);

  // Already on Bazzy (any app)? This comes straight back signed in. Otherwise it signs you in on Bazzy TV first.
  const [self, setSelf] = useState("live");
  useEffect(() => { if (window.location.hostname.startsWith("switcher.")) setSelf("switcher"); }, []);

  return (
    <div className="space-y-3 mb-6">
      <a href={`${BAZZY_TV_URL.replace(/\/$/, "")}/auth/handoff?to=${self}&login=1&next=${encodeURIComponent(next)}`}
        className="w-full flex items-center justify-center gap-3 py-3 rounded-xl bg-[#FF8A3D] text-black font-bold text-sm hover:bg-[#FFA463] transition-colors">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/bazzy-logo.webp" alt="" width={20} height={20} className="w-5 h-5 rounded" />
        Sign in with Bazzy TV
      </a>
      {providers?.apple && (
        <a href={api.auth.socialStartUrl("apple", next)}
          className="w-full flex items-center justify-center gap-3 py-3 rounded-xl bg-white text-black font-semibold text-sm hover:bg-white/90 transition-colors">
          <svg aria-hidden="true" width="16" height="18" viewBox="0 0 16 18" fill="currentColor">
            <path d="M13.2 9.6c0-2.3 1.9-3.4 2-3.5-1.1-1.6-2.8-1.8-3.4-1.8-1.4-.1-2.8.9-3.5.9-.7 0-1.8-.8-3-.8C3.7 4.4 2.2 5.3 1.4 6.8c-1.7 2.9-.4 7.2 1.2 9.5.8 1.1 1.7 2.4 2.9 2.4 1.2 0 1.6-.8 3-.8s1.8.8 3 .7c1.3 0 2.1-1.1 2.8-2.3.9-1.3 1.3-2.6 1.3-2.7-.1 0-2.4-.9-2.4-4zM10.9 2.8c.6-.8 1.1-1.8 1-2.8-.9 0-2 .6-2.7 1.4-.6.7-1.1 1.7-1 2.7 1 .1 2-.5 2.7-1.3z" />
          </svg>
          {verb} with Apple
        </a>
      )}
      {providers?.google && (
        <a href={api.auth.socialStartUrl("google", next)}
          className="w-full flex items-center justify-center gap-3 py-3 rounded-xl bg-[#07070A] border border-white/15 text-white font-semibold text-sm hover:border-white/40 transition-colors">
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18">
            <path fill="#4285F4" d="M17.6 9.2c0-.6-.1-1.2-.2-1.8H9v3.4h4.8a4.1 4.1 0 0 1-1.8 2.7v2.2h2.9c1.7-1.6 2.7-3.9 2.7-6.5z" />
            <path fill="#34A853" d="M9 18c2.4 0 4.5-.8 6-2.2l-2.9-2.2c-.8.5-1.8.9-3.1.9-2.4 0-4.4-1.6-5.1-3.8H.9v2.3A9 9 0 0 0 9 18z" />
            <path fill="#FBBC05" d="M3.9 10.7a5.4 5.4 0 0 1 0-3.4V5H.9a9 9 0 0 0 0 8l3-2.3z" />
            <path fill="#EA4335" d="M9 3.6c1.3 0 2.5.5 3.5 1.4l2.6-2.6A9 9 0 0 0 .9 5l3 2.3C4.6 5.2 6.6 3.6 9 3.6z" />
          </svg>
          {verb} with Google
        </a>
      )}
      <p className="text-xs text-center text-[#7A7F96]">One Bazzy account: the same login and credits as Bazzy TV.</p>
      <div className="flex items-center gap-3 pt-1 text-xs text-[#7A7F96]">
        <span className="h-px flex-1 bg-white/10" />or use email<span className="h-px flex-1 bg-white/10" />
      </div>
    </div>
  );
}
