// Kør: node test/detector.test.mjs
// Kører den rigtige worklet-kode på syntetisk lyd og tjekker detektoren.
import { readFileSync } from 'node:fs';
import { SnoreDetector, pausesFromEvents } from '../detector.js';

const SR = 48000;
let Proc;
const src = readFileSync(new URL('../worklet.js', import.meta.url), 'utf8');
new Function('AudioWorkletProcessor', 'sampleRate', 'registerProcessor', src)(
  class { constructor() { this.port = { postMessage: (m) => this.onMsg && this.onMsg(m) }; } },
  SR,
  (_n, c) => { Proc = c; },
);

let seed = 1;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;

function makeNight(sec) {
  const x = new Float32Array(sec * SR);
  for (let i = 0; i < x.length; i++) x[i] = rnd() * 0.002; // svag baggrund
  const truth = [];
  const add = (t0, dur, fn, label) => {
    truth.push({ t0, dur, label });
    const a = Math.floor(t0 * SR), b = Math.min(x.length, Math.floor((t0 + dur) * SR));
    for (let i = a; i < b; i++) {
      const t = (i - a) / SR, env = Math.sin((Math.PI * t) / dur);
      x[i] += env * fn(t, i);
    }
  };
  // 30 snork: 1,2 s, grundtone ~95 Hz med overtoner, hvert 4. sekund
  for (let k = 0; k < 30; k++) {
    const f = 90 + 10 * Math.sin(k);
    add(10 + k * 4, 1.2, (t) =>
      0.08 * (Math.sin(2 * Math.PI * f * t) + 0.5 * Math.sin(4 * Math.PI * f * t) + 0.25 * Math.sin(6 * Math.PI * f * t)) + 0.01 * rnd(),
      'snore');
  }
  // Støj der IKKE er snorken
  add(140, 2.5, () => 0.05 * rnd(), 'hiss');            // sus / dyne
  add(150, 0.08, () => 0.4 * rnd(), 'knock');           // bank
  add(160, 8, (t) => 0.06 * Math.sin(2 * Math.PI * 120 * t), 'long'); // lang brum (fx bil)
  add(175, 1.5, (t) => 0.05 * Math.sin(2 * Math.PI * 1800 * t) * (1 + rnd() * 0.3), 'beep');
  return { x, truth };
}

const { x, truth } = makeNight(190);
const pauses = [];
const events = [];
const det = new SnoreDetector({ onEvent: (e) => events.push(e), onPause: (p) => pauses.push(p) });
const p = new Proc();
let frames = 0, pcmSamples = 0, outRate = 0;
p.onMsg = (m) => {
  if (m.type === 'init') outRate = m.outRate;
  if (m.type === 'frame') { frames++; pcmSamples += m.pcm.length; det.push(m); }
};
// constructor sends init before onMsg is attached; read outRate directly
outRate = p.outRate;
for (let i = 0; i < x.length; i += 128) p.process([[x.subarray(i, i + 128)]]);

const label = (e) => truth.find((t) => e.start < t.t0 + t.dur + 0.3 && e.end > t.t0 - 0.3)?.label || 'none';
const tally = {};
for (const e of events) {
  const k = `${label(e)}:${e.isSnore ? 'SNORK' : 'ikke'}`;
  tally[k] = (tally[k] || 0) + 1;
}
console.log('frames', frames, 'pcm rate ≈', Math.round(pcmSamples / (x.length / SR)), 'outRate', outRate);
console.log('floor dBFS', det.floor.toFixed(1));
console.log(tally);
const sample = events.find((e) => label(e) === 'snore');
console.log('eksempel snork', sample);

const snoreHits = events.filter((e) => e.isSnore && label(e) === 'snore').length;
const falsePos = events.filter((e) => e.isSnore && label(e) !== 'snore').length;
console.log({ snoreHits, falsePos });
if (snoreHits < 27 || falsePos > 0) { console.error('FEJL'); process.exit(1); }
if (pauses.length) { console.error('FEJL: pauser i nat uden apnø', pauses); process.exit(1); }
console.log('OK snork');

