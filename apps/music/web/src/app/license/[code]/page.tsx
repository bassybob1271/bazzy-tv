"use client";
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { api, LicenseCheck } from "@/lib/api";
import { GoldSeal } from "@/components/music/GoldSeal";

/** Public license check: platforms, claim reviewers and clients open the clearance code here to see that a
 *  Bazzy Music license is real and what it covers. No fee and no contact details are shown. */
export default function LicenseCheckPage() {
  const { code } = useParams<{ code: string }>();
  const [l, setL] = useState<LicenseCheck | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { api.sync.verify(decodeURIComponent(code)).then(setL).catch((e) => setErr(e.message)); }, [code]);

  if (!l && !err) return <div className="h-[80vh] grid place-items-center text-[#5A607A]">Checking license…</div>;
  const ok = !!l?.valid;
  const color = ok ? "#3DCC7E" : "#FF6B6B";
  const row = (k: string, v?: string | null) => v ? (
    <div className="grid grid-cols-[110px_1fr] gap-3 py-1.5 border-t border-white/5 text-sm">
      <span className="text-[#5A607A]">{k}</span><span className="text-[#E2E6F0]">{v}</span>
    </div>) : null;
  return (
    <div className="max-w-lg mx-auto px-4 pt-24 pb-16">
      <div className="rounded-3xl overflow-hidden border-2" style={{ borderColor: color }}>
        <div className="py-3 text-center text-black font-black tracking-[0.25em] text-xs" style={{ background: color }}>
          {ok ? "VALID LICENSE" : "NO SUCH LICENSE"}
        </div>
        <div className="bg-[#12151E] p-6">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] uppercase tracking-[0.25em] text-[#3DCC7E]">Bazzy Music · license check</p>
              <p className="font-mono text-lg font-black mt-1 break-all">{decodeURIComponent(code).toUpperCase()}</p>
            </div>
            {ok && l && <GoldSeal year={l.date.slice(0, 4)} size={96} className="shrink-0 -mt-2 -mr-2 drop-shadow-[0_6px_18px_rgba(245,200,66,0.25)]" />}
          </div>
          {ok && l ? (
            <>
              <h1 className="text-2xl font-black mt-4">“{l.song.title}”</h1>
              <p className="text-[#A0A8C0]">{l.song.artist}</p>
              {l.royalty_free && (
                <p className="mt-3 inline-block rounded-full px-3 py-1 text-xs font-bold bg-[#3DCC7E]/15 text-[#3DCC7E]">
                  Royalty-free · paid in full{l.tier ? ` · ${l.tier} license` : ""}
                </p>
              )}
              <div className="mt-4">
                {row("License", `${l.number} · issued ${l.date}`)}
                {row("Licensee", `${l.licensee.name}${l.licensee.company ? `, ${l.licensee.company}` : ""}`)}
                {row("Project", l.grant.project)}
                {row("Use", l.grant.use)}
                {row("Media", l.grant.media)}
                {row("Territory", l.grant.territory)}
                {row("Term", l.grant.term)}
                {row("ISRC", l.song.isrc)}
              </div>
              <p className="mt-4 text-xs text-[#5A607A]">
                The music in this project is licensed through Bazzy Music by every rights holder. Platforms reviewing a claim: this license
                covers the use above.
              </p>
            </>
          ) : (
            <p className="mt-4 text-sm text-[#A0A8C0]">{err || "This code doesn't match a Bazzy Music license."} Check the code on the license and try again.</p>
          )}
        </div>
      </div>
    </div>
  );
}
