#!/usr/bin/env python3
"""StageDrums: measure how long the instrumentals are, instead of guessing.

This is the last part of a chart that was still guesswork. Sung sections are anchored precisely —
each line sits on the bar its own first word is sung. A solo has no words, so its length was being
interpolated between its neighbours, and on Blue Moon Nights that called a 16-bar solo 13.

But an instrumental is not silent, it is *unsung*, and that is directly measurable: the voice stops,
the band plays, the voice comes back. So take the vocal stem, mark every bar as sung or not, and read
the boundaries straight off it. An intro is however many bars pass before the first word; a solo is
the gap between one singer's last word and the next one's first.

Two honest limits, both reported rather than hidden:
  * where several wordless sections sit back to back (a link into a solo into a turnaround) the gap
    is measured but the split between them is still proportional — the recording cannot tell you
    where a "link" ends and a "solo" begins, because that distinction is a name, not a sound;
  * a backing "ooh" through a solo reads as singing. Runs that are not cleanly unsung are left alone.

usage: fit_instrumentals.py [song-id ...] [--write]
"""
import sys, os, json, glob, numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from align_words import rows_of

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MIN_DIFF = 2          # bars: below this it is not worth moving a boundary
CLEAN = 0.25          # a gap should be mostly unsung to be treated as an instrumental

def sung_bars(voc, bt):
    """One flag per bar: is anyone singing? Measured against this song's own singing, not an
    absolute level, because a whispered verse and a belted chorus are both singing."""
    import librosa
    y, sr = librosa.load(voc, sr=16000, mono=True)
    e = []
    for i in range(len(bt) - 1):
        a, b = int(bt[i] * sr), int(min(bt[i + 1], len(y) / sr) * sr)
        seg = y[a:b]
        e.append(20 * np.log10(np.sqrt((seg ** 2).mean()) + 1e-9) if len(seg) > 10 else -99)
    e = np.array(e)
    loud = e[e > np.percentile(e, 60)]
    if not len(loud): return np.zeros(len(e), bool), e
    return e > (np.median(loud) - 14), e

def spans(song):
    out, off = [], 0
    for sec in song['sections']:
        n = len(sec['bars']) * int(sec.get('repeat', 1) or 1)
        out.append((off, off + n)); off += n
    return out

