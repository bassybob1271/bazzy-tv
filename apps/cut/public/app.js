// Bazzy Cut editor. The edit is a list of cuts (ranges removed); everything else is kept.
const $ = (id) => document.getElementById(id);
const api = async (url, opt = {}) => {
  const r = await fetch(url, { ...opt, headers: { 'Content-Type': 'application/json', ...(opt.headers || {}) } });
  const j = r.headers.get('content-type')?.includes('json') ? await r.json() : r;
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
};
const fmt = (s, frac = false) => {
  if (!Number.isFinite(s)) return '–';
  s = Math.max(0, s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  const ss = frac ? x.toFixed(1).padStart(4, '0') : String(Math.floor(x)).padStart(2, '0');
  return `${h}:${String(m).padStart(2, '0')}:${ss}`;
};
const GB = (b) => (b / 1e9).toFixed(1) + ' GB';

// ── Library ───────────────────────────────────────────────────────────────────────────────────────
async function showLibrary() {
  $('lib').hidden = false; $('ed').hidden = true; $('back').hidden = true; $('title').textContent = 'Pick a recording';
  history.replaceState(null, '', location.pathname);
  const { items, roots } = await api('/api/library');
  $('items').innerHTML = items.length ? '' : `<p class="dim">No recordings found in ${roots.join(', ')}</p>`;
  for (const it of items) {
    const d = document.createElement('div');
    d.className = 'it';
    d.innerHTML = `<div class="grow"><b></b><span class="dim"></span></div>
      ${it.analyzing != null ? `<span class="tag">analyzing ${Math.round(it.analyzing * 100)}%</span>` : it.analyzed ? '<span class="tag ok">marked</span>' : ''}
      ${it.isEdit ? '<span class="tag ed">🎬 finished movie</span>' : ''}${it.hasEdit ? '<span class="tag ed">edit saved</span>' : ''}<span class="tag">${GB(it.size)}</span>`;
    d.querySelector('b').textContent = it.name;
    d.querySelector('.dim').textContent = it.folder;
    d.onclick = () => open(it.id);
    $('items').appendChild(d);
  }
}
$('back').onclick = () => { save(); showLibrary(); };

// ── Editor state ──────────────────────────────────────────────────────────────────────────────────
const v = $('v');
let rec = null;            // info from the server
let cuts = [];             // [{start, end}]
let undoStack = [];
let sel = null;            // {start, end} drag selection
let selCut = -1;           // index of the clicked cut
let markIn = null;
let view = [0, 1];         // visible part of the timeline (seconds)
let peaks = null, peaksPerSec = 2;
const thumbs = new Map();  // index → Image
let dirty = false, saveTimer = null;

let ver = '';   // the version being edited ('' = main edit)
async function open(id, v = '') {
  ver = v;
  rec = await api(`/api/rec/${id}/info${v ? `?v=${encodeURIComponent(v)}` : ''}`);
  history.replaceState(null, '', `?r=${id}${v ? `&v=${encodeURIComponent(v)}` : ''}`);
  fillVersions();
  $('lib').hidden = true; $('ed').hidden = false; $('back').hidden = false;
  $('title').textContent = rec.name;
  cuts = (rec.edit?.cuts || []).map((c) => ({ start: c.start, end: c.end }));
  $('vname').value = rec.edit?.name || '';
  undoStack = []; sel = null; selCut = -1; markIn = null; thumbs.clear(); peaks = null;
  view = [0, rec.info.duration];
  v.src = `/api/rec/${id}/media`;
  setTimeout(() => setRate(1));
  if (rec.marks) await loadMarks(); else startAnalysis();
  watchPreview(id);
  showExport(rec.export);
  $('stFind').hidden = false; $('stStat').textContent = ''; $('scStat').textContent = ''; pollSmart();
  stats(); draw();
}

// the editor plays a small preview copy once it's made (exports still use the original)
async function watchPreview(id) {
  let i = await api(`/api/rec/${id}/info`);
  if (!i.preview && i.marks) { try { await api(`/api/rec/${id}/preview`, { method: 'POST' }); } catch {} i = await api(`/api/rec/${id}/info`); }
  const tick = async () => {
    if (!rec || rec.id !== id) return;
    const x = await api(`/api/rec/${id}/info`);
    if (x.preview === 'ready') {
      $('pv').textContent = '';
      if (!rec.previewOn) {   // switch the player over, keeping the place
        rec.previewOn = true;
        const t = v.currentTime, playing = !v.paused, r = v.playbackRate;
        v.src = `/api/rec/${id}/media?p=1`;
        v.addEventListener('loadedmetadata', () => { v.currentTime = t; v.playbackRate = r; if (playing) v.play().catch(() => {}); }, { once: true });
      }
      return;
    }
    if (x.preview && x.preview.error) { $('pv').textContent = 'Preview copy failed: ' + x.preview.error; return; }
    $('pv').innerHTML = x.preview ? `Making a smooth preview copy… ${Math.round((x.preview.progress || 0) * 100)}%` : '';
    setTimeout(tick, 5000);
  };
  rec.previewOn = i.preview === 'ready';
  tick();
}

async function loadMarks() {
  rec.marks = rec.marks || (await api(`/api/rec/${rec.id}/info`)).marks;
  peaksPerSec = rec.marks.peaksPerSec;
  try { peaks = new Uint8Array(await (await fetch(`/api/rec/${rec.id}/peaks`)).arrayBuffer()); } catch {}
  $('anal').innerHTML = '';
  if (!ver && !rec.edit && !cuts.length && !rec.autoDone) {
    rec.autoDone = true;
    const black = (rec.marks.suggestions || []).filter((x) => x.reasons.includes('black'));
    if (black.length) {
      pushUndo(); for (const x of black) cuts.push({ start: x.start, end: x.end }); normalize(); changed();
      $('anal').innerHTML = `<p class="dim">✂ Bazzy cut ${black.length} black stretch${black.length === 1 ? '' : 'es'} for you. Undo (⌘Z) to bring them back.</p>`;
    }
  }
  listSuggestions();
  draw();
}

async function startAnalysis() {
  $('anal').innerHTML = '<p class="dim">Bazzy is looking through the recording for black, frozen and silent stretches…</p><progress max="1" value="0"></progress>';
  try { await api(`/api/rec/${rec.id}/analyze`, { method: 'POST' }); } catch (e) { $('anal').textContent = e.message; return; }
  const id = rec.id;
  const poll = async () => {
    if (!rec || rec.id !== id) return;
    const i = await api(`/api/rec/${id}/info`);
    if (i.marks) { rec.marks = i.marks; return loadMarks(); }
    if (i.analyzeError) { $('anal').textContent = 'Could not analyze: ' + i.analyzeError; return; }
    const p = $('anal').querySelector('progress'); if (p) p.value = i.analyzing || 0;
    setTimeout(poll, 3000);
  };
  setTimeout(poll, 2000);
}

const WHY = { black: 'black picture', frozen: 'frozen picture', silent: 'silence' };
function listSuggestions() {
  const s = rec.marks?.suggestions || [];
  const open = s.filter((x) => !covered(x));
  const box = $('sugg');
  box.innerHTML = s.length
    ? `<div class="row"><b>${open.length} suggested cut${open.length === 1 ? '' : 's'}</b><span class="grow"></span>${open.length ? '<button id="cutAll" class="red">Cut all</button>' : ''}</div>`
    : '<p class="dim">Bazzy found nothing to cut.</p>';
  // one click per kind of junk
  const kinds = document.createElement('div');
  kinds.className = 'row';
  for (const r of ['black', 'frozen', 'silent']) {
    const of = open.filter((x) => x.reasons.includes(r));
    if (!of.length) continue;
    const b = document.createElement('button');
    b.className = 'red';
    b.textContent = `Cut all ${WHY[r].replace(' picture', '')} (${of.length} · ${fmt(of.reduce((t, x) => t + x.end - x.start, 0))})`;
    b.onclick = () => { pushUndo(); for (const x of of) cuts.push({ start: x.start, end: x.end }); normalize(); changed(); };
    kinds.appendChild(b);
  }
  if (kinds.children.length) { kinds.style.flexWrap = 'wrap'; box.appendChild(kinds); }
  for (const x of open) {
    const d = document.createElement('div');
    d.className = 's';
    d.innerHTML = `<span>${fmt(x.start)}</span><span class="dim">${fmt(x.end - x.start)}</span><span class="why">${x.reasons.map((r) => WHY[r] || r).join(' + ')}</span><span class="grow"></span><button>Cut</button>`;
    d.onclick = (e) => { if (e.target.tagName === 'BUTTON') { addCut(x.start, x.end); } else { focusRange(x.start, x.end); seek(Math.max(0, x.start - 3)); } };
    box.appendChild(d);
  }
  const all = $('cutAll');
  if (all) all.onclick = () => { pushUndo(); for (const x of open) cuts.push({ start: x.start, end: x.end }); normalize(); changed(); };
}
const covered = (x) => cuts.some((c) => c.start <= x.start + 0.5 && c.end >= x.end - 0.5);

// ── Cuts ──────────────────────────────────────────────────────────────────────────────────────────
function pushUndo() { undoStack.push(JSON.stringify(cuts)); if (undoStack.length > 200) undoStack.shift(); }
function normalize() {
  const d = rec.info.duration;
  cuts = cuts.map((c) => ({ start: Math.max(0, Math.min(c.start, c.end)), end: Math.min(d, Math.max(c.start, c.end)) }))
    .filter((c) => c.end - c.start >= 0.1).sort((a, b) => a.start - b.start);
  const out = [];
  for (const c of cuts) { const l = out[out.length - 1]; if (l && c.start <= l.end) l.end = Math.max(l.end, c.end); else out.push(c); }
  cuts = out;
}
function addCut(a, b) { pushUndo(); cuts.push({ start: Math.min(a, b), end: Math.max(a, b) }); normalize(); sel = null; selCut = -1; changed(); }
function removeCut(i) { if (i < 0) return; pushUndo(); cuts.splice(i, 1); selCut = -1; changed(); }
function undo() { const u = undoStack.pop(); if (u) { cuts = JSON.parse(u); selCut = -1; changed(); } }
function changed() { dirty = true; clearTimeout(saveTimer); saveTimer = setTimeout(save, 800); stats(); listSuggestions(); draw(); }

async function save() {
  if (!rec || !dirty) return;
  dirty = false;
  try {
    await api(`/api/rec/${rec.id}/edit${ver ? `?v=${encodeURIComponent(ver)}` : ''}`, { method: 'PUT',
      body: JSON.stringify({ cuts, name: $('vname').value, ...(rec.edit?.auto ? { auto: rec.edit.auto } : {}) }) });
    $('saved').textContent = 'Saved ' + new Date().toLocaleTimeString();
  } catch (e) { dirty = true; $('saved').textContent = 'Not saved: ' + e.message; }
}
$('vname').oninput = () => { dirty = true; clearTimeout(saveTimer); saveTimer = setTimeout(save, 800); };
window.addEventListener('beforeunload', () => { if (dirty) navigator.sendBeacon && save(); });

function stats() {
  const d = rec.info.duration;
  const gone = cuts.reduce((s, c) => s + (c.end - c.start), 0);
  $('sOrig').textContent = fmt(d); $('sEdit').textContent = fmt(d - gone); $('sCuts').textContent = cuts.length;
}

// ── Player ────────────────────────────────────────────────────────────────────────────────────────
const seek = (t) => { v.currentTime = Math.max(0, Math.min(rec.info.duration - 0.05, t)); draw(); };
// pressing play inside a cut plays that cut (you went there to see it); skipping resumes after it
let watching = null, skipped = null, skippedAt = 0;
const togglePlay = () => {
  if (v.paused) { watching = cuts.find((c) => v.currentTime >= c.start && v.currentTime < c.end) || null; v.play().catch(() => {}); }
  else v.pause();
};
$('play').onclick = togglePlay;
// double-click the picture: full screen (the keys keep working); Esc comes back to the editor
const playerBox = document.querySelector('.player');
v.ondblclick = () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else (playerBox.requestFullscreen || playerBox.webkitRequestFullscreen).call(playerBox);
};
// buttons never keep the keyboard focus: otherwise Space both presses the focused button and
// toggles play, and the two cancel out (play "sticks")
document.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
for (const el of document.querySelectorAll('input[type=checkbox], input[type=range]')) el.addEventListener('change', () => el.blur());
const playLabel = () => ($('play').textContent = v.paused ? '▶︎' : v.readyState < 3 ? '…' : '❚❚');
v.onplay = playLabel; v.onpause = playLabel; v.onplaying = playLabel; v.onwaiting = playLabel; v.oncanplay = playLabel;
let flashT;
// file position ↔ wall clock (when the recording has clock times)
const clockAt = (t) => {
  const c = rec?.clock; if (!c) return null;
  let p = c[0]; for (const x of c) { if (x.offset <= t) p = x; else break; }
  return new Date(new Date(p.clock).getTime() + (t - p.offset) * 1000);
};
const offsetAt = (h, m) => {   // the first moment in the file at that time of day
  const c = rec?.clock; if (!c) return null;
  for (const x of c) {
    const s = new Date(x.clock), want = new Date(s); want.setHours(h, m, 0, 0);
    const d = (want - s) / 1000;
    if (d >= 0 && d < x.length) return x.offset + d;
  }
  return null;
};
const clockText = (t) => { const d = clockAt(t); return d ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''; };
$('goto').onkeydown = (e) => {
  if (e.key !== 'Enter') return;
  const q = e.target.value.trim().toLowerCase();
  let m;
  if ((m = q.match(/^(\d{1,2})(?::(\d\d))?\s*(am|pm)$/))) {
    let h = Number(m[1]) % 12 + (m[3] === 'pm' ? 12 : 0);
    const t = offsetAt(h, Number(m[2] || 0));
    if (t == null) { e.target.value = 'not in this recording'; return; }
    seek(t); focusRange(t - 300, t + 3600);
  } else if ((m = q.match(/^(?:(\d+):)?(\d{1,2}):(\d\d)$/))) {
    const t = Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    seek(t); focusRange(t - 300, t + 3600);
  }
  e.target.blur();
};
v.ontimeupdate = () => {
  $('tc').textContent = fmt(v.currentTime, true);
  $('clk').textContent = clockText(v.currentTime);
  if ($('preview').checked && !v.paused) {
    const c = cuts.find((c) => c !== watching && v.currentTime >= c.start && v.currentTime < c.end - 0.05);
    if (c && c.end >= rec.info.duration - 0.2) { v.pause(); }
    else if (c && c === skipped && Date.now() - skippedAt < 3000) { watching = c; }   // the browser landed a hair short: don't jump again
    else if (c) { skipped = c; skippedAt = Date.now(); v.currentTime = c.end + 0.25; $('cutflash').hidden = false; clearTimeout(flashT); flashT = setTimeout(() => ($('cutflash').hidden = true), 700); }
  }
  // follow the playhead when it leaves the view
  if (!v.paused && (v.currentTime > view[1] || v.currentTime < view[0])) { const w = view[1] - view[0]; view = clampView(v.currentTime - w * 0.1, v.currentTime + w * 0.9); }
  draw();
};

