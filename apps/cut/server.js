#!/usr/bin/env node
// Bazzy Cut: non-destructive editor for long show recordings.
//
// The original file is never written to. An edit is a list of cuts saved next to it as
// "<file>.bazzycut.json"; exports are new files in an "Edits" folder beside the original.
// Bazzy marks likely junk (black picture, frozen picture, silence) so long continuous shoots
// can be trimmed in minutes. No dependencies: Node's http module plus ffmpeg / ffprobe.

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');

const HOME = process.env.HOME;
const PORT = Number(process.env.CUT_PORT || 8090);
const HOST = process.env.CUT_HOST || '127.0.0.1';   // this Mac only, unless set (e.g. 0.0.0.0 for the LAN)
const FFMPEG = process.env.FFMPEG || (fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg');
const FFPROBE = process.env.FFPROBE || (fs.existsSync('/opt/homebrew/bin/ffprobe') ? '/opt/homebrew/bin/ffprobe' : 'ffprobe');
// Folders searched for recordings, separated by ":" (the NAS show folders by default)
const LIBRARY = (process.env.CUT_LIBRARY || '/Volumes/Greenhouse (Not LFTG)/Bazzy Live').split(':').filter(Boolean);
const CACHE = process.env.CUT_CACHE || path.join(HOME, 'Bazzy TV', 'cut-cache');   // thumbnails, waveforms, marks
const THUMB_EVERY = 10;          // seconds between timeline pictures
const PEAKS_PER_SEC = 2;         // waveform resolution
const VIDEO_EXT = /\.(mp4|mov|m4v|mkv|ts)$/i;

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ── Library ─────────────────────────────────────────────────────────────────────────────────────
// Recordings are addressed by an id (hash of the path) so paths never travel in URLs.
const known = new Map();   // id → absolute path

async function walk(dir, depth, out) {
  let ents;
  try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (e.name.startsWith('.') || e.name.startsWith('#')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth < 4) await walk(p, depth + 1, out); }
    else if (VIDEO_EXT.test(e.name) && !e.name.endsWith('.part')) out.push(p);
  }
}

const idOf = (p) => crypto.createHash('sha1').update(p).digest('hex').slice(0, 16);

async function library() {
  const files = [];
  for (const root of LIBRARY) await walk(root, 0, files);
  const items = [];
  for (const p of files) {
    let st; try { st = await fsp.stat(p); } catch { continue; }
    if (st.size < 1e6) continue;
    const id = idOf(p);
    known.set(id, p);
    const root = LIBRARY.find((r) => p.startsWith(r)) || '';
    const job = analyses.get(id);
    items.push({
      id, name: path.basename(p), folder: path.dirname(p).slice(root.length).replace(/^\//, ''),
      isEdit: path.basename(path.dirname(p)) === 'Edits',
      size: st.size, modified: st.mtimeMs, hasEdit: fs.existsSync(p + '.bazzycut.json'),
      analyzed: fs.existsSync(path.join(cacheDir(p, st), 'marks.json')),
      analyzing: job && !job.done ? job.progress : null,
    });
  }
  items.sort((a, b) => b.modified - a.modified);
  return items;
}

async function fileFor(id) {
  if (!known.has(id)) await library();
  const p = known.get(id);
  if (!p) throw Object.assign(new Error('Recording not found'), { status: 404 });
  return p;
}

// Cache folder per file version (path + size + date), so a replaced file is analyzed again
const cacheDir = (p, st) => path.join(CACHE, crypto.createHash('sha1').update(`${p}|${st.size}|${st.mtimeMs}`).digest('hex').slice(0, 20));

function probe(p) {
  return new Promise((resolve, reject) => {
    const pr = spawn(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height,r_frame_rate',
      '-of', 'json', p]);
    let out = '';
    pr.stdout.on('data', (d) => (out += d));
    pr.on('close', (code) => {
      if (code) return reject(new Error('Not a video ffprobe can read'));
      const j = JSON.parse(out);
      const v = (j.streams || []).find((s) => s.codec_type === 'video') || {};
      const [fn, fd] = String(v.r_frame_rate || '30/1').split('/').map(Number);
      resolve({
        duration: Number(j.format?.duration || 0), width: v.width, height: v.height, fps: fd ? fn / fd : 30,
        hasAudio: (j.streams || []).some((s) => s.codec_type === 'audio'),
      });
    });
  });
}

// ── Analysis: one ffmpeg pass makes the timeline pictures, the waveform and the junk marks ─────────
const analyses = new Map();   // id → { progress 0..1, done, error }

