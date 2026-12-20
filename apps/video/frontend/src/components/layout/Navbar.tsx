"use client";
import { useState, useEffect } from "react";
import Link from "next/link";
import { useRouter, usePathname } from "next/navigation";
import { useStore } from "@/store/useStore";

const NAV_LINKS = [
  { href: "/", label: "Home" },
  { href: "/discover", label: "Discover" },
  { href: "/discover?category=documentary", label: "Documentary" },
  { href: "/discover?category=romance", label: "Romance" },
  { href: "/discover?category=crime", label: "Crime" },
  { href: "/discover?category=horror", label: "Horror" },
  { href: "/discover?category=vintage_tv", label: "Vintage TV" },
  { href: "/discover?category=classics", label: "Classics" },
  { href: "/discover?category=new_releases", label: "New" },
  { href: "/discover?category=concerts", label: "Live Concerts" },
];

// The other two Bazzy sites, shown in every header (set at build time; empty hides a link).
// "About" in the menu bar opens this app's About page on bazzy.tv.
const HOME_URL = process.env.NEXT_PUBLIC_BAZZY_HOME_URL ?? "https://bazzy.tv/?home";
const ABOUT_URL = process.env.NEXT_PUBLIC_BAZZY_ABOUT_URL ?? "https://bazzy.tv/about/tv/";

const SISTER_SITES = [
  { href: process.env.NEXT_PUBLIC_BAZZY_LIVE_URL ?? "https://live.bazzy.tv", label: "BazzyLive", hint: "Watch live shows", live: true },
  { href: process.env.NEXT_PUBLIC_BAZZYBOX_URL ?? "https://box.bazzy.tv", label: "BazzyBox", hint: "Storage for creators", live: false },
  { href: process.env.NEXT_PUBLIC_BAZZY_CHAT_URL ?? "https://chat.bazzy.tv", label: "Chat", hint: "Video meetings", live: false, chat: true },
  { href: process.env.NEXT_PUBLIC_BAZZY_MUSIC_URL ?? "https://music.bazzy.tv", label: "Music", hint: "Releases, credits and splits", live: false, chat: false },
].filter((s) => s.href);

