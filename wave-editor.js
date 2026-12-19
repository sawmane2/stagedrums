/* StageDrums — the waveform editor: see the recording, set where the song starts, cut stretches out.
 *
 * Draws every stem summed, with the bar grid and section names over it. Edits are an edit list
 * (edit.js) saved in the song; the recording itself is never touched. Times here are always the
 * recording's own seconds (before any tempo change), the same as audio.barTimes.
 */
(function (global) {
  'use strict';
  const SD = global.StageDrums = global.StageDrums || {};
  const $ = id => document.getElementById(id);
  const PEAK_RATE = 100;     // overview bins per second of recording
  let H = null;              // the app's hooks (init)
  const st = {
    v0: 0, vd: 30, cursor: 0, sel: null, drag: null, peaks: null, peaksKey: null, dur: 0,
    undo: [], redo: [], songId: null, raw: null, rawGain: null, raf: 0, fine: null,
  };

  // ---------- data ----------
  const song = () => H && H.song();
  const audio = () => { const s = song(); return s && s.audio; };
  const barTimes = () => (audio() && audio().barTimes) || [];
  const edit = () => audio() && audio().edit || null;
  const bar1 = () => audio() && audio().bar1 || null;   // bar 1 moved by hand: { t, was }
  function sections() {
    const tl = H.tl(), bt = barTimes(); if (!tl) return [];
    return tl.sections.map(s => ({ name: s.name, start: s.start, end: s.end, t0: bt[s.start], t1: bt[s.end] }));
  }
  /** Min/max of all stems summed (channel 0 + 1 averaged), PEAK_RATE bins per second. */
  function computePeaks() {
    const stems = H.stems(); if (!stems) return null;
    const bufs = []; for (const v of Object.values(stems)) for (const b of v) if (b) bufs.push(b);
    if (!bufs.length) return null;
    const sr = bufs[0].sampleRate, len = Math.max(...bufs.map(b => b.length));
    const per = Math.max(1, Math.round(sr / PEAK_RATE)), n = Math.ceil(len / per);
    const mn = new Float32Array(n), mx = new Float32Array(n);
    const chans = bufs.map(b => [b.getChannelData(0), b.numberOfChannels > 1 ? b.getChannelData(1) : b.getChannelData(0), b.length]);
    for (let k = 0; k < n; k++) {
      let lo = 0, hi = 0; const e = Math.min(len, (k + 1) * per);
      for (let i = k * per; i < e; i += 3) {
        let x = 0; for (const [l, r, L] of chans) if (i < L) x += (l[i] + r[i]) * 0.5;
        if (x < lo) lo = x; else if (x > hi) hi = x;
      }
      mn[k] = lo; mx[k] = hi;
    }
    let pk = 0; for (let k = 0; k < n; k++) pk = Math.max(pk, mx[k], -mn[k]);
    return { mn, mx, n, scale: pk > 0 ? 0.95 / pk : 1, sr, len, bufs: chans };
  }
  /** At close zoom: min/max per pixel column straight from the samples. */
  function fineColumns(W) {
    const p = st.peaks; const key = `${st.v0.toFixed(4)}|${st.vd.toFixed(4)}|${W}`;
    if (st.fine && st.fine.key === key) return st.fine;
    const mn = new Float32Array(W), mx = new Float32Array(W);
    for (let c = 0; c < W; c++) {
      const a = Math.floor((st.v0 + st.vd * c / W) * p.sr), b = Math.max(a + 1, Math.floor((st.v0 + st.vd * (c + 1) / W) * p.sr));
      let lo = 0, hi = 0;
      for (let i = Math.max(0, a); i < Math.min(p.len, b); i++) { let x = 0; for (const [l, r, L] of p.bufs) if (i < L) x += (l[i] + r[i]) * 0.5; if (x < lo) lo = x; if (x > hi) hi = x; }
      mn[c] = lo; mx[c] = hi;
    }
    return (st.fine = { key, mn, mx });
  }

  // ---------- geometry ----------
  const mainCv = () => $('wvMain'), overCv = () => $('wvOverview');
  function fit(cv) {
    const dpr = global.devicePixelRatio || 1, r = cv.getBoundingClientRect();
    const w = Math.max(50, Math.round(r.width * dpr)), h = Math.max(20, Math.round(r.height * dpr));
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    return { w, h, dpr };
  }
  const tx = (t, W) => (t - st.v0) / st.vd * W;
  const xt = (x, W) => st.v0 + x / W * st.vd;
  function clampView() {
    st.vd = Math.max(1.5, Math.min(st.dur || 1, st.vd));
    st.v0 = Math.max(0, Math.min((st.dur || 1) - st.vd, st.v0));
  }
  /** Snap a recording time to the grid the user chose: bar lines, or section edges (and the ends). */
  function snap(t) {
    const bt = barTimes(); if (!bt.length) return t;
    if ($('wvSnap').value === 'section') {
      const pts = sections().map(s => s.t0).concat([bt[bt.length - 1]]);
      return pts.reduce((a, b) => Math.abs(b - t) < Math.abs(a - t) ? b : a, pts[0]);
    }
    return SD.Edit.snapBar(bt, t).t;
  }
  const barAt = t => { const bt = barTimes(); let i = 0; while (i + 1 < bt.length - 1 && bt[i + 1] <= t + 1e-6) i++; return i; };
  const fmt = t => { if (t == null || !isFinite(t)) return '—'; const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s.toFixed(1).padStart(4, '0')}`; };

  // ---------- drawing ----------
  function regions() {
    const e = edit(), S = SD.Edit;
    return { start: S.startOf(e), end: S.endOf(e) ?? st.dur, cuts: S.cuts(e) };
  }
  function draw() {
    if (!$('dlgWave').open || !st.peaks) return;
    drawMain(); drawOverview(); info();
  }
  function wave(g, W, Hh, colOf, mnA, mxA, x0, x1) {
    const mid = Hh / 2, sc = st.peaks.scale * mid;
    for (let x = x0; x < x1; x++) {
      g.fillStyle = colOf(x);
      const lo = mnA(x), hi = mxA(x);
      g.fillRect(x, mid - hi * sc, 1, Math.max(1, (hi - lo) * sc));
    }
  }
  function drawMain() {
    const cv = mainCv(), { w: W, h: Hh, dpr } = fit(cv), g = cv.getContext('2d');
    const css = getComputedStyle(document.documentElement);
    g.fillStyle = css.getPropertyValue('--bg') || '#0f1115'; g.fillRect(0, 0, W, Hh);
    const R = regions(), dragStart = st.drag && st.drag.kind === 'start' ? st.drag.t : null, dragEnd = st.drag && st.drag.kind === 'end' ? st.drag.t : null;
    const S0 = dragStart ?? R.start, E0 = dragEnd ?? R.end;
    const inCut = t => t < S0 || t >= E0 || R.cuts.some(([a, b]) => t >= a && t < b);
    // waveform
    const p = st.peaks, binsPerPx = st.vd * PEAK_RATE / W;
    const colOf = x => inCut(xt(x + 0.5, W)) ? '#5a3a3f' : '#4fa3d9';
    if (binsPerPx < 1.5) { const f = fineColumns(W); wave(g, W, Hh, colOf, x => f.mn[x], x => f.mx[x], 0, W); }
    else wave(g, W, Hh, colOf, x => { const a = Math.floor(xt(x, W) * PEAK_RATE), b = Math.max(a + 1, Math.floor(xt(x + 1, W) * PEAK_RATE)); let lo = 0; for (let k = Math.max(0, a); k < Math.min(p.n, b); k++) lo = Math.min(lo, p.mn[k]); return lo; },
                         x => { const a = Math.floor(xt(x, W) * PEAK_RATE), b = Math.max(a + 1, Math.floor(xt(x + 1, W) * PEAK_RATE)); let hi = 0; for (let k = Math.max(0, a); k < Math.min(p.n, b); k++) hi = Math.max(hi, p.mx[k]); return hi; }, 0, W);
    // trimmed and cut stretches
    const shade = (a, b, col) => { const x0 = Math.max(0, tx(a, W)), x1 = Math.min(W, tx(b, W)); if (x1 > x0) { g.fillStyle = col; g.fillRect(x0, 0, x1 - x0, Hh); } return [x0, x1]; };
    shade(0, S0, 'rgba(0,0,0,.55)'); shade(E0, st.dur + 1, 'rgba(0,0,0,.55)');
    g.font = `${11 * dpr}px system-ui, sans-serif`;
    for (const [a, b] of R.cuts) {
      const [x0, x1] = shade(a, b, 'rgba(255,80,80,.16)');
      if (x1 - x0 > 60 * dpr) { g.fillStyle = '#ff8a8a'; const bars = barAt(b) - barAt(a); g.fillText(`✂ cut · ${bars} bars · ${fmt(b - a)}`, x0 + 6 * dpr, Hh - 8 * dpr); }
    }
    // bar lines and sections
    const bt = barTimes(), pxBar = bt.length > 1 ? (bt[bt.length - 1] - bt[0]) / (bt.length - 1) / st.vd * W : 0;
    const secStarts = new Map(sections().map(s => [s.start, s.name]));
    for (let i = 0; i < bt.length; i++) {
      const x = tx(bt[i], W); if (x < -2 || x > W + 2) continue;
      const isSec = secStarts.has(i) || i === bt.length - 1;
      if (!isSec && pxBar < 5 * dpr) continue;
      g.fillStyle = isSec ? 'rgba(255,176,32,.85)' : 'rgba(255,255,255,.16)';
      g.fillRect(Math.round(x), 0, isSec ? Math.max(1, dpr * 1.5) : 1, Hh);
      if (!isSec && pxBar > 26 * dpr) { g.fillStyle = 'rgba(255,255,255,.4)'; g.fillText(String(i + 1), x + 3 * dpr, 24 * dpr); }
    }
    for (const s of sections()) {
      const x = tx(s.t0, W), x1 = tx(s.t1, W); if (x1 < 0 || x > W) continue;
      g.fillStyle = '#ffb020'; g.font = `600 ${12 * dpr}px system-ui, sans-serif`;
      const lx = Math.max(x, 0) + 4 * dpr; if (lx < x1 - 20 * dpr) g.fillText(s.name, lx, 12 * dpr);
    }
    // selection
    if (st.sel) { const [a, b] = st.sel; const x0 = tx(a, W), x1 = tx(b, W); g.fillStyle = 'rgba(58,209,255,.22)'; g.fillRect(x0, 0, x1 - x0, Hh); g.fillStyle = '#3ad1ff'; g.fillRect(x0, 0, dpr, Hh); g.fillRect(x1 - dpr, 0, dpr, Hh); }
    // flags
    const flag = (t, col, label, left) => {
      const x = tx(t, W); if (x < -10 || x > W + 10) return;
      g.fillStyle = col; g.fillRect(Math.round(x) - dpr, 0, 2 * dpr, Hh);
      g.beginPath(); const d = 9 * dpr;
      if (left) { g.moveTo(x, Hh - 2 * d); g.lineTo(x - d * 1.4, Hh - d * 1.5); g.lineTo(x, Hh - d); } else { g.moveTo(x, Hh - 2 * d); g.lineTo(x + d * 1.4, Hh - d * 1.5); g.lineTo(x, Hh - d); }
      g.fill(); g.font = `600 ${11 * dpr}px system-ui, sans-serif`; g.fillText(label, left ? x - 40 * dpr : x + 4 * dpr, Hh - 2.3 * d);
    };
    flag(S0, '#3be07a', 'start', false);
    flag(Math.min(E0, st.dur), '#ff5a5a', 'end', true);
    // bar 1: a flag at the top, purple, dragged freely (it marks the song's downbeat, not a bar line to snap to)
    if (bt.length > 1) {
      const t1 = st.drag && st.drag.kind === 'bar1' ? st.drag.t : bt[0], x = tx(t1, W);
      if (x > -10 && x < W + 10) {
        const d = 9 * dpr, b = bar1();
        if (b) { const xw = tx(b.was, W); g.fillStyle = 'rgba(180,140,255,.35)'; g.fillRect(Math.round(xw), 0, dpr, Hh); }
        g.fillStyle = '#b48cff'; g.fillRect(Math.round(x) - dpr, 0, 2 * dpr, Hh);
        g.beginPath(); g.moveTo(x, d * 0.4); g.lineTo(x + d * 1.4, d * 0.9); g.lineTo(x, d * 1.4); g.fill();
        g.font = `600 ${11 * dpr}px system-ui, sans-serif`; g.fillText(b ? 'bar 1 (moved)' : 'bar 1', x + 4 * dpr, d * 2.6);
      }
    }
    // cursor + playhead
    const cx = tx(st.cursor, W); g.fillStyle = 'rgba(255,255,255,.8)'; g.fillRect(Math.round(cx), 0, 1, Hh);
    const ph = playhead(); if (ph != null) { const x = tx(ph, W); g.fillStyle = '#ffe14d'; g.fillRect(Math.round(x) - dpr, 0, 2 * dpr, Hh); }
  }
  function drawOverview() {
    const cv = overCv(), { w: W, h: Hh } = fit(cv), g = cv.getContext('2d'), p = st.peaks;
    g.fillStyle = '#0b0d11'; g.fillRect(0, 0, W, Hh);
    const R = regions(), mid = Hh / 2;
    for (let x = 0; x < W; x++) {
      const a = Math.floor(x / W * p.n), b = Math.max(a + 1, Math.floor((x + 1) / W * p.n)); let lo = 0, hi = 0;
      for (let k = a; k < Math.min(p.n, b); k++) { lo = Math.min(lo, p.mn[k]); hi = Math.max(hi, p.mx[k]); }
      const t = x / W * st.dur; const cut = t < R.start || t >= R.end || R.cuts.some(([u, v]) => t >= u && t < v);
      g.fillStyle = cut ? '#4a2c31' : '#3b7fae'; g.fillRect(x, mid - hi * p.scale * mid, 1, Math.max(1, (hi - lo) * p.scale * mid));
    }
    for (const s of sections()) { g.fillStyle = 'rgba(255,176,32,.6)'; g.fillRect(Math.round(s.t0 / st.dur * W), 0, 1, Hh); }
    g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.strokeRect(st.v0 / st.dur * W, 1, st.vd / st.dur * W, Hh - 2);
    const ph = playhead(); if (ph != null) { g.fillStyle = '#ffe14d'; g.fillRect(ph / st.dur * W, 0, 2, Hh); }
  }
  function info() {
    const bt = barTimes(), m = SD.Edit.toBars(edit(), bt), R = regions(), S = song();
    const played = SD.Edit.playedSeconds(edit(), bt) || (bt[bt.length - 1] - bt[0]);
    let txt = `Start ${fmt(R.start)} (bar ${m.top + 1}) · ${R.cuts.length} cut${R.cuts.length === 1 ? '' : 's'} · ${m.cutBars} bar${m.cutBars === 1 ? '' : 's'} left out · plays ${fmt(played)} of ${fmt(bt[bt.length - 1] - bt[0])}`;
    if (st.sel) {
      const a = barAt(st.sel[0]), b = barAt(st.sel[1] - 0.001) + 1;
      const names = [...new Set(sections().filter(s => s.start < b && s.end > a).map(s => s.name))];
      txt += `   |   selected bars ${a + 1}–${b} (${b - a} bars, ${fmt(st.sel[1] - st.sel[0])})${names.length ? ' · ' + names.join(', ') : ''}`;
    } else txt += `   |   cursor ${fmt(st.cursor)}, bar ${barAt(st.cursor) + 1}`;
    $('wvInfo').textContent = txt;
    $('wvCut').disabled = !st.sel; $('wvRestore').disabled = !st.sel || !selTouchesCut();
    $('wvUndo').disabled = !st.undo.length; $('wvRedo').disabled = !st.redo.length;
    $('wvTitle').textContent = S ? S.title : '';
    const b = bar1(); if ($('wvBar1Reset')) $('wvBar1Reset').hidden = !b;
    if (b) $('wvInfo').textContent += `   |   bar 1 moved ${b.t < b.was ? 'earlier' : 'later'} by ${Math.round(Math.abs(b.t - b.was) * 1000)} ms`;
  }
  function selTouchesCut() { if (!st.sel) return false; const R = regions(), [a, b] = st.sel; return a < R.start - 0.01 || b > R.end + 0.01 || R.cuts.some(([u, v]) => u < b - 0.01 && v > a + 0.01); }

  // ---------- listening ----------
  function playhead() {
    if (st.raw) return st.raw.offset + (H.ctx.currentTime - st.raw.ctx);
    const t = H.transport;
    if (t.playing && t.audio && t._aSegs && t._aSegs.length) {
      const now = t.ctx.currentTime - (t.latency || 0); let seg = t._aSegs[0]; for (const s of t._aSegs) if (s.ctx <= now) seg = s;
      if (now < seg.ctx) return null;
      return (seg.offset + (now - seg.ctx)) * H.tempo();
    }
    return null;
  }
  function stopRaw() { if (!st.raw) return; for (const s of st.raw.srcs) { try { s.stop(); } catch (e) {} } try { st.raw.g.disconnect(); } catch (e) {} st.raw = null; }
  /** The recording as recorded, from the cursor: cuts and the start flag ignored, so you hear what you're cutting. */
  function hear(from) {
    stop(); const stems = H.stems(); if (!stems) return;
    const ctx = H.ctx, g = ctx.createGain(); g.gain.value = H.master(); g.connect(H.out());
    const lv = H.levels(), srcs = [], when = ctx.currentTime + 0.03;
    for (const [k, v] of Object.entries(stems)) {
      const level = $('wvVocals').checked ? 1 : (lv[k] ?? 1); if (!level) continue;   // ticked: the whole record, singer and guitar too
      const sg = ctx.createGain(); sg.gain.value = level; sg.connect(g);
      for (const b of v) { if (!b || from >= b.duration) continue; const s = ctx.createBufferSource(); s.buffer = b; s.connect(sg); s.start(when, from); srcs.push(s); }
    }
    st.raw = { srcs, g, ctx: when, offset: from };
    loop();
  }
  function playEdit(from) {
    stop();
    const m = SD.Edit.toBars(edit(), barTimes());
    let bar = barAt(from); if (from < m.startSec || bar < m.top) bar = m.top;
    H.playFrom(bar); loop();
  }
  function stop() { stopRaw(); H.stop(); }
  function loop() { cancelAnimationFrame(st.raf); const f = () => { if (!$('dlgWave').open) return; draw(); if (st.raw || H.transport.playing) { follow(); st.raf = requestAnimationFrame(f); } }; st.raf = requestAnimationFrame(f); }
  function follow() { const ph = playhead(); if (ph == null || st.drag) return; if (ph > st.v0 + st.vd * 0.92 || ph < st.v0) { st.v0 = ph - st.vd * 0.1; clampView(); } }

  // ---------- editing ----------
  function commit(next) {
    const before = JSON.stringify(edit() || null), after = JSON.stringify(SD.Edit.normalize(next) || null);
    if (before === after) { draw(); return; }
    st.undo.push(before); if (st.undo.length > 200) st.undo.shift(); st.redo = [];
    H.setEdit(JSON.parse(after)); draw();
  }
  function undo() { if (!st.undo.length) return; st.redo.push(JSON.stringify(edit() || null)); H.setEdit(JSON.parse(st.undo.pop())); st.sel = null; draw(); }
  function redo() { if (!st.redo.length) return; st.undo.push(JSON.stringify(edit() || null)); H.setEdit(JSON.parse(st.redo.pop())); st.sel = null; draw(); }
  function cutSel() {
    if (!st.sel) return; const [a, b] = st.sel; if (b - a < 0.05) return;
    const R = regions();
    // a selection that reaches the start (or end) flag moves that flag instead of leaving a cut against it
    let e = edit();
    if (a <= R.start + 0.05) e = SD.Edit.setStart(e, b);
    else if (b >= R.end - 0.05) e = SD.Edit.setEnd(e, a);
    else e = SD.Edit.cut(e, a, b);
    const m = SD.Edit.toBars(e, barTimes()); if (!m.kept) return;   // never cut the whole song
    st.sel = null; commit(e);
  }
  function restoreSel() {
    if (!st.sel) return; const [a, b] = st.sel, R = regions(); let e = edit();
    if (a < R.start - 0.01) e = SD.Edit.setStart(e, a);
    if (b > R.end + 0.01) e = SD.Edit.setEnd(e, b >= st.dur - 0.05 ? null : b);
    e = SD.Edit.restore(e, a, b);
    st.sel = null; commit(e);
  }

  // ---------- pointer ----------
  function evT(ev, cv) { const r = cv.getBoundingClientRect(), W = cv.width; return { x: (ev.clientX - r.left) * W / r.width, W, t: xt((ev.clientX - r.left) * W / r.width, W) }; }
  function onDown(ev) {
    const cv = mainCv(); const { x, W, t } = evT(ev, cv); cv.setPointerCapture(ev.pointerId);
    const R = regions(), grab = 9 * (global.devicePixelRatio || 1), bt = barTimes();
    const top = (ev.clientY - cv.getBoundingClientRect().top) / cv.getBoundingClientRect().height < 0.4;   // bar 1's flag is at the top
    if (bt.length > 1 && Math.abs(x - tx(bt[0], W)) < grab && (top || Math.abs(x - tx(R.start, W)) >= grab)) st.drag = { kind: 'bar1', t: bt[0] };
    else if (Math.abs(x - tx(R.start, W)) < grab) st.drag = { kind: 'start', t: R.start };
    else if (Math.abs(x - tx(Math.min(R.end, st.dur), W)) < grab) st.drag = { kind: 'end', t: Math.min(R.end, st.dur) };
    else st.drag = { kind: 'sel', a: t, x0: x, moved: false };
    draw();
  }
  function onMove(ev) {
    if (!st.drag) return; const { x, t } = evT(ev, mainCv());
    const d = st.drag;
    if (d.kind === 'bar1') { const bt = barTimes(); d.t = Math.max(0, Math.min(bt[1] - 0.2, t)); }
    else if (d.kind === 'start') d.t = Math.max(0, Math.min(regions().end - 0.5, ev.altKey ? t : snap(t)));
    else if (d.kind === 'end') d.t = Math.max(regions().start + 0.5, Math.min(st.dur, snap(t)));
    else { if (Math.abs(x - d.x0) > 4) d.moved = true; if (d.moved) { const a = snap(d.a), b = snap(t); st.sel = a === b ? null : [Math.min(a, b), Math.max(a, b)]; } }
    draw();
  }
  function onUp(ev) {
    const d = st.drag; st.drag = null; if (!d) return;
    if (d.kind === 'bar1') { if (H.setBar1) H.setBar1(d.t); }
    else if (d.kind === 'start') commit(SD.Edit.setStart(edit(), d.t));
    else if (d.kind === 'end') commit(SD.Edit.setEnd(edit(), d.t >= st.dur - 0.05 || d.t >= barTimes()[barTimes().length - 1] - 0.01 ? null : d.t));
    else if (!d.moved) {
      // a click: move the cursor; clicking inside a cut (or a trimmed end) selects it, ready for Restore
      st.cursor = Math.max(0, Math.min(st.dur, d.a)); const R = regions(), t = d.a;
      const c = R.cuts.find(([u, v]) => t >= u && t < v);
      st.sel = c ? c.slice() : t < R.start ? [0, R.start] : t >= R.end ? [R.end, st.dur] : null;
      if (st.raw) hear(st.cursor);
    }
    draw();
  }
  function zoom(f, at) { const c = at ?? (st.v0 + st.vd / 2), k = (c - st.v0) / st.vd; st.vd *= f; clampView(); st.v0 = c - k * st.vd; clampView(); draw(); }
  function onWheel(ev) {
    ev.preventDefault(); const { t } = evT(ev, mainCv());
    if (ev.ctrlKey || ev.metaKey || Math.abs(ev.deltaY) > Math.abs(ev.deltaX) && !ev.shiftKey) zoom(Math.exp(ev.deltaY * 0.002), t);
    else { st.v0 += (ev.deltaX || ev.deltaY) / mainCv().width * st.vd; clampView(); draw(); }
  }
  function onOver(ev) {
    const cv = overCv(), r = cv.getBoundingClientRect();
    const go = e => { st.v0 = (e.clientX - r.left) / r.width * st.dur - st.vd / 2; clampView(); draw(); };
    cv.setPointerCapture(ev.pointerId); go(ev);
    cv.onpointermove = e => go(e); cv.onpointerup = () => { cv.onpointermove = null; };
  }
  function onKey(ev) {
    if (!$('dlgWave').open) return;
    if (/INPUT|SELECT|TEXTAREA/.test(ev.target.tagName) && ev.target.type !== 'checkbox') return;
    const mod = ev.metaKey || ev.ctrlKey;
    if (ev.code === 'Space') { ev.preventDefault(); ev.stopPropagation(); if (st.raw || H.transport.playing) stop(); else hear(st.cursor); }
    else if (mod && ev.key.toLowerCase() === 'z') { ev.preventDefault(); ev.shiftKey ? redo() : undo(); }
    else if (ev.key === 'Delete' || ev.key === 'Backspace') { ev.preventDefault(); cutSel(); }
    else if (ev.key === '+' || ev.key === '=') zoom(0.6);
    else if (ev.key === '-') zoom(1 / 0.6);
    else if (ev.key === 'Escape' && st.sel) { ev.preventDefault(); st.sel = null; draw(); }
    else return;
    ev.stopPropagation();
  }

  // ---------- open / init ----------
  function open() {
    const s = song(); if (!s || !s.audio || !barTimes().length) return;
    if (!H.stems()) { alert('The recording is still loading (or isn\'t on this computer). Try again once it plays.'); return; }
    const key = s.id + '|' + Object.keys(H.stems()).join(',') + '|' + Object.values(H.stems()).map(v => v[0] && v[0].length).join(',');
    if (st.peaksKey !== key) { st.peaks = computePeaks(); st.peaksKey = key; st.fine = null; }
    if (st.songId !== s.id) { st.undo = []; st.redo = []; st.sel = null; st.songId = s.id; st.cursor = SD.Edit.startOf(edit()); }
    st.dur = st.peaks.len / st.peaks.sr;
    st.vd = st.dur; st.v0 = 0; clampView();
    $('dlgWave').showModal();
    requestAnimationFrame(draw);
  }
  function init(hooks) {
    H = hooks;
    const cv = mainCv(); if (!cv) return;
    cv.addEventListener('pointerdown', onDown); cv.addEventListener('pointermove', onMove);
    cv.addEventListener('pointerup', onUp); cv.addEventListener('pointercancel', () => { st.drag = null; draw(); });
    cv.addEventListener('wheel', onWheel, { passive: false });
    cv.addEventListener('dblclick', ev => { const { t } = evT(ev, cv); st.cursor = t; hear(t); });
    overCv().addEventListener('pointerdown', onOver);
    document.addEventListener('keydown', onKey, true);
    $('wvHear').onclick = () => hear(st.cursor);
    $('wvPlayEdit').onclick = () => playEdit(st.cursor);
    $('wvStop').onclick = stop;
    $('wvCut').onclick = cutSel; $('wvRestore').onclick = restoreSel;
    $('wvUndo').onclick = undo; $('wvRedo').onclick = redo;
    $('wvZoomIn').onclick = () => zoom(0.5); $('wvZoomOut').onclick = () => zoom(2);
    $('wvZoomAll').onclick = () => { st.v0 = 0; st.vd = st.dur; clampView(); draw(); };
    $('wvSnap').onchange = draw;
    if ($('wvBar1Reset')) $('wvBar1Reset').onclick = () => { if (H.setBar1) H.setBar1(null); draw(); };
    $('wvReset').onclick = () => { if (!edit()) return; if (confirm('Remove every cut and put the start back at the top of the recording?')) { st.sel = null; commit(null); } };
    $('dlgWave').addEventListener('close', () => { stopRaw(); cancelAnimationFrame(st.raf); });
    global.addEventListener('resize', () => { st.fine = null; draw(); });
  }

  SD.WaveEditor = { init, open, draw, state: st, cut: cutSel, restore: restoreSel, undo, redo, commit, hear, stop, playEdit, snap, tx: (t, W) => tx(t, W), xt: (x, W) => xt(x, W) };
})(window);