async function analyze(id) {
  const cur = analyses.get(id);
  if (cur && !cur.done) return cur;
  const p = await fileFor(id);
  const st = await fsp.stat(p);
  const dir = cacheDir(p, st);
  if (fs.existsSync(path.join(dir, 'marks.json'))) return { progress: 1, done: true };
  const info = await probe(p);
  await fsp.mkdir(path.join(dir, 'thumbs'), { recursive: true });
  const job = { progress: 0, done: false, error: null };
  analyses.set(id, job);
  log(`analyze ${path.basename(p)} (${Math.round(info.duration / 60)} min)`);

  // Pictures: 1 per second, small, for black / frozen detection; every 10 s one is kept as a thumbnail.
  // Sound: silence detection, and 8 kHz mono samples (to stdout) for the waveform peaks.
  const vf = `[0:v]fps=1,scale=192:108,split=2[d][t];` +
    `[d]blackdetect=d=3:pic_th=0.97:pix_th=0.08,freezedetect=n=0.002:d=20,nullsink;` +
    `[t]select='not(mod(n\\,${THUMB_EVERY}))',setpts=N/TB[th]`;
  // Only key pictures are decoded (one every ~2 s): hundreds of times faster than every frame, and plenty
  // to spot black or frozen stretches and to make the timeline pictures.
  const args = ['-hide_banner', '-nostdin', '-skip_frame', 'nokey', '-hwaccel', 'videotoolbox',
    '-reinit_filter', '0',   // joined recordings change format where runs meet; keep one picture count throughout
    '-i', p, '-filter_complex',
    vf + (info.hasAudio ? `;[0:a]aformat=channel_layouts=mono,silencedetect=n=-45dB:d=8,aresample=8000[a]` : ''),
    '-map', '[th]', '-fps_mode', 'passthrough', '-q:v', '6', path.join(dir, 'thumbs', '%05d.jpg')];
  if (info.hasAudio) args.push('-map', '[a]', '-f', 's16le', '-acodec', 'pcm_s16le', 'pipe:1');
  args.push('-progress', 'pipe:2', '-stats_period', '2');

  const marks = [];
  const peaks = [];
  const per = 8000 / PEAKS_PER_SEC;
  let acc = 0, n = 0, carry = null;
  const pr = spawn(FFMPEG, args);
  pr.stdout.on('data', (b) => {
    if (carry) { b = Buffer.concat([carry, b]); carry = null; }
    const whole = b.length - (b.length % 2);
    if (whole < b.length) carry = b.subarray(whole);
    for (let i = 0; i < whole; i += 2) {
      const v = Math.abs(b.readInt16LE(i));
      if (v > acc) acc = v;
      if (++n >= per) { peaks.push(Math.round((acc / 32768) * 255)); acc = 0; n = 0; }
    }
  });
  let err = '', open = {}, tail = [];
  pr.stderr.on('data', (d) => {
    err += d;
    let i;
    while ((i = err.indexOf('\n')) >= 0) {
      const line = err.slice(0, i); err = err.slice(i + 1);
      if (!/=|silence_|black_|freeze_|lavfi/.test(line)) { tail.push(line); if (tail.length > 3) tail.shift(); }
      let m;
      if ((m = line.match(/out_time_us=(\d+)/)) && info.duration) job.progress = Math.min(0.99, Number(m[1]) / 1e6 / info.duration);
      if ((m = line.match(/black_start:([\d.]+) black_end:([\d.]+)/))) marks.push({ start: +m[1], end: +m[2], reason: 'black' });
      if ((m = line.match(/freeze_start: ([\d.]+)/))) open.freeze = +m[1];
      if ((m = line.match(/freeze_end: ([\d.]+)/)) && open.freeze != null) { marks.push({ start: open.freeze, end: +m[1], reason: 'frozen' }); open.freeze = null; }
      if ((m = line.match(/silence_start: ([\d.]+)/))) open.silence = +m[1];
      if ((m = line.match(/silence_end: ([\d.]+)/)) && open.silence != null) { marks.push({ start: open.silence, end: +m[1], reason: 'silent' }); open.silence = null; }
    }
  });
  pr.on('close', async (code) => {
    try {
      if (code !== 0) throw new Error(`ffmpeg stopped (${code}): ${tail.join(' ').slice(0, 300)}`);
      // still open at the end of the file
      if (open.freeze != null) marks.push({ start: open.freeze, end: info.duration, reason: 'frozen' });
      if (open.silence != null) marks.push({ start: open.silence, end: info.duration, reason: 'silent' });
      await fsp.writeFile(path.join(dir, 'peaks.bin'), Buffer.from(peaks));
      const thumbs = (await fsp.readdir(path.join(dir, 'thumbs'))).filter((f) => f.endsWith('.jpg')).length;
      await fsp.writeFile(path.join(dir, 'marks.json'), JSON.stringify({ info, thumbs, thumbEvery: THUMB_EVERY,
        peaksPerSec: PEAKS_PER_SEC, suggestions: suggest(marks, info.duration), raw: marks }));
      job.progress = 1; job.done = true;
      log(`analyzed ${path.basename(p)}: ${marks.length} marks`);
      makeProxy(id).catch(() => {});
    } catch (e) {
      job.error = e.message; job.done = true;
      log(`analyze failed ${path.basename(p)}: ${e.message}`);
    }
  });
  return job;
}

