"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api, VipCode, VipMember, VipStage } from "@/lib/api";
import { Btn, Card, Field, inputCls } from "./ui";

const GOLD = "#F5C842";

/** VIP & shows: hand out codes, approve superfans, manage the list, and run show mode (the stage screen). */
export function VipStudio() {
  const [codes, setCodes] = useState<VipCode[]>([]);
  const [members, setMembers] = useState<VipMember[]>([]);
  const [paused, setPaused] = useState(false);
  const [sug, setSug] = useState<{ member_id: string; first_name: string; city: string | null; spent: number }[]>([]);
  const [stage, setStage] = useState<VipStage | null>(null);
  const [kind, setKind] = useState<"personal" | "shared">("personal");
  const [f, setF] = useState({ label: "", count: 5, code: "", max_uses: "" as number | "", days: "" as number | "" });
  const [showTitle, setShowTitle] = useState("");
  const [made, setMade] = useState<VipCode[]>([]);
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    const [c, m, s, st] = await Promise.all([api.vip.codes(), api.vip.members(), api.vip.suggestions(), api.vip.stage()]);
    setCodes(c); setMembers(m.members); setPaused(m.paused); setSug(s); setStage(st);
  }, []);
  useEffect(() => { load().catch((e) => setMsg(e.message)); }, [load]);

  async function make() {
    setMsg("");
    try {
      const r = await api.vip.makeCodes({ kind, label: f.label, count: f.count, code: f.code,
        max_uses: f.max_uses === "" ? null : f.max_uses, days: f.days === "" ? null : f.days });
      setMade(r);
      load();
    } catch (e: any) { setMsg(e.message); }
  }
  const copy = (t: string) => navigator.clipboard?.writeText(t).catch(() => {});

  return (
    <div className="space-y-6 pb-16">
      <Card title="Show mode" sub="Turn it on at the show. Your VIPs can request songs and ask to meet after, and you see it all on the stage screen.">
        {stage?.show ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="relative flex w-2.5 h-2.5"><span className="absolute inline-flex w-full h-full rounded-full bg-[#FF4D6D] opacity-75 animate-ping" /><span className="relative inline-flex w-2.5 h-2.5 rounded-full bg-[#FF4D6D]" /></span>
            <span className="font-bold">On{stage.show.title ? ` · ${stage.show.title}` : ""}</span>
            <span className="text-sm text-[#A0A8C0]">Door code <b className="font-mono text-white text-lg tracking-[0.3em]">{stage.show.door_code}</b></span>
            <Link href="/stage" className="ml-auto rounded-full px-5 py-2 text-sm font-black text-black" style={{ background: GOLD }}>Open the stage screen →</Link>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <input className={`${inputCls} flex-1 min-w-[220px]`} placeholder="Where? e.g. The Greenhouse, Brooklyn" value={showTitle} onChange={(e) => setShowTitle(e.target.value)} />
            <Btn onClick={async () => { await api.vip.startShow(showTitle); load(); }}>Start show mode</Btn>
          </div>
        )}
      </Card>

      <div className="grid lg:grid-cols-2 gap-6">
        <Card title="VIP codes" sub="A personal code works once. A shared code is for a group, with a cap and an expiry.">
          <div className="flex gap-2 mb-3" role="radiogroup">
            {(["personal", "shared"] as const).map((k) => (
              <button key={k} role="radio" aria-checked={kind === k} onClick={() => setKind(k)}
                      className={`text-sm px-4 py-1.5 rounded-full border ${kind === k ? "border-[#F5C842] text-[#F5C842] bg-[#F5C842]/10" : "border-white/15 text-[#A0A8C0]"}`}>
                {k === "personal" ? "Personal (one use)" : "Shared (a group)"}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Label (just for you)"><input className={inputCls} value={f.label} placeholder={kind === "personal" ? "Besties" : "Greenhouse show"} onChange={(e) => setF({ ...f, label: e.target.value })} /></Field>
            {kind === "personal"
              ? <Field label="How many codes"><input type="number" min={1} max={50} className={inputCls} value={f.count} onChange={(e) => setF({ ...f, count: Number(e.target.value) })} /></Field>
              : <Field label="Word" hint="A random ending is added"><input className={`${inputCls} uppercase`} value={f.code} placeholder="GREENHOUSE" onChange={(e) => setF({ ...f, code: e.target.value })} /></Field>}
            {kind === "shared" && <Field label="Most people"><input type="number" min={1} className={inputCls} value={f.max_uses} placeholder="no cap" onChange={(e) => setF({ ...f, max_uses: e.target.value === "" ? "" : Number(e.target.value) })} /></Field>}
            <Field label="Expires in (days)"><input type="number" min={1} max={365} className={inputCls} value={f.days} placeholder="never" onChange={(e) => setF({ ...f, days: e.target.value === "" ? "" : Number(e.target.value) })} /></Field>
          </div>
          <div className="mt-3"><Btn onClick={make}>Make {kind === "personal" ? `${f.count} code${f.count === 1 ? "" : "s"}` : "shared code"}</Btn></div>
          {made.length > 0 && (
            <div className="mt-3 rounded-xl border border-[#F5C842]/30 bg-[#F5C842]/5 p-3">
              <div className="flex items-center mb-1"><span className="text-xs text-[#A0A8C0]">New codes</span>
                <button onClick={() => copy(made.map((c) => c.code).join("\n"))} className="ml-auto text-xs text-[#F5C842]">Copy all</button></div>
              <div className="font-mono text-sm grid grid-cols-2 gap-1">{made.map((c) => <span key={c.id}>{c.code}</span>)}</div>
            </div>
          )}
          {codes.length > 0 && (
            <ul className="mt-4 divide-y divide-white/5 max-h-64 overflow-y-auto text-sm">
              {codes.map((c) => (
                <li key={c.id} className="flex items-center gap-2 py-1.5">
                  <button onClick={() => copy(c.code)} title="Copy" className={`font-mono ${c.live ? "" : "line-through text-[#5A607A]"}`}>{c.code}</button>
                  <span className="text-[11px] text-[#5A607A] truncate">{c.label}{c.kind === "shared" ? ` · ${c.uses}${c.max_uses ? `/${c.max_uses}` : ""} in` : c.uses ? " · used" : ""}</span>
                  {c.live && <button onClick={async () => { await api.vip.revoke(c.id); load(); }} className="ml-auto text-[11px] text-[#FF8C8C]">Stop</button>}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title={`Your VIPs · ${members.length}`} sub="First names and cities only. Nobody's email."
              right={<label className="flex items-center gap-2 text-xs text-[#A0A8C0]"><input type="checkbox" checked={paused}
                       onChange={async (e) => setPaused((await api.vip.pause(e.target.checked)).paused)} /> Pause VIP messages</label>}>
          {sug.length > 0 && (
            <div className="mb-4 rounded-xl border border-[#E8629A]/30 bg-[#E8629A]/5 p-3">
              <div className="text-xs font-semibold text-[#E8629A] mb-2">Superfans you could add</div>
              <ul className="space-y-1.5 text-sm">
                {sug.map((s) => (
                  <li key={s.member_id} className="flex items-center gap-2">
                    <span className="font-semibold">{s.first_name}</span>
                    <span className="text-[#5A607A] text-xs">{s.city ?? ""} · ◈ {s.spent.toLocaleString()} on your music</span>
                    <button onClick={async () => { await api.vip.approve(s.member_id); load(); }} className="ml-auto text-xs px-3 py-1 rounded-full bg-[#F5C842] text-black font-bold">Make VIP</button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {members.length === 0 ? <p className="text-sm text-[#5A607A]">No VIPs yet. Hand out a code or add a superfan.</p> : (
            <ul className="divide-y divide-white/5 max-h-80 overflow-y-auto text-sm">
              {members.map((m) => (
                <li key={m.id} className="flex items-center gap-2 py-2">
                  <span className="font-semibold">{m.first_name}</span>
                  <span className="text-[11px] text-[#5A607A] truncate">{m.city ?? ""}{m.source === "superfan" ? " · superfan" : m.code_label ? ` · ${m.code_label}` : ""}</span>
                  <Link href={`/messages?with=${m.member_id}`} className="ml-auto text-[11px] text-[#A0A8C0] underline">Message</Link>
                  <select value={m.daily_limit} aria-label="Messages a day" onChange={async (e) => { await api.vip.editMember(m.id, { daily_limit: Number(e.target.value) }); load(); }}
                          className="bg-transparent border border-white/10 rounded text-[11px] px-1 py-0.5">
                    {[1, 3, 5, 10, 25].map((n) => <option key={n} value={n}>{n}/day</option>)}
                  </select>
                  <button onClick={async () => { if (confirm(`Remove ${m.first_name} from your VIPs?`)) { await api.vip.editMember(m.id, { remove: true }); load(); } }}
                          className="text-[11px] text-[#FF8C8C]">Remove</button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {msg && <p className="text-sm text-[#FF8C8C]">{msg}</p>}
    </div>
  );
}
