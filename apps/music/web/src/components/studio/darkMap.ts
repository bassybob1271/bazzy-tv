/** Bazzy's own dark world map (Leaflet): country and US state outlines served by this site from Natural Earth
 *  (public domain). No map service, no API key, nothing about who's looking leaves Bazzy. Global, since an
 *  artist's reach is. Panes: "base" (the land), "heat" (blurred glow), and the usual overlay pane for dots. */
export async function createDarkMap(el: HTMLElement, isDead: () => boolean): Promise<{ L: any; map: any } | null> {
  const mod: any = await import("leaflet");
  if (isDead()) return null;
  const L = mod.default ?? mod;
  const map = L.map(el, { center: [28, -30], zoom: 2, minZoom: 2, maxZoom: 9, worldCopyJump: true, zoomControl: true, attributionControl: true });
  map.attributionControl.addAttribution('Map: <a href="https://www.naturalearthdata.com/">Natural Earth</a> · Cities: <a href="https://www.geonames.org/">GeoNames</a>');
  map.createPane("base");
  map.getPane("base").style.zIndex = "350";
  map.createPane("heat");
  const hp = map.getPane("heat");
  hp.style.zIndex = "410";
  hp.style.mixBlendMode = "screen";
  // A soft edge, not a smear: the glow tightens as you zoom in, so single cities stay readable
  const soften = () => { hp.style.filter = `blur(${Math.max(2, 8 - (map.getZoom() - 2) * 1.5)}px)`; };
  soften();
  map.on("zoomend", soften);
  hp.style.pointerEvents = "none";
  Promise.all([
    fetch("/maps/countries-50m.json").then((r) => r.json()),
    fetch("/maps/us-states-10m.json").then((r) => r.json()),
    import("topojson-client"),
  ]).then(([world, us, topo]: any[]) => {
    if (isDead()) return;
    const countries = topo.feature(world, world.objects.countries);
    // Antarctica off; countries across the date line (Russia, Fiji) kept on one side, so no lines streak across
    countries.features = countries.features.filter((f: any) => f.id !== "010").map((f: any) => {
      const polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
      const crosses = polys.some((poly: number[][][]) => poly.some((ring) => ring.some((p, i) => i > 0 && Math.abs(p[0] - ring[i - 1][0]) > 180)));
      if (crosses) polys.forEach((poly: number[][][]) => poly.forEach((ring) => ring.forEach((p) => { if (p[0] < 0) p[0] += 360; })));
      return f;
    });
    const states = topo.mesh(us, us.objects.states, (a: any, b: any) => a !== b);
    L.geoJSON(countries, { pane: "base", interactive: false, style: { color: "#2A3147", weight: 0.8, fillColor: "#141826", fillOpacity: 1 } }).addTo(map);
    L.geoJSON(states, { pane: "base", interactive: false, style: { color: "#232A3D", weight: 0.6, fill: false } }).addTo(map);
  }).catch(() => {});
  return { L, map };
}

/** A city's glow and dot: size by how many listen there (k = 0..1). */
export function heatColor(k: number) {
  return k > 0.66 ? "#FF4D6D" : k > 0.33 ? "#E8629A" : "#B967FF";
}

/** The glow under a city: kept see-through so dense regions don't melt into one pink sheet. */
export function heatStyle(k: number) {
  return { pane: "heat", radius: 8 + 26 * k, stroke: false, fillColor: heatColor(k), fillOpacity: 0.16 + 0.24 * k };
}

/** The dot on a city (hover it for the numbers). */
export function dotStyle(k: number) {
  return { radius: 2.5 + 5 * k, color: "#fff", weight: 0.8, opacity: 0.45, fillColor: heatColor(k), fillOpacity: 0.8 };
}

