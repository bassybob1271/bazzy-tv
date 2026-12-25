"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, LabelStatement } from "@/lib/api";
import { useStore } from "@/store/useStore";
import { LabelOffers } from "@/components/label/LabelOffers";
import { Statement, thisMonth } from "@/components/label/bits";
import { Card } from "@/components/studio/ui";

/** The artist's side: offers to answer, deals they have, and what each month paid. */
export default function Offers() {
  const router = useRouter();
  const { hydrated, isAuthenticated } = useStore();
  const [month, setMonth] = useState(thisMonth);
  const [s, setS] = useState<LabelStatement | null>(null);
  const ready = hydrated && isAuthenticated;
  useEffect(() => { if (hydrated && !isAuthenticated) router.push("/auth/login?redirect=/label/offers"); }, [hydrated, isAuthenticated, router]);
  useEffect(() => {
    if (!ready) return;
    let on = true;
    setS(null);
    api.labels.myStatement(month).then((x) => on && setS(x)).catch(() => {});
    return () => { on = false; };
  }, [ready, month]);
  if (!ready) return <div className="h-[70vh]" />;
  return (
    <div className="mx-auto max-w-3xl px-4 pb-24 pt-6 md:px-8">
      <h1 className="mb-6 text-4xl font-black tracking-tight md:text-5xl">Label deals</h1>
      <LabelOffers />
      <div className="mt-6"><Card title="Statement" sub="Sales of your music under a label deal."><Statement s={s} month={month} setMonth={setMonth} mine="artist" /></Card></div>
    </div>
  );
}
