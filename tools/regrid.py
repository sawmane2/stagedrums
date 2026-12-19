#!/usr/bin/env python3
"""StageDrums: re-measure a recording's bar lines from a trained beat tracker, choosing beat 1 by ear.

Why: tools/grid.py beat-tracks with librosa at one global tempo, picks beat 1 once for the whole song and
snaps bar lines to the loudest nearby drum hit. On most songs that lands within ~10 ms of the drums, but on
about a quarter of the library it sits between the beats for the whole song (Let 'Em In, Find Yourself), or
counts the wrong number of beats per bar in places (Hunger Strike, This Ol' Cowboy).

How:
  beats   All-In-One's beats (a model trained on real, tempo-drifting records), moved by one constant per song
          so they sit on the drum stem's onsets (All-In-One tends to run 10-20 ms early).
  beat 1  for every 8-bar stretch, each of the possible downbeat positions is scored by four referees —
            chord change   the band (no drums, no voice) changes harmony on beat 1
            kick           the kick drum's share of the drum stem is highest on beat 1
            words          sung lines start at (or a pickup before) beat 1
            All-In-One     its own downbeat estimate, as a weaker prior
          and a Viterbi pass picks one position per stretch, charging heavily for switching (a switch is a bar
          of 3 or 5 beats, which real songs have, but rarely).
  bars    every 4th beat (3rd for a waltz) from the chosen position. Up to 4 bars are carried back before the
          first beat at the opening tempo, as grid.py did, so a pickup or a short count-off has bars.

It reports old against new on the drums (how sharply the onsets pile up on each grid's beats) and writes
only with --write, and then only when the new grid is at least as sharp as the old one.

usage: regrid.py [song-id ...] [--write] [--force]   -> local/aio/regrid/<id>.json (always), song file (--write)
"""
import sys, os, json, subprocess, glob, numpy as np, librosa
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sd_common import aligned_path

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SR = 11025; HOP = 64
OUT = f'{ROOT}/local/aio/regrid'


def load(paths):
    cmd = ['ffmpeg', '-v', 'quiet'] + sum((['-i', p] for p in paths), [])
    if len(paths) > 1: cmd += ['-filter_complex', f'amix=inputs={len(paths)}:normalize=0']
    return np.frombuffer(subprocess.run(cmd + ['-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'], capture_output=True).stdout, dtype=np.float32)


def stems_of(s):
    return {k: (v if os.path.isabs(v) else f'{ROOT}/{v}') for k, v in s['audio']['stems'].items()}


class Onsets:
    def __init__(self, y):
        oe = librosa.onset.onset_strength(y=y, sr=SR, hop_length=HOP)
        self.oe = oe / (oe.mean() + 1e-9); self.t = librosa.times_like(oe, sr=SR, hop_length=HOP)

    def sharp(self, ts, w=0.012):
        ts = np.asarray(ts)
        if not len(ts): return float('nan')
        fr = max(1, int(round(w * SR / HOP))); idx = np.clip(np.searchsorted(self.t, ts), 0, len(self.oe) - 1)
        return float(np.mean([self.oe[max(0, i - fr):i + fr + 1].max() for i in idx]))

    def bias(self, ts, lim=0.045):
        offs = np.arange(-lim, lim + 1e-9, 0.0025); v = [self.sharp(np.asarray(ts) + o, 0.003) for o in offs]
        return float(offs[int(np.argmax(v))])


def quarter(bars, m=4):
    out = []
    for a, b in zip(bars, bars[1:]): out += [a + (b - a) * k / m for k in range(m)]
    return np.array(out)


def z(x):
    x = np.asarray(x, float); sd = x.std()
    return (x - x.mean()) / sd if sd > 1e-9 else x * 0


