// Drawn concert scenes (no photos): stage lights through haze, players in silhouette, a crowd.
// Ported from the Bazzy Music preview page.
/* eslint-disable */
export const SCENES = ["band", "singer", "crowd", "horns"] as const;
export type SceneKind = (typeof SCENES)[number];
export const CAPS: Record<SceneKind, string> = { band: "Live band, Greenhouse BK stage (illustration)", singer: "Singer at the mic (illustration)",
  crowd: "Hands up for the encore (illustration)", horns: "Brass section, second line night (illustration)" };
export function sceneFor(genres: string[]): SceneKind {
  const g = genres.join(" ").toLowerCase();
  return /brass|second|jazz|highlife|afro/.test(g) ? "horns" : /soul|r&b|folk|americana|hip/.test(g) ? "singer" : /house|electronic/.test(g) ? "crowd" : "band";
}
function rng(seed: number) { let x = seed * 9301 + 49297; return () => ((x = (x * 9301 + 49297) % 233280) / 233280); }
// Silhouettes on a 1600×900 stage; feet on y≈640
const SIL: Record<string, (x: number, f?: number) => string> = {
  mic: (x: number) => `<rect x="${x + 46}" y="455" width="5" height="190" rx="2"/><rect x="${x + 22}" y="640" width="54" height="6" rx="3"/><ellipse cx="${x + 46}" cy="452" rx="9" ry="12" transform="rotate(-20 ${x + 46} 452)"/>`,
  singer: (x: number) => `<circle cx="${x}" cy="372" r="27"/><path d="M${x - 36} 412 Q${x} 396 ${x + 36} 412 L${x + 44} 540 L${x + 28} 545 L${x + 22} 645 L${x + 4} 645 L${x} 560 L${x - 4} 645 L${x - 22} 645 L${x - 28} 545 L${x - 44} 540 Z"/><path d="M${x + 30} 420 Q${x + 50} 445 ${x + 44} 462" stroke-width="16" stroke-linecap="round" fill="none"/>`,
  guitar: (x: number, f = 1) => `<g transform="translate(${x} 0) scale(${f} 1)"><circle cx="0" cy="388" r="25"/><path d="M-34 425 Q0 410 34 425 L40 545 L24 548 L20 645 L3 645 L0 565 L-3 645 L-20 645 L-24 548 L-40 545 Z"/><path d="M-70 470 Q-40 430 10 470 Q55 510 30 540 Q-5 560 -45 520 Z"/><rect x="0" y="440" width="120" height="9" rx="4" transform="rotate(-24 0 444)"/></g>`,
  drums: (x: number) => `<circle cx="${x}" cy="420" r="23"/><path d="M${x - 30} 452 Q${x} 438 ${x + 30} 452 L${x + 34} 540 L${x - 34} 540 Z"/><ellipse cx="${x}" cy="585" rx="62" ry="58"/><ellipse cx="${x - 92}" cy="520" rx="38" ry="12"/><ellipse cx="${x + 96}" cy="470" rx="46" ry="7"/><rect x="${x + 94}" y="470" width="4" height="175"/><ellipse cx="${x - 118}" cy="455" rx="40" ry="6"/><rect x="${x - 120}" y="455" width="4" height="190"/>`,
  horn: (x: number, f = 1) => `<g transform="translate(${x} 0) scale(${f} 1)"><circle cx="0" cy="380" r="25"/><path d="M-34 418 Q0 404 34 418 L40 540 L24 544 L20 645 L3 645 L0 562 L-3 645 L-20 645 L-24 544 L-40 540 Z"/><path d="M18 392 L118 362 L150 330 L156 398 L120 384 L22 404 Z"/><path d="M26 430 Q60 420 70 398" stroke-width="14" stroke-linecap="round" fill="none"/></g>`,
  sousa: (x: number) => `<circle cx="${x}" cy="390" r="25"/><path d="M${x - 36} 428 Q${x} 414 ${x + 36} 428 L${x + 42} 545 L${x + 24} 548 L${x + 20} 645 L${x + 3} 645 L${x} 565 L${x - 3} 645 L${x - 20} 645 L${x - 24} 548 L${x - 42} 545 Z"/><path d="M${x - 50} 520 Q${x - 90} 440 ${x - 40} 360 Q${x + 10} 300 ${x + 60} 300" stroke-width="22" fill="none"/><ellipse cx="${x + 92}" cy="292" rx="60" ry="64"/>`,
};
function crowd(r: () => number, n: number, y: number, h: number, col: string) {
  let out = "";
  for (let i = 0; i < n; i++) {
    const x = i * (1700 / n) - 50 + r() * 30, s = 0.8 + r() * 0.5, yy = y + r() * 22;
    out += `<circle cx="${x}" cy="${yy}" r="${24 * s}"/><rect x="${x - 40 * s}" y="${yy + 20 * s}" width="${80 * s}" height="${h}" rx="${30 * s}"/>`;
    if (r() < 0.22) { const ax = x + (r() < .5 ? -1 : 1) * 26 * s; out += `<path d="M${ax} ${yy + 34} L${ax + (r() - .5) * 60} ${yy - 120 - r() * 50}" stroke-width="${15 * s}" stroke-linecap="round"/>`; if (r() < .4) out += `<rect x="${ax + (r() - .5) * 60 - 11}" y="${yy - 190}" width="22" height="38" rx="4" fill="#cfe8ff" opacity=".85"/>`; }
  }
  return `<g fill="${col}" stroke="${col}">${out}</g>`;
}
/** Returns a self-contained SVG string built only from our own numbers and constants (no user input). */
export function stage(kind: SceneKind, seed = 0, cols?: [string, string]): string {
  const r = rng(seed + 7);
  const PAL: [string, string][] = [["#E8629A", "#7A5CFF"], ["#F5C842", "#E8629A"], ["#2EC4B6", "#E8629A"], ["#FF7A2F", "#F5C842"]];
  const [c1, c2] = cols || PAL[SCENES.indexOf(kind) % 4];
  const id = "s" + kind + seed;
  const beams = Array.from({ length: 7 }, (_, i) => { const x = 140 + i * 220 + (r() - .5) * 60, c = i % 2 ? c1 : c2, w = 70 + r() * 70;
    return `<g class="beam" style="transform-origin:${x}px 0;animation-delay:${-i * 1.3}s"><polygon points="${x - 8},0 ${x + 8},0 ${x + w * 1.6},900 ${x - w * 1.6},900" fill="url(#b${id}${i % 2})" opacity=".55"/></g>`; }).join("");
  const band = ({
    band: SIL.guitar(430) + SIL.drums(800) + SIL.singer(1080) + SIL.mic(1060) + SIL.guitar(1300, -1),
    singer: SIL.singer(800) + SIL.mic(782) + SIL.guitar(500) + SIL.guitar(1120, -1),
    crowd: `<rect x="600" y="470" width="400" height="60" rx="8"/>` + SIL.singer(800).replace(/<path d="M\d+ 420[^>]*\/>/, ""),
    horns: SIL.horn(380) + SIL.sousa(640) + SIL.horn(900) + SIL.horn(1160, -1) + SIL.drums(1390),
  } as Record<SceneKind, string>)[kind];
  return `<svg viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs>
      <linearGradient id="b${id}0" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c2}" stop-opacity=".95"/><stop offset="1" stop-color="${c2}" stop-opacity="0"/></linearGradient>
      <linearGradient id="b${id}1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c1}" stop-opacity=".95"/><stop offset="1" stop-color="${c1}" stop-opacity="0"/></linearGradient>
      <radialGradient id="h${id}" cx=".5" cy=".55" r=".6"><stop offset="0" stop-color="${c1}" stop-opacity=".55"/><stop offset=".6" stop-color="${c2}" stop-opacity=".18"/><stop offset="1" stop-color="#05060a" stop-opacity="0"/></radialGradient>
      <filter id="f${id}"><feGaussianBlur stdDeviation="14"/></filter>
    </defs>
    <rect width="1600" height="900" fill="#05060a"/>
    <rect width="1600" height="900" fill="url(#h${id})"/>
    <g filter="url(#f${id})">${beams}</g>
    ${Array.from({ length: 9 }, (_, i) => `<circle cx="${100 + i * 175}" cy="26" r="13" fill="${i % 2 ? c1 : c2}"/><circle cx="${100 + i * 175}" cy="26" r="42" fill="${i % 2 ? c1 : c2}" opacity=".25" filter="url(#f${id})"/>`).join("")}
    <rect x="0" y="640" width="1600" height="16" fill="#151826"/><rect x="0" y="652" width="1600" height="260" fill="#07080d"/>
    <g fill="#07080d" stroke="#07080d">${band}</g>
    ${crowd(r, 22, 760, 200, "#0b0c13")}${crowd(r, 16, 820, 160, "#05060a")}
  </svg>`;
}
