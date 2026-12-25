import type { Metadata, Viewport } from "next";
import Script from "next/script";
import "./globals.css";
import { Navbar } from "@/components/layout/Navbar";
import { SessionHandoff } from "@/components/auth/SessionHandoff";
import { Shell } from "@/components/layout/Shell";

export const viewport: Viewport = { themeColor: "#07070A" };

export const metadata: Metadata = {
  manifest: "/brand/icons/manifest.webmanifest?v=2",
  icons: { icon: [{ url: "/brand/icons/favicon-32.png", sizes: "32x32" }, { url: "/brand/icons/favicon-16.png", sizes: "16x16" }], apple: "/brand/icons/apple-touch-icon.png?v=2" },
  appleWebApp: { capable: true, title: "Chat", statusBarStyle: "black-translucent" },
  title: "Bazzy Chat — Meet face to face",
  description:
    "Video meetings on Bazzy TV: one link, no downloads, studio-grade picture and sound. Same account and wallet as Bazzy TV, Bazzy Live and BazzyBox.",
  metadataBase: new URL("https://chat.bazzy.tv"),
  openGraph: {
    title: "Bazzy Chat",
    description: "Meet face to face. One link, no downloads.",
    url: "https://chat.bazzy.tv",
    type: "website",
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <head>
        {/* Camera and mic only work on https: move any http visit (other than this computer) to https */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              "if(location.protocol==='http:'&&!/^(localhost|127\\.0\\.0\\.1|\\[::1\\])$/.test(location.hostname)&&/\\.bazzy\\.tv$/.test(location.hostname)){location.replace('https://'+location.host+location.pathname+location.search+location.hash)}",
          }}
        />
      </head>
      <body className="min-h-screen bg-[#07070A] text-white antialiased">
        <Navbar />
        <SessionHandoff />
        {/* "Install app" / "Add this app to home screen" button (menu bar, phone menu, or corner pill) */}
        <Script src="/brand/icons/bazzy-install.js?v=2" strategy="afterInteractive" />
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
