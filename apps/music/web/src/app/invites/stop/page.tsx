"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

/** The "Stop credit invitations" link in an invitation email. A press is needed, so mail scanners can't trigger it. */
export default function StopInvitesPage() {
  const [token, setToken] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [err, setErr] = useState("");
  useEffect(() => { setToken(new URLSearchParams(window.location.hash.slice(1)).get("t") ?? ""); }, []);

  async function stop() {
    setState("busy"); setErr("");
    try { await api.music.stopInvites(token); setState("done"); }
    catch (e: any) { setErr(e.message); setState("idle"); }
  }

  return (
    <div className="max-w-md mx-auto px-6 py-28 text-center">
      <h1 className="text-2xl font-black">{state === "done" ? "Done. No more invitations." : "Stop credit invitations?"}</h1>
      <p className="mt-3 text-sm text-[#B9BDD0]">
        {state === "done" ? "Artists on Bazzy can't send credit invitations to your address any more. Your name stays in the credits."
          : "Artists on Bazzy Music won't be able to invite your email address to claim a credit again."}
      </p>
      {state !== "done" && (
        <button onClick={stop} disabled={!token || state === "busy"} className="mt-6 rounded-full bg-[#E8629A] px-6 py-2.5 text-sm font-bold text-black disabled:opacity-40">
          {state === "busy" ? "Stopping…" : "Stop invitations"}
        </button>
      )}
      {err && <p role="alert" className="mt-4 text-sm text-[#FF8C8C]">{err}</p>}
    </div>
  );
}
