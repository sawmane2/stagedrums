#!/usr/bin/env python3
"""Replace bars of a stem with the same stem from other bars of the song (same chords), time-stretched to fit.

    tools/patch_bars.py <song-id-or-file> <stem…> --bars 71:20 72:21 73:61 [--write]

For a bar where the separation lost a part (Need Your Love So Bad's bass drops out mid-solo), the same part
from a bar that plays the same chord is a good stand-in. Each borrowed bar is stretched to the target bar's
length without changing pitch (rubberband) and crossfaded in over 20 ms on both sides, so the downbeats stay
on the grid. Originals are kept in <stem dir>/orig/ the first time; --restore puts them back.
A stem name is a key of audio.stems or of audio.kit (kick, snare, toms, cymbals).
"""
import argparse, json, os, shutil, subprocess, sys, glob
import numpy as np
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SR, XF = 44100, 0.02

def song_file(x):
    if os.path.exists(x): return x
    for f in glob.glob(f'{ROOT}/songs/*.json'):
        if f.endswith('index.json'): continue
        if json.load(open(f)).get('id') == x or os.path.basename(f)[:-5] == x: return f
    sys.exit(f'no song {x}')

def decode(p):
    raw = subprocess.run(['ffmpeg', '-v', 'quiet', '-i', p, '-ac', '2', '-ar', str(SR), '-f', 'f32le', '-'], capture_output=True).stdout
    return np.frombuffer(raw, np.float32).reshape(-1, 2).copy()

def stretch(x, ratio):
    """x lasting ratio times as long, same pitch"""
    if abs(ratio - 1) < 1e-4: return x
    out = subprocess.run(['ffmpeg', '-v', 'quiet', '-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', '-',
                          '-af', f'rubberband=tempo={1 / ratio:.6f}', '-f', 'f32le', '-'], input=x.tobytes(), capture_output=True).stdout
    return np.frombuffer(out, np.float32).reshape(-1, 2)

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('song'); ap.add_argument('stems', nargs='+')
    ap.add_argument('--bars', nargs='+', required=True, help='target:source, 1-based bar numbers')
    ap.add_argument('--write', action='store_true'); ap.add_argument('--restore', action='store_true')
    a = ap.parse_args()
    s = json.load(open(song_file(a.song))); au = s['audio']; bt = au['barTimes']
    paths = {**{k: v for k, v in (au.get('kit') or {}).items()}, **{k: v for k, v in au['stems'].items() if isinstance(v, str)}}
    pairs = [tuple(int(v) for v in p.split(':')) for p in a.bars]
    for st in a.stems:
        rel = paths[st]; p = f'{ROOT}/{rel}'; bak = f'{os.path.dirname(p)}/orig/{os.path.basename(p)}'
        if a.restore:
            if os.path.exists(bak) and a.write: shutil.copy2(bak, p)
            print(f'{st}: restored from {bak}' if os.path.exists(bak) else f'{st}: no original kept'); continue
        x = decode(bak if os.path.exists(bak) else p); y = x.copy(); n = int(XF * SR)
        fade = np.sin(np.linspace(0, np.pi / 2, n))[:, None] ** 2
        for tgt, src in pairs:
            t0, t1 = bt[tgt - 1], bt[tgt]; s0, s1 = bt[src - 1], bt[src]
            seg = x[int((s0 - XF) * SR):int((s1 + XF) * SR)]
            seg = stretch(seg, (t1 - t0) / (s1 - s0))
            i0 = int((t0 - XF) * SR); L = min(len(seg), int((t1 + XF) * SR) - i0)
            seg = seg[:L].copy(); w = np.ones((L, 1), np.float32); w[:n] = fade; w[-n:] = fade[::-1]
            y[i0:i0 + L] = y[i0:i0 + L] * (1 - w) + seg * w
            db = lambda v: 20 * np.log10(np.sqrt((v ** 2).mean()) + 1e-9)
            print(f'{st}: bar {tgt} <- bar {src}  ({(t1 - t0) / (s1 - s0):.3f}x)  level {db(x[int(t0*SR):int(t1*SR)]):.0f} -> {db(y[int(t0*SR):int(t1*SR)]):.0f} dB')
        if a.write:
            os.makedirs(os.path.dirname(bak), exist_ok=True)
            if not os.path.exists(bak): shutil.copy2(p, bak)
            subprocess.run(['ffmpeg', '-v', 'quiet', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', '-', '-c:a', 'libmp3lame', '-q:a', '1', p], input=y.tobytes(), check=True)
    if not a.write: print('(dry run: add --write to save)')

if __name__ == '__main__':
    main()
