#!/usr/bin/env python3
"""StageDrums: put every bar line on the start of the drum hit, and note where the sound starts.

Bar lines were measured on the drums' onset-strength peak (or, from All-In-One, moved onto it). That peak sits
a little after the moment a hit actually starts — across the library the bar lines trailed the start of the
drummer's hits by 17 ms on the median song and by 35-57 ms on a few (The Prowl, Outside Woman Blues, This Ol'
Cowboy). With the count-in on, the count lands on the bar line, so the band's first hit sounded that much
*early* against the clicks. This measures, per song, where hits start relative to the bar lines and moves the
whole grid by that amount (bar numbers do not change, so charts, fills and fades are untouched).

It also records audio.firstSound — the first moment the recording plays anything — so that starting from the
top without a count-in begins at the music instead of at the file's leading silence.

usage: attack_align.py [song-id ...] [--write]
"""
import sys, os, json, glob, subprocess
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sd_common import first_sound

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SR = 22050
PERCEIVED = 0.003       # a hit is heard a few ms into its attack, not at the first rising sample


def load(paths):
    cmd = ['ffmpeg', '-v', 'quiet'] + sum((['-i', p] for p in paths), [])
    if len(paths) > 1: cmd += ['-filter_complex', f'amix=inputs={len(paths)}:normalize=0']
    return np.frombuffer(subprocess.run(cmd + ['-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'], capture_output=True).stdout,
                         dtype=np.float32)


def attack_offset(y, bt):
    """Median of (start of the nearest hit - bar line), over the bar lines that have a hit within 60 ms."""
    import librosa
    hop = 64
    env = librosa.onset.onset_strength(y=y, sr=SR, hop_length=hop)
    pk = librosa.onset.onset_detect(onset_envelope=env, sr=SR, hop_length=hop, units='frames')
    tp = librosa.frames_to_time(pk, sr=SR, hop_length=hop)
    rms = np.sqrt(np.convolve(y.astype(np.float64) ** 2, np.ones(64) / 64, 'same'))
    d = []
    for b in bt[2:-2]:
        if not len(tp): break
        j = int(np.argmin(np.abs(tp - b)))
        if abs(tp[j] - b) > 0.06: continue
        i0 = max(0, int((tp[j] - 0.08) * SR)); i1 = int((tp[j] + 0.03) * SR); seg = rms[i0:i1]
        if len(seg) < int(0.04 * SR): continue
        base = np.percentile(seg[:int(0.03 * SR)], 20); top = seg.max()
        k = int(np.argmax(seg > base + 0.2 * (top - base)))
        d.append((i0 + k) / SR + PERCEIVED - b)
    return (float(np.median(d)), len(d)) if len(d) >= 8 else (None, len(d))


def main():
    args = sys.argv[1:]; write = '--write' in args
    ids = [a for a in args if not a.startswith('--')] or \
        sorted(os.path.basename(p)[:-5] for p in glob.glob(f'{ROOT}/songs/*.json') if not p.endswith('index.json'))
    for sid in ids:
        p = f'{ROOT}/songs/{sid}.json'; s = json.load(open(p)); a = s.get('audio') or {}
        st = a.get('stems') or {}
        if not st or not a.get('barTimes'): continue
        paths = {k: (v if os.path.isabs(v) else f'{ROOT}/{v}') for k, v in st.items()}
        if not all(os.path.exists(v) for v in paths.values()): print(f'{s["title"]}: stems missing here'); continue
        full = load(list(paths.values()))
        y = load([paths['drums']]) if 'drums' in paths else full
        bt = np.array(a['barTimes'], float)
        off, n = attack_offset(y, bt)
        fs = first_sound(full[::2].astype(np.float64), sr=SR // 2)
        done = (a.get('grid') or {}).get('attack_ms')
        if off is None or done is not None:
            shift = 0.0
        else:
            shift = max(-0.06, min(0.01, off))
        print(f"{s['title'][:32]:32} hits start {0 if off is None else off * 1000:+5.0f} ms from the bar lines (n={n})"
              f"  -> shift {shift * 1000:+4.0f} ms{'  (already aligned)' if done is not None else ''}   first sound {fs if fs is None else round(fs, 2)}s",
              flush=True)
        if write:
            if shift:
                a['barTimes'] = [round(max(0.0, float(x) + shift), 3) for x in bt]
                a.setdefault('grid', {})['attack_ms'] = round(shift * 1000, 1)
            if fs is not None: a['firstSound'] = round(float(fs), 3)
            s['rev'] = (s.get('rev') or 0) + 1
            json.dump(s, open(p, 'w'), indent=1)


if __name__ == '__main__':
    main()
