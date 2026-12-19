// A recorded fade must not be inside the section you loop. Hold the instrumental and every pass has to
// come from the same full-level bars — never from the bars where the record is fading away.
const { chromium } = require('playwright');
const F = (b, m) => console.log((b ? 'PASS  ' : 'FAIL  ') + m);
(async () => {
  const br = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
  const p = await br.newPage();
  p.on('pageerror', e => console.log('PAGEERROR ' + e.message));
  await p.goto('http://localhost:8099/?t=' + Date.now()); await p.waitForTimeout(1800);

  const shape = await p.evaluate(() => {
    const out = { songs: 0, empty: [] };
    for (const s of window.stagedrums.songs) {
      const f = s.sections.filter(x => x.fade);
      if (!f.length) continue;
      out.songs++;
      const i = s.sections.findIndex(x => x.fade);
      if (i > 0 && s.sections[i - 1].bars.length < 3) out.empty.push(s.title);
    }
    return out;
  });
  F(shape.songs >= 15, `${shape.songs} songs carry the fade as its own section`);
  F(!shape.empty.length, 'each one leaves a section worth looping in front of it' + (shape.empty.length ? ': ' + shape.empty.join(', ') : ''));

  await p.evaluate(() => { const li = [...document.querySelectorAll('#songList li')].find(l => l.textContent.includes('Susie Q')); li.click(); });
  await p.waitForFunction(() => window.stagedrums.transport.audio, null, { timeout: 30000 });
  const r = await p.evaluate(async () => {
    const sd = window.stagedrums, t = sd.transport, tl = sd.tl;
    const fi = sd.song.sections.findIndex(x => x.fade);
    const loop = tl.sections[fi - 1], fade = tl.sections[fi];
    const bt = t.audio.barTimes;
    t.stop(true); t.countIn = false;
    t.setHold(true); t.start(loop.start);
    const seen = [];
    for (let i = 0; i < 90; i++) {
      await new Promise(r => setTimeout(r, 200));
      const seg = t._aSegs[t._aSegs.length - 1];
      if (seg && t.playing) seen.push(seg.offset + (t.ctx.currentTime - seg.ctx));
    }
    const laps = t.currentBar();
    t.stop(true); t.setHold(false);
    return { loopName: loop.name, fadeName: fade.name, loopStart: bt[loop.start], fadeStart: bt[fade.start],
             max: Math.max(...seen), min: Math.min(...seen), n: seen.length, laps };
  });
  F(r.max < r.fadeStart + 0.4, `holding "${r.loopName}" never reaches the fade — furthest point heard ${r.max.toFixed(1)}s, "${r.fadeName}" begins at ${r.fadeStart.toFixed(1)}s`);
  F(r.min >= r.loopStart - 0.4, `and never drops out the front of it — earliest ${r.min.toFixed(1)}s, the section begins at ${r.loopStart.toFixed(1)}s`);
  await br.close();
})();
