/* StageDrums — noise gate AudioWorklet. Peak-follower gate with attack / hold / release and a floor ("range"). */
class GateProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'threshold', defaultValue: -45, minValue: -90, maxValue: 0 },   // dB
      { name: 'attack',    defaultValue: 0.005, minValue: 0.0005, maxValue: 0.2 }, // s
      { name: 'hold',      defaultValue: 0.06, minValue: 0, maxValue: 1 },     // s
      { name: 'release',   defaultValue: 0.12, minValue: 0.005, maxValue: 2 },  // s
      { name: 'range',     defaultValue: -80, minValue: -100, maxValue: 0 },   // dB floor when closed
      { name: 'bypass',    defaultValue: 0, minValue: 0, maxValue: 1 },
    ];
  }
  constructor() {
    super();
    this.env = 0; this.gain = 0; this.holdLeft = 0; this.open = false; this.frames = 0;
  }
  process(inputs, outputs, p) {
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length) return true;
    const n = inp[0].length, sr = sampleRate;
    if (p.bypass[0] > 0.5) { for (let c = 0; c < out.length; c++) out[c].set(inp[c] || inp[0]); return true; }
    const thr = Math.pow(10, p.threshold[0] / 20);
    const floor = Math.pow(10, p.range[0] / 20);
    const hyst = thr * 0.7; // close a bit below the open threshold
    const aCoef = Math.exp(-1 / (sr * Math.max(0.0005, p.attack[0])));
    const rCoef = Math.exp(-1 / (sr * Math.max(0.005, p.release[0])));
    const envRel = Math.exp(-1 / (sr * 0.02));
    const holdSamples = Math.floor(p.hold[0] * sr);
    let peak = 0;
    for (let i = 0; i < n; i++) {
      // envelope: peak follower with fast attack, 20ms release, summed across channels
      let s = 0; for (let c = 0; c < inp.length; c++) s = Math.max(s, Math.abs(inp[c][i]));
      this.env = s > this.env ? s : this.env * envRel + s * (1 - envRel);
      if (this.env > peak) peak = this.env;
      // state
      if (this.env > thr) { this.open = true; this.holdLeft = holdSamples; }
      else if (this.open && this.env < hyst) { if (this.holdLeft > 0) this.holdLeft--; else this.open = false; }
      const target = this.open ? 1 : floor;
      this.gain = target > this.gain ? target + (this.gain - target) * aCoef : target + (this.gain - target) * rCoef;
      for (let c = 0; c < out.length; c++) out[c][i] = (inp[c] || inp[0])[i] * this.gain;
    }
    this.frames += n;
    if (this.frames >= sr / 20) { this.frames = 0; this.port.postMessage({ open: this.open, gain: this.gain, peak }); }
    return true;
  }
}
registerProcessor('stagedrums-gate', GateProcessor);

/* Master limiter with no look-ahead: the gain drops on the very sample that would go over the ceiling, so
   the output can never exceed it, and recovers over `release`. Replaces the browser's compressor on the
   master, whose fixed 6 ms look-ahead delayed every mic on its way to the PA. Posts gain reduction (dB, ≤ 0). */
class LimiterProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'ceiling', defaultValue: -1, minValue: -24, maxValue: 0 }, // dBFS
      { name: 'release', defaultValue: 0.05, minValue: 0.005, maxValue: 1 }, // s
    ];
  }
  constructor() { super(); this.peak = 0; this.frames = 0; this.minGain = 1; }
  process(inputs, outputs, p) {
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length) { for (const o of out) o.fill(0); return true; }
    const n = out[0].length, ceil = Math.pow(10, p.ceiling[0] / 20), rel = Math.exp(-1 / (sampleRate * p.release[0]));
    for (let i = 0; i < n; i++) {
      let s = 0; for (let c = 0; c < inp.length; c++) { const a = Math.abs(inp[c][i]); if (a > s) s = a; }
      this.peak = s > this.peak ? s : s + (this.peak - s) * rel;
      const g = this.peak > ceil ? ceil / this.peak : 1;
      if (g < this.minGain) this.minGain = g;
      for (let c = 0; c < out.length; c++) out[c][i] = (inp[c] || inp[0])[i] * g;
    }
    this.frames += n;
    if (this.frames >= sampleRate / 20) { this.frames = 0; this.port.postMessage(20 * Math.log10(this.minGain)); this.minGain = 1; }
    return true;
  }
}
registerProcessor('stagedrums-limiter', LimiterProcessor);

