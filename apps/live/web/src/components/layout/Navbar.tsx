"use client";
import { useState, useEffect } from "react";
import Link from "next/link";
import { useRouter, usePathname } from "next/navigation";
import { useStore } from "@/store/useStore";

const NAV_LINKS = [
  { href: "/", label: "Home" },
  { href: "/discover", label: "Discover" },
  { href: "/discover?category=concerts", label: "Concerts" },
  { href: "/discover?category=album_releases", label: "Album Releases" },
  { href: "/discover?category=listening", label: "Listening" },
  { href: "/discover?category=screenings", label: "Screenings" },
  { href: "/discover?category=sound_baths", label: "Sound Baths" },
];

// The other Bazzy apps, shown in every header and the ☰ menu (set at build time; empty hides a link).
const SISTER_SITES = [
  { href: process.env.NEXT_PUBLIC_BAZZY_TV_URL || "https://video.bazzy.tv", label: "Bazzy TV", hint: "Films", chat: false },
  { href: process.env.NEXT_PUBLIC_BAZZYBOX_URL ?? "https://box.bazzy.tv", label: "BazzyBox", hint: "Storage for creators", chat: false },
  { href: process.env.NEXT_PUBLIC_BAZZY_CHAT_URL ?? "https://chat.bazzy.tv", label: "Chat", hint: "Video meetings", chat: true },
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
    !wallet ? "text-[#A0A8C0]"
    : creditBalance < 100 ? "text-[#E05252]"
    : creditBalance < 300 ? "text-[#F5C842]"
    : "text-[#3DCC7E]";

  return (
    <header
      className={`fixed top-0 left-0 right-0 z-50 transition-all duration-300 ${
        scrolled ? "bg-[#0A0C14]/95 backdrop-blur-md shadow-lg" : "bg-gradient-to-b from-black/80 to-transparent"
      }`}
    >
      <div className="max-w-[1440px] mx-auto px-4 md:px-8 h-16 flex items-center gap-6">
        {/* Logo */}
        <Link href="/" className="flex items-center gap-2 flex-shrink-0">
          <span className="text-2xl font-black tracking-tight text-white flex items-center gap-1.5">
            BAZZY<span className="text-[#E33B3B]">LIVE</span>
            <span className="w-2 h-2 rounded-full bg-[#E33B3B] animate-pulse" aria-hidden="true" />
          </span>
        </Link>

        {/* Desktop nav */}
        <nav className="hidden xl:flex items-center gap-1 ml-2">
          {NAV_LINKS.slice(0, 2).map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className={`px-3 py-1.5 rounded text-sm font-medium whitespace-nowrap transition-colors ${
                pathname === l.href
                  ? "text-white bg-white/10"
                  : "text-[#A0A8C0] hover:text-white hover:bg-white/5"
              }`}
            >
              {l.label}
            </Link>
          ))}
        </nav>

        {/* Spacer */}
        <div className="flex-1" />

        {/* Bazzy TV + BazzyBox + Chat */}
        <nav aria-label="Bazzy sites" className="hidden lg:flex flex-shrink-0 items-center gap-1">
          {SISTER_SITES.map((s) => (
            <a
              key={s.label}
              href={s.href}
              title={s.hint}
              className="px-3 py-1.5 rounded text-sm font-medium whitespace-nowrap text-[#A0A8C0] hover:text-white hover:bg-white/5 transition-colors"
            >
              {s.chat ? <span className="font-bold text-[#F5C842]">{s.label}</span> : s.label}
            </a>
          ))}
        </nav>

        {/* Search */}
        <Link href="/discover" aria-label="Search" title="Search" className="hidden md:flex 2xl:hidden flex-shrink-0 w-8 h-8 items-center justify-center rounded-full text-[#A0A8C0] hover:text-white hover:bg-white/5">🔍</Link>
        <form onSubmit={handleSearch} className="hidden 2xl:flex items-center">
          <div className="relative">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search artists, shows or a vibe…"
              className="bg-white/8 border border-white/10 rounded-full px-4 py-1.5 text-sm text-white placeholder-[#5A607A]
                         w-56 focus:w-64 focus:outline-none focus:border-[#4F8EF7] transition-all duration-300"
            />
            <button type="submit" className="absolute right-3 top-1/2 -translate-y-1/2 text-[#5A607A] hover:text-white">
              🔍
            </button>
          </div>
        </form>

        {/* Auth / credits */}
        {isAuthenticated ? (
          <div className="flex flex-shrink-0 items-center gap-3">
            {/* Credit balance */}
            <Link href="/wallet" className={`hidden md:flex items-center gap-1.5 text-sm font-mono ${creditColor}`}>
              <span>◈</span>
              <span>{wallet ? creditBalance.toLocaleString() : "…"}</span>
            </Link>

            {/* Anyone signed in can put on a show: straight to the artist dashboard's Go live now */}
            <Link
              href="/filmmaker?golive=1"
              className="hidden md:flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full font-bold text-white bg-[#E33B3B] hover:brightness-110 transition whitespace-nowrap"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-white" /> Go live
            </Link>

            {/* Filmmaker / Admin links */}
            {(role === "filmmaker" || role === "admin") && (
              <Link
                href={role === "admin" ? "/admin" : "/filmmaker"}
                className="hidden md:block text-xs px-2.5 py-1 rounded border border-[#4F8EF7]/40 text-[#4F8EF7] hover:bg-[#4F8EF7]/10 transition-colors"
              >
                {role === "admin" ? "Admin" : "Dashboard"}
              </Link>
            )}
            <a href={`${SISTER_SITES[0]?.href ?? "https://video.bazzy.tv"}/splits`.replace(/\/\/splits$/, "/splits")}
              className="hidden md:block text-xs px-2.5 py-1 rounded border border-white/15 text-[#A0A8C0] hover:text-white hover:border-white/30 transition-colors">
              Splits
            </a>

            {/* Add credits */}
            <Link
              href="/wallet"
              className="text-xs px-3 py-1.5 rounded-full bg-[#4F8EF7] text-white font-semibold hover:bg-[#6AA0FF] transition-colors"
            >
              + Credits
            </Link>

            {/* Sign out: its own bubble on wide screens; narrower screens have it in the ☰ menu, so it never crowds the header */}
            <button
              onClick={() => { if (window.confirm("Sign out?")) logout(); }}
              className="hidden xl:inline-flex text-xs px-3 py-1.5 rounded-full border border-white/20 bg-black/40 backdrop-blur text-[#A0A8C0] font-semibold hover:text-white hover:border-white/40 transition-colors whitespace-nowrap"
            >
              Sign out
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <Link href="/auth/login" className="text-sm text-[#A0A8C0] hover:text-white transition-colors px-3 py-1.5">
              Sign in
            </Link>
            <Link
              href="/auth/register"
              className="text-sm px-4 py-1.5 rounded-full bg-[#4F8EF7] text-white font-semibold hover:bg-[#6AA0FF] transition-colors"
            >
              Join
            </Link>
          </div>
        )}

        {/* Mobile menu toggle */}
        <button
          className="flex-shrink-0 text-white p-1 ml-1"
          aria-label="Menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen(!menuOpen)}
        >
          {menuOpen ? "✕" : "☰"}
        </button>
      </div>

      {/* Mobile menu */}
      {menuOpen && (
        <div className="bg-[#0A0C14] border-t border-white/5 px-4 pb-4 max-h-[calc(100dvh-4rem)] overflow-y-auto lg:absolute lg:top-16 lg:right-4 xl:right-[max(1rem,calc((100vw-1440px)/2+1rem))] lg:w-96 lg:rounded-b-2xl lg:border lg:border-white/10 lg:shadow-2xl lg:shadow-black/60">
          <form onSubmit={handleSearch} className="pt-4 pb-2">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search artists, shows or a vibe…"
              className="w-full bg-white/8 border border-white/10 rounded-lg px-4 py-2 text-sm text-white placeholder-[#5A607A] focus:outline-none focus:border-[#4F8EF7]"
            />
          </form>
          {NAV_LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              onClick={() => setMenuOpen(false)}
              className="block py-2.5 text-sm text-[#A0A8C0] hover:text-white border-b border-white/5"
            >
              {l.label}
            </Link>
          ))}
          {isAuthenticated && (
            <>
              <Link href="/filmmaker?golive=1" onClick={() => setMenuOpen(false)}
                className="block py-2.5 text-sm font-bold text-[#FF5A5A] border-b border-white/5">
                ● Go live now <span className="font-normal text-[#5A607A]">· start a show from OBS or the ATEM</span>
              </Link>
              <Link href="/filmmaker" onClick={() => setMenuOpen(false)}
                className="block py-2.5 text-sm text-white border-b border-white/5">
                Artist dashboard <span className="text-[#5A607A]">· schedule shows, earnings</span>
              </Link>
              {role === "admin" && (
                <Link href="/admin" onClick={() => setMenuOpen(false)} className="block py-2.5 text-sm text-white border-b border-white/5">
                  Admin <span className="text-[#5A607A]">· approve shows</span>
                </Link>
              )}
              <a href={`${SISTER_SITES[0]?.href ?? "https://video.bazzy.tv"}/splits`.replace(/\/\/splits$/, "/splits")}
                className="block py-2.5 text-sm text-white border-b border-white/5">
                Splits <span className="text-[#5A607A]">· who gets paid</span>
              </a>
            </>
          )}
          {SISTER_SITES.map((s) => (
            <a
              key={s.label}
              href={s.href}
              className="block py-2.5 text-sm text-[#A0A8C0] hover:text-white border-b border-white/5"
            >
              {s.chat ? <span className="font-bold text-[#F5C842]">{s.label}</span> : s.label} <span className="text-[#5A607A]">· {s.hint}</span>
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
              className="mt-4 w-full py-2.5 rounded-full border border-white/20 text-sm font-semibold text-[#A0A8C0] hover:text-white hover:border-white/40"
            >
              Sign out
            </button>
          )}
        </div>
      )}
    </header>
  );
}