// ---- Scenarie 2: apnø-mønster ----
// snork hvert 4. s, så 20 s stilhed + gisp, snork igen, 6 s pause (skal IKKE tælle),
// snork, til sidst stilhed i 3 min (snorken stopper – skal IKKE tælle).
function apneaNight() {
  const sec = 330, y = new Float32Array(sec * SR);
  for (let i = 0; i < y.length; i++) y[i] = rnd() * 0.002;
  const put = (t0, dur, fn) => {
    const a = Math.floor(t0 * SR), b = Math.min(y.length, Math.floor((t0 + dur) * SR));
    for (let i = a; i < b; i++) { const t = (i - a) / SR; y[i] += Math.sin((Math.PI * t) / dur) * fn(t); }
  };
  const snore = (t0) => put(t0, 1.2, (t) => 0.08 * (Math.sin(2 * Math.PI * 95 * t) + 0.5 * Math.sin(4 * Math.PI * 95 * t)));
  const gasp = (t0) => put(t0, 0.9, (t) => 0.25 * (Math.sin(2 * Math.PI * 110 * t) + 0.4 * Math.sin(4 * Math.PI * 110 * t)) + 0.05 * rnd());
  let t = 5;
  for (let k = 0; k < 6; k++, t += 4) snore(t);   // 5..25
  t += 20 - 4; gasp(t); t += 4;                   // pause ~ 20 s, gisp
  for (let k = 0; k < 6; k++, t += 4) snore(t);
  t += 2; for (let k = 0; k < 6; k++, t += 4) snore(t); // 6 s pause
  t += 30 - 4; gasp(t); t += 4;                   // pause ~ 30 s
  for (let k = 0; k < 6; k++, t += 4) snore(t);
  // derefter stilhed til slut (> 120 s)
  return y;
}
const y = apneaNight();
const p2 = [], e2 = [];
const det2 = new SnoreDetector({ onEvent: (e) => e2.push(e), onPause: (p) => p2.push(p) });
const proc2 = new Proc();
proc2.onMsg = (m) => m.type === 'frame' && det2.push(m);
for (let i = 0; i < y.length; i += 128) proc2.process([[y.subarray(i, i + 128)]]);
console.log('pauser:', p2.map((p) => `${p.start.toFixed(1)}s +${p.dur.toFixed(1)}s ${p.strong ? 'tydelig' : 'svag'}`));
if (p2.length !== 2 || !p2.every((p) => p.strong) || Math.abs(p2[0].dur - 19.2) > 1.5 || Math.abs(p2[1].dur - 29.2) > 1.5) {
  console.error('FEJL: forventede 2 tydelige pauser på ca. 19 og 29 s'); process.exit(1);
}
console.log('OK pauser');

// ---- Scenarie 3: snork → 20 s med vejrtrækning (ikke snork) → gisp. Skal IKKE tælle ----
function breathingNight(kind) {
  const y = new Float32Array(90 * SR);
  for (let i = 0; i < y.length; i++) y[i] = rnd() * 0.002;
  const put = (t0, dur, fn) => {
    const a = Math.floor(t0 * SR), b = Math.min(y.length, Math.floor((t0 + dur) * SR));
    for (let i = a; i < b; i++) { const t = (i - a) / SR; y[i] += Math.sin((Math.PI * t) / dur) * fn(t); }
  };
  for (let k = 0; k < 6; k++) put(5 + k * 4, 1.2, (t) => 0.08 * (Math.sin(2 * Math.PI * 95 * t) + 0.5 * Math.sin(4 * Math.PI * 95 * t)));
  // tydelig vejrtrækning (sus, over tærsklen) eller svag (lige under tærsklen)
  const amp = kind === 'loud' ? 0.02 : 0.0045;
  for (let k = 0; k < 5; k++) put(28 + k * 4, 1.5, () => amp * rnd());
  put(48, 0.9, (t) => 0.25 * Math.sin(2 * Math.PI * 110 * t) + 0.05 * rnd());
  for (let k = 0; k < 4; k++) put(52 + k * 4, 1.2, (t) => 0.08 * Math.sin(2 * Math.PI * 95 * t));
  return y;
}
for (const kind of ['loud', 'soft']) {
  const y3 = breathingNight(kind), p3 = [];
  const d3 = new SnoreDetector({ onPause: (p) => p3.push(p) });
  const pr3 = new Proc(); pr3.onMsg = (m) => m.type === 'frame' && d3.push(m);
  for (let i = 0; i < y3.length; i += 128) pr3.process([[y3.subarray(i, i + 128)]]);
  if (p3.length) { console.error(`FEJL: vejrtrækning (${kind}) talt som pause`, p3); process.exit(1); }
}
console.log('OK vejrtrækning er ikke pause');

// ---- Genberegning fra gemte hændelser skal give samme pauser som live ----
{
  const evs = [], live = [];
  const d4 = new SnoreDetector({ onEvent: (e) => evs.push({ t: e.start, d: e.dur, p: e.peakRel, s: e.isSnore ? 1 : 0 }), onPause: (p) => live.push(p) });
  const pr4 = new Proc(); pr4.onMsg = (m) => m.type === 'frame' && d4.push(m);
  for (let i = 0; i < y.length; i += 128) pr4.process([[y.subarray(i, i + 128)]]);
  const re = pausesFromEvents(evs);
  // Gammel fejl: "vejrtrækning" (ikke-snork-lyde) i pausen må ikke give pause
  const fake = [0, 4, 8, 12].map((t) => ({ t, d: 1, p: 30, s: 1 }))
    .concat([16, 20, 24].map((t) => ({ t, d: 1, p: 15, s: 0 })), [{ t: 28, d: 1, p: 40, s: 0 }]);
  if (re.length !== live.length || pausesFromEvents(fake).length) { console.error('FEJL genberegning', re, live); process.exit(1); }
  console.log('OK genberegning');
}
