#!/usr/bin/env python3
"""Does a new copy of a recording run at the same speed as the one a song was charted on?
Follows the onset envelope of the song's current stems (summed) through the new file, window by window, and fits
new_t = a * old_t + b. A slope of 1 means a plain offset (swap_stems.py handles that); anything else means the old
copy was sped up or slowed down (common with video rips) and the chart's times have to be mapped, not shifted.
usage: drift_check.py <song-id> <new-audio> [--json out]"""
import sys, os, json, subprocess
import numpy as np, librosa
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SR, H = 22050, 256


def dec(p):
    return np.frombuffer(subprocess.run(['ffmpeg', '-v', 'quiet', '-i', p, '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'],
                                        capture_output=True).stdout, dtype=np.float32)


def main():
    sid, newp = sys.argv[1], sys.argv[2]
    s = json.load(open(f'{ROOT}/songs/{sid}.json'))
    xs = [dec(p if os.path.isabs(p) else f'{ROOT}/{p}') for p in s['audio']['stems'].values()]
    n = min(len(x) for x in xs); old = sum(x[:n] for x in xs)
    new = dec(newp)
    eo = librosa.onset.onset_strength(y=old, sr=SR, hop_length=H); en = librosa.onset.onset_strength(y=new, sr=SR, hop_length=H)
    f = SR / H; dur = len(old) / SR
    # coarse offset over the first minute, then windows searched near the running estimate
    so = eo[int(5 * f):int(65 * f)]
    cc = np.correlate(en[:int(90 * f)] - en[:int(90 * f)].mean(), so - so.mean(), 'valid')
    off = np.argmax(cc) / f - 5
    pts = []
    for a in np.arange(5, dur - 12, 10.0):
        so = eo[int(a * f):int((a + 8) * f)]
        lo = max(0, int((a + off - 3) * f)); hi = int((a + off + 11) * f); seg = en[lo:hi]
        if len(seg) <= len(so): continue
        cc = np.correlate(seg - seg.mean(), so - so.mean(), 'valid'); l = np.argmax(cc)
        st = cc.max() / (np.linalg.norm(so - so.mean()) * np.linalg.norm(seg - seg.mean()) + 1e-9)
        t = (lo + l) / f
        if st > 0.35:
            pts.append((a, t, st)); off = t - a
    A = np.array([(p[0], p[1]) for p in pts])
    # robust line fit: drop windows more than 0.15 s off the first fit
    a1, b1 = np.polyfit(A[:, 0], A[:, 1], 1)
    keep = np.abs(A[:, 1] - (a1 * A[:, 0] + b1)) < 0.15
    a1, b1 = np.polyfit(A[keep, 0], A[keep, 1], 1)
    resid = A[keep, 1] - (a1 * A[keep, 0] + b1)
    print(f'{sid}: new_t = {a1:.6f} * old_t {b1:+.3f}  ({(a1 - 1) * 100:+.3f}% speed, {len(A[keep])}/{len(A)} windows, '
          f'residual {np.abs(resid).max() * 1000:.0f} ms max)')
    out = sys.argv[sys.argv.index('--json') + 1] if '--json' in sys.argv else None
    if out: json.dump(dict(a=a1, b=b1, windows=int(keep.sum()), resid_ms=float(np.abs(resid).max() * 1000)), open(out, 'w'))


if __name__ == '__main__':
    main()
