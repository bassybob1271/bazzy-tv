"use client";
/** My fans: people who chose to hear from this artist. Real rows come only from a fan's own yes. In demo mode the
 *  list is invented (example.com emails, 555-01xx numbers) and never touches the server. */
import { useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import { api, ArtistPage, FanContact, FanContacts } from "@/lib/api";
import { Btn, Card, inputCls } from "./ui";
import { DEMO_LABEL, useDemoMode } from "./demoSim";
import { useStudioAccess } from "./access";

const SITE = "https://music.bazzy.tv";
const PEOPLE = ["Maya Ellis", "Jules Baptiste", "Theo Park", "Ana Duarte", "Kenji Mori", "Lola Reyes", "Marcus Hale", "Priya Nair", "Sam Whitlock", "Noor Haddad",
  "Diego Luna-Cruz", "Ivy Chen", "Omar Farah", "Rae Donnelly", "Felix Braun", "Zara Osei", "Leo Marchetti", "Amara Bello", "Nico Vidal", "June Halloran"];
const CITIES = ["Brooklyn", "New Orleans", "Chicago", "Atlanta", "Los Angeles", "Philadelphia", "London", "Toronto", "Austin", "Oakland"];

function demoFans(songs: string[]): FanContact[] {
  return PEOPLE.map((name, i) => {
    const mail = i % 5 !== 4, text = i % 3 !== 1 || !mail, since = new Date(Date.UTC(2026, 11, 22 - i, 18)).toISOString();
    return { id: `demo-${i}`, name, email: mail ? `${name.toLowerCase().replace(/[^a-z]+/g, ".")}@example.com` : null,
             mobile: text ? `+1212555${String(100 + i).padStart(4, "0")}` : null, mobile_confirmed: false, city: CITIES[i % CITIES.length],
             bought: songs.length ? songs.slice(i % songs.length, (i % songs.length) + (i % 3)) : [], email_since: mail ? since : null, text_since: text ? since : null, since };
  });
}
const pretty = (m: string) => m.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "($1) $2-$3");
const cell = (v: string) => `"${(/^[=+\-@]/.test(v) && !/^\+\d+$/.test(v) ? "'" + v : v).replace(/"/g, '""')}"`;

