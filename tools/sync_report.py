#!/usr/bin/env python3
"""StageDrums: one page telling you which charts are wrong, and in what way.

Reads the alignments align_words.py saved and separates two very different problems:

  LINE PLACEMENT   the section is the right length, the words inside it sit on the wrong bars.
                   Measured, safe to apply.
  SECTION LENGTH   the section is the wrong number of bars. Everything after it slides, so a single
                   bad section makes every later one look wrong too. Reported per section as the
                   *incremental* error — the distance from this section's first sung line to the next
                   one's, against what the chart says that distance should be — so the blame lands on
                   the section that is actually wrong instead of smearing down the page.

A song whose transcript barely matched the typed words is reported as unmeasured rather than fixed:
a handful of lucky anchors can look tidy and mean nothing.

usage: sync_report.py [song-id ...]
"""
import sys, os, json, glob
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sd_common import aligned_path, heard_path, bar_at as _bar_at_common

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MIN_MATCH = 0.55          # below this the transcript did not really find the words
GAP = 2                   # bars of disagreement worth mentioning

def bar_at(bt, t):
    if t <= bt[0]: return 0.0
    for i in range(1, len(bt)):
        if t < bt[i]: return (i - 1) + (t - bt[i - 1]) / max(1e-6, bt[i] - bt[i - 1])
    return float(len(bt) - 1)

def charted_bars(song):
    """The bar the chart currently puts every lyric row on — section start plus its sheetBars run."""
    import re
    sys.path.insert(0, os.path.join(ROOT, 'tools'))
    from align_words import rows_of
    out, off = {}, 0
    for si, sec in enumerate(song['sections']):
        n = len(sec['bars']) * int(sec.get('repeat', 1) or 1)
        rws = rows_of(sec)
        chord_rows = [i for i, r in enumerate(rws) if r['chords'].strip()]
        sb = sec.get('sheetBars')
        if isinstance(sb, list) and len(sb) == len(chord_rows):
            b = off + int(sec.get('sheetLead') or 0)
            for k, ri in enumerate(chord_rows):
                out[(si, ri)] = b
                b += sb[k] - (int(sec.get('sheetLead') or 0) if k == 0 else 0)
        else:
            k = max(1, len(rws))
            for ri in range(len(rws)): out[(si, ri)] = off + round(ri * n / k)
        off += n
    return out

def median(xs):
    xs = sorted(xs); n = len(xs)
    return xs[n // 2] if n % 2 else (xs[n // 2 - 1] + xs[n // 2]) / 2

def report(song, al):
    bt = song['audio']['barTimes']
    starts, off = [], 0
    for sec in song['sections']:
        starts.append(off); off += len(sec['bars']) * int(sec.get('repeat', 1) or 1)
    charted = off
    chart_bar = charted_bars(song)

    # How far off is each section, in bars? Take the median over its lines, not the first one:
    # one mis-heard line should not be allowed to speak for a whole verse.
    resid = {}
    for l in al['lines']:
        if not l['heard']: continue
        cb = chart_bar.get((l['secIdx'], l['row']))
        if cb is None: continue
        resid.setdefault(l['secIdx'], []).append(bar_at(bt, l['t']) - cb)
    offs = {si: median(v) for si, v in resid.items() if len(v) >= 2}

    heard = sum(1 for l in al['lines'] if l['heard'])
    rate = heard / max(1, len(al['lines']))
    out = {'title': song['title'], 'id': song['id'], 'lines': len(al['lines']), 'heard': heard,
           'rate': rate, 'charted': charted, 'record': len(bt) - 1, 'length': [], 'trust': rate >= MIN_MATCH}

    # A section is the wrong LENGTH when the drift changes across it. A constant drift is just a
    # section boundary sitting a bar or two off, which the line placement absorbs on its own.
    keys = sorted(offs)
    for a, b in zip(keys, keys[1:]):
        d = offs[b] - offs[a]
        if abs(d) >= GAP:
            names = ' + '.join(song['sections'][i]['name'] for i in range(a, b))
            want = starts[b] - starts[a]
            out['length'].append({'from': song['sections'][a]['name'], 'through': names,
                                  'chart': want, 'record': round(want + d, 1), 'delta': round(d, 1)})
    return out

def main():
    want = sys.argv[1:]
    rows = []
    for p in sorted(glob.glob(f'{ROOT}/songs/*.json')):
        base = os.path.basename(p)[:-5]
        if base == 'index' or (want and base not in want): continue
        ap = aligned_path(base)
        if not os.path.exists(ap): continue
        song = json.load(open(p))
        if not (song.get('audio') or {}).get('barTimes'): continue
        rows.append(report(song, json.load(open(ap))))

    clean = [r for r in rows if r['trust'] and not r['length']]
    bent = [r for r in rows if r['trust'] and r['length']]
    unk = [r for r in rows if not r['trust']]

    print(f'{len(rows)} songs measured\n')
    if clean:
        print('SECTIONS ARE RIGHT — line placement applied from the recording')
        for r in clean: print(f'  {r["title"]:<28} {r["heard"]}/{r["lines"]} lines heard')
    if bent:
        print('\nSECTION LENGTHS DISAGREE WITH THE RECORD — needs your ear')
        for r in bent:
            print(f'  {r["title"]}  (chart {r["charted"]} bars, record {r["record"]})')
            for c in r['length']:
                word = 'longer' if c['delta'] > 0 else 'shorter'
                print(f'      {c["through"]:<34} chart {c["chart"]:>3} bars, record {c["record"]:>5}'
                      f'   {abs(c["delta"]):.1f} bars {word}')
    if unk:
        print('\nCOULD NOT HEAR THE WORDS WELL ENOUGH — left untouched')
        for r in unk: print(f'  {r["title"]:<28} only {r["heard"]}/{r["lines"]} lines found'
                            f'  ({100*r["rate"]:.0f}%)')

if __name__ == '__main__':
    main()