export const MAP_CSS = `.bazzy-tip{background:#12151E;border:1px solid rgba(255,255,255,.15);color:#E8ECF7;border-radius:8px;font:12px/1.4 system-ui;padding:6px 9px;box-shadow:0 6px 24px rgba(0,0,0,.5)}
.bazzy-tip:before{display:none}.leaflet-container{background:#07080D;font-family:inherit}
.leaflet-control-attribution{background:rgba(7,8,13,.7)!important;color:#5A607A!important}.leaflet-control-attribution a{color:#8A90A8!important}
.leaflet-bar a{background:#12151E!important;color:#E8ECF7!important;border-color:rgba(255,255,255,.1)!important}
@keyframes bzpulse{0%{transform:scale(.6);opacity:1}100%{transform:scale(2.6);opacity:0}}
.bz-now{width:8px;height:8px;margin:3px;border-radius:50%;background:#3DCC7E;box-shadow:0 0 3px #3DCC7E;position:relative}
.bz-now:after{content:"";position:absolute;inset:0;border-radius:50%;border:1.5px solid #3DCC7E;animation:bzpulse 1.8s ease-out infinite}
@keyframes bzring{0%{transform:scale(.2);opacity:.9}100%{transform:scale(3.2);opacity:0}}
@keyframes bzspark{0%{transform:scale(.3);opacity:1}70%{opacity:.9}100%{transform:scale(2.4);opacity:0}}
@keyframes bzcore{0%{transform:scale(1.8);opacity:1}100%{transform:scale(.2);opacity:0}}
.bz-burst{position:relative;width:16px;height:16px;pointer-events:none}
.bz-burst i{position:absolute;inset:0;border-radius:50%}
.bz-burst .r{border:1.5px solid var(--c);animation:bzring 1.3s ease-out forwards}
.bz-burst .s{animation:bzspark 1.1s ease-out forwards;box-shadow:0 -14px 0 -6px var(--c),10px -10px 0 -6px #F5C842,14px 0 0 -6px var(--c),10px 10px 0 -6px #F5C842,0 14px 0 -6px var(--c),-10px 10px 0 -6px #F5C842,-14px 0 0 -6px var(--c),-10px -10px 0 -6px #F5C842}
.bz-fan{width:7px;height:7px;border-radius:50%;background:#3DCC7E;box-shadow:0 0 0 1.5px rgba(61,204,126,.25);opacity:0;transform:scale(.2);transition:opacity .6s ease,transform .6s ease}
.bz-fan.on{opacity:.9;transform:scale(1)}
.bz-burst .k{inset:4px;background:radial-gradient(circle,#fff,var(--c) 55%,transparent 70%);animation:bzcore .8s ease-out forwards}
.bz-rad{position:absolute;left:12px;top:-28px;white-space:nowrap;background:#F5C842;color:#000;font:700 12px/1 system-ui;padding:5px 8px;border-radius:6px;box-shadow:0 4px 16px rgba(0,0,0,.5)}
@keyframes bzmile{0%{opacity:0;transform:translate(-50%,6px)}12%{opacity:1;transform:translate(-50%,0)}80%{opacity:1}100%{opacity:0;transform:translate(-50%,-10px)}}
.bz-mile{position:absolute;left:0;top:-38px;transform:translateX(-50%);white-space:nowrap;background:rgba(10,12,20,.9);border:1px solid rgba(245,200,66,.5);color:#F5C842;font:600 11px/1 system-ui;padding:5px 8px;border-radius:999px;animation:bzmile 3.2s ease-out forwards;pointer-events:none}
.bz-mile b{color:#fff}
.bz-burst.big{transform:scale(1.8)}
.bz-mile.gold{background:linear-gradient(135deg,#3A2A05,#14100A);border-color:#F5C842;color:#F5C842;font-size:13px;padding:7px 11px;box-shadow:0 0 24px rgba(245,200,66,.55);animation-duration:4.2s}
.bz-mile.plat{background:linear-gradient(135deg,#2A3047,#0E1018);border-color:#E8ECF7;color:#E8ECF7;font-size:14px;padding:8px 12px;box-shadow:0 0 32px rgba(232,236,247,.6);animation-duration:4.2s}
@keyframes bzflash{0%{opacity:0}15%{opacity:1}100%{opacity:0}}
.bz-flash{position:absolute;inset:0;z-index:650;pointer-events:none;background:radial-gradient(circle at center,rgba(255,241,184,.45),rgba(245,200,66,.15) 45%,transparent 75%);animation:bzflash 1.6s ease-out forwards}
@keyframes bztrophy{0%,100%{transform:translateY(0)}50%{transform:translateY(-3px)}}
.bz-trophy{font-size:18px;line-height:22px;text-align:center;filter:drop-shadow(0 0 6px rgba(245,200,66,.9));animation:bztrophy 2.4s ease-in-out infinite}`;