// ── Preview copy: small and uniform (540p, a key frame every second) so every browser plays it and
// jumping around at 16x is quick. Only the editor plays it; exports always come from the original.
const proxies = new Map();   // id → { progress, done, error }
// kept beside the recording (on the NAS, where there's room), in a hidden .bazzycut folder
const previewOf = (p) => path.join(path.dirname(p), '.bazzycut', path.basename(p) + '.preview.mp4');
async function makeProxy(id) {
  const cur = proxies.get(id);
  if (cur) return cur;
  const p = await fileFor(id);
  const st = await fsp.stat(p);
  const out = previewOf(p);
  if (fs.existsSync(out)) return { progress: 1, done: true };
  await fsp.mkdir(path.dirname(out), { recursive: true });
  const info = await probe(p);
  const job = { progress: 0, done: false, error: null };
  proxies.set(id, job);
  log(`preview copy of ${path.basename(p)}`);
  const pr = spawn(FFMPEG, ['-hide_banner', '-nostdin', '-y', '-hwaccel', 'videotoolbox', '-reinit_filter', '0', '-i', p,
    '-map', '0:v:0', '-map', '0:a:0?', '-vf', 'scale=-2:540,fps=30', '-c:v', 'h264_videotoolbox', '-b:v', '1500k', '-profile:v', 'main',
    '-g', '30', '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-ar', '48000', '-movflags', '+faststart', '-f', 'mp4',
    '-progress', 'pipe:2', '-stats_period', '2', out + '.part']);
  let tail = '';
  pr.stderr.on('data', (d) => {
    tail = (tail + d).slice(-2000);
    const m = String(d).match(/out_time_us=(\d+)/g);
    if (m && info.duration) job.progress = Math.min(0.99, Number(m[m.length - 1].split('=')[1]) / 1e6 / info.duration);
  });
  pr.on('close', async (code) => {
    if (code === 0) { await fsp.rename(out + '.part', out); job.progress = 1; job.done = true; log(`preview copy ready: ${path.basename(p)}`); }
    else { job.error = tail.split('\n').filter((l) => l && !l.includes('=')).slice(-2).join(' ') || `ffmpeg ${code}`; job.done = true; log(`preview copy failed: ${job.error}`); }
  });
  return job;
}

// Junk to suggest cutting: black or frozen picture, or long silence. Overlapping marks are merged and
// short ones dropped; a real quiet moment (a pause between songs) is under a minute, so silence alone
// only counts from a minute up. Picture junk counts from 5 s.
function suggest(marks, duration) {
  const want = marks.filter((m) => (m.reason === 'silent' ? m.end - m.start >= 60 : m.end - m.start >= 5));
  want.sort((a, b) => a.start - b.start);
  const out = [];
  for (const m of want) {
    const last = out[out.length - 1];
    if (last && m.start <= last.end + 2) {
      last.end = Math.max(last.end, m.end);
      if (!last.reasons.includes(m.reason)) last.reasons.push(m.reason);
    } else out.push({ start: m.start, end: Math.min(m.end, duration), reasons: [m.reason] });
  }
  return out.map((s) => ({ start: +s.start.toFixed(2), end: +s.end.toFixed(2), reasons: s.reasons }));
}

// Wall-clock times: "<file>.clock.json" = [{offset, clock: "2026-12-19T20:41:36", length}] for a recording
// joined from timed pieces (the joined file itself has lost them); a file named by its start time works too
async function readClock(p) {
  try { return JSON.parse(await fsp.readFile(p + '.clock.json', 'utf8')); } catch {}
  const m = path.basename(p).match(/(\d{4}-\d\d-\d\d)_(\d\d)-(\d\d)-(\d\d)/);
  return m ? [{ offset: 0, clock: `${m[1]}T${m[2]}:${m[3]}:${m[4]}`, length: 1e9 }] : null;
}

// ── Edits (the keep / cut list), next to the recording ────────────────────────────────────────────
// Versions: "<file>.bazzycut.json" is the main one; others are "<file>.bazzycut-<slug>.json"
const slugOf = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const editPath = (p, v) => (slugOf(v) ? `${p}.bazzycut-${slugOf(v)}.json` : `${p}.bazzycut.json`);
async function readEdit(p, v) {
  try { return JSON.parse(await fsp.readFile(editPath(p, v), 'utf8')); } catch { return null; }
}
async function versionsOf(p) {
  const base = path.basename(p) + '.bazzycut';
  let names = [];
  try { names = (await fsp.readdir(path.dirname(p))).filter((f) => f.startsWith(base) && f.endsWith('.json')); } catch {}
  const out = [];
  for (const f of names) {
    const v = f === base + '.json' ? '' : f.slice(base.length + 1, -5);
    const e = await readEdit(p, v);
    if (e) out.push({ v, name: e.name || (v ? v : 'Main edit'), cuts: e.cuts.length, saved: e.saved, auto: e.auto || null });
  }
  return out.sort((a, b) => (a.v === '' ? -1 : b.v === '' ? 1 : String(b.saved).localeCompare(String(a.saved))));
}
function cleanCuts(cuts, duration) {
  const c = (Array.isArray(cuts) ? cuts : [])
    .map((x) => ({ start: Math.max(0, Number(x.start)), end: Math.min(duration, Number(x.end)), note: String(x.note || '').slice(0, 80) }))
    .filter((x) => Number.isFinite(x.start) && Number.isFinite(x.end) && x.end - x.start >= 0.1)
    .sort((a, b) => a.start - b.start);
  const out = [];
  for (const x of c) {
    const last = out[out.length - 1];
    if (last && x.start <= last.end) { last.end = Math.max(last.end, x.end); } else out.push(x);
  }
  return out;
}
const keepsOf = (cuts, duration) => {
  const k = []; let t = 0;
  for (const c of cuts) { if (c.start > t) k.push({ start: t, end: c.start }); t = Math.max(t, c.end); }
  if (duration > t) k.push({ start: t, end: duration });
  return k.filter((x) => x.end - x.start >= 0.1);
};

