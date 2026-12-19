#!/usr/bin/env python3
"""StageDrums: does bar 1 sit on the song's real downbeat?

    tools/check_downbeat.py [ids…]      # no ids: the whole library

A count-in ends on bar 1, so a bar 1 that is a beat out makes the whole song feel a beat off against
the count, even when every later bar line is on a beat. Two measurements, both from the stems you hear
(muted stems — the parts the band plays live — don't count):

- **Which beat the kick lands on hardest**, over bars 2–33. On nearly every song in the library that is
  beat 1 of the grid. When it is another beat by a clear margin, bar 1 may be on the wrong beat.
- **Where the music starts against bar 1.** Up to ~2 beats in front is a pickup, and the count-in plays
  it (Transport.pickup). A band that comes in most of a beat *after* bar 1 gets that beat skipped by
  the count (Transport.countLead), which is right for a rest and wrong for a misplaced bar 1.

Either one is a question for an ear, not a fix: drag bar 1 in Edit recording if it is wrong.
`add_song.py` and `recheck.py` put these into the song's review notes.
"""
import json, os, subprocess, sys, glob
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SR, HOP = 11025, 55   # 5 ms windows


def _decode(path, secs, af=None):
    cmd = ['ffmpeg', '-v', 'quiet', '-t', f'{secs:.2f}', '-i', path] + (['-af', af] if af else []) + \
          ['-ac', '1', '-ar', str(SR), '-f', 'f32le', '-']
    return np.frombuffer(subprocess.run(cmd, capture_output=True).stdout, np.float32)


def _paths(v):
    return [os.path.join(ROOT, p) for p in (v if isinstance(v, list) else [v]) if p]


def measure(s):
    """{'lead': beats of music before bar 1 (negative: band enters after it), 'strongest': 1-based beat,
    'profile': kick accent per beat, 1.0 = strongest} — or None when there is nothing to measure."""
    a = s.get('audio') or {}
    bt, stems = a.get('barTimes') or [], a.get('stems') or {}
    if len(bt) < 4 or not stems: return None
    nb = int(str(s.get('time', '4/4')).split('/')[0] or 4)
    mix = a.get('mix') or {}
    heard = [p for k, v in stems.items() if (mix.get(k, 1) or 0) > 0 for p in _paths(v) if os.path.exists(p)]
    if not heard: return None
    xs = [_decode(p, bt[0] + 8) for p in heard]
    n = min(map(len, xs)); x = sum(v[:n] for v in xs); w = n // HOP
    if w < 20: return None
    e = 20 * np.log10(np.sqrt((x[:w * HOP].reshape(w, HOP) ** 2).mean(1)) + 1e-9)
    top = np.percentile(e, 99)
    on = next((i * HOP / SR for i in range(w - 4) if (e[i:i + 4] > top - 20).all()), 0.0)
    beat = (bt[1] - bt[0]) / nb
    out = {'lead': (bt[0] - on) / beat, 'onset': on, 'beats': nb, 'strongest': None, 'profile': None}
    kick = [p for k in ('drums', 'kick') for p in _paths(stems.get(k) or []) if os.path.exists(p)]
    if kick:
        last = min(len(bt) - 1, 34)
        y = _decode(kick[0], bt[last] + 1, 'lowpass=f=150'); m = len(y) // HOP
        le = np.log(np.sqrt((y[:m * HOP].reshape(m, HOP) ** 2).mean(1)) + 1e-6)
        fl = np.maximum(0, np.diff(le, prepend=le[0]))
        acc = np.zeros(nb)
        for b in range(1, last):
            for q in range(nb):
                i = int((bt[b] + (bt[b + 1] - bt[b]) * q / nb) * SR / HOP)
                if i + 3 < m: acc[q] += fl[max(0, i - 2):i + 3].max()
        if acc.max() > 0:
            out['profile'] = [round(float(v / acc.max()), 2) for v in acc]
            out['strongest'] = int(np.argmax(acc)) + 1
    return out


def notes(s, m=None):
    """Review-note lines for a song (empty when bar 1 looks right)."""
    m = m if m is not None else measure(s)
    if not m: return []
    out = []
    p = m['profile']
    if p and m['strongest'] != 1 and p[0] < 0.92:
        out.append(f'bar 1 may be on the wrong beat: the kick lands hardest on beat {m["strongest"]} of the grid, '
                   f'not 1 ({" ".join(f"{v:.2f}" for v in p)}). If the count-in feels off, drag bar 1 in Edit recording.')
    if -1.6 < m['lead'] < -0.7:
        out.append(f'the band comes in {-m["lead"]:.1f} beats after bar 1, so the count-in skips that much. '
                   f'Right if it is a rest; if the song should start on the count, bar 1 belongs where the band comes in.')
    return out


def main():
    ids = sys.argv[1:]
    files = [f for f in sorted(glob.glob(f'{ROOT}/songs/*.json')) if not f.endswith('index.json')]
    flagged = 0
    for f in files:
        s = json.load(open(f))
        if ids and s['id'] not in ids and os.path.basename(f)[:-5] not in ids: continue
        m = measure(s)
        if not m: continue
        ns = notes(s, m)
        flagged += bool(ns)
        tag = '!' if ns else ' '
        print(f'{tag} {s["title"][:34]:34}  music starts {m["lead"]:+5.2f} beats before bar 1   kick strongest on beat {m["strongest"] or "-"}')
        for n in ns: print('     ' + n)
    print(f'\n{flagged} song(s) to check by ear.')


if __name__ == '__main__':
    main()
