#!/usr/bin/env python3
"""Even out how loud the songs play.

Each song's backing — the stems mixed at the song's own levels (vocals and guitar out, as shipped) —
is rendered with ffmpeg and measured (EBU R128 integrated loudness, true peak). The app turns the
whole backing up or down by `audio.level.db` so every song lands on the same loudness; your stem
faders and the StageDrums fader still work on top of it.

  tools/level_songs.py                 measure and print
  tools/level_songs.py --write         also store audio.level in each song (and bump rev)
  tools/level_songs.py --only <id>...  just these songs
Target: -18 LUFS, the middle of the library as it was, so a typical song plays as loud as before and
the quiet ones come up. The gain is held to -12..+10 dB. A boosted quiet song can peak over full scale
for an instant; the backing bus has a limiter (-1 dBFS, no look-ahead) that catches those — at -18 the
worst case (Love Vigilantes) is under 2% of the song with more than 1 dB taken off a peak.
Measurements are cached in local/levels.json keyed on the stems' mtimes and the mix.
"""
import os, sys, json, glob, re, subprocess, argparse
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, 'local', 'levels.json')
TARGET = -18.0
GAIN_MIN, GAIN_MAX = -12.0, 10.0
GUITAR = {'guitar', 'rhythm', 'lead', 'acoustic'}

def default(k): return 0 if (k == 'vocals' or k in GUITAR) else 1

def backing(a):
    st = a.get('stems') or ({'mix': a['file']} if a.get('file') else {})
    mix, mute = a.get('mix') or {}, a.get('mute') or {}
    out = []
    for k, p in st.items():
        g = 0 if mute.get(k) else mix.get(k, default(k))
        if g and g > 0: out.append((k, os.path.join(ROOT, p), float(g)))
    return out

def measure(parts):
    args = ['ffmpeg', '-hide_banner', '-nostats']
    for _, p, _ in parts: args += ['-i', p]
    chains = ''.join(f'[{i}:a]aresample=44100,aformat=channel_layouts=stereo,volume={g}[s{i}];' for i, (_, _, g) in enumerate(parts))
    ins = ''.join(f'[s{i}]' for i in range(len(parts)))
    fg = chains + f'{ins}amix=inputs={len(parts)}:normalize=0:duration=longest,ebur128=peak=true:framelog=verbose[o]'
    args += ['-filter_complex', fg, '-map', '[o]', '-f', 'null', '-']
    r = subprocess.run(args, capture_output=True, text=True)
    if r.returncode: raise RuntimeError(r.stderr[-800:])
    tail = r.stderr[r.stderr.rfind('Summary:'):]
    I = float(re.search(r'I:\s+(-?[\d.]+|-inf) LUFS', tail).group(1))
    LRA = float(re.search(r'LRA:\s+(-?[\d.]+) LU', tail).group(1))
    pk = float(re.search(r'Peak:\s+(-?[\d.]+|-inf) dBFS', tail).group(1))
    return {'lufs': I, 'lra': LRA, 'peak': pk}

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--write', action='store_true')
    ap.add_argument('--only', nargs='*')
    ap.add_argument('--target', type=float, default=None, help='LUFS to level to (default: see TARGET)')
    ap.add_argument('--jobs', type=int, default=3)
    o = ap.parse_args()
    cache = json.load(open(CACHE)) if os.path.exists(CACHE) else {}
    songs = []
    for f in sorted(glob.glob(os.path.join(ROOT, 'songs', '*.json'))):
        if f.endswith('index.json'): continue
        s = json.load(open(f)); s = s[0] if isinstance(s, list) else s
        a = s.get('audio')
        if not a: continue
        if o.only and s['id'] not in o.only and os.path.basename(f)[:-5] not in o.only: continue
        parts = backing(a)
        if not parts or not all(os.path.exists(p) for _, p, _ in parts): print('skip (stems missing)', s['id']); continue
        key = json.dumps([(k, g, int(os.path.getmtime(p))) for k, p, g in parts])
        songs.append((f, s, parts, key))
    todo = [x for x in songs if (cache.get(x[1]['id']) or {}).get('key') != x[3]]
    def run(x):
        f, s, parts, key = x
        m = measure(parts); m['key'] = key; m['stems'] = [k for k, _, _ in parts]
        print(f"  measured {s['id']}: {m['lufs']} LUFS, peak {m['peak']}", flush=True)
        return s['id'], m
    with ThreadPoolExecutor(o.jobs) as ex:
        for sid, m in ex.map(run, todo):
            cache[sid] = m
            os.makedirs(os.path.dirname(CACHE), exist_ok=True)
            json.dump(cache, open(CACHE, 'w'), indent=1)
    target = TARGET if o.target is None else o.target
    for f, s, parts, key in songs:
        m = cache[s['id']]
        db = round(max(GAIN_MIN, min(GAIN_MAX, target - m['lufs'])), 1)
        print(f"{m['lufs']:7.1f} LUFS  peak {m['peak']:5.1f}  ->  {db:+5.1f} dB   {s['id']}")
        if not o.write: continue
        lvl = {'db': db, 'lufs': m['lufs'], 'peak': m['peak'], 'target': target}
        if s['audio'].get('level') == lvl: continue
        s['audio']['level'] = lvl
        raw = open(f).read(); data = json.loads(raw)
        if isinstance(data, list): data[0] = s
        else: data = s
        open(f, 'w').write(json.dumps(data, indent=1, ensure_ascii=False) + ('\n' if raw.endswith('\n') else ''))
    if o.write: print('written; now run tools/build_index.py')
    if False: print(json.dumps({s['id']: {k: cache[s['id']][k] for k in ('lufs', 'lra', 'peak')} for _, s, _, _ in songs}))

if __name__ == '__main__':
    main()