// ── Auto movie: the liveliest stretches of a range, in their real order, cut at natural pauses ─────
// Content over technical quality: a pixelated, shaky stretch with people talking and laughing beats a
// clean empty one, so only the junk marks (black, frozen, long silence) count against a stretch.
async function motionOf(p, st, marks) {
  const dir = cacheDir(p, st), f = path.join(dir, 'motion.bin');
  try { return new Uint8Array(await fsp.readFile(f)); } catch {}
  // timeline pictures (one per THUMB_EVERY s) at 32x18 grey; motion = how much each differs from the one before
  const raw = await new Promise((resolve, reject) => {
    const pr = spawn(FFMPEG, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', path.join(dir, 'thumbs', '%05d.jpg'),
      '-vf', 'scale=32:18,format=gray', '-f', 'rawvideo', 'pipe:1']);
    const bufs = []; pr.stdout.on('data', (d) => bufs.push(d));
    pr.on('close', (c) => (c === 0 ? resolve(Buffer.concat(bufs)) : reject(new Error('motion scan failed'))));
  });
  const n = Math.floor(raw.length / 576), m = new Uint8Array(n);
  for (let i = 1; i < n; i++) {
    let d = 0; for (let k = 0; k < 576; k++) d += Math.abs(raw[i * 576 + k] - raw[(i - 1) * 576 + k]);
    m[i] = Math.min(255, Math.round(d / 576 * 4));
  }
  await fsp.writeFile(f, Buffer.from(m));
  return m;
}

async function autoMovie(id, from, to, target, style = 'energy') {
  const p = await fileFor(id);
  const st = await fsp.stat(p), dir = cacheDir(p, st);
  let marks; try { marks = JSON.parse(await fsp.readFile(path.join(dir, 'marks.json'), 'utf8')); }
  catch { throw Object.assign(new Error('Bazzy is still looking through this recording'), { status: 409 }); }
  const dur = marks.info.duration;
  from = Math.max(0, Number(from) || 0); to = Math.min(dur, Number(to) || dur); target = Math.max(30, Number(target) || 900);
  if (to - from < 60) throw Object.assign(new Error('Pick a longer stretch'), { status: 400 });
  const peaks = new Uint8Array(await fsp.readFile(path.join(dir, 'peaks.bin')));
  const pps = marks.peaksPerSec, every = marks.thumbEvery;
  const motion = await motionOf(p, st, marks);
  const junk = marks.suggestions || [];
  const junkIn = (a, b) => junk.reduce((s, j) => s + Math.max(0, Math.min(b, j.end) - Math.max(a, j.start)), 0);

  // sound level per second, smoothed over 3 s
  const secs = Math.ceil(to - from), lvl = new Float32Array(secs);
  for (let i = 0; i < secs; i++) {
    let m = 0; const i0 = Math.floor((from + i) * pps);
    for (let k = i0; k < i0 + pps && k < peaks.length; k++) m = Math.max(m, peaks[k]);
    lvl[i] = m;
  }
  const sm = lvl.map((_, i) => { let s = 0, n = 0; for (let k = i - 1; k <= i + 1; k++) if (k >= 0 && k < secs) { s += lvl[k]; n++; } return s / n; });

  // stretches (energy: 8-25 s, otherwise 12-45 s), each ending at the quietest moment available (a breath, a pause)
  const [lo, hi] = style === 'energy' ? [8, 25] : [12, 45];
  const segs = [];
  for (let a = 0; a < secs - 5;) {
    let best = Math.min(secs, a + hi), bestV = Infinity;
    for (let t = a + lo; t <= Math.min(secs, a + hi); t++) { const v = t < secs ? sm[t] : -1; if (v < bestV) { bestV = v; best = t; } }
    segs.push({ a, b: best }); a = best;
  }
  segs.forEach((g, i) => (g.i = i));
  // score: talk / laughter (how much the sound moves), energy, movement in the picture; junk excluded
  for (const g of segs) {
    let s = 0, s2 = 0, n = g.b - g.a;
    for (let t = g.a; t < g.b; t++) { s += lvl[t]; s2 += lvl[t] * lvl[t]; }
    const mean = s / n, sd = Math.sqrt(Math.max(0, s2 / n - mean * mean));
    let mo = 0, mn = 0;
    for (let k = Math.floor((from + g.a) / every); k <= Math.floor((from + g.b) / every) && k < motion.length; k++) { mo += motion[k]; mn++; }
    g.sound = mean; g.lively = sd; g.move = mn ? mo / mn : 0;
    g.junk = junkIn(from + g.a, from + g.b) / n;
    let quiet = 0; for (let t = g.a; t < g.b; t++) if (lvl[t] < 25) quiet++;
    g.quiet = quiet / n;
  }
  // what each stretch is, from its sound and picture: singing / music holds a level (few gaps), talk comes
  // in bursts with gaps, a still shot barely moves
  const med = (k) => { const v = segs.map((g) => g[k]).sort((x, y) => x - y); return v[Math.floor(v.length / 2)] || 0; };
  const mSound = med('sound'), mMove = med('move');
  for (const g of segs) {
    g.kind = g.quiet < 0.12 && g.sound >= mSound ? 'sing' : g.quiet > 0.3 && g.sound > 20 ? 'talk' : 'other';
    g.still = g.move < Math.max(2, mMove * 0.25);
  }
  const rank = (key) => { const v = segs.map((g) => g[key]).sort((x, y) => x - y); return (x) => (v.length < 2 ? 0.5 : v.findIndex((y) => y >= x) / (v.length - 1)); };
  const rL = rank('lively'), rS = rank('sound'), rM = rank('move');
  for (const g of segs) {
    g.score = g.junk > 0.3 ? -1
      : style === 'energy' ? 0.4 * rS(g.sound) + 0.35 * rM(g.move) + 0.25 * rL(g.lively) + (g.kind === 'sing' ? 0.15 : 0)
      : 0.45 * rL(g.lively) + 0.3 * rS(g.sound) + 0.25 * rM(g.move);
  }
  // energy: talk kept short (8 s at most, and no more than 15% of the movie); still shots cut to a fifth
  if (style === 'energy') {
    for (const g of segs) {
      if (g.kind === 'talk' && g.b - g.a > 8) g.b = g.a + 8;
      if (g.still && g.kind !== 'sing') g.b = g.a + Math.max(3, Math.round((g.b - g.a) * 0.2));
    }
  }

  // best first until the length is reached, then back in real order
  const picked = []; let total = 0, talk = 0;
  const taken = new Set();
  for (const g of [...segs].filter((g) => g.score >= 0).sort((x, y) => y.score - x.score)) {
    const len = g.b - g.a;
    // energy: never two neighbouring bites, so every join is a real jump
    if (style === 'energy' && (taken.has(g.i - 1) || taken.has(g.i + 1))) continue;
    if (total + len > target + 5) continue;
    if (style === 'energy' && g.kind === 'talk' && talk + len > target * 0.15) continue;
    picked.push(g); taken.add(g.i); total += len; if (g.kind === 'talk') talk += len;
    if (total >= target - 5) break;
  }
  picked.sort((x, y) => x.a - y.a);
  const keeps = [];
  for (const g of picked) {
    const k = { start: from + g.a, end: from + g.b, kind: g.kind };
    const l = keeps[keeps.length - 1];
    if (l && k.start - l.end < 1) { l.end = k.end; l.kind = k.kind; } else keeps.push(k);
  }
  const cuts = []; let t = 0;
  for (const k of keeps) { if (k.start > t) cuts.push({ start: t, end: k.start }); t = k.end; }
  if (t < dur) cuts.push({ start: t, end: dur });
  const kinds = {}; for (const k of keeps) kinds[k.kind] = (kinds[k.kind] || 0) + Math.round(k.end - k.start);
  return { cuts, keeps, length: keeps.reduce((s, k) => s + k.end - k.start, 0), stretches: segs.length, picked: picked.length, kinds };
}

