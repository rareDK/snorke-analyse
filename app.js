import { SnoreDetector, pausesFromEvents, PAUSE_LOGIC } from './detector.js';

// Versionsnummer: hæves ved hver ændring. BUILD udfyldes automatisk ved udgivelse (commit + dato).
export const VERSION = '1.6.0';
const BUILD = '__BUILD__';
document.getElementById('version').textContent = `v${VERSION}` + (BUILD.startsWith('__') ? ' · lokal' : ` · ${BUILD}`);

// ---------- Indstillinger ----------
const settings = {
  get sensitivity() { return +(localStorage.getItem('sens') || 10); },
  set sensitivity(v) { localStorage.setItem('sens', v); },
  get keepClips() { return localStorage.getItem('keepClips') !== '0'; },
  set keepClips(v) { localStorage.setItem('keepClips', v ? '1' : '0'); },
};

// ---------- IndexedDB ----------
const dbp = new Promise((res, rej) => {
  const r = indexedDB.open('snorke', 1);
  r.onupgradeneeded = () => {
    const d = r.result;
    d.createObjectStore('sessions', { keyPath: 'id' });
    d.createObjectStore('clips', { keyPath: 'id' }).createIndex('session', 'sessionId');
  };
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
async function tx(store, mode, fn) {
  const d = await dbp;
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const out = fn(t.objectStore(store));
    t.oncomplete = () => res(out && 'result' in out ? out.result : out);
    t.onerror = () => rej(t.error);
  });
}
const put = (s, v) => tx(s, 'readwrite', (st) => st.put(v));
const del = (s, k) => tx(s, 'readwrite', (st) => st.delete(k));
const get = (s, k) => tx(s, 'readonly', (st) => st.get(k));
const all = (s) => tx(s, 'readonly', (st) => st.getAll());
const clipsFor = (id) => tx('clips', 'readonly', (st) => st.index('session').getAll(id));

// ---------- Hjælpere ----------
const $ = (s) => document.querySelector(s);
const pad = (n) => String(n).padStart(2, '0');
const clock = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const dur = (sec) => { const m = Math.round(sec / 60); return m >= 60 ? `${Math.floor(m / 60)} t ${m % 60} min` : `${m} min`; };
const dateLabel = (ms) => new Date(ms).toLocaleDateString('da-DK', { weekday: 'short', day: 'numeric', month: 'short' });
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function wav(samples, rate) {
  const buf = new ArrayBuffer(44 + samples.length * 2), v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); w(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, samples.length * 2, true);
  // Normaliser så svage klip kan høres
  let peak = 1e-4; for (const s of samples) peak = Math.max(peak, Math.abs(s));
  const g = Math.min(20, 0.9 / peak);
  samples.forEach((s, i) => v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s * g)) * 32767, true));
  return new Blob([buf], { type: 'audio/wav' });
}

// ---------- Mærker ----------
const PRESET_TAGS = ['Forkølet / tilstoppet', 'Allergi', 'Alkohol', 'Sent måltid', 'Sidelejet / pude', 'Næseplaster', 'Snorkeskinne', 'Næseskyl', 'Meget træt', 'Sovet alene'];
const ls = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const allTags = () => [...PRESET_TAGS, ...ls.get('customTags', [])];
let tonight = new Set(ls.get('tonightTags', []));

function chipRow(container, selected, onToggle) {
  container.innerHTML = '';
  for (const t of allTags()) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (selected.has(t) ? ' on' : '');
    b.textContent = t;
    b.onclick = () => {
      selected.has(t) ? selected.delete(t) : selected.add(t);
      b.classList.toggle('on', selected.has(t));
      onToggle();
    };
    container.appendChild(b);
  }
}
function renderTonight() {
  chipRow($('#tags-tonight'), tonight, () => ls.set('tonightTags', [...tonight]));
}
$('#tag-add').onsubmit = (ev) => {
  ev.preventDefault();
  const v = $('#tag-new').value.trim();
  if (!v) return;
  const custom = ls.get('customTags', []);
  if (!allTags().includes(v)) ls.set('customTags', [...custom, v]);
  tonight.add(v); ls.set('tonightTags', [...tonight]);
  $('#tag-new').value = '';
  renderTonight();
};

