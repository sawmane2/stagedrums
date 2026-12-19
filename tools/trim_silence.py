#!/usr/bin/env python3
"""StageDrums: cut dead air off the front of a recording.

A rip often carries a second or three of nothing before the music. On stage that is a hole between
pressing play and the song, and it also lets the beat tracker lay bars down inside the silence, so
playback starts in the middle of the gap rather than at either end of it.

This finds where the recording is actually playing, trims every stem by that much, and shifts the
bar grid by the same amount so nothing measured against it moves. The first bar is pinned at zero:
whatever falls between the start and the first downbeat is a pickup, and the transport plays it.

usage: trim_silence.py <song-id ...> [--write] [--floor -55]
"""
import sys, os, json, glob, subprocess, numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tools'))
from sd_common import stem_paths, PartialStems

def lead_silence(d, floor=-55.0, hold=0.2):
    import librosa
    y = None
    for f in sorted(glob.glob(f'{d}/*.mp3')):
        x, sr = librosa.load(f, sr=11025, mono=True, duration=30)
        n = min(len(y), len(x)) if y is not None else len(x)
        y = x[:n] if y is None else y[:n] + x[:n]
    if y is None or not len(y): return 0.0, None
    win = int(sr * 0.05)
    db = np.array([20 * np.log10(np.sqrt((y[i:i + win] ** 2).mean()) + 1e-12)
                   for i in range(0, len(y) - win, win)])
    need = max(1, int(hold / 0.05))
    for i in range(len(db) - need):
        if (db[i:i + need] > floor).all():
            return max(0.0, i * 0.05 - 0.05), float(db[:max(1, i)].max() if i else -99)
    return 0.0, None

def main():
    args = sys.argv[1:]
    write = '--write' in args; args = [a for a in args if a != '--write']
    floor = -55.0
    if '--floor' in args: k = args.index('--floor'); floor = float(args[k + 1]); del args[k:k + 2]
    ids = args or [os.path.basename(p)[:-5] for p in sorted(glob.glob(f'{ROOT}/songs/*.json'))
                   if not p.endswith('index.json')]
    for sid in ids:
        p = f'{ROOT}/songs/{sid}.json'
        if not os.path.exists(p): continue
        s = json.load(open(p)); a = s.get('audio') or {}
        d = f'{ROOT}/local/audio/{s["id"]}'
        if not a.get('barTimes') or not os.path.isdir(d): continue
        # This tool cuts the front off every stem it finds. On a machine holding only some of them it
        # would trim those and leave the rest untouched — stems out of sync with each other, and with
        # the copies on the Mac. So: every stem the song names, or nothing is measured or touched.
        try: stem_paths(a.get('stems'))
        except PartialStems as e:
            print(f'{s["title"]}: skipped — {e}'); continue
        t, noise = lead_silence(d, floor)
        if t < 0.35:
            if len(ids) == 1: print(f'{s["title"]}: nothing to trim ({t:.2f}s)')
            continue
        print(f'{s["title"]}: {t:.2f}s of dead air'
              + (f' (noise floor {noise:.0f} dBFS)' if noise is not None else ''))
        if not write: continue
        for f in sorted(glob.glob(f'{d}/*.mp3')):
            tmp = f + '.trim.mp3'
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', f'{t:.3f}', '-i', f,
                            '-q:a', '2', tmp], check=True)
            os.replace(tmp, f)
        a['barTimes'] = [round(max(0.0, x - t), 3) for x in a['barTimes']]
        s['audio'] = a; s['rev'] = (s.get('rev') or 0) + 1
        json.dump(s, open(p, 'w'), indent=1)
        print(f'  trimmed {len(glob.glob(f"{d}/*.mp3"))} stems and shifted the grid by {t:.2f}s')

if __name__ == '__main__':
    main()
