import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Navbar } from "@/components/layout/Navbar";
import { SessionHandoff } from "@/components/auth/SessionHandoff";
import { SponsorStrip } from "@/components/sponsors/SponsorStrip";

export const viewport: Viewport = { themeColor: "#07070A" };

export const metadata: Metadata = {
  title: "Bazzy TV — Cinema for the Community",
  description:
    "Stream documentaries, romance, crime, horror, and new releases. $10 = 1,000 credits. 80% goes to filmmakers.",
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
        <main className="pt-16">{children}</main>
        <footer className="mt-20 border-t border-white/5 px-6 pt-10 pb-16 text-center text-xs text-[#7A7F96]">
          <p className="mb-2">
            <span className="text-white font-semibold">BAZZY TV</span> — a co-op platform where 80% of every credit goes to the filmmaker.
          </p>
          <p>© {new Date().getFullYear()} Bazzy Live LLC. All rights reserved.</p>
          <div className="flex items-center justify-center gap-6 mt-4">
            <a href="/terms" className="hover:text-[#B9BDD0] transition-colors">Terms</a>
            <a href="/privacy" className="hover:text-[#B9BDD0] transition-colors">Privacy</a>
            <a href="/filmmaker" className="hover:text-[#FF8A3D] transition-colors">Filmmakers</a>
            <a href="/admin" className="hover:text-[#FF8A3D] transition-colors">Admin</a>
          </div>
        </footer>
        <SponsorStrip site="video" fixed />
      </body>
    </html>
  );
}
