// A count-in is a tempo reference: the gap from the last click to the downbeat must be one more beat
// of the same pulse. If the count is at a different tempo from the song, the band appears to come in
// late no matter how well the recording is aligned.
const { chromium } = require('playwright');
const F = (b, m) => console.log((b ? 'PASS  ' : 'FAIL  ') + m);
(async () => {
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
  const p = await b.newPage();
  p.on('pageerror', e => console.log('PAGEERROR ' + e.message));
  await p.goto('http://localhost:8099/?t=' + Date.now()); await p.waitForTimeout(1800);
  const want = ['Fake Plastic Trees', 'Outside Woman Blues', 'Weight of Love', 'Rooster'];
  let bad = 0, seen = 0;
  for (const title of want) {
    const ok = await p.evaluate(t => { const li = [...document.querySelectorAll('#songList li')].find(l => l.textContent.includes(t)); if (!li) return false; li.click(); return true; }, title);
    if (!ok) continue;
    try { await p.waitForFunction(() => window.stagedrums.transport.audio, null, { timeout: 15000 }); } catch { continue; }
    await p.evaluate(() => {
      const t = window.stagedrums.transport;
      t.stop(true); window.__beats = []; window.__down = null;
      t.onBeat = (bt, bar) => { if (bar === -1) window.__beats.push(t.ctx.currentTime); };
      t.onBar = x => { if (x === 0 && window.__down == null) window.__down = t.ctx.currentTime; };
      t.countIn = true; t._pausedPos = 0; t.start(0);
    });
    await p.waitForTimeout(9000);
    const r = await p.evaluate(() => {
      const t = window.stagedrums.transport;
      const bts = window.__beats, d = window.__down;
      t.stop(true);
      if (bts.length < 2 || d == null) return null;
      const gaps = []; for (let i = 1; i < bts.length; i++) gaps.push(bts[i] - bts[i - 1]);
      gaps.sort((a, b) => a - b);
      return { click: gaps[gaps.length >> 1], last: d - bts[bts.length - 1], n: bts.length,
               songBeat: (t.audio.barTimes[5] - t.audio.barTimes[1]) / 4 / 4 };
    });
    if (!r) { console.log(`      ${title}: could not measure`); continue; }
    seen++;
    const offBeat = Math.abs(r.last - r.click) / r.click;
    const offSong = Math.abs(r.click - r.songBeat) / r.songBeat;
    const okk = offBeat < 0.12 && offSong < 0.12;
    if (!okk) bad++;
    F(okk, `${title.padEnd(21)} count clicks every ${(r.click * 1000).toFixed(0)}ms, song's beat is ${(r.songBeat * 1000).toFixed(0)}ms, band enters ${(r.last * 1000).toFixed(0)}ms after the last click`);
  }
  console.log(seen ? (bad ? `${bad} of ${seen} count in at the wrong tempo` : `all ${seen} count at the song's tempo`) : 'nothing measured');
  await b.close();
})();
