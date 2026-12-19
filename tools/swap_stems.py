#!/usr/bin/env python3
"""StageDrums: bring a song's re-separated stems (local/audio/<id>/v2/*.flac, from tools/mac/separate_v2.py) into
line with the stems it plays now, and make before/after clips.

The v2 stems are cut from the original recording, while the stems in use may have had silence trimmed from the
front, so the offset between them is measured (cross-correlating the sum of the current stems with the
original) and the v2 stems are cut to match sample for sample. They are then folded onto the song's current set
of stem names — a song that has one "guitar" stem gets guitar + piano + other in it — so every fader you have
set still means the same thing.

  prepare   write local/audio/<id>/v2/final/<stem>.mp3 and before/after clips in local/audio/<id>/v2/clips/
  apply     move the current stems to local/audio/<id>/v1/ and put the new ones in their place (reversible)
  revert    put v1 back

usage: swap_stems.py prepare|apply|revert <song-id> [--source MP3s/...] [--clip START SECONDS]
"""
import sys, os, json, subprocess, shutil
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SR = 44100
FOLD = {'piano': ['other', 'guitar'], 'other': ['guitar'], 'drums': ['other', 'guitar'], 'bass': ['other', 'guitar'],
        'guitar': ['other'], 'vocals': ['other']}


def dec(path, sr=SR, mono=False):
    cmd = ['ffmpeg', '-v', 'quiet', '-i', path, '-ar', str(sr), '-ac', '1' if mono else '2', '-f', 'f32le', '-']
    x = np.frombuffer(subprocess.run(cmd, capture_output=True).stdout, dtype=np.float32)
    return x if mono else x.reshape(-1, 2)


def song(sid):
    p = next((q for q in [f'{ROOT}/songs/{sid}.json'] if os.path.exists(q)), None)
    if not p:
        for q in os.listdir(f'{ROOT}/songs'):
            if q.endswith('.json') and q != 'index.json':
                s = json.load(open(f'{ROOT}/songs/{q}'))
                if s.get('id') == sid: return f'{ROOT}/songs/{q}', s
        raise SystemExit(f'no song {sid}')
    return p, json.load(open(p))


def source_of(sid):
    if '--source' in sys.argv:          # a better original handed over directly (a FLAC, say)
        b = sys.argv[sys.argv.index('--source') + 1]
        return b if os.path.isabs(b) else os.path.join(ROOT, b)
    for line in open(f'{ROOT}/local/separate-queue.txt'):
        if line.strip() and not line.startswith('#'):
            a, b = line.rstrip('\n').split('\t', 1)
            if a == sid: return b if os.path.isabs(b) else os.path.join(ROOT, b)
    return None


def offset(orig, cur, sr=4000):
    """Samples (at SR) the current stems are cut from the front of the original: cur[t] = orig[t + d]."""
    from scipy.signal import fftconvolve
    a = orig[:sr * 90]; b = cur[:sr * 60]
    a = a - a.mean(); b = b - b.mean()
    c = fftconvolve(a, b[::-1], mode='full')
    lag = int(np.argmax(c)) - (len(b) - 1)
    return int(round(lag * SR / sr)), float(c.max() / (np.linalg.norm(a[max(0, lag):max(0, lag) + len(b)]) * np.linalg.norm(b) + 1e-9))