// ---------- Navigation ----------
function show(view) {
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  if (view === 'history') renderHistory();
  if (view === 'settings') renderSettings();
  scrollTo(0, 0);
}
document.querySelectorAll('nav button').forEach((b) => (b.onclick = () => show(b.dataset.view)));

// ---------- Optagelse ----------
let rec = null;

async function startNight() {
  const msg = $('#start-msg');
  msg.textContent = '';
  if (!navigator.mediaDevices?.getUserMedia) { msg.textContent = 'Browseren understøtter ikke mikrofon. Brug Chrome via https.'; return; }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
  } catch (e) {
    msg.textContent = 'Fik ikke adgang til mikrofonen: ' + e.message;
    return;
  }
  const ctx = new AudioContext();
  await ctx.audioWorklet.addModule('worklet.js');
  const node = new AudioWorkletNode(ctx, 'snore-features');
  const silent = ctx.createGain(); silent.gain.value = 0;
  ctx.createMediaStreamSource(stream).connect(node);
  node.connect(silent).connect(ctx.destination);

  const startedAt = Date.now();
  const session = {
    id: startedAt, startedAt, endedAt: null,
    sensitivity: settings.sensitivity,
    tags: [...tonight],
    pauseLogic: PAUSE_LOGIC,
    minutes: [], // pr. minut: { n, sumDb, maxDb, snoreSec, snoreN, otherN }
    events: [],  // { t, d, p, s } t=sek fra start, d=varighed, p=dB over baggrund, s=snork
    gaps: [],    // perioder hvor lyden var afbrudt { at, sec }
    pauses: [],  // mulige vejrtrækningspauser { t, d, r, strong } t=start, d=varighed, r=dB på gispet
    floorDb: null,
  };
  const outRate = Math.round(ctx.sampleRate / Math.max(1, Math.round(ctx.sampleRate / 16000)));
  const ring = []; // { t, pcm } – sidste ~50 sek lyd (så hele pauser kan gemmes)
  const clipIndex = []; // { id, p, kind }
  const LIMITS = { snore: 30, other: 40, pause: 60 };
  // Snork gemmes som perioder på 20 s (så rytmen kan høres), ikke som enkelte snork
  const PERIOD_SEC = 20;
  let snorePeriod = null;   // { a, b, p, n } under optagelse
  let lastPeriodStart = -1e9, lastSnoreAt = -1e9, lastOtherClip = -1e9;
  let audioSec = 0;

  const detector = new SnoreDetector({
    sensitivity: session.sensitivity,
    onEvent: (e) => onEvent(e),
    onPause: (p) => onPause(p),
  });

  function minute(i) {
    return (session.minutes[i] ||= { n: 0, sumDb: 0, maxDb: -140, snoreSec: 0, snoreN: 0, otherN: 0, pauseN: 0 });
  }

  function onEvent(e) {
    session.events.push({ t: +e.start.toFixed(2), d: +e.dur.toFixed(2), p: +e.peakRel.toFixed(1), s: e.isSnore ? 1 : 0 });
    const m = minute(Math.floor(e.start / 60));
    if (e.isSnore) { m.snoreSec += e.dur; m.snoreN++; } else m.otherN++;
    if (settings.keepClips) {
      if (e.isSnore) {
        if (snorePeriod && e.start < snorePeriod.b) { snorePeriod.n++; snorePeriod.p = Math.max(snorePeriod.p, e.peakRel); }
        else if (!snorePeriod && (e.start - lastSnoreAt > 60 || e.start - lastPeriodStart > 300)) {
          // ny periode: efter 1 min uden snork, eller hvert 5. min ved vedvarende snorken
          snorePeriod = { a: e.start - 1, b: e.start - 1 + PERIOD_SEC, p: e.peakRel, n: 1 };
          lastPeriodStart = e.start;
        }
        lastSnoreAt = e.end;
      } else if (e.dur >= 0.4 && e.start - lastOtherClip > 30) {
        lastOtherClip = e.start;
        saveClip({ kind: 'other', a: e.start - 0.4, b: e.end + 0.25, t: e.start, d: e.dur, p: e.peakRel });
      }
    }
  }
  function flushPeriod(force) {
    if (!snorePeriod || (!force && detector.t < snorePeriod.b + 0.3)) return;
    const sp = snorePeriod; snorePeriod = null;
    const b = Math.min(sp.b, detector.t);
    saveClip({ kind: 'snore', a: sp.a, b, t: sp.a, d: b - sp.a, p: sp.p, n: sp.n });
  }

  function onPause(p) {
    session.pauses.push({ t: +p.start.toFixed(1), d: +p.dur.toFixed(1), r: +p.recoveryPeak.toFixed(1), strong: p.strong ? 1 : 0 });
    minute(Math.floor(p.start / 60)).pauseN++;
    // Klip: lidt snorken før, hele stilheden og gispet (højst 45 s)
    if (settings.keepClips) saveClip({ kind: 'pause', a: Math.max(p.start - 3, p.recoveryEnd - 45), b: p.recoveryEnd + 0.25, t: p.start, d: p.dur, p: p.recoveryPeak, strong: p.strong });
  }

  async function saveClip(e) {
    const { a, b } = e;
    const parts = ring.filter((r) => r.t >= a && r.t - 0.05 <= b).map((r) => r.pcm);
    if (!parts.length) return;
    const len = parts.reduce((n, p) => n + p.length, 0);
    const pcm = new Float32Array(len); let o = 0;
    for (const p of parts) { pcm.set(p, o); o += p.length; }
    const clip = {
      id: `${session.id}-${e.kind}-${Math.round(e.t * 100)}`, sessionId: session.id,
      kind: e.kind, t: e.t, d: e.d, p: e.p, n: e.n || 0, s: e.kind === 'snore', strong: !!e.strong, label: null,
      blob: wav(pcm, outRate),
    };
    // Begræns antal: behold de kraftigste (for pauser: de længste)
    const score = (c) => (c.kind === 'pause' ? c.d : c.p);
    const same = clipIndex.filter((c) => c.kind === e.kind);
    if (same.length >= LIMITS[e.kind]) {
      const weakest = same.reduce((x, y) => (score(y) < score(x) ? y : x));
      if (score(weakest) >= score(clip)) return;
      clipIndex.splice(clipIndex.indexOf(weakest), 1);
      del('clips', weakest.id).catch(() => {});
    }
    clipIndex.push({ id: clip.id, p: clip.p, d: clip.d, kind: clip.kind });
    put('clips', clip).catch((err) => console.warn('Klip ikke gemt', err));
  }
  node.port.onmessage = ({ data }) => {
    if (data.type !== 'frame') return;
    audioSec += 0.05;
    detector.push(data);
    ring.push({ t: detector.t - 0.05, pcm: data.pcm });
    while (ring.length && ring[0].t < detector.t - 50) ring.shift();
    flushPeriod(false);
    if (detector.floor !== null) {
      const m = minute(Math.floor(detector.t / 60));
      m.n++; m.sumDb += detector.lastDb; if (detector.lastDb > m.maxDb) m.maxDb = detector.lastDb;
    }
  };

  // Hold skærmen tændt – Android kan ellers stoppe mikrofonen
  let wakeLock = null;
  const lock = async () => { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {} };
  await lock();
  const onVis = () => { if (document.visibilityState === 'visible') { lock(); ctx.resume(); } };
  document.addEventListener('visibilitychange', onVis);

  // Tjek om lyden er gået i stå (fx hvis browseren blev sat på pause)
  let lastWall = Date.now(), lastAudio = 0;
  const tick = setInterval(() => {
    const now = Date.now();
    const wallDelta = (now - lastWall) / 1000, audioDelta = audioSec - lastAudio;
    if (wallDelta - audioDelta > 20) session.gaps.push({ at: lastAudio, sec: Math.round(wallDelta - audioDelta) });
    lastWall = now; lastAudio = audioSec;
    if (ctx.state === 'suspended') ctx.resume();
    updateNight();
  }, 5000);
  const autosave = setInterval(() => { session.floorDb = detector.floor; put('sessions', snapshot()); }, 60000);

  const snapshot = () => ({ ...session, minutes: Array.from(session.minutes, (m) => m || null), endedAt: session.endedAt || Date.now(), audioSec });

  function updateNight() {
    $('#night-clock').textContent = clock(Date.now());
    const snores = session.events.filter((e) => e.s);
    $('#night-sub').textContent = detector.floor === null ? 'Kalibrerer… vær stille et øjeblik'
      : `Optager siden ${clock(startedAt)} · ${dur(audioSec)}`;
    $('#night-stats').textContent = detector.floor === null ? '' :
      `${snores.length} snork · ${session.pauses.length} mulige pauser`;
    $('#night-warn').textContent = session.gaps.length
      ? `Optagelsen har været afbrudt ${session.gaps.length} gang(e). Lad skærmen være tændt og appen åben.` : '';
  }
  const meter = setInterval(() => {
    if (detector.floor === null || $('#night').classList.contains('deep')) return;
    const lo = detector.floor - 10, hi = detector.floor + 40;
    const pct = (v) => Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100));
    $('#meter-bar').style.width = pct(detector.lastDb) + '%';
    $('#meter-thr').style.left = pct(detector.floor + detector.sensitivity) + '%';
  }, 200);

  rec = {
    async stop() {
      clearInterval(tick); clearInterval(autosave); clearInterval(meter);
      document.removeEventListener('visibilitychange', onVis);
      if (detector.cur) detector._finish(detector.t);
      flushPeriod(true);
      stream.getTracks().forEach((t) => t.stop());
      await ctx.close();
      try { await wakeLock?.release(); } catch {}
      session.endedAt = Date.now();
      session.floorDb = detector.floor;
      const s = snapshot();
      await put('sessions', s);
      return s;
    },
  };

  $('#night').hidden = false;
  updateNight();
  oled.start();
}

