// Bazzy Black Switcher — the ATEM bridge.
//
// Runs on the Mac that's cabled to the ATEM (the Mac mini). It talks to the switcher over the LAN
// (UDP 9910, atem-connection) and dials OUT to the Bazzy API, so operators can switch from
// live.bazzy.tv/switcher on an iPad or iPhone from anywhere, with no ports opened.
//
//   iPad / iPhone ─▶ live.bazzy.tv/switcher ─▶ Bazzy API ◀── this bridge ──UDP 9910──▶ ATEM
//
// It also serves the original switcher page on the LAN (http://<this Mac>:8080) as a fallback
// for when the internet is down.
//
//   ATEM_IP=192.168.1.240 node server.js      real switcher
//   node server.js                            mock switcher (no hardware)
//
// Settings (environment):
//   ATEM_IP               the ATEM's address; empty = mock
//   BAZZY_SWITCHER_URL    the API's station socket, e.g. ws://127.0.0.1:8000/api/v1/switcher/station
//                         (on the Mac mini the API is local); empty = LAN page only
//   SWITCHER_STATION_KEY  must match SWITCHER_STATION_KEY in the API's .env
//   STATION_NAME          short id, e.g. mac-mini;  STATION_LABEL  shown to operators, e.g. "Mac mini · ATEM"
//   SOURCES_FILE          where the input labels are saved (default ./sources.json)
//   PORT (8080), LOCAL_UI (on|off)
//   MODE                  atem (default) or phones: Bazzy Black · Phones mixes band phones (Larix) on this Mac
//                         instead of driving an ATEM (needs GStreamer + ffmpeg, see phones/mixer.py)
//   MULTIVIEW             ATEM mode: auto (default) | off | a camera device name or number. The ATEM's USB webcam
//                         output (set to Multiview) shown live on the iPad/iPhone switcher, ~5 frames a second
//   PYTHON, MEDIAMTX_HOOK_SECRET, RTMP_LOCAL (rtmp://127.0.0.1:1935), CAM_COUNT (4)   phones mode

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');
const { Atem, Commands } = require('atem-connection');

const PORT = Number(process.env.PORT || 8080);
const ATEM_IP = process.env.ATEM_IP || '';
const ME = 0; // mix effect bus 1
const SOURCES_FILE = process.env.SOURCES_FILE || path.join(__dirname, 'sources.json');
const UPLINK = process.env.BAZZY_SWITCHER_URL || '';
const STATION_KEY = process.env.SWITCHER_STATION_KEY || '';
const STATION_NAME = (process.env.STATION_NAME || os.hostname().split('.')[0]).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'studio';
const STATION_LABEL = process.env.STATION_LABEL || STATION_NAME;
const LOCAL_UI = (process.env.LOCAL_UI || 'on') !== 'off';
const MODE = process.env.MODE === 'phones' ? 'phones' : 'atem';
// Hybrid (ATEM mode): band phones as extra buttons. The phones bridge on this Mac shows the phone you pick
// full screen on its second screen, cabled into this ATEM input.
const PHONES_BUS_INPUT = MODE === 'atem' ? Number(process.env.PHONES_BUS_INPUT || 0) : 0;
const PHONES_LOCAL_WS = process.env.PHONES_LOCAL_WS || 'ws://127.0.0.1:8086/ws';
// Server cut (hybrid, no cable to the ATEM): the ATEM streams into the phones mixer's camera slot
// PHONES_SERVER_CUT (live/<show>_cam8), and the mixer's output is the show. iPhone buttons cut the stream to a
// phone; camera buttons put the ATEM back. Nothing is cabled into PHONES_BUS_INPUT, it's only the buttons' id.
const PHONES_SERVER_CUT = PHONES_BUS_INPUT ? Number(process.env.PHONES_SERVER_CUT || 0) : 0;
// Phones bridge: the ATEM's slot in this mixer (same number as PHONES_SERVER_CUT on the ATEM bridge)
const PHONES_ATEM_SLOT = MODE === 'phones' ? Number(process.env.PHONES_ATEM_SLOT || 0) : 0;
let mergeSources = null;   // set by the hybrid layer
const publicSources = () => (mergeSources ? mergeSources(loadSources()) : loadSources());

if (!fs.existsSync(SOURCES_FILE)) {
  fs.mkdirSync(path.dirname(SOURCES_FILE), { recursive: true });
  if (MODE === 'phones') fs.writeFileSync(SOURCES_FILE, JSON.stringify({ sources: [] }));   // one per phone, made per show
  else fs.copyFileSync(path.join(__dirname, 'sources.example.json'), SOURCES_FILE);
}
const loadSources = () => JSON.parse(fs.readFileSync(SOURCES_FILE, 'utf8'));
function saveSources(data) {
  // hybrid phone buttons come from the phones bridge, so they aren't saved here
  const keep = PHONES_BUS_INPUT ? { ...data, sources: data.sources.filter((x) => !(x.input === PHONES_BUS_INPUT && x.phone)) } : data;
  fs.writeFileSync(SOURCES_FILE, JSON.stringify(keep, null, 2));
  broadcast({ type: 'sources', data: publicSources() });
}

