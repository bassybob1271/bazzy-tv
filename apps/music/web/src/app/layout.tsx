import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Navbar } from "@/components/layout/Navbar";
import { SessionHandoff } from "@/components/auth/SessionHandoff";
import { Shell } from "@/components/layout/Shell";
import { PlayerBar } from "@/components/player/PlayerBar";

export const viewport: Viewport = { themeColor: "#0A0C14" };

export const metadata: Metadata = {
  title: "Bazzy Music — Music that pays the people who make it",
  description:
    "Releases with full credits, publishing and splits. Fans listen with Bazzy credits and the artist's share lands the moment they press play. Music videos and concerts from Bazzy Live.",
  metadataBase: new URL("https://music.bazzy.tv"),
  icons: { icon: "/brand/bazzy-bug.png", apple: "/brand/apple-touch-icon.png" },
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
      <body className="min-h-screen bg-[#0A0C14] text-white antialiased">
        <Navbar />
        <SessionHandoff />
        <Shell>{children}</Shell>
        <PlayerBar />
      </body>
    </html>
  );
}
