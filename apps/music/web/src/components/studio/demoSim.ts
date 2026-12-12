"use client";
/** Demo mode for the maps: simulated worldwide listening (heat, "playing now" pulses, counters) for showing
 *  Bazzy at scale. It all happens in the browser: nothing is written anywhere, no real numbers change, and the
 *  map says DEMO while it's on. */
import { useEffect, useMemo, useRef, useState } from "react";
import type { FanCity, LiveCounter, PlatformLive, PlatformMapData } from "@/lib/api";

// [city, region, country, lat, lng, weight] — big music cities weigh more
const CITIES: [string, string | null, string, number, number, number][] = [
  ["New York", "New York", "US", 40.71, -74.0, 100], ["Los Angeles", "California", "US", 34.05, -118.24, 90], ["Chicago", "Illinois", "US", 41.88, -87.63, 55],
  ["Houston", "Texas", "US", 29.76, -95.37, 45], ["Atlanta", "Georgia", "US", 33.75, -84.39, 50], ["New Orleans", "Louisiana", "US", 29.95, -90.07, 40],
  ["Nashville", "Tennessee", "US", 36.16, -86.78, 38], ["Miami", "Florida", "US", 25.76, -80.19, 40], ["Austin", "Texas", "US", 30.27, -97.74, 30],
  ["Seattle", "Washington", "US", 47.61, -122.33, 30], ["San Francisco", "California", "US", 37.77, -122.42, 35], ["Philadelphia", "Pennsylvania", "US", 39.95, -75.17, 30],
  ["Detroit", "Michigan", "US", 42.33, -83.05, 25], ["Memphis", "Tennessee", "US", 35.15, -90.05, 18], ["Denver", "Colorado", "US", 39.74, -104.99, 22],
  ["Phoenix", "Arizona", "US", 33.45, -112.07, 22], ["Washington", "DC", "US", 38.91, -77.04, 30], ["Boston", "Massachusetts", "US", 42.36, -71.06, 28],
  ["Minneapolis", "Minnesota", "US", 44.98, -93.27, 18], ["Dallas", "Texas", "US", 32.78, -96.8, 30], ["Baton Rouge", "Louisiana", "US", 30.45, -91.15, 12],
  ["Portland", "Oregon", "US", 45.52, -122.68, 18], ["Las Vegas", "Nevada", "US", 36.17, -115.14, 16], ["Charlotte", "North Carolina", "US", 35.23, -80.84, 15],
  ["Toronto", "Ontario", "CA", 43.65, -79.38, 45], ["Montreal", "Quebec", "CA", 45.5, -73.57, 28], ["Vancouver", "British Columbia", "CA", 49.28, -123.12, 22],
  ["Mexico City", null, "MX", 19.43, -99.13, 50], ["Guadalajara", null, "MX", 20.66, -103.35, 18], ["Havana", null, "CU", 23.11, -82.37, 10],
  ["Kingston", null, "JM", 18.0, -76.79, 14], ["Bogotá", null, "CO", 4.71, -74.07, 28], ["Medellín", null, "CO", 6.24, -75.58, 18],
  ["Lima", null, "PE", -12.05, -77.04, 18], ["Santiago", null, "CL", -33.45, -70.67, 20], ["Buenos Aires", null, "AR", -34.6, -58.38, 35],
  ["São Paulo", null, "BR", -23.55, -46.63, 55], ["Rio de Janeiro", null, "BR", -22.91, -43.17, 40], ["Salvador", null, "BR", -12.97, -38.5, 14],
  ["London", "England", "GB", 51.51, -0.13, 85], ["Manchester", "England", "GB", 53.48, -2.24, 25], ["Glasgow", "Scotland", "GB", 55.86, -4.25, 14],
  ["Dublin", null, "IE", 53.35, -6.26, 20], ["Paris", null, "FR", 48.86, 2.35, 65], ["Marseille", null, "FR", 43.3, 5.37, 14],
  ["Berlin", null, "DE", 52.52, 13.4, 55], ["Hamburg", null, "DE", 53.55, 9.99, 20], ["Munich", null, "DE", 48.14, 11.58, 18],
  ["Amsterdam", null, "NL", 52.37, 4.9, 35], ["Brussels", null, "BE", 50.85, 4.35, 16], ["Madrid", null, "ES", 40.42, -3.7, 35],
  ["Barcelona", null, "ES", 41.39, 2.17, 32], ["Lisbon", null, "PT", 38.72, -9.14, 18], ["Rome", null, "IT", 41.9, 12.5, 25],
  ["Milan", null, "IT", 45.46, 9.19, 25], ["Stockholm", null, "SE", 59.33, 18.07, 22], ["Oslo", null, "NO", 59.91, 10.75, 14],
  ["Copenhagen", null, "DK", 55.68, 12.57, 16], ["Helsinki", null, "FI", 60.17, 24.94, 12], ["Warsaw", null, "PL", 52.23, 21.01, 18],
  ["Prague", null, "CZ", 50.08, 14.44, 14], ["Vienna", null, "AT", 48.21, 16.37, 15], ["Zurich", null, "CH", 47.38, 8.54, 12],
  ["Athens", null, "GR", 37.98, 23.73, 12], ["Istanbul", null, "TR", 41.01, 28.98, 35], ["Kyiv", null, "UA", 50.45, 30.52, 14],
  ["Tel Aviv", null, "IL", 32.09, 34.78, 14], ["Cairo", null, "EG", 30.04, 31.24, 25], ["Casablanca", null, "MA", 33.57, -7.59, 14],
  ["Lagos", null, "NG", 6.52, 3.38, 50], ["Abuja", null, "NG", 9.08, 7.4, 14], ["Accra", null, "GH", 5.6, -0.19, 25],
  ["Dakar", null, "SN", 14.72, -17.47, 12], ["Nairobi", null, "KE", -1.29, 36.82, 25], ["Addis Ababa", null, "ET", 9.03, 38.74, 12],
  ["Johannesburg", null, "ZA", -26.2, 28.05, 35], ["Cape Town", null, "ZA", -33.92, 18.42, 20], ["Kinshasa", null, "CD", -4.44, 15.27, 14],
  ["Dubai", null, "AE", 25.2, 55.27, 22], ["Riyadh", null, "SA", 24.71, 46.68, 18], ["Mumbai", null, "IN", 19.08, 72.88, 45],
  ["Delhi", null, "IN", 28.61, 77.21, 40], ["Bengaluru", null, "IN", 12.97, 77.59, 28], ["Karachi", null, "PK", 24.86, 67.0, 16],
  ["Dhaka", null, "BD", 23.81, 90.41, 14], ["Bangkok", null, "TH", 13.76, 100.5, 28], ["Singapore", null, "SG", 1.35, 103.82, 25],
  ["Kuala Lumpur", null, "MY", 3.14, 101.69, 18], ["Jakarta", null, "ID", -6.21, 106.85, 35], ["Manila", null, "PH", 14.6, 120.98, 35],
  ["Ho Chi Minh City", null, "VN", 10.82, 106.63, 18], ["Hong Kong", null, "HK", 22.32, 114.17, 25], ["Taipei", null, "TW", 25.03, 121.57, 20],
  ["Shanghai", null, "CN", 31.23, 121.47, 30], ["Beijing", null, "CN", 39.9, 116.41, 25], ["Seoul", null, "KR", 37.57, 126.98, 50],
  ["Tokyo", null, "JP", 35.68, 139.69, 70], ["Osaka", null, "JP", 34.69, 135.5, 30], ["Sydney", "New South Wales", "AU", -33.87, 151.21, 40],
  ["Melbourne", "Victoria", "AU", -37.81, 144.96, 35], ["Brisbane", "Queensland", "AU", -27.47, 153.03, 15], ["Auckland", null, "NZ", -36.85, 174.76, 15],
  ["Honolulu", "Hawaii", "US", 21.31, -157.86, 10], ["Anchorage", "Alaska", "US", 61.22, -149.9, 6], ["Reykjavík", null, "IS", 64.15, -21.94, 6],
];
const TOTAL_W = CITIES.reduce((s, c) => s + c[5], 0);

