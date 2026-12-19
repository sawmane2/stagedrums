/* StageDrums — transient shaper for the kit stems. Two envelope followers (fast / slow) per channel; when the fast
   one leads, that's an attack → boost by `attack`; when it lags, that's the body → cut by `sustain`. ~20 ops/sample. */
class PunchProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [ { name: 'attack', defaultValue: 0.5, minValue: 0, maxValue: 1 }, { name: 'sustain', defaultValue: 0.3, minValue: 0, maxValue: 1 }, { name: 'bypass', defaultValue: 0, minValue: 0, maxValue: 1 } ];
  }
  constructor() { super(); this.fast = [0, 0]; this.slow = [0, 0]; this.g = [1, 1]; }
  process(inputs, outputs, p) {
    const inp = inputs[0], out = outputs[0]; if (!inp || !inp.length) return true;
    const sr = sampleRate, aF = 1 - Math.exp(-1 / (0.0006 * sr)), rF = 1 - Math.exp(-1 / (0.03 * sr)), aS = 1 - Math.exp(-1 / (0.02 * sr)), rS = 1 - Math.exp(-1 / (0.12 * sr)), gs = 1 - Math.exp(-1 / (0.002 * sr));
    const A = p.attack[0] * 1.6, S = p.sustain[0] * 0.8, bypass = p.bypass[0] > 0.5;
    for (let c = 0; c < out.length; c++) {
      const x = inp[Math.min(c, inp.length - 1)], y = out[c];
      let f = this.fast[c] || 0, s = this.slow[c] || 0, g = this.g[c] || 1;
      for (let i = 0; i < x.length; i++) {
        const a = Math.abs(x[i]);
        f += (a - f) * (a > f ? aF : rF); s += (a - s) * (a > s ? aS : rS);
        const r = f / (s + 1e-6);
        const target = bypass ? 1 : (r > 1 ? 1 + A * Math.min(3, r - 1) : 1 - S * Math.min(1, 1 - r));
        g += (target - g) * gs;
        y[i] = x[i] * g;
      }
      this.fast[c] = f; this.slow[c] = s; this.g[c] = g;
    }
    return true;
  }
}
registerProcessor('stagedrums-punch', PunchProcessor);

/* StageDrums — level matcher for the drive. Input 0 is the signal going into the effect, input 1 what comes out of
   it; the single output is the gain that makes the second as loud as the first. Both are followed with the same
   40 ms power average, so the match tracks phrase-to-phrase dynamics (a soft line stays soft) while the
   distortion's own waveform is left alone. The gain is clamped and smoothed so it never pumps or zippers. In a
   breath (input below about -75 dBFS) the gain holds where it was instead of drifting, so the next phrase
   starts at the right level rather than with a burst. Feeds a GainNode's .gain directly. */
class LevelMatchProcessor extends AudioWorkletProcessor {
  constructor() { super(); this.pIn = 0; this.pOut = 0; this.g = 1; this.primed = false; this.alive = true; this.port.onmessage = e => { if (e.data === 'stop') this.alive = false; }; }
  process(inputs, outputs) {
    if (!this.alive) return false;
    const out = outputs[0] && outputs[0][0]; if (!out) return true;
    const a = inputs[0] || [], b = inputs[1] || [], sr = sampleRate;
    const av = 1 - Math.exp(-1 / (0.04 * sr)), gs = 1 - Math.exp(-1 / (0.012 * sr)), FLOOR = 1e-10, HOLD = 3e-8;
    let pIn = this.pIn, pOut = this.pOut, g = this.g;
    for (let i = 0; i < out.length; i++) {
      let xa = 0, xb = 0;
      for (let c = 0; c < a.length; c++) { const v = a[c][i]; xa += v * v; }
      for (let c = 0; c < b.length; c++) { const v = b[c][i]; xb += v * v; }
      if (a.length) xa /= a.length; if (b.length) xb /= b.length;
      pIn += (xa - pIn) * av; pOut += (xb - pOut) * av;
      if (pIn > HOLD) {
        let t = Math.sqrt((pIn + FLOOR) / (pOut + FLOOR));
        t = t < 0.02 ? 0.02 : t > 4 ? 4 : t;
        if (!this.primed) { g = t; this.primed = true; } else g += (t - g) * gs;
      }
      out[i] = g;
    }
    this.pIn = pIn; this.pOut = pOut; this.g = g;
    return true;
  }
}
registerProcessor('stagedrums-levelmatch', LevelMatchProcessor);
