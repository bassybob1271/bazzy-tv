import type { Metadata, Viewport } from "next";

export const viewport: Viewport = { themeColor: "#000000", width: "device-width", initialScale: 1, viewportFit: "cover" };
export const metadata: Metadata = {
  title: "Bazzy Switch · Phone camera",
  robots: { index: false, follow: false },
};

export default function PhoneLayout({ children }: { children: React.ReactNode }) {
  return children;
}
