/* StageDrums — the waveform editor's edit list.
 *
 * Nothing about the recording is ever re-rendered. A song carries `audio.edit = { keep: [[s, e], …] }`:
 * the stretches of the *recording* (seconds, before any tempo change) that play, in order. The first
 * stretch's start is the trimmed start; the gaps between stretches are cuts; `e = null` means "to the
 * end of the file". Undo is just putting an older list back, and the MP3s stay exactly as they were.
 *
 * Everything else — the chart, Hold/+1/Go, the iPad — works in bars, so the list is mapped onto the bar
 * grid (`toBars`): a bar plays when it lies wholly inside one kept stretch. Cuts are made on bar lines, so
 * in practice a bar is either in or out; a start flag placed between bar lines leaves the audio between
 * the flag and the next bar line as that bar's lead-in. Times (not bar numbers) are what is stored, so an
 * edit survives a shipped revision that re-measures the grid: it re-snaps to the new bar lines.
 */
(function (global) {
  'use strict';
  const SD = global.StageDrums = global.StageDrums || {};
  const TOL = 0.06;          // seconds: how far a stretch edge may sit from a bar line and still count as on it
  const r3 = x => Math.round(x * 1000) / 1000;

  /** A clean copy: sorted, overlapping/touching stretches merged, empty ones dropped. null = no edit. */
  function normalize(edit) {
    const keep = (edit && Array.isArray(edit.keep) ? edit.keep : [])
      .map(k => [Math.max(0, +k[0] || 0), k[1] == null ? null : +k[1]])
      .filter(k => k[1] == null || k[1] - k[0] > 0.01)
      .sort((a, b) => a[0] - b[0]);
    const out = [];
    for (const k of keep) {
      const last = out[out.length - 1];
      if (last && (last[1] == null || k[0] <= last[1] + 0.01)) { if (last[1] != null) last[1] = k[1] == null ? null : Math.max(last[1], k[1]); }
      else out.push([k[0], k[1]]);
    }
    if (!out.length) return null;
    if (out.length === 1 && out[0][0] <= 0.001 && out[0][1] == null) return null;   // the whole file: no edit at all
    return { keep: out.map(k => [r3(k[0]), k[1] == null ? null : r3(k[1])]) };
  }
  const whole = () => ({ keep: [[0, null]] });
  const keepOf = edit => (normalize(edit) || whole()).keep.map(k => [k[0], k[1] == null ? Infinity : k[1]]);
  const fromKeep = keep => normalize({ keep: keep.map(k => [k[0], k[1] === Infinity ? null : k[1]]) });

  /**
   * The edit on the bar grid. barTimes has total+1 entries (bar starts + the end).
   * Returns {cut: [0|1 per bar], startSec, top, kept, cutBars, any}. A list that would leave nothing to
   * play is ignored rather than obeyed: a song with no bars is not something anyone meant to make.
   */
  function toBars(edit, barTimes, total) {
    const n = total == null ? Math.max(0, (barTimes || []).length - 1) : total;
    const none = { cut: new Array(n).fill(0), startSec: 0, top: 0, kept: n, cutBars: 0, any: false };
    const e = normalize(edit); if (!e || !barTimes || barTimes.length < 2) return none;
    const keep = keepOf(e), bt = barTimes;
    const cut = new Array(n).fill(1);
    // A bar plays when its middle is inside a kept stretch — robust to a bar line nudged a few ms after the
    // edit was made. The one exception is the start flag: the bar it falls inside can't start halfway, so
    // that bar goes and the audio from the flag to the next bar line is the lead-in.
    for (let i = 0; i < n; i++) {
      const a = bt[i], b = bt[i + 1] != null ? bt[i + 1] : a + 2, mid = (a + b) / 2;
      keep.forEach(([s, t], k) => { if (mid >= s && mid < t && !(k === 0 && a < s - TOL)) cut[i] = 0; });
    }
    const kept = cut.filter(x => !x).length; if (!kept) return none;
    const top = cut.indexOf(0);
    // the flag can't sit after the first bar that plays (that bar would then start in the middle)
    const startSec = Math.min(keep[0][0], bt[top]);
    return { cut, startSec: r3(startSec), top, kept, cutBars: n - kept, any: n - kept > 0 || startSec > 0.001 };
  }

  /** Remove recording time [t0, t1) from what plays. */
  function cut(edit, t0, t1) {
    if (t1 < t0) [t0, t1] = [t1, t0];
    const out = [];
    for (const [s, e] of keepOf(edit)) {
      if (e <= t0 || s >= t1) { out.push([s, e]); continue; }
      if (s < t0) out.push([s, t0]);
      if (e > t1) out.push([t1, e]);
    }
    return fromKeep(out) || { keep: [] };
  }
  /** Put recording time [t0, t1) back (undoing a cut, whole or in part). Never reaches before the start flag or past the end flag. */
  function restore(edit, t0, t1) {
    if (t1 < t0) [t0, t1] = [t1, t0];
    const k = keepOf(edit); const lo = k[0][0], hi = k[k.length - 1][1];
    t0 = Math.max(t0, lo); t1 = Math.min(t1, hi); if (t1 <= t0) return normalize(edit);
    return fromKeep(k.concat([[t0, t1]]));
  }
  /** Move the start flag: everything before `t` goes, and anything after it that had been trimmed by the old flag comes back. */
  function setStart(edit, t) {
    const k = keepOf(edit); t = Math.max(0, t);
    const first = k[0][0];
    let out = k.map(x => x.slice());
    if (t < first) out[0][0] = t;                                    // reaching back: the new stretch joins the first one
    else out = out.filter(x => x[1] > t).map(x => [Math.max(x[0], t), x[1]]);
    return fromKeep(out) || normalize(edit);
  }
  /** Move the end flag (null = to the end of the file). */
  function setEnd(edit, t) {
    const k = keepOf(edit); t = t == null ? Infinity : t;
    const last = k[k.length - 1][1];
    let out = k.map(x => x.slice());
    if (t > last) out[out.length - 1][1] = t;
    else out = out.filter(x => x[0] < t).map(x => [x[0], Math.min(x[1], t)]);
    return fromKeep(out) || normalize(edit);
  }
  /** The cuts (gaps between kept stretches), as [t0, t1] in recording seconds. */
  function cuts(edit) { const k = keepOf(edit), out = []; for (let i = 1; i < k.length; i++) out.push([k[i - 1][1], k[i][0]]); return out; }
  const startOf = edit => keepOf(edit)[0][0];
  const endOf = edit => { const k = keepOf(edit); const e = k[k.length - 1][1]; return e === Infinity ? null : e; };
  /** Seconds of recording that play, on a grid of barTimes (for set lengths). */
  function playedSeconds(edit, barTimes) {
    const bt = barTimes || []; if (bt.length < 2) return 0;
    const m = toBars(edit, bt);
    let s = 0; for (let i = 0; i < m.cut.length; i++) if (!m.cut[i]) s += bt[i + 1] - bt[i];
    return s + (m.startSec > 0.001 ? Math.max(0, bt[m.top] - m.startSec) : 0);
  }
  /** Nearest bar line to `t` (index and time). */
  function snapBar(barTimes, t) {
    let best = 0, d = Infinity;
    for (let i = 0; i < barTimes.length; i++) { const x = Math.abs(barTimes[i] - t); if (x < d) { d = x; best = i; } }
    return { i: best, t: barTimes[best] };
  }

  SD.Edit = { normalize, toBars, cut, restore, setStart, setEnd, cuts, startOf, endOf, playedSeconds, snapBar, TOL };
})(typeof window !== 'undefined' ? window : globalThis);
