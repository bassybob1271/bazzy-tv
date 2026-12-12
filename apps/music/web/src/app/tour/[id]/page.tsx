"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { api, TourPage } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { PresaleCard } from "@/components/music/PresaleCard";

/** "Should I tour your city?": one tap to say yes, plus any presales already open. */
export default function Tour() {
  const { id } = useParams<{ id: string }>();
  const { hydrated, isAuthenticated } = useStore();
  const [t, setT] = useState<TourPage | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => { if (hydrated) api.fans.tour(id).then(setT).catch((e) => setErr(e.message)); }, [hydrated, id]);

  async function vote() {
    if (!isAuthenticated) { window.location.href = `/auth/login?redirect=/tour/${id}`; return; }
    setBusy(true);
    try {
      const r = await api.fans.vote(id);
      setT((x) => x && { ...x, voted: true, voted_city: r.city, votes: x.voted ? x.votes : x.votes + 1 });
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }

  if (!t) return <div className="h-[70vh] grid place-items-center text-[#5A607A]">{err || "Loading…"}</div>;
  return (
    <div className="max-w-xl mx-auto px-4 pt-28 pb-24">
      <div className="flex items-center gap-4">
        <div className="w-20 h-20 rounded-full overflow-hidden bg-white/5 flex-shrink-0">
          {t.artist.photo_url && <img src={t.artist.photo_url} alt="" className="w-full h-full object-cover" />}
        </div>
        <div>
          <p className="text-xs uppercase tracking-[0.25em] text-[#E8629A]">A message from</p>
          <Link href={`/a/${t.artist.slug}`} className="text-3xl font-black hover:underline">{t.artist.name}</Link>
        </div>
      </div>
      <p className="mt-6 text-lg whitespace-pre-wrap text-[#E8ECF7]">{t.text}</p>

      <div className="mt-8 rounded-2xl border border-[#F5C842]/30 bg-[#12151E] p-6 text-center">
        <h2 className="text-2xl font-black">Should {t.artist.name} play your city?</h2>
        {t.voted ? (
          <p className="mt-3 text-[#3DCC7E] font-semibold">You're counted{t.voted_city ? ` for ${t.voted_city}` : ""}. Thanks!</p>
        ) : (
          <button onClick={vote} disabled={busy} className="mt-4 rounded-full px-8 py-3 text-base font-black text-black bg-[#F5C842] disabled:opacity-40">
            {busy ? "…" : "Come to my city"}
          </button>
        )}
        <p className="mt-3 text-xs text-[#5A607A]">{t.votes.toLocaleString()} fan{t.votes === 1 ? "" : "s"} asked so far. Your city comes from where you listen, never your address.</p>
      </div>

      {t.presales.length > 0 && (
        <div className="mt-8 space-y-4">
          <h2 className="font-bold">Presales open now</h2>
          {t.presales.map((p) => <PresaleCard key={p.id} p={p} />)}
        </div>
      )}
    </div>
  );
}
