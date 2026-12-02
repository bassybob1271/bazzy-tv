"use client";
import { usePathname } from "next/navigation";

const TV = process.env.NEXT_PUBLIC_BAZZY_TV_URL || "https://video.bazzy.tv";
const LIVE = process.env.NEXT_PUBLIC_BAZZY_LIVE_URL ?? "https://live.bazzy.tv";
const BOX = process.env.NEXT_PUBLIC_BAZZYBOX_URL ?? "https://box.bazzy.tv";

/** Page frame: header space + footer everywhere except inside a meeting, which is full screen. */
export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  if (path.startsWith("/m/")) return <>{children}</>;
  return (
    <>
      <main className="pt-16">{children}</main>
      <footer className="mt-20 border-t border-white/5 px-6 py-10 text-center text-xs text-[#5A607A]">
        <p className="mb-2">
          <span className="text-white font-semibold">BAZZY <span className="text-[#F5C842]">CHAT</span></span> — video meetings on the Bazzy TV platform. One account, one wallet.
        </p>
        <p>© {new Date().getFullYear()} Bazzy Live LLC. All rights reserved.</p>
        <div className="flex flex-wrap items-center justify-center gap-6 mt-4">
          <a href={TV} className="hover:text-[#F5C842] transition-colors">Bazzy TV films</a>
          <a href={LIVE} className="hover:text-[#F5C842] transition-colors">Bazzy Live</a>
          <a href={BOX} className="hover:text-[#F5C842] transition-colors">BazzyBox</a>
        </div>
      </footer>
    </>
  );
}
