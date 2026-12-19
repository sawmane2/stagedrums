#!/usr/bin/env python3
"""Per-bar vocal level, in quarter-bar cells: where the singing is, with no words involved.
usage: sung_map.py <song-id> [--floor -40]"""
import sys, os, json, subprocess
import numpy as np
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SR = 16000
sid = sys.argv[1]
floor = float(sys.argv[sys.argv.index('--floor') + 1]) if '--floor' in sys.argv else -40.0
s = json.load(open(f'{ROOT}/songs/{sid}.json'))
bt = s['audio']['barTimes']
p = f'{ROOT}/local/audio/{sid}/vocals.mp3'
y = np.frombuffer(subprocess.run(['ffmpeg', '-v', 'quiet', '-i', p, '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'],
                                 capture_output=True).stdout, dtype=np.float32)
starts = []; b = 0
for sec in s['sections']: starts.append((b, sec['name'])); b += len(sec['bars'])
names = dict(starts)
peak = 20 * np.log10(np.sqrt(np.mean(y ** 2)) + 1e-9)
for i in range(len(bt) - 1):
    cells = ''
    for q in range(4):
        a = bt[i] + (bt[i + 1] - bt[i]) * q / 4; e = bt[i] + (bt[i + 1] - bt[i]) * (q + 1) / 4
        seg = y[int(a * SR):int(e * SR)]
        db = 20 * np.log10(np.sqrt(np.mean(seg ** 2)) + 1e-9) if len(seg) else -99
        cells += '#' if db > floor + 15 else ('+' if db > floor + 7 else ('.' if db > floor else ' '))
    print(f'{i+1:>4} {bt[i]:6.1f}s |{cells}| {names.get(i, "")}')