// ---------- camera control (CCU) ----------
// Bazzy Black's 📷 Camera panel sends the same camera commands as ATEM Software Control: the ATEM passes
// them to the camera on that input over its cable (Blackmagic camera control protocol). Values the ATEM
// reports back are kept per input, so the panel shows where each camera is.
//   {type:"camera", input:2, cat:0, param:3, kind:"float", values:[0.6]}   iris (normalised) on camera 2
const CC_KINDS = { void: 0, bool: 0, int8: 1, int16: 2, int32: 3, float: 128 };
const ccState = {};   // { "2": { "0.3": [0.6], "1.13": [6] } }
function ccRemember(input, cat, param, values) {
  const k = String(input);
  (ccState[k] = ccState[k] || {})[`${cat}.${param}`] = values;
}
function ccPacket(cmd) {
  const type = CC_KINDS[cmd.kind];
  if (type === undefined) throw new Error('camera: unknown kind ' + cmd.kind);
  const values = Array.isArray(cmd.values) ? cmd.values.slice(0, 4).map(Number) : [];
  return {
    type,
    boolData: cmd.kind === 'bool' ? values.map(Boolean) : [],
    numberData: cmd.kind === 'bool' || cmd.kind === 'void' ? [] : values,
    bigintData: [],
    stringData: '',
    relative: !!cmd.relative,
  };
}

// ---------- switcher adapters ----------

function realSwitcher(onChange) {
  const atem = new Atem();
  let connected = false;
  atem.on('error', (e) => console.error('[atem]', e));
  atem.on('info', (m) => console.log('[atem]', m));
  atem.on('connected', () => { connected = true; console.log('[atem] connected', ATEM_IP); onChange(); });
  atem.on('disconnected', () => { connected = false; console.log('[atem] disconnected'); onChange(); });
  atem.on('stateChanged', () => onChange());
  // Camera values the ATEM reports (on connect, and when anything changes them)
  atem.on('receivedCommands', (cmds) => {
    let any = false;
    for (const c of cmds) {
      if (c instanceof Commands.CameraControlUpdateCommand) {
        const p = c.properties;
        ccRemember(c.source, c.category, c.parameter, p.type === 0 ? p.boolData : p.numberData);
        any = true;
      }
    }
    if (any) onChange();
  });
  atem.connect(ATEM_IP);

  return {
    snapshot() {
      const s = atem.state;
      const me = s?.video?.mixEffects?.[ME];
      const inputs = {};
      for (const [id, inp] of Object.entries(s?.inputs || {})) {
        if (inp) inputs[id] = { longName: inp.longName, shortName: inp.shortName };
      }
      return {
        mode: 'atem',
        connected,
        model: s?.info?.productIdentifier || null,
        program: me?.programInput ?? null,
        preview: me?.previewInput ?? null,
        inTransition: !!me?.transitionPosition?.inTransition,
        transitionStyle: me?.transitionProperties?.style ?? 0,
        ftb: !!me?.fadeToBlack?.isFullyBlack,
        ftbInTransition: !!me?.fadeToBlack?.inTransition,
        streaming: s?.streaming?.status?.state ?? null,
        recording: s?.recording?.status?.state ?? null,
        inputs,
        ccu: ccState,
      };
    },
    async exec(cmd) {
      switch (cmd.type) {
        case 'preview': return atem.changePreviewInput(cmd.input, ME);
        case 'program': return atem.changeProgramInput(cmd.input, ME);
        case 'cut': return atem.cut(ME);
        case 'auto': return atem.autoTransition(ME);
        case 'ftb': return atem.fadeToBlack(ME);
        case 'style': return atem.setTransitionStyle({ nextStyle: cmd.style }, ME);
        case 'stream': return cmd.on ? atem.startStreaming() : atem.stopStreaming();
        case 'streamkey': return atem.setStreamingService({ key: cmd.key });   // server cut: the ATEM's slot in the mixer
        case 'record': return cmd.on ? atem.startRecording() : atem.stopRecording();
        case 'camera': {
          const pkt = ccPacket(cmd);
          if (!pkt.relative && cmd.kind !== 'void') ccRemember(cmd.input, cmd.cat, cmd.param, pkt.type === 0 ? pkt.boolData : pkt.numberData);
          onChange();
          return atem.sendCommand(new Commands.CameraControlCommand(cmd.input, cmd.cat, cmd.param, pkt));
        }
        default: throw new Error('unknown command ' + cmd.type);
      }
    },
  };
}

