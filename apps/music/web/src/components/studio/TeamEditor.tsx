"use client";
import { useCallback, useEffect, useState } from "react";
import { api, TeamMember } from "@/lib/api";
import { Btn, Card, Field, inputCls } from "./ui";

const ACCESS_HELP: Record<string, string> = {
  full: "Everything you do here: releases, profile, fans, VIP, the stage, sync. Not your team, splits or payouts.",
  shows: "The heat map, fan messages, tour presales, VIP and the stage screen.",
  sync: "The heat map and sync deals.",
};

/** The artist's team: managers and crew get Admin with the access you choose. Their invite links itself when
 *  they sign in with that email. */
export function TeamEditor() {
  const [list, setList] = useState<TeamMember[]>([]);
  const [cfg, setCfg] = useState<{ roles: string[]; access: { value: string; label: string }[]; defaults: Record<string, string> } | null>(null);
  const [f, setF] = useState({ email: "", name: "", role: "Manager", access: "full" });
  const [msg, setMsg] = useState("");
  const load = useCallback(() => api.team.list().then(setList).catch((e) => setMsg(e.message)), []);
  useEffect(() => { load(); api.team.config().then(setCfg).catch(() => {}); }, [load]);

  async function invite() {
    setMsg("");
    try {
      const m = await api.team.invite(f);
      setMsg(m.status === "active" ? `${m.name || m.email} is on your team now.` : `Invite sent to ${m.email}. It links itself when they sign in with that email.`);
      setF({ ...f, email: "", name: "" });
      load();
    } catch (e: any) { setMsg(e.message); }
  }

  return (
    <div className="space-y-6 pb-16">
      <Card title="Add someone to your team" sub="Managers, tour managers, booking agents, lawyers, assistants. They get Admin in their menu with the access you pick.">
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <Field label="Email"><input type="email" className={inputCls} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="Name (optional)"><input className={inputCls} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Role">
            <input list="team-roles" className={inputCls} value={f.role}
                   onChange={(e) => setF({ ...f, role: e.target.value, access: cfg?.defaults[e.target.value] ?? f.access })} />
            <datalist id="team-roles">{cfg?.roles.map((r) => <option key={r} value={r} />)}</datalist>
          </Field>
          <Field label="Access" hint={ACCESS_HELP[f.access]}>
            <select className={inputCls} value={f.access} onChange={(e) => setF({ ...f, access: e.target.value })}>
              {(cfg?.access ?? [{ value: "full", label: "Full admin" }, { value: "shows", label: "Shows & fans" }, { value: "sync", label: "Sync" }])
                .map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
            </select>
          </Field>
        </div>
        <div className="mt-3 flex items-center gap-3">
          <Btn onClick={invite} disabled={!f.email.includes("@") || f.role.trim().length < 2}>Add to team</Btn>
          {msg && <span className="text-sm text-[#A0A8C0]">{msg}</span>}
        </div>
      </Card>

      <Card title={`Your team · ${list.length}`} sub="Splits, payouts and this list stay yours alone.">
        {list.length === 0 ? <p className="text-sm text-[#5A607A]">Nobody yet.</p> : (
          <ul className="divide-y divide-white/5 text-sm">
            {list.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">{m.name || m.email} <span className="text-[#5A607A] font-normal">· {m.role}</span></div>
                  <div className="text-[11px] text-[#5A607A]">{m.email} · {m.status === "active" ? <span className="text-[#3DCC7E]">signed in</span> : "invited, waiting for them to sign in"}</div>
                </div>
                <select value={m.access} aria-label="Access" onChange={async (e) => { await api.team.edit(m.id, { access: e.target.value }); load(); }}
                        className="bg-transparent border border-white/10 rounded px-2 py-1 text-xs">
                  <option value="full">Full admin</option><option value="shows">Shows & fans</option><option value="sync">Sync</option>
                </select>
                <button onClick={async () => { if (confirm(`Take ${m.name || m.email} off your team?`)) { await api.team.remove(m.id); load(); } }}
                        className="text-xs text-[#FF8C8C]">Remove</button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
