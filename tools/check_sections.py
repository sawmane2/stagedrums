#!/usr/bin/env python3
"""StageDrums: does each section start where its words are actually sung?

The plainest test there is of whether a chart is right. Every sung section has a charted start bar and
a measured one — the bar its own first word lands on. If those agree to within a bar, the chart is
tracking the record. Where they drift, the size and the sign say what is wrong: a section that starts
late means something before it is charted too long, and the first section to drift is the one at fault
— everything after it is just carrying the error.

usage: check_sections.py [song-id ...] [--all]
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

def main():
    args = sys.argv[1:]
    show_all = '--all' in args; want = [a for a in args if a != '--all']
    worst, strays = [], []
    for p in sorted(glob.glob(f'{ROOT}/songs/*.json')):
        base = os.path.basename(p)[:-5]
        if base == 'index' or (want and base not in want): continue
        s = json.load(open(p)); a = s.get('audio') or {}
        bt = a.get('barTimes'); al = aligned_path(base)
        if not bt or not os.path.exists(al): continue
        lines = json.load(open(al))['lines']
        # Sections often share a name — three of them called "Chorus". The saved lines are in chart
        # order, so a run of lines carrying the same name is one occurrence of that section; pairing
        # the k-th run with the k-th section of that name is what keeps a later chorus from being
        # measured against the first one's words.
        runs, cur = [], None
        for l in lines:
            if cur is None or l.get('sec') != cur[0]: cur = (l.get('sec'), []); runs.append(cur)
            cur[1].append(l)
        pending = {}
        off, drift = 0, []
        for sec in s['sections']:
            n = len(sec['bars']) * int(sec.get('repeat', 1) or 1)
            k = pending.get(sec['name'], 0)
            mine = [r for r in runs if r[0] == sec['name']]
            ls = [l for l in mine[k][1] if l['heard']] if k < len(mine) else []
            if mine: pending[sec['name']] = k + 1
            if ls:
                measured = bar_at(bt, min(l['t'] for l in ls))
                drift.append((sec['name'], off, measured, measured - off))
            off += n
        if not drift: continue
        # A chart that is really wrong stays wrong: an overlong section pushes every section after it
        # the same way. A single section far out while the next one is back on its bar is one line
        # matched to the wrong repeat of a hook — Weight of Love read -16.1 at Verse 2 and -0.3 at the
        # very next section. Those are shown, but they do not rank the song.
        TOL = 1.5
        # How far off the chart *is* is the part of a section's drift that is still there at the next
        # section — the smaller of the two. That is what an error in the chart looks like; anything
        # beyond it is the anchor line, not the chart.
        verdict, size = [], []
        for i, (name, charted, measured, d) in enumerate(drift):
            if abs(d) <= TOL: verdict.append('ok'); size.append(0.0); continue
            nxt = drift[i + 1][3] if i + 1 < len(drift) else None
            if nxt is None: verdict.append('last'); size.append(abs(d))
            elif abs(nxt) <= TOL: verdict.append('stray'); size.append(0.0)
            else:
                verdict.append('real'); size.append(min(abs(d), abs(nxt)))
        real = [(drift[i], size[i]) for i, v in enumerate(verdict) if v in ('real', 'last')]
        stray = [drift[i] for i, v in enumerate(verdict) if v == 'stray']
        if real or show_all or (stray and want):
            first = real[0][0] if real else None
            print(f'{s["title"]}'
                  + ('' if not first else f'  — drifts from "{first[0]}" onward'))
            for (name, charted, measured, d), v in zip(drift, verdict):
                if show_all or v != 'ok':
                    tag = {'stray': '   one line out of place — the next section is back on its bar',
                           'last': '   (last section, nothing after it to confirm)'}.get(v, '')
                    print(f'    {name:<20} chart bar {charted:>4}, sung at {measured:>6.1f}  {d:+6.1f}{tag}')
        heard = (s.get('check') or {}).get('heard')
        if real and max(z for _, z in real) > TOL:
            worst.append((max(z for _, z in real), s['title'] + (f'  (only {heard:.0%} of words heard)' if heard is not None and heard < 0.55 else '')))
        elif real or stray: strays.append(s['title'])
    if worst:
        print('\nworst drift by song — charts that really are off:')
        for v, t in sorted(worst, reverse=True):
            name, _, note = t.partition('  (')
            print(f'  {name:<34}{v:>6.1f} bars' + (f'   ({note}' if note else ''))
    else:
        print('every sung section starts within a bar and a half of its own first word')
    if strays:
        print(f'\n{len(strays)} more songs have only a stray line — one repeat of a hook matched to the wrong '
              f'place, not a chart problem:\n  ' + ', '.join(strays))

if __name__ == '__main__':
    main()