export function MyFans({ artist, demoLogin, canToggleDemo }: { artist: ArtistPage; demoLogin: boolean; canToggleDemo: boolean }) {
  const access = useStudioAccess();
  const [demoSwitch, setDemoSwitch] = useDemoMode();
  const demo = demoLogin || (canToggleDemo && demoSwitch);
  const mayOpen = access === "owner" || access === "full";
  const songs = useMemo(() => artist.releases.flatMap((r) => r.tracks.map((t) => t.title)), [artist]);
  const invented = useMemo(() => demoFans(songs), [songs]);
  const [q, setQ] = useState("");
  const [channel, setChannel] = useState<"" | "email" | "text">("");
  const [real, setReal] = useState<FanContacts | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (demo || !mayOpen) return;
    let on = true;
    const t = setTimeout(() => api.stay.contacts({ q, channel }).then((d) => { if (on) { setReal(d); setErr(""); } }).catch((e) => on && setErr(e.message)), q ? 250 : 0);
    return () => { on = false; clearTimeout(t); };
  }, [demo, mayOpen, q, channel]);

  const data: FanContacts | null = useMemo(() => {
    if (!demo) return real;
    const hit = invented.filter((f) => (!channel || (channel === "email" ? f.email : f.mobile))
      && (!q.trim() || [f.name, f.email, f.mobile, f.city, ...f.bought].join(" ").toLowerCase().includes(q.trim().toLowerCase())));
    return { slug: artist.slug, total: invented.length, email: invented.filter((f) => f.email).length, text: invented.filter((f) => f.mobile).length, matching: hit.length, fans: hit };
  }, [demo, real, invented, channel, q, artist.slug]);

  async function more() {
    if (!real) return;
    try { const d = await api.stay.contacts({ q, channel, offset: real.fans.length }); setReal({ ...d, fans: [...real.fans, ...d.fans] }); } catch (e: any) { setErr(e.message); }
  }
  async function download() {
    setBusy(true); setErr("");
    try {
      const blob = demo
        ? new Blob([[["Name", "Email", "Mobile", "City", "Bought"], ...invented.map((f) => [f.name, f.email ?? "", f.mobile ?? "", f.city ?? "", f.bought.join("; ")])]
            .map((r) => r.map(cell).join(",")).join("\r\n")], { type: "text/csv" })
        : await api.stay.csv();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${demo ? "DEMO-" : ""}${artist.slug}-fans.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }

  return (
    <div className="space-y-6 pb-16">
      {(demo || canToggleDemo) && (
        <div className="flex items-center gap-3">
          {demo && <span className="text-[10px] uppercase tracking-[0.2em] font-bold px-2 py-1 rounded bg-[#F5C842] text-black">{DEMO_LABEL}</span>}
          {canToggleDemo && !demoLogin && <label className="flex items-center gap-1.5 text-xs text-[#B9BDD0]"><input type="checkbox" checked={demoSwitch} onChange={(e) => setDemoSwitch(e.target.checked)} /> Demo</label>}
          {demo && <span className="text-xs text-[#B9BDD0]">These people are invented.</span>}
        </div>
      )}

      {!demo && !mayOpen ? (
        <Card title="My fans"><p className="text-sm text-[#D6D8E2]">Fan contacts belong to the artist. Only {artist.name} and their full-access team can open this list. Tick Demo to see how it looks.</p></Card>
      ) : (
        <Card title="My fans" sub="Fans who chose to hear from you. This list is yours: take it with you any time."
              right={<Btn kind="ghost" onClick={download} disabled={busy || !data?.total}>{busy ? "Exporting…" : "Export CSV"}</Btn>}>
          {data && (
            <div className="grid grid-cols-3 gap-3 mb-4">
              {([["", "All fans", data.total], ["email", "Email", data.email], ["text", "Texts", data.text]] as const).map(([k, l, n]) => (
                <button key={k} onClick={() => setChannel(k)} aria-pressed={channel === k} className={`rounded-xl border px-3 py-2.5 text-left ${channel === k ? "border-[#E8629A] bg-[#E8629A]/10" : "border-white/10 bg-black/30"}`}>
                  <div className="text-xs text-[#B9BDD0]">{l}</div><div className="text-xl font-black font-mono">{n.toLocaleString()}</div>
                </button>
              ))}
            </div>
          )}
          {!!data?.total && <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, city or song" aria-label="Search my fans" className={`${inputCls} mb-3`} />}
          {err && <p role="alert" className="text-sm text-[#FF8C8C]">{err}</p>}
          {data && data.total === 0 && <p className="text-sm text-[#D6D8E2]">No one yet. Fans join from the Stay in touch button on your page, after they buy a song, or from your link and QR code below.</p>}
          {data && data.total > 0 && data.fans.length === 0 && <p className="text-sm text-[#B9BDD0]">No fans match.</p>}
          <ul className="divide-y divide-white/5">
            {data?.fans.map((f) => (
              <li key={f.id} className="py-3 grid md:grid-cols-[1.2fr_1.6fr_1fr] gap-x-4 gap-y-1 text-sm">
                <div><div className="font-semibold break-words">{f.name}</div><div className="text-xs text-[#B9BDD0]">{f.city ?? "City unknown"}</div></div>
                <div className="min-w-0">
                  {f.email && <a href={demo ? undefined : `mailto:${f.email}`} className="block break-all">{f.email}</a>}
                  {f.mobile && <span className="block">{pretty(f.mobile)}{!f.mobile_confirmed && <span className="ml-2 text-xs text-[#B9BDD0]">not confirmed</span>}</span>}
                </div>
                <div className="text-xs text-[#B9BDD0] md:text-right"><div>Since {new Date(f.since).toLocaleDateString()}</div>{f.bought.length > 0 && <div className="break-words">Bought {f.bought.join(", ")}</div>}</div>
              </li>
            ))}
          </ul>
          {!demo && real && real.fans.length < real.matching && <button onClick={more} className="mt-3 text-sm text-[#E8629A] hover:underline">Show more</button>}
          {!!data?.total && <p className="mt-4 text-xs text-[#B9BDD0]">Fans can leave at any time, so export a fresh copy before each send. In emails you send yourself, include a way to unsubscribe. Don&apos;t text from this list yet: numbers aren&apos;t confirmed until Bazzy text alerts open.</p>}
        </Card>
      )}
      <ShowLink slug={artist.slug} />
      <TextAlerts name={artist.name} />
    </div>
  );
}

/** For the merch table, the stage screen or the end of a stream. */
function ShowLink({ slug }: { slug: string }) {
  const url = `${SITE}/a/${slug}?stay=show`;
  const [qr, setQr] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => { QRCode.toDataURL(url, { margin: 1, width: 640, color: { dark: "#07080D", light: "#FFFFFF" } }).then(setQr).catch(() => {}); }, [url]);
  return (
    <Card title="After the show" sub="Put this code on the merch table or the screen. It opens Stay in touch on your page.">
      <div className="flex flex-wrap items-center gap-5">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {qr && <img src={qr} alt={`QR code for ${url}`} className="w-36 h-36 rounded-lg" />}
        <div className="min-w-0 flex-1">
          <p className="text-sm break-all">{url}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Btn kind="ghost" onClick={() => navigator.clipboard.writeText(url).then(() => setCopied(true)).catch(() => {})}>{copied ? "Copied" : "Copy link"}</Btn>
            {qr && <a href={qr} download={`${slug}-stay-in-touch.png`} className="rounded-full px-4 py-2 text-sm border border-white/20 text-[#D6D8E2] hover:border-white/40">Save QR code</a>}
          </div>
        </div>
      </div>
    </Card>
  );
}

