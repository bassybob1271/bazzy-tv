"use client";
import { useState, Suspense } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { api } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { SocialButtons } from "@/components/auth/SocialButtons";

function RegisterForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { login } = useStore();
  // Split invites link here with ?email= so the cut held for that address finds its owner.
  const [email, setEmail] = useState(searchParams.get("email") ?? "");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [asFilmmaker, setAsFilmmaker] = useState(searchParams.get("role") === "filmmaker");
  const [bio, setBio] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const rawRedirect = searchParams.get("redirect");
  const redirect = rawRedirect && rawRedirect.startsWith("/") && !rawRedirect.startsWith("//") ? rawRedirect : null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      await api.auth.register({ email: email.trim().toLowerCase(), password, display_name: displayName, is_filmmaker: asFilmmaker, bio: asFilmmaker ? bio : undefined });
      // Auto-login
      const res = await api.auth.login(email, password);
      login(res.access_token, res.user_id, res.role);
      router.push(redirect ?? (asFilmmaker ? "/filmmaker" : "/"));
    } catch (e: any) {
      setError(e.message ?? "Registration failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4 bg-[#07070A]">
      <div className="w-full max-w-md fade-up">
        <Link href="/" className="flex items-center justify-center gap-2 mb-10">
          <span className="text-3xl font-black text-white">BAZZY<span className="text-[#FF8A3D]">TV</span></span>
        </Link>

        <div className="bg-[#111118] border border-white/8 rounded-2xl p-8">
          <h1 className="text-2xl font-black mb-2">Create account</h1>
          <p className="text-[#B9BDD0] text-sm mb-8">Join the cooperative cinema platform.</p>

          {/* Role toggle */}
          <div className="flex gap-3 mb-7">
            <button
              type="button"
              onClick={() => setAsFilmmaker(false)}
              className={`flex-1 py-2.5 rounded-xl text-sm font-semibold border transition-all
                ${!asFilmmaker ? "bg-[#FF8A3D] text-[#07070A] border-[#FF8A3D]" : "bg-transparent text-[#7A7F96] border-white/10"}`}
            >
              👁 Viewer
            </button>
            <button
              type="button"
              onClick={() => setAsFilmmaker(true)}
              className={`flex-1 py-2.5 rounded-xl text-sm font-semibold border transition-all
                ${asFilmmaker ? "bg-[#9B72CF] text-white border-[#9B72CF]" : "bg-transparent text-[#7A7F96] border-white/10"}`}
            >
              🎬 Filmmaker
            </button>
          </div>

          {error && (
            <div className="mb-5 p-3 rounded-lg bg-[#E05252]/15 border border-[#E05252]/30 text-[#E05252] text-sm">
              {error}
            </div>
          )}

          <SocialButtons next={redirect ?? "/"} verb="Sign up" />

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs text-[#7A7F96] uppercase tracking-wider mb-1.5">Display Name</label>
              <input type="text" value={displayName} onChange={(e) => setDisplayName(e.target.value)} required
                className="w-full bg-[#07070A] border border-white/10 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-[#FF8A3D] transition-colors"
                placeholder="Your name" />
            </div>
            <div>
              <label className="block text-xs text-[#7A7F96] uppercase tracking-wider mb-1.5">Email</label>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} inputMode="email"
                className="w-full bg-[#07070A] border border-white/10 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-[#FF8A3D] transition-colors"
                placeholder="you@example.com" />
            </div>
            <div>
              <label className="block text-xs text-[#7A7F96] uppercase tracking-wider mb-1.5">Password</label>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8}
                className="w-full bg-[#07070A] border border-white/10 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-[#FF8A3D] transition-colors"
                placeholder="Min 8 characters" />
            </div>
            {asFilmmaker && (
              <div>
                <label className="block text-xs text-[#7A7F96] uppercase tracking-wider mb-1.5">Bio (optional)</label>
                <textarea value={bio} onChange={(e) => setBio(e.target.value)} rows={3}
                  className="w-full bg-[#07070A] border border-white/10 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-[#FF8A3D] transition-colors resize-none"
                  placeholder="Tell us about your work…" />
              </div>
            )}

            <button type="submit" disabled={loading}
              className={`w-full py-3 font-bold rounded-xl transition-colors disabled:opacity-60 mt-2
                ${asFilmmaker ? "bg-[#9B72CF] hover:bg-[#B086E5] text-white" : "bg-[#FF8A3D] hover:bg-[#FFA463] text-[#07070A]"}`}>
              {loading ? "Creating account…" : asFilmmaker ? "Join as Filmmaker" : "Start Watching"}
            </button>
          </form>

          {asFilmmaker && (
            <div className="mt-5 p-4 rounded-xl bg-[#9B72CF]/10 border border-[#9B72CF]/20 text-sm text-[#B9BDD0]">
              🎬 As a filmmaker, <strong className="text-white">80%</strong> of every credit spent on your content, after fees, goes directly to you.
            </div>
          )}

          <p className="text-sm text-center text-[#7A7F96] mt-6">
            Already have an account?{" "}
            <Link href="/auth/login" className="text-[#FF8A3D] hover:underline">Sign in</Link>
          </p>
        </div>
      </div>
    </div>
  );
}

export default function RegisterPage() {
  return <Suspense><RegisterForm /></Suspense>;
}