const BURST_COLORS = ["#E8629A", "#F5C842", "#FF4D6D", "#B967FF", "#3DCC7E"];

/** One firework: a ring, sparks and a flash, gone in about a second and a half. */
export function burst(L: any, map: any, lat: number, lng: number, color?: string, size = 1) {
  const c = color ?? BURST_COLORS[Math.floor(Math.random() * BURST_COLORS.length)];
  const m = L.marker([lat, lng], {
    interactive: false, keyboard: false, zIndexOffset: 2000,
    icon: L.divIcon({ className: "", iconSize: [16, 16], html: `<div class="bz-burst${size > 1 ? " big" : ""}" style="--c:${c}"><i class="r"></i><i class="s"></i><i class="k"></i></div>` }),
  }).addTo(map);
  setTimeout(() => m.remove(), 1500);
}

export const GOLD_AT = 10_000;
export const PLATINUM_AT = 100_000;
const GOLDS = ["#F5C842", "#FFD86B", "#E8B422", "#FFF1B8"];
const PLATS = ["#E8ECF7", "#C9D6FF", "#FFFFFF", "#A8B8E8"];
const trophies = new WeakMap<any, Map<string, any>>();

/** A city passed another 1,000 listeners: a volley of fireworks over it and its new number. Every 10,000 is a
 *  gold record (all-gold volley, bigger, GOLD CITY); every 100,000 is platinum (the whole map flashes and a
 *  trophy stays on the city for as long as the page is open). */
export function milestone(L: any, map: any, lat: number, lng: number, city: string, mark: number) {
  const tier = mark % PLATINUM_AT === 0 ? 3 : mark % GOLD_AT === 0 ? 2 : 1;
  const z = map.getZoom(), spread = (tier === 1 ? 0.9 : tier === 2 ? 1.6 : 2.4) / Math.pow(2, z - 2);
  const n = tier === 1 ? 5 : tier === 2 ? 9 : 14;
  const colors = tier === 1 ? BURST_COLORS : tier === 2 ? GOLDS : [...PLATS, ...GOLDS];
  for (let i = 0; i < n; i++) setTimeout(() => burst(L, map, lat + (Math.random() - 0.5) * spread, lng + (Math.random() - 0.5) * spread, colors[i % colors.length], tier), i * (tier === 1 ? 220 : 160));
  const safe = city.replace(/</g, "&lt;");
  const html = tier === 1 ? `<div class="bz-mile"><b>${safe}</b> ${mark.toLocaleString()} listeners</div>`
    : tier === 2 ? `<div class="bz-mile gold">🏆 GOLD CITY · <b>${safe}</b> ${mark.toLocaleString()}</div>`
    : `<div class="bz-mile plat">💿 PLATINUM CITY · <b>${safe}</b> ${mark.toLocaleString()}</div>`;
  const tag = L.marker([lat, lng], { interactive: false, keyboard: false, zIndexOffset: 2500, icon: L.divIcon({ className: "", iconSize: [0, 0], html }) }).addTo(map);
  setTimeout(() => tag.remove(), tier === 1 ? 3200 : 4200);
  if (tier === 3) {
    const flash = document.createElement("div");
    flash.className = "bz-flash";
    map.getContainer().appendChild(flash);
    setTimeout(() => flash.remove(), 1600);
    // The trophy stays on the city for this visit
    const t = trophies.get(map) ?? new Map<string, any>(); trophies.set(map, t);
    t.get(city)?.remove();
    t.set(city, L.marker([lat, lng], { keyboard: false, zIndexOffset: 1800, icon: L.divIcon({ className: "", iconSize: [22, 22], html: '<div class="bz-trophy">🏆</div>' }) })
      .bindTooltip(`<b>${safe}</b> went platinum: ${mark.toLocaleString()} listeners`, { direction: "top", className: "bazzy-tip" }).addTo(map));
  }
}
