import type { Metadata } from "next";

const API = (process.env.API_INTERNAL_URL || "http://localhost:8001").replace(/\/$/, "");

type Show = { title: string; synopsis?: string | null; poster_url?: string | null; venue?: string | null; starts_at?: string | null };

/** What a show's link looks like when it's texted or posted: its own name, night, venue and poster. */
export async function generateMetadata({ params }: { params: { slug: string } }): Promise<Metadata> {
  const path = `/watch/${encodeURIComponent(params.slug)}`;
  let show: Show;
  try {
    const res = await fetch(`${API}/api/v1/titles/${encodeURIComponent(params.slug)}`, {
      next: { revalidate: 60 }, signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return {};
    show = await res.json();
  } catch {
    return {};   // the site's own title and description
  }
  const when = show.starts_at && new Date(show.starts_at).toLocaleString("en-US", {
    timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
  });
  const description = [when, show.venue, show.synopsis].filter(Boolean).join(" · ") || "Live from the room on Bazzy Live.";
  const images = show.poster_url ? [{ url: show.poster_url, alt: show.title }] : undefined;
  return {
    title: `${show.title} · Bazzy Live`,
    description,
    alternates: { canonical: path },
    openGraph: { title: show.title, description, url: path, siteName: "Bazzy Live", type: "website", images },
    twitter: { card: images ? "summary_large_image" : "summary", title: show.title, description, images },
  };
}

export default function WatchLayout({ children }: { children: React.ReactNode }) {
  return children;
}