function pickCity(seed = Math.random()) {
  let r = seed * TOTAL_W;
  for (const c of CITIES) { r -= c[5]; if (r <= 0) return c; }
  return CITIES[0];
}

/** Demo mode on or off for this browser; ?demo=1 in the address turns it on. */
export function useDemoMode(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(false);
  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search).get("demo");
      setOn(q === "1" || (q !== "0" && localStorage.getItem("bm_map_demo") === "1"));
    } catch {}
  }, []);
  const set = (v: boolean) => { setOn(v); try { localStorage.setItem("bm_map_demo", v ? "1" : "0"); } catch {} };
  return [on, set];
}

type Scale = "platform" | "artist";
const DEMO_EPOCH = Date.UTC(2026, 0, 1);
const SCALE = { platform: { listeners: 18_000, perSec: 120, startCredits: 48_000_000 }, artist: { listeners: 4_000, perSec: 45, startCredits: 9_800_000 } };

/** Simulated listening: city heat, "playing now" pulses and counters, moving in real time. */
export function useDemoSim(on: boolean, scale: Scale, songs: string[], artists: string[] = []) {
  const s = SCALE[scale];
  const base = useMemo(() => CITIES.map(([city, region, country, lat, lng, w]) => {
    const listeners = Math.round(w * s.listeners * (0.6 + Math.random() * 0.8) / 10);
    return { city, region, country, lat, lng, listeners, listens: listeners * (3 + Math.round(Math.random() * 6)), artists: 1 + Math.round(Math.random() * 40) };
  }), [scale]); // eslint-disable-line react-hooks/exhaustive-deps
  const [tick, setTick] = useState(0);
  // The counters run off the clock, not a random start: the same at any moment in every tab and after a reload,
  // so they only ever go up
  const counters = useRef({ credits: 0, today: 0, streams: 0 });
  const readClock = () => {
    const now = Date.now(), midnight = new Date(); midnight.setHours(0, 0, 0, 0);
    const today = Math.max(60, (now - midnight.getTime()) / 1000), sinceEpoch = (now - DEMO_EPOCH) / 1000;
    counters.current = { credits: Math.round(s.startCredits + sinceEpoch * s.perSec * 0.12 + today * s.perSec * 3),
                         today: Math.round(today * s.perSec * 3), streams: Math.round(today * s.perSec) };
  };
  if (on && !counters.current.credits) readClock();
  const recent = useRef<{ song: string; artist: string; city: string; country: string; lat: number; lng: number; at: string }[]>([]);

  useEffect(() => {
    if (!on) return;
    readClock();
    const id = setInterval(() => {
      const n = Math.max(1, Math.round(s.perSec / 2 * (0.6 + Math.random() * 0.8)));   // every half second
      readClock();
      const now = new Date().toISOString();
      for (let i = 0; i < Math.min(n, scale === "platform" ? 4 : 3); i++) {
        const c = pickCity();
        recent.current.unshift({ song: songs[Math.floor(Math.random() * songs.length)] || "New single", artist: artists[Math.floor(Math.random() * artists.length)] || "",
                                 city: c[0], country: c[2], lat: c[3] + (Math.random() - 0.5) * 0.6, lng: c[4] + (Math.random() - 0.5) * 0.6, at: now });
      }
      recent.current = recent.current.slice(0, 60);
      setTick((t) => t + 1);
    }, 500);
    return () => clearInterval(id);
  }, [on, scale, songs.join("|"), artists.join("|")]); // eslint-disable-line react-hooks/exhaustive-deps

  // The heat grows every 5 seconds (redrawing it every tick would close tooltips); counters and pulses move every half second
  const slow = Math.floor(tick / 10);
  const grow = 1 + slow / 400;
  const cities: FanCity[] = useMemo(() => base.map((c) => ({ city: c.city, region: c.region, country: c.country, lat: c.lat, lng: c.lng,
    listeners: Math.round(c.listeners * grow), listens: Math.round(c.listens * grow), credits: Math.round(c.listens * grow * 3),
    earned: Math.round(c.listens * grow * 2.16), votes: scale === "artist" ? Math.round(c.listeners / 40) : 0 })), [base, slow]); // eslint-disable-line react-hooks/exhaustive-deps
  const listeners = cities.reduce((a, c) => a + c.listeners, 0);
  const nowPlaying = recent.current.slice(0, 30);
  // Listening now drifts a little every tick, like a real crowd
  const playingNow = Math.round(s.perSec * 60 * 5 / 3 * (1 + 0.04 * Math.sin(tick / 7) + 0.015 * Math.sin(tick / 1.3)));
  return {
    cities, listeners, countries: new Set(cities.map((c) => c.country)).size,
    platformMap: (days: number): PlatformMapData => {
      const byCountry: Record<string, { country: string; listeners: number; listens: number; credits: number }> = {};
      for (const c of cities) { const k = c.country ?? "??"; const x = byCountry[k] ??= { country: k, listeners: 0, listens: 0, credits: 0 }; x.listeners += c.listeners; x.listens += c.listens; x.credits += c.credits; }
      return { days, cities: cities.map((c, i) => ({ ...c, artists: base[i].artists, top_artist: artists[i % Math.max(1, artists.length)] || null })),
               countries: Object.values(byCountry).sort((a, b) => b.listeners - a.listeners),
               totals: { cities: cities.length, countries: Object.keys(byCountry).length, listeners, listens: cities.reduce((a, c) => a + c.listens, 0),
                         credits: cities.reduce((a, c) => a + c.credits, 0), earned: cities.reduce((a, c) => a + c.earned, 0) } };
    },
    platformLive: (): PlatformLive => ({ gross_credits: counters.current.credits, paid_credits: Math.round(counters.current.credits * 0.72),
      plays: Math.round(counters.current.credits / 3), today: { credits: counters.current.today, earned: Math.round(counters.current.today * 0.72), listens: counters.current.streams, sync_credits: 1_850_000 },
      listening_now: playingNow, at: new Date().toISOString(),
      now_playing: nowPlaying.map((p) => ({ song: p.song, artist: p.artist, artist_slug: "", city: p.city, country: p.country, lat: p.lat, lng: p.lng, credits: 3, at: p.at })) }),
    artistLive: (): LiveCounter => ({ gross_credits: counters.current.credits, paid_credits: Math.round(counters.current.credits * 0.72),
      plays: Math.round(counters.current.credits / 3), today: { credits: counters.current.today, earned: Math.round(counters.current.today * 0.72), listens: counters.current.streams },
      listening_now: playingNow, last: nowPlaying[0] ? { city: nowPlaying[0].city, at: nowPlaying[0].at } : null, at: new Date().toISOString(),
      now_playing: nowPlaying.map((p) => ({ song: p.song, city: p.city, country: p.country, lat: p.lat, lng: p.lng, credits: 3, at: p.at })) }),
  };
}

/** The label on a map while it runs on simulated data. */
export const DEMO_LABEL = "DEMO · simulated streams, not real data";