def measure(sid, chunk_bars=8, switch=8.0):
    s = json.load(open(f'{ROOT}/songs/{sid}.json'))
    A = json.load(open(f'{ROOT}/local/aio/out/{sid}.json'))
    m = 3 if s.get('time') == '3/4' else 4
    st = stems_of(s)
    drums = load([st['drums']]) if 'drums' in st else None
    harm = load([v for k, v in st.items() if k not in ('drums', 'vocals')] or list(st.values()))
    full = load(list(st.values()))
    dur = len(full) / SR
    on = Onsets(drums if drums is not None and np.abs(drums).max() > 1e-3 else full)
    raw = np.array(A['beats'], float)
    pos0 = np.array(A.get('beat_positions') or [0] * len(raw))
    # All-In-One switches tempo octave inside a song — Less Than Love's intro comes out at 67 bpm and the rest
    # at 140. A bar is a bar all the way through, so stretches at double (or half) the song's main beat are
    # brought back to it: a midpoint added to each slow beat, every other beat of a fast run dropped.
    ref = float(np.median(np.diff(raw)))
    hist = np.histogram(np.diff(raw), bins=np.arange(0.15, 2.5, 0.02))
    ref = float(hist[1][np.argmax(hist[0])] + 0.01)                  # the most common beat, not the median
    nb, npos = [raw[0]], [pos0[0]]
    for j in range(1, len(raw)):
        d = raw[j] - raw[j - 1]
        if 1.7 < d / ref < 2.4: nb.append(raw[j - 1] + d / 2); npos.append(0)
        nb.append(raw[j]); npos.append(pos0[j])
    raw, pos0 = np.array(nb), np.array(npos)
    keep_b = np.ones(len(raw), bool); j = 1
    while j < len(raw) - 1:
        if raw[j] - raw[j - 1] < 0.6 * ref and raw[j + 1] - raw[j] < 0.6 * ref: keep_b[j] = False; j += 2
        else: j += 1
    raw, pos0 = raw[keep_b], pos0[keep_b]
    bias = on.bias(raw)
    beats = raw + bias
    N = len(beats); bp = float(np.median(np.diff(beats)))
    # --- per-beat evidence
    C = librosa.feature.chroma_stft(y=harm, sr=SR, hop_length=256); ct = librosa.frames_to_time(np.arange(C.shape[1]), sr=SR, hop_length=256)
    cs = np.concatenate([np.zeros((12, 1)), np.cumsum(C, 1)], 1)
    def cv(t0, t1):
        i0, i1 = np.searchsorted(ct, t0), np.searchsorted(ct, t1)
        if i1 <= i0: return np.zeros(12)
        v = (cs[:, i1] - cs[:, i0]) / (i1 - i0); return v / (np.linalg.norm(v) + 1e-9)
    H = np.array([1 - float(cv(t - bp, t) @ cv(t, t + bp)) for t in beats])
    if drums is not None:
        S = np.abs(librosa.stft(drums, n_fft=1024, hop_length=256)); f = librosa.fft_frequencies(sr=SR, n_fft=1024)
        dt = librosa.frames_to_time(np.arange(S.shape[1]), sr=SR, hop_length=256)
        low = S[(f >= 40) & (f <= 120)].sum(0); allb = S[(f >= 40) & (f <= 5000)].sum(0) + 1e-9
        K = []
        for t in beats:
            i0, i1 = np.searchsorted(dt, t - 0.01), np.searchsorted(dt, t + 0.08)
            K.append(low[i0:i1].sum() / allb[i0:i1].sum() if i1 > i0 else 0)
        K = np.array(K)
    else: K = np.zeros(N)
    W = np.zeros(N)
    ap = aligned_path(sid)
    if os.path.exists(ap):
        for l in json.load(open(ap))['lines']:
            if not l.get('heard') or l.get('guessed') or l.get('t') is None: continue
            j = int(np.searchsorted(beats, l['t'] + 0.5 * bp))      # the beat at or just after the line's start
            if 0 <= j < N and beats[j] - l['t'] < 1.25 * bp: W[j] += 1
    D = (pos0 == 1).astype(float)
    # All-In-One's downbeat is the main evidence: where the three referees settled a disagreement between it and
    # the old grid (local/aio/verdict.json) it was right 22 times out of 24. The referees break ties and catch a
    # stretch where it loses the bar.
    ev = 3.0 * D + 0.5 * (z(H) + z(K)) + (0.5 * W / max(1.0, W.max()) if W.any() else 0)
    # per-referee view over the whole song, in beats after All-In-One's own 1 (for the report)
    aone = int(np.argmax([D[p::m].sum() for p in range(m)])) if D.any() else 0
    ref = {name: [round(float(np.mean(x[(aone + p) % m::m])), 3) for p in range(m)]
           for name, x in (('chord', z(H)), ('kick', z(K)), ('words', W), ('aio', D))}
    # --- Viterbi over stretches: which beat position is 1
    L = chunk_bars * m; nch = int(np.ceil(N / L))
    score = np.zeros((nch, m))
    for c in range(nch):
        for p in range(m):
            idx = [j for j in range(c * L, min(N, (c + 1) * L)) if j % m == p]
            score[c, p] = ev[idx].sum() / max(1, len(idx)) * chunk_bars if idx else 0
    V = score[0].copy(); back = np.zeros((nch, m), int)
    for c in range(1, nch):
        nv = np.zeros(m)
        for p in range(m):
            cand = [V[q] - (0 if q == p else switch) for q in range(m)]
            back[c, p] = int(np.argmax(cand)); nv[p] = max(cand) + score[c, p]
        V = nv
    path = [int(np.argmax(V))]
    for c in range(nch - 1, 0, -1): path.append(back[c, path[-1]])
    path = path[::-1]
    vd = {v['id']: v for v in json.load(open(f'{ROOT}/local/aio/verdict.json'))} if os.path.exists(f'{ROOT}/local/aio/verdict.json') else {}
    if vd.get(sid, {}).get('verdict') == 'ours':
        old = np.array(s['audio']['barTimes'], float)
        near = [int(np.argmin(np.abs(beats - b))) for b in old if np.min(np.abs(beats - b)) < 0.3 * bp]
        if near and abs(np.median(np.diff(old)) / bp - m) < 0.5:     # only when the old bars were whole bars
            p0 = int(np.bincount(np.array(near) % m, minlength=m).argmax()); path = [p0] * nch
    # --- bar lines
    bars = []
    for c, p in enumerate(path):
        for j in range(c * L, min(N, (c + 1) * L)):
            if j % m == p: bars.append(j)
    # a switch can leave two bar lines a beat apart; keep bars at least 2 beats long
    keep = [bars[0]]
    for j in bars[1:]:
        if j - keep[-1] >= 2: keep.append(j)
    bt = list(beats[keep])
    bar = float(np.median(np.diff(bt)))
    # All-In-One stops placing beats where the pulse thins out — a long fade, a free-time ending, a sparse intro —
    # but the old grid (tracked from the drums) often carries on, and the chart has bars there. Carry the bars on
    # at the local bar length as far as the old grid went (and always far enough to close the last bar).
    old_bt = np.array(s['audio']['barTimes'], float)
    last = float(np.median(np.diff(bt[-5:]))) if len(bt) > 5 else bar
    end = max(float(old_bt[-1]), bt[-1] + last)
    while bt[-1] + last <= end + 0.3 * last and bt[-1] + 0.9 * last < dur: bt.append(min(dur - 0.05, bt[-1] + last))
    first = float(np.median(np.diff(bt[:5]))) if len(bt) > 5 else bar
    pre = []; t = bt[0] - first
    from sd_common import first_sound
    fs = first_sound(full.astype(np.float64), sr=SR) or 0.0
    # never carry a bar back into the silence before the music: a count-in would land on nothing
    while t > first * 0.06 and t + first > fs + 0.25 * first and (len(pre) < 4 or t >= float(old_bt[0]) - 0.3 * first):
        pre.append(t); t -= first
    bt = sorted(pre) + bt
    bt = [round(float(x), 3) for x in bt]
    # --- compare with the grid in the song now
    old = np.array(s['audio']['barTimes'], float); new = np.array(bt)
    lo, hi = max(old[0], new[0]), min(old[-1], new[-1])
    qo = quarter(old, m); qo = qo[(qo >= lo) & (qo < hi)]; qn = quarter(new, m); qn = qn[(qn >= lo) & (qn < hi)]
    stretches = []
    for k in range(0, len(new) - 8, 8):
        a0, a1 = new[k], new[k + 8]
        so, sn = on.sharp(qo[(qo >= a0) & (qo < a1)]), on.sharp(qn[(qn >= a0) & (qn < a1)])
        stretches.append((k, round(float(a0), 1), round(so, 2), round(sn, 2)))
    # beat-1 agreement with the old grid (in beats: 0 = same bar lines)
    shifts = []
    for b in old[2:-2]:
        j = int(np.argmin(np.abs(beats - b)))
        if abs(beats[j] - b) < 0.35 * bp:
            k = np.searchsorted(np.array(keep), j)
            if 0 < k < len(keep): shifts.append((j - keep[k - 1]) % m)
    sh = np.bincount(shifts, minlength=m) / max(1, len(shifts)) if shifts else np.zeros(m)
    res = dict(id=sid, title=s['title'], meter=m, bias_ms=round(bias * 1000, 1), phases=[int(p) for p in path],
               switches=int(sum(1 for a, b in zip(path, path[1:]) if a != b)),
               old=dict(bars=len(old) - 1, sharp=on.sharp(qo), bpm=round(60 * m / float(np.median(np.diff(old))), 1)),
               new=dict(bars=len(new) - 1, sharp=on.sharp(qn), bpm=round(60 * m / bar, 1)),
               same_one=float(sh[0]), old_one_is_new_beat=[round(float(x), 2) for x in sh],
               stretches=stretches, barTimes=bt, dur=dur, referees=ref, aio_one=aone)
    return s, res


