"use client";
import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useStore } from "@/store/useStore";
import { api } from "@/lib/api";

const NAV_LINKS = [
  { href: "/", label: "Home" },
  { href: "/artists", label: "Artists" },
  { href: "/videos", label: "Videos & concerts" },
  { href: "/library", label: "My music" },
  { href: "/messages", label: "Messages" },
];

// Signed-in only: the artist back end, opened on the heat map, analytics and live credit counter
const ADMIN = { href: "/studio#fans", label: "Admin" };

// The other Bazzy apps, shown in every header and in the ☰ menu (set at build time; empty hides a link).
// "About" in the menu bar opens this app's About page on bazzy.tv.
const HOME_URL = process.env.NEXT_PUBLIC_BAZZY_HOME_URL ?? "https://bazzy.tv/?home";
const ABOUT_URL = process.env.NEXT_PUBLIC_BAZZY_ABOUT_URL ?? "https://bazzy.tv/about/music/";

const SISTER_SITES = [
  { href: process.env.NEXT_PUBLIC_BAZZY_TV_URL || "https://video.bazzy.tv", label: "Bazzy TV", hint: "Films" },
  { href: process.env.NEXT_PUBLIC_BAZZY_LIVE_URL ?? "https://live.bazzy.tv", label: "BazzyLive", hint: "Watch live shows" },
  { href: process.env.NEXT_PUBLIC_BAZZYBOX_URL ?? "https://box.bazzy.tv", label: "BazzyBox", hint: "Storage for creators" },
  { href: process.env.NEXT_PUBLIC_BAZZY_CHAT_URL ?? "https://chat.bazzy.tv", label: "Chat", hint: "Video meetings" },
].filter((s) => s.href);

