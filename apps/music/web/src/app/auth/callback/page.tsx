"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useStore } from "@/store/useStore";
import { api } from "@/lib/api";

/** Google/Apple sign-in lands here with the session in the URL fragment (never sent to a server). */
export default function AuthCallback() {
  const router = useRouter();
  const { login } = useStore();
  const [error, setError] = useState("");

  useEffect(() => {
    const p = new URLSearchParams(window.location.hash.slice(1));
    const token = p.get("token"), userId = p.get("user_id"), role = p.get("role");
    // Drop the token from the address bar and history right away.
    window.history.replaceState(null, "", "/auth/callback");
    if (!token || !userId || !role) {
      setError("Sign-in didn't complete. Please try again.");
      return;
    }
    login(token, userId, role);
    const next = p.get("next") ?? "/";
    const to = next.startsWith("/") && !next.startsWith("//") ? next : "/";
    // The first time only: say welcome and ask for an optional mobile, then carry on to where they were going
    api.auth.mobile().then((m) => m.ask).catch(() => false)
      .then((ask) => router.replace(ask ? `/welcome?next=${encodeURIComponent(to)}` : to));
  }, [login, router]);

  return (
    <div className="min-h-screen grid place-items-center bg-[#07070A] text-[#B9BDD0] text-sm px-4 text-center">
      {error ? (
        <p>
          {error} <a href="/auth/login" className="text-[#F5C842] hover:underline">Back to sign in</a>
        </p>
      ) : (
        <p>Signing you in…</p>
      )}
    </div>
  );
}
