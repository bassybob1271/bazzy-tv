"use client";
/**
 * Demo fans: while the fan map runs on simulated streams, messages and tour presales are simulated too, in the
 * browser, so the whole loop can be shown (pick a city → message the fans there → reactions, show votes and
 * replies come in → open a presale → tickets fill up). Nothing is sent and nothing touches the server or anyone's
 * credits. It resets on reload.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { ArtistCard, FanBlast, FanCity, FanReply, FanTotals, Presale, PresaleIn } from "@/lib/api";

type Area = { lat: number; lng: number } | null;

const REACHABLE = 0.62;   // share of listeners signed in, paid, and not opted out of artist messages
const SONG_SHARE = 0.35;  // share of an area's listeners who played one chosen song
const BLASTS_A_WEEK = 2;

const FIRST = ["Maya", "Jules", "Theo", "Ana", "Kenji", "Lola", "Marcus", "Priya", "Sam", "Noor", "Diego", "Ivy", "Omar", "Rae", "Felix",
  "Yuki", "Zara", "Leo", "Amara", "Nico", "Hana", "Caleb", "Sofia", "Mateo", "June", "Kofi", "Elena", "Ravi", "Tess", "Malik"];
const REPLIES = [
  "Please come to {city}! I'll bring 10 friends.", "Been playing this on repeat all week. {city} needs a show!",
  "Yes yes yes. Small room, big sound, we'll fill it.", "I'd fly in for this honestly.", "Saw you stream from the Greenhouse, you have to do it here.",
  "{city} is ready. Tell us the date.", "My whole crew is in. Presale us!", "This song got me through a rough month. Thank you.",
  "Make it a weekend show and it'll sell out.", "Count me in for two tickets.", "Bring the brass section!!", "Been a fan since the first single. Come through.",
];

function miles(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 3958.8, toR = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toR, dLng = (b.lng - a.lng) * toR;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const inside = (c: FanCity, center: Area, mi: number) => !center || miles(c, center) <= mi;
let seq = 0;
const id = (p: string) => `demo-${p}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

export interface DemoFans {
  audience: (center: Area, mi: number, songPicked: boolean) => number;
  area: (center: Area, mi: number) => (FanTotals & { lat: number; lng: number; miles: number; reachable: number }) | undefined;
  leftThisWeek: number;
  blasts: FanBlast[];
  send: (b: { text: string; ask_tour: boolean; allow_replies: boolean; area: string; center: Area; miles: number; songPicked: boolean }) => number;
  replies: (blastId: string) => FanReply[];
  star: (replyId: string) => void;
  presales: Presale[];
  createPresale: (p: PresaleIn) => void;
  act: (presaleId: string, which: "confirm" | "cancel") => void;
}

export function useDemoFans(on: boolean, cities: FanCity[], artist: ArtistCard): DemoFans {
  const [blasts, setBlasts] = useState<(FanBlast & { _cities: string[]; _target: { r: number; v: number; rep: number } })[]>([]);
  const [replyRows, setReplyRows] = useState<Record<string, FanReply[]>>({});
  const [presales, setPresales] = useState<Presale[]>([]);
  const cityRef = useRef(cities);
  cityRef.current = cities;

  // Off: forget everything simulated
  useEffect(() => { if (!on) { setBlasts([]); setReplyRows({}); setPresales([]); } }, [on]);

  // Fans answer over the first couple of minutes; presale tickets fill in over a few minutes
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => {
      setBlasts((list) => list.map((b) => {
        const step = (cur: number, target: number) => Math.min(target, cur + Math.max(1, Math.round(target * (0.04 + Math.random() * 0.05))));
        const total = Object.values(b.reactions).reduce((a, n) => a + n, 0);
        if (total >= b._target.r && b.votes >= b._target.v && b.replies >= b._target.rep) return b;
        const r = step(total, b._target.r);
        const reactions = { "❤️": Math.round(r * 0.55), "🔥": Math.round(r * 0.3), "🙌": r - Math.round(r * 0.55) - Math.round(r * 0.3) };
        const replies = b.allow_replies ? step(b.replies, b._target.rep) : 0;
        if (replies > b.replies) {
          setReplyRows((rows) => {
            const have = rows[b.id] ?? [];
            const add: FanReply[] = [];
            for (let i = have.length; i < Math.min(replies, 300); i++) {
              const city = b._cities[i % Math.max(1, b._cities.length)] || "your city";
              const spent = Math.round(30 + Math.random() * 900);
              add.push({ id: id("reply"), starred: false, at: new Date().toISOString(),
                text: REPLIES[Math.floor(Math.random() * REPLIES.length)].replace("{city}", city),
                fan: { first_name: FIRST[Math.floor(Math.random() * FIRST.length)], city, spent, listens: Math.round(spent / 3), superfan: spent > 600 } });
            }
            return { ...rows, [b.id]: [...have, ...add] };
          });
        }
        return { ...b, reactions, replies, votes: b.ask_tour ? step(b.votes, b._target.v) : 0, unstarred_replies: replies };
      }));
      setPresales((list) => list.map((p) => p.status !== "open" || p.committed >= Math.round(p.goal * 1.15) ? p
        : { ...p, committed: Math.min(Math.round(p.goal * 1.15), p.committed + Math.max(1, Math.round(p.goal * (0.02 + Math.random() * 0.05)))) }));
    }, 3000);
    return () => clearInterval(t);
  }, [on]);

  return useMemo<DemoFans>(() => {
    const audience = (center: Area, mi: number, songPicked: boolean) => {
      const n = cityRef.current.filter((c) => inside(c, center, mi)).reduce((a, c) => a + c.listeners, 0);
      return Math.round(n * REACHABLE * (songPicked ? SONG_SHARE : 1));
    };
    return {
      audience,
      area: (center, mi) => {
        if (!center) return undefined;
        const cs = cityRef.current.filter((c) => inside(c, center, mi));
        const sum = (k: "listeners" | "listens" | "credits" | "earned" | "votes") => cs.reduce((a, c) => a + c[k], 0);
        return { lat: center.lat, lng: center.lng, miles: mi, cities: cs.length, listeners: sum("listeners"), listens: sum("listens"),
                 credits: sum("credits"), earned: sum("earned"), votes: sum("votes"), reachable: audience(center, mi, false) };
      },
      leftThisWeek: Math.max(0, BLASTS_A_WEEK - blasts.length),
      blasts: blasts.map(({ _cities, _target, ...b }) => b),
      send: ({ text, ask_tour, allow_replies, area, center, miles: mi, songPicked }) => {
        const recipients = audience(center, mi, songPicked);
        const names = cityRef.current.filter((c) => inside(c, center, mi)).sort((a, b) => b.listeners - a.listeners).slice(0, 8).map((c) => c.city);
        setBlasts((list) => [{
          id: id("blast"), text, area: area || null, miles: center ? mi : null, ask_tour, allow_replies, recipients, at: new Date().toISOString(),
          reactions: {}, replies: 0, votes: 0, unstarred_replies: 0, _cities: names,
          _target: { r: Math.round(recipients * (0.18 + Math.random() * 0.1)), v: Math.round(recipients * (0.08 + Math.random() * 0.06)), rep: Math.round(recipients * 0.03) },
        }, ...list]);
        return recipients;
      },
      replies: (blastId) => [...(replyRows[blastId] ?? [])].sort((a, b) => Number(b.fan.superfan) - Number(a.fan.superfan) || b.fan.spent - a.fan.spent),
      star: (replyId) => setReplyRows((rows) => Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, v.map((r) => (r.id === replyId ? { ...r, starred: !r.starred } : r))]))),
      presales,
      createPresale: (p) => setPresales((list) => [{
        id: id("presale"), city: p.city, venue: p.venue || null, show_date: p.show_date || null, lat: p.lat, lng: p.lng, miles: p.miles,
        price_credits: p.price_credits, goal: p.goal, capacity: p.capacity ?? null, committed: 0,
        deadline: new Date(Date.now() + p.days * 86_400_000).toISOString(), status: "open", note: p.note || null, artist, url: "#demo",
      }, ...list]),
      act: (pid, which) => setPresales((list) => list.map((p) => (p.id === pid ? { ...p, status: which === "confirm" ? "confirmed" : "cancelled" } : p))),
    };
  }, [blasts, replyRows, presales, artist]);
}
