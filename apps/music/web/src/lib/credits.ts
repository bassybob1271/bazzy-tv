import { CreditLine } from "./api";

// The order a liner note reads: who sang and played, who wrote it, who made the record, where.
const ORDER: RegExp[] = [
  /primary|featur|\bartist\b/,
  /vocal|\bsing|\bmc\b|\brap/,
  /guitar|bass|drum|keys|keyboard|piano|synth|organ|horn|sax|trumpet|cornet|trombone|tuba|sousaphone|clarinet|flute|violin|viola|cello|fiddle|string|percussion|conga|banjo|mandolin|harmonica|washboard|vibraphone|vibes|marimba|instrument|programm|scratch|turntable/,
  /writ|lyric|compos|arrang/,
  /produc/,
  /engineer|\bmix|master(?!ing studio)|record(?!ing studio)/,
  /studio|venue|label/,
];
const rank = (role: string) => {
  const r = role.toLowerCase();
  if (/studio/.test(r)) return ORDER.length - 1;
  const i = ORDER.findIndex((x) => x.test(r));
  return i < 0 ? ORDER.length : i;
};

export interface RoleCredits { role: string; people: CreditLine[]; }

/** One entry per role with everyone who did it, instead of the role repeated after every name. */
export function byRole(credits: CreditLine[]): RoleCredits[] {
  const roles = new Map<string, RoleCredits>();
  for (const c of credits) {
    const label = c.role.trim().replace(/^primary artist$/i, "Artist") || "Credit";
    const key = label.toLowerCase();
    const row = roles.get(key) ?? { role: label, people: [] };
    if (!row.people.some((p) => p.name === c.name && p.member_id === c.member_id)) row.people.push(c);
    roles.set(key, row);
  }
  return Array.from(roles.values()).map((r, i) => ({ r, i })).sort((a, b) => rank(a.r.role) - rank(b.r.role) || a.i - b.i).map((x) => x.r);
}