// ── Sound: meters (left / right) and a volume that can boost quiet recordings to 200% ─────────────
let actx = null, gain = null, anL = null, anR = null;
function audioSetup() {
  if (actx) { actx.resume(); return; }
  try {
    actx = new (window.AudioContext || window.webkitAudioContext)();
    const src = actx.createMediaElementSource(v);
    gain = actx.createGain();
    const split = actx.createChannelSplitter(2);
    anL = actx.createAnalyser(); anR = actx.createAnalyser(); anL.fftSize = anR.fftSize = 1024;
    src.connect(gain); gain.connect(actx.destination); gain.connect(split);
    split.connect(anL, 0); split.connect(anR, 1);
    applyVol(); meterLoop();
  } catch (e) { $('snote').textContent = 'Meters unavailable in this browser'; }
}
const level = (an, buf) => { an.getFloatTimeDomainData(buf); let p = 0; for (const x of buf) p = Math.max(p, Math.abs(x)); return p; };
function meterLoop() {
  const b = new Float32Array(1024);
  let silentFor = 0;
  const tick = () => {
    const l = level(anL, b), r = level(anR, b);
    const w = (p) => Math.max(0, Math.min(100, (20 * Math.log10(p || 1e-6) + 60) / 60 * 100));   // -60…0 dB
    $('mL').style.width = w(l) + '%'; $('mR').style.width = w(r) + '%';
    // the page is sending sound: say where to look if nothing is heard
    if (!v.paused && !v.muted && Math.max(l, r) > 0.02) silentFor = 0; else silentFor++;
    $('snote').textContent = v.muted ? (v.playbackRate > 2 ? 'Sound off above 2× (press 1 for normal speed)' : 'Muted')
      : !v.paused && silentFor > 120 ? 'Silent here in the recording' : !v.paused ? "Meters moving but can't hear it? Check the Mac's sound output (menu bar speaker)" : '';
    requestAnimationFrame(tick);
  };
  tick();
}
function applyVol() {
  const n = Number($('vol').value);
  $('volv').textContent = n + '%';
  if (gain) gain.gain.value = n / 100; else v.volume = Math.min(1, n / 100);
  $('mute').textContent = v.muted || n === 0 ? '🔇' : '🔊';
}
$('vol').oninput = () => { if (v.muted && v.playbackRate <= 2) v.muted = false; applyVol(); };
$('mute').onclick = () => { v.muted = !v.muted; applyVol(); };
v.addEventListener('play', audioSetup);
v.addEventListener('volumechange', applyVol);

