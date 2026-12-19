"""Bar lines against the drums, stretch by stretch. For each 8-bar stretch of our grid: how sharply the drum
onsets pile up on our beats, versus on All-In-One's beats (after removing All-In-One's constant lead, which is
measured per song). sharp = mean onset strength within 12 ms of the grid's beats / mean onset strength overall.
A stretch where ours is much blunter than theirs is a stretch where our bar lines are off."""
import sys, os, json, glob, numpy as np, librosa
R = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..')); SR = 22050; HOP = 128
def quarter(bars):
    out = []
    for a, b in zip(bars, bars[1:]): out += [a + (b - a) * k / 4 for k in range(4)]
    return np.array(out)
def load(sid):
    y, _ = librosa.load(f'{R}/local/audio/{sid}/drums.mp3', sr=SR, mono=True)
    oe = librosa.onset.onset_strength(y=y, sr=SR, hop_length=HOP); return oe / (oe.mean() + 1e-9), librosa.times_like(oe, sr=SR, hop_length=HOP)
def sharp(oe, ot, ts, w=0.012):
    if len(ts) == 0: return np.nan
    fr = int(round(w * SR / HOP)); idx = np.clip(np.searchsorted(ot, ts), 0, len(oe) - 1)
    return float(np.mean([oe[max(0, i - fr):i + fr + 1].max() for i in idx]))
def bias(oe, ot, ts):
    offs = np.arange(-0.08, 0.081, 0.005); v = [sharp(oe, ot, ts + o, 0.004) for o in offs]; return float(offs[int(np.argmax(v))])
def song(p):
    aid = os.path.basename(p)[:-5]; s = json.load(open(f'{R}/songs/{aid}.json')); A = json.load(open(p))
    if not os.path.exists(f'{R}/local/audio/{s["id"]}/drums.mp3'): return None
    oe, ot = load(s['id']); ours = np.array(s['audio']['barTimes']); ab = np.array(A['beats'])
    ab = ab + bias(oe, ot, ab)                       # All-In-One's constant lead removed
    qo = quarter(ours); ob = bias(oe, ot, qo)
    rows = []
    for k in range(0, len(ours) - 1, 8):
        a0, a1 = ours[k], ours[min(k + 8, len(ours) - 1)]
        mo = qo[(qo >= a0) & (qo < a1)]; ma = ab[(ab >= a0) & (ab < a1)]
        if len(mo) < 8 or len(ma) < 8: continue
        rows.append(dict(bar=k, t=round(float(a0), 1), ours=sharp(oe, ot, mo), aio=sharp(oe, ot, ma)))
    return dict(id=aid, title=s['title'], our_bias_ms=round(ob * 1000), rows=rows,
                ours=sharp(oe, ot, qo[(qo > ab[0]) & (qo < ab[-1])]), aio=sharp(oe, ot, ab[(ab > ours[0]) & (ab < ours[-1])]))
if __name__ == '__main__':
    out = {}
    for p in sorted(glob.glob(f'{R}/local/aio/out/*.json')):
        r = song(p)
        if not r: continue
        out[r['id']] = r
        bad = [x for x in r['rows'] if x['ours'] < 0.75 * x['aio']]
        print(f"{r['title'][:28]:28} sharp ours {r['ours']:.2f} aio {r['aio']:.2f}  our bias {r['our_bias_ms']:+d}ms  "
              f"blunt stretches {len(bad)}/{len(r['rows'])} {' '.join(str(x['bar']) for x in bad[:8])}", flush=True)
    json.dump(out, open(f'{R}/local/aio/lineup.json', 'w'))