// Natskærm optimeret til OLED (fx Samsung Galaxy): fuldskærm, sort, lille dæmpet ur
// der flytter sig, så intet brænder ind. Tryk viser status i 20 sek.
const oled = {
  timer: null, mover: null,
  start() {
    const el = $('#night');
    document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
    el.onclick = (ev) => { if (ev.target.id !== 'btn-stop') this.wake(); };
    this.wake();
    this.mover = setInterval(() => this.move(), 60000);
  },
  wake() {
    const el = $('#night');
    el.classList.remove('deep');
    $('#night-clock').style.left = $('#night-clock').style.top = '';
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { el.classList.add('deep'); this.move(); }, 20000);
  },
  move() {
    const c = $('#night-clock');
    if (!$('#night').classList.contains('deep')) return;
    c.style.left = 10 + Math.random() * 50 + '%';
    c.style.top = 10 + Math.random() * 70 + '%';
  },
  stop() {
    clearTimeout(this.timer); clearInterval(this.mover);
    $('#night').classList.remove('deep');
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  },
};

$('#btn-start').onclick = () => startNight();
$('#btn-stop').onclick = async () => {
  if (!rec) return;
  const s = await rec.stop();
  rec = null;
  oled.stop();
  tonight = new Set(); ls.set('tonightTags', []); renderTonight();
  $('#night').hidden = true;
  openReport(s.id);
};