// ── Flow export: each part dissolves into the next; a singing part leaves with a reverb + delay tail
// that rings over the next part's start. Re-encoded (hardware). keeps: [{start, end, kind}]
async function flowExport(id, keeps, label) {
  const p = await fileFor(id);
  const outDir = path.join(path.dirname(p), 'Edits');
  await fsp.mkdir(outDir, { recursive: true });
  const base = path.basename(p).replace(VIDEO_EXT, '');
  let out = path.join(outDir, `${base} - ${label}.mp4`);
  for (let i = 2; fs.existsSync(out); i++) out = path.join(outDir, `${base} - ${label} (${i}).mp4`);
  const args = ['-hide_banner', '-nostdin', '-y'];
  const f = [];
  const T = keeps.map((k, i) => (i === keeps.length - 1 ? 0 : k.kind === 'sing' ? 1.5 : 0.35));   // overlap after each part
  keeps.forEach((k, i) => {
    const len = k.end - k.start, tail = T[i];
    args.push('-ss', k.start.toFixed(3), '-t', len.toFixed(3), '-i', p);
    f.push(`[${i}:v]fps=30,scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p,` +
      `tpad=stop_mode=clone:stop_duration=${tail},settb=AVTB,setpts=PTS-STARTPTS[v${i}]`);
    const A = `aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo`;
    if (k.kind === 'sing' && tail) {
      // the dry sound fades just before the cut; the last second rings on through echoes and a short reverb
      f.push(`[${i}:a]${A},asetpts=PTS-STARTPTS,asplit[d${i}][w${i}]`);
      f.push(`[d${i}]afade=t=out:st=${Math.max(0, len - 0.4).toFixed(3)}:d=0.4,apad=pad_dur=${tail}[dd${i}]`);
      f.push(`[w${i}]atrim=start=${Math.max(0, len - 1).toFixed(3)},asetpts=PTS-STARTPTS,apad=pad_dur=${tail},` +
        `aecho=0.8:0.7:220|440|660:0.45|0.3|0.18,aecho=0.8:0.6:37|53|71:0.3|0.25|0.2,afade=t=out:st=0.6:d=${(tail + 0.4).toFixed(2)},` +
        `adelay=${Math.round(Math.max(0, len - 1) * 1000)}:all=1[t${i}]`);
      f.push(`[dd${i}][t${i}]amix=inputs=2:normalize=0:duration=first[a${i}]`);
    } else {
      f.push(`[${i}:a]${A},asetpts=PTS-STARTPTS,apad=pad_dur=${tail}[a${i}]`);
    }
  });
  // chain: dissolve the pictures, cross the sound
  let vPrev = 'v0', aPrev = 'a0', L = keeps[0].end - keeps[0].start + T[0];
  for (let i = 1; i < keeps.length; i++) {
    const d = T[i - 1], len = keeps[i].end - keeps[i].start + T[i];
    f.push(`[${vPrev}][v${i}]xfade=transition=fade:duration=${d}:offset=${(L - d).toFixed(3)}[vx${i}]`);
    f.push(`[${aPrev}][a${i}]acrossfade=d=${d}:c1=tri:c2=tri[ax${i}]`);
    vPrev = `vx${i}`; aPrev = `ax${i}`; L = L + len - d;
  }
  // web loudness (-14 LUFS, peaks under -1.5 dB): show recordings come in quiet
  f.push(`[${aPrev}]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[aout]`);
  args.push('-filter_complex', f.join(';'), '-map', `[${vPrev}]`, '-map', '[aout]',
    '-c:v', 'h264_videotoolbox', '-b:v', '10M', '-profile:v', 'high', '-c:a', 'aac', '-b:a', '256k',
    '-movflags', '+faststart', '-progress', 'pipe:2', '-stats_period', '1', '-f', 'mp4', out + '.part');
  const job = { progress: 0, done: false, error: null, file: path.basename(out), mode: 'flow' };
  exports_.set(id, job);
  log(`flow export ${path.basename(out)}: ${keeps.length} parts, ${Math.round(L)} s`);
  const pr = spawn(FFMPEG, args);
  let tail = '';
  pr.stderr.on('data', (d) => {
    tail = (tail + d).slice(-3000);
    const m = String(d).match(/out_time_us=(\d+)/g);
    if (m) job.progress = Math.min(0.99, Number(m[m.length - 1].split('=')[1]) / 1e6 / L);
  });
  pr.on('close', async (code) => {
    if (code === 0) { await fsp.rename(out + '.part', out); job.progress = 1; job.done = true; log(`exported ${out}`); }
    else { job.error = tail.split('\n').filter((l) => l && !l.includes('=')).slice(-2).join(' ') || `ffmpeg ${code}`; job.done = true; log(`flow export failed: ${job.error}`); fsp.rm(out + '.part', { force: true }).catch(() => {}); }
  });
  return job;
}

