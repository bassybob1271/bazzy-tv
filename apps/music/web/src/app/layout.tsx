import type { Metadata, Viewport } from "next";
import Script from "next/script";
import "./globals.css";
import { Navbar } from "@/components/layout/Navbar";
import { SessionHandoff } from "@/components/auth/SessionHandoff";
import { Shell } from "@/components/layout/Shell";
import { PlayerBar } from "@/components/player/PlayerBar";

export const viewport: Viewport = { themeColor: "#07070A" };

export const metadata: Metadata = {
  manifest: "/brand/icons/manifest.webmanifest?v=3",
  icons: { icon: [{ url: "/brand/icons/favicon-32.png", sizes: "32x32" }, { url: "/brand/icons/favicon-16.png", sizes: "16x16" }], apple: "/brand/icons/apple-touch-icon.png?v=3" },
  appleWebApp: { capable: true, title: "Music", statusBarStyle: "black-translucent" },
  title: "Bazzy Music — Music that pays the people who make it",
  description:
    "Releases with full credits, publishing and splits. Fans listen with Bazzy credits and the artist's share lands the moment they press play. Music videos and concerts from Bazzy Live.",
  metadataBase: new URL("https://music.bazzy.tv"),
  openGraph: {
    title: "Bazzy Music",
    description: "Every credit, every split, paid the moment you press play.",
    url: "https://music.bazzy.tv",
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
        <Script src="/brand/icons/bazzy-install.js?v=2" strategy="afterInteractive" />
        <Shell>{children}</Shell>
        <PlayerBar />
      </body>
    </html>
  );
}
