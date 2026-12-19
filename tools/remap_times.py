#!/usr/bin/env python3
"""Carry a song's chart onto a new copy of the recording that runs at a slightly different speed.

When an old source was a video rip that had been sped up or slowed down (Southbound Again ran ~0.25% fast and
drifted 0.4 s by the end), cutting the new stems at a fixed offset leaves the bar lines sliding off the hits.
Instead the new stems are used as they are, and every time in the chart is moved onto the new recording through
anchor points measured by matching drum/onset envelopes (tools/drift_check.py style, every few seconds):
barTimes, firstSound and the lyric alignment files. Bars, sections, fills and words are untouched.

anchors JSON: [[old_window_start_s, offset_s, strength], ...] measured with 6 s windows (centre = start + 3 s).
usage: remap_times.py <song-id> <anchors.json> [--write]
"""
import sys, os, json, glob
import numpy as np
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main():
    sid, ap = sys.argv[1], sys.argv[2]
    write = '--write' in sys.argv
    P = np.array(json.load(open(ap)), float)
    xc = P[:, 0] + 3.0; off = P[:, 1]
    # light smoothing: median of 3 so one bad window cannot bend the map
    if len(off) >= 3:
        off = np.array([np.median(off[max(0, i - 1):i + 2]) for i in range(len(off))])
    def m(t):
        return float(t + np.interp(t, xc, off, left=off[0], right=off[-1]))
    p = f'{ROOT}/songs/{sid}.json'; s = json.load(open(p)); a = s['audio']
    bt0 = a['barTimes']; bt1 = [round(m(t), 3) for t in bt0]
    print(f'{sid}: bar 1 {bt0[0]:.3f} -> {bt1[0]:.3f}, last {bt0[-1]:.3f} -> {bt1[-1]:.3f}  (max move {max(abs(x - y) for x, y in zip(bt0, bt1)):.3f} s)')
    if write:
        a['barTimes'] = bt1
        if a.get('firstSound') is not None: a['firstSound'] = round(m(a['firstSound']), 3)
        json.dump(s, open(p, 'w'), indent=1)
        for f in glob.glob(f'{ROOT}/local/aligned/{sid}*.json'):
            d = json.load(open(f))
            if not isinstance(d, dict) or 'lines' not in d: continue
            for l in d['lines']:
                if l.get('t') is not None: l['t'] = round(m(l['t']), 2)
                for k in ('wt', 'we'):
                    if isinstance(l.get(k), list): l[k] = [None if x is None else round(m(x), 2) for x in l[k]]
            json.dump(d, open(f, 'w'), indent=1)
        print('written')


if __name__ == '__main__':
    main()
