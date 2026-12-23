"use client";
import { useState, useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMenuLock } from "@/lib/useMenuLock";
import { useStore } from "@/store/useStore";

const NAV_LINKS = [
  { href: "/", label: "Meetings" },
  { href: "/?new=1", label: "New meeting" },
  { href: "/?schedule=1", label: "Schedule" },
];

// The other Bazzy apps, shown in every header and in the ☰ menu (set at build time; empty hides a link).
// "About" in the menu bar opens this app's About page on bazzy.tv.
const HOME_URL = process.env.NEXT_PUBLIC_BAZZY_HOME_URL ?? "https://bazzy.tv/?home";
const ABOUT_URL = process.env.NEXT_PUBLIC_BAZZY_ABOUT_URL ?? "https://bazzy.tv/about/chat/";

const SISTER_SITES = [
  { href: process.env.NEXT_PUBLIC_BAZZY_TV_URL || "https://video.bazzy.tv", label: "Bazzy TV", hint: "Films" },
  { href: process.env.NEXT_PUBLIC_BAZZY_LIVE_URL ?? "https://live.bazzy.tv", label: "BazzyLive", hint: "Watch live shows" },
  { href: process.env.NEXT_PUBLIC_BAZZYBOX_URL ?? "https://box.bazzy.tv", label: "BazzyBox", hint: "Storage for creators" },
  { href: process.env.NEXT_PUBLIC_BAZZY_MUSIC_URL ?? "https://music.bazzy.tv", label: "Music", hint: "Releases, credits and splits" },
].filter((s) => s.href);

