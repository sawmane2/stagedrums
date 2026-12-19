/* StageDrums — chord spelling, guitar shapes and key detection.
   Everything here is computed, not looked up in a table: the charts use things like Amaj13 and Bm/A
   that no small dictionary covers, and a search over the fretboard handles them all the same way. */
(function (global) {
  'use strict';
  const SD = global.StageDrums;
  const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const TUNING = [4, 9, 2, 7, 11, 4];              // E A D G B E, low to high
  const OPEN_NAMES = ['E', 'A', 'D', 'G', 'B', 'e'];

  /** Intervals above the root, and which of them the voicing must not drop. */
  const QUALITIES = [
    // longest suffixes first: "maj13" must win over "maj1"/"m"
    ['maj13',  [0, 4, 11, 2, 9],  [0, 4, 11]],
    ['maj11',  [0, 4, 11, 2, 5],  [0, 4, 11]],
    ['maj9',   [0, 4, 7, 11, 2],  [0, 4, 11]],
    ['maj7',   [0, 4, 7, 11],     [0, 4, 11]],
    ['M7',     [0, 4, 7, 11],     [0, 4, 11]],
    ['m7b5',   [0, 3, 6, 10],     [0, 3, 6, 10]],
    ['dim7',   [0, 3, 6, 9],      [0, 3, 6, 9]],
    ['dim',    [0, 3, 6],         [0, 3, 6]],
    ['aug',    [0, 4, 8],         [0, 4, 8]],
    // A sus that also carries a 7th, and a minor with an added 9. These have to be matched before
    // the plain '7', 'sus' and 'm' entries or the tail is thrown away and you get the wrong chord:
    // "A7sus4" was coming out as a plain A7, third and all, which is the one note it must not have.
    ['13sus4', [0, 5, 7, 10, 2, 9], [0, 5, 10]],
    ['11sus4', [0, 5, 7, 10, 2],    [0, 5, 10]],
    ['9sus4',  [0, 5, 7, 10, 2],    [0, 5, 10]],
    ['7sus4',  [0, 5, 7, 10],       [0, 5, 7, 10]],
    ['7sus2',  [0, 2, 7, 10],       [0, 2, 7, 10]],
    ['7sus',   [0, 5, 7, 10],       [0, 5, 7, 10]],
    ['13sus',  [0, 5, 7, 10, 2, 9], [0, 5, 10]],
    ['madd9',  [0, 3, 7, 2],        [0, 3, 7, 2]],
    ['sus2',   [0, 2, 7],         [0, 2, 7]],
    ['sus4',   [0, 5, 7],         [0, 5, 7]],
    ['sus',    [0, 5, 7],         [0, 5, 7]],
    ['add9',   [0, 4, 7, 2],      [0, 4, 7, 2]],
    ['m13',    [0, 3, 10, 2, 9],  [0, 3, 10]],
    ['m11',    [0, 3, 7, 10, 5],  [0, 3, 10]],
    ['m9',     [0, 3, 7, 10, 2],  [0, 3, 10]],
    ['m7',     [0, 3, 7, 10],     [0, 3, 10]],
    ['m6',     [0, 3, 7, 9],      [0, 3, 9]],
    ['m',      [0, 3, 7],         [0, 3, 7]],
    ['min',    [0, 3, 7],         [0, 3, 7]],
    ['13',     [0, 4, 10, 2, 9],  [0, 4, 10]],
    ['11',     [0, 7, 10, 2, 5],  [0, 10, 5]],
    ['9',      [0, 4, 7, 10, 2],  [0, 4, 10]],
    ['7',      [0, 4, 7, 10],     [0, 4, 10]],
    ['6',      [0, 4, 7, 9],      [0, 4, 9]],
    ['5',      [0, 7],            [0, 7]],
    ['',       [0, 4, 7],         [0, 4, 7]],
  ];

  /** The interval a chord is named after: drop it and you have played something else. */
  const COLOUR = { maj13: 9, maj11: 5, maj9: 2, m13: 9, m11: 5, m9: 2, m6: 9,
                   '13': 9, '11': 5, '9': 2, '6': 9, add9: 2, madd9: 2, sus2: 2, sus4: 5, sus: 5,
                   '13sus4': 9, '11sus4': 5, '9sus4': 2, '13sus': 9 };

  /** "Amaj13", "Bm/A", "D#dim7" -> {root, bass, pcs, need, quality} or null. */
  function parseChord(name) {
    const s = String(name || '').trim();
    const m = /^([A-G])(#|b)?(.*)$/.exec(s);
    if (!m) return null;
    let root = PC[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
    root = ((root % 12) + 12) % 12;
    let rest = m[3] || '', bass = root;
    const slash = rest.indexOf('/');
    if (slash >= 0) {
      const bm = /^([A-G])(#|b)?$/.exec(rest.slice(slash + 1).trim());
      if (bm) bass = (((PC[bm[1]] + (bm[2] === '#' ? 1 : bm[2] === 'b' ? -1 : 0)) % 12) + 12) % 12;
      rest = rest.slice(0, slash);
    }
    rest = rest.replace(/[()]/g, '').replace(/°/g, 'dim').replace(/ø/g, 'm7b5').replace(/Δ/g, 'maj7').trim();
    for (const [suf, ivs, need] of QUALITIES) {
      if (rest === suf) {
        return { root, bass, quality: suf, pcs: ivs.map(i => (root + i) % 12), need: need.map(i => (root + i) % 12) };
      }
    }
    // unknown tail (e.g. "7#9"): fall back to the triad plus any plain 7
    const base = /m(?!aj)/.test(rest) ? [0, 3, 7] : [0, 4, 7];
    const pcs = base.concat(/7/.test(rest) ? [/maj7|M7/.test(rest) ? 11 : 10] : []);
    return { root, bass, quality: rest, pcs: pcs.map(i => (root + i) % 12), need: [root] };
  }

  /** Search the fretboard for a playable shape. Returns {frets:[6], base} with -1 for a muted string. */
  function chordShape(name, maxFret = 12) {
    const c = parseChord(name); if (!c) return null;
    const want = new Set(c.pcs), need = new Set(c.need);
    // a slash bass need not be a chord tone — Bm/A is a real chord, A just is not in Bm
    const allowed = new Set(want); allowed.add(c.bass);
    // candidate frets per string, low to high; -1 means "don't play it"
    const cand = TUNING.map(open => {
      const out = [-1];
      for (let f = 0; f <= maxFret; f++) if (allowed.has((open + f) % 12)) out.push(f);
      return out;
    });
    // a power chord has only two notes in it; four strings is not a fair thing to ask
    const minStrings = want.size <= 2 ? 3 : 4;
    let best = null;
    const frets = new Array(6);
    (function walk(i) {
      if (best && best.score <= 0.5) return;                    // already ideal
      if (i === 6) {
        const played = frets.map((f, s) => ({ f, s })).filter(x => x.f >= 0);
        if (played.length < minStrings) return;
        // no muted string between two sounding ones — you cannot skip a middle string cleanly
        const lo = played[0].s, hi = played[played.length - 1].s;
        for (let s = lo; s <= hi; s++) if (frets[s] < 0) return;
        if ((TUNING[lo] + frets[lo]) % 12 !== c.bass) return;    // the lowest note must be the bass
        const have = new Set(played.map(x => (TUNING[x.s] + x.f) % 12));
        for (const p of need) if (!have.has(p)) return;
        const fretted = played.filter(x => x.f > 0).map(x => x.f);
        const span = fretted.length ? Math.max(...fretted) - Math.min(...fretted) : 0;
        if (span > 3) return;                                    // four frets is a hand
        const lowest = fretted.length ? Math.min(...fretted) : 0;
        const colour = COLOUR[c.quality];
        const lostColour = colour != null && !have.has((c.root + colour) % 12);
        // What makes a shape easy: low on the neck, a small span, few fingers, and no string you
        // have to reach over. Playing more strings is worth something, but not as much as a hand
        // that fits — six strings at a three-fret stretch is not an improvement on five that fall
        // under the fingers.
        const score = lowest * 1.2 + span * 2.0 + (6 - played.length) * 1.6
                    + fretted.length * 0.6 + (have.size < want.size ? 1 : 0)
                    + (lostColour ? 8 : 0);
        if (!best || score < best.score) best = { frets: frets.slice(), score };
        return;
      }
      for (const f of cand[i]) {
        // keep the hand together: every fretted note within four frets of the others so far
        if (f > 0) {
          const other = frets.slice(0, i).filter(x => x > 0);
          if (other.length && (Math.max(...other, f) - Math.min(...other, f)) > 3) continue;
        }
        frets[i] = f; walk(i + 1);
      }
      frets[i] = -1;
    })(0);
    if (!best) return null;
    const fretted = best.frets.filter(f => f > 0);
    return { frets: best.frets, base: fretted.length ? Math.min(...fretted) : 1, name: String(name) };
  }

  /** A small SVG chord box. Six strings, four frets, dots where your fingers go. */
  function chordDiagram(name, opts) {
    const sh = chordShape(name);
    const W = (opts && opts.width) || 108, pad = 14, top = 26;
    if (!sh) return `<svg width="${W}" height="120" role="img" aria-label="${esc(name)}"><text x="${W / 2}" y="60" text-anchor="middle" fill="currentColor" font-size="11">${esc(name)} — no easy shape</text></svg>`;
    const fretted = sh.frets.filter(f => f > 0);
    const lo = fretted.length ? Math.min(...fretted) : 1;
    const start = lo <= 1 ? 1 : lo;                    // an open shape starts at the nut
    const openPos = start === 1 && (!fretted.length || Math.max(...fretted) <= 4);
    const first = openPos ? 1 : start;
    const sw = (W - pad * 2) / 5, fh = 17, H = top + fh * 4 + 16;
    let svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(name)} chord shape">`;
    svg += `<text x="${W / 2}" y="13" text-anchor="middle" fill="currentColor" font-size="13" font-weight="600">${esc(name)}</text>`;
    // nut or starting-fret label
    if (openPos) svg += `<rect x="${pad - 1}" y="${top - 3}" width="${sw * 5 + 2}" height="3.5" fill="currentColor"/>`;
    else svg += `<text x="${pad - 5}" y="${top + 12}" text-anchor="end" fill="currentColor" font-size="9" opacity=".75">${first}</text>`;
    for (let s = 0; s < 6; s++) svg += `<line x1="${pad + s * sw}" y1="${top}" x2="${pad + s * sw}" y2="${top + fh * 4}" stroke="currentColor" stroke-width="1" opacity=".55"/>`;
    for (let f = 0; f <= 4; f++) svg += `<line x1="${pad}" y1="${top + f * fh}" x2="${pad + sw * 5}" y2="${top + f * fh}" stroke="currentColor" stroke-width="1" opacity=".35"/>`;
    sh.frets.forEach((f, s) => {
      const x = pad + s * sw;
      if (f < 0) { svg += `<text x="${x}" y="${top - 7}" text-anchor="middle" fill="currentColor" font-size="10" opacity=".7">×</text>`; return; }
      if (f === 0) { svg += `<circle cx="${x}" cy="${top - 11}" r="3.4" fill="none" stroke="currentColor" stroke-width="1.3"/>`; return; }
      const row = f - first;
      if (row < 0 || row > 3) return;
      svg += `<circle cx="${x}" cy="${top + row * fh + fh / 2}" r="5.4" fill="currentColor"/>`;
    });
    svg += `<text x="${W / 2}" y="${H - 3}" text-anchor="middle" fill="currentColor" font-size="9" opacity=".65">${sh.frets.map((f, s) => f < 0 ? '×' : f === 0 ? 0 : f).join(' ')}</text>`;
    return svg + '</svg>';
  }
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /** Best-guess key from the chords a song actually uses, weighted by how many bars each one holds. */
  const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  function detectKey(song) {
    const w = new Array(12).fill(0);
    let firstRoot = null, total = 0;
    for (const sec of song.sections || []) {
      for (const bar of sec.bars || []) {
        for (const tok of String(bar).split(/\s+/)) {
          const c = parseChord(tok); if (!c) continue;
          if (firstRoot == null) firstRoot = c.root;
          for (const p of c.pcs) w[p] += 1;
          w[c.root] += 1.5;                        // the root carries more weight than the colour
          total++;
        }
      }
    }
    if (!total) return null;
    let best = null;
    for (let r = 0; r < 12; r++) {
      for (const [prof, mode] of [[MAJOR, 'major'], [MINOR, 'minor']]) {
        let s = 0;
        for (let i = 0; i < 12; i++) s += w[(r + i) % 12] * prof[i];
        if (firstRoot === r) s *= 1.04;            // songs usually start on the tonic
        if (!best || s > best.s) best = { s, root: r, mode };
      }
    }
    return { root: best.root, mode: best.mode, name: SHARPS[best.root] + (best.mode === 'minor' ? 'm' : '') };
  }

  SD.parseChord = parseChord; SD.chordShape = chordShape; SD.chordDiagram = chordDiagram; SD.detectKey = detectKey;
})(window);
