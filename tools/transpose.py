#!/usr/bin/env python3
"""StageDrums: move a chart into the key the record is in, with a capo you can actually use.

When a chart disagrees with the recording, the honest options are retune the guitar, or write the
chart in shapes that sound right at standard tuning. Retuning for one song in a set is not a real
option on stage, so this does the second: rewrites every chord in the song by N semitones and sets
the capo that puts those shapes back in the record's key.

Jolene is the example. The sheet is in Dm, Dolly cut it in C#m — a semitone *below*, which no capo
can reach. Moved to Am shapes with a capo at 4, it sounds in C#m and you are playing open chords.

    transpose.py <song-id> --semis -5 --capo 4 [--write]
    transpose.py <song-id> --to-record [--write]      # work it out from the recording

usage above; without --write it only shows you what it would do.
"""
import sys, os, re, json, subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
FLAT  = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']
PC = {n: i for i, n in enumerate(SHARP)}
PC.update({n: i for i, n in enumerate(FLAT)})
TOKEN = re.compile(r'\b([A-G][#b]?)((?:maj|min|dim|aug|sus|add|m|M|°|ø|\d|\+|\-|\(|\)|#|b)*)(/([A-G][#b]?))?')

def shift(name, n, flats=False):
    m = TOKEN.fullmatch(name)
    if not m: return name
    root, tail, _, bass = m.groups()
    names = FLAT if flats else SHARP
    out = names[(PC[root] + n) % 12] + (tail or '')
    if bass: out += '/' + names[(PC[bass] + n) % 12]
    return out

def move_line(line, n, flats):
    """Rewrite the chords in a line, keeping every chord over the syllable it was over."""
    out, last = [], 0
    for m in re.finditer(r'\S+', line):
        tok = m.group(0)
        new = shift(tok, n, flats) if TOKEN.fullmatch(tok) else tok
        pad = m.start() - last
        if out and pad < 1: pad = 1
        out.append(' ' * pad + new)
        last = m.start() + len(tok)
    return ''.join(out)

def is_chord_line(l):
    sys.path.insert(0, os.path.join(ROOT, 'tools'))
    from align_words import is_chord_line as icl
    return icl(l)

def main():
    args = sys.argv[1:]
    write = '--write' in args; args = [a for a in args if a != '--write']
    to_rec = '--to-record' in args; args = [a for a in args if a != '--to-record']
    semis = capo = None
    if '--semis' in args: k = args.index('--semis'); semis = int(args[k + 1]); del args[k:k + 2]
    if '--capo' in args: k = args.index('--capo'); capo = int(args[k + 1]); del args[k:k + 2]
    if not args: raise SystemExit(__doc__)
    sid = args[0]
    p = f'{ROOT}/songs/{sid}.json'
    s = json.load(open(p))

    if to_rec:
        # audit_key reports how far the recording sits from the chart as it is played now
        txt = subprocess.run(['python3', f'{ROOT}/tools/audit_key.py', sid],
                             capture_output=True, text=True).stdout
        m = re.search(r'best ([+-]?\d+)', txt)
        if not m: raise SystemExit('could not measure the key against the recording:\n' + txt)
        off = int(m.group(1))
        if off > 6: off -= 12
        sound = (s.get('capo') or 0) + off        # where the shapes need to end up sounding
        # Pick the capo that leaves the friendliest shapes: prefer a small positive capo.
        best = min(range(0, 8), key=lambda c: (abs(((sound - c) + 6) % 12 - 6) > 6, c if c else 99))
        capo = max(0, min(7, sound if sound >= 0 else (sound + 12) % 12))
        if capo > 5: capo = capo - 12 + 12       # keep it in reach
        semis = -(capo - sound)
        print(f'  the recording sits {off:+d} semitones from the chart as written')
    if semis is None: raise SystemExit('need --semis N (and usually --capo M), or --to-record')

    flats = any('b' in str(b) for sec in s['sections'] for b in sec['bars'])
    for sec in s['sections']:
        sec['bars'] = [' '.join(shift(t, semis, flats) if TOKEN.fullmatch(t) else t
                                for t in str(b).split()) for b in sec['bars']]
        if sec.get('sheet'):
            sec['sheet'] = '\n'.join(move_line(l, semis, flats) if l.strip() and is_chord_line(l.strip()) else l
                                     for l in sec['sheet'].split('\n'))
    was = s.get('capo') or 0
    if capo is not None: s['capo'] = capo
    s.pop('tuningSemis', None)
    print(f'{s["title"]}: chords moved {semis:+d} semitones, capo {was} -> {s.get("capo", 0)}')
    print('   ' + ' | '.join(s['sections'][0]['bars'][:6]))
    if write:
        s['rev'] = (s.get('rev') or 0) + 1
        json.dump(s, open(p, 'w'), indent=1)
        subprocess.run(['python3', f'{ROOT}/tools/build_index.py'], capture_output=True)
        print('   written')

if __name__ == '__main__':
    main()
