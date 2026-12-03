/** "Add to calendar" for a scheduled Bazzy Chat meeting: Google Calendar link, or an .ics file
 *  that Apple Calendar, Outlook and most other calendar apps open. Meetings are booked for 1 hour. */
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

const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");

export function downloadIcs(m: Meeting) {
  if (!m.starts_at) return;
  const start = new Date(m.starts_at);
  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Bazzy TV//Bazzy Chat//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${m.code}@chat.bazzy.tv`,
    `DTSTAMP:${stamp(new Date())}`,
    `DTSTART:${stamp(start)}`,
    `DTEND:${stamp(new Date(start.getTime() + HOUR))}`,
    `SUMMARY:${esc(m.title)}`,
    `DESCRIPTION:${esc(details(m))}`,
    `LOCATION:${esc(m.link)}`,
    `URL:${m.link}`,
    "BEGIN:VALARM",
    "TRIGGER:-PT10M",
    "ACTION:DISPLAY",
    `DESCRIPTION:${esc(m.title)} starts in 10 minutes`,
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
  const url = URL.createObjectURL(new Blob([ics], { type: "text/calendar;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${m.title.replace(/[^\w\- ]+/g, "").trim() || "bazzy-meeting"}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