// Review speed: sound is muted above 2× (it's just noise), the playhead keeps skipping cuts
const RATES = [1, 2, 4, 8, 16];
function setRate(r) {
  r = RATES.includes(r) ? r : 1;
  v.playbackRate = r; v.muted = r > 2;
  for (const b of $('speeds').children) b.classList.toggle('on', Number(b.dataset.r) === r);
}
for (const b of $('speeds').children) b.onclick = () => { setRate(Number(b.dataset.r)); if (v.paused) togglePlay(); };
const faster = () => { setRate(RATES[Math.min(RATES.length - 1, RATES.indexOf(v.playbackRate) + 1)] || 1); if (v.paused) togglePlay(); };
const slower = () => setRate(RATES[Math.max(0, RATES.indexOf(v.playbackRate) - 1)] || 1);

$('mIn').onclick = () => { markIn = v.currentTime; sel = null; draw(); };
$('mOut').onclick = () => { if (markIn != null && v.currentTime > markIn) { sel = { start: markIn, end: v.currentTime }; markIn = null; draw(); } };
$('doCut').onclick = () => { if (sel) addCut(sel.start, sel.end); };
$('unCut').onclick = () => removeCut(selCut);
$('undo').onclick = undo;

document.addEventListener('keydown', (e) => {
  if ($('ed').hidden || (e.target.tagName === 'INPUT' && !/^(checkbox|range|radio)$/.test(e.target.type)) || /^(TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
  const k = e.key;
  if (k === ' ') { e.preventDefault(); if (!e.repeat) togglePlay(); }
  else if (k === 'ArrowLeft' || k === 'ArrowRight') { e.preventDefault(); seek(v.currentTime + (k === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 60 : 5)); }
  else if (k === 'm' || k === 'M') $('mute').onclick();
  else if (k === 'l' || k === 'L') faster();
  else if (k === 'j' || k === 'J') slower();
  else if (k === 'k' || k === 'K') v.pause();
  else if (k >= '1' && k <= '5') { setRate(RATES[Number(k) - 1]); if (v.paused) togglePlay(); }
  else if (k === 'i' || k === 'I') $('mIn').onclick();
  else if (k === 'o' || k === 'O') $('mOut').onclick();
  else if (k === 'x' || k === 'X') $('doCut').onclick();
  else if (k === 'Delete' || k === 'Backspace') { if (selCut >= 0) removeCut(selCut); else if (sel) addCut(sel.start, sel.end); }
  else if ((e.metaKey || e.ctrlKey) && k === 'z') { e.preventDefault(); undo(); }
  else if (k === 'Escape') { sel = null; selCut = -1; markIn = null; draw(); }
});

// ── Timeline ──────────────────────────────────────────────────────────────────────────────────────
const tl = $('tl'), over = $('over');
const ROW = { ruler: [0, 18], thumbs: [18, 72], wave: [76, 150], marks: [152, 168] };
const clampView = (a, b) => {
  const d = rec.info.duration, w = Math.min(d, Math.max(5, b - a));
  a = Math.max(0, Math.min(d - w, a));
  return [a, a + w];
};
const xOf = (t) => ((t - view[0]) / (view[1] - view[0])) * tl.clientWidth;
const tOf = (x) => view[0] + (x / tl.clientWidth) * (view[1] - view[0]);
function focusRange(a, b) { const pad = Math.max(10, (b - a) * 0.4); view = clampView(a - pad, b + pad); draw(); }
const zoom = (f, at) => { const w = view[1] - view[0], c = at ?? (view[0] + view[1]) / 2, nw = w * f; view = clampView(c - (c - view[0]) * (nw / w), c + (view[1] - c) * (nw / w)); draw(); };
$('zIn').onclick = () => zoom(0.5, v.currentTime); $('zOut').onclick = () => zoom(2, v.currentTime); $('zFit').onclick = () => { view = [0, rec.info.duration]; draw(); };

function thumb(i) {
  if (thumbs.has(i)) return thumbs.get(i);
  const im = new Image(); im.onload = draw; im.src = `/api/rec/${rec.id}/thumb/${i}`;
  thumbs.set(i, im); return im;
}

function niceStep(w) {
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];
  return steps.find((s) => w / s <= 12) || 7200;
}

let raf = 0;
function draw() { if (!raf) raf = requestAnimationFrame(paint); }
function paint() {
  raf = 0;
  if (!rec) return;
  const dpr = devicePixelRatio || 1, W = tl.clientWidth, H = 170;
  for (const c of [tl, over]) { const h = c === tl ? H : 22; if (c.width !== W * dpr) { c.width = W * dpr; c.height = h * dpr; } }
  const g = tl.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  const [a, b] = view, d = rec.info.duration;

  // ruler
  g.fillStyle = '#8a8d9a'; g.font = '11px -apple-system, sans-serif';
  const st = niceStep(b - a);
  for (let t = Math.ceil(a / st) * st; t <= b; t += st) { const x = xOf(t); g.fillRect(x, 12, 1, 6); g.fillText(rec.clock ? clockText(t) || fmt(t) : fmt(t), x + 3, 11); }

  // thumbnails
  if (rec.marks) {
    const every = rec.marks.thumbEvery, th = ROW.thumbs[1] - ROW.thumbs[0], tw = th * 16 / 9;
    for (let x = 0; x < W; x += tw) {
      const i = Math.min(rec.marks.thumbs, Math.floor(tOf(x + tw / 2) / every) + 1);
      const im = thumb(i);
      if (im.complete && im.naturalWidth) g.drawImage(im, x, ROW.thumbs[0], tw - 1, th);
    }
  }
  // waveform
  if (peaks) {
    const [y0, y1] = ROW.wave, mid = (y0 + y1) / 2, h = (y1 - y0) / 2;
    g.fillStyle = '#5b8cff';
    for (let x = 0; x < W; x++) {
      const i0 = Math.floor(tOf(x) * peaksPerSec), i1 = Math.max(i0 + 1, Math.floor(tOf(x + 1) * peaksPerSec));
      let m = 0; for (let i = i0; i < i1 && i < peaks.length; i++) if (peaks[i] > m) m = peaks[i];
      const y = (m / 255) * h; g.fillRect(x, mid - y, 1, Math.max(1, y * 2));
    }
  } else { g.fillStyle = '#8a8d9a'; g.fillText(rec.marks ? 'no sound track' : 'waveform appears when Bazzy has looked through the recording', 8, 116); }

  // suggestions (red stripes on the marks row), cuts (dark over everything), selection, in mark
  for (const s of rec.marks?.suggestions || []) {
    if (s.end < a || s.start > b) continue;
    g.fillStyle = covered(s) ? '#5a2a2e' : '#ff3b48';
    g.fillRect(xOf(s.start), ROW.marks[0], Math.max(2, xOf(s.end) - xOf(s.start)), ROW.marks[1] - ROW.marks[0]);
  }
  cuts.forEach((c, i) => {
    if (c.end < a || c.start > b) return;
    const x = xOf(c.start), w = Math.max(2, xOf(c.end) - x);
    g.fillStyle = 'rgba(5,5,8,.78)'; g.fillRect(x, ROW.thumbs[0], w, ROW.wave[1] - ROW.thumbs[0]);
    g.strokeStyle = i === selCut ? '#f5c14b' : '#ff3b48'; g.lineWidth = i === selCut ? 2 : 1;
    g.strokeRect(x + 0.5, ROW.thumbs[0] + 0.5, w - 1, ROW.wave[1] - ROW.thumbs[0] - 1);
    if (w > 40) { g.fillStyle = '#ff6a74'; g.fillText('✂ ' + fmt(c.end - c.start), x + 4, ROW.wave[0] + 14); }
  });
  if (sel) { g.fillStyle = 'rgba(245,193,75,.22)'; const x = xOf(sel.start); g.fillRect(x, ROW.thumbs[0], xOf(sel.end) - x, ROW.wave[1] - ROW.thumbs[0]); }
  if (markIn != null) { g.fillStyle = '#f5c14b'; g.fillRect(xOf(markIn), ROW.thumbs[0], 2, ROW.wave[1] - ROW.thumbs[0]); }
  // playhead
  g.fillStyle = '#fff'; g.fillRect(xOf(v.currentTime) - 0.5, 0, 2, H);

  // overview: the whole recording, cuts, the visible window
  const o = over.getContext('2d'); o.setTransform(dpr, 0, 0, dpr, 0, 0); o.clearRect(0, 0, W, 22);
  const ox = (t) => (t / d) * W;
  for (const s of rec.marks?.suggestions || []) { o.fillStyle = '#7a2028'; o.fillRect(ox(s.start), 16, Math.max(1, ox(s.end) - ox(s.start)), 6); }
  for (const c of cuts) { o.fillStyle = '#ff3b48'; o.fillRect(ox(c.start), 4, Math.max(1, ox(c.end) - ox(c.start)), 10); }
  o.strokeStyle = '#f5c14b'; o.strokeRect(ox(a) + 0.5, 0.5, Math.max(3, ox(b) - ox(a)) - 1, 21);
  o.fillStyle = '#fff'; o.fillRect(ox(v.currentTime), 0, 1.5, 22);
}
window.addEventListener('resize', draw);

over.onmousedown = (e) => {
  const move = (ev) => { const t = (ev.offsetX / over.clientWidth) * rec.info.duration, w = view[1] - view[0]; view = clampView(t - w / 2, t + w / 2); draw(); };
  move(e);
  over.onmousemove = (ev) => ev.buttons && move(ev);
};

tl.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) { const w = view[1] - view[0]; const dt = ((e.deltaX || e.deltaY) / tl.clientWidth) * w; view = clampView(view[0] + dt, view[1] + dt); draw(); }
  else zoom(e.deltaY > 0 ? 1.25 : 0.8, tOf(e.offsetX));
}, { passive: false });

