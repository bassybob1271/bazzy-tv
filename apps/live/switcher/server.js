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

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');
const { Atem } = require('atem-connection');

const PORT = Number(process.env.PORT || 8080);
const ATEM_IP = process.env.ATEM_IP || '';
const ME = 0; // mix effect bus 1
const SOURCES_FILE = process.env.SOURCES_FILE || path.join(__dirname, 'sources.json');
const UPLINK = process.env.BAZZY_SWITCHER_URL || '';
const STATION_KEY = process.env.SWITCHER_STATION_KEY || '';
const STATION_NAME = (process.env.STATION_NAME || os.hostname().split('.')[0]).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'studio';
const STATION_LABEL = process.env.STATION_LABEL || STATION_NAME;
const LOCAL_UI = (process.env.LOCAL_UI || 'on') !== 'off';

if (!fs.existsSync(SOURCES_FILE)) {
  fs.mkdirSync(path.dirname(SOURCES_FILE), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'sources.example.json'), SOURCES_FILE);
}
const loadSources = () => JSON.parse(fs.readFileSync(SOURCES_FILE, 'utf8'));
function saveSources(data) {
  fs.writeFileSync(SOURCES_FILE, JSON.stringify(data, null, 2));
  broadcast({ type: 'sources', data });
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
        case 'record': return cmd.on ? atem.startRecording() : atem.stopRecording();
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
    snapshot: () => ({ ...st }),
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
        default: throw new Error('unknown command ' + cmd.type);
      }
      onChange();
    },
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
app.get('/health', (_req, res) => res.json({ ok: true, station: STATION_NAME, uplink: uplinkUp, atem: switcher.snapshot().connected }));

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
  pending = setTimeout(() => { pending = null; broadcast({ type: 'state', data: switcher.snapshot() }); }, 15);
};

const switcher = ATEM_IP ? realSwitcher(pushState) : mockSwitcher(pushState);

async function run(cmd, reply) {
  try {
    if (cmd.type === 'sources') {
      if (!Array.isArray(cmd.data?.sources)) throw new Error('sources[] required');
      saveSources(cmd.data);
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
    ws.send(JSON.stringify({ type: 'sources', data: loadSources() }));
    ws.on('message', (raw) => {
      let cmd;
      try { cmd = JSON.parse(raw); } catch { return; }
      run(cmd, (m) => ws.send(JSON.stringify(m)));
    });
  });
}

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
    ws.send(JSON.stringify({ type: 'hello', key: STATION_KEY, name: STATION_NAME, label: STATION_LABEL }));
    ws.send(JSON.stringify({ type: 'sources', data: loadSources() }));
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
  console.log(`Bazzy Black bridge "${STATION_NAME}" (${ATEM_IP ? 'ATEM ' + ATEM_IP : 'MOCK mode'})`);
  if (LOCAL_UI) console.log(`  LAN page: http://0.0.0.0:${PORT}`);
  console.log(`  Bazzy: ${UPLINK || 'off (set BAZZY_SWITCHER_URL)'}`);
  connectUplink();
});
