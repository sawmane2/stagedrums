#!/usr/bin/env python3
"""Two independent placements of every lyric line, side by side: the lyrics tracker (wav2vec2 forced alignment,
<id>.lv60.json) and the Whisper transcript matched to the sheet (<id>.whisper.json). Where they agree within half
a second the line is confirmed; everything else is listed for a listen.
usage: line_evidence.py <song-id>"""
import sys, os, json, bisect
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sid = sys.argv[1]
A = f'{ROOT}/local/aligned/{sid}'
tr = json.load(open(f'{A}.lv60.json'))['lines']
wh = json.load(open(f'{A}.whisper.json'))['lines'] if os.path.exists(f'{A}.whisper.json') else [{}] * len(tr)
s = json.load(open(f'{ROOT}/songs/{sid}.json'))
bt = s['audio']['barTimes']
def bb(t):
    if t is None: return '     '
    i = bisect.bisect_right(bt, t) - 1
    if i < 0 or i >= len(bt) - 1: return f'{i+1:>5}'
    return f'{i+1:>3}.{int(4*(t-bt[i])/(bt[i+1]-bt[i])) + 1}'
ok = 0
for a, b in zip(tr, wh):
    ta = a.get('t'); tb = b.get('t') if b.get('heard') else None
    if ta is not None and tb is not None and abs(ta - tb) <= 0.5: v = 'ok'; ok += 1
    elif ta is None and tb is None: v = '--'
    else: v = '??'
    fa = f'{ta:6.1f}' if ta is not None else '     -'
    fb = f'{tb:6.1f}' if tb is not None else '     -'
    c = a.get('conf'); c = f'{c:5.2f}' if isinstance(c, (int, float)) else '    -'
    print(f"{v} {a['sec'][:11]:<11} tracker {fa} [{bb(ta)}] c{c}  whisper {fb} [{bb(tb)}]  {a['text'][:50]}")
print(f'{ok}/{len(tr)} confirmed by both')
