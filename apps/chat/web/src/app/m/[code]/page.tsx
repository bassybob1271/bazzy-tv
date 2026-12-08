"use client";
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import dynamic from "next/dynamic";
import Link from "next/link";
import { api, JoinPass, Meeting } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { PreJoin, JoinChoices } from "@/components/meeting/PreJoin";
import type { EndReason } from "@/components/meeting/MeetingRoom";

// WebRTC only exists in the browser
const MeetingRoom = dynamic(() => import("@/components/meeting/MeetingRoom").then((m) => m.MeetingRoom), { ssr: false });

const END_TEXT: Record<EndReason, string> = {
  left: "You left the meeting.",
  ended: "The host ended the meeting.",
  removed: "The host removed you from the meeting.",
  timeup: "Time's up for this meeting.",
  lost: "The connection dropped. On a phone this happens when you switch to another app or lock the screen during a call.",
};

export default function MeetingPage() {
  const { code } = useParams<{ code: string }>();
  const { hydrated, isAuthenticated, token } = useStore();
  const [meeting, setMeeting] = useState<Meeting | null>(null);
  const [notFound, setNotFound] = useState("");
  const [pass, setPass] = useState<JoinPass | null>(null);
  const [choices, setChoices] = useState<JoinChoices | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ended, setEnded] = useState<EndReason | null>(null);

  useEffect(() => {
    if (!hydrated) return;
    api.chat.get(code).then(setMeeting).catch((e) => setNotFound(e.message ?? "Meeting not found"));
  }, [hydrated, code, token]);


  async function join(c: JoinChoices) {
    setBusy(true); setError("");
    try {
      const p = await api.chat.join(code, c.name);
      setChoices(c);
      setPass(p);
      setEnded(null);
    } catch (e: any) {
      setError(e.message ?? "Couldn't join the meeting");
    } finally {
      setBusy(false);
    }
  }

  if (notFound) {
    return (
      <div className="min-h-screen grid place-items-center px-6 text-center">
        <div>
          <p className="text-xs uppercase tracking-[.14em] font-bold text-[#F5C842] mb-2">Bazzy Chat</p>
          <p className="text-xl font-bold mb-6">{notFound}</p>
          <Link href="/" className="px-6 h-11 inline-grid place-items-center rounded-full bg-[#F5C842] text-black font-bold">Go to Bazzy Chat</Link>
        </div>
      </div>
    );
  }

  if (ended) {
    return (
      <div className="min-h-screen grid place-items-center px-6 text-center bg-[radial-gradient(ellipse_at_50%_0%,rgba(245,200,66,.12),transparent_60%)]">
        <div>
          <p className="text-xs uppercase tracking-[.14em] font-bold text-[#F5C842] mb-2">{meeting?.title}</p>
          <p className="text-2xl font-black mb-8">{END_TEXT[ended]}</p>
          {ended === "timeup" && (
            <p className="text-sm text-[#A0A8C0] -mt-5 mb-8 max-w-md mx-auto">
              Rejoin to start a fresh free 30 minutes. Hosts can keep a meeting going with credits, or
              take the limit off for 30 days with a <Link href="/#pass" className="text-[#F5C842] hover:underline">Chat Pass</Link>.
            </p>
          )}
          <div className="flex gap-3 justify-center">
            {(ended === "left" || ended === "lost" || ended === "timeup") && (
              <button onClick={() => { setEnded(null); setPass(null); }} className="px-6 h-11 rounded-full bg-[#F5C842] text-black font-bold hover:bg-[#FFD966]">Rejoin</button>
            )}
            <Link href="/" className="px-6 h-11 inline-grid place-items-center rounded-full border border-white/20 text-[#A0A8C0] hover:text-white">Bazzy Chat home</Link>
          </div>
        </div>
      </div>
    );
  }

  if (pass && choices) {
    return <MeetingRoom pass={pass} choices={choices} onEnd={(r) => { setPass(null); setEnded(r); }} />;
  }

  if (!meeting) {
    return <div className="min-h-screen grid place-items-center text-[#A0A8C0]">Loading meeting…</div>;
  }

  return (
    <PreJoin meeting={meeting} signedIn={isAuthenticated && !!meeting.viewer_name} memberName={meeting.viewer_name} onJoin={join} busy={busy} error={error} />
  );
}
