"use client";
import { useState } from "react";

/** The public link to a show. The switcher's address serves the same site, so links always use Bazzy Live's own. */
export const showLink = (slug: string) =>
  `${window.location.origin.replace("//switcher.", "//live.")}/watch/${encodeURIComponent(slug)}`;

/** Opens the phone's share sheet; where there isn't one, copies the link. */
export function ShareButton({ slug, title, className = "" }: { slug: string; title: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  async function share() {
    const url = showLink(slug);
    if (navigator.share) {
      try { await navigator.share({ title, url }); return; } catch (e: any) {
        if (e?.name === "AbortError") return;   // closed the share sheet
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      window.prompt("Copy this link:", url);
    }
  }
  return (
    <button type="button" onClick={share} className={className}>
      {copied ? "✓ Link copied" : "↗ Share"}
    </button>
  );
}
