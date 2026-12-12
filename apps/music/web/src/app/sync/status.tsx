import { SyncStatus } from "@/lib/api";

const LOOK: Record<SyncStatus, [string, string]> = {
  query: ["Asked", "bg-[#5B9BFF]/15 text-[#8DB8FF]"],
  open: ["Interested", "bg-[#5B9BFF]/15 text-[#8DB8FF]"],
  offered: ["Offer in", "bg-[#F5C842]/15 text-[#F5C842]"],
  countered: ["Countered", "bg-[#F5C842]/15 text-[#F5C842]"],
  accepted: ["Approving", "bg-[#E8629A]/15 text-[#E8629A]"],
  licensed: ["Licensed", "bg-[#3DCC7E]/15 text-[#3DCC7E]"],
  passed: ["Passed", "bg-white/10 text-[#A0A8C0]"],
  declined: ["Declined", "bg-white/10 text-[#A0A8C0]"],
  withdrawn: ["Withdrawn", "bg-white/10 text-[#A0A8C0]"],
};

export function StatusTag({ s }: { s: SyncStatus }) {
  const [label, cls] = LOOK[s] ?? [s, "bg-white/10"];
  return <span className={`text-[10px] uppercase tracking-wider font-bold px-2 py-1 rounded flex-shrink-0 ${cls}`}>{label}</span>;
}
