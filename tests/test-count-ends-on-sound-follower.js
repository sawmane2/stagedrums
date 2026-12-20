// The iPad counts with the room when the music starts before bar 1: its count ends with the host's, on the
// record's first sound, and both reach bar 1 the same lead-in later. (Jolene, bar lines moved 0.9 s later.)
const { chromium, SD_BROWSER } = require('./harness');
const F = (b, m) => { console.log((b ? 'PASS  ' : 'FAIL  ') + m); if (!b) process.exitCode = 1; };
(async () => {
  const br = await chromium.launch({ ...SD_BROWSER, args: ['--autoplay-policy=no-user-gesture-required'] });
  const host = await br.newPage(), fol = await br.newPage();
  for (const pg of [host, fol]) { pg.on('pageerror', e => console.log('PAGEERROR ' + e.message)); await pg.goto('http://localhost:8099/?t=' + Date.now()); }
  await host.waitForTimeout(1500);
  await host.evaluate(() => [...document.querySelectorAll('#songList li')].find(l => /Jolene/.test(l.textContent)).click());
  await host.waitForFunction(() => window.stagedrums.transport.audio, null, { timeout: 30000 });
  await host.evaluate(() => { const s = document.getElementById('roleSelect'); s.value = 'host'; s.dispatchEvent(new Event('change')); });
  await fol.evaluate(() => { const s = document.getElementById('roleSelect'); s.value = 'follower'; s.dispatchEvent(new Event('change')); const d = document.getElementById('dlgSync'); if (d.open) d.close('ok'); else { document.getElementById('syncUrl').value = 'ws://localhost:8099'; } });
  await host.waitForTimeout(3000);
  await fol.evaluate(() => { const t = window.stagedrums.transport; window.__b = []; t.onBeat = (bt, bar) => window.__b.push([bar, bt, performance.now()]); });
  await host.evaluate(() => { const t = window.stagedrums.transport; window.__b = []; t.onBeat = (bt, bar) => window.__b.push([bar, bt, performance.now()]); t.audio.barTimes = t.audio.barTimes.map(x => x + 0.9); t.countIn = true; t._pausedPos = 0; t.start(0); });
  await host.waitForTimeout(6000);
  const hb = await host.evaluate(() => window.__b), fb = await fol.evaluate(() => window.__b);
  const fc = fb.filter(x => x[0] === -1), f0 = fb.find(x => x[0] === 0), hc = hb.filter(x => x[0] === -1), h0 = hb.find(x => x[0] === 0);
  console.log('host', JSON.stringify(hb.slice(0, 7).map(x => [x[0], x[1], Math.round(x[2])])));
  console.log('fol ', JSON.stringify(fb.slice(0, 7).map(x => [x[0], x[1], Math.round(x[2])])));
  F(fc.length === 4, `follower counts four (${fc.length})`);
  F(f0 && f0[1] === 0, `follower's first song beat is beat ${f0 && f0[1] + 1} of bar 1`);
  F(fc.length === 4 && hc.length === 4 && Math.abs((fc[3][2] - fc[0][2]) - (hc[3][2] - hc[0][2])) < 60, 'follower counts at the host\'s pulse');
  const beat = hc.length === 4 ? (hc[3][2] - hc[0][2]) / 3 : 0;
  F(f0 && h0 && Math.abs((f0[2] - fc[3][2]) - (h0[2] - hc[3][2])) < 60 && (h0[2] - hc[3][2]) > beat * 1.3, `after the last count beat, both wait for bar 1 past the lead-in (host ${h0 && Math.round(h0[2] - hc[3][2])} ms, follower ${f0 && Math.round(f0[2] - fc[3][2])} ms, a beat is ${Math.round(beat)} ms)`);
  await br.close();
})();
