// What sits on the tape before the drummer's first hit.
// With no count-in it belongs to the song: it plays, and the grid waits for the downbeat rather than
// running ahead of it. With a count-in the clicks replace it: the count ends and the song starts —
// except a real pickup (up to ~2 beats of music right before bar 1, out of silence), which plays under
// the end of the count so the song lands on its "1" (Transport.pickup, 2026-12-19).
const { chromium, SD_BROWSER } = require('./harness');
const F = (b, m) => console.log((b ? 'PASS  ' : 'FAIL  ') + m);
(async () => {
  const browser = await chromium.launch({ ...SD_BROWSER, args: ['--autoplay-policy=no-user-gesture-required'] })
    .catch(() => chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] }));
  const page = await browser.newPage();
  page.on('pageerror', e => console.log('PAGEERROR: ' + e.message));
  await page.goto('http://localhost:8099/?t=' + Date.now());
  await page.waitForTimeout(1500);
  await page.evaluate(() => { const li = [...document.querySelectorAll('#songList li')].find(l => /Weight/.test(l.textContent)); li.click(); });
  await page.waitForFunction(() => window.stagedrums && window.stagedrums.transport.audio, null, { timeout: 40000 });
  const lead = await page.evaluate(() => window.stagedrums.transport.audio.barTimes[0]);
  console.log('lead-in on this recording:', lead.toFixed(3) + 's');

  for (const countIn of [false, true]) {
    await page.evaluate(ci => {
      const t = window.stagedrums.transport;
      t.stop(true); window.__bars = [];
      const ob = t.onBar; t.onBar = (b, x) => { window.__bars.push([b, t.ctx.currentTime]); ob && ob(b, x); };
      document.getElementById('chkCountIn').checked = ci;
      t._pausedPos = 0; window.__press = t.ctx.currentTime; document.getElementById('btnPlay').click();
    }, countIn);
    await page.waitForTimeout(countIn ? 9000 : 6000);
    const r = await page.evaluate(() => {
      const t = window.stagedrums.transport;
      const b0 = window.__bars.find(b => b[0] === 0);
      const seg = t._aSegs[0];
      return { b0, seg: { ctx: seg.ctx, offset: seg.offset }, lead: t.audio.barTimes[0], first: t.audio.firstSound || 0, press: window.__press,
        pickup: t.pickup(0), beat: t.barSec(0) / t.tl.sig.beats };
    });
    await page.evaluate(() => window.stagedrums.transport.stop(true));
    // where in the recording were we when bar 0's line fired?
    const at = r.seg.offset + (r.b0[1] - r.seg.ctx);
    F(Math.abs(at - r.lead) < 0.03, `count-in ${countIn ? 'on ' : 'off'}: bar 1 fires at ${at.toFixed(3)}s into the recording, downbeat is at ${r.lead.toFixed(3)}s`);
    if (countIn && r.pickup == null) F(r.seg.offset > r.lead - 0.09, `count-in on : no pickup, so nothing sounds under the clicks — the recording starts at ${r.seg.offset.toFixed(3)}s, the downbeat is at ${r.lead.toFixed(3)}s`);
    else if (countIn) F(Math.abs(r.seg.offset - r.pickup) < 0.03 && r.lead - r.seg.offset <= 2.3 * r.beat, `count-in on : the pickup plays under the end of the count — the recording starts at ${r.seg.offset.toFixed(3)}s, ${((r.lead - r.seg.offset) / r.beat).toFixed(2)} beats before the downbeat at ${r.lead.toFixed(3)}s`);
    else {
      F(r.seg.offset <= Math.max(0.03, r.first), `count-in off: the lead-in is played, not skipped (starts at ${r.seg.offset.toFixed(3)}s; the first sound is at ${r.first.toFixed(3)}s)`);
      F(r.seg.offset >= r.first - 0.03, `count-in off: the file's leading silence is not played (starts at ${r.seg.offset.toFixed(3)}s)`);
      F(r.seg.ctx - r.press < 0.035, `count-in off: the recording starts ${((r.seg.ctx - r.press) * 1000).toFixed(0)}ms after play is pressed`);
    }
  }

  // The rule does not bend with the length of the lead-in. Wet Sand has 29 seconds in front of bar 1;
  // a pickup is a fraction of a beat. Under a count-in both behave the same way, because the count is
  // what replaces them: it ends, and the song starts.
  await page.evaluate(() => {
    const t = window.stagedrums.transport;
    t.__realLead = t.audio.barTimes[0];
    t.audio.barTimes = t.audio.barTimes.map(x => x + 28);   // pretend it's Wet Sand: 29s before bar 1, bar lengths intact
    t.stop(true); window.__bars = [];
    const ob = t.onBar; t.onBar = (b, x) => { window.__bars.push([b, t.ctx.currentTime]); ob && ob(b, x); };
    document.getElementById('chkCountIn').checked = true;
    t._pausedPos = 0; document.getElementById('btnPlay').click();
  });
  await page.waitForTimeout(9000);
  const r = await page.evaluate(() => {
    const t = window.stagedrums.transport;
    return { count: window.__bars.find(b => b[0] === -1), b0: window.__bars.find(b => b[0] === 0), lead: t.audio.barTimes[0], seg: { ctx: t._aSegs[0].ctx, offset: t._aSegs[0].offset } };
  });
  await page.evaluate(() => window.stagedrums.transport.stop(true));
  const early = r.b0[1] - r.seg.ctx;          // how long the recording is audible before the downbeat
  F(early < 0.09, `long lead-in: the count is clean — the recording opens ${(early * 1000).toFixed(0)}ms before the downbeat, not ${(r.lead).toFixed(0)}s of it under the clicks`);
  F(r.lead - r.seg.offset < 0.09, `long lead-in: the count hands off to the downbeat at ${r.seg.offset.toFixed(2)}s of ${r.lead.toFixed(2)}s`);

  await browser.close();
})();