export function Navbar() {
  const pathname = usePathname();
  const { isAuthenticated, wallet, logout, fetchWallet } = useStore();
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  useMenuLock(menuOpen, () => setMenuOpen(false), pathname);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 20);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (isAuthenticated) fetchWallet();
  }, [isAuthenticated]);

  // Inside a meeting the room takes the whole screen
  if (pathname.startsWith("/m/")) return null;

  const creditBalance = wallet?.credit_balance ?? 0;

  return (
    <header
      className={`fixed top-0 left-0 right-0 ${menuOpen ? "z-[65]" : "z-50"} transition-all duration-300 ${
        scrolled || menuOpen ? "bg-[#07070A]/95 backdrop-blur-md shadow-lg" : "bg-gradient-to-b from-black/80 to-transparent"
      }`}
    >
      <div className="max-w-[1440px] mx-auto px-4 md:px-8 h-16 flex items-center gap-6">
        {/* Bazzy logo: back to the bazzy.tv home page, on every page of every app */}
        {/* On phones and tablets the logo opens the menu with the other Bazzy apps instead. */}
        <a
          href={HOME_URL}
          aria-label="Bazzy TV home"
          title="Bazzy TV home"
          className="hidden lg:block flex-shrink-0 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/bazzy-logo.webp" alt="" width={36} height={36} className="w-9 h-9 rounded-lg ring-1 ring-white/15" />
        </a>
        <button
          type="button"
          onClick={() => setMenuOpen(!menuOpen)}
          aria-label="Bazzy apps menu"
          aria-expanded={menuOpen}
          className="lg:hidden flex-shrink-0 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/bazzy-logo.webp" alt="" width={36} height={36} className="w-9 h-9 rounded-lg ring-1 ring-white/15" />
        </button>
        <Link href="/" className="flex items-center gap-2 flex-shrink-0">
          <span className="text-2xl font-black tracking-tight text-white flex items-center gap-1.5">
            BAZZY<span className="text-[#F5C842]">CHAT</span>
            <span className="w-2 h-2 rounded-full bg-[#F5C842]" aria-hidden="true" />
          </span>
        </Link>

        <nav className="hidden lg:flex items-center gap-1 ml-4">
          {NAV_LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className={`px-3 py-1.5 rounded text-sm font-medium whitespace-nowrap transition-colors ${
                pathname === l.href ? "text-white bg-white/10" : "text-[#B9BDD0] hover:text-white hover:bg-white/5"
              }`}
            >
              {l.label}
            </Link>
          ))}
        </nav>

        <div className="flex-1" />

        <nav aria-label="Bazzy apps" className="hidden lg:flex flex-shrink-0 items-center gap-1">
          {SISTER_SITES.map((s) => (
            <a
              key={s.label}
              href={s.href}
              title={s.hint}
              className="px-3 py-1.5 rounded text-sm font-medium whitespace-nowrap text-[#B9BDD0] hover:text-white hover:bg-white/5 transition-colors"
            >
              {s.label}
            </a>
          ))}
        </nav>

        {/* About + Install app on the right, after the other Bazzy sites (phones get them in the menu) */}
        <a href={ABOUT_URL} className="hidden md:block flex-shrink-0 px-3 py-1.5 rounded text-sm font-semibold whitespace-nowrap text-white hover:bg-white/5 transition-colors">
          About
        </a>
        <span data-bazzy-install="" className="hidden md:inline-flex flex-shrink-0 ml-1" suppressHydrationWarning />

        {isAuthenticated ? (
          <div className="flex flex-shrink-0 items-center gap-3">
            <Link href="/wallet" className="hidden md:flex items-center gap-1.5 text-sm font-mono text-[#F5C842]">
              <span>◈</span>
              <span>{wallet ? creditBalance.toLocaleString() : "…"}</span>
            </Link>
            <Link
              href="/?new=1"
              className="hidden sm:flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full font-bold text-black bg-[#F5C842] hover:bg-[#FFD966] transition whitespace-nowrap"
            >
              + New meeting
            </Link>
            <button
              onClick={() => { if (window.confirm("Sign out?")) logout(); }}
              className="hidden lg:inline-flex text-xs px-3 py-1.5 rounded-full border border-white/20 bg-black/40 text-[#B9BDD0] font-semibold hover:text-white hover:border-white/40 transition-colors whitespace-nowrap"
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
              className="text-sm px-4 py-1.5 rounded-full bg-[#F5C842] text-black font-semibold hover:bg-[#FFD966] transition-colors"
            >
              Join
            </Link>
          </div>
        )}

        <button className="lg:hidden flex-shrink-0 w-11 h-11 -mr-1 ml-1 grid place-items-center rounded-full text-white bg-white/10 border border-white/15 hover:bg-white/20 active:scale-95 transition" aria-label="Menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
          {menuOpen ? (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          ) : (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
          )}
        </button>
      </div>

      {menuOpen && (
        <div className="lg:hidden bg-[#07070A] border-t border-white/5 px-4 pb-28 max-h-[calc(100dvh-4rem)] overflow-y-auto overscroll-contain">
          <a href={HOME_URL} className="block py-2.5 text-sm font-semibold text-white border-b border-white/5">
            Bazzy home
          </a>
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
          {SISTER_SITES.map((s) => (
            <a key={s.label} href={s.href} className="block py-2.5 text-sm text-[#B9BDD0] hover:text-white border-b border-white/5">
              {s.label} <span className="text-[#7A7F96]">· {s.hint}</span>
            </a>
          ))}
          <a href={ABOUT_URL} className="block py-2.5 text-sm font-semibold text-white border-b border-white/5">
            About
          </a>
          <span data-bazzy-install="" className="block py-2.5 border-b border-white/5" suppressHydrationWarning />
          {isAuthenticated && (
            <>
              <Link href="/wallet" onClick={() => setMenuOpen(false)} className="block py-2.5 text-sm font-mono text-[#F5C842] border-b border-white/5">
                ◈ {wallet ? creditBalance.toLocaleString() : "…"} credits
              </Link>
              <button
                onClick={() => { setMenuOpen(false); if (window.confirm("Sign out?")) logout(); }}
                className="mt-4 w-full py-2.5 rounded-full border border-white/20 text-sm font-semibold text-[#B9BDD0] hover:text-white hover:border-white/40"
              >
                Sign out
              </button>
            </>
          )}
        </div>
      )}
    </header>
  );
}