export function Navbar() {
  const pathname = usePathname();
  const { isAuthenticated, wallet, logout, fetchWallet } = useStore();
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 20);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (isAuthenticated) fetchWallet();
  }, [isAuthenticated]);

  // Unread messages: a badge on "Messages", checked on load, on each page change and every minute
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    if (!isAuthenticated) { setUnread(0); return; }
    const check = () => api.music.unread().then((r) => setUnread(r.unread)).catch(() => {});
    check();
    const id = setInterval(check, 60_000);
    window.addEventListener("bazzy-unread", check);
    return () => { clearInterval(id); window.removeEventListener("bazzy-unread", check); };
  }, [isAuthenticated, pathname]);

  const creditBalance = wallet?.credit_balance ?? 0;

  // The ◈ credits menu: wallet, sync requests, purchases. Closes on a click outside or on Escape.
  const [creditsOpen, setCreditsOpen] = useState(false);
  const creditsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!creditsOpen) return;
    const away = (e: MouseEvent) => { if (!creditsRef.current?.contains(e.target as Node)) setCreditsOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setCreditsOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [creditsOpen]);
  useEffect(() => setCreditsOpen(false), [pathname]);

  return (
    <header
      className={`fixed top-0 left-0 right-0 z-50 transition-all duration-300 ${
        scrolled || menuOpen ? "bg-[#0A0C14]/95 backdrop-blur-md shadow-lg" : "bg-gradient-to-b from-black/80 to-transparent"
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
            BAZZY<span className="text-[#E8629A]">MUSIC</span>
            <span className="w-2 h-2 rounded-full bg-[#E8629A]" aria-hidden="true" />
          </span>
        </Link>

        <nav className="hidden lg:flex items-center gap-1 ml-4">
          {NAV_LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className={`px-3 py-1.5 rounded text-sm font-medium whitespace-nowrap transition-colors ${
                pathname === l.href ? "text-white bg-white/10" : "text-[#A0A8C0] hover:text-white hover:bg-white/5"
              }`}
            >
              {l.label}
              {l.href === "/messages" && unread > 0 && (
                <span className="ml-1.5 inline-grid place-items-center min-w-[18px] h-[18px] px-1 rounded-full bg-[#5B9BFF] text-black text-[10px] font-bold align-middle">{unread > 99 ? "99+" : unread}</span>
              )}
            </Link>
          ))}
          {isAuthenticated && (
            <a href={ADMIN.href}
                  className={`px-3 py-1.5 rounded text-sm font-medium whitespace-nowrap transition-colors ${
                    pathname === "/studio" ? "text-white bg-white/10" : "text-[#A0A8C0] hover:text-white hover:bg-white/5"}`}>
              {ADMIN.label}
            </a>
          )}
          <a
            href={ABOUT_URL}
            className="hidden md:block px-3 py-1.5 rounded text-sm font-semibold whitespace-nowrap text-white hover:bg-white/5 transition-colors"
          >
            About
          </a>
        </nav>

        <div className="flex-1" />

        <nav aria-label="Bazzy apps" className="hidden lg:flex flex-shrink-0 items-center gap-1">
          {SISTER_SITES.map((s) => (
            <a
              key={s.label}
              href={s.href}
              title={s.hint}
              className="px-3 py-1.5 rounded text-sm font-medium whitespace-nowrap text-[#A0A8C0] hover:text-white hover:bg-white/5 transition-colors"
            >
              {s.label}
            </a>
          ))}
        </nav>

        {isAuthenticated ? (
          <div className="flex flex-shrink-0 items-center gap-3">
            <div className="relative hidden md:block" ref={creditsRef}>
              <button onClick={() => setCreditsOpen(!creditsOpen)} aria-haspopup="menu" aria-expanded={creditsOpen}
                      className="flex items-center gap-1.5 text-sm font-mono text-[#F5C842] hover:opacity-80">
                <span>◈</span>
                <span>{wallet ? creditBalance.toLocaleString() : "…"}</span>
                <span className="text-[10px] text-[#A0A8C0]">▾</span>
              </button>
              {creditsOpen && (
                <div role="menu" className="absolute right-0 mt-2 w-56 rounded-xl border border-white/10 bg-[#12151E] shadow-2xl py-1.5 text-sm">
                  <Link role="menuitem" href="/wallet" onClick={() => setCreditsOpen(false)} className="block px-4 py-2 hover:bg-white/5">
                    Wallet & top up <span className="float-right font-mono text-[#F5C842]">◈ {wallet ? creditBalance.toLocaleString() : "…"}</span>
                  </Link>
                  <Link role="menuitem" href="/sync" onClick={() => setCreditsOpen(false)} className="block px-4 py-2 hover:bg-white/5">
                    Sync requests <span className="text-[11px] text-[#5A607A]">· licenses</span>
                  </Link>
                  <Link role="menuitem" href="/library" onClick={() => setCreditsOpen(false)} className="block px-4 py-2 hover:bg-white/5">
                    Songs I've bought
                  </Link>
                </div>
              )}
            </div>
            <Link
              href="/studio"
              className="hidden sm:flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full font-bold text-black bg-[#E8629A] hover:bg-[#F27DB0] transition whitespace-nowrap"
            >
              Artist studio
            </Link>
            <button
              onClick={() => { if (window.confirm("Sign out?")) logout(); }}
              className="hidden lg:inline-flex text-xs px-3 py-1.5 rounded-full border border-white/20 bg-black/40 text-[#A0A8C0] font-semibold hover:text-white hover:border-white/40 transition-colors whitespace-nowrap"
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
              className="text-sm px-4 py-1.5 rounded-full bg-[#E8629A] text-black font-semibold hover:bg-[#F27DB0] transition-colors"
            >
              Join
            </Link>
          </div>
        )}

        <button className="lg:hidden text-white p-1 ml-1" aria-label="Menu" onClick={() => setMenuOpen(!menuOpen)}>
          {menuOpen ? "✕" : "☰"}
        </button>
      </div>

      {menuOpen && (
        <div className="lg:hidden bg-[#0A0C14]/98 border-t border-white/5 px-4 pb-4">
          <a href={HOME_URL} className="block py-2.5 text-sm font-semibold text-white border-b border-white/5">
            Bazzy home
          </a>
          {NAV_LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              onClick={() => setMenuOpen(false)}
              className="block py-2.5 text-sm text-[#A0A8C0] hover:text-white border-b border-white/5"
            >
              {l.label}
              {l.href === "/messages" && unread > 0 && (
                <span className="ml-1.5 inline-grid place-items-center min-w-[18px] h-[18px] px-1 rounded-full bg-[#5B9BFF] text-black text-[10px] font-bold align-middle">{unread > 99 ? "99+" : unread}</span>
              )}
            </Link>
          ))}
          {SISTER_SITES.map((s) => (
            <a key={s.label} href={s.href} className="block py-2.5 text-sm text-[#A0A8C0] hover:text-white border-b border-white/5">
              {s.label} <span className="text-[#5A607A]">· {s.hint}</span>
            </a>
          ))}
          <a href={ABOUT_URL} className="block py-2.5 text-sm font-semibold text-white border-b border-white/5">
            About
          </a>
          {isAuthenticated && (
            <>
              <a href={ADMIN.href} onClick={() => setMenuOpen(false)} className="block py-2.5 text-sm font-semibold text-white border-b border-white/5">
                Admin <span className="text-[#5A607A] font-normal">· heat map, analytics, credits</span>
              </a>
              <Link href="/studio" onClick={() => setMenuOpen(false)} className="block py-2.5 text-sm font-semibold text-white border-b border-white/5">
                Artist studio
              </Link>
              <Link href="/wallet" onClick={() => setMenuOpen(false)} className="block py-2.5 text-sm font-mono text-[#F5C842] border-b border-white/5">
                ◈ {wallet ? creditBalance.toLocaleString() : "…"} credits
              </Link>
              <Link href="/sync" onClick={() => setMenuOpen(false)} className="block py-2.5 pl-4 text-sm text-[#A0A8C0] border-b border-white/5">
                Sync requests
              </Link>
              <button
                onClick={() => { setMenuOpen(false); if (window.confirm("Sign out?")) logout(); }}
                className="mt-4 w-full py-2.5 rounded-full border border-white/20 text-sm font-semibold text-[#A0A8C0] hover:text-white hover:border-white/40"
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