function mockSwitcher(onChange) {
  const st = {
    mode: 'mock', connected: true, model: 'Mock ATEM (no hardware)',
    program: 1, preview: 2, inTransition: false, transitionStyle: 0,
    ftb: false, ftbInTransition: false, streaming: 1, recording: 0, inputs: {},
  };
  const done = (ms, fn) => { st.inTransition = true; onChange(); setTimeout(() => { st.inTransition = false; fn(); onChange(); }, ms); };
  return {
    snapshot: () => ({ ...st, ccu: ccState }),
    async exec(cmd) {
      switch (cmd.type) {
        case 'preview': st.preview = cmd.input; break;
        case 'program': st.program = cmd.input; break;
        case 'cut': [st.program, st.preview] = [st.preview, st.program]; break;
        case 'auto': return done(1000, () => { [st.program, st.preview] = [st.preview, st.program]; });
        case 'ftb': return done(1000, () => { st.ftb = !st.ftb; });
        case 'style': st.transitionStyle = cmd.style; break;
        case 'stream': st.streaming = cmd.on ? 4 : 1; break;   // 4 = streaming, 1 = idle
        case 'record': st.recording = cmd.on ? 1 : 0; break;   // 1 = recording, 0 = idle
        case 'camera': { const pkt = ccPacket(cmd); if (!pkt.relative && cmd.kind !== 'void') ccRemember(cmd.input, cmd.cat, cmd.param, pkt.numberData.length ? pkt.numberData : pkt.boolData); break; }
        default: throw new Error('unknown command ' + cmd.type);
      }
      onChange();
    },
  };
}

