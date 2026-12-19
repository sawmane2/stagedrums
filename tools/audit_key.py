#!/usr/bin/env python3
"""Check that a chart's chords are in the same key as its recording.

A chart taken from a tab site is often written in a different key than the take — a capo the tabber
used, or a different release. The chart then reads fine on its own and is wrong against the record.
This estimates a chord per bar from the harmonic stems and reports the shift, if any, that would
make the chart agree.

usage: audit_key.py [song-id ...]     (default: every song with a recording, barTimes and stems here)
"""
import sys, os, re, json, glob
import numpy as np, librosa

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SR, HOP = 22050, 512
NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
P = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}


def root_pc(tok):
    m = re.match(r'^([A-G])(#|b)?', str(tok))
    if not m: return None
    return (P[m.group(1)] + (1 if m.group(2) == '#' else -1 if m.group(2) == 'b' else 0)) % 12


def heard(sid, bt):
    """A root pitch class per bar, from whatever harmonic stems the song has."""
    mix = None
    for p in ['guitar', 'piano', 'other', 'bass']:
        f = f'{ROOT}/local/audio/{sid}/{p}.mp3'
        if not os.path.exists(f): continue
        y, _ = librosa.load(f, sr=SR, mono=True)
        mix = y if mix is None else mix[:min(len(mix), len(y))] + y[:min(len(mix), len(y))]
    if mix is None: return None
    C = librosa.feature.chroma_cqt(y=mix, sr=SR, hop_length=HOP)
    fr = librosa.time_to_frames(np.array(bt), sr=SR, hop_length=HOP)
    B = np.stack([C[:, fr[i]:fr[i + 1]].mean(axis=1) for i in range(len(bt) - 1)], axis=1)
    B /= (np.linalg.norm(B, axis=0, keepdims=True) + 1e-9)
    tm, names = [], []
    for r in range(12):
        for ivs in ([0, 4, 7], [0, 3, 7], [0, 4, 7, 11], [0, 4, 7, 10]):
            v = np.zeros(12)
            for i in ivs: v[(r + i) % 12] = 1
            tm.append(v / np.linalg.norm(v)); names.append(r)
    M = np.stack(tm)
    return [names[int(np.argmax(M @ B[:, i]))] for i in range(B.shape[1])]


def main():
    args = sys.argv[1:]
    for f in sorted(glob.glob(f'{ROOT}/songs/*.json')):
        if f.endswith('index.json'): continue
        s = json.load(open(f))
        if args and s['id'] not in args: continue
        bt = (s.get('audio') or {}).get('barTimes')
        if not bt: continue
        h = heard(s['id'], bt)
        if h is None: continue
        chart = [b for sec in s['sections'] for b in sec['bars']]
        n = min(len(chart), len(h))
        # a capo means the shapes on the page sound that many semitones higher; that is not a mistake
        capo = int(s.get('capo') or 0)
        tune = int(s.get('tuningSemis') or 0)          # a record cut below standard pitch
        expect = (capo + tune) % 12
        # per-bar matching is noisy on a busy mix, so weigh the roots the two actually favour
        from collections import Counter
        ch = Counter(root_pc(x.split()[0]) for x in chart[:n] if root_pc(x.split()[0]) is not None)
        rec = Counter(h[:n])
        def agree(sh):
            return sum(min(v, rec.get((r + sh) % 12, 0)) for r, v in ch.items()) / max(1, sum(ch.values()))
        sc = [agree(sh) for sh in range(12)]
        best = int(np.argmax(sc))
        flag = ''
        if best != expect and sc[best] > sc[expect] + 0.15:
            off = (best - expect) % 12
            d = off - 12 if off > 6 else off          # chart + off = record, so a big off is really a drop
            flag = f'   <-- the record sounds {d:+d} semitone(s) against the chart (set tuningSemis)'
        note = f' (capo {capo})' if capo else (f' (tuned {tune:+d})' if tune else '')
        print(f"  {s['title'][:26]:26s}{note:12s} chart agrees {sc[expect] * 100:3.0f}%   best +{best:<2d} {sc[best] * 100:3.0f}%{flag}")


if __name__ == '__main__':
    main()
