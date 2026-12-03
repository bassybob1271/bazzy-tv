/** Wording for sharing a meeting: the time travels with the link. */
import type { Meeting } from "@/lib/api";
import { copyText } from "@/lib/share";

/** "Fri, Dec 4 at 2:30 PM EST" in the reader's own time zone. */
export function meetingWhen(m: Meeting): string | null {
  if (!m.starts_at) return null;
  const d = new Date(m.starts_at);
  const day = d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  return `${day} at ${time}`;
}

/** "in 2 days", "in 3 hours", "in 10 minutes", "started 5 minutes ago" */
export function fromNow(m: Meeting): string | null {
  if (!m.starts_at) return null;
  const diff = new Date(m.starts_at).getTime() - Date.now();
  const rtf = new Intl.RelativeTimeFormat([], { numeric: "auto" });
  const mins = Math.round(diff / 60000);
  if (Math.abs(mins) < 60) return mins >= 0 ? rtf.format(mins, "minute") : `started ${rtf.format(mins, "minute").replace(/^in /, "")}`;
  const hours = Math.round(mins / 60);
  if (Math.abs(hours) < 24) return mins >= 0 ? rtf.format(hours, "hour") : `started ${rtf.format(hours, "hour")}`;
  const days = Math.round(hours / 24);
  return mins >= 0 ? rtf.format(days, "day") : `started ${rtf.format(days, "day")}`;
}

export function inviteText(m: Meeting): string {
  const when = meetingWhen(m);
  return when ? `${m.title}\n${when} on Bazzy Chat` : `Join "${m.title}" on Bazzy Chat`;
}

/**
 * Phones: the share sheet with the title, time and link. Elsewhere: copies the same wording plus the link,
 * so whatever you paste it into shows when the meeting is.
 */
export async function shareMeeting(m: Meeting): Promise<"shared" | "copied" | "shown" | "cancelled"> {
  const text = inviteText(m);
  const touch = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;
  if (touch && typeof navigator.share === "function") {
    try {
      await navigator.share({ title: m.title, text, url: m.link });
      return "shared";
    } catch (e: any) {
      if (e?.name === "AbortError") return "cancelled";
    }
  }
  return copyText(`${text}\n${m.link}`, "Copy this invite:");
}