// Bazzy Black · Phones: no ATEM. Band phones stream to Bazzy Live with Larix (live/<show>_cam1…8) and
// phones/mixer.py mixes them into the show on this Mac. Same commands as the ATEM, plus "show" (which show
// to mix, sent by the API with its stream key) and "audio" (which phone carries the sound; 0 = follows the picture).
function phonesSwitcher(onChange) {
  const { spawn } = require('child_process');
  const PY = process.env.PYTHON || 'python3';
  const RTMP = (process.env.RTMP_LOCAL || 'rtmp://127.0.0.1:1935').replace(/\/+$/, '');
  const SECRET = process.env.MEDIAMTX_HOOK_SECRET || '';
  const SHOW_FILE = path.join(path.dirname(SOURCES_FILE), 'phones-show.json');
  const MAX = 8;
  let show = null;
  try { show = JSON.parse(fs.readFileSync(SHOW_FILE, 'utf8')); } catch {}
  const st = {
    mode: 'phones', connected: false, program: PHONES_ATEM_SLOT || 1, preview: PHONES_ATEM_SLOT ? 1 : 2, inTransition: false, transitionStyle: 0,
    ftb: false, ftbInTransition: false, output: 'off', audio: PHONES_ATEM_SLOT, cams: {}, error: null,
  };
  let mixer = null, buf = '', backoff = 1000;
  // Phone names: "Phone 1…" on their own; numbered after the ATEM's cameras in hybrid ("iPhone 5…" when the
  // phones come in on input 5), set by the ATEM bridge when it links. Names the operator typed are kept.
  let nameBase = Number(process.env.PHONE_NUMBER_BASE || 0);
  const defaultName = (i) => (nameBase ? `iPhone ${nameBase + i}` : `Phone ${i}`);
  // camera / ATEM names don't belong on a phone (they come from saving the ATEM's list here by mistake)
  const isDefaultName = (l) => !l || /^(i?Phone|Input) \d+$/.test(l) || /^(CAM|PTZ|OBS|Media|Bars|Black|Color)\b/i.test(l);
  const toMixer = (m) => { if (mixer && mixer.stdin.writable) mixer.stdin.write(JSON.stringify(m) + '\n'); };
  const camCount = () => {
    try { return Math.min(MAX, Math.max(1, ...loadSources().sources.map((s) => s.input).filter((n) => n <= MAX))); } catch { return Number(process.env.CAM_COUNT || 4); }
  };
  const configure = () => {
    if (!show) return toMixer({ type: 'cams', base: null, count: 0 });
    toMixer({ type: 'cams', base: `${RTMP}/live/${show.pid}_cam`, query: SECRET ? `?internal=${SECRET}` : '', count: Math.max(camCount(), PHONES_ATEM_SLOT) });
    toMixer({ type: 'take', input: st.program, style: 'cut' });
    toMixer({ type: 'audio', input: st.audio });
  };
  // Phones: one source per camera slot, with its preview on Bazzy Live. Names the operator gave are kept.
  const syncSources = () => {
    if (!show) return;
    let cur = [];
    try { cur = loadSources().sources || []; } catch {}
    // as many phones as the operator kept (Sources / + Another phone); CAM_COUNT (default 4) for a fresh setup
    const kept = cur.map((s) => s.input).filter((i) => i >= 1 && i <= MAX);
    const n = kept.length ? Math.max(...kept) : Number(process.env.CAM_COUNT || 4);
    const next = [];
    for (let i = 1; i <= Math.min(MAX, n); i++) {
      const was = cur.find((s) => s.input === i);
      const label = isDefaultName(was?.label) ? defaultName(i) : was.label;   // keep names the operator gave
      next.push({ input: i, label, type: 'iphone', previewUrl: `/hls/live/${show.pid}_cam${i}/index.m3u8` });
    }
    const a = JSON.stringify(cur), b = JSON.stringify(next);
    if (a !== b) saveSources({ sources: next });
  };
  const start = () => {
    mixer = spawn(PY, [path.join(__dirname, 'phones', 'mixer.py')], { stdio: ['pipe', 'pipe', 'inherit'] });
    mixer.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.type === 'ready') { st.connected = true; st.encoder = m.encoder; backoff = 1000; console.log(`[phones] mixer ready (${m.encoder})`); configure(); if (st.output !== 'off' && show) toMixer({ type: 'output', url: outUrl() }); if (wantDisplay) toMixer({ type: 'bus', url: BUS_URL }); }
        else if (m.type === 'cam') st.cams[m.input] = m.online;
        else if (m.type === 'output') { st.output = m.state; if (m.error) console.log('[phones]', m.error); }
        else if (m.type === 'take') st.inTransition = false;
        else if (m.type === 'ftb') { st.ftb = m.on; st.ftbInTransition = false; }
        else if (m.type === 'log') console.log('[phones]', m.message);
        else if (m.type === 'fatal') console.error('[phones] mixer failed:', m.message);
        onChange();
      }
    });
    mixer.on('exit', (code) => {
      console.error(`[phones] mixer stopped (${code}), restarting`);
      st.connected = false; st.cams = {}; mixer = null; onChange();
      setTimeout(start, backoff); backoff = Math.min(backoff * 2, 30000);
    });
  };
  const outUrl = () => `${RTMP}/live/${show.pid}?key=${encodeURIComponent(show.key)}`;

  // Hybrid: show the mix full screen on the display that's cabled into an ATEM input
  // (macOS: Settings → Displays → that screen "Extended"). The mixer sends a low-delay picture over local
  // UDP and ffplay shows it borderless over the whole screen. BUS_DISPLAY picks the screen by name or
  // number; by default a screen called ATEM, else the last one that isn't the main screen.
  const BUS_URL = 'udp://127.0.0.1:5600';
  let player = null, wantDisplay = false;
  const screens = () => {
    if (process.platform !== 'darwin') return [];
    try {
      const js = 'ObjC.import("AppKit");const s=$.NSScreen.screens;const o=[];for(let i=0;i<s.count;i++){const c=s.objectAtIndex(i);const f=c.frame;o.push({name:ObjC.unwrap(c.localizedName),x:f.origin.x,y:f.origin.y,w:f.size.width,h:f.size.height})};JSON.stringify(o)';
      return JSON.parse(require('child_process').execFileSync('osascript', ['-l', 'JavaScript', '-e', js], { timeout: 5000 }).toString());
    } catch (e) { console.error('[phones] screens:', e.message); return []; }
  };
  const pickScreen = () => {
    const all = screens();
    if (all.length < 2) return null;
    const want = process.env.BUS_DISPLAY || '';
    const main = all[0];
    let s = /^\d+$/.test(want) ? all[Number(want)] : want ? all.find((x) => x.name.toLowerCase().includes(want.toLowerCase())) : null;
    s = s || all.find((x, i) => i > 0 && /atem|blackmagic/i.test(x.name)) || all[all.length - 1];
    // macOS measures from the bottom-left of the main screen; the player wants top-left
    return { ...s, top: Math.round(main.h - (s.y + s.h)), left: Math.round(s.x) };
  };
  const startPlayer = () => {
    if (!wantDisplay || player) return;
    const scr = pickScreen();
    if (!scr) { st.display = 'no-screen'; console.error('[phones] display: no second screen (plug the ATEM into this Mac, Settings → Displays → Extended)'); onChange(); setTimeout(startPlayer, 10000); return; }
    const FFPLAY = process.env.FFPLAY || (fs.existsSync('/opt/homebrew/bin/ffplay') ? '/opt/homebrew/bin/ffplay' : 'ffplay');
    player = spawn(FFPLAY, ['-hide_banner', '-loglevel', 'error', '-fflags', 'nobuffer', '-flags', 'low_delay', '-framedrop', '-an',
      '-noborder', '-alwaysontop', '-left', String(scr.left), '-top', String(scr.top), '-x', String(Math.round(scr.w)), '-y', String(Math.round(scr.h)),
      '-window_title', 'Bazzy Black Phones', `${BUS_URL}?fifo_size=1000000&overrun_nonfatal=1`], { stdio: ['ignore', 'ignore', 'inherit'] });
    st.display = `on ${scr.name}`;
    console.log(`[phones] display: full screen on "${scr.name}"`);
    onChange();
    player.on('exit', () => { player = null; if (wantDisplay) setTimeout(startPlayer, 2000); else { st.display = 'off'; onChange(); } });
  };
  const setDisplay = (on) => {
    wantDisplay = on;
    toMixer({ type: 'bus', url: on ? BUS_URL : null });
    if (on) startPlayer();
    else if (player) player.kill();
    st.display = on ? st.display || 'starting' : 'off';
  };
  setImmediate(() => { syncSources(); start(); });   // after the rest of this file has loaded

  return {
    kind: 'phones',
    snapshot() {
      return {
        ...st,
        model: show ? `Phones · ${show.title}` : 'Phones · pick a show',
        streaming: st.output === 'live' ? 4 : st.output === 'connecting' ? 2 : 1,
        recording: null,
        show: show ? { id: show.id, title: show.title, pid: show.pid } : null,   // never the key
        inputs: {},
      };
    },
    async exec(cmd) {
      const style = st.transitionStyle === 1 ? 'dip' : 'mix';
      switch (cmd.type) {
        case 'show': {
          if (st.output !== 'off') throw new Error('Stop the stream before switching shows');
          const s = cmd.show || {};
          if (!s.pid || !s.key) throw new Error('No show');
          show = { id: s.id, title: s.title, pid: s.pid, key: s.key };
          fs.writeFileSync(SHOW_FILE, JSON.stringify(show), { mode: 0o600 });
          syncSources(); configure(); break;
        }
        case 'preview': st.preview = cmd.input; break;
        case 'program': st.program = cmd.input; toMixer({ type: 'take', input: cmd.input, style: 'cut' }); break;
        case 'cut': [st.program, st.preview] = [st.preview, st.program]; toMixer({ type: 'take', input: st.program, style: 'cut' }); break;
        case 'auto':
          [st.program, st.preview] = [st.preview, st.program];
          st.inTransition = true; toMixer({ type: 'take', input: st.program, style, ms: 1000 }); break;
        case 'ftb': st.ftbInTransition = true; toMixer({ type: 'ftb', on: !st.ftb, ms: 1000 }); break;
        case 'style': st.transitionStyle = cmd.style === 1 ? 1 : 0; break;   // phones do MIX and DIP
        case 'audio': st.audio = Math.max(0, Math.min(MAX, Number(cmd.input) || 0)); toMixer({ type: 'audio', input: st.audio }); break;
        case 'stream':
          if (cmd.on && !show) throw new Error('Pick the show to stream first');
          st.output = cmd.on ? 'connecting' : 'off';
          toMixer({ type: 'output', url: cmd.on ? outUrl() : null }); break;
        case 'record': throw new Error('Phones: every show is recorded on Bazzy Live automatically');
        case 'display': setDisplay(!!cmd.on); break;   // hybrid: the mix on the screen cabled into the ATEM
        case 'names': nameBase = Math.max(0, Math.min(60, Number(cmd.base) || 0)); syncSources(); break;
        default: throw new Error('unknown command ' + cmd.type);
      }
      onChange();
    },
    sourcesChanged() { syncSources(); configure(); },
  };
}