// ---------- Analyse ----------
function summarize(s) {
  const total = s.audioSec || (s.endedAt - s.startedAt) / 1000;
  const snores = s.events.filter((e) => e.s);
  const snoreSec = snores.reduce((n, e) => n + e.d, 0);
  const hours = Math.max(total / 3600, 1 / 60);
  // Snorkeperioder: minutter med mindst 3 snork
  const activeMin = Math.min(Math.ceil(total / 60), s.minutes.filter((m) => m && m.snoreN >= 3).length);
  const peak = snores.reduce((x, e) => Math.max(x, e.p), 0);
  const gapSec = (s.gaps || []).reduce((n, g) => n + g.sec, 0);
  const pauses = s.pauses || [];
  const strong = pauses.filter((p) => p.strong);
  const pauseInfo = {
    pauses: pauses.length, strong: strong.length,
    strongPerHour: strong.length / hours,
    longest: pauses.reduce((x, p) => Math.max(x, p.d), 0),
  };
  return { ...pauseInfo, total, snores: snores.length, snoreSec, perHour: snores.length / hours, activeMin, pct: Math.min(100, (activeMin * 60 / total) * 100), peak, gapSec };
}

function drawChart(canvas, s) {
  const dpr = devicePixelRatio || 1;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  canvas.width = W * dpr; canvas.height = H * dpr;
  const g = canvas.getContext('2d'); g.scale(dpr, dpr);
  const css = getComputedStyle(document.documentElement);
  const col = (n) => css.getPropertyValue(n).trim();
  const padL = 30, padB = 22, w = W - padL - 6, h = H - padB - 8;
  const mins = Math.max(1, Math.ceil((s.audioSec || 60) / 60));
  const bucket = mins > 180 ? 10 : mins > 60 ? 5 : 1;
  const nb = Math.ceil(mins / bucket);
  g.font = '11px system-ui'; g.fillStyle = col('--muted'); g.strokeStyle = col('--line');
  // akser
  for (const p of [0, 50, 100]) {
    const y = 8 + h - (p / 100) * h;
    g.beginPath(); g.moveTo(padL, y); g.lineTo(padL + w, y); g.stroke();
    g.fillText(p + '%', 0, y + 4);
  }
  // søjler: andel af tiden med snorken
  const bw = w / nb;
  g.fillStyle = col('--snore');
  for (let b = 0; b < nb; b++) {
    let sec = 0;
    for (let i = b * bucket; i < (b + 1) * bucket; i++) sec += s.minutes[i]?.snoreSec || 0;
    const frac = Math.min(1, sec / (bucket * 60) * 2.5); // ~40 % lyd = konstant snorken
    if (frac > 0) g.fillRect(padL + b * bw + 0.5, 8 + h - frac * h, Math.max(1, bw - 1), frac * h);
  }
  // linje: gennemsnitligt lydniveau over baggrund
  if (s.floorDb != null) {
    g.strokeStyle = col('--accent'); g.lineWidth = 1.5; g.beginPath();
    let first = true;
    for (let b = 0; b < nb; b++) {
      let n = 0, sum = 0;
      for (let i = b * bucket; i < (b + 1) * bucket; i++) { const m = s.minutes[i]; if (m?.n) { n += m.n; sum += m.sumDb; } }
      if (!n) continue;
      const rel = Math.max(0, Math.min(30, sum / n - s.floorDb)) / 30;
      const x = padL + b * bw + bw / 2, y = 8 + h - rel * h;
      first ? g.moveTo(x, y) : g.lineTo(x, y); first = false;
    }
    g.stroke();
  }
  // røde streger: mulige pauser
  for (const p of s.pauses || []) {
    const x = padL + (p.t / 60 / mins) * w;
    g.fillStyle = p.strong ? col('--bad') : 'rgba(255,107,107,.45)';
    g.fillRect(x - 1, 8, 2, 10);
  }
  // tidsakse
  g.fillStyle = col('--muted');
  const ticks = Math.min(6, nb);
  for (let k = 0; k <= ticks; k++) {
    const minAt = (k / ticks) * mins;
    const x = padL + (minAt / mins) * w;
    const label = clock(s.startedAt + minAt * 60000);
    g.fillText(label, Math.min(Math.max(padL, x - 14), W - 32), H - 6);
  }
}