// drag: an edge of a cut moves it; inside a cut selects it; elsewhere seeks and selects a range
tl.onmousedown = (e) => {
  const x0 = e.offsetX, t0 = tOf(x0);
  const edge = cuts.findIndex((c) => Math.abs(xOf(c.start) - x0) < 6 || Math.abs(xOf(c.end) - x0) < 6);
  // a click always moves the playhead; only a drag that starts on a cut's edge moves that edge
  const which = edge >= 0 ? (Math.abs(xOf(cuts[edge].start) - x0) < 6 ? 'start' : 'end') : null;
  const inside = cuts.findIndex((c) => t0 >= c.start && t0 <= c.end);
  selCut = inside; sel = null; seek(t0);
  let mode = null;   // decided once the mouse moves: 'edge' or 'range'
  const mm = (ev) => {
    const r = tl.getBoundingClientRect(), x = ev.clientX - r.left, t = tOf(x);
    if (!mode) { if (Math.abs(x - x0) <= 3) return; mode = edge >= 0 ? 'edge' : 'range'; if (mode === 'edge') pushUndo(); }
    if (mode === 'edge') { cuts[edge][which] = t; draw(); }
    else { sel = { start: Math.min(t0, t), end: Math.max(t0, t) }; selCut = -1; draw(); }
  };
  const mu = () => { window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); if (mode === 'edge') { normalize(); changed(); } };
  window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
};
tl.onmousemove = (e) => {
  const near = cuts.some((c) => Math.abs(xOf(c.start) - e.offsetX) < 6 || Math.abs(xOf(c.end) - e.offsetX) < 6);
  tl.style.cursor = near ? 'ew-resize' : 'crosshair';
};

