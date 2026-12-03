"use client";
import { useState } from "react";
import { api, Meeting } from "@/lib/api";
import { SchedulePicker } from "./SchedulePicker";

/** Edit a meeting from Your meetings: title, day and time, and whether guests can join. */
export function EditMeeting({ m, onSaved, onCancel }: { m: Meeting; onSaved: (m: Meeting) => void; onCancel: () => void }) {
  const [title, setTitle] = useState(m.title);
  const [at, setAt] = useState<Date | null>(m.starts_at ? new Date(m.starts_at) : null);
  const [guests, setGuests] = useState(m.guests_allowed);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const timeChanged = !!at && at.toISOString() !== (m.starts_at ? new Date(m.starts_at).toISOString() : "");

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      const updated = await api.chat.update(m.code, {
        title: title.trim() || m.title,
        guests_allowed: guests,
        ...(timeChanged && at ? { starts_at: at.toISOString() } : {}),
      });
      onSaved(updated);
    } catch (err: any) {
      setError(err.message ?? "Couldn't save the changes");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="w-full space-y-4 pt-4 mt-1 border-t border-white/8">
      <div className="grid md:grid-cols-[1fr_auto] gap-3 items-end">
        <label className="block">
          <span className="block text-xs text-[#5A607A] uppercase tracking-wider mb-1.5">Title</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} autoFocus
            className="w-full h-11 bg-[#0A0C14] border border-white/10 rounded-xl px-4 text-sm focus:outline-none focus:border-[#F5C842]" />
        </label>
        <label className="flex items-center gap-2 h-11 text-sm text-[#A0A8C0]">
          <input type="checkbox" checked={guests} onChange={(e) => setGuests(e.target.checked)} className="accent-[#F5C842] w-4 h-4" />
          Guests can join
        </label>
      </div>
      <div>
        <span className="block text-xs text-[#5A607A] uppercase tracking-wider mb-1.5">
          {m.starts_at ? "Day and time" : "Day and time (optional: makes this a scheduled meeting)"}
        </span>
        <SchedulePicker value={at} onChange={setAt} />
      </div>
      {timeChanged && (
        <p className="text-xs text-[#E9D9A0]">
          New time: {at!.toLocaleString(undefined, { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" })}.
          The link stays the same; people who already added it to their calendar should update it.
        </p>
      )}
      {error && <p className="text-sm text-[#E05252]">{error}</p>}
      <div className="flex gap-2 justify-end">
        <button type="button" onClick={onCancel} className="h-10 px-5 rounded-xl text-sm text-[#A0A8C0] hover:text-white">Cancel</button>
        <button disabled={busy} className="h-10 px-6 rounded-xl bg-[#F5C842] text-black text-sm font-bold hover:bg-[#FFD966] disabled:opacity-50">
          {busy ? "Saving…" : "Save changes"}
        </button>
      </div>
    </form>
  );
}