// ── Export: a new file in "Edits" beside the original ────────────────────────────────────────────
const PREROLL_DIR = process.env.PREROLL_DIR || path.join(os.homedir(), 'Bazzy TV', 'pre-roll');
const exports_ = new Map();   // id → { progress, done, error, file }
// still-shot finder and the energy supercut (smart.js)
const S = require('./smart')({ FFMPEG, CACHE, VIDEO_EXT, fileFor: (id) => fileFor(id), probe, cacheDir, log });

async function exportEdit(id, version, mode, v) {
  const cur = exports_.get(id);
  if (cur && !cur.done) throw Object.assign(new Error('An export of this recording is already running'), { status: 409 });
  const p = await fileFor(id);
  const info = await probe(p);
  const edit = await readEdit(p, v);
  if (!edit) throw Object.assign(new Error('Save an edit first'), { status: 400 });
  const keeps = keepsOf(cleanCuts(edit.cuts, info.duration), info.duration);
  if (!keeps.length) throw Object.assign(new Error('Nothing left to export'), { status: 400 });
  const outDir = path.join(path.dirname(p), 'Edits');
  await fsp.mkdir(outDir, { recursive: true });
  const base = path.basename(p).replace(VIDEO_EXT, '');
  const label = String(version || 'Edit').replace(/[\/\\:*?"<>|]/g, '').trim().slice(0, 60) || 'Edit';
  let out = path.join(outDir, `${base} - ${label}.mp4`);
  for (let i = 2; fs.existsSync(out); i++) out = path.join(outDir, `${base} - ${label} (${i}).mp4`);   // never overwrite
  const work = path.join(CACHE, 'export-' + crypto.randomBytes(6).toString('hex'));
  await fsp.mkdir(work, { recursive: true });
  const total = keeps.reduce((s, k) => s + (k.end - k.start), 0);
  const job = { progress: 0, done: false, error: null, file: path.basename(out), mode };
  exports_.set(id, job);
  log(`export ${path.basename(out)}: ${keeps.length} parts, ${Math.round(total / 60)} min, ${mode}`);

  const run = (args, partLen, before) => new Promise((resolve, reject) => {
    const pr = spawn(FFMPEG, ['-hide_banner', '-nostdin', '-y', ...args, '-progress', 'pipe:2', '-stats_period', '1']);
    let e = '';
    pr.stderr.on('data', (d) => {
      e = (e + d).slice(-4000);
      const m = String(d).match(/out_time_us=(\d+)/g);
      if (m && partLen) job.progress = Math.min(0.99, (before + Math.min(partLen, Number(m[m.length - 1].split('=')[1]) / 1e6)) / total);
    });
    pr.on('close', (code) => (code === 0 ? resolve() : reject(new Error(e.split('\n').filter(Boolean).slice(-2).join(' ') || `ffmpeg ${code}`))));
  });

  (async () => {
    try {
      const list = [];
      let before = 0;
      for (let i = 0; i < keeps.length; i++) {
        const k = keeps[i], len = k.end - k.start;
        const part = path.join(work, `part${String(i).padStart(4, '0')}.ts`);
        // fast: no re-encode, each part starts on the nearest picture key frame (can be a second early);
        // exact: re-encoded with the Mac's hardware encoder, cut to the frame
        const codec = mode === 'exact'
          ? ['-c:v', 'h264_videotoolbox', '-b:v', '12M', '-profile:v', 'high', '-c:a', 'aac', '-b:a', '256k', '-ar', '48000']
          : ['-c', 'copy'];
        await run(['-ss', k.start.toFixed(3), '-i', p, '-t', len.toFixed(3), '-map', '0:v:0', '-map', '0:a:0?', ...codec,
          '-avoid_negative_ts', 'make_zero', '-f', 'mpegts', part], len, before);
        before += len;
        list.push(`file '${part.replace(/'/g, "'\\''")}'`);
      }
      await fsp.writeFile(path.join(work, 'list.txt'), list.join('\n'));
      const tmp = out + '.part';
      await run(['-f', 'concat', '-safe', '0', '-i', path.join(work, 'list.txt'), '-c', 'copy', '-bsf:a', 'aac_adtstoasc',
        '-movflags', '+faststart', '-f', 'mp4', tmp], 0, 0);
      await fsp.rename(tmp, out);
      job.progress = 1; job.done = true;
      log(`exported ${out}`);
    } catch (e) {
      job.error = e.message; job.done = true;
      log(`export failed: ${e.message}`);
      fsp.rm(out + '.part', { force: true }).catch(() => {});
    } finally {
      fsp.rm(work, { recursive: true, force: true }).catch(() => {});
    }
  })();
  return job;
}

// ── HTTP ─────────────────────────────────────────────────────────────────────────────────────────
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.mkv': 'video/x-matroska', '.ts': 'video/mp2t' };

const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};

async function body(req) {
  let b = '';
  for await (const c of req) { b += c; if (b.length > 2e6) throw Object.assign(new Error('Too big'), { status: 413 }); }
  return b ? JSON.parse(b) : {};
}

// the recording itself, with byte ranges so the player can seek anywhere in a 9-hour file
let lastUA = '';
async function stream(req, res, p) {
  const ua = String(req.headers['user-agent'] || '');
  if (ua !== lastUA) { lastUA = ua; log(`player: ${/Safari/.test(ua) && !/Chrome/.test(ua) ? 'Safari' : /Chrome/.test(ua) ? 'Chrome' : ua.slice(0, 40)}, range ${req.headers.range || 'none'}`); }
  const st = await fsp.stat(p);
  const type = TYPES[path.extname(p).toLowerCase()] || 'application/octet-stream';
  const m = String(req.headers.range || '').match(/bytes=(\d*)-(\d*)/);
  if (!m) { res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes' }); return fs.createReadStream(p).pipe(res); }
  // a range the browser spelled out is sent exactly (Safari stalls on anything else); an open-ended one
  // ("bytes=N-", Chrome) gets 32 MB at a time
  const start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]));
  let end = m[1] && m[2] ? Number(m[2]) : m[1] ? start + 32 * 1024 * 1024 - 1 : st.size - 1;
  end = Math.min(end, st.size - 1);
  if (start > end || start < 0) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
  res.writeHead(206, { 'Content-Type': type, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes',
    'Content-Range': `bytes ${start}-${end}/${st.size}` });
  fs.createReadStream(p, { start, end }).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    const parts = u.pathname.split('/').filter(Boolean);   // api / rec / :id / what
    // pre-roll: the bars loop for the countdown page (countdown.html), from PREROLL_DIR
    if (u.pathname === '/preroll/bars.mp4') return stream(req, res, path.join(PREROLL_DIR, 'bars-10s.mp4'));
    if (u.pathname === '/countdown') { res.writeHead(302, { Location: '/countdown.html' + u.search }); return res.end(); }
    if (parts[0] !== 'api') {
      const f = path.join(__dirname, 'public', u.pathname === '/' ? 'index.html' : path.normalize(u.pathname).replace(/^(\.\.[\/\\])+/, ''));
      if (!f.startsWith(path.join(__dirname, 'public'))) return send(res, 404, 'Not found', 'text/plain');
      try { return send(res, 200, await fsp.readFile(f), TYPES[path.extname(f)] || 'application/octet-stream'); }
      catch { return send(res, 404, 'Not found', 'text/plain'); }
    }
    if (parts[1] === 'library') return send(res, 200, { roots: LIBRARY, items: await library() });
    if (parts[1] !== 'rec' || !/^[a-f0-9]{16}$/.test(parts[2] || '')) return send(res, 404, { error: 'Not found' });
    const id = parts[2], what = parts[3];
    const p = await fileFor(id);
    if (what === 'media') {
      const prev = previewOf(p);
      return stream(req, res, u.searchParams.get('original') !== '1' && fs.existsSync(prev) ? prev : p);
    }
    if (what === 'preview' && req.method === 'POST') return send(res, 200, await makeProxy(id));
    if (what === 'info') {
      const st = await fsp.stat(p);
      const dir = cacheDir(p, st);
      let marks = null; try { marks = JSON.parse(await fsp.readFile(path.join(dir, 'marks.json'), 'utf8')); } catch {}
      const info = marks?.info || await probe(p);
      const job = analyses.get(id);
      return send(res, 200, {
        id, name: path.basename(p), info, marks, edit: await readEdit(p, u.searchParams.get('v')), clock: await readClock(p),
        versions: await versionsOf(p),
        analyzing: job && !job.done ? job.progress : null, analyzeError: job?.error || null, export: exports_.get(id) || null,
        preview: fs.existsSync(previewOf(p)) ? 'ready' : proxies.get(id) ? proxies.get(id) : null,
        stills: await S.stillsOf(id), stillsJob: S.stillJobs.get(id) || null, supercut: S.superJobs.get(id) || null,
      });
    }
    if (what === 'peaks') { const st = await fsp.stat(p); return send(res, 200, await fsp.readFile(path.join(cacheDir(p, st), 'peaks.bin')), 'application/octet-stream'); }
    if (what === 'thumb') {
      const st = await fsp.stat(p);
      const n = Math.max(1, Number(parts[4]) || 1);
      return send(res, 200, await fsp.readFile(path.join(cacheDir(p, st), 'thumbs', String(n).padStart(5, '0') + '.jpg')), 'image/jpeg');
    }
    if (what === 'analyze' && req.method === 'POST') return send(res, 200, await analyze(id));
    if (what === 'edit' && req.method === 'PUT') {
      const b = await body(req);
      const info = await probe(p);
      const v = u.searchParams.get('v') || '';
      const edit = { app: 'Bazzy Cut', version: 1, source: path.basename(p), duration: info.duration,
        cuts: cleanCuts(b.cuts, info.duration), name: String(b.name || '').slice(0, 60), saved: new Date().toISOString(),
        ...(b.auto ? { auto: b.auto } : {}) };
      const target = editPath(p, v), tmp = target + '.tmp';
      await fsp.writeFile(tmp, JSON.stringify(edit, null, 2));
      await fsp.rename(tmp, target);
      return send(res, 200, { ok: true, edit, keeps: keepsOf(edit.cuts, info.duration) });
    }
    if (what === 'stills' && req.method === 'POST') return send(res, 200, await S.findStills(id));
    if (what === 'supercut' && req.method === 'POST') return send(res, 200, await S.supercut(id, await body(req)));
    if (what === 'export' && req.method === 'POST') { const b = await body(req); return send(res, 200, await exportEdit(id, b.name, b.mode === 'exact' ? 'exact' : 'fast', b.v)); }
    if (what === 'auto' && req.method === 'POST') { const b = await body(req); return send(res, 200, await autoMovie(id, b.from, b.to, b.length, b.style)); }
    if (what === 'flow' && req.method === 'POST') {
      const b = await body(req), e = await readEdit(p, b.v);
      if (!e?.auto?.keeps?.length) throw Object.assign(new Error('Flow export needs an auto movie version'), { status: 400 });
      const cur = exports_.get(id); if (cur && !cur.done) throw Object.assign(new Error('An export is already running'), { status: 409 });
      // the version's current cuts (you may have changed it since Bazzy made it); each part keeps the
      // kind (singing, talk…) of the auto movie's moment it overlaps most
      const info = await probe(p);
      const keeps = keepsOf(cleanCuts(e.cuts, info.duration), info.duration).map((k) => {
        let best = null, ov = 0;
        for (const a of e.auto.keeps) { const o = Math.min(k.end, a.end) - Math.max(k.start, a.start); if (o > ov) { ov = o; best = a; } }
        return { ...k, kind: best?.kind || 'other' };
      });
      return send(res, 200, await flowExport(id, keeps, String(b.name || e.name || 'Movie').replace(/[\/\\:*?"<>|]/g, '').slice(0, 60)));
    }
    return send(res, 404, { error: 'Not found' });
  } catch (e) {
    if (e.code === 'ENOENT') return send(res, 404, { error: 'Not ready' });
    send(res, e.status || 500, { error: e.message });
  }
});

// CUT_HOST can list several addresses, e.g. "127.0.0.1,100.64.112.6" (this Mac and its Tailscale address:
// your own devices only, not the venue Wi-Fi the band's phones are on)
for (const h of HOST.split(',').map((x) => x.trim()).filter(Boolean)) {
  const s = h === HOST.split(',')[0].trim() ? server : http.createServer(server.listeners('request')[0]);
  s.on('error', (e) => log(`can't listen on ${h}:${PORT} (${e.code})`));
  s.listen(PORT, h, () => log(`Bazzy Cut on http://${h}:${PORT} · library: ${LIBRARY.join(', ')}`));
}
