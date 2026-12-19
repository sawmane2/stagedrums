#!/usr/bin/env python3
"""StageDrums: put the measured line timings into the charts.

align_words.py did the listening and saved when every line is sung. This turns that into the
sheetBars each section carries, without transcribing all over again.

Two guards, both deliberate:
  - a song whose transcript found fewer than 55% of the typed lines is left alone entirely;
  - a section whose own lines are sung outside the bars it owns is left alone even in a song that
    passes, because there the boundary is wrong, not the lines, and squeezing them in would only
    make the chart confidently incorrect.

usage: apply_sync.py [--write] [song-id ...]
"""
import sys, os, json, glob
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sd_common import aligned_path, heard_path, bar_at as _bar_at_common

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tools'))
from align_words import rows_of, bar_at

MIN_RATE = 0.55

def apply(song, al, write):
    bt = song['audio']['barTimes']
    # Key on the section's name, not its position. Inserting an intro shifts every index by one and
    # a stale alignment then reads as "these words are sung outside the section", which is how a
    # perfectly good set of timings gets thrown away. Names survive that; indices are the fallback.
    lines = {(l['secIdx'], l['row']): l for l in al['lines']}
    by_name = {}
    for l in al['lines']: by_name[(l.get('sec'), l['row'])] = l
    heard = sum(1 for l in al['lines'] if l['heard'])
    rate = heard / max(1, len(al['lines']))
    if rate < MIN_RATE:
        return None, f'{song["title"]}: only {100*rate:.0f}% of the lines were found — left alone'

    starts, off = [], 0
    for sec in song['sections']:
        starts.append(off); off += len(sec['bars']) * int(sec.get('repeat', 1) or 1)

    changed, skipped = [], []
    for si, sec in enumerate(song['sections']):
        rws = rows_of(sec)
        chord_rows = [i for i, r in enumerate(rws) if r['chords'].strip()]
        if not chord_rows or not isinstance(sec.get('sheetBars'), list) or len(sec['sheetBars']) != len(chord_rows):
            continue
        start = starts[si]; n = len(sec['bars']) * int(sec.get('repeat', 1) or 1)
        want, spill = [], False
        for ri in chord_rows:
            l = by_name.get((sec['name'], ri)) or lines.get((si, ri))
            if l is None: want.append(None); continue
            b = bar_at(bt, l['t']) - start
            if l['heard'] and (b < -0.6 or b > n - 0.4): spill = True
            want.append(max(0, min(n - 1, int(round(b)))))
        if spill: skipped.append(sec['name']); continue
        if not any(w is not None for w in want): continue
        for i in range(len(want)):
            if want[i] is not None: continue
            p = next((want[j] for j in range(i - 1, -1, -1) if want[j] is not None), None)
            q = next((want[j] for j in range(i + 1, len(want)) if want[j] is not None), None)
            if p is not None and q is not None:
                pi = max(j for j in range(i) if want[j] is not None)
                qi = min(j for j in range(i + 1, len(want)) if want[j] is not None)
                want[i] = int(round(p + (q - p) * (i - pi) / (qi - pi)))
            elif p is not None: want[i] = p + 1
            elif q is not None: want[i] = max(0, q - 1)
            else: want[i] = 0
        for i in range(1, len(want)):
            if want[i] <= want[i - 1]: want[i] = want[i - 1] + 1
        for i in range(len(want) - 1, -1, -1):
            cap = n - (len(want) - i)
            if want[i] > cap: want[i] = cap
        for i in range(1, len(want)):
            if want[i] <= want[i - 1]: want[i] = want[i - 1] + 1
        lead = want[0]
        bars = [(want[i + 1] if i + 1 < len(want) else n) - want[i] for i in range(len(want))]
        bars[0] += lead
        old, oldlead = list(sec['sheetBars']), int(sec.get('sheetLead') or 0)
        # Which of these rows we actually heard. On the Sync page this is the difference between
        # checking forty lines and checking the four that were guessed.
        guessed = [i for i, ri in enumerate(chord_rows)
                   if ((by_name.get((sec['name'], ri)) or lines.get((si, ri))) or {}).get('heard') is False]
        if write:
            if guessed: sec['guessed'] = guessed
            else: sec.pop('guessed', None)
        if bars == old and lead == oldlead: continue
        changed.append((sec['name'], old, bars, oldlead, lead))
        if write:
            sec['sheetBars'] = bars
            if lead: sec['sheetLead'] = lead
            else: sec.pop('sheetLead', None)
            # "~" on the Sync page means "your timing was scaled to fit a section that changed
            # length". Once the lines have been placed from the recording that is no longer what
            # happened, and leaving the mark on every row of a freshly measured song is just noise.
            sec.pop('syncStale', None)
    return (changed, skipped), None

def main():
    args = sys.argv[1:]
    write = '--write' in args; want = [a for a in args if a != '--write']
    total = 0
    for p in sorted(glob.glob(f'{ROOT}/songs/*.json')):
        base = os.path.basename(p)[:-5]
        if base == 'index' or (want and base not in want): continue
        ap = aligned_path(base)
        if not os.path.exists(ap): continue
        song = json.load(open(p))
        if not (song.get('audio') or {}).get('barTimes'): continue
        res, why = apply(song, json.load(open(ap)), write)
        if why: print(f'  -- {why}'); continue
        changed, skipped = res
        if not changed and not skipped: continue
        print(f'{song["title"]}')
        for name, old, new, ol, nl in changed:
            print(f'    {name:<22} {old} {"lead "+str(ol) if ol else "":<8} ->  {new} {"lead "+str(nl) if nl else ""}')
        for name in skipped:
            print(f'    {name:<22} left alone — its words are sung outside the bars it owns')
        if write and (changed or any('guessed' in sc for sc in song['sections'])):
            song['rev'] = (song.get('rev') or 0) + 1
            json.dump(song, open(p, 'w'), indent=1)
            total += len(changed)
    if write: print(f'\n{total} sections re-placed')

if __name__ == '__main__':
    main()
