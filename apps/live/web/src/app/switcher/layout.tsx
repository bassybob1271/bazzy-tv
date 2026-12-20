import type { Metadata, Viewport } from "next";

// Full screen on iPad and iPhone: Share → Add to Home Screen opens it like an app.
export const viewport: Viewport = {
  themeColor: "#000000",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
};

export const metadata: Metadata = {
  title: "Bazzy Switch",
  description: "Switch a Bazzy Live show's ATEM from an iPad or iPhone.",
  robots: { index: false, follow: false },
  // Its own home-screen app: name "Switch", its own icon, opens straight to the switcher (not Bazzy Live)
  manifest: "/brand/switch/manifest.webmanifest?v=1",
  icons: {
    icon: [{ url: "/brand/switch/favicon-32.png?v=1", sizes: "32x32" }, { url: "/brand/switch/favicon-16.png?v=1", sizes: "16x16" }],
    apple: "/brand/switch/apple-touch-icon.png?v=1",
  },
  appleWebApp: { capable: true, title: "Switch", statusBarStyle: "black-translucent" },
};

export default function SwitcherLayout({ children }: { children: React.ReactNode }) {
  return children;
}
