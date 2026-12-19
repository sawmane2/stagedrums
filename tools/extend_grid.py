#!/usr/bin/env python3
"""StageDrums: give a song back the bars that come before the drummer.

The bar grid is measured from the drums, so bar 1 is the first hit. On a song that opens with
anything else — a clean guitar figure, a keyboard, a held chord — the grid starts wherever the kit
comes in, and everything measured against it is wrong by that much. Wet Sand's drums enter 29
seconds in: ten bars of song with no bars under them, and every section after it reading as though
it were sung early.

This extends the grid backwards at the tempo the grid itself starts with, but only over bars that
have music in them, and only while the extension keeps landing on something the recording plays.
It stops at the first sound rather than inventing bars over silence.

usage: extend_grid.py <song-id> [--write] [--max N]
"""
import sys, os, json, subprocess
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sd_common import mix, first_sound, PartialStems

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SR = 22050

def main():
    args = sys.argv[1:]
    write = '--write' in args
    cap = int(args[args.index('--max') + 1]) if '--max' in args else 64
    ids = [a for a in args if not a.startswith('--') and not a.isdigit()]
    for sid in ids:
        p = f'{ROOT}/songs/{sid}.json'
        s = json.load(open(p)); s = s[0] if isinstance(s, list) else s
        a = s.get('audio') or {}
        bt = a.get('barTimes'); stems = a.get('stems')
        if not bt or not stems:
            print(f'{sid}: no grid or no stems'); continue
        bar = bt[1] - bt[0]
        try:
            t0 = first_sound(mix(stems))
        except PartialStems as e:
            print(f'{s["title"]}: skipped — {e}; measuring from part of the band is how the first sound gets misplaced')
            continue
        if t0 is None: print(f'{sid}: no sound found'); continue
        room = bt[0] - t0
        n = int(room / bar + 0.25)                     # whole bars that fit before the first bar line
        n = min(n, cap)
        print(f'{s["title"]}: bar 1 at {bt[0]:.2f}s, first sound at {t0:.2f}s, bar is {bar:.3f}s'
              f'  ->  {n} bar(s) of song ahead of the drums')
        if n < 1:
            print('   nothing to add'); continue
        lead = bt[0] - n * bar
        if lead < t0 - 0.6 * bar:
            print(f'   would start at {lead:.2f}s, which is ahead of the music — refusing'); continue
        new = [lead + i * bar for i in range(n)] + bt
        print(f'   grid {len(bt)-1} -> {len(new)-1} bars, now starting at {lead:.2f}s')
        # every section that was pinned to a bar index moves by n; the chart's own sections are
        # re-cut from the words afterwards, so only the grid is touched here
        if write:
            a['barTimes'] = [round(x, 3) for x in new]
            if a.get('fills'): a['fills'] = [f + n for f in a['fills']]
            json.dump(s, open(p, 'w'), indent=1)
            print('   written')

main()
