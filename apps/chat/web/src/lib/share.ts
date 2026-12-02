/**
 * Share or copy a meeting link. Phones get the share sheet (Messages, WhatsApp, email…);
 * elsewhere the link is copied. Falls back to an old-style copy, and finally to showing the link.
 * Resolves to what happened so the button can say so.
 */
/** Copy text with whatever the browser allows; last resort shows it to copy by hand. */
export async function copyText(text: string, label = "Copy this:"): Promise<"copied" | "shown"> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return "copied";
    }
  } catch { /* try the old way */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    ta.remove();
    if (ok) return "copied";
  } catch { /* show it */ }
  window.prompt(label, text);
  return "shown";
}

export async function shareLink(url: string, title = "Join my Bazzy Chat meeting"): Promise<"shared" | "copied" | "shown" | "cancelled"> {
  const touch = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;
  if (touch && typeof navigator.share === "function") {
    try {
      await navigator.share({ title, text: title, url });
      return "shared";
    } catch (e: any) {
      if (e?.name === "AbortError") return "cancelled";
      // otherwise fall through to copying
    }
  }
  return copyText(url, "Copy this meeting link:");
}
