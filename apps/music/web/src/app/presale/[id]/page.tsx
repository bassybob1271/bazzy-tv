"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { api, Presale } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { PresaleCard } from "@/components/music/PresaleCard";

export default function PresalePage() {
  const { id } = useParams<{ id: string }>();
  const { hydrated } = useStore();
  const [p, setP] = useState<Presale | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { if (hydrated) api.fans.presale(id).then(setP).catch((e) => setErr(e.message)); }, [hydrated, id]);
  return (
    <div className="max-w-xl mx-auto px-4 pt-28 pb-24">
      {err && <p className="text-[#FF8C8C]">{err}</p>}
      {!p && !err && <p className="text-[#5A607A]">Loading…</p>}
      {p && <>
        <PresaleCard p={p} />
        <Link href={`/a/${p.artist.slug}`} className="block mt-4 text-sm text-[#A0A8C0] hover:text-white">More from {p.artist.name} →</Link>
      </>}
    </div>
  );
}