// ---------- local page (LAN fallback) ----------

const app = express();
app.use(express.json());
if (LOCAL_UI) {
  app.use(express.static(path.join(__dirname, 'public')));
  app.get('/api/sources', (_req, res) => res.json(loadSources()));
  app.put('/api/sources', (req, res) => {
    if (!Array.isArray(req.body?.sources)) return res.status(400).json({ error: 'sources[] required' });
    saveSources(req.body);
    res.json({ ok: true });
  });
}
app.get('/health', (_req, res) => { const s = switcher.snapshot(); res.json({ ok: true, station: STATION_NAME, mode: MODE, uplink: uplinkUp, atem: s.connected, ...(MODE === 'phones' ? { show: s.show?.title || null, cams: s.cams, output: s.output } : {}) }); });

const server = http.createServer(app);
const wss = LOCAL_UI ? new WebSocketServer({ server, path: '/ws' }) : null;

function broadcast(msg) {
  const data = JSON.stringify(msg);
  if (wss) for (const c of wss.clients) if (c.readyState === 1) c.send(data);
  if (uplink && uplink.readyState === WebSocket.OPEN) uplink.send(data);
}

let pending = null;
const pushState = () => { // coalesce bursts of ATEM state updates
  if (pending) return;
  pending = setTimeout(() => { pending = null; broadcast({ type: 'state', data: { ...switcher.snapshot(), multiview: mvState } }); }, 15);
};

const baseSwitcher = MODE === 'phones' ? phonesSwitcher(pushState) : ATEM_IP ? realSwitcher(pushState) : mockSwitcher(pushState);
const switcher = PHONES_BUS_INPUT ? hybridSwitcher(baseSwitcher, pushState) : baseSwitcher;