function pauseCard(sum) {
  const rate = sum.strongPerHour;
  const level = sum.total < 3 * 3600 ? { cls: '', txt: 'Optag mindst 3–4 timer, før tallet siger noget.' }
    : rate < 5 ? { cls: 'ok', txt: 'Få tydelige pauser. Det taler imod udtalt søvnapnø, men udelukker det ikke – appen ser kun pauser midt i snorken.' }
    : rate < 15 ? { cls: 'warn', txt: 'En del tydelige pauser. Lyt til klippene, og tal med din læge om en søvnregistrering.' }
    : { cls: 'bad', txt: 'Mange tydelige pauser. Tal med din læge om en søvnregistrering – særligt hvis du også er træt om dagen.' };
  return `<div class="card">
    <h3>Mulige vejrtrækningspauser</h3>
    <div class="grid">
      <div class="stat"><b>${rate.toFixed(1)}</b><span>Tydelige pr. time</span></div>
      <div class="stat"><b>${sum.strong}<small class="muted"> / ${sum.pauses}</small></b><span>Tydelige / alle</span></div>
      <div class="stat"><b>${Math.round(sum.longest)} s</b><span>Længste pause</span></div>
    </div>
    <div class="note ${level.cls}">${level.txt}</div>
    <p class="muted small">En pause er ≥ 10 s stilhed midt i snorken. "Tydelig" = den slutter med et gisp/snøft, der er kraftigere end dine almindelige snork. Det er et fingerpeg, ikke en diagnose – kun en søvnregistrering med iltmåling kan vise søvnapnø.</p>
  </div>`;
}

