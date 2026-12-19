"""Score All-In-One against the library's checked charts.

Downbeats: F-measure at +-70 ms (the standard beat-tracking tolerance) between its downbeats and our bar
lines, over the span both cover; plus the bar-count ratio (halving shows as ~0.5 or ~2) and how many of
our bar lines land on *any* of its beats (tempo agrees, bar phase does not).
Sections: hit rate at +-3 s (the standard structure measure) between its segment starts and ours.
Songs are split into those whose chart we trust and those under dispute, where it may be right and we
may be wrong — the two are never pooled."""
import json, glob, os, sys, numpy as np
R = '/home/claude/drum-daw'; A = '/tmp/claude-0/aio/out'
DISPUTED = {'fleet-foxes-montezuma', 'desert-skies', 'forget-about-georgia', 'holding-out-for-a-hero',
            'fleet-foxes-helplessness-blues', 'temple-of-the-dog-hunger-strike'}

def fmeasure(ref, est, tol):
    ref, est = np.asarray(ref), np.asarray(est)
    if not len(ref) or not len(est): return 0.0, 0.0, 0.0
    hit_r = np.array([np.min(np.abs(est - r)) <= tol for r in ref])
    hit_e = np.array([np.min(np.abs(ref - e)) <= tol for e in est])
    R_, P_ = hit_r.mean(), hit_e.mean()
    return (2 * P_ * R_ / (P_ + R_) if P_ + R_ else 0.0), P_, R_

def song(sid):
    s = json.load(open(f'{R}/songs/{sid}.json')); s = s[0] if isinstance(s, list) else s
    r = json.load(open(f'{A}/{sid}.json'))
    bt = np.array(s['audio']['barTimes'])
    db, beats = np.array(r['downbeats']), np.array(r['beats'])
    lo, hi = max(bt[0], db[0]) - 0.07, min(bt[-1], db[-1]) + 0.07
    ours = bt[(bt >= lo) & (bt <= hi)]; theirs = db[(db >= lo) & (db <= hi)]
    f, p, rc = fmeasure(ours, theirs, 0.07)
    on_beat = np.mean([np.min(np.abs(beats - b)) <= 0.07 for b in ours]) if len(ours) else 0
    ratio = len(theirs) / max(1, len(ours))
    # sections, in seconds
    bounds, off, secs = [], 0, []
    for sec in s['sections']:
        n = len(sec['bars']) * int(sec.get('repeat', 1) or 1)
        if off < len(bt): secs.append((sec, bt[min(off, len(bt) - 1)], bt[min(off + n, len(bt) - 1)]))
        off += n
    our_b = [t for _, t, _ in secs[1:]]
    their_b = [seg['start'] for seg in r['segments'] if seg['label'] not in ('start',)][1:]
    sf, sp, sr = fmeasure(our_b, their_b, 3.0)
    lens = np.diff(db)
    first_bar = lens[0] / np.median(lens) if len(lens) > 2 else 1.0
    our_first = (bt[1] - bt[0]) / np.median(np.diff(bt))
    heard = (s.get('check') or {}).get('heard')
    return dict(id=sid, title=s['title'], db_f=f, db_p=p, db_r=rc, on_beat=on_beat, ratio=ratio,
                bpm_ours=round(240 / np.median(np.diff(bt))), bpm_theirs=r['bpm'],
                sec_f=sf, sec_p=sp, sec_r=sr, n_ours=len(our_b), n_theirs=len(their_b),
                first_db=db[0], our_bt0=bt[0], first_bar=first_bar, our_first_bar=our_first,
                heard=heard, disputed=sid in DISPUTED, segs=r['segments'])

def main():
    rows = []
    for p in sorted(glob.glob(f'{A}/*.json')):
        sid = os.path.basename(p)[:-5]
        try: rows.append(song(sid))
        except Exception as e: print('skip', sid, e)
    trusted = [r for r in rows if not r['disputed'] and (r['heard'] is None or r['heard'] >= 0.75)]
    other = [r for r in rows if r not in trusted]
    def summary(name, g):
        if not g: return
        m = lambda k: np.median([r[k] for r in g])
        print(f'\n{name}: {len(g)} songs')
        print(f'  downbeats   F {m("db_f"):.2f}  (median)   songs with F >= 0.9: {sum(r["db_f"] >= 0.9 for r in g)}/{len(g)}'
              f'   bar count ratio median {m("ratio"):.2f}   our bar lines on one of its beats {m("on_beat"):.2f}')
        print(f'  sections    F {m("sec_f"):.2f}  precision {m("sec_p"):.2f}  recall {m("sec_r"):.2f}  (+-3 s, median)')
    summary('charts we trust', trusted); summary('charts under dispute or poorly heard', other)
    print('\nper song (downbeat F / bars ratio / section F / its bpm vs ours / first bar length vs median, its and ours):')
    for r in sorted(rows, key=lambda r: r['db_f']):
        flag = ' *disputed' if r['disputed'] else (f' (heard {r["heard"]:.0%})' if r['heard'] is not None and r['heard'] < 0.75 else '')
        print(f'  {r["title"][:30]:30} db {r["db_f"]:.2f}  x{r["ratio"]:.2f}  sec {r["sec_f"]:.2f} ({r["n_theirs"]} vs {r["n_ours"]})'
              f'  bpm {r["bpm_theirs"]}/{r["bpm_ours"]}  bar1 {r["first_bar"]:.2f}/{r["our_first_bar"]:.2f}{flag}')
    json.dump(rows, open('/tmp/claude-0/aio/eval.json', 'w'), default=float)

if __name__ == '__main__': main()