// ── Versions and auto movies ──────────────────────────────────────────────────────────────────────
function fillVersions() {
  const s = $('ver');
  s.innerHTML = '';
  const list = rec.versions?.length ? rec.versions : [{ v: '', name: 'Main edit' }];
  if (!list.some((x) => x.v === '')) list.unshift({ v: '', name: 'Main edit' });
  for (const x of list) { const o = document.createElement('option'); o.value = x.v; o.textContent = (x.auto ? '🎬 ' : '') + (x.name || 'Main edit'); s.appendChild(o); }
  s.value = ver;
}
$('ver').onchange = async () => { await save(); open(rec.id, $('ver').value); };
// "10:20 pm" (needs clock times) or "7:59:44" in the file
function parseWhen(q) {
  q = String(q || '').trim().toLowerCase();
  let m;
  if ((m = q.match(/^(\d{1,2})(?::(\d\d))?\s*(am|pm)$/))) return offsetAt(Number(m[1]) % 12 + (m[3] === 'pm' ? 12 : 0), Number(m[2] || 0));
  if ((m = q.match(/^(?:(\d+):)?(\d{1,2}):(\d\d)$/))) return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return null;
}
$('aGo').onclick = async () => {
  const from = parseWhen($('aFrom').value), to = parseWhen($('aTo').value), len = Number($('aLen').value) || 10;
  if (from == null || to == null || to <= from) { $('aStat').textContent = 'Type times like 10:20 pm and 11:00 pm'; return; }
  $('aStat').textContent = 'Picking moments…';
  try {
    await save();
    const r = await api(`/api/rec/${rec.id}/auto`, { method: 'POST', body: JSON.stringify({ from, to, length: len * 60, style: $('aStyle').value }) });
    const name = `${$('aStyle').value === 'energy' ? 'Supercut' : 'Movie'} ${$('aFrom').value}-${$('aTo').value}`.replace(/\s+/g, ' ').slice(0, 60);
    const v = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) + '-' + Date.now().toString(36).slice(-4);
    await api(`/api/rec/${rec.id}/edit?v=${encodeURIComponent(v)}`, { method: 'PUT',
      body: JSON.stringify({ name, cuts: r.cuts, auto: { keeps: r.keeps, from, to, style: $('aStyle').value, length: len * 60 } }) });
    $('aStat').textContent = `${r.keeps.length} moments, ${fmt(r.length)}`;
    await open(rec.id, v);
    focusRange(from, to);
  } catch (e) { $('aStat').textContent = e.message; }
};

