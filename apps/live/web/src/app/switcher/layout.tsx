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
  title: "Bazzy Black · Switcher",
  description: "Switch a Bazzy Live show's ATEM from an iPad or iPhone.",
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: "Bazzy Black", statusBarStyle: "black-translucent" },
};

export default function SwitcherLayout({ children }: { children: React.ReactNode }) {
  return children;
}
