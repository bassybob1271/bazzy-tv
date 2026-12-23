import { useEffect } from "react";

/** While the phone menu is open the page behind stays still, so a swipe scrolls the menu. Closes on a new page,
 *  on Escape, and when the window grows to the desktop bar. */
export function useMenuLock(open: boolean, close: () => void, pathname: string | null) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => close(), [pathname]);
  useEffect(() => {
    if (!open) return;
    const root = document.documentElement, before = root.style.overflow;
    root.style.overflow = "hidden";
    const wide = window.matchMedia("(min-width: 1024px)");
    const grew = () => { if (wide.matches) close(); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    wide.addEventListener("change", grew);
    document.addEventListener("keydown", esc);
    return () => {
      root.style.overflow = before;
      wide.removeEventListener("change", grew);
      document.removeEventListener("keydown", esc);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
}
