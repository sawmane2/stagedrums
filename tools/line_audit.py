#!/usr/bin/env python3
"""StageDrums: does each lyric line light up on the iPad when it is sung?

The plainest test of a chart there is, line by line. For every line the transcript actually heard, it
compares the bar the chart puts that line on (exactly the way app.js places rows: section start, sheetLead,
sheetBars) with the bar the singer starts it in. A line counts as on time when it is sung in the bar the chart
lights it on — anywhere in that bar, or as a pickup in the second half of the bar before.

Only lines anchored on heard words are scored; guessed lines prove nothing either way.

usage: line_audit.py [song-id ...] [--lines] [--json out.json]
"""
import sys, os, json, glob
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sd_common import aligned_path, bar_at
from align_words import rows_of
from fit_chart import line_time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EARLY, LATE = -0.55, 1.0      # sung this far before / after the start of the bar it is shown on

def on_time(off): return EARLY <= off < LATE


def chart_rows(song):
    """{(section index, row index): chart bar} for chord rows, placed as app.js places them."""
    out, start = {}, 0
    for si, sec in enumerate(song['sections']):
        n = len(sec['bars']); rep = int(sec.get('repeat', 1) or 1)
        rws = rows_of(sec)
        chord_rows = [i for i, r in enumerate(rws) if r['chords'].strip()]
        sb = sec.get('sheetBars')
        if chord_rows:
            if isinstance(sb, list) and len(sb) == len(chord_rows):
                lead = max(0, min(n - 1, int(sec.get('sheetLead') or 0))); b = lead
                for li, ri in enumerate(chord_rows):
                    out[(si, ri)] = start + min(n - 1, b)
                    b += max(1, sb[li] - (lead if li == 0 else 0))
            else:
                per = n / len(chord_rows)
                for li, ri in enumerate(chord_rows): out[(si, ri)] = start + round(li * per)
        start += n * rep
    return out


def audit(sid):
    p = f'{ROOT}/songs/{sid}.json'
    s = json.load(open(p)); bt = (s.get('audio') or {}).get('barTimes'); al = aligned_path(sid)
    if not bt or not os.path.exists(al): return None
    return audit_song(s, json.load(open(al))['lines'])


STRAYS = {}


def on_share(res):
    return sum(1 for x in res if on_time(x['off'])) / len(res) if res else None


def audit_song(s, lines):
    bt = s['audio']['barTimes']
    rows = chart_rows(s)
    # The saved alignment can be older than the chart (a section added or re-cut since), so find each line's
    # section by name and occurrence — the k-th run of lines called "Chorus" is the k-th Chorus — and its row
    # by its words, not by the indices stored with it.
    runs, cur = [], None
    for l in lines:
        if cur is None or l.get('sec') != cur[0]: cur = (l.get('sec'), []); runs.append(cur)
        cur[1].append(l)
    seen, res = {}, []
    for name, ls in runs:
        k = seen.get(name, 0); seen[name] = k + 1
        idx = [i for i, sec in enumerate(s['sections']) if sec['name'] == name]
        if k >= len(idx): continue
        si = idx[k]; rws = rows_of(s['sections'][si])
        for l in ls:
            if not l.get('heard') or l.get('guessed') or l.get('t') is None: continue
            want = ' '.join(l['text'].lower().split())
            ri = next((i for i, r in enumerate(rws) if ' '.join(r['text'].lower().split()) == want), None)
            if ri is None or (si, ri) not in rows: continue
            if any(r['si'] == si and r['row'] == ri for r in res): continue
            heard = bar_at(bt, line_time(l))
            res.append(dict(sec=name, si=si, row=ri, text=l['text'][:40], chart=rows[(si, ri)], heard=round(heard, 2),
                            off=round(heard - rows[(si, ri)], 2)))
    # lines are sung in chart order; one heard out of order (a repeated hook matched to the wrong repeat) is a
    # transcript mistake no chart can satisfy — it is counted apart, not against the chart
    res.sort(key=lambda x: (x['si'], x['row']))
    n = len(res); best = [1] * n; prev = [-1] * n
    for a in range(n):
        for b in range(a):
            if res[b]['heard'] < res[a]['heard'] - 0.3 and best[b] + 1 > best[a]: best[a] = best[b] + 1; prev[a] = b
    keep = set()
    if n:
        a = max(range(n), key=lambda k: best[k])
        while a >= 0: keep.add(a); a = prev[a]
    for k, x in enumerate(res): x['stray'] = k not in keep
    STRAYS[s['id']] = [x for x in res if x['stray']]
    res = [x for x in res if not x['stray']]
    return s, res


def main():
    args = sys.argv[1:]
    show = '--lines' in args
    jout = args[args.index('--json') + 1] if '--json' in args else None
    want = [a for a in args if not a.startswith('--') and a != jout]
    ids = want or sorted(os.path.basename(p)[:-5] for p in glob.glob(f'{ROOT}/songs/*.json') if not p.endswith('index.json'))
    table = {}
    for sid in ids:
        r = audit(sid)
        if not r: continue
        s, res = r
        if len(res) < 3: continue
        on = sum(1 for x in res if on_time(x['off'])) / len(res)
        early = sum(1 for x in res if x['off'] >= LATE); late = sum(1 for x in res if x['off'] < EARLY)   # off > 0: sung after the chart shows it
        worst = max(res, key=lambda x: abs(x['off']))
        table[sid] = dict(title=s['title'], on=on, n=len(res), shown_early=early, shown_late=late, lines=res,
                          heard=(s.get('check') or {}).get('heard'))
        print(f"{s['title'][:34]:34} {on:5.0%} of {len(res):3d} lines on their bar   "
              f"chart early {early:2d}  chart late {late:2d}   worst {worst['off']:+.1f} ({worst['sec']})")
        if show:
            for x in res:
                flag = '' if on_time(x['off']) else ('  <- chart shows it late' if x['off'] < 0 else '  <- chart shows it early')
                print(f"      {x['sec'][:14]:14} row {x['row']:2d} chart {x['chart']:4d} sung {x['heard']:7.2f} {x['off']:+6.2f}  {x['text']}{flag}")
    if table:
        allon = sum(t['on'] * t['n'] for t in table.values()) / sum(t['n'] for t in table.values())
        good = sum(1 for t in table.values() if t['on'] >= 0.9)
        print(f'\n{len(table)} songs, {allon:.0%} of all heard lines on their bar; {good} songs with 90%+ of lines on their bar')
    if jout: json.dump(table, open(jout, 'w'), indent=1)


if __name__ == '__main__':
    main()