export function Navbar() {
  const router = useRouter();
  const pathname = usePathname();
  const { isAuthenticated, wallet, role, logout, fetchWallet } = useStore();
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 20);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (isAuthenticated) fetchWallet();
  }, [isAuthenticated]);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (searchQuery.trim()) {
      router.push(`/discover?q=${encodeURIComponent(searchQuery.trim())}`);
      setSearchQuery("");
    }
  };

  const creditBalance = wallet?.credit_balance ?? 0;
  const creditColor =
    !wallet ? "text-[#B9BDD0]"
    : creditBalance < 100 ? "text-[#E05252]"
    : creditBalance < 300 ? "text-[#F5C842]"
    : "text-[#3DCC7E]";

  return (
    <header
      className={`fixed top-0 left-0 right-0 z-50 transition-all duration-300 ${
        scrolled ? "bg-[#07070A]/95 backdrop-blur-md shadow-lg" : "bg-gradient-to-b from-black/80 to-transparent"
      }`}
    >
      <div className="max-w-[1440px] mx-auto px-4 md:px-8 h-16 flex items-center gap-6">
        {/* Bazzy logo: back to the bazzy.tv home page, on every page of every app */}
        <a
          href={HOME_URL}
          aria-label="Bazzy TV home"
          title="Bazzy TV home"
          className="flex-shrink-0 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/bazzy-logo.webp" alt="" width={36} height={36} className="w-9 h-9 rounded-lg ring-1 ring-white/15" />
        </a>
        {/* Logo */}
        <Link href="/" className="flex items-center gap-2 flex-shrink-0">
          <span className="text-2xl font-black tracking-tight text-white">
            BAZZY<span className="text-[#FF8A3D]">TV</span>
          </span>
        </Link>

        {/* Desktop nav */}
        <nav className="hidden xl:flex items-center gap-1 ml-2">
          {NAV_LINKS.slice(0, 2).map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className={`px-3 py-1.5 rounded text-sm font-medium transition-colors ${
                pathname === l.href
                  ? "text-white bg-white/10"
                  : "text-[#B9BDD0] hover:text-white hover:bg-white/5"
              }`}
            >
              {l.label}
            </Link>
          ))}
        </nav>

        {/* Spacer */}
        <div className="flex-1" />

        {/* Bazzy Live + BazzyBox + Chat */}
        <nav aria-label="Bazzy sites" className="hidden lg:flex flex-shrink-0 items-center gap-1">
          {SISTER_SITES.map((s) => (
            <a
              key={s.label}
              href={s.href}
              title={s.hint}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded text-sm font-medium text-[#B9BDD0] hover:text-white hover:bg-white/5 transition-colors"
            >
              {s.live && <span aria-hidden="true" className="w-2 h-2 rounded-full bg-[#FF3D5A]" />}
              {"chat" in s && s.chat ? <span className="font-bold text-[#F5C842]">{s.label}</span> : s.label}
            </a>
          ))}
          {/* About + Install app: once, on the right (phones get them in the menu) */}
          <a href={ABOUT_URL} className="hidden md:block px-3 py-1.5 rounded text-sm font-semibold whitespace-nowrap text-white hover:bg-white/5 transition-colors">
            About
          </a>
          <span data-bazzy-install="" className="hidden md:inline-flex ml-1" suppressHydrationWarning />
        </nav>

        {/* Search */}
        <Link href="/discover" aria-label="Search" title="Search" className="hidden md:flex 2xl:hidden flex-shrink-0 w-8 h-8 items-center justify-center rounded-full text-[#B9BDD0] hover:text-white hover:bg-white/5">🔍</Link>
        <form onSubmit={handleSearch} className="hidden 2xl:flex items-center">
          <div className="relative">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search or describe a mood…"
              className="bg-white/8 border border-white/10 rounded-full px-4 py-1.5 text-sm text-white placeholder-[#7A7F96]
                         w-56 focus:w-64 focus:outline-none focus:border-[#FF8A3D] transition-all duration-300"
            />
            <button type="submit" className="absolute right-3 top-1/2 -translate-y-1/2 text-[#7A7F96] hover:text-white">
              🔍
            </button>
          </div>
        </form>

        {/* Auth / credits */}
        {isAuthenticated ? (
          <div className="flex flex-shrink-0 items-center gap-2 md:gap-3">
            {/* Credit balance: on every screen size, right before + Credits (smaller on phones) */}
            <Link href="/wallet" title="Your credit balance"
                  className={`flex items-center gap-1 md:gap-1.5 text-xs md:text-sm font-mono whitespace-nowrap ${creditColor}`}>
              <span>◈</span>
              <span>{wallet ? creditBalance.toLocaleString() : "…"}</span>
            </Link>

            {/* Filmmaker / Admin links */}
            {(role === "filmmaker" || role === "admin") && (
              <Link
                href={role === "admin" ? "/admin" : "/filmmaker"}
                className="hidden md:block text-xs px-2.5 py-1 rounded border border-[#FF8A3D]/40 text-[#FF8A3D] hover:bg-[#FF8A3D]/10 transition-colors"
              >
                {role === "admin" ? "Admin" : "Dashboard"}
              </Link>
            )}

            <Link href="/splits" className="hidden md:block text-xs px-2.5 py-1 rounded border border-white/15 text-[#B9BDD0] hover:text-white hover:border-white/30 transition-colors">
              Splits
            </Link>

            {/* Add credits */}
            <Link
              href="/wallet"
              aria-label="Add credits"
              className="text-xs px-3 py-1.5 rounded-full bg-[#FF8A3D] text-[#07070A] font-semibold hover:bg-[#FFA463] transition-colors whitespace-nowrap"
            >
              {/* The narrowest phones get just "+" so the balance and ☰ still fit */}
              +<span className="max-[379px]:hidden"> Credits</span>
            </Link>

            {/* Sign out: its own bubble on wide screens; narrower screens have it in the ☰ menu, so it never crowds the header */}
            <button
              onClick={() => { if (window.confirm("Sign out?")) logout(); }}
              className="hidden xl:inline-flex text-xs px-3 py-1.5 rounded-full border border-white/20 bg-black/40 backdrop-blur text-[#B9BDD0] font-semibold hover:text-white hover:border-white/40 transition-colors whitespace-nowrap"
            >
              Sign out
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <Link href="/auth/login" className="text-sm text-[#B9BDD0] hover:text-white transition-colors px-3 py-1.5">
              Sign in
            </Link>
            <Link
              href="/auth/register"
              className="text-sm px-4 py-1.5 rounded-full bg-[#FF8A3D] text-[#07070A] font-semibold hover:bg-[#FFA463] transition-colors"
            >
              Join
            </Link>
          </div>
        )}

        {/* Mobile menu toggle */}
        <button
          className="flex-shrink-0 w-11 h-11 -mr-1 ml-1 grid place-items-center rounded-full text-white bg-white/10 border border-white/15 hover:bg-white/20 active:scale-95 transition"
          aria-label="Menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen(!menuOpen)}
        >
          {menuOpen ? (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          ) : (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
          )}
        </button>
      </div>

      {/* Mobile menu */}
      {menuOpen && (
        <div className="bg-[#07070A] border-t border-white/5 px-4 pb-4 max-h-[calc(100dvh-4rem)] overflow-y-auto lg:absolute lg:top-16 lg:right-4 xl:right-[max(1rem,calc((100vw-1440px)/2+1rem))] lg:w-96 lg:rounded-b-2xl lg:border lg:border-white/10 lg:shadow-2xl lg:shadow-black/60">
          <form onSubmit={handleSearch} className="pt-4 pb-2">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search or describe a mood…"
              className="w-full bg-white/8 border border-white/10 rounded-lg px-4 py-2 text-sm text-white placeholder-[#7A7F96] focus:outline-none focus:border-[#FF8A3D]"
            />
          </form>
          {NAV_LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              onClick={() => setMenuOpen(false)}
              className="block py-2.5 text-sm text-[#B9BDD0] hover:text-white border-b border-white/5"
            >
              {l.label}
            </Link>
          ))}
          <a href={ABOUT_URL} className="block py-2.5 text-sm font-semibold text-white border-b border-white/5">
            About
          </a>
          <span data-bazzy-install="" className="block py-2.5 border-b border-white/5" suppressHydrationWarning />
          {isAuthenticated && (
            <>
              {(role === "filmmaker" || role === "admin") && (
                <Link href={role === "admin" ? "/admin" : "/filmmaker"} onClick={() => setMenuOpen(false)}
                  className="block py-2.5 text-sm text-white border-b border-white/5">
                  {role === "admin" ? "Admin" : "Dashboard"}
                </Link>
              )}
              <Link href="/splits" onClick={() => setMenuOpen(false)} className="block py-2.5 text-sm text-white border-b border-white/5">
                Splits <span className="text-[#7A7F96]">· who gets paid</span>
              </Link>
            </>
          )}
          {SISTER_SITES.map((s) => (
            <a
              key={s.label}
              href={s.href}
              className="flex items-center gap-2 py-2.5 text-sm text-[#B9BDD0] hover:text-white border-b border-white/5"
            >
              {s.live && <span aria-hidden="true" className="w-2 h-2 rounded-full bg-[#FF3D5A]" />}
              {"chat" in s && s.chat ? <span className="font-bold text-[#F5C842]">{s.label}</span> : s.label} <span className="text-[#7A7F96]">· {s.hint}</span>
            </a>
          ))}
          {isAuthenticated && wallet && (
            <div className={`pt-3 text-sm font-mono ${creditColor}`}>
              ◈ {creditBalance.toLocaleString()} credits
            </div>
          )}
          {isAuthenticated && (
            <button
              onClick={() => { setMenuOpen(false); if (window.confirm("Sign out?")) logout(); }}
              className="mt-4 w-full py-2.5 rounded-full border border-white/20 text-sm font-semibold text-[#B9BDD0] hover:text-white hover:border-white/40"
            >
              Sign out
            </button>
          )}
        </div>
      )}
    </header>
  );
}
