// AudioWorklet: regner features for hvert 50 ms-frame og sender
// nedsamplet lyd (ca. 16 kHz) til hovedtråden, så lydklip kan gemmes.

class Biquad {
  constructor(type, f0, sr, q = Math.SQRT1_2) {
    const w = (2 * Math.PI * f0) / sr;
    const cos = Math.cos(w), alpha = Math.sin(w) / (2 * q);
    let b0, b1, b2;
    if (type === 'lp') { b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2; }
    else { b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2; }
    const a0 = 1 + alpha;
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0;
    this.a1 = (-2 * cos) / a0; this.a2 = (1 - alpha) / a0;
    this.x1 = this.x2 = this.y1 = this.y2 = 0;
  }
  step(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

class SnoreFeatures extends AudioWorkletProcessor {
  constructor() {
    super();
    const sr = sampleRate;
    this.frameLen = Math.round(sr * 0.05);
    this.hp = new Biquad('hp', 70, sr);
    this.lp = new Biquad('lp', 450, sr);
    this.dec = Math.max(1, Math.round(sr / 16000));
    this.outRate = sr / this.dec;
    this.reset();
    this.port.postMessage({ type: 'init', outRate: this.outRate });
  }
  reset() {
    this.n = 0; this.sumSq = 0; this.lowSq = 0; this.zc = 0; this.prev = 0;
    this.pcm = new Float32Array(Math.ceil(this.frameLen / this.dec) + 1);
    this.pcmLen = 0; this.decAcc = 0; this.decN = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      const x = this.hp.step(ch[i]);
      const l = this.lp.step(x);
      this.sumSq += x * x;
      this.lowSq += l * l;
      if ((x >= 0) !== (this.prev >= 0)) this.zc++;
      this.prev = x;
      this.decAcc += ch[i]; this.decN++;
      if (this.decN === this.dec) {
        if (this.pcmLen < this.pcm.length) this.pcm[this.pcmLen++] = this.decAcc / this.dec;
        this.decAcc = 0; this.decN = 0;
      }
      if (++this.n >= this.frameLen) {
        const pcm = this.pcm.slice(0, this.pcmLen);
        this.port.postMessage({
          type: 'frame',
          rms: Math.sqrt(this.sumSq / this.n),
          lowRms: Math.sqrt(this.lowSq / this.n),
          zcr: this.zc / (this.n / sampleRate),
          pcm,
        }, [pcm.buffer]);
        this.reset();
      }
    }
    return true;
  }
}

registerProcessor('snore-features', SnoreFeatures);
