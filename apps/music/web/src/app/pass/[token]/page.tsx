"use client";
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import QRCode from "qrcode";
import { api, VipPass } from "@/lib/api";

/** A one-night backstage pass. The VIP shows the QR; the door scans it, opens this same page and admits them
 *  with tonight's door code (on the artist's stage screen). No names on a list, no emails: a first name. */
export default function Pass() {
  const { token } = useParams<{ token: string }>();
  const [p, setP] = useState<VipPass | null>(null);
  const [qr, setQr] = useState("");
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.vip.pass(token).then(setP).catch((e) => setErr(e.message));
    QRCode.toDataURL(window.location.href, { margin: 1, width: 520, color: { dark: "#07080D", light: "#FFFFFF" } }).then(setQr).catch(() => {});
  }, [token]);

  async function admit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try { setP(await api.vip.admit(token, code)); } catch (x: any) { setErr(x.message); } finally { setBusy(false); }
  }

  if (!p) return <div className="h-[80vh] grid place-items-center text-[#5A607A]">{err || "Loading pass…"}</div>;
  const ok = p.valid, used = p.state === "admitted";
  const color = ok ? "#3DCC7E" : used ? "#F5C842" : "#FF6B6B";
  return (
    <div className="max-w-sm mx-auto px-4 pt-24 pb-16 text-center">
      <div className="rounded-3xl overflow-hidden border-2 shadow-[0_0_80px_rgba(61,204,126,.15)]" style={{ borderColor: color }}>
        <div className="py-3 text-black font-black tracking-[0.3em] text-xs" style={{ background: color }}>
          {ok ? "VALID TONIGHT" : used ? "ALREADY ADMITTED" : p.expired ? "EXPIRED" : "NOT ACTIVE"}
        </div>
        <div className="bg-[#12151E] p-6">
          <p className="text-[11px] uppercase tracking-[0.25em] text-[#F5C842]">Bazzy VIP · after the show</p>
          <h1 className="text-3xl font-black mt-1">{p.artist.name}</h1>
          {p.show && <p className="text-sm text-[#A0A8C0]">{p.show}</p>}
          <p className="mt-4 text-5xl font-black">{p.first_name}</p>
          {qr && ok && <img src={qr} alt="Pass QR code" className="mt-6 mx-auto w-60 h-60 rounded-xl bg-white p-2" />}
          {used && p.admitted_at && <p className="mt-4 text-sm text-[#F5C842]">Admitted at {new Date(p.admitted_at).toLocaleTimeString()}</p>}
        </div>
      </div>
      {ok && (
        <form onSubmit={admit} className="mt-6 rounded-2xl border border-white/10 bg-[#12151E] p-4 text-left">
          <div className="text-xs font-semibold text-[#A0A8C0] mb-2">Door: enter tonight's code to admit</div>
          <div className="flex gap-2">
            <input inputMode="numeric" maxLength={8} value={code} onChange={(e) => setCode(e.target.value)} placeholder="0000"
                   className="flex-1 rounded-lg bg-[#0A0C14] border border-white/10 px-3 py-2 text-lg font-mono tracking-[0.4em] text-center" aria-label="Door code" />
            <button disabled={busy || code.length < 4} className="rounded-full px-5 text-sm font-black text-black bg-[#3DCC7E] disabled:opacity-40">Admit</button>
          </div>
          {err && <p className="mt-2 text-sm text-[#FF8C8C]">{err}</p>}
        </form>
      )}
      <p className="mt-4 text-[11px] text-[#5A607A]">Good for one entry, tonight only.</p>
    </div>
  );
}
