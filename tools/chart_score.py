#!/usr/bin/env python3
"""StageDrums: three independent scores of how well a chart sits on its recording.

  chords  share of bars where the chart's chord is the best match among the chart's own chords to what the band
          plays in that bar (after finding the capo/tuning shift) — independent of the words entirely
  voice   share of bars that agree about singing: a section with words over a sung bar, or a wordless section over
          an unsung one
  lines   share of heard lines that light up in the bar they are sung (line_audit.py)

usage: chart_score.py [song-id ...] [--json out.json]
"""
import sys, os, json, glob, numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fit_chart import ChordReader, sung_per_bar, parse_root, template
import line_audit
from chart_ops import has_words
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

def chord_score(s, cr):
    b = 0; hit = []; sim = []
    for sec in s['sections']:
        for cell in sec['bars']:
            toks = str(cell).split()
            if b < len(cr.V) and toks:
                r, m = parse_root(toks[0])
                if r is not None:
                    best = cr.bar(b); hit.append(best is not None and parse_root(best) == (r, m))
                    sim.append(float(cr.V[b] @ template((r + cr.shift) % 12, m)))
            b += 1
    return float(np.mean(hit)) if hit else float('nan'), float(np.mean(sim)) if sim else float('nan')

def voice_score(s, sung):
    if sung is None: return float('nan')
    b = 0; ok = []
    for sec in s['sections']:
        words = bool(sec.get('sheet') and has_words(sec))
        for _ in sec['bars']:
            if b < len(sung):
                if words: ok.append(sung[b] >= 0.25)
                else: ok.append(sung[b] < 0.25)
            b += 1
    return float(np.mean(ok)) if ok else float('nan')

def score(sid):
    s = json.load(open(f'{ROOT}/songs/{sid}.json')); bt = s['audio']['barTimes']
    cr = ChordReader(s, bt); sung = sung_per_bar(s, bt)
    ch, sim = chord_score(s, cr); vo = voice_score(s, sung)
    r = line_audit.audit(sid); ln = None
    if r and r[1]: ln = sum(1 for x in r[1] if line_audit.on_time(x['off'])) / len(r[1])
    return dict(title=s['title'], chords=ch, chord_sim=sim, voice=vo, lines=ln, bars=len(bt) - 1,
                chart=sum(len(x['bars']) for x in s['sections']))

if __name__ == '__main__':
    args = sys.argv[1:]; jout = args[args.index('--json') + 1] if '--json' in args else None
    ids = [a for a in args if not a.startswith('--') and a != jout] or sorted(os.path.basename(p)[:-5] for p in glob.glob(f'{ROOT}/songs/*.json') if not p.endswith('index.json'))
    res = {}
    for sid in ids:
        s = json.load(open(f'{ROOT}/songs/{sid}.json'))
        if not (s.get('audio') or {}).get('barTimes') or not (s.get('audio') or {}).get('stems'): continue
        r = score(sid); res[sid] = r
        print(f"{r['title'][:32]:32} chords {r['chords']:4.0%} (sim {r['chord_sim']:.2f})  voice {r['voice']:4.0%}  lines "
              + (f"{r['lines']:4.0%}" if r['lines'] is not None else '  - ') + f"   chart {r['chart']} / grid {r['bars']} bars", flush=True)
    if jout: json.dump(res, open(jout, 'w'), indent=1)