// ── Export ────────────────────────────────────────────────────────────────────────────────────────
async function doExport(mode) {
  await save();
  if (!cuts.length && !confirm('There are no cuts: export a full copy anyway?')) return;
  const url = mode === 'flow' ? 'flow' : 'export';
  try { showExport(await api(`/api/rec/${rec.id}/${url}`, { method: 'POST', body: JSON.stringify({ name: $('vname').value || 'Edit', mode, v: ver }) })); pollExport(); }
  catch (e) { $('xStat').textContent = e.message; }
}
$('xFast').onclick = () => doExport('fast'); $('xExact').onclick = () => doExport('exact'); $('xFlow').onclick = () => doExport('flow');
function showExport(x) {
  const busy = x && !x.done;
  $('xFast').disabled = $('xExact').disabled = $('xFlow').disabled = !!busy;
  $('flowRow').hidden = !rec?.edit?.auto;
  if (!x) { $('xStat').textContent = ''; return; }
  $('xStat').innerHTML = x.error ? `Export failed: ${x.error}`
    : x.done ? `✓ Exported to <b>Edits / ${x.file}</b>` : `Exporting ${x.file}… <progress max="1" value="${x.progress}"></progress>`;
  if (busy) pollExport();
}
let exportPoll;
function pollExport() {
  clearTimeout(exportPoll);
  const id = rec.id;
  exportPoll = setTimeout(async () => { if (rec?.id === id) showExport((await api(`/api/rec/${id}/info`)).export); }, 2000);
}