const TYPES = ["New album", "New tour", "Limited drop"];
// Plain characters fit 160 to a text; one emoji or curly quote drops that to 70
const GSM = /^[\n\r !"#$%&'()*+,\-./0-9:;<=>?@A-Z_a-z£¥èéùìòÇØøÅåΔΦΓΛΩΠΨΣΘΞÆæßÉ¤¡ÄÖÑÜ§¿äöñüà^{}\\[~\]|€]*$/;

/** Not sending yet: the opt-in is live, and artists can see how a text will read and what fits. */
function TextAlerts({ name }: { name: string }) {
  const [kind, setKind] = useState(TYPES[0]);
  const [t, setT] = useState("");
  const full = `${name} via Bazzy: ${t.trim() || "…"} Reply STOP to opt out`;
  const plain = GSM.test(full);
  const len = plain ? full.length + (full.match(/[\^{}\\[~\]|€]/g)?.length ?? 0) : full.length;
  const left = (plain ? 160 : 70) - len;
  return (
    <Card title="Text alerts" sub="Coming soon. Fans can already say yes, so your list will be ready." right={<span className="text-xs font-bold px-2 py-1 rounded bg-[#F5C842]/15 text-[#F5C842] whitespace-nowrap">Coming soon</span>}>
      <p className="text-sm text-[#D6D8E2] mb-3">Two texts a month, for the big moments only. Try one out:</p>
      <div className="flex flex-wrap gap-2 mb-3" role="radiogroup" aria-label="What the text is about">
        {TYPES.map((k) => <button key={k} role="radio" aria-checked={kind === k} onClick={() => setKind(k)} className={`rounded-full border px-3 py-1.5 text-xs ${kind === k ? "border-[#E8629A] bg-[#E8629A]/15" : "border-white/15 text-[#B9BDD0]"}`}>{k}</button>)}
      </div>
      <textarea rows={2} value={t} onChange={(e) => setT(e.target.value)} maxLength={300} aria-label="Your text" className={`${inputCls} resize-none`}
                placeholder={kind === "New tour" ? "We're coming to Brooklyn March 6. Presale is open now." : kind === "Limited drop" ? "100 signed vinyl, up now." : "The new album is out now. Listen first on Bazzy."} />
      <p className={`mt-1 text-xs ${left < 0 ? "text-[#FF8C8C]" : "text-[#B9BDD0]"}`}>{left >= 0 ? `${left} characters left` : `${-left} over one text`}{!plain && ". Emojis and curly quotes cut a text to 70 characters."}</p>
      <div className="mt-3 max-w-sm rounded-2xl rounded-bl-sm bg-[#26262F] px-4 py-3 text-sm break-words">{full}</div>
    </Card>
  );
}
