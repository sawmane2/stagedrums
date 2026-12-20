// Counted in from the top, the count ends where the record starts making sound. A lead-in before bar 1
// (a pickup, or a first chord the grid put late) sounds right after the last click, not under it, and
// bar 1 follows as on the record; the iPad's count ends at the same moment and waits for bar 1.
// Jolene with its bar lines moved 0.9 s later stands in for such a song (music out of silence, ~1.7 beats
// before bar 1).
const { chromium, SD_BROWSER } = require('./harness');
const F = (b, m) => { console.log((b ? 'PASS  ' : 'FAIL  ') + m); if (!b) process.exitCode = 1; };
(async () => {
  const br = await chromium.launch({ ...SD_BROWSER, args: ['--autoplay-policy=no-user-gesture-required'] });
  const host = await br.newPage(), ipad = await br.newPage();
  for (const p of [host, ipad]) p.on('pageerror', e => console.log('PAGEERROR ' + e.message));
  await host.goto('http://localhost:8099/?t=' + Date.now()); await host.waitForTimeout(1500);
  await host.evaluate(() => { const li = [...document.querySelectorAll('#songList li')].find(l => /Jolene/.test(l.textContent)); li.click(); });
  await host.waitForFunction(() => window.stagedrums.transport.audio, null, { timeout: 40000 });
  const r = await host.evaluate(async () => {
    const t = window.stagedrums.transport;
    t.audio.barTimes = t.audio.barTimes.map(x => x + 0.9);
    t.stop(true); const beats = [], bars = [];
    t.onBeat = (b, bar) => beats.push([bar, b, t.ctx.currentTime]);
    const ob = t.onBar; t.onBar = (b, x) => { bars.push([b, t.ctx.currentTime]); };
    let anchor = null; const oa = t.onAnchor; t.onAnchor = s => { if (!anchor && s.playing) anchor = s; oa && oa(s); };
    t.countIn = true; t._pausedPos = 0; t.start(0);
    await new Promise(r => setTimeout(r, 7000));
    const seg = t._aSegs[0], pu = t.pickup(0), gap = t._puGap;
    t.stop(true);
    const count = beats.filter(b => b[0] === -1).map(b => b[2]);
    const beat = (count[3] - count[0]) / 3, countEnd = count[3] + beat;
    const bar1 = bars.find(b => b[0] === 0);
    return { countEnd, beat, gap, pu, segCtx: seg.ctx, segOff: seg.offset, bt0: t.audio.barTimes[0], bar1: bar1 && bar1[1], anchor, firstBeatAfter: beats.find(b => b[0] >= 0) };
  });
  console.log(JSON.stringify({ gap: r.gap, pickup: r.pu, bt0: r.bt0, countShift: r.anchor.countShift }));
  F(r.gap > 0.3, `there is a lead-in before bar 1 (${(r.gap / r.beat).toFixed(2)} beats)`);
  // when does the recording's first sound (pickup position) reach the speakers?
  const soundAt = r.segCtx + (r.pu - r.segOff);
  F(Math.abs(soundAt - r.countEnd) < 0.03, `the first sound lands on the end of the count (${((soundAt - r.countEnd) * 1000).toFixed(0)} ms off)`);
  F(r.segCtx >= r.countEnd - 0.03, `nothing of the record sounds under the clicks (it starts ${((r.segCtx - r.countEnd) * 1000).toFixed(0)} ms after the count ends)`);
  const bar1Rec = r.segOff + (r.bar1 - r.segCtx);
  F(Math.abs(bar1Rec - r.bt0) < 0.03, `bar 1 fires on the record's bar 1 (${((bar1Rec - r.bt0) * 1000).toFixed(0)} ms off)`);
  F(Math.abs(r.anchor.countShift + r.gap / r.beat) < 0.05, `the iPad is told bar 1 comes ${(-r.anchor.countShift).toFixed(2)} beats after its count`);
  await br.close();
})();