// ── Still shots & supercut ───────────────────────────────────────────────────────────────────────
// a time typed as "8:20 pm" (wall clock) or "1:23:45" (position in the file)
function parseWhen(q) {
  q = String(q || '').trim().toLowerCase(); let m;
  if ((m = q.match(/^(\d{1,2})(?::(\d\d))?\s*(am|pm)$/))) return offsetAt(Number(m[1]) % 12 + (m[3] === 'pm' ? 12 : 0), Number(m[2] || 0));
  if ((m = q.match(/^(?:(\d+):)?(\d{1,2}):(\d\d)$/))) return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return null;
}
// keep the first and last 10% of each still run, cut the middle 80%
const stillCutsOf = (runs) => runs.map((r) => ({ start: r.start + (r.end - r.start) * 0.1, end: r.end - (r.end - r.start) * 0.1 })).filter((c) => !covered(c));
function showStills(x) {
  const runs = x?.stills?.runs;
  if (runs) {
    const todo = stillCutsOf(runs), save = todo.reduce((t, c) => t + c.end - c.start, 0);
    $('stStat').innerHTML = !runs.length ? 'No long still shots found.'
      : todo.length ? `${runs.length} still shot${runs.length === 1 ? '' : 's'}. <button id="stCut" class="red">Shorten them 80% (−${fmt(save)})</button>`
      : `✓ ${runs.length} still shots shortened.`;
    const b = $('stCut'); if (b) b.onclick = () => { pushUndo(); cuts.push(...stillCutsOf(runs)); normalize(); changed(); showStills(x); };
    $('stFind').hidden = true; return;
  }
  const j = x?.stillsJob;
  if (j && !j.done) { $('stStat').innerHTML = `Looking for still shots… <progress max="1" value="${j.progress}"></progress>`; setTimeout(pollSmart, 3000); }
  else $('stStat').textContent = j?.error ? 'Could not look: ' + j.error : '';
}
function showSuper(j) {
  $('scGo').disabled = !!(j && !j.done);
  if (!j) return;
  $('scStat').innerHTML = j.error ? 'Supercut failed: ' + j.error
    : j.done ? `✓ ${j.clips} clips, ${fmt(j.length)} → <b>Edits / ${j.file}</b>`
    : `${j.stage === 'cutting' ? `Cutting ${j.clips} clips…` : 'Listening and watching…'} <progress max="1" value="${j.progress}"></progress>`;
  if (!j.done) setTimeout(pollSmart, 3000);
}
let smartBusy = false;
async function pollSmart() {
  if (!rec || smartBusy) return;
  smartBusy = true;
  try { const i = await api(`/api/rec/${rec.id}/info`); showStills(i); showSuper(i.supercut); } catch {}
  smartBusy = false;
}
$('stFind').onclick = async () => {
  try { await api(`/api/rec/${rec.id}/stills`, { method: 'POST' }); } catch (e) { $('stStat').textContent = e.message; return; }
  pollSmart();
};
$('scGo').onclick = async () => {
  const a = parseWhen($('scFrom').value), b = parseWhen($('scTo').value);
  if (a == null || b == null || b <= a) { $('scStat').textContent = 'Type a start and end like 8:20 pm and 9:20 pm (or 1:23:45).'; return; }
  await save();
  try {
    showSuper(await api(`/api/rec/${rec.id}/supercut`, { method: 'POST', body: JSON.stringify({
      start: a, end: b, maxLen: Number($('scLen').value) * 60, minClip: Number($('scMin').value), maxClip: Number($('scMax').value),
      useEdit: $('scEdit').checked, name: `${$('scFrom').value}-${$('scTo').value}`.replace(/\s+/g, '') }) }));
  } catch (e) { $('scStat').textContent = e.message; }
};

// ── Start ─────────────────────────────────────────────────────────────────────────────────────────
const qs = new URLSearchParams(location.search), r = qs.get('r');
r ? open(r, qs.get('v') || '').catch(() => showLibrary()) : showLibrary();
