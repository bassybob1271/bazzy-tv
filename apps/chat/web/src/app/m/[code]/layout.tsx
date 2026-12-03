import type { Metadata } from "next";

// The preview card Messages, WhatsApp, Slack and email show for a meeting link: its title and, when it's
// scheduled, the day and time. Previews are made on the server, so the time is written in Bazzy's home
// time zone (CHAT_TIMEZONE, New York by default) with the zone named; inside the page each person sees
// their own local time.
const API = (process.env.API_INTERNAL_URL || "http://localhost:8000").replace(/\/$/, "");
const TZ = process.env.CHAT_TIMEZONE || "America/New_York";

type MeetingInfo = { title: string; host_name: string; starts_at: string | null; ended: boolean };

export async function generateMetadata({ params }: { params: { code: string } }): Promise<Metadata> {
  const fallback: Metadata = { title: "Bazzy Chat meeting", description: "Join the video meeting on Bazzy Chat. One link, nothing to download." };
  try {
    const r = await fetch(`${API}/api/v1/chat/meetings/${encodeURIComponent(params.code)}`, { cache: "no-store" });
    if (!r.ok) return fallback;
    const m: MeetingInfo = await r.json();
    let when = "";
    if (m.starts_at) {
      const d = new Date(m.starts_at);
      const day = d.toLocaleDateString("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric" });
      const time = d.toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit", timeZoneName: "short" });
      when = `${day} at ${time}`;
    }
    const title = when ? `${m.title} · ${when}` : m.title;
    const description = m.ended
      ? "This meeting has ended."
      : `${when ? `${when}. ` : ""}Video meeting hosted by ${m.host_name} on Bazzy Chat. Tap to join: no download needed.`;
    return {
      title: `${title} | Bazzy Chat`,
      description,
      openGraph: { title, description, siteName: "Bazzy Chat", type: "website" },
      twitter: { card: "summary", title, description },
    };
  } catch {
    return fallback;
  }
}

export default function MeetingLayout({ children }: { children: React.ReactNode }) {
  return children;
}
