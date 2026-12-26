import type { Metadata, Viewport } from "next";
import Script from "next/script";
import "./globals.css";
import { Navbar } from "@/components/layout/Navbar";
import { SessionHandoff } from "@/components/auth/SessionHandoff";
import { SponsorStrip } from "@/components/sponsors/SponsorStrip";

export const viewport: Viewport = { themeColor: "#07070A" };

export const metadata: Metadata = {
  manifest: "/brand/icons/manifest.webmanifest?v=2",
  icons: { icon: [{ url: "/brand/icons/favicon-32.png", sizes: "32x32" }, { url: "/brand/icons/favicon-16.png", sizes: "16x16" }], apple: "/brand/icons/apple-touch-icon.png?v=2" },
  appleWebApp: { capable: true, title: "Bazzy TV", statusBarStyle: "black-translucent" },
  title: "Bazzy TV — Cinema for the Community",
  description:
    "Stream documentaries, romance, crime, horror, and new releases. $10 = 1,000 credits. 80% after fees goes to filmmakers.",
  openGraph: {
    title: "Bazzy TV",
    description: "Cinema for the Community. Powered by co-op credits.",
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
            <span className="text-white font-semibold">BAZZY TV</span> — a co-op platform where 80% of every credit, after fees, goes to the filmmaker.
          </p>
          <p>© {new Date().getFullYear()} Bazzy Live LLC. All rights reserved.</p>
          <div className="flex items-center justify-center gap-6 mt-4">
            <a href="https://bazzy.tv/text-terms" className="hover:text-[#B9BDD0] transition-colors">Text terms</a>
            <a href="https://bazzy.tv/privacy" className="hover:text-[#B9BDD0] transition-colors">Privacy</a>
            <a href="/filmmaker" className="hover:text-[#FF8A3D] transition-colors">Filmmakers</a>
            <a href="/admin" className="hover:text-[#FF8A3D] transition-colors">Admin</a>
          </div>
        </footer>
        <SponsorStrip site="video" fixed />
      </body>
    </html>
  );
}