// Nætter optaget med ældre version: genberegn pauser og fjern forkerte pause-klip
async function upgradeSession(s) {
  if ((s.pauseLogic || 1) >= PAUSE_LOGIC) return s;
  s.pauses = pausesFromEvents(s.events || []);
  s.pauseLogic = PAUSE_LOGIC;
  s.minutes = (s.minutes || []).map((m) => (m ? { ...m, pauseN: 0 } : m));
  for (const p of s.pauses) { const m = s.minutes[Math.floor(p.t / 60)]; if (m) m.pauseN++; }
  const keep = new Set(s.pauses.map((p) => Math.round(p.t)));
  for (const c of await clipsFor(s.id)) {
    if (c.kind === 'pause' && !keep.has(Math.round(c.t))) await del('clips', c.id);
  }
  await put('sessions', s);
  return s;
}
async function upgradeAll() {
  for (const s of await all('sessions')) await upgradeSession(s);
}

async function openReport(id) {
  let s = await get('sessions', id);
  if (!s) return show('home');
  s = await upgradeSession(s);
  const clips = (await clipsFor(id)).sort((a, b) => a.t - b.t);
  const sum = summarize(s);
  clips.forEach((c) => (c.kind ||= c.s ? 'snore' : 'other'));
  // For pauser betyder ✓ "ja, lyder som stop i vejrtrækningen" – detektoren mente ja
  const said = (c) => (c.kind === 'pause' ? true : c.s);
  const labeled = clips.filter((c) => c.label !== null && c.label !== undefined);
  const agree = labeled.filter((c) => c.label === said(c)).length;

  $('#report').innerHTML = `
    <div class="card">
      <h2>${esc(dateLabel(s.startedAt))}</h2>
      <p class="muted small">${clock(s.startedAt)}–${clock(s.endedAt)} · følsomhed ${s.sensitivity} dB</p>
      <div class="grid">
        <div class="stat"><b>${dur(sum.total)}</b><span>Optaget</span></div>
        <div class="stat"><b>${dur(sum.activeMin * 60)}</b><span>Med snorken (${Math.round(sum.pct)} %)</span></div>
        <div class="stat"><b>${sum.snores}</b><span>Snork i alt · ${Math.round(sum.perHour)} pr. time</span></div>
        <div class="stat"><b>${Math.round(sum.peak)} dB</b><span>Højeste over baggrund</span></div>
      </div>
      ${sum.gapSec > 60 ? `<div class="note">Optagelsen var afbrudt i ca. ${dur(sum.gapSec)}. Tallene dækker kun den tid, der blev optaget.</div>` : ''}
      <div id="report-tags" class="chips left"></div>
      <canvas id="chart"></canvas>
      <div class="legend"><span><i style="background:var(--snore)"></i>Snorken</span><span><i style="background:var(--accent)"></i>Lydniveau</span><span><i style="background:var(--bad)"></i>Mulig pause</span></div>
    </div>
    ${pauseCard(sum)}
    <div class="card">
      <h3>Lydklip (${clips.length})</h3>
      <div class="row filters">
        <button class="btn sel" data-f="all">Alle</button>
        <button class="btn" data-f="pause">Pauser</button>
        <button class="btn" data-f="snore">Snork</button>
        <button class="btn" data-f="other">Andet</button>
      </div>
      <p class="muted small">Lyt og marker om det var snorken. ${labeled.length ? `Detektoren havde ret i ${agree} af ${labeled.length} markerede.` : 'Dine markeringer viser, om følsomheden skal justeres.'}</p>
      <div id="clips">${clips.length ? '' : '<p class="muted small">Ingen klip gemt.</p>'}</div>
    </div>
    <div class="row">
      <button class="btn" id="btn-export">Eksportér data (JSON)</button>
      <button class="btn danger" id="btn-delete">Slet nat</button>
    </div>`;

  const sel = new Set(s.tags || []);
  chipRow($('#report-tags'), sel, () => { s.tags = [...sel]; put('sessions', s); });

  const list = $('#clips');
  const urls = [];
  let playing = null;
  for (const c of clips) {
    const el = document.createElement('div');
    el.className = 'clip';
    el.dataset.kind = c.kind;
    const tag = c.kind === 'pause' ? `<span class="tag pause">pause ${Math.round(c.d)} s${c.strong ? ' + gisp' : ''}</span>`
      : c.n ? `<span class="tag snore">snorkeperiode</span>`
      : `<span class="tag ${c.s ? 'snore' : ''}">${c.s ? 'snork' : 'anden lyd'}</span>`;
    const info = c.kind === 'pause' ? 'Snorken → stilhed → genoptagelse'
      : c.n ? `${Math.round(c.d)} s · ${c.n} snork · op til ${Math.round(c.p)} dB`
      : `${c.d.toFixed(1)} s · ${Math.round(c.p)} dB`;
    el.innerHTML = `
      <button class="icon play" aria-label="Afspil">▶</button>
      <div class="meta">${clock(s.startedAt + c.t * 1000)} ${tag}
        <small>${info}</small></div>
      <button class="icon yes ${c.label === true ? 'on' : ''}" aria-label="Snorken">✓</button>
      <button class="icon no ${c.label === false ? 'on' : ''}" aria-label="Ikke snorken">✗</button>`;
    const url = URL.createObjectURL(c.blob); urls.push(url);
    el.querySelector('.play').onclick = () => {
      playing?.pause();
      playing = new Audio(url); playing.play();
    };
    const setLabel = async (v) => {
      c.label = c.label === v ? null : v;
      await put('clips', c);
      el.querySelector('.yes').classList.toggle('on', c.label === true);
      el.querySelector('.no').classList.toggle('on', c.label === false);
    };
    el.querySelector('.yes').onclick = () => setLabel(true);
    el.querySelector('.no').onclick = () => setLabel(false);
    list.appendChild(el);
  }

  document.querySelectorAll('.filters .btn').forEach((b) => (b.onclick = () => {
    document.querySelectorAll('.filters .btn').forEach((x) => x.classList.toggle('sel', x === b));
    list.querySelectorAll('.clip').forEach((el) => (el.hidden = b.dataset.f !== 'all' && el.dataset.kind !== b.dataset.f));
  }));

  $('#btn-export').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify({ ...s, summary: sum }, null, 1)], { type: 'application/json' }));
    a.download = `snorken-${new Date(s.startedAt).toISOString().slice(0, 10)}.json`;
    a.click();
  };
  $('#btn-delete').onclick = async () => {
    if (!confirm('Slet denne nat og alle lydklip?')) return;
    for (const c of clips) await del('clips', c.id);
    await del('sessions', id);
    urls.forEach(URL.revokeObjectURL);
    show('history');
  };

  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-report'));
  document.querySelectorAll('nav button').forEach((b) => b.classList.remove('active'));
  scrollTo(0, 0);
  requestAnimationFrame(() => drawChart($('#chart'), s));
}

