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
    if (e.isDirectory()) { if (depth < 4 && e.name !== 'Edits') await walk(p, depth + 1, out); }
    else if (VIDEO_EXT.test(e.name)) out.push(p);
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
async function readEdit(p) {
  try { return JSON.parse(await fsp.readFile(p + '.bazzycut.json', 'utf8')); } catch { return null; }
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

// ── Export: a new file in "Edits" beside the original ────────────────────────────────────────────
const exports_ = new Map();   // id → { progress, done, error, file }
// still-shot finder and the energy supercut (smart.js)
const S = require('./smart')({ FFMPEG, CACHE, VIDEO_EXT, fileFor: (id) => fileFor(id), probe, cacheDir, log });

async function exportEdit(id, version, mode) {
  const cur = exports_.get(id);
  if (cur && !cur.done) throw Object.assign(new Error('An export of this recording is already running'), { status: 409 });
  const p = await fileFor(id);
  const info = await probe(p);
  const edit = await readEdit(p);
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
        id, name: path.basename(p), info, marks, edit: await readEdit(p), clock: await readClock(p),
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
      const edit = { app: 'Bazzy Cut', version: 1, source: path.basename(p), duration: info.duration,
        cuts: cleanCuts(b.cuts, info.duration), name: String(b.name || '').slice(0, 60), saved: new Date().toISOString() };
      const tmp = p + '.bazzycut.json.tmp';
      await fsp.writeFile(tmp, JSON.stringify(edit, null, 2));
      await fsp.rename(tmp, p + '.bazzycut.json');
      return send(res, 200, { ok: true, edit, keeps: keepsOf(edit.cuts, info.duration) });
    }
    if (what === 'stills' && req.method === 'POST') return send(res, 200, await S.findStills(id));
    if (what === 'supercut' && req.method === 'POST') return send(res, 200, await S.supercut(id, await body(req)));
    if (what === 'export' && req.method === 'POST') { const b = await body(req); return send(res, 200, await exportEdit(id, b.name, b.mode === 'exact' ? 'exact' : 'fast')); }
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
