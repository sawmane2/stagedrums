#!/usr/bin/env python3
"""StageDrums: line every song up with its recording — bar lines on the beat, beat 1 on the one, and each section
of the chart on the bars where the record plays it.

For each song it builds two candidates and keeps the one the recording agrees with more:
  A  the bar grid the song has now, with the chart re-laid on it (fit_chart.py)
  B  the re-measured grid (regrid.py: All-In-One's beats, beat 1 by ear), the chart carried over to it by time
     and then re-laid the same way
Each chart layout is only accepted when the evidence that did not decide it agrees (fit_chart.propose), and the
grids are judged on the drum stem (how sharply the hits land on the beats) and on the chords (a grid a beat off
blurs every bar's chord into its neighbour's).

usage: line_up.py [song-id ...] [--write] [--json report.json]
"""
import sys, os, json, glob, copy
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sd_common import aligned_path
from chart_ops import retime
import fit_chart

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def score(m):
    l, c, v = m
    return c + 0.10 * (l or 0) + 0.05 * (v or 0)


def candidate(sid, s, lines):
    if lines is None:
        return dict(sections=s['sections'], metrics=None, kept=False, log=['no alignment: chart left as it is'])
    r = fit_chart.propose(sid, s, lines)
    return dict(sections=r['new'] if r['ok'] else s['sections'], metrics=r['after'] if r['ok'] else r['before'],
                kept=r['ok'], log=r['log'], before=r['before'], after=r['after'])


def main():
    args = sys.argv[1:]
    write = '--write' in args
    jout = args[args.index('--json') + 1] if '--json' in args else None
    ids = [a for a in args if not a.startswith('--') and a != jout] or \
        sorted(os.path.basename(p)[:-5] for p in glob.glob(f'{ROOT}/songs/*.json') if not p.endswith('index.json'))
    report = json.load(open(jout)) if jout and os.path.exists(jout) else {}
    for sid in ids:
        p = f'{ROOT}/songs/{sid}.json'; s0 = json.load(open(p))
        a = s0.get('audio') or {}
        if not a.get('barTimes') or not a.get('stems'): continue
        al = aligned_path(sid); lines = json.load(open(al))['lines'] if os.path.exists(al) else None
        A = candidate(sid, s0, lines)
        rg = f'{ROOT}/local/aio/regrid/{sid}.json'
        B, grid = None, None
        if os.path.exists(rg):
            grid = json.load(open(rg))
            sB = copy.deepcopy(s0)
            retime(sB, a['barTimes'], grid['barTimes'])
            sB['audio']['barTimes'] = grid['barTimes']
            B = candidate(sid, sB, lines); B['song'] = sB
        # --- which grid
        why = ''
        if B is None: pick, why = 'A', 'no re-measured grid'
        else:
            so, sn = grid['old']['sharp'], grid['new']['sharp']
            blunt_old = sum(1 for _, _, o, n in grid['stretches'] if o < 0.75 * n)
            blunt_new = sum(1 for _, _, o, n in grid['stretches'] if n < 0.75 * o)
            import numpy as np
            beat = float(np.median(np.diff(grid['barTimes']))) / grid['meter']
            old_bpb = int(round(float(np.median(np.diff(a['barTimes']))) / beat))
            same_meter = old_bpb == grid['meter']
            if not same_meter:
                # the grids disagree on how many beats make a bar (or on the tempo octave), and the drum measure
                # splits both into the new grid's beats, so it cannot referee: the chords, lines and voice do
                # the old grid judged on its own beats (whichever split of its bar lands hits best)
                from regrid import Onsets, load, stems_of, quarter
                st = stems_of(s0); on = Onsets(load([st['drums']] if 'drums' in st else list(st.values())))
                ob = np.array(a['barTimes'], float)
                so_own = max(on.sharp(quarter(ob, m)) for m in (2, 3, 4))
                sa = score(A['metrics']) if A['metrics'] else 0; sb = score(B['metrics']) if B['metrics'] else 0
                sig = 3 if s0.get('time') == '3/4' else 4
                if sn >= 1.2 * so_own and sb >= sa - 0.02: pick = 'B'
                elif old_bpb != sig and grid['meter'] == sig and sb >= sa - 0.02: pick = 'B'   # only B counts bars the way the song is written
                else: pick = 'B' if sb > sa + 0.01 else 'A'
                why = (f'grids disagree on the bar ({old_bpb} vs {grid["meter"]} beats); drums {so_own:.1f} vs {sn:.1f}, '
                       f'chords/lines/voice {sa:.3f} vs {sb:.3f}')
            elif sn >= 1.3 * so or blunt_old >= 3: pick, why = 'B', f'old grid misses the drums (sharp {so:.1f} -> {sn:.1f}, {blunt_old} blunt stretches)'
            elif sn < 0.93 * so or blunt_new >= 2: pick, why = 'A', f'new grid is less sharp on the drums ({so:.1f} -> {sn:.1f})'
            elif A['metrics'] is None or B['metrics'] is None: pick, why = 'B', 'drums as sharp, nothing else to judge by'
            else:
                sa, sb = score(A['metrics']), score(B['metrics'])
                la, lb = (A['metrics'][0] or 0), (B['metrics'][0] or 0)
                pick = 'B' if sb >= sa - 0.005 and lb >= la - 0.03 else 'A'
                why = f'chords/lines/voice {sa:.3f} (old grid) vs {sb:.3f} (new grid)'
        # --grid-b: take the re-measured grid on purpose, e.g. when the kick/snare pattern shows the old grid's
        # beat 1 sits on the snare and the scores above are too close to tell (It Takes A Woman, Oct 2026).
        if '--grid-b' in args and B is not None and pick == 'A':
            pick, why = 'B', 'new grid chosen by hand (--grid-b); ' + why
        C = A if pick == 'A' else B
        m0 = A.get('before')
        m1 = C['metrics']
        fmt = lambda m: '—' if not m else f"lines {m[0] or 0:4.0%} chords {m[1]:.3f} voice {m[2]:4.0%}"
        print(f"{s0['title'][:32]:32} grid {pick}  {fmt(m0)}  ->  {fmt(m1)}   [{why}]", flush=True)
        for l in (C['log'] if C['kept'] else []): print('      ' + l)
        report[sid] = dict(title=s0['title'], grid=pick, why=why, before=m0, after=m1, chart_changed=C['kept'],
                           log=C['log'] if C['kept'] else [], bars=(len(a['barTimes']) - 1,
                           len((grid['barTimes'] if pick == 'B' else a['barTimes'])) - 1))
        if write:
            s = C.get('song', s0) if pick == 'B' else s0
            s = copy.deepcopy(s); s['sections'] = C['sections']
            if pick == 'B':
                s['audio']['grid'] = dict(source='all-in-one beats, beat 1 by ear', on='2026-09-27', bias_ms=grid['bias_ms'])
                s['bpm'] = max(40, min(220, round(grid['new']['bpm'])))
            if pick == 'B' or C['kept']:
                s['rev'] = (s.get('rev') or 0) + 1
                s.setdefault('check', {})['fit'] = dict(on='2026-09-27', grid=pick, notes=report[sid]['log'])
                json.dump(s, open(p, 'w'), indent=1, default=lambda o: o.item() if hasattr(o, 'item') else str(o))
        if jout: json.dump(report, open(jout, 'w'), indent=1, default=float)


if __name__ == '__main__':
    main()
