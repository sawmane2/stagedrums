// Waveform editor: a trimmed start and cuts (audio.edit) are honoured by everything that plays.
//   trim  — the start flag moves the top of the song: count-in and no-count starts both land bar <top>
//           on its recorded downbeat, and nothing before the flag sounds or shows
//   splice — a cut is skipped: the bar after the seam is the right bar of the recording, on time
//   hold / +1 across a seam, and when a section's last bars are cut
//   follower — the iPad hides the cut and walks across the seam with the host
//   undo / redo / restore in the editor (mouse on the canvas), and the edit survives a reload and a shipped revision
// Needs `node server.js 8099` and local/audio/dolly-parton-jolene/.
const { chromium } = require('playwright');
let fails = 0;
const F = (b, m) => { console.log((b ? 'PASS  ' : 'FAIL  ') + m); if (!b) { fails++; process.exitCode = 1; } };
const URL = 'http://localhost:8099/';
const SONG = /Jolene/;

async function launch() {
  const args = ['--autoplay-policy=no-user-gesture-required'];
  for (const p of ['/opt/pw-browsers/chromium', '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', undefined]) {
    try { return await chromium.launch(p ? { executablePath: p, args } : { args }); } catch (e) {}
  }
  throw new Error('no chromium');
}
async function openSong(br, ctx) {
  ctx = ctx || await br.newContext();
  const pg = await ctx.newPage();
  pg.on('pageerror', e => console.log('PAGEERROR ' + e.message));
  await pg.goto(URL + '?t=' + Date.now());
  await pg.waitForFunction(() => document.querySelectorAll('#songList li').length > 0, null, { timeout: 20000 });
  await pg.evaluate(re => [...document.querySelectorAll('#songList li')].find(l => new RegExp(re).test(l.textContent)).click(), SONG.source);
  await pg.waitForFunction(re => window.stagedrums.song && new RegExp(re).test(window.stagedrums.song.title) && window.stagedrums.transport.audio, SONG.source, { timeout: 40000 });
  await pg.evaluate(() => { const t = window.stagedrums.transport; t.stop(true); t._pausedPos = 0; t.hold = false; t.extra = 0; t.queued = null; });
  return { pg, ctx };
}
/** Record bar events as [bar, ctxTime, recording time at that moment]. */
const watchBars = pg => pg.evaluate(() => {
  const t = window.stagedrums.transport; window.__bars = [];
  const at = when => { const segs = t._aSegs || []; let s = null; for (const x of segs) if (x.ctx <= when + 1e-4) s = x; return s ? s.offset + (when - s.ctx) : null; };
  if (!t.__wrapped) { const ob = t.onBar; t.onBar = (b, x) => { window.__bars.push([b, t.ctx.currentTime]); ob && ob(b, x); }; t.__wrapped = true; }
  // _fire calls onBar at the scheduled time; the scheduled ctx time is the thing to judge, so tap _fire too
  if (!t.__fireWrapped) { const f = t._fire.bind(t); t._fire = (fn, arg, when, ...r) => { if (fn === t.onBar) window.__sched = (window.__sched || []).concat([[arg, when, at(when)]]); return f(fn, arg, when, ...r); }; t.__fireWrapped = true; }
  window.__sched = [];
});
const sched = pg => pg.evaluate(() => window.__sched.filter(x => x[0] >= -1));
const setEdit = (pg, fn) => pg.evaluate(src => { const E = window.StageDrums.Edit, bt = window.stagedrums.song.audio.barTimes; const e = new Function('E', 'bt', 'cur', 'return ' + src)(E, bt, window.stagedrums.song.audio.edit || null); window.stagedrums.setSongEdit(e); }, fn);
const play = (pg, bar, countIn) => pg.evaluate(([bar, ci]) => { const t = window.stagedrums.transport; t.stop(true); document.getElementById('chkCountIn').checked = ci; t.countIn = ci; t._pausedPos = bar; t.start(bar); }, [bar, countIn]);
const stop = pg => pg.evaluate(() => window.stagedrums.transport.stop(true));
const uniq = a => a.filter((x, i) => i === 0 || x !== a[i - 1]);

