// Snorke-detektor: ren logik uden browser-afhængigheder, så den kan testes i Node.
// Modtager 50 ms-frames med lydfeatures fra AudioWorklet og udsender lydhændelser.
//
// Et frame: { rms, lowRms, zcr }
//   rms    – RMS af signalet (efter 70 Hz highpass)
//   lowRms – RMS af båndet 70–450 Hz (hvor snorken ligger)
//   zcr    – nulgennemgange pr. sekund (lavt for snorken, højt for sus/tale)

export const DEFAULTS = {
  frameSec: 0.05,
  sensitivity: 10,      // dB over baggrundsstøj før noget tæller som lyd
  calibrationSec: 3,
  maxGapSec: 0.4,       // pauser kortere end dette samles i samme hændelse (ét snork deles ikke)
  blipSec: 0.2,         // kortere lyde …
  blipDb: 6,            // … der højst er så mange dB over tærsklen, er støjstumper
  maxEventSec: 6,       // længere lyde er ikke snorken (fx bil, tale)
  minSnoreSec: 0.25,
  maxSnoreSec: 4,
  minLowRatio: 0.45,    // andel af energien under 450 Hz
  maxZcr: 2500,
  // Mulige vejrtrækningspauser (apnø-mønster)
  minPauseSec: 10,      // stilhed midt i snorken på mindst 10 s
  maxPauseSec: 120,     // længere stilhed = snorken er bare stoppet
  boutWindowSec: 45,    // der skal være snorket lige før pausen …
  boutMinSnores: 3,     // … mindst så mange gange
  softDb: 4,            // svag lyd (fx stille vejrtrækning) = mere end 4 dB over baggrunden
  maxSoftRatio: 0.2,    // høres svag lyd i over 20 % af stilheden, trækker man vejret         // sus og tale har mange nulgennemgange
};

const db = (x) => 20 * Math.log10(Math.max(x, 1e-7));

export class SnoreDetector {
  constructor(opts = {}) {
    this.o = { ...DEFAULTS, ...opts };
    this.onEvent = opts.onEvent || (() => {});
    this.onPause = opts.onPause || (() => {});
    this.recentSnores = []; // { end, peak }
    this.lastAnyEnd = -1e9; // slut på seneste lyd af enhver slags
    this.quietN = 0;        // frames siden seneste lyd …
    this.softN = 0;         // … heraf med svag lyd
    this.t = 0;
    this.floor = null;
    this.calib = [];
    this.cur = null;
    this.gap = 0;
    this.lastSnoreEnd = -1e9;
    this.lastDb = -140;
  }

  set sensitivity(v) { this.o.sensitivity = v; }
  get sensitivity() { return this.o.sensitivity; }

  push(f) {
    const { frameSec } = this.o;
    this.t += frameSec;
    const d = db(f.rms);
    this.lastDb = d;

    if (this.floor === null) {
      this.calib.push(d);
      if (this.calib.length * frameSec >= this.o.calibrationSec) {
        const s = [...this.calib].sort((a, b) => a - b);
        this.floor = s[Math.floor(s.length * 0.3)];
      }
      return;
    }

    const loud = d > this.floor + this.o.sensitivity;

    if (loud) {
      if (!this.cur) this.cur = { start: this.t - frameSec, frames: [] };
      this.cur.frames.push({ rms: f.rms, lowRms: f.lowRms, zcr: f.zcr, db: d });
      this.gap = 0;
      // For lange lyde markeres som støj, men samles til det bliver stille igen
      if (this.t - this.cur.start > this.o.maxEventSec) this.cur.tooLong = true;
    } else {
      if (this.cur) {
        this.gap += frameSec;
        if (this.gap > this.o.maxGapSec) this._finish(this.t - this.gap);
      }
      this.quietN++;
      if (d > this.floor + this.o.softDb) this.softN++;
      this._adaptFloor(d);
    }
  }

  // Følg baggrundsstøjen: hurtigt ned, langsomt op (fx en ventilator der tændes)
  _adaptFloor(d) {
    const diff = d - this.floor;
    if (diff < 0) this.floor += diff * 0.05;
    else if (diff < 3) this.floor += diff * 0.01;
    else this.floor += diff * 0.003;
  }

