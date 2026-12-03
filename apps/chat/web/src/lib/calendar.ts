/** "Add to calendar" for a scheduled Bazzy Chat meeting: Google Calendar link, or an .ics file
 *  (served by the API) that Apple Calendar, Outlook and most other calendar apps open. Booked for 1 hour. */
import type { Meeting } from "@/lib/api";

const HOUR = 60 * 60 * 1000;
const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const details = (m: Meeting) => `Join on Bazzy Chat: ${m.link}\nMeeting ID: ${m.code}`;

export function googleCalendarUrl(m: Meeting): string | null {
  if (!m.starts_at) return null;
  const start = new Date(m.starts_at);
  const q = new URLSearchParams({
    action: "TEMPLATE",
    text: m.title,
    dates: `${stamp(start)}/${stamp(new Date(start.getTime() + HOUR))}`,
    details: details(m),
    location: m.link,
  });
  return `https://calendar.google.com/calendar/render?${q.toString()}`;
}

/** The server's calendar file: an iPhone or Mac opens it in Calendar's Add sheet; Outlook opens it too. */
export function icsUrl(m: Meeting): string | null {
  if (!m.starts_at) return null;
  const base = process.env.NEXT_PUBLIC_API_URL ?? "/api/v1";
  return `${base}/chat/meetings/${encodeURIComponent(m.code)}/calendar.ics`;
}
