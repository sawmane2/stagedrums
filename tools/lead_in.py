#!/usr/bin/env python3
"""StageDrums: find the first sound in each recording, so pressing play starts the song.

Two symptoms, one cause. The bar grid is measured from the drums, and its first downbeat is wherever
the drummer first hits — which is neither the start of the file nor the start of the music.

  * On a song that opens with a pickup, a held chord or a count-off, playback starting at the first
    downbeat throws that away. Every song in the library was losing between half a bar and two bars
    off the front.
  * On a file with dead air at the head, the grid gets carried back into the silence and playback
    starts before anything is playing. Fake Plastic Trees had 3.25 seconds of nothing.

So: measure where sound actually begins and record it on the song as `audio.startsAt`. The transport
starts there when you play from the top, which plays a pickup and skips silence without touching the
bar grid or anything measured against it.

usage: lead_in.py [song-id ...] [--write]
"""
import sys, os, json, glob, numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tools'))
from sd_common import mix, first_sound, PartialStems

def main():
    args = sys.argv[1:]
    write = '--write' in args; want = [a for a in args if a != '--write']
    print(f'{"song":<28}{"first sound":>12}{"bar 1":>9}{"":>3}')
    for p in sorted(glob.glob(f'{ROOT}/songs/*.json')):
        base = os.path.basename(p)[:-5]
        if base == 'index' or (want and base not in want): continue
        s = json.load(open(p))
        a = s.get('audio') or {}
        bt = a.get('barTimes')
        if not bt or not a.get('stems'): continue
        # all of the song's stems — bass and piano included — or none. Four hard-coded names, each
        # skipped if missing, is how a first sound gets measured from half a band.
        try: t = first_sound(mix(a['stems']))
        except PartialStems as e:
            print(f'{s["title"]:<28}  skipped — {e}'); continue
        if t is None: continue
        gap = bt[0] - t
        note = ('  <- silence before bar 1' if gap < -0.15 else
                f'  <- {gap:.2f}s of music before bar 1' if gap > 0.15 else '')
        print(f'{s["title"]:<28}{t:>11.2f}s{bt[0]:>8.2f}s{note}')
        if write:
            a['startsAt'] = round(t, 3)
            s['audio'] = a; s['rev'] = (s.get('rev') or 0) + 1
            json.dump(s, open(p, 'w'), indent=1)

if __name__ == '__main__':
    main()
