#!/usr/bin/env python3
"""StageDrums: write the chords over the words in a section that never had them.

Chord sheets almost always chart verse 1 in full and then say "verse 2, same pattern". On paper that
is fine; on stage it means the chart goes blank exactly where you are deepest in the song. Every
section already knows its own chords — they are in the song's bar list — so the missing part is only
where each chord falls in the line.

Two ways to place them, best first:
  BY EAR   with word timings from align_words.py, a bar's chord sits over the word that is being sung
           when that bar turns over. That is where a guitarist would have written it.
  EVENLY   without timings, the chord is placed proportionally across the line.

usage: chart_chords.py <song-json> [--times aligned.json] [--write]
"""
import sys, os, json

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tools'))
from align_words import rows_of, is_chord_line, WORD, norm

def spans(sec):
    """Bar span of each row, exactly as the app lays a section out."""
    rws = rows_of(sec)
    n = len(sec['bars']) * int(sec.get('repeat', 1) or 1)
    sb = sec.get('sheetBars')
    if isinstance(sb, list) and len(sb) == len(rws):
        out, b = [], 0
        for w in sb: out.append((b, b + w)); b += w
        return rws, out
    k = max(1, len(rws))
    out = []
    for i in range(k):
        out.append((round(i * n / k), round((i + 1) * n / k)))
    return rws, out

def chord_line(text, bars, wt=None, words=None, bar_times=None, start_bar=0):
    """Lay out one chord per bar over the words. Consecutive repeats become '%'."""
    toks = []
    prev = None
    for i, ch in enumerate(bars):
        toks.append('%' if ch == prev and i else ch)
        prev = ch
    if not toks: return ''
    cols = []
    if wt and words and bar_times:
        # the column of the word being sung as each bar turns over
        starts = [bar_times[min(start_bar + i, len(bar_times) - 1)] for i in range(len(toks))]
        # column of each typed word in the printed line
        wcols, seen = [], 0
        low = text.lower()
        for w in words:
            j = low.find(w, seen)
            if j < 0: j = seen
            wcols.append(j); seen = j + len(w)
        for st in starts:
            best = 0
            for wi, t in enumerate(wt):
                if t is not None and t <= st + 0.12: best = wi
            cols.append(wcols[best] if wcols else 0)
    else:
        span = max(len(text), 8)
        cols = [round(i * span / len(toks)) for i in range(len(toks))]
    line = ''
    for c, t in zip(cols, toks):
        if len(line) > c: c = len(line) + 1          # never let two chords collide
        line += ' ' * (c - len(line)) + t
    return line

def main():
    args = sys.argv[1:]
    write = '--write' in args; args = [a for a in args if a != '--write']
    times = None
    if '--times' in args:
        k = args.index('--times'); times = json.load(open(args[k + 1])); del args[k:k + 2]
    if not args: raise SystemExit(__doc__)
    path = args[0]
    if not os.path.exists(path): path = f'{ROOT}/songs/{args[0]}.json'
    song = json.load(open(path))
    bt = (song.get('audio') or {}).get('barTimes')
    bysec = {}
    if times:
        for l in times['lines']: bysec.setdefault(l['secIdx'], {})[l['row']] = l

    off, changed = 0, 0
    for si, sec in enumerate(song['sections']):
        n = len(sec['bars']) * int(sec.get('repeat', 1) or 1)
        start = off; off += n
        rws, sp = spans(sec)
        if not rws or any(r['chords'].strip() for r in rws): continue
        if not any(r['text'].strip() for r in rws): continue
        out = []
        for ri, r in enumerate(rws):
            if not r['text'].strip(): out.append(r['text']); continue
            a, b = sp[ri]
            bars = [sec['bars'][i % len(sec['bars'])] for i in range(a, min(b, n))]
            info = bysec.get(si, {}).get(ri)
            cl = chord_line(r['text'], bars,
                            wt=info['wt'] if info else None, words=info['words'] if info else None,
                            bar_times=bt, start_bar=start + a)
            out.append(cl); out.append(r['text'])
        new = '\n'.join(out)
        if new.strip() != str(sec.get('sheet') or '').strip():
            print(f'  {sec["name"]}:'); print('\n'.join('    ' + l for l in out))
            sec['sheet'] = new; sec['sheetBars'] = [b - a for a, b in sp]
            changed += 1
    if write and changed:
        song['rev'] = (song.get('rev') or 0) + 1
        json.dump(song, open(path, 'w'), indent=1)
        print(f'  written: {changed} sections now carry their chords, rev {song["rev"]}')
    elif not changed:
        print('  every section already has its chords')

if __name__ == '__main__':
    main()
