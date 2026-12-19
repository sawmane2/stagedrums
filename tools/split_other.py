#!/usr/bin/env python3
"""Split a high-quality "other" stem into guitar / piano / rest.

The 6-source Demucs model is the only one that separates guitar and piano, but it is not fine-tuned and
its stems carry more artifacts than htdemucs_ft's. So take the *good* model's `other` stem and divide it
using only the *ratios* the 6-source model implies, bin by bin (a Wiener-style split). The three outputs
sum back to the good stem exactly, so nothing is invented and nothing is lost.

usage: split_other.py <good_other.wav> <6s_dir> <out_dir>
"""
import sys, os, numpy as np, soundfile as sf

def stft(x, n=4096, hop=1024):
    w = np.hanning(n).astype('float32')
    L = 1 + (len(x) - n) // hop
    out = np.empty((n // 2 + 1, L), dtype='complex64')
    for i in range(L): out[:, i] = np.fft.rfft(x[i * hop:i * hop + n] * w)
    return out

def mag(path, ch, n=4096, hop=1024):
    x, sr = sf.read(path, dtype='float32')
    if x.ndim == 1: x = np.stack([x, x], 1)
    return np.abs(stft(np.ascontiguousarray(x[:, ch]), n, hop)), sr

def main():
    good, dir6, out = sys.argv[1], sys.argv[2], sys.argv[3]
    os.makedirs(out, exist_ok=True)
    parts = [p for p in ('guitar', 'piano', 'other') if os.path.exists(f'{dir6}/{p}.wav')]
    x, sr = sf.read(good, dtype='float32')
    if x.ndim == 1: x = np.stack([x, x], 1)
    n, hop = 4096, 1024
    res = {p: np.zeros_like(x) for p in parts}
    # Work through the song in blocks of frames: a 15-minute track held whole (spectra of the source and of
    # three parts, twice) ran past 6 GB and was killed (Voodoo Chile, Nov 2026). The overlap-add is the same
    # frame by frame, so the result is identical to doing it in one piece.
    w = np.hanning(n).astype('float32')
    L6 = min(sf.info(f'{dir6}/{p}.wav').frames for p in parts)
    T = 1 + (min(len(x), L6) - n) // hop
    BLOCK = 4000                                        # frames, about 93 s
    norm = np.zeros(len(x), dtype='float32')
    for i in range(T): norm[i * hop:i * hop + n] += w * w
    for f0 in range(0, T, BLOCK):
        f1 = min(T, f0 + BLOCK); s0 = f0 * hop; ns = (f1 - f0 - 1) * hop + n
        six = {}
        for p in parts:
            z, _ = sf.read(f'{dir6}/{p}.wav', start=s0, frames=ns, dtype='float32')
            six[p] = np.stack([z, z], 1) if z.ndim == 1 else z
        for ch in range(2):
            X = stft(np.ascontiguousarray(x[s0:s0 + ns, ch]), n, hop)
            M = {p: np.abs(stft(np.ascontiguousarray(six[p][:, ch]), n, hop)) for p in parts}
            tot = sum(M[p] for p in parts) + 1e-8
            for p in parts:
                Y = X * (M[p] / tot).astype('float32')
                y = res[p][:, ch]
                for i in range(f1 - f0):
                    y[s0 + i * hop:s0 + i * hop + n] += np.fft.irfft(Y[:, i]).astype('float32') * w
    for p in parts:
        res[p] /= np.maximum(norm, 1e-6)[:, None]
    for p in parts:
        sf.write(f'{out}/{p}.wav', res[p], sr)
    s = sum(res[p] for p in parts)
    err = 20 * np.log10(np.sqrt(((s - x[:len(s)]) ** 2).mean()) / (np.sqrt((x ** 2).mean()) + 1e-12) + 1e-12)
    print('wrote', parts, 'to', out, '| reconstruction error %.1f dB below the source' % -err)

if __name__ == '__main__':
    main()
