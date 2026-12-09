"use client";
/** Small form pieces shared by the studio. */
export const inputCls =
  "w-full rounded-lg bg-[#0A0C14] border border-white/10 px-3 py-2 text-sm placeholder:text-[#5A607A] focus:outline-none focus:border-[#E8629A]";

export function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-xs font-semibold text-[#A0A8C0] mb-1">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-[#5A607A] mt-1">{hint}</span>}
    </label>
  );
}

export function Card({ title, sub, children, right }: { title: string; sub?: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-white/8 bg-[#12151E] p-5 md:p-6">
      <div className="flex items-start justify-between gap-4 mb-4">
        <div>
          <h2 className="font-black text-lg">{title}</h2>
          {sub && <p className="text-xs text-[#A0A8C0] mt-0.5">{sub}</p>}
        </div>
        {right}
      </div>
      {children}
    </section>
  );
}

export function Btn({ children, kind = "pink", ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: "pink" | "ghost" | "danger" }) {
  const cls = kind === "pink" ? "bg-[#E8629A] text-black font-bold hover:bg-[#F27DB0]"
    : kind === "danger" ? "border border-[#E05252]/50 text-[#FF8C8C] hover:bg-[#E05252]/10"
    : "border border-white/20 text-[#C8CDE0] hover:border-white/40";
  return <button {...p} className={`rounded-full px-4 py-2 text-sm disabled:opacity-40 transition-colors ${cls} ${p.className ?? ""}`}>{children}</button>;
}

/** Editable list of rows: each row is a set of text inputs. */
export function RowsEditor<T extends Record<string, any>>({ rows, setRows, cols, blank, addLabel }: {
  rows: T[]; setRows: (r: T[]) => void; blank: T; addLabel: string;
  cols: { key: keyof T & string; placeholder: string; width?: string; type?: string; list?: string }[];
}) {
  return (
    <div className="space-y-2">
      {rows.map((r, i) => (
        <div key={i} className="flex flex-wrap md:flex-nowrap gap-2 items-center">
          {cols.map((c) => (
            <input key={c.key} value={r[c.key] ?? ""} placeholder={c.placeholder} type={c.type ?? "text"} list={c.list}
                   aria-label={c.placeholder}
                   onChange={(e) => {
                     const v = c.type === "number" ? (e.target.value === "" ? "" : Number(e.target.value)) : e.target.value;
                     setRows(rows.map((x, j) => (j === i ? { ...x, [c.key]: v } : x)));
                   }}
                   className={`${inputCls} ${c.width ?? "flex-1"} min-w-0`} />
          ))}
          <button onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="Remove" className="text-[#5A607A] hover:text-[#FF8C8C] px-2">✕</button>
        </div>
      ))}
      <button onClick={() => setRows([...rows, { ...blank }])} className="text-sm text-[#E8629A] hover:underline">+ {addLabel}</button>
    </div>
  );
}
