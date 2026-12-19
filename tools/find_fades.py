#!/usr/bin/env python3
"""StageDrums: separate a recorded fade-out from the instrumental it is fading.

Half the outros in this library are studio fades. Holding one to loop it means looping the fade: each
pass is quieter than the last and then snaps back to full at the loop point, which kills the momentum
that made you want to loop it. The fix is to stop calling the fade part of the section. It is directly
measurable — a fade is a long monotonic fall to silence in the full mix, nothing like the level of a
band playing — so the bar it starts on can be found and the section cut there.

What comes out: the full-level bars keep the section's name and are the loopable part; the fading bars
become their own section, marked `fade`, which is the ending rather than something you would hold.

usage: find_fades.py [song-id ...] [--write] [--min-bars N] [--drop DB] [--debug]
"""
import sys, os, json, glob, subprocess
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from chart_ops import normalize_sheet_bars

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SR = 11025
SILENT = -45.0          # below this a bar has no music in it at all

def mix_levels(stems, bt):
    """
    Per-bar RMS of the summed stems, in dB relative to the loudest bar.

    All of them, or none. Measuring a level from whatever stems happen to be on this machine is how a
    previous pass decided White Horse started 47 seconds in: with only the vocal present, every bar the
    singer is not in reads as silence. A partial set is refused rather than guessed from.
    """
    ins = []
    for rel in stems.values():
        p = os.path.join(ROOT, rel)
        if not os.path.exists(p): return 'incomplete'
        ins += ['-i', p]
    if not ins: return None
    n = len(ins) // 2
    cmd = ['ffmpeg', '-v', 'quiet'] + ins
    if n > 1: cmd += ['-filter_complex', f'amix=inputs={n}:normalize=0']
    cmd += ['-ac', '1', '-ar', str(SR), '-f', 'f32le', '-']
    r = subprocess.run(cmd, capture_output=True)
    x = np.frombuffer(r.stdout, dtype=np.float32).astype(np.float64)
    if x.size < SR: return None
    lev = []
    for i in range(len(bt) - 1):
        seg = x[int(bt[i] * SR):int(bt[i + 1] * SR)]
        lev.append(np.sqrt((seg ** 2).mean()) if seg.size else 0.0)
    lev = 20 * np.log10(np.maximum(np.array(lev), 1e-9))
    return lev - lev.max()

