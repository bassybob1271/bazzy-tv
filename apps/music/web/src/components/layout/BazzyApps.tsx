/** Every Bazzy app as a button, at the top of the ☰ menu. The same list in every app: keep the copies alike. */
const APPS = [
  { id: "home", label: "Bazzy home", href: process.env.NEXT_PUBLIC_BAZZY_HOME_URL || "https://bazzy.tv/?home", color: "#FFFFFF" },
  { id: "tv", label: "Bazzy TV", href: process.env.NEXT_PUBLIC_BAZZY_TV_URL || "https://video.bazzy.tv", color: "#FF8A3D" },
  { id: "live", label: "Bazzy Live", href: process.env.NEXT_PUBLIC_BAZZY_LIVE_URL || "https://live.bazzy.tv", color: "#3DCC7E" },
  { id: "music", label: "Bazzy Music", href: process.env.NEXT_PUBLIC_BAZZY_MUSIC_URL || "https://music.bazzy.tv", color: "#E8629A" },
  { id: "chat", label: "Bazzy Chat", href: process.env.NEXT_PUBLIC_BAZZY_CHAT_URL || "https://chat.bazzy.tv", color: "#F5C842" },
  { id: "box", label: "BazzyBox", href: process.env.NEXT_PUBLIC_BAZZYBOX_URL || "https://box.bazzy.tv", color: "#22E3F0" },
];

export function BazzyApps({ here }: { here: "tv" | "live" | "music" | "chat" }) {
  return (
    <nav aria-label="Bazzy apps" className="grid grid-cols-2 gap-2 py-3 border-b border-white/5">
      {APPS.map((a) => (
        <a
          key={a.id}
          href={a.id === here ? "/" : a.href}
          aria-current={a.id === here ? "true" : undefined}
          className={`flex items-center gap-2 px-3 py-2.5 rounded-lg text-sm font-semibold text-white border ${a.id === here ? "bg-white/15 border-white/30" : "bg-white/5 border-white/10 hover:border-white/30"}`}
        >
          <span aria-hidden="true" className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: a.color }} />
          {a.label}
        </a>
      ))}
    </nav>
  );
}
