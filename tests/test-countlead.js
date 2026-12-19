// The count ends and the song sounds on the next beat. Jolene's band comes in a full beat after the
// grid's bar 1; the count used to end into that beat of silence. Now the silent beat is skipped.
const { chromium } = require('playwright');
const F = (b, m) => { console.log((b ? 'PASS  ' : 'FAIL  ') + m); if (!b) process.exitCode = 1; };
(async () => {
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
  const p = await b.newPage();
  p.on('pageerror', e => console.log('PAGEERROR ' + e.message));
  await p.goto('http://localhost:8099/?t=' + Date.now()); await p.waitForTimeout(1800);
  await p.evaluate(() => [...document.querySelectorAll('#songList li')].find(l => /Jolene/.test(l.textContent)).click());
  await p.waitForFunction(() => window.stagedrums.transport.audio, null, { timeout: 30000 });
  const run = async (fake) => {
    await p.evaluate((fake) => {
      const t = window.stagedrums.transport;
      t.stop(true); if (fake != null) t.audio.songStart = fake;
      window.__beats = []; window.__bars = []; window.__pos = []; window.__sticks = 0;
      const ks = t.kit.sticks.bind(t.kit); t.kit.sticks = (...a) => { window.__sticks++; return ks(...a); };
      t.onBeat = (bt, bar) => window.__beats.push([bar, bt, t.ctx.currentTime]);
      t.onBar = x => window.__bars.push([x, t.ctx.currentTime]);
      const iv = setInterval(() => window.__pos.push([t.ctx.currentTime, t.position()]), 20); setTimeout(() => clearInterval(iv), 7000);
      t.latency = 0; t.countIn = true; t._pausedPos = 0; t.start(0);
    }, fake);
    await p.waitForTimeout(7500);
    return p.evaluate(() => {
      const t = window.stagedrums.transport, a = t.audio, seg = t._aSegs[0];
      const r = { bt0: a.barTimes[0], beat: (a.barTimes[1] - a.barTimes[0]) / 4, start: a.songStart, lead: t._lead, countEnd: t._countEnd,
        seg: { ctx: seg.ctx, offset: seg.offset }, beats: window.__beats, bars: window.__bars, pos: window.__pos, sticks: window.__sticks };
      t.stop(true); return r;
    });
  };
  const r = await run();
  const count = r.beats.filter(x => x[0] === -1);
  const pulse = (count[3][2] - count[0][2]) / 3;
  const soundAt = r.seg.ctx + (r.start - r.seg.offset);           // when the band's first sound reaches the output
  const gap = soundAt - (count[3][2] + pulse);                       // vs. the beat after the last count
  console.log(`songStart ${r.start.toFixed(2)}s, bar 1 ${r.bt0.toFixed(2)}s, lead ${JSON.stringify(r.lead)}`);
  F(r.sticks === 4, `four stick clicks in the count (${r.sticks})`);
  F(r.lead.beats === 1, `Jolene skips one silent beat (${r.lead.beats})`);
  F(Math.abs(gap) < 0.07, `the band sounds on the beat after the count: ${(gap * 1000).toFixed(0)} ms off`);
  const b0 = r.bars.find(x => x[0] === 0);
  F(b0 && Math.abs(b0[1] - r.countEnd) < 0.03, `bar 1 is announced when the count ends (${b0 && ((b0[1] - r.countEnd) * 1000).toFixed(0)} ms)`);
  const firstSongBeat = r.beats.find(x => x[0] === 0);
  F(firstSongBeat && firstSongBeat[1] === 1, `the first beat shown after the count is beat ${firstSongBeat && firstSongBeat[1] + 1} of bar 1 (the band's first)`);
  const dup = r.beats.filter(x => x[0] === 0 && x[2] < r.countEnd - 0.01).length;
  F(dup === 0, `no song beats fire under the count (${dup})`);
  const neg = r.pos.filter(x => x[0] < r.countEnd - 0.03), negBad = neg.filter(x => x[1] >= 0).length;
  F(negBad === 0, `the chart reads Count-in until the count ends (${negBad} early readings)`);
  const after = r.pos.find(x => x[0] > r.countEnd + 0.3);
  F(after && Math.abs(after[1] - (0.25 + (after[0] - r.countEnd) / (r.beat * 4))) < 0.03, `then sits at bar 1 beat 2 and moves on with the record (${after && after[1].toFixed(3)})`);

  // a song whose band comes in on its bar line is untouched
  const q = await run((await p.evaluate(() => window.stagedrums.transport.audio.barTimes[0])) + 0.01);
  F(q.lead.beats === 0 && q.lead.shift === 0, 'band on the bar line: nothing skipped');
  F(Math.abs(q.seg.offset - (q.bt0 - 0.06)) < 0.005, `band on the bar line: recording opens 60 ms before bar 1 as before (${q.seg.offset.toFixed(3)} vs ${q.bt0.toFixed(3)})`);
  F(Math.abs(q.seg.ctx + (q.bt0 - q.seg.offset) - q.countEnd) < 0.01, 'band on the bar line: bar 1 lands on the count\'s downbeat');
  // an off-beat entry (half a beat in) is music, not silence
  const h = await run((await p.evaluate(() => window.stagedrums.transport.audio.barTimes[0])) + 0.5 * r.beat);
  F(h.lead.beats === 0, 'entry on the "and" of 1: left alone');
  // no count-in: pressing play starts the record where the band comes in, with the chart already that far into bar 1
  const n = await p.evaluate(async () => {
    const t = window.stagedrums.transport; t.stop(true);
    t.audio.songStart = 1.17; window.__bars = []; window.__beats = [];
    t.onBar = x => window.__bars.push([x, t.ctx.currentTime]); t.onBeat = (bt, bar) => window.__beats.push([bar, bt, t.ctx.currentTime]);
    const press = t.ctx.currentTime; t.countIn = false; t._pausedPos = 0; t.start(0);
    await new Promise(r => setTimeout(r, 2500));
    const seg = t._aSegs[0], pos = t.position(), now = t.ctx.currentTime;
    const want = (seg.offset + (now - seg.ctx) - t.audio.barTimes[0]) / (t.audio.barTimes[1] - t.audio.barTimes[0]);
    t.stop(true);
    return { press, seg: { ctx: seg.ctx, offset: seg.offset }, pos, want, beats: window.__beats.filter(x => x[0] === 0).slice(0, 3) };
  });
  F(Math.abs(n.seg.offset - 1.15) < 0.01 && n.seg.ctx - n.press < 0.04, `no count-in: the record starts at the band (${n.seg.offset.toFixed(2)}s), ${((n.seg.ctx - n.press) * 1000).toFixed(0)} ms after play`);
  F(Math.abs(n.pos - n.want) < 0.02, `no count-in: the chart matches the record (${n.pos.toFixed(3)} vs ${n.want.toFixed(3)})`);
  const nb = n.beats.find(x => x[2] >= n.press);   // (timers from the previous run can still land just after stop)
  F(nb && nb[0] === 0 && nb[1] === 1, `no count-in: the first beat shown is beat ${nb && nb[1] + 1} of bar 1`);
  await b.close();
})();
