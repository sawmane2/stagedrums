#!/usr/bin/env python3
"""What the band plays in each bar, as the best-fitting chord out of the chart's own chord set (plus a bass-note
reading), next to what the chart says — for checking sections by eye. Pitched stems only (no vocals, no drums).
usage: chord_view.py <song-id> [from-bar] [to-bar] [--semis N]   (--semis: record's tuning against the chart)"""
import sys, os, re, json, subprocess
import numpy as np
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SR = 22050
NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
FLAT = {'Db': 'C#', 'Eb': 'D#', 'Gb': 'F#', 'Ab': 'G#', 'Bb': 'A#'}


def root_q(ch):
    m = re.match(r'^([A-G][#b]?)(.*)$', ch)
    if not m: return None
    r = FLAT.get(m.group(1), m.group(1)); q = m.group(2).split('/')[0]
    minor = q.startswith('m') and not q.startswith('maj')
    return NOTES.index(r), minor


def template(ch):
    rq = root_q(ch)
    if rq is None: return None
    r, mi = rq
    v = np.zeros(12); v[r] = 1.0; v[(r + (3 if mi else 4)) % 12] = 0.8; v[(r + 7) % 12] = 0.8
    if '7' in ch and 'maj7' not in ch: v[(r + 10) % 12] = 0.4
    return v / np.linalg.norm(v)


def load(p):
    x = subprocess.run(['ffmpeg', '-v', 'quiet', '-i', p, '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'],
                       capture_output=True).stdout
    return np.frombuffer(x, dtype=np.float32).copy()


def main():
    a = [x for x in sys.argv[1:] if not x.startswith('--')]
    sid = a[0]
    semis = int(sys.argv[sys.argv.index('--semis') + 1]) if '--semis' in sys.argv else 0
    s = json.load(open(f'{ROOT}/songs/{sid}.json'))
    bt = s['audio']['barTimes']
    b0 = int(a[1]) - 1 if len(a) > 1 else 0
    b1 = int(a[2]) if len(a) > 2 else len(bt) - 1
    d = f'{ROOT}/local/audio/{sid}'
    stems = [f for f in os.listdir(d) if f.endswith('.mp3') and f.split('.')[0] in ('other', 'guitar', 'piano', 'bass', 'keys')]
    mix = None
    for f in stems:
        y = load(f'{d}/{f}')
        mix = y if mix is None else mix[:len(y)] + y[:len(mix)]
    bass = load(f'{d}/bass.mp3') if os.path.exists(f'{d}/bass.mp3') else None
    import librosa
    hop = 512
    C = librosa.feature.chroma_cqt(y=mix, sr=SR, hop_length=hop)
    CB = librosa.feature.chroma_cqt(y=bass, sr=SR, hop_length=hop, fmin=librosa.note_to_hz('E1'), n_octaves=3) if bass is not None else None
    fr = lambda t: int(t * SR / hop)
    chart = []
    for sec in s['sections']:
        for i, c in enumerate(sec['bars']): chart.append((sec['name'] if i == 0 else '', c))
    cands = sorted({t for _, c in chart for t in c.split() if root_q(t)})
    T = {c: template(c) for c in cands}
    for b in range(b0, min(b1, len(bt) - 1)):
        seg = C[:, fr(bt[b]):max(fr(bt[b]) + 1, fr(bt[b + 1]))].mean(axis=1)
        seg = np.roll(seg, -semis)
        seg = seg / (np.linalg.norm(seg) + 1e-9)
        sc = sorted(((float(seg @ T[c]), c) for c in cands), reverse=True)
        bn = ''
        if CB is not None:
            sb = np.roll(CB[:, fr(bt[b]):max(fr(bt[b]) + 1, fr(bt[b + 1]))].mean(axis=1), -semis)
            bn = NOTES[int(np.argmax(sb))]
        nm, ch = chart[b] if b < len(chart) else ('', '-')
        print(f'{b+1:>4} {bt[b]:6.1f}s  {nm[:11]:<11} chart {ch:<10} heard {sc[0][1]:<6}({sc[0][0]:.2f}) {sc[1][1]:<6}({sc[1][0]:.2f})  bass {bn}')


if __name__ == '__main__':
    main()
