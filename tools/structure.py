#!/usr/bin/env python3
"""StageDrums: work out where a chart's section boundaries really belong.

align_words.py says when each line is sung. If every line of "Chorus 1" is sung seven bars before the
chart thinks the chorus starts, the lines are not the problem — the boundary is. Something ahead of it
is charted longer than it is played, usually because a sheet writes a verse once and the record plays
it a different number of times.

This reads the alignment and proposes a new bar count for each section: start each section where its
own first line is actually sung, and give it the bars up to the next section's real start. Sections
with no words keep whatever is left between their neighbours, which is the honest answer — an
instrumental's length is whatever the singing on either side leaves for it.

Reports only unless --write. Changing a bar count moves everything after it, so read it first.

usage: structure.py <song-json> <aligned.json> [--write]
"""
import sys, os, json

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

def bar_at(bt, t):
    if t <= bt[0]: return 0.0
    for i in range(1, len(bt)):
        if t < bt[i]: return (i - 1) + (t - bt[i - 1]) / max(1e-6, bt[i] - bt[i - 1])
    return float(len(bt) - 1)

def main():
    args = sys.argv[1:]
    write = '--write' in args; args = [a for a in args if a != '--write']
    if len(args) < 2: raise SystemExit(__doc__)
    path = args[0]
    if not os.path.exists(path): path = f'{ROOT}/songs/{args[0]}.json'
    song = json.load(open(path))
    al = json.load(open(args[1]))
    bt = song['audio']['barTimes']
    total = len(bt) - 1

    # where each section currently starts, and where its first sung line says it starts
    starts, off = [], 0
    for sec in song['sections']:
        starts.append(off); off += len(sec['bars']) * int(sec.get('repeat', 1) or 1)
    charted_total = off

    first = {}
    for l in al['lines']:
        if not l['heard']: continue
        si = l['secIdx']
        b = bar_at(bt, l['t'])
        if si not in first or b < first[si]: first[si] = b

    # Re-cutting sections on a bad transcript is worse than leaving the chart alone: the boundaries
    # come from where the singing moves, and if most of the singing was never found, the few lines
    # that were get to speak for the whole song. Montezuma came out with a 71-bar outro this way.
    heard = sum(1 for l in al['lines'] if l['heard'])
    rate = heard / max(1, len(al['lines']))
    if rate < 0.55:
        print(f'{song["title"]}: only {100*rate:.0f}% of the lines were found — not enough to re-cut '
              f'the sections. Leaving the chart as the sheet has it.')
        return
    print(f'{song["title"]}: the chart is {charted_total} bars, the recording is {total}')
    # a section's real start: where its first line is sung, less the lead the chart already gives it
    real = {}
    for si, sec in enumerate(song['sections']):
        if si not in first: continue
        lead = int(sec.get('sheetLead') or 0)
        real[si] = max(0, int(round(first[si] - lead)))

    # sections with no words: leave them where the singing on either side puts them
    bounds = [None] * (len(song['sections']) + 1)
    bounds[0] = 0; bounds[-1] = total
    for si in sorted(real): bounds[si] = real[si]
    for i in range(1, len(bounds) - 1):
        if bounds[i] is not None: continue
        p = max(j for j in range(i) if bounds[j] is not None)
        n = min(j for j in range(i + 1, len(bounds)) if bounds[j] is not None)
        bounds[i] = int(round(bounds[p] + (bounds[n] - bounds[p]) * (i - p) / (n - p)))
    for i in range(1, len(bounds)):
        if bounds[i] <= bounds[i - 1]: bounds[i] = bounds[i - 1] + 1

    print(f'  {"section":<20}{"chart":>7}{"record":>8}   ')
    changes = []
    for si, sec in enumerate(song['sections']):
        want = len(sec['bars']) * int(sec.get('repeat', 1) or 1)
        have = bounds[si + 1] - bounds[si]
        rep = int(sec.get('repeat', 1) or 1)
        note = ''
        if have != want:
            d = have - want
            note = f'   {d:+d} bars' + ('  (an instrumental nobody wrote down?)' if d >= 3 and not sec.get('lyrics') else '')
            changes.append((si, want, have))
        print(f'  {sec["name"]:<20}{want:>7}{have:>8}{note}')

    # A section cannot be shorter than the number of lines it has to show — every lyric row needs at
    # least one bar. When the re-cut asks for that, the boundaries are wrong, not the chart: repeated
    # words ("I'm going hungry" four times over) have been matched to the wrong occurrence and whole
    # sections have collapsed into a bar while a later one swallowed the rest. Refuse the lot; a
    # partial re-cut would leave the song in a worse state than the sheet's own reading.
    sys.path.insert(0, os.path.join(ROOT, 'tools'))
    from align_words import rows_of
    impossible = []
    for si, want, have in changes:
        sec = song['sections'][si]
        rows = len([r for r in rows_of(sec) if r['chords'].strip()])
        if rows and have < rows: impossible.append((sec['name'], have, rows))
    if impossible:
        print('  refusing to re-cut: these sections came out too short to hold their own lines —')
        for name, have, rows in impossible:
            print(f'      {name:<20} {have} bar(s) for {rows} lines')
        print('  the words were matched to the wrong repeats. Leaving the chart as the sheet has it.')
        return

    if not changes: print('  the chart already matches the record'); return
    if not write:
        print('\n  nothing written. --write repeats each section\'s bar cycle to the measured length.')
        return
    for si, want, have in changes:
        sec = song['sections'][si]
        cyc = sec['bars'][:]                     # keep the progression, change how far it goes
        sec['bars'] = [cyc[i % len(cyc)] for i in range(have)]
        sec['repeat'] = 1
        sec.pop('sheetLead', None)
        # Seed an even spread rather than dropping sheetBars: align_words only re-places a section
        # that already has one entry per chord row, so a deleted list means the section is skipped
        # and silently keeps whatever the old spacing implied.
        import sys as _s, os as _o
        _s.path.insert(0, _o.path.join(ROOT, 'tools'))
        from align_words import rows_of
        rows = [i for i, r in enumerate(rows_of(sec)) if r['chords'].strip()]
        k = len(rows)
        if k:
            base, rem = divmod(have, k)
            sec['sheetBars'] = [base + (1 if i < rem else 0) for i in range(k)]
        else:
            sec.pop('sheetBars', None)
        sec['syncStale'] = True
    song['rev'] = (song.get('rev') or 0) + 1
    json.dump(song, open(path, 'w'), indent=1)
    print(f'  written: {len(changes)} sections re-cut, rev {song["rev"]} — re-run align_words to place the lines')

if __name__ == '__main__':
    main()
