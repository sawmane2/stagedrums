#!/usr/bin/env python3
"""StageDrums: check a chart's bar count against the chords actually played on the record.

Words anchor the sung sections. Nothing sings during an intro, a solo or a turnaround — which is
exactly where a chart drifts, because "the solo is 8 bars" is usually somebody's guess. But the
harmony is still moving, and a charted progression has a fingerprint: | E | % | % | A | is not the
same shape as | E | A | E | A |.

So: measure the chord in every bar of the recording, take the chord the chart says should be in every
bar, and line the two sequences up with a DTW that is allowed to say "the record has a bar here the
chart doesn't" and vice versa. Where it inserts bars, the chart is short — usually an instrumental
nobody wrote down. Where it drops them, the chart is long.

This only ever *reports*. Changing how many bars a section has moves everything after it, so that is
a decision to make with the song in front of you, not something to do to 25 charts in a batch.

usage: align_chords.py <song-json> [--stems DIR]
"""
import sys, os, json, numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
FLAT = {'Db': 'C#', 'Eb': 'D#', 'Gb': 'F#', 'Ab': 'G#', 'Bb': 'A#', 'Cb': 'B', 'Fb': 'E'}

def root_of(name):
    n = name.strip().lstrip('(').rstrip(')')
    if not n or n in ('%', '/', 'N.C.'): return None
    n = n.split('/')[0]
    r = n[:2] if len(n) > 1 and n[1] in '#b' else n[:1]
    r = FLAT.get(r, r)
    return NOTES.index(r) if r in NOTES else None

def quality(name):
    n = name.split('/')[0]
    body = n[2:] if len(n) > 1 and n[1] in '#b' else n[1:]
    if body.startswith(('m', 'min')) and not body.startswith('maj'): return 'min'
    if body.startswith(('dim', '°')): return 'dim'
    if body.startswith('sus'): return 'sus'
    return 'maj'

TEMPLATES = {
    'maj': [0, 4, 7], 'min': [0, 3, 7], 'dim': [0, 3, 6], 'sus': [0, 5, 7],
}
def template(name):
    r = root_of(name)
    if r is None: return None
    v = np.zeros(12)
    for iv in TEMPLATES[quality(name)]: v[(r + iv) % 12] = 1.0
    v[r] += 0.6                      # the root is what you hear the strongest
    return v / np.linalg.norm(v)

def chart_bars(song):
    """One chord name per bar, and which section each bar belongs to."""
    out, owner = [], []
    for si, sec in enumerate(song['sections']):
        rep = int(sec.get('repeat', 1) or 1)
        for _ in range(rep):
            for b in sec['bars']:
                first = b.split()[0] if b.split() else b
                out.append(first); owner.append(si)
    return out, owner

def measure(paths, bar_times, sr=22050):
    import librosa
    y = None
    for p in paths:
        if not os.path.exists(p): continue
        x, _ = librosa.load(p, sr=sr, mono=True)
        y = x if y is None else (y[:min(len(y), len(x))] + x[:min(len(y), len(x))])
    if y is None: raise SystemExit('no harmonic stems found — pass --stems')
    C = librosa.feature.chroma_cqt(y=y, sr=sr, hop_length=512)
    t = librosa.times_like(C, sr=sr, hop_length=512)
    out = []
    for i in range(len(bar_times) - 1):
        a, b = np.searchsorted(t, bar_times[i]), np.searchsorted(t, bar_times[i + 1])
        v = C[:, a:b].mean(1) if b > a else np.zeros(12)
        n = np.linalg.norm(v)
        out.append(v / n if n > 1e-6 else v)
    return out

def dtw(chart, heard, skip_chart=0.55, skip_heard=0.55):
    """Line the chart's bars up with the record's, allowing either side to have bars the other lacks."""
    tpl = [template(c) for c in chart]
    n, m = len(chart), len(heard)
    INF = 1e18
    D = np.full((n + 1, m + 1), INF); D[0, 0] = 0
    B = np.zeros((n + 1, m + 1), dtype=np.int8)
    for i in range(1, n + 1): D[i, 0] = i * skip_chart; B[i, 0] = 2
    for j in range(1, m + 1): D[0, j] = j * skip_heard; B[0, j] = 3
    for i in range(1, n + 1):
        ti = tpl[i - 1]
        for j in range(1, m + 1):
            c = 1.0 - float(ti @ heard[j - 1]) if ti is not None else 0.5
            d = D[i - 1, j - 1] + c
            u = D[i - 1, j] + skip_chart          # chart has a bar the record doesn't
            l = D[i, j - 1] + skip_heard          # record has a bar the chart doesn't
            if d <= u and d <= l: D[i, j] = d; B[i, j] = 1
            elif u <= l:          D[i, j] = u; B[i, j] = 2
            else:                 D[i, j] = l; B[i, j] = 3
    path, i, j = [], n, m
    while i > 0 or j > 0:
        s = B[i, j]
        if s == 1: path.append((i - 1, j - 1)); i -= 1; j -= 1
        elif s == 2: path.append((i - 1, None)); i -= 1
        else: path.append((None, j - 1)); j -= 1
    return path[::-1], D[n, m] / max(1, n)

def main():
    args = sys.argv[1:]
    stems = None
    if '--stems' in args: k = args.index('--stems'); stems = args[k + 1]; del args[k:k + 2]
    if not args: raise SystemExit(__doc__)
    path = args[0]
    if not os.path.exists(path): path = f'{ROOT}/songs/{args[0]}.json'
    song = json.load(open(path))
    bt = (song.get('audio') or {}).get('barTimes')
    if not bt: raise SystemExit('no bar times — this song is still on the click track')
    d = stems or f'{ROOT}/local/audio/{song["id"]}'
    heard = measure([f'{d}/other.mp3', f'{d}/guitar.mp3', f'{d}/piano.mp3', f'{d}/bass.mp3'], bt)
    chart, owner = chart_bars(song)
    print(f'{song["title"]}  —  chart says {len(chart)} bars, the record has {len(heard)}')
    pathw, cost = dtw(chart, heard)
    print(f'  average disagreement per bar: {cost:.2f}  (0 = every bar is the chord the chart says)')

    # tally, per section, how many bars the record actually spends there
    got = {}
    extra = {}
    for ci, hi in pathw:
        if ci is not None and hi is not None: got[owner[ci]] = got.get(owner[ci], 0) + 1
        elif ci is None:
            # a bar in the record with no chart bar — blame the section we were last in
            prev = next((owner[c] for c, h in reversed(pathw[:pathw.index((ci, hi))]) if c is not None), 0)
            extra[prev] = extra.get(prev, 0) + 1
        else: got.setdefault(owner[ci], 0)
    print(f'  {"section":<22}{"chart":>6}{"record":>8}')
    for si, sec in enumerate(song['sections']):
        want = len(sec['bars']) * int(sec.get('repeat', 1) or 1)
        have = got.get(si, 0) + extra.get(si, 0)
        flag = ''
        if have - want >= 2: flag = f'   <-- {have - want} bars longer on the record'
        elif want - have >= 2: flag = f'   <-- {want - have} bars shorter on the record'
        print(f'  {sec["name"]:<22}{want:>6}{have:>8}{flag}')

if __name__ == '__main__':
    main()