// Hybrid: cameras on the ATEM plus band phones through one ATEM input (PHONES_BUS_INPUT).
//  · Phone in preview while the phones input is off air: the phones mixer shows that phone now, ATEM preview = that input.
//  · Phone in preview while the phones input is ON air: it waits; CUT / AUTO then switch phone to phone inside the mixer.
//  · Camera ⇄ phone cuts and transitions are the ATEM's own.
function hybridSwitcher(base, onChange) {
  const BUS = PHONES_BUS_INPUT;
  let ph = { state: {}, sources: [] }, link = null, linked = false, pending = null;
  const CUT = PHONES_SERVER_CUT;
  let srv = 0;   // server cut: the phone on the stream, 0 = the ATEM
  // Server cut: the ATEM streams into the mixer (live/<show>_cam<CUT>, the show's own key). It can only be
  // changed while the ATEM isn't streaming. The show and key come from the phones bridge's file on this Mac.
  let keySet = '';
  const syncKey = () => {
    if (!CUT) return Promise.resolve();
    let sh = null;
    try { sh = JSON.parse(fs.readFileSync(path.join(path.dirname(SOURCES_FILE), 'phones-show.json'), 'utf8')); } catch {}
    if (!sh?.pid || !sh?.key) return Promise.resolve();
    const want = `${sh.pid}_cam${CUT}?key=${sh.key}`;
    if (want === keySet) return Promise.resolve();
    const b = base.snapshot();
    if (!b.connected || b.streaming == null) { setTimeout(syncKey, 3000); return Promise.resolve(); }   // ATEM not talking yet
    const live = [2, 4].includes(b.streaming);
    if (live) { console.log('[hybrid] server cut: stop the stream to move the ATEM to this show'); return Promise.resolve(); }
    return base.exec({ type: 'streamkey', key: want })
      .then(() => { keySet = want; console.log(`[hybrid] server cut: the ATEM streams to ${sh.title || sh.pid}`); })
      .catch((e) => console.error('[hybrid] stream key:', e.message || e));
  };
  const tell = (m) => { if (link && link.readyState === WebSocket.OPEN) link.send(JSON.stringify(m)); };
  const connect = () => {
    const ws = new WebSocket(PHONES_LOCAL_WS);
    link = ws;
    ws.on('open', () => {
      linked = true;
      if (CUT) {   // the mixer starts on the ATEM, with the ATEM's (the board's) sound for the whole show
        console.log(`[hybrid] phones linked: server cut, the ATEM is the mixer's camera ${CUT}`);
        srv = 0; tell({ type: 'display', on: false }); tell({ type: 'program', input: CUT }); tell({ type: 'audio', input: CUT });
        // the mixer (re)started while the ATEM is on air: the show is the mixer's output, so put it back on
        if ([2, 4].includes(base.snapshot().streaming)) tell({ type: 'stream', on: true });
        syncKey();
      } else {
        console.log(`[hybrid] phones linked: input ${BUS} shows the phones`);
        tell({ type: 'display', on: true });
      }
      onChange();
    });
    ws.on('message', (raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'state') { ph.state = m.data || {}; onChange(); }
      else if (m.type === 'sources') { ph.sources = m.data?.sources || []; broadcast({ type: 'sources', data: publicSources() }); }
    });
    ws.on('close', () => { if (linked) console.log('[hybrid] phones bridge gone, retrying'); linked = false; onChange(); setTimeout(connect, 3000); });
    ws.on('error', () => {});
  };
  setImmediate(connect);
  mergeSources = (b) => ({
    ...b,
    sources: [   // cameras before the phones input, then the phones, then the rest (media, bars…)
      ...b.sources.filter((x) => x.input < BUS),
      // on the ATEM tab the phones count on from the cameras (iPhone 5, 6…), with their PHONES-tab name below
      ...ph.sources.map((p) => {
        const name = p.label || `Phone ${p.input}`;
        const plain = /^(i?Phone|Input) \d+$/.test(name);
        return { input: BUS, phone: p.input, type: 'iphone', label: plain ? `iPhone ${BUS - 1 + p.input}` : name, sub: name, previewUrl: p.previewUrl || '' };
      }),
      ...b.sources.filter((x) => x.input > BUS),
    ],
  });
  if (CUT) {
    // The show is the mixer's output: whenever the ATEM is on air and the mixer isn't sending (it restarted,
    // or the ATEM bridge came up first), turn the mixer's output back on
    setInterval(() => {
      if (linked && [2, 4].includes(base.snapshot().streaming) && (ph.state.output || 'off') === 'off') {
        console.log('[hybrid] server cut: ATEM on air, mixer output off: turning it on'); tell({ type: 'stream', on: true });
      }
    }, 3000);
    return serverCut();
  }
  return {
    ...base,
    snapshot() {
      return {
        ...base.snapshot(),
        hybrid: {
          input: BUS, linked, live: ph.state.program ?? null, next: pending, cams: ph.state.cams || {},
          show: ph.state.show?.title || null, showId: ph.state.show?.id || null, display: ph.state.display || null,
        },
      };
    },
    async exec(cmd) {
      const s = base.snapshot();
      const onAir = s.program === BUS;
      const phone = cmd.input === BUS ? Number(cmd.phone) || 0 : 0;
      switch (cmd.type) {
        case 'preview':
          if (phone) {
            if (onAir && phone !== ph.state.program) pending = phone;
            else { pending = null; tell({ type: 'program', input: phone }); }
            return base.exec({ type: 'preview', input: BUS });
          }
          pending = null;
          return base.exec(cmd);
        case 'program':
          pending = null;
          if (phone) { tell({ type: 'program', input: phone }); if (!onAir) return base.exec({ type: 'program', input: BUS }); onChange(); return; }
          return base.exec(cmd);
        case 'cut':
        case 'auto':
          if (onAir && s.preview === BUS && pending) {   // phone to phone, inside the phones mixer
            const to = pending; pending = null;
            if (cmd.type === 'cut') tell({ type: 'program', input: to });
            else { tell({ type: 'preview', input: to }); tell({ type: 'auto' }); }
            onChange();
            return;
          }
          return base.exec(cmd);
        case 'show':   // the show picker on the ATEM tab: the phones bridge mixes that show (QR codes follow)
          tell(cmd); onChange();
          return;
        case 'style':
          tell({ type: 'style', style: cmd.style === 1 ? 1 : 0 });
          return base.exec(cmd);
        default:
          return base.exec(cmd);
      }
    },
  };

  // Server cut: iPhone buttons switch the stream to that phone inside the phones mixer; camera buttons and
  // CUT / AUTO back from a phone put the ATEM's picture back on. FTB and ON AIR act on the mixer's output.
  function serverCut() {
    const pvwOf = () => base.snapshot().preview;
    return {
      ...base,
      snapshot() {
        const b = base.snapshot();
        return {
          ...b,
          program: srv ? BUS : b.program,
          preview: pending ? BUS : b.preview,
          ftb: !!ph.state.ftb, ftbInTransition: !!ph.state.ftbInTransition,
          inTransition: !!(b.inTransition || ph.state.inTransition),
          hybrid: {
            input: BUS, linked, live: srv || null, next: pending, cams: ph.state.cams || {}, serverCut: true,
            output: ph.state.output || 'off', atemIn: !!ph.state.cams?.[String(CUT)],
            show: ph.state.show?.title || null, showId: ph.state.show?.id || null, display: null,
          },
        };
      },
      async exec(cmd) {
        // input 5 itself has nothing cabled in this mode: a bare "input 5" means a phone (the first one that's on)
        const firstOn = () => Number(Object.keys(ph.state.cams || {}).find((k) => ph.state.cams[k] && Number(k) !== CUT)) || 0;
        const phone = cmd.input === BUS ? Number(cmd.phone) || pending || srv || firstOn() : 0;
        if (cmd.input === BUS && !phone && ['preview', 'program'].includes(cmd.type)) throw new Error('No phone is on yet');
        switch (cmd.type) {
          case 'preview':
            if (phone) { pending = phone; onChange(); return; }
            pending = null; return base.exec(cmd);
          case 'program':
            pending = null;
            if (phone) { srv = phone; tell({ type: 'program', input: phone }); onChange(); return; }
            await base.exec(cmd);
            if (srv) { srv = 0; tell({ type: 'program', input: CUT }); }
            onChange(); return;
          case 'cut':
          case 'auto': {
            const to = pending ? pending : srv ? CUT : 0;
            if (!to) return base.exec(cmd);                 // camera to camera: the ATEM's own
            // back to the camera in preview (not the phones' input: nothing is cabled into it in this mode)
            if (to === CUT && pvwOf() !== BUS) await base.exec({ type: 'program', input: pvwOf() });
            srv = to === CUT ? 0 : to; pending = null;
            if (cmd.type === 'cut') tell({ type: 'program', input: to });
            else { tell({ type: 'preview', input: to }); tell({ type: 'auto' }); }
            onChange(); return;
          }
          case 'ftb': tell({ type: 'ftb' }); return;
          case 'stream':
            if (cmd.on) { await syncKey(); tell({ type: 'stream', on: true }); await base.exec(cmd); }
            else { tell({ type: 'stream', on: false }); await base.exec(cmd); }
            onChange(); return;
          case 'show':
            tell(cmd); setTimeout(syncKey, 1500); onChange(); return;
          case 'style':
            tell({ type: 'style', style: cmd.style === 1 ? 1 : 0 });
            return base.exec(cmd);
          default:
            return base.exec(cmd);
        }
      },
    };
  }
}