/* Channel compressor with no look-ahead (0.55.1). The browser's DynamicsCompressor always delays the signal
   6 ms to look ahead, which is 6 ms more between your mouth and the PA; this one reacts to the sample in
   front of it instead. It copies the browser compressor's behaviour so a saved channel sounds the same:
   threshold / ratio / soft knee (dB), attack and release time constants, and the browser's automatic
   make-up gain — 0.6 of the gain reduction a full-scale signal would get — so "Makeup" stays extra.
   Posts the current gain reduction (dB, ≤ 0) for the meter. */
class CompProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'threshold', defaultValue: -24, minValue: -100, maxValue: 0, automationRate: 'k-rate' },
      { name: 'ratio', defaultValue: 12, minValue: 1, maxValue: 20, automationRate: 'k-rate' },
      { name: 'knee', defaultValue: 30, minValue: 0, maxValue: 40, automationRate: 'k-rate' },
      { name: 'attack', defaultValue: 0.003, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'release', defaultValue: 0.25, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
    ];
  }
  constructor() { super(); this.gs = 0; this.frames = 0; this.minG = 0; this.env = 0; this.hold = 0; }
  // static input→output level, dB. Like the browser's, the knee starts at the threshold and reaches the full
  // ratio `knee` dB above it (it isn't centred on the threshold), which is what its make-up gain is based on.
  static curve(x, T, R, K) {
    const d = x - T;
    if (d <= 0) return x;
    if (d < K) return x + (1 / R - 1) * d * d / (2 * K);
    return T + K + (1 / R - 1) * K / 2 + (d - K) / R;
  }
  process(inputs, outputs, p) {
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length) { for (const o of out) o.fill(0); return true; }
    const n = out[0].length, T = p.threshold[0], R = Math.max(1, p.ratio[0]), K = p.knee[0];
    // The browser's attack/release mean "time to move 10 dB", not time constants; as one-pole time constants
    // these factors match its gain envelope to ~0.5 dB on average (measured side by side in Chromium).
    const aA = Math.exp(-1 / (sampleRate * Math.max(1e-4, p.attack[0] * 0.2))), aR = Math.exp(-1 / (sampleRate * Math.max(1e-3, p.release[0] * 0.2)));
    const makeup = -0.6 * (CompProcessor.curve(0, T, R, K) - 0); // dB, like the browser's auto make-up
    const holdN = Math.round(0.015 * sampleRate), dRel = Math.exp(-1 / (0.01 * sampleRate));
    for (let i = 0; i < n; i++) {
      let s = 0; for (let c = 0; c < inp.length; c++) { const a = Math.abs(inp[c][i]); if (a > s) s = a; }
      // Level = the waveform's peak, held for 15 ms (longer than one cycle of the lowest note) before it may
      // fall. Reading the raw sample let the gain swing up at every zero crossing and back down at every
      // peak — a buzz on loud notes and a gritty tail as they died away.
      if (s >= this.env) { this.env = s; this.hold = holdN; } else if (this.hold > 0) this.hold--; else this.env = s + (this.env - s) * dRel;
      const x = this.env > 1e-6 ? 20 * Math.log10(this.env) : -120;
      const gc = CompProcessor.curve(x, T, R, K) - x;          // wanted gain change, dB (≤ 0)
      this.gs = gc < this.gs ? aA * this.gs + (1 - aA) * gc : aR * this.gs + (1 - aR) * gc;
      if (this.gs < this.minG) this.minG = this.gs;
      const g = Math.pow(10, (this.gs + makeup) / 20);
      for (let c = 0; c < out.length; c++) out[c][i] = (inp[c] || inp[0])[i] * g;
    }
    this.frames += n;
    if (this.frames >= sampleRate / 20) { this.frames = 0; this.port.postMessage(this.minG); this.minG = 0; }
    return true;
  }
}
registerProcessor('stagedrums-comp', CompProcessor);

/* Noise reduction for a live instrument or mic, with no delay (0.55.1). Two things a hissy guitar needs,
   both driven by how far the sound is above its own noise floor — which it measures by itself, all the
   time, as the quietest the input gets (it falls fast and climbs slowly, so playing doesn't raise it):
   1. a downward expander: when the channel drops to near the noise floor (between notes, after a chord
      dies) it is turned down smoothly, up to 20 dB — not chopped like a gate, so tails stay natural;
   2. a hiss filter: the treble above ~4 kHz, where hiss lives, is followed separately and turned down
      (up to 24 dB) whenever there's no real treble in the playing to cover it.
   `amount` scales both (0 = off). Opens in a fraction of a millisecond so a pick attack is never cut; closes over ~120 ms.
   Posts the measured floor (dBFS) and the current cut (dB) for the strip readout. */
class DenoiseProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [ { name: 'amount', defaultValue: 0.5, minValue: 0, maxValue: 1, automationRate: 'k-rate' } ];
  }
  constructor() {
    super();
    // 2nd-order Butterworth low-pass at 4 kHz; treble = input − low (so the two always add back exactly)
    const f = 4000 / sampleRate, w = Math.tan(Math.PI * f), q = Math.SQRT1_2, n = 1 / (1 + w / q + w * w);
    this.b0 = w * w * n; this.b1 = 2 * this.b0; this.b2 = this.b0; this.a1 = 2 * (w * w - 1) * n; this.a2 = (1 - w / q + w * w) * n;
    this.z1 = 0; this.z2 = 0;
    this.envF = 0; this.envH = 0;               // level followers, full band and treble
    this.nfF = 0.0178; this.nfH = 0.0178;       // noise floors (linear): start high (-35 dB) and fall to the real one within a second
    this.gF = 1; this.gH = 1;                   // smoothed gains
    this.frames = 0; this.cutMin = 0;
  }
  process(inputs, outputs, p) {
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length) { for (const o of out) o.fill(0); return true; }
    const n = out[0].length, sr = sampleRate, amt = p.amount[0];
    const envRel = Math.exp(-1 / (0.05 * sr));                  // level follower release 50 ms
    const down = Math.exp(-1 / (0.3 * sr)), up = Math.pow(10, 3 / 20 / (2 * sr)); // floor: falls ~300 ms, rises 3 dB per 2 s
    const atk = Math.exp(-1 / (0.0003 * sr)), rel = Math.exp(-1 / (0.12 * sr));
    const lo = Math.pow(10, -60 / 20) * 0.1, hi = Math.pow(10, -35 / 20);   // the floor is kept between -80 and -35 dBFS
    const maxF = 20 * amt, maxH = 24 * amt, M = 12;              // dB of cut; dB above the floor where cutting starts
    for (let i = 0; i < n; i++) {
      let x = 0; for (let c = 0; c < inp.length; c++) x += inp[c][i]; x /= inp.length;
      const l = this.b0 * x + this.z1; this.z1 = this.b1 * x - this.a1 * l + this.z2; this.z2 = this.b2 * x - this.a2 * l;
      const h = x - l;
      const ax = Math.abs(x), ah = Math.abs(h);
      this.envF = ax > this.envF ? ax : ax + (this.envF - ax) * envRel;
      this.envH = ah > this.envH ? ah : ah + (this.envH - ah) * envRel;
      this.nfF = this.envF < this.nfF ? this.envF + (this.nfF - this.envF) * down : this.nfF * up;
      this.nfH = this.envH < this.nfH ? this.envH + (this.nfH - this.envH) * down : this.nfH * up;
      if (this.nfF < lo) this.nfF = lo; if (this.nfF > hi) this.nfF = hi; if (this.nfH < lo) this.nfH = lo; if (this.nfH > hi) this.nfH = hi;
      // how far above its floor each is, in dB; full cut at the floor, none from M dB above it
      const mF = 20 * Math.log10((this.envF + 1e-9) / this.nfF), mH = 20 * Math.log10((this.envH + 1e-9) / this.nfH);
      const kF = Math.min(1, Math.max(0, (M - mF) / M)), kH = Math.min(1, Math.max(0, (M - mH) / M));
      const tF = Math.pow(10, -maxF * kF * kF / 20), tH = Math.pow(10, -maxH * kH / 20);
      this.gF = tF > this.gF ? tF + (this.gF - tF) * atk : tF + (this.gF - tF) * rel;
      this.gH = tH > this.gH ? tH + (this.gH - tH) * atk : tH + (this.gH - tH) * rel;
      const cut = 20 * Math.log10(this.gF); if (cut < this.cutMin) this.cutMin = cut;
      for (let c = 0; c < out.length; c++) {
        const xc = (inp[c] || inp[0])[i];
        // per channel the treble is approximated from the mono split (instrument inputs are mono anyway)
        out[c][i] = (xc - h + h * this.gH) * this.gF;
      }
    }
    this.frames += n;
    if (this.frames >= sr / 10) { this.frames = 0; this.port.postMessage({ floor: 20 * Math.log10(this.nfF), cut: this.cutMin }); this.cutMin = 0; }
    return true;
  }
}
registerProcessor('stagedrums-denoise', DenoiseProcessor);
