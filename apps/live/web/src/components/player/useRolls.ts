"use client";
/** Shows with a pre-roll running right now (public), checked every 10 s. `active` drops a roll once its
 *  countdown has reached zero. */
import { useEffect, useState } from "react";
import { api, RunningRoll } from "@/lib/api";

export function useRolls() {
  const [rolls, setRolls] = useState<RunningRoll[]>([]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let stop = false;
    const load = () => api.live.rolls().then((r) => !stop && setRolls(r)).catch(() => {});
    load();
    const t = setInterval(() => { load(); setNow(Date.now()); }, 10_000);
    const c = setInterval(() => setNow(Date.now()), 1000);
    return () => { stop = true; clearInterval(t); clearInterval(c); };
  }, []);
  return rolls.filter((r) => r.on && (!r.starts_at || new Date(r.starts_at).getTime() > now));
}
