"use client";
import { useEffect, useState } from "react";
import { api, LabelReview } from "@/lib/api";
import { Btn, Card } from "@/components/studio/ui";

/** Bazzy staff: check who a label is before it can offer anyone a deal. */
export function LabelReviewCard() {
  const [list, setList] = useState<LabelReview[]>([]);
  const [msg, setMsg] = useState("");
  const load = () => api.labels.review().then(setList).catch((e) => setMsg(e.message));
  useEffect(() => { load(); }, []);
  async function decide(l: LabelReview, status: "approved" | "declined" | "suspended") {
    const ask = { approved: `Approve ${l.name}? They'll be able to offer deals to artists.`, declined: `Decline ${l.name}? They can apply again.`,
      suspended: `Suspend ${l.name}? Their artists are still paid. The label's share is kept aside until you reinstate them.` }[status];
    if (!confirm(ask)) return;
    setMsg("");
    try { await api.labels.decide(l.id, status); await load(); } catch (e: any) { setMsg(e.message); }
  }
  const waiting = list.filter((l) => l.status === "pending").length;
  return (
    <Card title={`Labels and distributors${waiting ? ` · ${waiting} to review` : ""}`} sub="Check that they are who they say: an email at the label's own domain, a website that names them, or a call.">
      {msg && <p role="alert" className="mb-3 text-sm text-[#FF8C8C]">{msg}</p>}
      {!list.length ? <p className="text-sm text-[#7A7F96]">Nobody has applied yet.</p> : (
        <ul className="divide-y divide-white/5">{list.map((l) => (
          <li key={l.id} className="flex flex-wrap items-start gap-3 py-3 text-sm">
            <div className="min-w-[14rem] flex-1">
              <b>{l.name}</b> <span className="text-[#7A7F96]">· {l.kind} · {l.status === "pending" ? <span className="text-[#F5C842]">waiting</span> : l.status}{l.artists > 0 && ` · ${l.artists} artist${l.artists > 1 ? "s" : ""}`}</span>
              <span className="block text-xs text-[#B9BDD0]">{l.owner.name} · {l.owner.email}</span>
              {l.website && <a href={l.website} target="_blank" rel="noopener noreferrer nofollow" className="block break-all text-xs text-[#5B9BFF] hover:underline">{l.website}</a>}
              <p className="mt-1 whitespace-pre-line text-xs text-[#B9BDD0]">{l.about}</p>
            </div>
            <div className="flex gap-2">
              {l.status !== "approved" && <Btn onClick={() => decide(l, "approved")}>{l.status === "suspended" ? "Reinstate" : "Approve"}</Btn>}
              {l.status === "pending" && <Btn kind="ghost" onClick={() => decide(l, "declined")}>Decline</Btn>}
              {l.status === "approved" && <Btn kind="danger" onClick={() => decide(l, "suspended")}>Suspend</Btn>}
            </div>
          </li>))}</ul>
      )}
    </Card>
  );
}
