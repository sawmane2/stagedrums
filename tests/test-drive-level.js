/* Drive changes the sound, not the volume: at any mic level, the drive's output is as loud as its input.
   Before 0.55.2 the make-up gain was fixed for a -12 dBFS sine, so a real mic (quieter) came out 6-10 dB hotter. */
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', args: ['--autoplay-policy=no-user-gesture-required'] })
    .catch(() => chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] }));
  const page = await browser.newPage(); const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  await page.goto('http://localhost:8099/?t=' + Date.now());
  await page.waitForFunction(() => window.StageDrums && window.StageDrums.FX, null, { timeout: 20000 });
  const r = await page.evaluate(async () => {
    const FX = window.StageDrums.FX, sr = 48000;
    const voice = peakDb => { // sung vowel, 4 syllables/s, a soft phrase (-10 dB) then a loud one, breaths
      const n = sr * 4, x = new Float32Array(n); let ph = 0, pk = 0;
      for (let i = 0; i < n; i++) { const t = i / sr; ph += (160 + 80 * (t % 2 > 1)) / sr; let s = 0; for (let h = 1; h <= 18; h++) s += Math.sin(2 * Math.PI * h * ph) / h;
        x[i] = s * Math.max(0, Math.sin(2 * Math.PI * 2 * t)) ** 0.6 * (t < 2 ? 0.316 : 1) * ((t % 1) > 0.85 ? 0 : 1); pk = Math.max(pk, Math.abs(x[i])); }
      const k = Math.pow(10, peakDb / 20) / pk; for (let i = 0; i < n; i++) x[i] *= k; return x; };
    const render = async (src, spec) => { const oc = new OfflineAudioContext(1, src.length, sr); await FX.init(oc);
      const b = oc.createBuffer(1, src.length, sr); b.copyToChannel(src, 0); const s = oc.createBufferSource(); s.buffer = b;
      const ch = FX.build(oc, spec); s.connect(ch.input); ch.output.connect(oc.destination); s.start(); return (await oc.startRendering()).getChannelData(0); };
    const rms = (x, a, b) => { let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / (b - a)); };
    const db = v => 20 * Math.log10(v);
    const P = FX.PRESETS['radio-fuzz-vocal'], drive = { enabled: true, intensity: 0.75, chain: [P.chain.find(e => e.type === 'drive')] };
    const out = [];
    for (const L of [-36, -24, -12, -6]) { const x = voice(L), y = await render(x, drive), a = sr * 0.2, h = x.length / 2;
      out.push({ L, all: db(rms(y, a, x.length)) - db(rms(x, a, x.length)), soft: db(rms(y, a, h)) - db(rms(x, a, h)), loud: db(rms(y, h + a, x.length)) - db(rms(x, h + a, x.length)) }); }
    // still distorting: 3rd harmonic of a -21 dBFS 200 Hz sine
    const s = new Float32Array(sr); for (let i = 0; i < sr; i++) s[i] = 0.126 * Math.sin(2 * Math.PI * 200 * i / sr);
    const y = await render(s, drive); const g = f => { let re = 0, im = 0; for (let i = sr / 4; i < sr; i++) { re += y[i] * Math.cos(2 * Math.PI * f * i / sr); im += y[i] * Math.sin(2 * Math.PI * f * i / sr); } return Math.hypot(re, im); };
    return { out, h3: db(g(600)) - db(g(200)), sine: db(rms(y, sr / 4, sr)) - db(rms(s, sr / 4, sr)), ok: FX.punchOk };
  });
  let fails = 0; const check = (ok, msg) => { console.log((ok ? 'PASS  ' : 'FAIL  ') + msg); if (!ok) fails++; };
  check(r.ok, 'level-matcher worklet loaded');
  for (const o of r.out) check(Math.abs(o.all) < 1 && Math.abs(o.soft) < 1 && Math.abs(o.loud) < 1,
    `drive keeps a ${o.L} dBFS vocal at the same level (all ${o.all.toFixed(2)}, soft phrase ${o.soft.toFixed(2)}, loud ${o.loud.toFixed(2)} dB)`);
  check(Math.abs(r.sine) < 0.5, `steady tone in = steady tone out (${r.sine.toFixed(2)} dB)`);
  check(r.h3 > -25, `it still distorts: 3rd harmonic at ${r.h3.toFixed(1)} dBc`);
  check(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
  await browser.close(); process.exit(fails ? 1 : 0);
})();
