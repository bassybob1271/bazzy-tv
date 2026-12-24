const TV = process.env.NEXT_PUBLIC_BAZZY_TV_URL || "https://video.bazzy.tv";
const LIVE = process.env.NEXT_PUBLIC_BAZZY_LIVE_URL ?? "https://live.bazzy.tv";
const BOX = process.env.NEXT_PUBLIC_BAZZYBOX_URL ?? "https://box.bazzy.tv";
const CHAT = process.env.NEXT_PUBLIC_BAZZY_CHAT_URL ?? "https://chat.bazzy.tv";

/** Page frame: header space, room for the player bar, and the footer. */
export function Shell({ children }: { children: React.ReactNode }) {
  return (
    <>
      <main className="pt-16 pb-28">{children}</main>
      <footer className="border-t border-white/5 px-6 pt-10 pb-32 text-center text-xs text-[#7A7F96]">
        <p className="mb-2">
          <span className="text-white font-semibold">BAZZY <span className="text-[#E8629A]">MUSIC</span></span> — releases, credits and
          splits on the Bazzy TV platform. One account, one wallet.
        </p>
        <p>© {new Date().getFullYear()} BazzyTV LLC. All rights reserved.</p>
        <div className="flex flex-wrap items-center justify-center gap-6 mt-4">
          <a href={TV} className="hover:text-[#E8629A] transition-colors">Bazzy TV films</a>
          <a href={LIVE} className="hover:text-[#E8629A] transition-colors">BazzyLive</a>
          <a href={BOX} className="hover:text-[#E8629A] transition-colors">BazzyBox</a>
          <a href={CHAT} className="hover:text-[#E8629A] transition-colors">Chat</a>
          <a href="/terms" className="hover:text-[#E8629A] transition-colors">Listening terms</a>
          <a href="https://bazzy.tv/privacy/" className="hover:text-[#E8629A] transition-colors">Privacy</a>
          <a href="https://bazzy.tv/texting/" className="hover:text-[#E8629A] transition-colors">Texting terms</a>
        </div>
      </footer>
    </>
  );
}
