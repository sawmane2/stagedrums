#!/usr/bin/env python3
"""Print a song's layout: each section's bars and times, and each line with the bar it is shown on and the
time it is sung (from the alignment). usage: show_layout.py <song-id>"""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sd_common import aligned_path
from line_audit import chart_rows

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sid = sys.argv[1]
s = json.load(open(f'{ROOT}/songs/{sid}.json'))
bt = s['audio']['barTimes']
al = json.load(open(aligned_path(sid)))
rows = chart_rows(s)
print(f"{s['title']}: {len(bt)-1} bars, bpm {s['bpm']}, first downbeat {bt[0]:.2f}s, end {bt[-1]:.1f}s, "
      f"capo {s.get('capo')}, tuningSemis {s.get('tuningSemis')}")
b = 0
lines_by = {}
for l in al['lines']: lines_by.setdefault(l['secIdx'], []).append(l)
for si, sec in enumerate(s['sections']):
    n = len(sec['bars']) * int(sec.get('repeat', 1) or 1)
    t0 = bt[b] if b < len(bt) else None
    print(f"\n[{sec['name']}] bars {b+1}-{b+n} ({n})  {t0 if t0 is None else round(t0,1)}s  chords: {' | '.join(sec['bars'][:12])}{' ...' if len(sec['bars'])>12 else ''}")
    for l in lines_by.get(si, []):
        k = (si, l['row'])
        cb = rows.get(k)
        if cb is not None and cb < len(bt) - 1 and l.get('t') is not None:
            off = (l['t'] - bt[cb]) / (bt[cb + 1] - bt[cb])
            mark = '  ' if -0.55 <= off < 1.0 else '!!'
            print(f"  {mark} bar {cb+1:>4} ({bt[cb]:6.1f}s)  sung {l['t']:6.1f}s  off {off:+5.2f} bar  conf {l.get('conf','-')!s:>5}  {l['text']}")
        else:
            print(f"  ?? bar {cb}  sung {l.get('t')}  {l['text']}")
    b += n
