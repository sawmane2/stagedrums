// Runs pitch-worklet.js in Node (shimmed AudioWorkletProcessor) on a synthetic sung phrase and counts pops.
// usage: node tests/test-pitch-pops.js   (no browser needed; exits 1 if pitch correction pops)
// A sung phrase with note starts, ends, gaps, a glide, low notes (88-112 Hz) and an octave jump, 30 cents sharp.
const fs = require('fs'), vm = require('vm');
const file = process.argv[2] || require('path').join(__dirname, '..', 'pitch-worklet.js'), bypass = process.argv[3] === 'bypass' ? 1 : 0;
const sr = 44100;
let Proc;
const sandbox = { sampleRate: sr, AudioWorkletProcessor: class { constructor() { this.port = { postMessage: m => { sandbox.last = m; }, onmessage: null }; } }, registerProcessor: (n, c) => { Proc = c; }, performance: { now: () => 0 }, Math, Float32Array };
vm.createContext(sandbox); vm.runInContext(fs.readFileSync(file, 'utf8'), sandbox);

// --- a phrase: notes (Hz) a bit off pitch, with onsets, releases, gaps, a glide, a low note, an octave jump
let seed = 1; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
const notes = [ // [startSec, durSec, f0 start, f0 end]
  [0.20, 0.45, 112, 112], [0.70, 0.30, 148, 148], [1.05, 0.60, 196, 220], [1.70, 0.35, 225, 225],
  [2.15, 0.50, 99, 99], [2.70, 0.25, 88, 88], [3.00, 0.40, 132, 264], [3.45, 0.70, 167, 167],
];
const n = Math.round(sr * 4.4), x = new Float32Array(n), env = new Float32Array(n);
for (const [s, d, fa, fb] of notes) {
  let ph = 0; const i0 = Math.round(s * sr), len = Math.round(d * sr);
  for (let i = 0; i < len; i++) {
    const t = i / len, f = (fa + (fb - fa) * t) * Math.pow(2, 0.3 / 12) * (1 + 0.006 * Math.sin(2 * Math.PI * 5.5 * i / sr));
    ph += f / sr; let v = 0; for (let k = 1; k <= 14; k++) if (k * f < 3500) v += Math.sin(2 * Math.PI * k * ph) / k;
    const a = Math.min(1, i / (0.012 * sr), (len - i) / (0.03 * sr)); // 12 ms attack, 30 ms release
    x[i0 + i] += v * 0.25 * a; env[i0 + i] = Math.max(env[i0 + i], a);
  }
}
// low-passed breath noise between notes (stays under 3 kHz so the pop detector ignores it)
let lp = 0; for (let i = 0; i < n; i++) { lp += (rnd() - lp) * 0.25; x[i] += lp * 0.004; }

const node = new Proc(); const out = new Float32Array(n);
const P = { amount: [1], retune: [0.03], root: [0], scale: [0], bypass: [bypass] };
for (let o = 0; o + 128 <= n; o += 128) {
  const inp = [[x.subarray(o, o + 128)]], ob = [[new Float32Array(128)]];
  node.process(inp, ob, P); out.set(ob[0][0], o);
}
// --- pop detector: energy above 6 kHz (the input has none) via a 4th-order difference, per 64-sample frame
const hp = new Float32Array(n); for (let i = 4; i < n; i++) hp[i] = (out[i] - 4 * out[i - 1] + 6 * out[i - 2] - 4 * out[i - 3] + out[i - 4]) / 16;
const hpIn = new Float32Array(n); for (let i = 4; i < n; i++) hpIn[i] = (x[i] - 4 * x[i - 1] + 6 * x[i - 2] - 4 * x[i - 3] + x[i - 4]) / 16;
let floorIn = 0; for (let i = 0; i < n; i++) floorIn = Math.max(floorIn, Math.abs(hpIn[i]));
const thr = Math.max(4 * floorIn, 2e-3);
let pops = 0, worst = 0, lastPop = -1e9; const at = [];
for (let i = 0; i < n; i++) { const a = Math.abs(hp[i]); worst = Math.max(worst, a); if (a > thr && i - lastPop > 441) { pops++; at.push((i / sr).toFixed(3)); lastPop = i; } }
// stray output where the (delayed) input is silent
const D = Math.round((sandbox.last ? sandbox.last.latency : 0) * sr);
let stray = 0; for (let i = D; i < n; i++) if (env[i - D] === 0 && i - D > 0.05 * sr) { /* silent region */ let near = false; for (let k = -1500; k <= 1500 && !near; k += 50) if (env[Math.min(n - 1, Math.max(0, i - D + k))] > 0) near = true; if (!near) stray = Math.max(stray, Math.abs(out[i])); }
console.log(JSON.stringify({ file: file.split('/').slice(-2).join('/'), bypass: !!bypass, latencyMs: +(D / sr * 1000).toFixed(1), pops, worstHF: +worst.toFixed(4), threshold: +thr.toFixed(4), strayInSilence: +stray.toFixed(4), popTimes: at.slice(0, 20) }));
if (pops > 0 || stray > 0.01) { console.error('FAIL: pitch correction clicks'); process.exit(1); }
console.log('PASS');
