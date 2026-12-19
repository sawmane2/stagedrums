#!/usr/bin/env python3
"""Put each lyric line on the bar where its phrase is actually sung.

Spreading a section's lines evenly across its bars is only right when the singer is metronomic.
Real phrases bunch up and leave gaps — a line held over three bars, then two bars of guitar, then
two lines close together. This finds where singing restarts after each gap in the vocal stem and
gives every line the bar its phrase begins on.

usage: fit_lines.py <song-id> [--apply]
       Without --apply it only reports what it would change.
"""
import sys, os, re, json, glob
import numpy as np, librosa

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SR = 22050
CELLS = 6          # cells per bar; fine enough for a phrase start, coarse enough to ignore vibrato


def db(x):
    return 20 * np.log10(np.sqrt((np.asarray(x, dtype=np.float64) ** 2).mean()) + 1e-12) if len(x) else -99.0


def load(sid):
    for f in glob.glob(f'{ROOT}/songs/*.json'):
        if f.endswith('index.json'): continue
        s = json.load(open(f))
        if s['id'] == sid: return f, s
    raise SystemExit('no such song: ' + sid)


def cell_grid(sid, bt):
    v, _ = librosa.load(f'{ROOT}/local/audio/{sid}/vocals.mp3', sr=SR, mono=True)
    g = np.empty((len(bt) - 1, CELLS))
    for i in range(len(bt) - 1):
        e = np.linspace(bt[i], bt[i + 1], CELLS + 1)
        for q in range(CELLS):
            g[i, q] = db(v[int(e[q] * SR):int(e[q + 1] * SR)])
    return g


def phrase_starts(on, a, b):
    """Where singing restarts in [a,b), each with the length of the silence before it.

    A breath before a line is longer than the dip inside one, so the size of that gap is what
    ranks a candidate: the biggest gaps are the line breaks."""
    flat = on[a:b].ravel()
    out, quiet = [], 10 ** 6      # treat the start of the section as an infinite preceding rest
    for k, o in enumerate(flat):
        if not o: quiet += 1; continue
        if quiet: out.append((a + k // CELLS, quiet))
        quiet = 0
    # one entry per bar, keeping the strongest gap in that bar
    best = {}
    for bar, gap in out: best[bar] = max(best.get(bar, 0), gap)
    return sorted(best.items())


def pick(cands, k, a, b):
    """Choose the k bars most likely to start a line: the first onset, then the longest breaths."""
    if not cands: return list(range(a, a + k))
    # a real line break is a breath, not the dip inside a held note, and two lines never start a
    # third of a bar apart — so require both a minimum rest and a minimum spacing
    span = b - a
    min_sep = max(1, span // (2 * k))
    keep = [cands[0][0]]
    for bar, gap in sorted(cands[1:], key=lambda c: -c[1]):
        if len(keep) >= k: break
        if gap < CELLS // 2: continue      # shorter than half a bar is a dip, not a breath
        if any(abs(bar - x) < min_sep for x in keep): continue
        keep.append(bar)
    keep = sorted(keep)
    while len(keep) < k:                          # fewer breaths than lines: split the widest stretch
        gaps = [(keep[i + 1] - keep[i], i) for i in range(len(keep) - 1)] + [(b - keep[-1], len(keep) - 1)]
        gap, i = max(gaps)
        if gap < 2: break
        keep = sorted(set(keep + [keep[i] + gap // 2]))
    while len(keep) > k:                          # more than we need: drop the tightest pair
        i = min(range(len(keep) - 1), key=lambda j: keep[j + 1] - keep[j])
        keep.pop(i + 1)
    return keep


def main():
    sid = sys.argv[1]; apply_it = '--apply' in sys.argv
    path, song = load(sid)
    bt = song['audio']['barTimes']
    grid = cell_grid(sid, bt)
    on = grid > (grid.max() - 32)   # forgiving: a soft syllable is still singing
    k = 0
    changed = 0
    for sec in song['sections']:
        n = len(sec['bars']); a, b = k, k + n; k += n
        sheet = sec.get('sheet')
        if not sheet: continue
        raw = [l for l in sheet.split('\n') if l.strip()]
        # count the rows the chart will show as chord lines (that is what sheetBars indexes)
        import importlib
        chordish = re.compile(r'^(N\.?C\.?|\||%|x\d|\(x\d\)|[A-G](#|b)?((maj|min|m|M|dim|aug|sus|add|°|\+|-)?\d*)*(\d)?(sus\d)?(add\d)?(dim\d?)?(/[A-G](#|b)?)?)$')
        nlines = sum(1 for l in raw if all(chordish.match(t) for t in l.split()))
        if nlines < 2: continue
        words = [l for l in raw if not all(chordish.match(t) for t in l.split())
                 and not re.fullmatch(r'\(.*\)', l.strip())]
        if not words: continue                    # "(solo)" and friends label a passage, they are not sung
        starts = pick(phrase_starts(on, a, b), nlines, a, b)
        sb = [starts[i + 1] - starts[i] for i in range(len(starts) - 1)] + [b - starts[-1]]
        sb[0] += starts[0] - a                    # the first line owns any pickup bars
        assert sum(sb) == n, (sec['name'], sum(sb), n)
        # A line in the middle of a section holding more than twice its share means the onsets were
        # misread — three lines over sixteen bars are never 2, 12, 2. The last line is exempt: a final
        # line really can be held to the end. A wrong fit reads worse on stage than an even one.
        mean = n / len(sb)
        if max(sb[:-1] or [0]) > 2.2 * mean:
            print(f"  {sec['name'][:22]:22s} left alone — the onsets look unreliable here ({sb})")
            continue
        if sb != sec.get('sheetBars'):
            print(f"  {sec['name'][:22]:22s} {sec.get('sheetBars')} -> {sb}   (lines start at bars {starts})")
            sec['sheetBars'] = sb; changed += 1
    print(f"{song['title']}: {changed} section(s) re-fitted" + ('' if apply_it else '   (dry run)'))
    if apply_it and changed:
        song['rev'] = song.get('rev', 0) + 1
        json.dump(song, open(path, 'w'), indent=1, ensure_ascii=False)


if __name__ == '__main__':
    main()