  _finish(end) {
    const c = this.cur;
    const tooLong = !!(c && c.tooLong);
    this.cur = null;
    this.gap = 0;
    if (!c || !c.frames.length) return;
    let sumSq = 0, lowSq = 0, zcr = 0, peak = -140;
    for (const fr of c.frames) {
      sumSq += fr.rms * fr.rms;
      lowSq += fr.lowRms * fr.lowRms;
      zcr += fr.zcr;
      if (fr.db > peak) peak = fr.db;
    }
    const n = c.frames.length;
    const dur = Math.max(end - c.start, n * this.o.frameSec);
    const lowRatio = sumSq > 0 ? lowSq / sumSq : 0;
    const meanZcr = zcr / n;
    // Støjstumper (meget korte og svage) bliver ikke til hændelser. De tæller dog stadig
    // som lyd, så de ikke kan skjule sig i en "pause".
    if (!tooLong && dur < this.o.blipSec && peak - this.floor < this.o.sensitivity + this.o.blipDb) {
      this.lastAnyEnd = end; this.quietN = 0; this.softN = 0;
      return;
    }
    const sinceLast = c.start - this.lastSnoreEnd;
    const rhythmic = sinceLast > 1.5 && sinceLast < 10;

    const o = this.o;
    const durOk = !tooLong && dur >= o.minSnoreSec && dur <= o.maxSnoreSec;
    const lowOk = lowRatio >= o.minLowRatio;
    const zcrOk = meanZcr <= o.maxZcr;
    // Rytme (vejrtrækning hvert 2.–10. sek.) kan opveje lidt for høj zcr
    const isSnore = durOk && lowOk && (zcrOk || (rhythmic && meanZcr <= o.maxZcr * 1.6));
    const peakRel = peak - this.floor;
    this._checkPause(c.start, end, peakRel, isSnore);
    this.lastAnyEnd = end;
    this.quietN = 0; this.softN = 0;
    if (isSnore) {
      this.lastSnoreEnd = end;
      this.recentSnores.push({ end, peak: peakRel });
      if (this.recentSnores.length > 40) this.recentSnores.shift();
    }

    this.onEvent({
      start: c.start,
      end,
      dur,
      peakRel,
      lowRatio,
      zcr: meanZcr,
      rhythmic,
      isSnore,
    });
  }

  // Kaldes ved hver lyd. Hvis der har været stille i 10–120 s lige efter en
  // periode med snorken, er det et muligt stop i vejrtrækningen. Lyden der
  // afslutter stilheden (gisp/snøft) bruges til at vurdere hvor tydeligt det er.
  _checkPause(start, end, peakRel, isSnore) {
    const o = this.o;
    const pauseStart = this.lastSnoreEnd;
    const pause = start - pauseStart;
    if (pause < o.minPauseSec || pause > o.maxPauseSec) return;
    // Der må ikke have været andre lyde (fx vejrtrækning, der ikke lød som snork) siden snorket
    if (this.lastAnyEnd > pauseStart + 0.01) return;
    // Og stilheden skal være ægte: ikke svag vejrtrækning lige under tærsklen
    const softRatio = this.quietN ? this.softN / this.quietN : 0;
    if (softRatio > o.maxSoftRatio) return;
    const before = this.recentSnores.filter((r) => r.end <= pauseStart + 0.01 && r.end >= pauseStart - o.boutWindowSec);
    if (before.length < o.boutMinSnores) return;
    const peaks = before.map((r) => r.peak).sort((a, b) => a - b);
    const typical = peaks[Math.floor(peaks.length / 2)];
    // Tydelig: genoptagelsen (gisp/snøft på 0,3–6 s) er kraftigere end den typiske snork
    const strong = peakRel >= typical + 3 && end - start >= 0.3 && end - start <= 6;
    // En stille periode der ender med fx raslen (svag, ikke snork) er nok bare en vending
    if (!strong && !isSnore) return;
    this.onPause({ start: pauseStart, end: start, dur: pause, softRatio, recoveryEnd: end, recoveryPeak: peakRel, typicalPeak: typical, strong, recoveryIsSnore: isSnore });
    // Undgå at samme stilhed tælles to gange
    this.lastSnoreEnd = -1e9;
  }
}

// Genberegn pauser ud fra en gemt nats hændelser { t, d, p, s } (bruges til nætter
// optaget før v1.4.0). Samme regler som live – undtagen tjekket for svag lyd i
// stilheden, som kræver rå lyddata, der ikke gemmes.
export const PAUSE_LOGIC = 2;
export function pausesFromEvents(events, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  let lastSnoreEnd = -1e9, lastAnyEnd = -1e9;
  const recent = [], out = [];
  for (const e of events) {
    const start = e.t, end = e.t + e.d;
    const pause = start - lastSnoreEnd;
    if (pause >= o.minPauseSec && pause <= o.maxPauseSec && lastAnyEnd <= lastSnoreEnd + 0.01) {
      const before = recent.filter((r) => r.end <= lastSnoreEnd + 0.01 && r.end >= lastSnoreEnd - o.boutWindowSec);
      if (before.length >= o.boutMinSnores) {
        const peaks = before.map((r) => r.peak).sort((a, b) => a - b);
        const typical = peaks[Math.floor(peaks.length / 2)];
        const strong = e.p >= typical + 3 && e.d >= 0.3 && e.d <= 6;
        if (strong || e.s) {
          out.push({ t: +lastSnoreEnd.toFixed(1), d: +pause.toFixed(1), r: e.p, strong: strong ? 1 : 0 });
          lastSnoreEnd = -1e9;
        }
      }
    }
    if (e.s) { lastSnoreEnd = end; recent.push({ end, peak: e.p }); if (recent.length > 40) recent.shift(); }
    lastAnyEnd = end;
  }
  return out;
}
