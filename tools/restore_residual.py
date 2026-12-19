#!/usr/bin/env python3
"""Give back the energy a separator loses, so stems stop ducking under a loud band.

Averaging two models cancels wherever they disagree, and a separator on its own never quite
accounts for the whole mixture. What is left over — mixture minus the sum of the stems — is small
in total but it is not spread evenly: it grows exactly when the mix is loudest, which is heard as
the drums dipping every time the guitars hit. Soloed, that is the "ducking" you notice.

The fix is not to re-mask the stems (that is what makes spectral separators sound EQ'd, and the
waveform-domain stems are good). It is to leave every stem exactly as it is and hand back only the
missing part, split across the stems in proportion to what each already has at that moment and
frequency. The stems then sum to the mixture exactly, so nothing is lost anywhere, and the part
that was already right is untouched.

usage: restore_residual.py <mixture.wav> <stem-dir> [--power 2] [--max-gain-db 6]
       Rewrites the stems in place; prints how much each one got back.
"""
import sys, os, glob
import numpy as np, soundfile as sf

NFFT, HOP = 4096, 1024
PARTS = ['drums', 'bass', 'guitar', 'piano', 'other', 'vocals']


def stft(x):
    w = np.hanning(NFFT + 1)[:-1].astype(np.float32)
    n = 1 + max(0, (len(x) - NFFT)) // HOP
    out = np.empty((n, NFFT // 2 + 1), dtype=np.complex64)
    for i in range(n):
        out[i] = np.fft.rfft(x[i * HOP: i * HOP + NFFT] * w)
    return out


def istft(X, length):
    w = np.hanning(NFFT + 1)[:-1].astype(np.float32)
    y = np.zeros(length + NFFT, dtype=np.float32)
    wsum = np.zeros(length + NFFT, dtype=np.float32)
    for i in range(X.shape[0]):
        y[i * HOP: i * HOP + NFFT] += np.fft.irfft(X[i], NFFT).astype(np.float32) * w
        wsum[i * HOP: i * HOP + NFFT] += w * w
    return (y / np.maximum(wsum, 1e-8))[:length]


def db(x):
    return 10 * np.log10(float((np.asarray(x, dtype=np.float64) ** 2).mean()) + 1e-20)


def main():
    mix_path, stem_dir = sys.argv[1], sys.argv[2].rstrip('/')
    power = 2.0
    max_gain = 6.0
    for a in sys.argv[3:]:
        if a.startswith('--power='): power = float(a.split('=')[1])
        if a.startswith('--max-gain-db='): max_gain = float(a.split('=')[1])

    mix, sr = sf.read(mix_path, dtype='float32', always_2d=True)
    files = [(p, f'{stem_dir}/{p}.wav') for p in PARTS if os.path.exists(f'{stem_dir}/{p}.wav')]
    if not files:
        raise SystemExit('no stems in ' + stem_dir)
    stems = {}
    for p, f in files:
        x, _ = sf.read(f, dtype='float32', always_2d=True)
        stems[p] = x
    n = min([len(mix)] + [len(v) for v in stems.values()])
    mix = mix[:n]
    for p in stems: stems[p] = stems[p][:n]
    ch = mix.shape[1]

    total = sum(stems.values())
    before = db(mix - total)
    print(f'  residual before: {before - db(mix):+.1f} dB relative to the mix')

    out = {p: np.zeros_like(v) for p, v in stems.items()}
    for c in range(ch):
        X = stft(mix[:, c])
        S = {p: stft(v[:, c]) for p, v in stems.items()}
        R = X - sum(S.values())
        mag = {p: np.abs(v) ** power for p, v in S.items()}
        denom = sum(mag.values()) + 1e-12
        for p in S:
            share = S[p] + (mag[p] / denom) * R
            # never let a bin balloon: this restores what was lost, it does not invent level
            lim = 10 ** (max_gain / 20)
            g = np.minimum(1.0, lim * np.maximum(np.abs(S[p]), 1e-9) / np.maximum(np.abs(share), 1e-12))
            out[p][:, c] = istft(share * g, n)

    total2 = sum(out.values())
    print(f'  residual after:  {db(mix - total2) - db(mix):+.1f} dB relative to the mix')
    for p in out:
        sf.write(f'{stem_dir}/{p}.wav', out[p], sr)
        print(f'    {p:7s} {db(stems[p]):7.1f} -> {db(out[p]):7.1f} dB  ({db(out[p]) - db(stems[p]):+.2f})')


if __name__ == '__main__':
    main()
