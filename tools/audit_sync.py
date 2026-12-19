#!/usr/bin/env python3
"""Check a chart against the singing on its own recording.

A chart drifts in ways that are easy to hear and hard to see: a section with words sits over a
passage where nobody sings, or the band is singing somewhere the chart calls instrumental. This
measures the vocal stem per bar and reports both, so a chart can be fixed from evidence rather
than from guessing which line felt late.

usage: audit_sync.py [song-id-or-file ...]     (default: every song with a recording and barTimes)
"""
import sys, os, re, json, glob
import numpy as np, librosa

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SR = 22050


def db(x):
    return 20 * np.log10(np.sqrt((np.asarray(x, dtype=np.float64) ** 2).mean()) + 1e-12) if len(x) else -99.0


def vocal_per_bar(song, bt, quarters=4):
    """Fraction of each bar that has singing in it, 0..1."""
    sid = song['id']
    path = None
    for cand in [f'{ROOT}/local/audio/{sid}/vocals.mp3', f'{ROOT}/local/audio/{sid}/vocals.flac']:
        if os.path.exists(cand): path = cand
    if not path: return None
    v, _ = librosa.load(path, sr=SR, mono=True)
    cells = []
    for i in range(len(bt) - 1):
        e = np.linspace(bt[i], bt[i + 1], quarters + 1)
        cells.append([db(v[int(e[q] * SR):int(e[q + 1] * SR)]) for q in range(quarters)])
    arr = np.array(cells)
    # a stem's own peak sets the scale: 26 dB down from the loudest quarter-bar is singing, not bleed
    thr = arr.max() - 26
    return (arr > thr).mean(axis=1), thr


def main():
    args = sys.argv[1:]
    files = []
    for f in sorted(glob.glob(f'{ROOT}/songs/*.json')):
        if f.endswith('index.json'): continue
        s = json.load(open(f))
        if args and s['id'] not in args and os.path.basename(f) not in args: continue
        files.append((f, s))
    for path, song in files:
        a = song.get('audio') or {}
        bt = a.get('barTimes')
        if not bt: continue
        frac = vocal_per_bar(song, bt)
        if frac is None: continue
        frac, thr = frac
        n = min(len(frac), sum(len(s['bars']) for s in song['sections']))
        print(f"\n== {song['title']}  ({len(bt)-1} bars in the grid, {sum(len(s['bars']) for s in song['sections'])} in the chart)")
        if len(bt) - 1 != sum(len(s['bars']) for s in song['sections']):
            print('   !! the chart and the recording are different lengths')
        k = 0
        bad = 0
        for s in song['sections']:
            c = len(s['bars'])
            seg = frac[k:k + c]
            sung = float(seg.mean()) if len(seg) else 0.0
            # "(solo)", "(main riff)" and the like label an instrumental passage — they are not words to sing
            real = [l for l in (s.get('lyrics') or '').split('\n') if l.strip() and not re.fullmatch(r'\(.*\)', l.strip())]
            words = bool(s.get('sheet') and real)
            flag = ''
            if words and sung < 0.20: flag = '   <-- WORDS OVER SILENCE'; bad += 1
            if not words and sung > 0.55: flag = '   <-- SINGING BUT NO WORDS'; bad += 1
            print(f"   {s['name'][:22]:22s} bar {k:3d}-{k+c-1:3d}  {bt[k]:6.1f}s  sung {sung*100:3.0f}%  {'words' if words else '     '}{flag}")
            k += c
        print(f'   -> {bad} section(s) to look at')


if __name__ == '__main__':
    main()
