"use client";
import { useState, Suspense } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { api } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { SocialButtons } from "@/components/auth/SocialButtons";

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { login } = useStore();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(searchParams.get("error") ?? "");

  // Only this site's own pages: "/wallet" yes, "//evil.com" or "https://…" no.
  const rawRedirect = searchParams.get("redirect") ?? "/";
  const redirect = rawRedirect.startsWith("/") && !rawRedirect.startsWith("//") ? rawRedirect : "/";

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await api.auth.login(email.trim().toLowerCase(), password);
      login(res.access_token, res.user_id, res.role);
      router.push(redirect);
    } catch (e: any) {
      setError(e.message ?? "Invalid credentials");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4 bg-[#07070A]">
      <div className="w-full max-w-md fade-up">
        {/* Logo */}
        <Link href="/" className="flex items-center justify-center gap-2 mb-10">
          <span className="text-3xl font-black text-white">BAZZY<span className="text-[#FF8A3D]">TV</span></span>
        </Link>

        <div className="bg-[#111118] border border-white/8 rounded-2xl p-8">
          <h1 className="text-2xl font-black mb-2">Welcome back</h1>
          <p className="text-[#B9BDD0] text-sm mb-8">Sign in to continue watching.</p>

          {!error && searchParams.get("expired") && (
            <div className="mb-5 p-3 rounded-lg bg-[#F5C842]/10 border border-[#F5C842]/30 text-[#F5C842] text-sm">
              Your sign-in expired. Sign in again and you'll go right back to where you were.
            </div>
          )}
          {error && (
            <div className="mb-5 p-3 rounded-lg bg-[#E05252]/15 border border-[#E05252]/30 text-[#E05252] text-sm">
              {error}
            </div>
          )}

          <SocialButtons next={redirect} />

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs text-[#7A7F96] uppercase tracking-wider mb-1.5">Email</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} inputMode="email"
                required
                className="w-full bg-[#07070A] border border-white/10 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-[#FF8A3D] transition-colors"
                placeholder="you@example.com"
              />
            </div>
            <div>
              <div className="flex items-baseline justify-between mb-1.5">
                <label className="block text-xs text-[#7A7F96] uppercase tracking-wider">Password</label>
                <Link href={`/auth/forgot${email ? `?email=${encodeURIComponent(email)}` : ""}`} className="text-xs text-[#FF8A3D] hover:underline">Forgot password?</Link>
              </div>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="w-full bg-[#07070A] border border-white/10 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-[#FF8A3D] transition-colors"
                placeholder="••••••••"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 bg-[#FF8A3D] text-[#07070A] font-bold rounded-xl hover:bg-[#FFA463] transition-colors disabled:opacity-60 mt-2"
            >
              {loading ? "Signing in…" : "Sign In"}
            </button>
          </form>

          <p className="text-sm text-center text-[#7A7F96] mt-6">
            Don't have an account?{" "}
            <Link href={redirect !== "/" ? `/auth/register?redirect=${encodeURIComponent(redirect)}` : "/auth/register"} className="text-[#FF8A3D] hover:underline">Join Bazzy TV</Link>
          </p>
        </div>

        <p className="text-center text-xs text-[#24242F] mt-6">
          80% of every credit, after fees, goes to filmmakers.
        </p>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return <Suspense><LoginForm /></Suspense>;
}