def smooth(v, w=3):
    out = v.copy()
    for i in range(len(v)):
        a, b = max(0, i - w // 2), min(len(v), i + w // 2 + 1)
        out[i] = np.median(v[a:b])
    return out

def verdict(lev, a, b, min_loop, drop):
    """
    What is happening at the end of bars [a,b)? One of:

      ('split', bar)  a band playing, then a fade — cut the section there
      ('all-fade', a) it is falling from the section's very first bar: the section *is* the fade
      ('stops', bar)  the level falls off a cliff while the band is still up: the recording ends here
      None            nothing worth saying

    A studio fade is close to a straight line in dB, and what comes before it is a band holding a
    level. Finding the join between those two is the whole job; see the comment on the search below for
    the three cheaper answers that were tried and how each one failed.

    The fit stops at the first inaudible bar: digital silence is not a point on a line, and one bar of
    it bends the fit through the floor. Those bars still belong to the fade section, they just do not
    get a vote in where it starts.
    """
    seg = smooth(lev[a:b])
    n = len(seg)
    if n < 4: return None
    top = float(seg.max())
    # A cliff *while the band is still up* is the recording ending, not fading — and the bars after it
    # are chart with no song under them, which is a decision rather than something to cut here. The
    # same test without the "still up" part fired on the last bar of every fade, where the fade has
    # already reached silence.
    for i in range(1, n):
        if seg[i - 1] >= top - 6 and seg[i - 1] - seg[i] > 20 and float(seg[i:].max()) < seg[i - 1] - 15:
            return ('stops', a + i)
    audible = n
    for i in range(n):
        if seg[i] < -50: audible = i; break
    # Where does the fade start? Model the section as two pieces — a band holding a level, then a
    # straight fall — and put the join wherever that story costs least to tell. Cheaper answers were
    # tried and each was wrong in its own direction: the last bar near the section's loudest split a
    # section that was already fading by bar 2; walking back while the level rises ran through the
    # 1-2 dB any band varies by and swallowed whole sections; the earliest passable straight line
    # called all 18 bars of Black Magic Woman's coda a fade, because flat-then-falling still fits one
    # line passably; and the *best* straight line picks the most linear tail, which is four bars into
    # the fade, not its start. Only asking both halves to be right at once puts the join in the
    # right place.
    best, cands = None, []
    for i in range(0, audible - 2):
        y = seg[i:audible]; x = np.arange(len(y))
        if len(y) < 3: break
        k, c = np.polyfit(x, y, 1)
        if k > -1.2: continue                                    # not falling fast enough to be a fade
        if float(seg[i]) - float(seg[-1]) < drop: continue
        tail = float(((y - (k * x + c)) ** 2).sum())
        head = float(((seg[:i] - seg[:i].mean()) ** 2).sum()) if i else 0.0
        cost = (head + tail) / max(1, audible)
        cands.append((i, cost))
    if cands:
        # Between two nearly-as-good joins, take the earlier one. A bar left in by mistake is a bar the
        # loop dips on, which is the whole complaint; a bar taken out by mistake just makes the loop
        # shorter, and a shorter loop is fine — you can go round it twice.
        floor = min(c for _, c in cands)
        best = min(i for i, c in cands if c <= floor * 1.15 + 1e-9)
    if best is None: return None
    if n - best < 3: return None
    return ('all-fade', a) if best < min_loop else ('split', a + best)

def main():
    args = sys.argv[1:]
    write = '--write' in args
    min_bars = int(args[args.index('--min-bars') + 1]) if '--min-bars' in args else 4
    drop = float(args[args.index('--drop') + 1]) if '--drop' in args else 12.0
    ids = [a for a in args if not a.startswith('--') and not a.replace('.', '').isdigit()]
    if not ids:
        ids = [os.path.basename(p)[:-5] for p in sorted(glob.glob(f'{ROOT}/songs/*.json'))
               if os.path.basename(p) != 'index.json']
    debug = '--debug' in args
    changed, skipped, debug_rows = [], [], []
    for sid in ids:
        p = f'{ROOT}/songs/{sid}.json'
        if not os.path.exists(p): continue
        s = json.load(open(p)); s = s[0] if isinstance(s, list) else s
        a = s.get('audio') or {}
        bt, stems = a.get('barTimes'), a.get('stems')
        if not bt or not stems: continue
        lev = mix_levels(stems, bt)
        if isinstance(lev, str):
            here = sum(1 for r in stems.values() if os.path.exists(os.path.join(ROOT, r)))
            skipped.append(f'{s["title"]}: only {here} of {len(stems)} stems on this machine')
            continue
        if lev is None: continue
        # sections, in bars
        off, secs = 0, []
        for sec in s['sections']:
            n = len(sec['bars']) * int(sec.get('repeat', 1) or 1)
            secs.append((sec, off, off + n)); off += n
        hits, notes = [], []
        for si, (sec, a0, a1) in enumerate(secs):
            a1 = min(a1, len(lev))
            if a1 - a0 < 4: continue
            if str(sec.get('lyrics') or '').strip(): continue          # sung: not the thing being looped
            if int(sec.get('repeat', 1) or 1) > 1:
                notes.append(f'{sec["name"]}: has repeat ×{sec["repeat"]}, left alone'); continue
            if int(np.sum(lev[a0:a1] < SILENT)) >= (a1 - a0) - 1:
                notes.append(f'{sec["name"]}: the recording is silent through all {a1-a0} bars'); continue
            got = verdict(lev, a0, a1, min_bars, drop)
            if not got: continue
            kind, mark = got
            if debug: debug_rows.append((s['title'], sec['name'], list(lev[a0:a1])))
            if kind == 'stops':
                notes.append(f'{sec["name"]}: the recording stops dead at bar {mark-a0+1} of {a1-a0} — '
                             f'the last {a1-mark} bars have no song under them'); continue
            if kind == 'all-fade':
                if sec.get('fade'): continue
                hits.append((si, sec, a0, a1, None)); continue
            dead = int(np.sum(lev[a0:mark] < SILENT))
            if dead: notes.append(f'{sec["name"]}: {dead} of the {mark-a0} loopable bars have no sound at all')
            hits.append((si, sec, a0, a1, mark))
        if not hits and not notes: continue
        print(f'{s["title"]}')
        for n in notes: print(f'    ! {n}')
        for si, sec, a0, a1, fstart in hits:
            if fstart is None:
                print(f'    {sec["name"]:22} {a1-a0:3} bars  ->  all fade, nothing to loop (marked, not split)')
            else:
                print(f'    {sec["name"]:22} {a1-a0:3} bars  ->  {fstart-a0:3} loopable + {a1-fstart:2} fading')
        if write and hits:
            for si, sec, a0, a1, fstart in sorted(hits, key=lambda h: -h[0]):
                if fstart is None:
                    sec['fade'] = True; sec['fill'] = False
                    continue
                keep = fstart - a0
                head = dict(sec); tail = dict(sec)
                head['bars'] = sec['bars'][:keep]
                normalize_sheet_bars(head)
                tail['bars'] = sec['bars'][keep:]
                tail['name'] = 'Fade out' if not sec['name'].lower().startswith('fade') else sec['name']
                tail['fade'] = True
                tail['fill'] = False
                for k in ('lyrics', 'sheet', 'sheetBars', 'sheetLead', 'lyricBars', 'synced', 'syncStale'):
                    tail.pop(k, None)
                s['sections'][si:si + 1] = [head, tail]
            s['rev'] = (s.get('rev') or 1) + 1
            json.dump(s, open(p, 'w'), indent=1)
            changed.append(s['title'])
    for line in skipped: print(f'  (skipped) {line}')
    if debug_rows:
        print('\n  per-bar level of the sections in question (dB below the song\'s loudest bar):')
        for title, name, vals in debug_rows:
            print(f'    {title} / {name}')
            print('      ' + ' '.join(f'{v:5.1f}' for v in vals))
    if write and changed:
        subprocess.run(['python3', f'{ROOT}/tools/build_index.py'])
        print(f'\nwritten: {len(changed)} songs split')
    elif not write:
        print('\nnothing written. --write cuts each section at the bar the fade starts.')

main()
