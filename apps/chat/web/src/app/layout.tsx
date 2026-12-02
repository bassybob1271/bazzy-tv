import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Navbar } from "@/components/layout/Navbar";
import { SessionHandoff } from "@/components/auth/SessionHandoff";
import { Shell } from "@/components/layout/Shell";

export const viewport: Viewport = { themeColor: "#0A0C14" };

export const metadata: Metadata = {
  title: "Bazzy Chat — Meet face to face",
  description:
    "Video meetings on Bazzy TV: one link, no downloads, studio-grade picture and sound. Same account and wallet as Bazzy TV, Bazzy Live and BazzyBox.",
  metadataBase: new URL("https://chat.bazzy.tv"),
  icons: { icon: "/brand/bazzy-bug.png", apple: "/brand/apple-touch-icon.png" },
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
      <body className="min-h-screen bg-[#0A0C14] text-white antialiased">
        <Navbar />
        <SessionHandoff />
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
