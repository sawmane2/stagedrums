#!/usr/bin/env python3
"""StageDrums: make a chart end when the song does.

A handful of charts sit a few bars either side of their recording — the chart runs out while the
record is still fading, or carries on after it has stopped. Where the words were heard clearly the
lines are already on the right bars and only the tail is wrong, so the fix is to lengthen or shorten
the last instrumental section by the difference.

Deliberately narrow. It only acts when the words are well placed (90% of lines heard or better) and
the gap is small (10 bars or less); a bigger gap means the chart is missing a repeat or a whole
section, which is not something to paper over at the end of the song.

usage: fit_total.py [song-id ...] [--write] [--max 10]
"""
import sys, os, json, glob

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

def main():
    args = sys.argv[1:]
    write = '--write' in args; args = [a for a in args if a != '--write']
    cap = 10
    if '--max' in args: k = args.index('--max'); cap = int(args[k + 1]); del args[k:k + 2]
    want = args
    for p in sorted(glob.glob(f'{ROOT}/songs/*.json')):
        base = os.path.basename(p)[:-5]
        if base == 'index' or (want and base not in want): continue
        s = json.load(open(p)); a = s.get('audio') or {}
        bt = a.get('barTimes')
        if not bt or not a.get('stems'): continue
        rec = len(bt) - 1
        charted = sum(len(x['bars']) * int(x.get('repeat', 1) or 1) for x in s['sections'])
        d = charted - rec
        if d == 0: continue
        heard = (s.get('check') or {}).get('heard')
        if abs(d) > cap:
            print(f'{s["title"]:<34}{d:+5} bars — too far out to fix at the tail; the chart is missing a section')
            continue
        if heard is not None and heard < 0.90:
            print(f'{s["title"]:<34}{d:+5} bars — only {int(heard*100)}% of the words were heard, leaving it')
            continue
        # Only a section with no words: stretching a chorus by four bars puts the words in the wrong
        # place, which is the opposite of the point. A song whose tail is all sung is left alone.
        idx = next((i for i in range(len(s['sections']) - 1, -1, -1)
                    if not str(s['sections'][i].get('lyrics') or '').strip()), None)
        if idx is None:
            print(f'{s["title"]:<34}{d:+5} bars — every section here is sung, so there is no tail to '
                  f'adjust without moving words'); continue
        sec = s['sections'][idx]
        n = len(sec['bars']) * int(sec.get('repeat', 1) or 1)
        new = n - d
        if new < max(2, 0.4 * n):
            # Collapsing an outro to a bar is not a fix, it just moves the error somewhere quieter.
            print(f'{s["title"]:<34}{d:+5} bars — would leave {sec["name"]} at {new} of {n} bars, '
                  f'too much to take from one section'); continue
        cyc = sec['bars'][:]
        sec['bars'] = [cyc[i % len(cyc)] for i in range(new)]
        sec['repeat'] = 1
        sec.pop('sheetBars', None); sec.pop('sheetLead', None)
        print(f'{s["title"]:<34}{d:+5} bars — {sec["name"]} {n} -> {new}, chart now ends with the song')
        if write:
            s['rev'] = (s.get('rev') or 0) + 1
            json.dump(s, open(p, 'w'), indent=1)

if __name__ == '__main__':
    main()
