"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, VipStage } from "@/lib/api";
import { useStore } from "@/store/useStore";

const GOLD = "#F5C842";

/** The stage screen: a phone or iPad by the monitors. Big type, tonight's VIP requests stacked by song, who
 *  wants to meet after, and the door code. Refreshes by itself. */
export default function Stage() {
  const router = useRouter();
  const { hydrated, isAuthenticated } = useStore();
  const [s, setS] = useState<VipStage | null>(null);
  const [err, setErr] = useState("");

  const load = useCallback(() => api.vip.stage().then(setS).catch((e) => setErr(e.message)), []);
  useEffect(() => {
    if (!hydrated) return;
    // ?artist= from the switcher's show mode button: whose show this is (the server still checks your access)
    const url = new URL(window.location.href);
    const artist = url.searchParams.get("artist");
    if (artist) {
      try { localStorage.setItem("bm_artist", artist); } catch {}
      url.searchParams.delete("artist");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
    if (!isAuthenticated) { router.push("/auth/login?redirect=/stage"); return; }
    load();
    const id = setInterval(load, 4000);
    return () => clearInterval(id);
  }, [hydrated, isAuthenticated, load]);

  // Keep the screen awake while it's on the stage
  useEffect(() => {
    let lock: any;
    (navigator as any).wakeLock?.request("screen").then((l: any) => (lock = l)).catch(() => {});
    return () => lock?.release?.();
  }, []);

  if (!s) return <div className="h-screen grid place-items-center text-[#5A607A]">{err || "Loading…"}</div>;
  if (!s.show) {
    return (
      <div className="h-[80vh] grid place-items-center text-center px-6">
        <div>
          <p className="text-[#A0A8C0]">Show mode is off.</p>
          <Link href="/studio#vip" className="mt-4 inline-block rounded-full px-6 py-3 font-black text-black" style={{ background: GOLD }}>Start it in your studio</Link>
        </div>
      </div>
    );
  }
  const sh = s.show;
  const pending = s.meet.filter((m) => m.state === "pending");
  const accepted = s.meet.filter((m) => m.state === "accepted" || m.state === "admitted");

  return (
    <div className="fixed inset-0 z-[90] bg-[#05060A] text-white overflow-y-auto">
      <header className="flex flex-wrap items-center gap-4 px-6 py-4 border-b border-white/10 sticky top-0 bg-[#05060A]/95 backdrop-blur">
        <span className="relative flex w-3 h-3"><span className="absolute inline-flex w-full h-full rounded-full bg-[#FF4D6D] opacity-75 animate-ping" /><span className="relative inline-flex w-3 h-3 rounded-full bg-[#FF4D6D]" /></span>
        <span className="text-lg font-black">{sh.title || "Show mode"}</span>
        <span className="text-sm text-[#A0A8C0]">{s.vips} VIPs</span>
        <span className="ml-auto text-sm text-[#A0A8C0]">Door code <b className="font-mono text-3xl text-white tracking-[0.3em] align-middle">{sh.door_code}</b></span>
        <Toggle on={sh.requests_open} label="Requests" onClick={async () => { await api.vip.editShow({ requests_open: !sh.requests_open }); load(); }} />
        <Toggle on={sh.meet_open} label="Meet" onClick={async () => { await api.vip.editShow({ meet_open: !sh.meet_open }); load(); }} />
        <button onClick={async () => { if (confirm("End the show? Tonight's passes stop working.")) { await api.vip.editShow({ end: true }); router.push("/studio#vip"); } }}
                className="rounded-full px-4 py-2 text-sm border border-[#FF6B6B]/50 text-[#FF8C8C]">End show</button>
      </header>

      <div className="grid lg:grid-cols-[1fr_380px] gap-6 p-6">
        <section>
          <h2 className="text-sm uppercase tracking-[0.25em] text-[#A0A8C0] mb-4">Requests</h2>
          {s.requests.length === 0 && <p className="text-2xl text-[#5A607A]">No requests yet.</p>}
          <ol className="space-y-3">
            {s.requests.map((r, i) => (
              <li key={r.song_key} className={`rounded-2xl border p-5 ${i === 0 ? "border-[#F5C842] bg-[#F5C842]/10" : "border-white/10 bg-white/[0.03]"}`}>
                <div className="flex items-start gap-4">
                  <div className="text-5xl font-black font-mono w-20 text-right flex-shrink-0" style={{ color: i === 0 ? GOLD : "#E8629A" }}>{r.count}</div>
                  <div className="flex-1 min-w-0">
                    <div className="text-4xl md:text-5xl font-black leading-tight">{r.title}</div>
                    <div className="mt-1 text-lg text-[#A0A8C0]">
                      {r.first ? `first: ${r.first.first_name}${r.first.city ? ` (${r.first.city})` : ""}` : ""}{!r.on_bazzy && " · not on Bazzy"}
                    </div>
                    {r.notes.length > 0 && <div className="mt-2 text-base text-[#C8CDE0] space-y-0.5">{r.notes.slice(0, 3).map((n, j) => <div key={j}>“{n}”</div>)}</div>}
                  </div>
                  <div className="flex flex-col gap-2 flex-shrink-0">
                    <button onClick={async () => { await api.vip.songDone(r.song_key, "played"); load(); }} className="rounded-full px-6 py-3 text-lg font-black text-black bg-[#3DCC7E]">Played</button>
                    <button onClick={async () => { await api.vip.songDone(r.song_key, "skipped"); load(); }} className="rounded-full px-6 py-2 text-sm border border-white/20 text-[#C8CDE0]">Not tonight</button>
                  </div>
                </div>
              </li>
            ))}
          </ol>
          {(s.done?.length ?? 0) > 0 && (
            <p className="mt-6 text-sm text-[#5A607A]">Done: {s.done!.map((d) => `${d.title}${d.state === "played" ? " ✓" : " ·"}`).join("  ")}</p>
          )}
        </section>

        <aside>
          <h2 className="text-sm uppercase tracking-[0.25em] text-[#A0A8C0] mb-4">Meet after the show</h2>
          {pending.length === 0 && accepted.length === 0 && <p className="text-lg text-[#5A607A]">Nobody's asked yet.</p>}
          <ul className="space-y-2">
            {pending.map((m) => (
              <li key={m.id} className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
                <div className="text-2xl font-black">{m.first_name}</div>
                <div className="text-sm text-[#A0A8C0]">{m.city ?? ""}{m.spent ? ` · ◈ ${m.spent.toLocaleString()} on your music` : ""}</div>
                {m.note && <div className="text-sm text-[#C8CDE0] mt-1">“{m.note}”</div>}
                <div className="mt-3 flex gap-2">
                  <button onClick={async () => { await api.vip.decideMeet(m.id, true); load(); }} className="rounded-full px-5 py-2 font-black text-black" style={{ background: GOLD }}>Yes, send a pass</button>
                  <button onClick={async () => { await api.vip.decideMeet(m.id, false); load(); }} className="rounded-full px-4 py-2 text-sm border border-white/20">Not tonight</button>
                </div>
              </li>
            ))}
          </ul>
          {accepted.length > 0 && (
            <div className="mt-6">
              <div className="text-xs uppercase tracking-wider text-[#5A607A] mb-2">Passes out · {accepted.length}</div>
              <ul className="space-y-1">
                {accepted.map((m) => <li key={m.id} className="text-lg">{m.state === "admitted" ? "✅" : "🎟"} {m.first_name} <span className="text-sm text-[#5A607A]">{m.city ?? ""}</span></li>)}
              </ul>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

function Toggle({ on, label, onClick }: { on: boolean; label: string; onClick: () => void }) {
  return (
    <button onClick={onClick} aria-pressed={on}
            className={`rounded-full px-4 py-2 text-sm font-semibold border ${on ? "border-[#3DCC7E] text-[#3DCC7E]" : "border-white/15 text-[#5A607A]"}`}>
      {label} {on ? "on" : "off"}
    </button>
  );
}
