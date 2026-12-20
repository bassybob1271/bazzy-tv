// Bazzy Cut "smart" tools: still-shot finder and the energy supercut.
//
// Still shots: one fast pass over the key pictures measures how much the picture changes; long runs that
// barely change (a locked-off camera on an empty stage) are offered as cuts that keep 20% of each run.
// Supercut: a window of the show (e.g. 10:20–11:00 pm) is measured second by second (loudness, movement,
// how much of the sound sits in the voice range) and the liveliest moments are strung together, in show
// order, up to a length limit. Every few clips the sound rings out on a delay/reverb tail.
// Nothing here writes to the original: results go to the cache, and the supercut to "Edits".

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

module.exports = function smart({ FFMPEG, CACHE, VIDEO_EXT, fileFor, probe, cacheDir, log }) {
  const MAC = process.platform === 'darwin';
  const HW = MAC ? ['-hwaccel', 'videotoolbox'] : [];
  const VENC = MAC ? ['-c:v', 'h264_videotoolbox', '-b:v', '10M', '-profile:v', 'high'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20'];

  // run ffmpeg; onLine gets each stderr line (progress, filter output)
  const ff = (args, onLine) => new Promise((resolve, reject) => {
    const pr = spawn(FFMPEG, ['-hide_banner', '-nostdin', '-y', ...args]);
    let buf = '', tail = [];
    pr.stderr.on('data', (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (onLine) onLine(line);
        if (!/=/.test(line)) { tail.push(line); if (tail.length > 3) tail.shift(); }
      }
    });
    pr.on('close', (code) => (code === 0 ? resolve() : reject(new Error(tail.join(' ').slice(0, 300) || `ffmpeg ${code}`))));
  });
  const progressOf = (line, len) => { const m = line.match(/out_time_us=(\d+)/); return m && len ? Math.min(0.99, Number(m[1]) / 1e6 / len) : null; };
  // metadata=print lines: "frame:12 pts:... pts_time:4.5" then "lavfi.scd.mafd=1.23"
  const readSeries = async (file, key) => {
    const out = []; let t = null;
    for (const line of (await fsp.readFile(file, 'utf8')).split('\n')) {
      let m;
      if ((m = line.match(/pts_time:([\d.]+)/))) t = Number(m[1]);
      else if (t != null && (m = line.match(new RegExp(key.replace(/\./g, '\\.') + '=(-?[\\d.]+|-inf)')))) out.push([t, m[1] === '-inf' ? -120 : Number(m[1])]);
    }
    return out;
  };

  // ── Still shots ─────────────────────────────────────────────────────────────────────────────────
  const STILL_MAFD = Number(process.env.CUT_STILL_MAFD || 1.5);   // picture change below this = still
  const STILL_MIN = 20;                                           // seconds
  const stillJobs = new Map();
  async function findStills(id) {
    const cur = stillJobs.get(id);
    if (cur && !cur.done) return cur;
    const p = await fileFor(id);
    const st = await fsp.stat(p);
    const dir = cacheDir(p, st);
    const file = path.join(dir, 'stills.json');
    if (fs.existsSync(file)) return { done: true, progress: 1 };
    await fsp.mkdir(dir, { recursive: true });
    const info = await probe(p);
    const job = { progress: 0, done: false, error: null };
    stillJobs.set(id, job);
    log(`still shots: ${path.basename(p)}`);
    const txt = path.join(dir, 'motion.txt');
    (async () => {
      try {
        // key pictures only (one every ~2 s), tiny and grey: the difference between neighbours is the movement
        await ff(['-skip_frame', 'nokey', ...HW, '-reinit_filter', '0', '-i', p, '-an',
          '-vf', `scale=96:54,format=gray,scdet=threshold=100,metadata=print:key=lavfi.scd.mafd:file='${txt.replace(/'/g, "\\'")}'`,
          '-fps_mode', 'passthrough', '-f', 'null', '-', '-progress', 'pipe:2', '-stats_period', '2'],
        (l) => { const x = progressOf(l, info.duration); if (x != null) job.progress = x; });
        const s = await readSeries(txt, 'lavfi.scd.mafd');
        const runs = []; let a = null, last = null;
        for (const [t, v] of s) {
          if (v < STILL_MAFD) { if (a == null) a = last ?? t; }
          else { if (a != null && t - a >= STILL_MIN) runs.push({ start: a, end: t }); a = null; }
          last = t;
        }
        if (a != null && info.duration - a >= STILL_MIN) runs.push({ start: a, end: info.duration });
        await fsp.writeFile(file, JSON.stringify({ threshold: STILL_MAFD, runs: runs.map((r) => ({ start: +r.start.toFixed(2), end: +r.end.toFixed(2) })) }));
        job.progress = 1; job.done = true;
        log(`still shots: ${runs.length} in ${path.basename(p)}`);
      } catch (e) { job.error = e.message; job.done = true; log(`still shots failed: ${e.message}`); }
    })();
    return job;
  }
  async function stillsOf(id) {
    const p = await fileFor(id); const st = await fsp.stat(p);
    try { return JSON.parse(await fsp.readFile(path.join(cacheDir(p, st), 'stills.json'), 'utf8')); } catch { return null; }
  }

  // ── Supercut ────────────────────────────────────────────────────────────────────────────────────
  const superJobs = new Map();
  const z = (a) => { const m = a.reduce((s, x) => s + x, 0) / a.length; const sd = Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / a.length) || 1; return a.map((x) => (x - m) / sd); };

  // pick the liveliest moments: score per second, then greedily take the best peaks as 5–9 s clips
  function pick(score, voice, from, maxLen, minClip = 3, maxClip = 8, blocked = null) {
    const n = score.length, used = new Uint8Array(n), clips = [];
    if (blocked) for (let i = 0; i < n; i++) if (blocked[i]) used[i] = 1;   // already cut in the edit
    let total = 0;
    const order = [...score.keys()].sort((a, b) => score[b] - score[a]);
    for (const c of order) {
      if (total >= maxLen - minClip) break;
      if (used[c]) continue;
      // grow around the peak while it stays lively, minClip–maxClip s
      let a = c, b = c + 1;
      const floor = score[c] - 1.2;
      while (b - a < maxClip && (a > 0 || b < n)) {
        const L = a > 0 && !used[a - 1] ? score[a - 1] : -Infinity, R = b < n && !used[b] ? score[b] : -Infinity;
        if (Math.max(L, R) < floor && b - a >= minClip) break;
        if (L === -Infinity && R === -Infinity) break;
        if (L >= R) a--; else b++;
      }
      if (b - a < minClip) continue;
      const len = Math.min(b - a, maxLen - total);
      if (len < minClip) break;
      b = a + len;
      for (let i = Math.max(0, a - 3); i < Math.min(n, b + 3); i++) used[i] = 1;   // a little air between clips
      const v = voice.slice(a, b).reduce((s, x) => s + x, 0) / (b - a);
      clips.push({ start: from + a, end: from + b, score: +score[c].toFixed(2), voice: +v.toFixed(2) });
      total += len;
    }
    clips.sort((x, y) => x.start - y.start);
    // the delay/reverb tail goes on the most vocal clips (singing or talking): about one clip in three, and the last
    const byVoice = [...clips].sort((x, y) => y.voice - x.voice).slice(0, Math.ceil(clips.length / 3));
    for (const c of clips) c.tail = byVoice.includes(c);
    if (clips.length) clips[clips.length - 1].tail = true;
    return clips;
  }

  async function supercut(id, { start, end, maxLen = 600, minClip = 3, maxClip = 8, useEdit = true, name = '' }) {
    const cur = superJobs.get(id);
    if (cur && !cur.done) throw Object.assign(new Error('A supercut of this recording is already being made'), { status: 409 });
    const p = await fileFor(id);
    const info = await probe(p);
    start = Math.max(0, Number(start)); end = Math.min(info.duration, Number(end));
    maxLen = Math.max(30, Math.min(3600, Number(maxLen) || 600));
    minClip = Math.max(1, Math.min(30, Number(minClip) || 3)); maxClip = Math.max(minClip, Math.min(60, Number(maxClip) || 8));
    let editCuts = [];
    if (useEdit) { try { editCuts = JSON.parse(await fsp.readFile(p + '.bazzycut.json', 'utf8')).cuts || []; } catch {} }
    if (!(end - start >= 30)) throw Object.assign(new Error('Pick at least 30 seconds of the show'), { status: 400 });
    const job = { progress: 0, done: false, error: null, file: null, stage: 'listening' };
    superJobs.set(id, job);
    const work = path.join(CACHE, 'super-' + crypto.randomBytes(6).toString('hex'));
    await fsp.mkdir(work, { recursive: true });
    const len = end - start;
    log(`supercut ${path.basename(p)}: ${Math.round(len / 60)} min → ${Math.round(maxLen / 60)} min`);
    (async () => {
      try {
        // 1. measure the window: movement (4 pictures a second), loudness and voice-range loudness (4 a second)
        const q = (f) => `'${f.replace(/'/g, "\\'")}'`;
        const mt = path.join(work, 'motion.txt'), at = path.join(work, 'loud.txt'), vt = path.join(work, 'voice.txt');
        const fc = `[0:v]fps=4,scale=96:54,format=gray,scdet=threshold=100,metadata=print:key=lavfi.scd.mafd:file=${q(mt)}[vo];` +
          (info.hasAudio
            ? `[0:a]aformat=channel_layouts=mono,aresample=48000,asplit=2[a1][a2];` +
              `[a1]asetnsamples=n=12000,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=${q(at)}[ao1];` +
              `[a2]highpass=f=250,lowpass=f=3500,asetnsamples=n=12000,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=${q(vt)}[ao2]`
            : '');
        await ff(['-ss', start.toFixed(3), '-t', len.toFixed(3), ...HW, '-reinit_filter', '0', '-i', p, '-filter_complex', fc,
          '-map', '[vo]', ...(info.hasAudio ? ['-map', '[ao1]', '-map', '[ao2]'] : []), '-f', 'null', '-', '-progress', 'pipe:2', '-stats_period', '2'],
        (l) => { const x = progressOf(l, len); if (x != null) job.progress = x * 0.4; });
        const secs = Math.floor(len);
        const bin = (series) => { const s = new Array(secs).fill(null).map(() => []); for (const [t, v] of series) { const i = Math.floor(t - (series.t0 || 0)); if (i >= 0 && i < secs) s[i].push(v); } return s.map((a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null)); };
        const fill = (a, d) => { let last = d; return a.map((x) => (x == null ? last : (last = x))); };
        // pts in the measured stream start at the window start (or at 0, depending on the input): normalise
        const norm = (s) => { if (s.length && s[0][0] > start - 1) for (const x of s) x[0] -= start; return s; };
        const motion = fill(bin(norm(await readSeries(mt, 'lavfi.scd.mafd'))), 0);
        const loud = info.hasAudio ? fill(bin(norm(await readSeries(at, 'lavfi.astats.Overall.RMS_level'))), -90) : new Array(secs).fill(-90);
        const voiceDb = info.hasAudio ? fill(bin(norm(await readSeries(vt, 'lavfi.astats.Overall.RMS_level'))), -90) : new Array(secs).fill(-90);
        // voice share: how much of the sound sits in the voice range (talking, singing) vs the whole
        const voice = voiceDb.map((v, i) => Math.max(0, Math.min(1, Math.pow(10, (v - loud[i]) / 20))));
        const zl = z(loud.map((x) => Math.max(x, -70))), zm = z(motion.map((x) => Math.log1p(x))), zv = z(voice);
        // energy: loud and busy pictures, a lift for voice, nothing for dead air; smoothed over 3 s
        // static shots (a phone on a stand, a locked camera with nobody moving) are pushed right down
        const raw = zl.map((l, i) => l + 0.6 * zm[i] + 0.35 * zv[i] - (loud[i] < -50 ? 3 : 0) - (motion[i] < STILL_MAFD ? 2.5 : 0));
        const score = raw.map((_, i) => (raw[Math.max(0, i - 1)] + raw[i] + raw[Math.min(raw.length - 1, i + 1)]) / 3);
        // seconds already cut in the saved edit are never used
        const blocked = new Uint8Array(secs);
        for (const c of editCuts) for (let i = Math.max(0, Math.floor(c.start - start)); i < Math.min(secs, Math.ceil(c.end - start)); i++) blocked[i] = 1;
        // and static seconds are only used if nothing better is left
        const clips = pick(score, voice, start, maxLen, minClip, maxClip, blocked);
        if (!clips.length) throw new Error('Nothing lively enough found in that stretch');
        job.clips = clips.length; job.stage = 'cutting';

        // 2. cut each clip to one shape (1080p30, stereo 48k): short fades so the cuts don't click;
        //    tail clips ring out on delay + reverb over a held last picture
        const parts = [];
        const total = clips.reduce((s, c) => s + c.end - c.start + (c.tail ? 1.6 : 0), 0);
        let before = 0;
        for (let i = 0; i < clips.length; i++) {
          const c = clips[i], L = c.end - c.start, T = c.tail ? 1.6 : 0;
          const vf = `scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p` +
            (T ? `,tpad=stop_mode=clone:stop_duration=${T},fade=t=out:st=${(L + T - 0.7).toFixed(2)}:d=0.7` : '') +
            (i === 0 ? ',fade=t=in:d=0.5' : '');
          const af = `aformat=channel_layouts=stereo,aresample=48000,afade=t=in:d=0.06` +
            (T ? `,afade=t=out:st=${(L - 0.25).toFixed(2)}:d=0.25,apad=pad_dur=${T},aecho=0.8:0.7:240|480|720|90:0.4|0.25|0.15|0.3,afade=t=out:st=${(L + T - 0.6).toFixed(2)}:d=0.6`
              : `,afade=t=out:st=${(L - 0.08).toFixed(2)}:d=0.08`);
          const part = path.join(work, `p${String(i).padStart(3, '0')}.ts`);
          await ff(['-ss', c.start.toFixed(3), ...HW, '-i', p, '-t', L.toFixed(3), '-map', '0:v:0', '-map', info.hasAudio ? '0:a:0' : '0:v:0',
            ...(info.hasAudio ? [] : ['-an']), '-vf', vf, ...(info.hasAudio ? ['-af', af] : []),
            ...(T ? ['-t', (L + T).toFixed(3)] : []), ...VENC, '-g', '30', '-c:a', 'aac', '-b:a', '256k', '-f', 'mpegts', part,
            '-progress', 'pipe:2', '-stats_period', '1'],
          (l) => { const x = progressOf(l, L + T); if (x != null) job.progress = 0.4 + 0.58 * (before + x * (L + T)) / total; });
          before += L + T;
          parts.push(`file '${part.replace(/'/g, "'\\''")}'`);
        }

        // 3. join into a new file in Edits beside the original (never overwrites)
        const outDir = path.join(path.dirname(p), 'Edits');
        await fsp.mkdir(outDir, { recursive: true });
        const base = path.basename(p).replace(VIDEO_EXT, '');
        const label = 'Supercut' + (name ? ' ' + String(name).replace(/[\/\\:*?"<>|]/g, '').trim().slice(0, 40) : '');
        let out = path.join(outDir, `${base} - ${label}.mp4`);
        for (let k = 2; fs.existsSync(out); k++) out = path.join(outDir, `${base} - ${label} (${k}).mp4`);
        await fsp.writeFile(path.join(work, 'list.txt'), parts.join('\n'));
        await ff(['-f', 'concat', '-safe', '0', '-i', path.join(work, 'list.txt'), '-c', 'copy', '-bsf:a', 'aac_adtstoasc',
          '-movflags', '+faststart', '-f', 'mp4', out + '.part']);
        await fsp.rename(out + '.part', out);
        await fsp.writeFile(out.replace(/\.mp4$/, '.supercut.json'), JSON.stringify({ source: path.basename(p), window: { start, end }, maxLen, clips }, null, 2));
        job.file = path.basename(out); job.length = Math.round(total); job.progress = 1; job.done = true; job.stage = 'done';
        log(`supercut ready: ${out} (${clips.length} clips, ${Math.round(total)} s)`);
      } catch (e) { job.error = e.message; job.done = true; log(`supercut failed: ${e.message}`); }
      finally { fsp.rm(work, { recursive: true, force: true }).catch(() => {}); }
    })();
    return job;
  }

  return { findStills, stillsOf, stillJobs, supercut, superJobs, pick };
};
