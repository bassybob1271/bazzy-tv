/**
 * Share or copy a meeting link. Phones get the share sheet (Messages, WhatsApp, email…);
 * elsewhere the link is copied. Falls back to an old-style copy, and finally to showing the link.
 * Resolves to what happened so the button can say so.
 */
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
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(url);
      return "copied";
    }
  } catch { /* try the old way */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = url;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, url.length);
    const ok = document.execCommand("copy");
    ta.remove();
    if (ok) return "copied";
  } catch { /* show it */ }
  window.prompt("Copy this meeting link:", url);
  return "shown";
}
