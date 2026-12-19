#!/usr/bin/env python3
"""Print the whole-song Whisper transcript of a vocal stem as phrases (split on gaps), each with its start time
and the bar it starts in — for reading a song through by eye and checking the chart against it.
usage: read_transcript.py <song-id> [--gap 0.7]"""
import sys, os, json, bisect
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sid = sys.argv[1]
gap = float(sys.argv[sys.argv.index('--gap') + 1]) if '--gap' in sys.argv else 0.7
d = json.load(open(f'{ROOT}/local/aligned/{sid}.heard-large-v3.json'))
s = json.load(open(f'{ROOT}/songs/{sid}.json'))
bt = s['audio']['barTimes']
W = d['words']
def bar(t):
    i = bisect.bisect_right(bt, t) - 1
    if i < 0 or i >= len(bt) - 1: return f'{i+1:>4}    '
    return f'{i+1:>4}.{int(4*(t-bt[i])/(bt[i+1]-bt[i])) + 1}  '   # bar.beat, 1-based
ph = []
for w in W:
    st, en, tx = (w['t'], w['e'], w['w']) if isinstance(w, dict) else (w[1], w[2], w[0])
    if not ph or st - ph[-1][1] > gap: ph.append([st, en, [tx.strip()]])
    else: ph[-1][1] = en; ph[-1][2].append(tx.strip())
for st, en, ws in ph:
    print(f'{st:7.2f}-{en:7.2f}  bar {bar(st)} {" ".join(ws)}')
