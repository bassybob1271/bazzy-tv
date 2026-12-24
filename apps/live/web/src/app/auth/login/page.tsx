"use client";
import { useState, Suspense } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { api } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { SocialSignIn } from "@/components/auth/SocialSignIn";

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { login } = useStore();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const redirect = searchParams.get("redirect") ?? "/";

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await api.auth.login(email, password);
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
          <span className="text-3xl font-black text-white">BAZZY<span className="text-[#E33B3B]">LIVE</span></span>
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

          <SocialSignIn
            label="signin"
            onSignedIn={(res) => { login(res.access_token, res.user_id, res.role); router.push(redirect); }}
          />

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs text-[#7A7F96] uppercase tracking-wider mb-1.5">Email</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="w-full bg-[#07070A] border border-white/10 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-[#3DCC7E] transition-colors"
                placeholder="you@example.com"
              />
            </div>
            <div>
              <label className="block text-xs text-[#7A7F96] uppercase tracking-wider mb-1.5">Password</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="w-full bg-[#07070A] border border-white/10 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-[#3DCC7E] transition-colors"
                placeholder="••••••••"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 bg-[#3DCC7E] text-[#07070A] font-bold rounded-xl hover:bg-[#5FD995] transition-colors disabled:opacity-60 mt-2"
            >
              {loading ? "Signing in…" : "Sign In"}
            </button>
          </form>

          <p className="text-sm text-center mt-4">
            <a href="https://video.bazzy.tv/auth/forgot" className="text-[#3DCC7E] hover:underline">Forgot password?</a>
          </p>
          <p className="text-sm text-center text-[#7A7F96] mt-6">
            Don't have an account?{" "}
            <Link href="/auth/register" className="text-[#3DCC7E] hover:underline">Join Bazzy Live</Link>
          </p>
        </div>

        <p className="text-center text-xs text-[#24242F] mt-6">
          80% of every credit, after fees, goes to the performing artist.
        </p>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return <Suspense><LoginForm /></Suspense>;
}
