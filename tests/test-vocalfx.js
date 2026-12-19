// The song puts an effect on the singer, not on the recording: it must follow the chart section by
// section, never touch the mic until the switch is on, and scale with one amount knob.
const { chromium } = require('playwright');
const F = (b, m) => console.log((b ? 'PASS  ' : 'FAIL  ') + m);
(async () => {
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
    .catch(() => chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] }));
  const page = await browser.newPage();
  page.on('pageerror', e => console.log('PAGEERROR: ' + e.message));
  await page.goto('http://localhost:8099/?t=' + Date.now());
  await page.waitForTimeout(1500);
  await page.evaluate(() => { const li = [...document.querySelectorAll('#songList li')].find(l => /Weight/.test(l.textContent)); li.click(); });
  await page.waitForFunction(() => window.stagedrums && window.stagedrums.song, null, { timeout: 40000 });

  const r = await page.evaluate(async () => {
    const SD = window.StageDrums, sd = window.stagedrums, t = sd.transport, mx = sd.mixer || window.__mixer;
    const out = {};
    out.hasDelay = !!(SD.FX.TYPES.delay && SD.FX.TYPES.double);
    // a voice channel to aim at
    await mx.init().catch(() => {});
    if (!mx.channels.length) mx.addChannel({ name: 'Vocal', input: 0 });
    const ch = mx.voiceChannel();
    out.foundVoice = !!ch && /vocal/i.test(ch.s.name);

    const tele = { enabled: true, intensity: 1, chain: [{ type: 'radio', low: 400, high: 3000, q: 1.5 }] };
    const slap = { enabled: true, intensity: 1, chain: [{ type: 'delay', time: 0.095, feedback: 0.08, wet: 0.3, tone: 0.5, pingpong: 0 }] };
    sd.song.vox = tele;
    sd.song.sections[1].vox = slap;
    sd.song.sections[2].vox = null;                 // explicitly dry

    // switch off: the song must not reach the mic at all
    mx.voxOn = false;
    t.onVoxFx(t.voxFxFor(0), 0);
    out.offIsSilent = !ch.fx;

    mx.voxOn = true; mx.voxAmount = 1;
    t.onVoxFx(t.voxFxFor(0), 0);
    out.songShape = ch.fx && ch.fx.shape;
    const b1 = sd.song.sections[0].bars.length;
    t.onVoxFx(t.voxFxFor(b1), 0);
    out.sectionShape = ch.fx && ch.fx.shape;
    const b2 = b1 + sd.song.sections[1].bars.length;
    t.onVoxFx(t.voxFxFor(b2), 0);
    out.dryShape = ch.fx ? ch.fx.shape : null;

    // the amount knob rides everything down; 0 is a full bypass
    mx.voxAmount = 0;
    t.onVoxFx(t.voxFxFor(0), 0);
    out.zeroIsSilent = !ch.fx;
    mx.voxAmount = 0.5;
    t.onVoxFx(t.voxFxFor(0), 0);
    out.halfShape = ch.fx && ch.fx.shape;
    out.halfIntensity = ch.s.fx && ch.s.fx.intensity;
    return out;
  });

  F(r.hasDelay, 'echo and doubler exist as effect types');
  F(r.foundVoice, 'the mixer finds the strip you sing through');
  F(r.offIsSilent, 'with Mic effects off, a song cannot touch the mic');
  F(r.songShape === 'radio', `the song's own vocal sound is on the mic (${r.songShape})`);
  F(r.sectionShape === 'delay', `a section overrides it at its own bar (${r.sectionShape})`);
  F(r.dryShape === null, 'a section set dry takes the effect off again');
  F(r.zeroIsSilent, 'amount at 0 is a full bypass');
  F(r.halfShape === 'radio' && Math.abs(r.halfIntensity - 0.5) < 1e-6, `amount scales what the song asked for (intensity ${r.halfIntensity})`);
  await browser.close();
})();
