import type { Metadata, Viewport } from "next";
import Script from "next/script";
import "./globals.css";
import { Navbar } from "@/components/layout/Navbar";
import { SessionHandoff } from "@/components/auth/SessionHandoff";
import { SponsorStrip } from "@/components/sponsors/SponsorStrip";

export const viewport: Viewport = { themeColor: "#07070A" };

export const metadata: Metadata = {
  manifest: "/brand/icons/manifest.webmanifest?v=3",
  icons: { icon: [{ url: "/brand/icons/favicon-32.png", sizes: "32x32" }, { url: "/brand/icons/favicon-16.png", sizes: "16x16" }], apple: "/brand/icons/apple-touch-icon.png?v=3" },
  appleWebApp: { capable: true, title: "Live", statusBarStyle: "black-translucent" },
  title: "Bazzy Live — Live from the Room",
  description:
    "Livestreamed concerts, album releases, listening sessions, screenings and sound baths. Tickets from $10. 80% after fees goes to the performing artist.",
  metadataBase: new URL("https://live.bazzy.tv"),
  openGraph: {
    title: "Bazzy Live",
    description: "Live from the room. Powered by co-op credits.",
    url: "https://live.bazzy.tv",
    type: "website",
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-[#07070A] text-white antialiased">
        <Navbar />
        <SessionHandoff />
        {/* "Install app" / "Add this app to home screen" button (menu bar, phone menu, or corner pill) */}
        <Script src="/brand/icons/bazzy-install.js?v=3" strategy="afterInteractive" />
        <main className="pt-16">{children}</main>
        <footer className="mt-20 border-t border-white/5 px-6 pt-10 pb-16 text-center text-xs text-[#7A7F96]">
          <p className="mb-2">
            <span className="text-white font-semibold">BAZZY LIVE</span> — a co-op livestreaming platform where 80% of every ticket, after fees, goes to the performing artist.
          </p>
          <p>© {new Date().getFullYear()} Bazzy Live LLC. All rights reserved.</p>
          <div className="flex items-center justify-center gap-6 mt-4">
            <a href="https://bazzy.tv/text-terms" className="hover:text-[#B9BDD0] transition-colors">Text terms</a>
            <a href="https://bazzy.tv/privacy" className="hover:text-[#B9BDD0] transition-colors">Privacy</a>
            <a href="/filmmaker" className="hover:text-[#3DCC7E] transition-colors">Artists</a>
            <a href={process.env.NEXT_PUBLIC_BAZZY_TV_URL || "http://localhost:3000"} className="hover:text-[#3DCC7E] transition-colors">Bazzy TV films</a>
            <a href="/admin" className="hover:text-[#3DCC7E] transition-colors">Admin</a>
          </div>
        </footer>
        <SponsorStrip site="live" fixed skip={["/"]} />
      </body>
    </html>
  );
}
