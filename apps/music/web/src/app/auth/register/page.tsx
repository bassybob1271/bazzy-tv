"use client";
import { useEffect, useState, Suspense } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { api } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { SocialSignIn } from "@/components/auth/SocialSignIn";
import { MobileField } from "@/components/auth/MobileField";
import { PhotoBackdrop } from "@/components/music/Hero";

function RegisterForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { login } = useStore();
  const [email, setEmail] = useState(searchParams.get("email") ?? "");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [mobile, setMobile] = useState("");
  const invite = searchParams.get("invite") ?? "";
  const raw = searchParams.get("redirect") ?? "/";
  const redirect = raw.startsWith("/") && !raw.startsWith("//") ? raw : "/";
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (invite) {
      api.waitlist.invite(invite).then((i) => { setEmail(i.email); setMobile(i.mobile ?? ""); }).catch((e) => setError(e.message));
    } else {
      // Before launch the waitlist stands in for sign-up
      api.waitlist.config().then((c) => c.waitlist_only && router.replace("/waitlist")).catch(() => {});
    }
  }, [invite, router]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      await api.auth.register({ email, password, display_name: displayName, mobile, site: "music", invite: invite || undefined });
      const res = await api.auth.login(email, password);
      login(res.access_token, res.user_id, res.role);
      router.push(`/welcome?next=${encodeURIComponent(redirect)}`);
    } catch (e: any) {
      setError(e.message ?? "Registration failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="relative min-h-screen flex items-center justify-center px-4 bg-[#07070A]">
      <div className="absolute inset-0 overflow-hidden" aria-hidden="true">
        <PhotoBackdrop n={2} />
        <div className="absolute inset-0 bg-[#07070A]/75" />
        <div className="absolute inset-x-0 bottom-0 h-1/3 bg-gradient-to-b from-transparent to-[#07070A]" />
      </div>
      <div className="relative w-full max-w-md fade-up">
        <Link href="/" className="flex items-center justify-center gap-2 mb-10">
          <span className="text-3xl font-black text-white">BAZZY<span className="text-[#E8629A]">MUSIC</span></span>
        </Link>

        <div className="bg-[#111118] border border-white/8 rounded-2xl p-8">
          <h1 className="text-2xl font-black mb-2">Create account</h1>
          <p className="text-[#B9BDD0] text-sm mb-8">One Bazzy account for music, films, live shows, meetings and BazzyBox.</p>


          {error && (
            <div className="mb-5 p-3 rounded-lg bg-[#E05252]/15 border border-[#E05252]/30 text-[#E05252] text-sm">
              {error}
            </div>
          )}

          <SocialSignIn
            label="signup"
            onSignedIn={(res) => { login(res.access_token, res.user_id, res.role); router.push(redirect); }}
          />

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs text-[#7A7F96] uppercase tracking-wider mb-1.5">Display Name</label>
              <input type="text" value={displayName} onChange={(e) => setDisplayName(e.target.value)} required
                className="w-full bg-[#07070A] border border-white/10 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-[#E8629A] transition-colors"
                placeholder="Your name" />
            </div>
            <div>
              <label className="block text-xs text-[#7A7F96] uppercase tracking-wider mb-1.5">Email</label>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required
                className="w-full bg-[#07070A] border border-white/10 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-[#E8629A] transition-colors"
                placeholder="you@example.com" readOnly={!!invite && !!email} />
            </div>
            <MobileField value={mobile} onChange={setMobile} />
            <div>
              <label className="block text-xs text-[#7A7F96] uppercase tracking-wider mb-1.5">Password</label>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8}
                className="w-full bg-[#07070A] border border-white/10 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-[#E8629A] transition-colors"
                placeholder="Min 8 characters" />
            </div>

            <button type="submit" disabled={loading}
              className="w-full py-3 font-bold rounded-xl transition-colors disabled:opacity-60 mt-2 bg-[#E8629A] hover:bg-[#F27DB0] text-black">
              {loading ? "Creating account…" : "Create account"}
            </button>
          </form>


          <p className="text-xs text-center text-[#9BA0B8] mt-4">How we handle your details: <a href="https://bazzy.tv/privacy/" target="_blank" rel="noopener" className="underline hover:text-white">Privacy policy</a></p>

          <p className="text-sm text-center text-[#7A7F96] mt-6">
            Already have an account?{" "}
            <Link href={`/auth/login?redirect=${encodeURIComponent(redirect)}`} className="text-[#E8629A] hover:underline">Sign in</Link>
          </p>
        </div>
      </div>
    </div>
  );
}

export default function RegisterPage() {
  return <Suspense><RegisterForm /></Suspense>;
}