(async () => {
  const br = await launch();

  // ---------------------------------------------------------------- trim
  {
    const { pg, ctx } = await openSong(br);
    const bt = await pg.evaluate(() => window.stagedrums.song.audio.barTimes);
    const T = 10;   // bar 11: a line of the chart starts there
    await setEdit(pg, `E.setStart(null, bt[${T}])`);
    const m = await pg.evaluate(T => { const em = window.stagedrums.editMap; return { top: em.top, startSec: em.startSec, cut: em.cut.slice(0, T + 2).join('') }; }, T);
    F(m.top === T && m.cut === '1'.repeat(T) + '00', `trim: start flag on bar ${T + 1} → first bar that plays is ${m.top + 1}, bars 1–${T} left out (${m.cut})`);
    const hidden = await pg.evaluate(T => { const els = [...document.querySelectorAll('.sl[data-bar], .bar[data-bar]')];
      return { before: els.filter(e => +e.dataset.bar < T).every(e => getComputedStyle(e).display === 'none'), n: els.filter(e => +e.dataset.bar < T).length,
               after: els.some(e => +e.dataset.bar >= T && +e.dataset.bar < T + 4 && getComputedStyle(e).display !== 'none') }; }, T);
    F(hidden.before && hidden.after, `trim: the ${hidden.n} chart rows before the flag are hidden, bar ${T + 1} on shows`);
    const pads = await pg.evaluate(() => [...document.querySelectorAll('.pad')].map(p => getComputedStyle(p).display === 'none'));
    F(pads[0] === true && pads[1] === false, 'trim: the Intro pad (all cut) is hidden, Chorus 1 stays');

    for (const ci of [true, false]) {
      await watchBars(pg); await play(pg, 0, ci);
      await pg.waitForTimeout(ci ? 5500 : 3500);
      const s = await sched(pg), segs = await pg.evaluate(() => window.stagedrums.transport._aSegs.map(x => ({ ...x })));
      await stop(pg);
      const bars = uniq(s.map(x => x[0]));
      const first = s.find(x => x[0] >= 0);
      F(first && first[0] === T, `trim, count-in ${ci ? 'on ' : 'off'}: the first bar shown is bar ${first && first[0] + 1} (bars: ${bars.slice(0, 5).join(',')})`);
      F(first && first[2] != null && Math.abs(first[2] - bt[T]) < 0.03, `trim, count-in ${ci ? 'on ' : 'off'}: bar ${T + 1} fires ${first && first[2] != null ? ((first[2] - bt[T]) * 1000).toFixed(0) : '?'} ms from its recorded downbeat`);
      F(segs[0] && segs[0].offset >= bt[T] - 0.07, `trim, count-in ${ci ? 'on ' : 'off'}: the recording starts at ${segs[0] && segs[0].offset.toFixed(3)}s, nothing before the flag (${bt[T].toFixed(3)}s) sounds`);
      if (ci) F(bars[0] === -1 && bars[1] === T, 'trim, count-in on: the count-in counts into the trimmed start');
    }
    // a flag between bar lines, no count-in: the audio from the flag to the next bar line plays as the lead-in
    const flag = bt[T] - 0.6;
    await setEdit(pg, `E.setStart(null, ${flag})`);
    await watchBars(pg); await play(pg, 0, false); await pg.waitForTimeout(3000);
    { const s = await sched(pg), segs = await pg.evaluate(() => window.stagedrums.transport._aSegs.map(x => ({ ...x }))); await stop(pg);
      const first = s.find(x => x[0] >= 0);
      F(Math.abs(segs[0].offset - flag) < 0.02, `trim between bar lines, no count: playback starts at the flag (${segs[0].offset.toFixed(3)}s vs ${flag.toFixed(3)}s)`);
      F(first && first[0] === T && Math.abs(first[2] - bt[T]) < 0.03, `trim between bar lines: the chart waits, bar ${T + 1} still lands on its downbeat (${first && ((first[2] - bt[T]) * 1000).toFixed(0)} ms)`); }
    await ctx.close();
  }

  // ---------------------------------------------------------------- splice
  {
    const { pg, ctx } = await openSong(br);
    const bt = await pg.evaluate(() => window.stagedrums.song.audio.barTimes);
    const A = 15, B = 26;   // cut bars 16..26 (Verse 1 entire + ...)
    await setEdit(pg, `E.cut(null, bt[${A}], bt[${B}])`);
    const m = await pg.evaluate(() => window.stagedrums.editMap.cut.join(''));
    F(m.slice(A, B) === '1'.repeat(B - A) && m[A - 1] === '0' && m[B] === '0', `splice: bars ${A + 1}–${B} cut, ${A} and ${B + 1} kept`);
    await watchBars(pg); await play(pg, A - 3, false); await pg.waitForTimeout(4 * (bt[A] - bt[A - 1]) * 1000 + 2500);
    const s = await sched(pg), segs = await pg.evaluate(() => window.stagedrums.transport._aSegs.map(x => ({ ...x }))); await stop(pg);
    const bars = uniq(s.map(x => x[0]));
    F(bars.join(',').startsWith([A - 3, A - 2, A - 1, B, B + 1].join(',')), `splice: plays ${bars.slice(0, 6).map(b => b + 1).join(', ')} — straight across the cut`);
    F(!bars.some(b => b >= A && b < B), 'splice: no cut bar is ever shown');
    const seam = s.find(x => x[0] === B), before = s.find(x => x[0] === A - 1);
    F(seam && Math.abs(seam[2] - bt[B]) < 0.02, `splice: the bar after the seam is bar ${B + 1} of the recording (${seam && ((seam[2] - bt[B]) * 1000).toFixed(0)} ms from its downbeat)`);
    F(seam && before && Math.abs((seam[1] - before[1]) - (bt[A] - bt[A - 1])) < 0.02, `splice: the bar before the seam plays its full length (${seam && ((seam[1] - before[1]) * 1000).toFixed(0)} ms vs ${((bt[A] - bt[A - 1]) * 1000).toFixed(0)} ms)`);
    F(segs.some(x => Math.abs(x.offset - bt[B]) < 0.001), 'splice: the recording is re-started at the seam from bar ' + (B + 1));
    // the crossfade: the new side starts early, from just before its bar line, so both sides cross on the line
    const xf = await pg.evaluate(() => window.stagedrums.transport.seamFade);
    F(xf >= 0.02 && xf <= 0.06, `splice: seam crossfade ${Math.round(xf * 1000)} ms each side`);
    // set length counts only what plays
    const secs = await pg.evaluate(() => { const a = window.stagedrums.song.audio; return [window.StageDrums.Edit.playedSeconds(a.edit, a.barTimes), a.barTimes[a.barTimes.length - 1] - a.barTimes[0]]; });
    F(Math.abs((secs[1] - secs[0]) - (bt[B] - bt[A])) < 0.01, `splice: the song now plays ${secs[0].toFixed(1)} s (was ${secs[1].toFixed(1)})`);

    // ---------------------------------------------------------------- hold / +1 across a seam
    // Chorus 1 is bars 5..15 (index 4..14). Cut 9..12 out of the middle, hold the section.
    const sec = await pg.evaluate(() => { const s = window.stagedrums.tl.sections[1]; return [s.start, s.end, s.name]; });
    const [s0, s1] = sec;
    await setEdit(pg, `E.cut(null, bt[${s0 + 4}], bt[${s0 + 8}])`);
    await watchBars(pg); await play(pg, s0 + 2, false);
    await pg.evaluate(() => window.stagedrums.transport.setHold(true));
    const barLen = bt[s0 + 1] - bt[s0];
    await pg.waitForTimeout(((s1 - s0 - 4) + 3) * barLen * 1000 + 1500);
    let hs = uniq((await sched(pg)).map(x => x[0]));
    await pg.evaluate(() => window.stagedrums.transport.setHold(false)); await stop(pg);
    const loopExp = [s0 + 2, s0 + 3, s0 + 8, s0 + 9, s0 + 10, s0, s0 + 1];   // s0 + 10 is the section's last bar
    F(hs.join(',').startsWith(loopExp.join(',')), `hold across a seam in ${sec[2]}: ${hs.slice(0, 9).map(b => b + 1).join(', ')} (expected ${loopExp.map(b => b + 1).join(', ')})`);
    // the section's last bars cut: hold loops from its last bar that plays
    await setEdit(pg, `E.cut(null, bt[${s1 - 3}], bt[${s1}])`);
    await watchBars(pg); await play(pg, s1 - 5, false);
    await pg.evaluate(() => window.stagedrums.transport.setHold(true));
    await pg.waitForTimeout(4 * barLen * 1000 + 1500);
    hs = uniq((await sched(pg)).map(x => x[0]));
    await pg.evaluate(() => window.stagedrums.transport.setHold(false)); await stop(pg);
    F(hs.join(',').startsWith([s1 - 5, s1 - 4, s0].join(',')), `hold with the section's last 3 bars cut: ${hs.slice(0, 4).map(b => b + 1).join(', ')} — loops from bar ${s1 - 3}`);
    // +1 pass: one more lap of what's left, then on into the next section (past the cut)
    await watchBars(pg); await play(pg, s1 - 5, false);
    await pg.evaluate(() => window.stagedrums.transport.addExtra(1));
    await pg.waitForTimeout(((s1 - 3 - s0) + 4) * barLen * 1000 + 1500);
    hs = uniq((await sched(pg)).map(x => x[0])); await stop(pg);
    const lapEnd = hs.indexOf(s1 - 4, 2);
    F(hs[2] === s0 && lapEnd > 0 && hs[lapEnd + 1] === s1, `+1 pass with a cut tail: ${hs.slice(0, 4).map(b => b + 1).join(', ')} … ${hs.slice(lapEnd - 1, lapEnd + 3).map(b => b + 1).join(', ')} — one more lap, then on to bar ${s1 + 1}`);
    // queued section that starts with a cut: lands on its first bar that plays
    await setEdit(pg, `E.cut(null, bt[${s1}], bt[${s1 + 2}])`);
    await watchBars(pg); await play(pg, s0, false);
    await pg.evaluate(s => window.stagedrums.transport.queueSection(s, true), 2);
    await pg.waitForTimeout(2 * barLen * 1000 + 1200);
    hs = uniq((await sched(pg)).map(x => x[0])); await stop(pg);
    F(hs[1] === s1 + 2, `Go to a section whose first bars are cut: lands on bar ${hs[1] + 1} (expected ${s1 + 3})`);
    await ctx.close();
  }

  // ---------------------------------------------------------------- end flag + fade, fills, tempo
  {
    const { pg, ctx } = await openSong(br);
    const bt = await pg.evaluate(() => window.stagedrums.song.audio.barTimes);
    const E = 40;
    await setEdit(pg, `E.setEnd(null, bt[${E}])`);
    await watchBars(pg);
    await pg.evaluate(() => { const t = window.stagedrums.transport; t.fadeOut = 6; window.__fadeAt = null; const id = setInterval(() => { if (t._fading && window.__fadeAt == null) window.__fadeAt = t.position(); }, 20); });
    await play(pg, E - 4, false);
    await pg.waitForTimeout(5 * (bt[E] - bt[E - 1]) * 1000 + 1500);
    let s = await sched(pg); const r = await pg.evaluate(() => ({ playing: window.stagedrums.transport.playing, fadeAt: window.__fadeAt }));
    await stop(pg); await pg.evaluate(() => { window.stagedrums.transport.fadeOut = 0; });
    const bars = uniq(s.map(x => x[0]));
    F(!bars.some(b => b >= E) && !r.playing, `end flag on bar ${E + 1}: plays ${bars.map(b => b + 1).join(', ')} and stops`);
    F(r.fadeAt != null && r.fadeAt > E - 4 && r.fadeAt < E, `end flag + 6 s fade-out: the fade starts at bar ${r.fadeAt && r.fadeAt.toFixed(1)} — counted to the end flag, not the end of the file`);

    // fills: Hold on a section whose last bars are cut borrows the drummer's fill on its last bar that plays
    const sec = await pg.evaluate(() => { const s = window.stagedrums.tl.sections[1]; return [s.start, s.end]; });
    const [s0, s1] = sec;
    await setEdit(pg, `E.cut(null, bt[${s1 - 3}], bt[${s1}])`);
    await pg.evaluate(() => { const t = window.stagedrums.transport; window.__fill = []; if (!t.__as) { const a = t._aStart.bind(t); t._aStart = (w, o, k, x) => { if (k) window.__fill.push([t._bar, o]); return a(w, o, k, x); }; t.__as = 1; } });
    await play(pg, s1 - 6, false); await pg.evaluate(() => window.stagedrums.transport.setHold(true));
    await pg.waitForTimeout(4 * (bt[s0 + 1] - bt[s0]) * 1000 + 1200);
    const fills = await pg.evaluate(() => window.__fill); await pg.evaluate(() => window.stagedrums.transport.setHold(false)); await stop(pg);
    const fillsAt = await pg.evaluate(() => window.stagedrums.transport.fills);
    F(fills.length > 0 && fillsAt.some(f => fills.some(x => Math.abs(x[1] - bt[f]) < 0.001)), `fills: holding a section with a cut tail splices a real fill (from bar ${fills[0] && bt.findIndex(t => Math.abs(t - fills[0][1]) < 0.001) + 1}) into the drums on bar ${s1 - 3}`);

    // tempo: the trimmed start and the cut are in bars, so a slower tempo keeps both
    const T = 10;
    await setEdit(pg, `E.cut(E.setStart(null, bt[${T}]), bt[15], bt[26])`);
    await pg.evaluate(() => { window.stagedrums.song.audio.tempo = { ratio: 0.9 }; [...document.querySelectorAll('#songList li')].find(l => /Jolene/.test(l.textContent)).click(); });
    await pg.waitForFunction(() => { const t = window.stagedrums.transport; return t.audio && Math.abs(t.audio.barTimes[20] - window.stagedrums.song.audio.barTimes[20] / 0.9) < 0.01; }, null, { timeout: 60000 });
    await watchBars(pg); await play(pg, 0, true);
    await pg.waitForTimeout(3500);
    s = await sched(pg); await stop(pg);
    const first = s.find(x => x[0] >= 0);
    F(first && first[0] === T && Math.abs(first[2] - bt[T] / 0.9) < 0.03, `tempo ×0.9: counted in, bar ${first && first[0] + 1} lands on its downbeat in the slowed recording (${first && ((first[2] - bt[T] / 0.9) * 1000).toFixed(0)} ms)`);
    await watchBars(pg); await play(pg, 13, false);
    await pg.waitForTimeout(3 * (bt[14] - bt[13]) / 0.9 * 1000 + 1500);
    s = await sched(pg); await stop(pg);
    const seam = s.find(x => x[0] === 26);
    F(uniq(s.map(x => x[0])).join(',').startsWith('13,14,26') && seam && Math.abs(seam[2] - bt[26] / 0.9) < 0.03, `tempo ×0.9: the seam still lands on bar 27 of the slowed recording (${seam && ((seam[2] - bt[26] / 0.9) * 1000).toFixed(0)} ms)`);
    await ctx.close();
  }

  // ---------------------------------------------------------------- follower
  {
    const ctx = await br.newContext();
    const { pg: host } = await openSong(br, ctx);
    const fol = await ctx.newPage(); fol.on('pageerror', e => console.log('PAGEERROR(f) ' + e.message));
    await fol.goto(URL + '?t=' + Date.now()); await fol.waitForTimeout(1500);
    await host.evaluate(() => { const s = document.getElementById('roleSelect'); s.value = 'host'; s.dispatchEvent(new Event('change')); });
    await fol.evaluate(() => { const s = document.getElementById('roleSelect'); s.value = 'follower'; s.dispatchEvent(new Event('change')); const d = document.getElementById('dlgSync'); if (d.open) d.close('ok'); else document.getElementById('syncUrl').value = 'ws://localhost:8099'; });
    await host.waitForTimeout(3000);
    const bt = await host.evaluate(() => window.stagedrums.song.audio.barTimes);
    const A = 15, B = 26;
    await setEdit(host, `E.cut(null, bt[${A}], bt[${B}])`);
    await fol.waitForFunction(() => window.stagedrums.song && window.stagedrums.song.audio && window.stagedrums.song.audio.edit, null, { timeout: 8000 }).catch(() => {});
    const fe = await fol.evaluate(() => ({ title: window.stagedrums.song && window.stagedrums.song.title, cut: window.stagedrums.editMap && window.stagedrums.editMap.cut.join('') }));
    F(fe.cut && fe.cut.slice(A, B) === '1'.repeat(B - A), `follower: has the host's edit (${fe.title}), the same bars are cut`);
    const fhid = await fol.evaluate(([A, B]) => [...document.querySelectorAll('[data-bar]')].filter(e => e.matches('.sl, .bar') && +e.dataset.bar >= A && +e.dataset.bar < B).every(e => getComputedStyle(e).display === 'none'), [A, B]);
    F(fhid, 'follower: the cut is hidden on the iPad chart');
    const btn = await fol.evaluate(() => document.getElementById('btnWave').hidden);
    F(btn, 'follower: no editor button on the iPad (edit on the computer)');
    for (const pg of [host, fol]) await pg.evaluate(() => { const t = window.stagedrums.transport; window.__b = []; t.onBar = ((ob) => (b, x) => { window.__b.push([b, performance.timeOrigin + performance.now()]); ob && ob(b, x); })(t.onBar); });
    await play(host, A - 3, false);
    await host.waitForTimeout(5 * (bt[A] - bt[A - 1]) * 1000 + 1500);
    const hb = await host.evaluate(() => window.__b), fb = await fol.evaluate(() => window.__b);
    await stop(host);
    const hs = uniq(hb.map(x => x[0])), fs = uniq(fb.map(x => x[0]));
    F(fs.includes(B) && fs.indexOf(B) === fs.indexOf(A - 1) + 1, `follower: walks ${fs.slice(0, 6).map(b => b + 1).join(', ')} — across the seam with the host (${hs.slice(0, 6).map(b => b + 1).join(', ')})`);
    F(!fs.some(b => b >= A && b < B), 'follower: never shows a cut bar');
    const hB = hb.find(x => x[0] === B), fB = fb.find(x => x[0] === B);
    F(hB && fB && Math.abs(hB[1] - fB[1]) < 80, `follower: bar ${B + 1} lights ${hB && fB ? Math.round(fB[1] - hB[1]) : '?'} ms after the host's`);
    await ctx.close();
  }

  // ---------------------------------------------------------------- the editor itself: mouse, undo/redo, restore, persistence
  {
    const { pg, ctx } = await openSong(br);
    const bt = await pg.evaluate(() => window.stagedrums.song.audio.barTimes);
    await pg.evaluate(() => document.getElementById('btnWave').click());
    await pg.waitForFunction(() => document.getElementById('dlgWave').open);
    await pg.waitForTimeout(300);
    const box = await pg.locator('#wvMain').boundingBox();
    // view: bars 10..40
    await pg.evaluate(([a, b]) => { const S = window.StageDrums.WaveEditor.state; S.v0 = a; S.vd = b - a; window.StageDrums.WaveEditor.draw(); }, [bt[10], bt[40]]);
    const xOf = t => box.x + (t - bt[10]) / (bt[40] - bt[10]) * box.width;
    // drag a selection from just after bar 20 to just before bar 30 → snaps to bar lines 20..30
    await pg.mouse.move(xOf(bt[20] + 0.2), box.y + box.height / 2); await pg.mouse.down();
    await pg.mouse.move(xOf(bt[25]), box.y + box.height / 2, { steps: 4 }); await pg.mouse.move(xOf(bt[30] - 0.2), box.y + box.height / 2, { steps: 4 }); await pg.mouse.up();
    const sel = await pg.evaluate(() => window.StageDrums.WaveEditor.state.sel);
    F(sel && Math.abs(sel[0] - bt[20]) < 0.001 && Math.abs(sel[1] - bt[30]) < 0.001, `editor: a drag selects bars 21–30, snapped to bar lines (${sel && sel.map(x => x.toFixed(2))})`);
    await pg.click('#wvCut');
    let e = await pg.evaluate(() => window.stagedrums.song.audio.edit);
    F(e && e.keep.length === 2 && Math.abs(e.keep[0][1] - bt[20]) < 0.001 && Math.abs(e.keep[1][0] - bt[30]) < 0.001, `editor: Cut saves an edit list of kept stretches ${JSON.stringify(e)}`);
    // drag the start flag (it sits at 0, out of view: zoom to the top first) onto bar 3
    await pg.evaluate(([a, b]) => { const S = window.StageDrums.WaveEditor.state; S.v0 = a; S.vd = b - a; window.StageDrums.WaveEditor.draw(); }, [0, bt[12]]);
    const x2 = t => box.x + t / bt[12] * box.width;
    await pg.mouse.move(x2(0) + 2, box.y + box.height - 15); await pg.mouse.down();
    await pg.mouse.move(x2(bt[2] + 0.3), box.y + box.height - 15, { steps: 6 }); await pg.mouse.up();
    e = await pg.evaluate(() => window.stagedrums.song.audio.edit);
    F(e && Math.abs(e.keep[0][0] - bt[2]) < 0.001, `editor: dragging the start flag snaps it to bar 3 (${e && e.keep[0][0]})`);
    // undo twice → no edit; redo twice → both back
    await pg.keyboard.press('Control+z');
    e = await pg.evaluate(() => window.stagedrums.song.audio.edit);
    F(e && e.keep[0][0] === 0 && e.keep.length === 2, 'editor: ⌘Z undoes the start flag, the cut stays');
    await pg.keyboard.press('Control+z');
    e = await pg.evaluate(() => window.stagedrums.song.audio.edit || null);
    const shown = await pg.evaluate(() => getComputedStyle(document.querySelector('.sl[data-bar="22"], .bar[data-bar="22"]') || document.body).display);
    F(e === null && shown !== 'none', 'editor: a second ⌘Z undoes the cut — no edit left, the bars are back on the chart');
    await pg.keyboard.press('Control+Shift+z'); await pg.keyboard.press('Control+Shift+z');
    e = await pg.evaluate(() => window.stagedrums.song.audio.edit);
    F(e && e.keep.length === 2 && Math.abs(e.keep[0][0] - bt[2]) < 0.001, 'editor: ⇧⌘Z redoes both');
    // click inside the cut → selects it; Restore puts it back
    await pg.evaluate(([a, b]) => { const S = window.StageDrums.WaveEditor.state; S.v0 = a; S.vd = b - a; window.StageDrums.WaveEditor.draw(); }, [bt[10], bt[40]]);
    await pg.mouse.click(xOf(bt[25]), box.y + box.height / 2);
    await pg.click('#wvRestore');
    e = await pg.evaluate(() => window.stagedrums.song.audio.edit);
    F(e && e.keep.length === 1 && Math.abs(e.keep[0][0] - bt[2]) < 0.001, `editor: clicking a cut and pressing Restore brings it back (${JSON.stringify(e)})`);
    // the end flag sits at the right edge of the whole-song view: drag it onto bar 61
    const dur = await pg.evaluate(() => { const S = window.StageDrums.WaveEditor.state; S.v0 = 0; S.vd = S.dur; window.StageDrums.WaveEditor.draw(); return S.dur; });
    const x3 = t => box.x + t / dur * box.width;
    await pg.mouse.move(box.x + box.width - 3, box.y + box.height - 15); await pg.mouse.down();
    await pg.mouse.move(x3(bt[60] + 0.3), box.y + box.height - 15, { steps: 8 }); await pg.mouse.up();
    e = await pg.evaluate(() => window.stagedrums.song.audio.edit);
    const endCut = await pg.evaluate(() => window.stagedrums.editMap && window.stagedrums.editMap.cut.slice(58).join(''));
    F(e && Math.abs(e.keep[e.keep.length - 1][1] - bt[60]) < 0.001 && endCut.startsWith('00') && !endCut.slice(2).includes('0'), `editor: dragging the end flag snaps it to bar 61 — bars 61 on are left out (${endCut})`);
    await pg.keyboard.press('Control+z');
    // keep a cut, close, reload: still there (it lives with your faders, outside the song)
    await setEdit(pg, `E.cut(cur, bt[20], bt[30])`);
    await pg.evaluate(() => document.getElementById('dlgWave').close());
    await pg.reload(); await pg.waitForFunction(() => window.stagedrums && window.stagedrums.song && window.stagedrums.transport.audio, null, { timeout: 40000 });
    e = await pg.evaluate(() => window.stagedrums.song.audio.edit);
    F(e && e.keep.length === 2, 'reload: the edit is still there');
    // a shipped revision replaces the song wholesale: the edit comes back on top, like your faders
    await pg.evaluate(() => { const k = 'stagedrums.songs'; const ss = JSON.parse(localStorage.getItem(k)); const s = ss.find(x => /Jolene/.test(x.title)); s.rev = 0; delete s.audio.edit; localStorage.setItem(k, JSON.stringify(ss)); });
    await pg.reload(); await pg.waitForFunction(() => window.stagedrums && window.stagedrums.song && window.stagedrums.transport.audio, null, { timeout: 40000 });
    e = await pg.evaluate(() => ({ edit: window.stagedrums.song.audio.edit, rev: window.stagedrums.song.rev, cut: window.stagedrums.editMap && window.stagedrums.editMap.cutBars }));
    F(e.edit && e.edit.keep.length === 2 && e.rev > 0 && e.cut === 12, `shipped revision merge (rev ${e.rev}): the edit is kept, ${e.cut} bars still cut`);
    await ctx.close();
  }

  await br.close();
  console.log(fails ? `\n${fails} FAILED` : '\nall passed');
})();