def main():
    args = sys.argv[1:]
    write, force = '--write' in args, '--force' in args
    ids = [a for a in args if not a.startswith('--')] or sorted(os.path.basename(p)[:-5] for p in glob.glob(f'{ROOT}/local/aio/out/*.json'))
    os.makedirs(OUT, exist_ok=True)
    for sid in ids:
        if not os.path.exists(f'{ROOT}/local/aio/out/{sid}.json'): print(f'{sid}: no All-In-One analysis'); continue
        s, r = measure(sid)
        json.dump(r, open(f'{OUT}/{sid}.json', 'w'), default=float)
        o, n = r['old'], r['new']
        blunt_old = sum(1 for _, _, so, sn in r['stretches'] if so < 0.75 * sn)
        blunt_new = sum(1 for _, _, so, sn in r['stretches'] if sn < 0.75 * so)
        better = n['sharp'] >= 0.97 * o['sharp'] and blunt_new <= 1
        print(f"{r['title'][:30]:30} sharp {o['sharp']:5.2f} -> {n['sharp']:5.2f}   bars {o['bars']:3d} -> {n['bars']:3d}   "
              f"bpm {o['bpm']:5.1f} -> {n['bpm']:5.1f}   same beat 1 {r['same_one']:4.0%}   switches {r['switches']}   "
              f"stretches old-blunt {blunt_old} new-blunt {blunt_new}   bias {r['bias_ms']:+.0f}ms   {'OK' if better else 'KEEP OLD'}", flush=True)
        if write and (better or force):
            s['audio']['barTimes'] = r['barTimes']
            s['audio']['grid'] = dict(source='all-in-one+referees', on='2026-09-27', bias_ms=r['bias_ms'])
            s['bpm'] = max(40, min(220, round(n['bpm'])))
            json.dump(s, open(f'{ROOT}/songs/{sid}.json', 'w'), indent=1)


if __name__ == '__main__':
    main()
