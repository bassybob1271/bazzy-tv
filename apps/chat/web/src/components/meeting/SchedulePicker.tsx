"use client";
import { useMemo, useState } from "react";

const DAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** Every 15 minutes, 6:00 AM to 11:45 PM */
const SLOTS = Array.from({ length: (24 - 6) * 4 }, (_, i) => 6 * 60 + i * 15);
const label = (mins: number) =>
  new Date(2000, 0, 1, Math.floor(mins / 60), mins % 60).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** The next 15-minute mark at least 15 minutes from now, as minutes after midnight (null when today is over). */
function nextSlotToday(now: Date) {
  const m = now.getHours() * 60 + now.getMinutes() + 15;
  const r = Math.ceil(m / 15) * 15;
  return r <= 23 * 60 + 45 ? r : null;
}

/**
 * A month calendar plus a list of times. Calls onChange with the chosen moment (local time),
 * or null until both a day and a time are picked. Past days and past times are greyed out.
 */
export function SchedulePicker({ value, onChange }: { value: Date | null; onChange: (d: Date | null) => void }) {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const [month, setMonth] = useState(() => new Date((value ?? now).getFullYear(), (value ?? now).getMonth(), 1));
  const [day, setDay] = useState<Date | null>(value ? new Date(value.getFullYear(), value.getMonth(), value.getDate()) : null);
  const time = value ? value.getHours() * 60 + value.getMinutes() : null;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone.replace(/_/g, " ");

  const cells = useMemo(() => {
    const first = new Date(month.getFullYear(), month.getMonth(), 1);
    const start = new Date(first);
    start.setDate(1 - first.getDay());
    return Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  }, [month]);

  const earliestToday = nextSlotToday(now);
  const slotOk = (d: Date | null, m: number) =>
    !!d && (!sameDay(d, today) || (earliestToday !== null && m >= earliestToday));

  const pick = (d: Date | null, m: number | null) => {
    if (!d || m === null || !slotOk(d, m)) return onChange(null);
    onChange(new Date(d.getFullYear(), d.getMonth(), d.getDate(), Math.floor(m / 60), m % 60));
  };

  const chooseDay = (d: Date) => {
    setDay(d);
    // keep the time if it still works on the new day; otherwise use the first free slot
    let m = time ?? (sameDay(d, today) ? earliestToday : 10 * 60);
    if (m !== null && !slotOk(d, m)) m = sameDay(d, today) ? earliestToday : m;
    pick(d, m);
  };

  const canGoBack = month > new Date(today.getFullYear(), today.getMonth(), 1);

  return (
    <div className="grid sm:grid-cols-[minmax(0,1fr)_200px] gap-4">
      {/* Month */}
      <div className="rounded-xl bg-[#0A0C14] border border-white/10 p-3">
        <div className="flex items-center justify-between mb-2">
          <button type="button" disabled={!canGoBack} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}
            aria-label="Previous month" className="w-9 h-9 rounded-full hover:bg-white/10 disabled:opacity-25">‹</button>
          <p className="font-bold">{month.toLocaleDateString([], { month: "long", year: "numeric" })}</p>
          <button type="button" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}
            aria-label="Next month" className="w-9 h-9 rounded-full hover:bg-white/10">›</button>
        </div>
        <div className="grid grid-cols-7 text-center text-[11px] text-[#5A607A] mb-1">
          {DAYS.map((d) => <span key={d}>{d}</span>)}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {cells.map((d) => {
            const inMonth = d.getMonth() === month.getMonth();
            const past = d < today || (sameDay(d, today) && earliestToday === null);
            const selected = !!day && sameDay(d, day);
            return (
              <button
                key={d.toISOString()}
                type="button"
                disabled={past}
                onClick={() => chooseDay(d)}
                aria-label={d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}
                aria-pressed={selected}
                className={`h-10 rounded-lg text-sm transition-colors ${
                  selected ? "bg-[#F5C842] text-black font-bold"
                  : past ? "text-white/15 cursor-not-allowed"
                  : sameDay(d, today) ? "text-[#F5C842] font-bold ring-1 ring-[#F5C842]/50 hover:bg-white/10"
                  : inMonth ? "text-white hover:bg-white/10" : "text-white/35 hover:bg-white/5"
                }`}
              >
                {d.getDate()}
              </button>
            );
          })}
        </div>
      </div>

      {/* Times */}
      <div className="rounded-xl bg-[#0A0C14] border border-white/10 p-3 flex flex-col min-h-0">
        <p className="text-xs text-[#5A607A] uppercase tracking-wider mb-2">{day ? day.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }) : "Pick a day"}</p>
        <div className="grid grid-cols-2 sm:grid-cols-1 gap-1.5 overflow-y-auto max-h-[300px] pr-1">
          {SLOTS.map((m) => {
            const ok = slotOk(day, m);
            const selected = time === m && !!day && ok;
            return (
              <button key={m} type="button" disabled={!ok} onClick={() => pick(day, m)}
                className={`h-9 rounded-lg text-sm transition-colors ${
                  selected ? "bg-[#F5C842] text-black font-bold"
                  : ok ? "border border-white/10 hover:border-[#F5C842] hover:text-[#F5C842]" : "text-white/15 border border-white/5 cursor-not-allowed"
                }`}>
                {label(m)}
              </button>
            );
          })}
        </div>
        <p className="text-[11px] text-[#5A607A] mt-2">Times in {tz}</p>
      </div>
    </div>
  );
}