async function renderHistory() {
  const sessions = (await all('sessions')).sort((a, b) => b.startedAt - a.startedAt);
  const el = $('#history-list');
  if (!sessions.length) { el.innerHTML = '<div class="card muted">Ingen nætter optaget endnu.</div>'; return; }
  renderCompare(sessions);
  el.innerHTML = '';
  for (const s of sessions) {
    const sum = summarize(s);
    const card = document.createElement('div');
    card.className = 'card hist';
    const tagHtml = (s.tags || []).map((t) => `<span class="chip small">${esc(t)}</span>`).join('');
    card.innerHTML = `<div><b>${esc(dateLabel(s.startedAt))}</b><div class="muted small">${dur(sum.total)} · ${Math.round(sum.perHour)} snork/t</div>${tagHtml ? `<div class="chips left">${tagHtml}</div>` : ''}</div>
      <div style="text-align:right"><b style="color:var(--snore)">${Math.round(sum.pct)} %</b><div class="muted small">snorketid · ${sum.strongPerHour.toFixed(1)} pauser/t</div></div>`;
    card.onclick = () => openReport(s.id);
    el.appendChild(card);
  }
}

// Sammenlign snorketid for nætter med og uden hvert mærke
function renderCompare(sessions) {
  const box = $('#compare');
  const nights = sessions.filter((s) => (s.audioSec || 0) >= 2 * 3600).map((s) => ({ tags: new Set(s.tags || []), pct: summarize(s).pct }));
  if (nights.length < 2) {
    box.innerHTML = '<div class="card muted small">Sammenligning af mærker vises, når du har mindst 2 nætter på over 2 timer.</div>';
    return;
  }
  const avg = (a) => a.reduce((n, x) => n + x.pct, 0) / a.length;
  const rows = [];
  for (const t of allTags()) {
    const w = nights.filter((n) => n.tags.has(t)), wo = nights.filter((n) => !n.tags.has(t));
    if (!w.length || !wo.length) continue;
    const diff = avg(w) - avg(wo);
    rows.push({ t, n: w.length, a: avg(w), b: avg(wo), diff });
  }
  rows.sort((x, y) => x.diff - y.diff);
  box.innerHTML = `<div class="card"><h3>Hvad gør en forskel?</h3>
    ${rows.length ? `<div class="cmp"><span class="h">Mærke (nætter)</span><span class="h num">Med</span><span class="h num">Uden</span>
    ${rows.map((r) => `<span>${esc(r.t)} <span class="muted">(${r.n})</span></span>
      <span class="num ${r.diff < -3 ? 'better' : r.diff > 3 ? 'worse' : ''}">${Math.round(r.a)} %</span><span class="num muted">${Math.round(r.b)} %</span>`).join('')}</div>
    <p class="muted small">Andel af natten med snorken. Grøn = mindre snorken med mærket, rød = mere. Få nætter giver usikre tal – kig efter mønstre over 1–2 uger.</p>`
    : '<p class="muted small">Sæt mærker på dine nætter for at se forskelle. Et mærke skal både have nætter med og uden.</p>'}</div>`;
}