async function run(cmd, reply) {
  try {
    if (cmd.type === 'sources') {
      if (!Array.isArray(cmd.data?.sources)) throw new Error('sources[] required');
      saveSources(cmd.data);
      switcher.sourcesChanged?.();
      return;
    }
    if (cmd.by && ['stream', 'record', 'ftb'].includes(cmd.type)) console.log(`[cmd] ${cmd.type}${cmd.on === undefined ? '' : cmd.on ? ' on' : ' off'} by ${cmd.by}`);
    await switcher.exec(cmd);
  } catch (e) {
    reply({ type: 'error', message: String(e.message || e) });
  }
}

if (wss) {
  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'state', data: switcher.snapshot() }));
    ws.send(JSON.stringify({ type: 'sources', data: publicSources() }));
    ws.on('message', (raw) => {
      let cmd;
      try { cmd = JSON.parse(raw); } catch { return; }
      run(cmd, (m) => ws.send(JSON.stringify(m)));
    });
  });
}

// ---------- multiview on the iPad ----------
// The ATEM's USB-C webcam output (ATEM Software Control → Output → set to Multiview) is a camera to this Mac.
// ffmpeg grabs it and the bridge sends small JPEG frames (~5 a second, a quarter second behind) to the
// switcher pages, so the cameras' pictures are on the iPad, not only on the ATEM's monitor.
const MV = MODE === 'atem' ? (process.env.MULTIVIEW || 'auto') : 'off';
const MV_FPS = Math.max(1, Math.min(10, Number(process.env.MULTIVIEW_FPS || 5)));
let mvState = MV === 'off' ? 'off' : 'starting';
function startMultiview() {
  if (MV === 'off' || process.platform !== 'darwin') { mvState = MV === 'off' ? 'off' : 'not on a Mac'; return; }
  const { spawn, execFile } = require('child_process');
  const FF = process.env.FFMPEG || (fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg');
  const findDevice = (cb) => {
    if (MV !== 'auto') return cb(MV);
    // ffmpeg lists the cameras on stderr: "[AVFoundation …] [0] Blackmagic Design"
    execFile(FF, ['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', ''], (_e, _o, err) => {
      const video = String(err).split(/audio devices/i)[0];
      const m = video.split('\n').map((l) => l.match(/\[(\d+)\] (.+)$/)).filter(Boolean)
        .find((x) => /blackmagic|atem/i.test(x[2]));
      cb(m ? m[2].trim() : null);
    });
  };
  const RATES = ['30', '29.97', '25', '60', '59.94', '50', '24', '23.976'];
  let rateIdx = 0;
  const run = () => findDevice((dev) => {
    if (!dev) { if (mvState !== 'no-device') console.log('[multiview] no ATEM webcam found (USB-C from the ATEM to this Mac?); checking again in 30 s'); mvState = 'no-device'; pushState(); return setTimeout(run, 30000); }
    // the webcam runs at the ATEM's video standard; try the usual rates until one is accepted
    const rate = RATES[rateIdx % RATES.length];
    const ff = spawn(FF, ['-hide_banner', '-loglevel', 'error', '-f', 'avfoundation', '-framerate', rate,
      '-i', `${dev}:none`, '-vf', `fps=${MV_FPS},scale=960:-2`, '-q:v', '7', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'],
      { stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = Buffer.alloc(0), errText = '';
    mvState = `on ${dev}`; console.log(`[multiview] showing "${dev}" on the switcher`); pushState();
    ff.stdout.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {   // one JPEG = FFD8 … FFD9
        const a = buf.indexOf(Buffer.from([0xff, 0xd8])); if (a < 0) { buf = Buffer.alloc(0); break; }
        const z = buf.indexOf(Buffer.from([0xff, 0xd9]), a + 2); if (z < 0) { buf = buf.subarray(a); break; }
        const jpg = buf.subarray(a, z + 2); buf = buf.subarray(z + 2);
        if (jpg.length < 400000) broadcast({ type: 'mv', jpg: jpg.toString('base64') });
      }
    });
    ff.stderr.on('data', (d) => { errText = (errText + d).slice(-400); });
    ff.on('exit', () => {
      if (/not authorized|permission|denied/i.test(errText)) { mvState = 'needs-camera-permission'; console.error('[multiview] macOS blocked the camera: System Settings → Privacy & Security → Camera → allow node/ffmpeg (or Terminal)'); }
      else if (/framerate|frame rate/i.test(errText)) { rateIdx += 1; mvState = 'restarting'; pushState(); return setTimeout(run, 300); }
      else { mvState = 'restarting'; if (errText) console.error('[multiview]', errText.trim().split('\n').pop()); }
      pushState(); setTimeout(run, 5000);
    });
  });
  run();
}
setImmediate(startMultiview);

// ---------- uplink to Bazzy (live.bazzy.tv/switcher) ----------

let uplink = null, uplinkUp = false, backoff = 1000;
function connectUplink() {
  if (!UPLINK) return;
  if (!STATION_KEY) { console.error('[bazzy] SWITCHER_STATION_KEY is empty: not connecting to Bazzy'); return; }
  const ws = new WebSocket(UPLINK, { handshakeTimeout: 10000 });
  uplink = ws;
  let ping;
  ws.on('open', () => {
    uplinkUp = true; backoff = 1000;
    console.log(`[bazzy] connected as "${STATION_NAME}"`);
    ws.send(JSON.stringify({ type: 'hello', key: STATION_KEY, name: STATION_NAME, label: STATION_LABEL, kind: MODE }));
    ws.send(JSON.stringify({ type: 'sources', data: publicSources() }));
    ws.send(JSON.stringify({ type: 'state', data: switcher.snapshot() }));
    ping = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send('{"type":"ping"}'), 10000);
  });
  ws.on('message', (raw) => {
    let cmd;
    try { cmd = JSON.parse(raw); } catch { return; }
    run(cmd, (m) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m)));
  });
  ws.on('close', (code, reason) => {
    clearInterval(ping);
    if (uplinkUp || code !== 1006) console.log(`[bazzy] disconnected (${code}${reason?.length ? ' ' + reason : ''}), retrying`);
    if (code === 4401) console.error('[bazzy] the station key was refused: check SWITCHER_STATION_KEY matches the API .env');
    uplinkUp = false;
    setTimeout(connectUplink, backoff);
    backoff = Math.min(backoff * 2, 30000);
  });
  ws.on('error', () => {}); // 'close' follows and retries
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Bazzy Black bridge "${STATION_NAME}" (${MODE === 'phones' ? 'PHONES mixer' : ATEM_IP ? 'ATEM ' + ATEM_IP : 'MOCK mode'})`);
  if (LOCAL_UI) console.log(`  LAN page: http://0.0.0.0:${PORT}`);
  console.log(`  Bazzy: ${UPLINK || 'off (set BAZZY_SWITCHER_URL)'}`);
  connectUplink();
});