def main():
    args = sys.argv[1:]
    write = '--write' in args; want = [a for a in args if a != '--write']
    global_moved = [0]
    total_moved = 0
    for p in sorted(glob.glob(f'{ROOT}/songs/*.json')):
        base = os.path.basename(p)[:-5]
        if base == 'index' or (want and base not in want): continue
        song = json.load(open(p)); a = song.get('audio') or {}
        bt = a.get('barTimes'); voc = f'{ROOT}/local/audio/{song["id"]}/vocals.mp3'
        if not bt or not os.path.exists(voc): continue
        sung, _ = sung_bars(voc, bt)
        sp = spans(song)
        total = len(bt) - 1
        words = [bool(str(sec.get('lyrics') or '').strip()) for sec in song['sections']]

        lines, changes = [], {}
        cap = lambda b: max(0, min(total - 1, b))
        i = 0
        while i < len(song['sections']):
            if words[i]: i += 1; continue
            j = i
            while j < len(song['sections']) and not words[j]: j += 1
            # the gap runs from where the previous singing stops to where the next singing starts
            lo = sp[i - 1][0] if i else 0
            prev_sung = [b for b in range(cap(lo), cap(sp[i][0] + 4) + 1) if sung[b]] if i else []
            start = (max(prev_sung) + 1) if prev_sung else (sp[i][0] if i else 0)
            hi = sp[j][1] if j < len(song['sections']) else total
            lo2 = cap(sp[j][0] - 4) if j < len(song['sections']) else total - 1
            nxt = [b for b in range(lo2, cap(hi) + 1) if sung[b]]
            end = min(nxt) if nxt else (sp[j - 1][1] if j else total)
            if end <= start: i = j; continue
            quiet = 1 - (sung[start:end].mean() if end > start else 1)
            want_bars = end - start
            have = sum(sp[k][1] - sp[k][0] for k in range(i, j))
            names = [song['sections'][k]['name'] for k in range(i, j)]
            if quiet < 1 - CLEAN:
                lines.append(f'    {" + ".join(names):<34} {have:>3} -> someone is singing through this, left alone')
            elif want_bars < max(2, 0.35 * have):
                # Measuring an eight-bar instrumental as one bar is not a measurement, it is the
                # singing either side of it running into the gap. Say so rather than acting on it.
                lines.append(f'    {" + ".join(names):<34} {have:>3} -> measured only {want_bars}, too short to believe — left alone')
            elif abs(want_bars - have) >= MIN_DIFF:
                # split a multi-section gap in the proportions the chart already implies
                cuts, acc = [], 0
                for k in range(i, j):
                    share = (sp[k][1] - sp[k][0]) / max(1, have)
                    n = int(round(share * want_bars)) if k < j - 1 else want_bars - acc
                    cuts.append(max(1, n)); acc += cuts[-1]
                # What was actually measured is where the singing stops, so a longer solo means a
                # shorter verse before it — the same bars, differently divided. Take the difference
                # out of the sung section on the left rather than adding it to the song's length,
                # which would push a chart that already matched its recording past the end.
                delta = want_bars - have
                left = i - 1
                room = 0
                if left >= 0 and words[left]:
                    rows = len([r for r in rows_of(song['sections'][left]) if r['chords'].strip()])
                    room = (sp[left][1] - sp[left][0]) - max(rows, 1)
                if delta > 0 and (left < 0 or not words[left] or room < delta):
                    lines.append(f'    {" + ".join(names):<34} {have:>3} -> {want_bars:<3} '
                                 f'{delta:+d} bars, but there is nowhere to take them from — left alone')
                    i = j; continue
                for k, n in zip(range(i, j), cuts): changes[k] = n
                if left >= 0 and words[left]:
                    changes[left] = (sp[left][1] - sp[left][0]) - delta
                tag = '' if j - i == 1 else '  (split between them in the chart’s proportions)'
                lines.append(f'    {" + ".join(names):<34} {have:>3} -> {want_bars:<3} {delta:+d} bars{tag}'
                             + (f'; {song["sections"][left]["name"]} gives up the difference' if left >= 0 and words[left] else ''))
                total_moved += 1
            i = j
        # A gap is measured in the recording's bars, but it is written into a chart whose own bars
        # may not line up — if the sung sections before it are charted too long, the gap looks longer
        # than it is and lengthening it just adds the error on top. Grapevine's outro grew by 46 bars
        # that way and pushed a chart that already matched its recording 65 bars past the end. So a
        # change has to leave the chart closer to the recording than it found it, or it is not made.
        if changes:
            was = sum(sp[k][1] - sp[k][0] for k in range(len(sp)))
            now = was + sum(n - (sp[k][1] - sp[k][0]) for k, n in changes.items())
            if abs(now - total) > abs(was - total):
                lines.append(f'    (not applied: it would leave the chart {abs(now-total)} bars from the '
                             f'recording instead of {abs(was-total)} — the error is earlier in the song)')
                changes = {}
                total_moved -= 1
        if lines:
            print(f'{song["title"]}')
            for l in lines: print(l)
        if write and changes:
            for k, n in changes.items():
                sec = song['sections'][k]; cyc = sec['bars'][:]
                sec['bars'] = [cyc[m % len(cyc)] for m in range(n)]
                sec['repeat'] = 1
                sec.pop('sheetBars', None); sec.pop('sheetLead', None)
            song['rev'] = (song.get('rev') or 0) + 1
            json.dump(song, open(p, 'w'), indent=1)
    print(f'\n{total_moved} instrumental gaps measured' + ('' if write else '  (nothing written)'))

if __name__ == '__main__':
    main()
