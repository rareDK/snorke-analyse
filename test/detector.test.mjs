// Kør: node test/detector.test.mjs
// Kører den rigtige worklet-kode på syntetisk lyd og tjekker detektoren.
import { readFileSync } from 'node:fs';
import { SnoreDetector } from '../detector.js';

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
const events = [];
const det = new SnoreDetector({ onEvent: (e) => events.push(e) });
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
console.log('OK');
