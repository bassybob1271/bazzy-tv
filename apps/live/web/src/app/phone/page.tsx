"use client";
/**
 * What a band phone opens when it scans its code in Bazzy Switch · 📱 Phones.
 * Everything is in the address's #fragment (u = stream address, n = phone name, s = show), which browsers
 * never send to a server. Best: stream straight from this page (BrowserCam, no app). Or copy the address into
 * Larix, or try Larix's own import links.
 */
import { useEffect, useState } from "react";
import BrowserCam, { whipFromRtmp } from "./BrowserCam";

const C = { pgm: "#e5373a", pvw: "#2bb24c", accent: "#f2a516", line: "#2a2f37", dim: "#8b929c" };

export default function PhoneCamera() {
  const [u, setU] = useState(""), [n, setN] = useState("Phone"), [s, setS] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const p = new URLSearchParams(window.location.hash.slice(1));
    const url = p.get("u") || "";
    if (/^(rtmps?|srt):\/\//.test(url)) setU(url);
    setN((p.get("n") || "Phone").slice(0, 40));
    setS((p.get("s") || "").slice(0, 80));
  }, []);

  const copy = async () => {
    try { await navigator.clipboard.writeText(u); }
    catch {
      const t = document.createElement("textarea"); t.value = u; t.style.position = "fixed"; t.style.opacity = "0";
      document.body.appendChild(t); t.select(); document.execCommand("copy"); t.remove();
    }
    setCopied(true); setTimeout(() => setCopied(false), 2500);
  };
  const name = `Bazzy ${n}`;
  // Larix's import ("Grove") link, as documented, and with the brackets escaped: some iPhones pass one, some the other
  const grove = `larix://set/v1?conn[][url]=${encodeURIComponent(u)}&conn[][name]=${encodeURIComponent(name)}&conn[][overwrite]=on`;
  const groveEsc = `larix://set/v1?conn%5B%5D%5Burl%5D=${encodeURIComponent(u)}&conn%5B%5D%5Bname%5D=${encodeURIComponent(name)}&conn%5B%5D%5Boverwrite%5D=on`;

  return (
    <div className="fixed inset-0 z-[100] bg-black text-[#e8eaed] overflow-y-auto"
      style={{ fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',
        padding: "max(16px, env(safe-area-inset-top)) 18px max(20px, env(safe-area-inset-bottom))" }}>
      <div className="max-w-[460px] mx-auto flex flex-col gap-4">
        <div className="text-[12px] font-black tracking-[.3em] text-[#5a5f6b]">BAZZY SWITCH</div>
        <div>
          <h1 className="text-3xl font-black">📱 You&apos;re {n}</h1>
          {s && <p className="text-[#8b929c] mt-1">{s}</p>}
        </div>
        {!u ? (
          <p className="text-[#8b929c]">This code is missing its stream address. Scan it again from the switcher.</p>
        ) : (
          <>
            {whipFromRtmp(u, "") && <BrowserCam rtmp={u} name={n} />}
            {whipFromRtmp(u, "") && <div className="text-[12px] font-black tracking-[.2em] text-[#5a5f6b] pt-2">OR USE THE LARIX APP</div>}
            <ol className="flex flex-col gap-3 text-[15px]">
              <li className="rounded-2xl border p-3.5" style={{ borderColor: C.line }}>
                <b>1. Get Larix Broadcaster</b> (free): <a className="underline" href="https://apps.apple.com/app/larix-broadcaster/id1042474385">App Store</a>
                {" · "}<a className="underline" href="https://play.google.com/store/apps/details?id=com.wmspanel.larix_broadcaster">Google Play</a>
              </li>
              <li className="rounded-2xl border p-3.5 flex flex-col gap-2.5" style={{ borderColor: C.line }}>
                <b>2. Copy your camera address</b>
                <button onClick={copy} className="w-full py-4 rounded-xl text-[17px] font-black text-[#111] active:scale-[.98]"
                  style={{ background: copied ? C.pvw : C.accent }}>
                  {copied ? "✓ Copied" : "📋 Copy address"}
                </button>
                <span className="text-[11px] font-mono break-all text-[#5a5f6b]">{u}</span>
              </li>
              <li className="rounded-2xl border p-3.5" style={{ borderColor: C.line }}>
                <b>3. In Larix:</b> ⚙ Settings → <b>Connections</b> → <b>+</b> → Name <b>{name}</b> → tap <b>URL</b> → <b>Paste</b> → Save.
                Turn off any other connection.
              </li>
              <li className="rounded-2xl border p-3.5" style={{ borderColor: C.line }}>
                <b>4.</b> Turn the phone <b>sideways</b> and tap Larix&apos;s <b style={{ color: C.pgm }}>red button</b>. The switcher shows you <b style={{ color: C.pvw }}>● ON</b>.
              </li>
            </ol>
            <div className="rounded-2xl border p-3.5 flex flex-col gap-2" style={{ borderColor: C.line }}>
              <span className="text-[13px] text-[#8b929c]">Or let Larix set itself up (if one doesn&apos;t work, try the other):</span>
              <div className="flex gap-2">
                <a href={grove} className="flex-1 text-center py-3 rounded-xl font-bold text-white" style={{ background: C.pgm }}>Open in Larix</a>
                <a href={groveEsc} className="flex-1 text-center py-3 rounded-xl font-bold border" style={{ borderColor: C.line }}>Open in Larix (2)</a>
              </div>
            </div>
            <p className="text-[12px] text-[#5a5f6b]">Your phone must be on the same Wi‑Fi as the Bazzy computer. This address is your band&apos;s private camera key: don&apos;t share it outside the band.</p>
          </>
        )}
      </div>
    </div>
  );
}