async function renderLastNight() {
  const sessions = (await all('sessions')).sort((a, b) => b.startedAt - a.startedAt);
  const s = sessions[0];
  if (!s) return;
  const sum = summarize(s);
  $('#last-night').innerHTML = `<div class="card hist" id="last-card"><div><span class="muted small">Seneste nat</span><br><b>${esc(dateLabel(s.startedAt))}</b></div>
    <div style="text-align:right"><b style="color:var(--snore)">${dur(sum.activeMin * 60)}</b><div class="muted small">snorken</div></div></div>`;
  $('#last-card').onclick = () => openReport(s.id);
}

async function renderSettings() {
  const r = $('#sens');
  r.value = settings.sensitivity; $('#sens-val').textContent = r.value + ' dB';
  r.oninput = () => { settings.sensitivity = r.value; $('#sens-val').textContent = r.value + ' dB'; };
  const k = $('#keep-clips');
  k.checked = settings.keepClips; k.onchange = () => (settings.keepClips = k.checked);
  if (navigator.storage?.estimate) {
    const e = await navigator.storage.estimate();
    $('#storage-info').textContent = `Lagerforbrug: ${(e.usage / 1e6).toFixed(1)} MB`;
  }
}

upgradeAll().then(renderLastNight);
renderTonight();
navigator.storage?.persist?.();
if ('serviceWorker' in navigator) {
  // updateViaCache: 'none' = tjek altid for ny sw.js; ved ny version genindlæses siden automatisk
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update(); });
  });
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloaded && !rec) { reloaded = true; location.reload(); }
  });
}
