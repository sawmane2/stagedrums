#!/usr/bin/env python3
"""StageDrums: give a chart back the intro the sheet never wrote down.

A telling shape in the drift report: every sung section starts the *same* number of bars later than
the chart says. Not a section that is too long, not words in the wrong place — the whole song shifted
by a constant. That means the record opens with something the chart has no bars for, and the chart
begins on the first sung word.

Getaway Car was seven bars of that, Jolene four, Joy Of My Life eight. The fix is to put those bars
back at the front as an intro built from the song's own opening chords, and take them off the tail so
the song still ends where it ends.

Only acts when the shift really is constant — every sung section within a bar and a half of the same
offset. A drift that grows is a section that is the wrong length, which is a different problem.

usage: fit_intro.py [song-id ...] [--write]
"""
import sys, os, json, glob
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sd_common import aligned_path, heard_path, bar_at as _bar_at_common

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

def bar_at(bt, t):
    if t <= bt[0]: return 0.0
    for i in range(1, len(bt)):
        if t < bt[i]: return (i - 1) + (t - bt[i - 1]) / max(1e-6, bt[i] - bt[i - 1])
    return float(len(bt) - 1)

def drifts(song, bt, lines):
    runs, cur = [], None
    for l in lines:
        if cur is None or l.get('sec') != cur[0]: cur = (l.get('sec'), []); runs.append(cur)
        cur[1].append(l)
    pending, off, out = {}, 0, []
    for i, sec in enumerate(song['sections']):
        n = len(sec['bars']) * int(sec.get('repeat', 1) or 1)
        k = pending.get(sec['name'], 0)
        mine = [r for r in runs if r[0] == sec['name']]
        ls = [l for l in mine[k][1] if l['heard']] if k < len(mine) else []
        if mine: pending[sec['name']] = k + 1
        if ls: out.append((i, bar_at(bt, min(l['t'] for l in ls)) - off))
        off += n
    return out

def main():
    args = sys.argv[1:]
    write = '--write' in args; want = [a for a in args if a != '--write']
    for p in sorted(glob.glob(f'{ROOT}/songs/*.json')):
        base = os.path.basename(p)[:-5]
        if base == 'index' or (want and base not in want): continue
        s = json.load(open(p)); a = s.get('audio') or {}
        bt = a.get('barTimes'); al = aligned_path(base)
        if not bt or not os.path.exists(al): continue
        d = drifts(s, bt, json.load(open(al))['lines'])
        if len(d) < 3: continue
        vals = [x for _, x in d]
        lo, hi = min(vals), max(vals)
        n = int(round(sum(vals) / len(vals)))
        if n < 2 or hi - lo > 1.5: continue          # not a constant shift
        if str(s['sections'][0].get('lyrics') or '').strip() is None: continue
        # Usually the chart is short by exactly the missing intro — the bars were never anywhere, so
        # they are simply added and the total comes out right. Only when the chart already fills the
        # recording does something have to give them up, and then it is the last wordless section.
        rec = len(bt) - 1
        charted = sum(len(x['bars']) * int(x.get('repeat', 1) or 1) for x in s['sections'])
        take = max(0, n - (rec - charted))
        tail = None
        note = '' if take == 0 else None
        if take:
            tail = next((i for i in range(len(s['sections']) - 1, 0, -1)
                         if not str(s['sections'][i].get('lyrics') or '').strip()), None)
        if take and tail is None:
            note = f'  (and {take} bars have to come from somewhere, but nothing at the end is wordless)'
        elif take:
            t = s['sections'][tail]
            have = len(t['bars']) * int(t.get('repeat', 1) or 1)
            if have - take < 2:
                tail, note = None, f'  ({t["name"]} is only {have} bars — taking them would collapse it)'
        print(f'{s["title"]:<30} every section sits {n} bars late — an intro the sheet never wrote down'
              + (f'; {s["sections"][tail]["name"]} gives up {take}' if tail is not None else (note or '')))
        if not write: continue
        opening = s['sections'][0]['bars'][:4] or ['N.C.']
        intro = {'name': 'Intro', 'groove': s['sections'][0].get('groove', s.get('groove', 'rock')),
                 'bars': [opening[i % len(opening)] for i in range(n)],
                 'fill': False, 'crash': False, 'lyrics': '',
                 'sheet': '  '.join(opening[:min(4, n)])}
        s['sections'].insert(0, intro)
        if tail is not None:
            t = s['sections'][tail + 1]
            cyc = t['bars'][:]
            t['bars'] = [cyc[i % len(cyc)] for i in range(len(cyc) * int(t.get('repeat', 1) or 1) - take)]
            t['repeat'] = 1; t.pop('sheetBars', None); t.pop('sheetLead', None)
        s['rev'] = (s.get('rev') or 0) + 1
        json.dump(s, open(p, 'w'), indent=1)

if __name__ == '__main__':
    main()