def prepare(sid, clip=None):
    p, s = song(sid)
    st = s['audio']['stems']; d = f'{ROOT}/local/audio/{sid}'
    src = source_of(sid)
    cur = {k: dec(v if os.path.isabs(v) else f'{ROOT}/{v}') for k, v in st.items()}
    n = max(len(x) for x in cur.values())
    csum = sum(np.pad(x, ((0, n - len(x)), (0, 0))) for x in cur.values()).mean(1)
    orig = dec(src, 4000, mono=True)
    cur4 = dec_array_resample(csum, 4000)
    off, corr = offset(orig, cur4)
    print(f'{sid}: current stems start {off / SR:+.3f}s into the original (match {corr:.2f})')
    v2 = {k[:-5]: dec(f'{d}/v2/{k}') for k in os.listdir(f'{d}/v2') if k.endswith('.flac')}
    new = {k: np.zeros((n, 2), np.float32) for k in st}
    for part, x in v2.items():
        x = x[off:] if off >= 0 else np.pad(x, ((-off, 0), (0, 0)))
        x = x[:n] if len(x) >= n else np.pad(x, ((0, n - len(x)), (0, 0)))
        key = part if part in new else next((f for f in FOLD.get(part, []) if f in new), None)
        if key is None: key = sorted(new)[0]
        new[key] += x
        if key != part: print(f'   {part} folded into {key}')
    os.makedirs(f'{d}/v2/final', exist_ok=True)
    for k, x in new.items():
        subprocess.run(['ffmpeg', '-v', 'quiet', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', '-',
                        '-c:a', 'libmp3lame', '-q:a', '2', f'{d}/v2/final/{k}.mp3'], input=np.clip(x, -1, 1).tobytes(), check=True)
    # how much of the record each version accounts for: residual = original - sum of stems (lower is better)
    o44 = dec(src)
    o44 = o44[off:off + n] if off >= 0 else np.pad(o44, ((-off, 0), (0, 0)))[:n]
    m = min(len(o44), n)
    for name, stems in (('current', cur), ('new', new)):
        tot = sum(np.pad(x, ((0, n - len(x)), (0, 0)))[:m] for x in stems.values())
        r = o44[:m] - tot
        print(f'   {name}: stems sum to the record within {10 * np.log10((r ** 2).mean() / ((o44[:m] ** 2).mean() + 1e-12) + 1e-12):.1f} dB')
    if clip:
        a, L = clip
        os.makedirs(f'{d}/v2/clips', exist_ok=True)
        for k in st:
            for tag, x in (('before', cur[k]), ('after', new[k])):
                seg = x[int(a * SR):int((a + L) * SR)]
                subprocess.run(['ffmpeg', '-v', 'quiet', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', '-',
                                '-c:a', 'libmp3lame', '-q:a', '2', f'{d}/v2/clips/{k}-{tag}.mp3'], input=np.clip(seg, -1, 1).tobytes(), check=True)
        print(f'   clips in local/audio/{sid}/v2/clips/')


def dec_array_resample(x, sr):
    from scipy.signal import resample_poly
    from math import gcd
    g = gcd(SR, sr)
    return resample_poly(x, sr // g, SR // g).astype(np.float32)


def apply(sid):
    p, s = song(sid); d = f'{ROOT}/local/audio/{sid}'
    os.makedirs(f'{d}/v1', exist_ok=True)
    for k, v in s['audio']['stems'].items():
        path = v if os.path.isabs(v) else f'{ROOT}/{v}'
        new = f'{d}/v2/final/{k}.mp3'
        if not os.path.exists(new): raise SystemExit(f'missing {new}; run prepare first')
        if not os.path.exists(f'{d}/v1/{os.path.basename(path)}'): shutil.copy(path, f'{d}/v1/{os.path.basename(path)}')
        shutil.copy(new, path)
    a = s['audio']
    a['note'] = ('Re-separated with BS-RoFormer (drums+bass together) -> htdemucs_ft (drums vs bass), MelBand-RoFormer '
                 '(vocals), htdemucs_6s (guitar/piano/other), folded onto the stems this song already had. '
                 'Previous stems kept in local/audio/<id>/v1/.')
    a['separation'] = 'v2'
    if a.get('kit'): a['kitStale'] = True     # the kit pieces were split from the old drum stem
    s['rev'] = (s.get('rev') or 0) + 1
    json.dump(s, open(p, 'w'), indent=1)
    print(f'{sid}: new stems in place (old ones in local/audio/{sid}/v1/)')


def revert(sid):
    p, s = song(sid); d = f'{ROOT}/local/audio/{sid}'
    for k, v in s['audio']['stems'].items():
        path = v if os.path.isabs(v) else f'{ROOT}/{v}'
        old = f'{d}/v1/{os.path.basename(path)}'
        if os.path.exists(old): shutil.copy(old, path)
    s['audio'].pop('separation', None); s['rev'] = (s.get('rev') or 0) + 1
    json.dump(s, open(p, 'w'), indent=1); print(f'{sid}: previous stems restored')


if __name__ == '__main__':
    args = sys.argv[1:]
    cmd, sid = args[0], args[1]
    clip = None
    if '--clip' in args: i = args.index('--clip'); clip = (float(args[i + 1]), float(args[i + 2]))
    {'prepare': lambda: prepare(sid, clip), 'apply': lambda: apply(sid), 'revert': lambda: revert(sid)}[cmd]()
