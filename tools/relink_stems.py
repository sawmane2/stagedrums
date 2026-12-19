#!/usr/bin/env python3
"""StageDrums: point a song back at the stems that are already on disk.

Re-reading a chord sheet writes a fresh song file, which drops the audio block with it. The stems
themselves are untouched in local/audio/<id>/, so the song ends up silent for no reason other than
bookkeeping. This puts the block back: which stems exist, their default levels, and the note about
how they were made. Bar times are left alone — they belong to the grid step.

usage: relink_stems.py [song-id ...] [--write]
"""
import sys, os, json, glob

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ORDER = ['drums', 'bass', 'guitar', 'piano', 'other', 'vocals']

def main():
    args = sys.argv[1:]
    write = '--write' in args; want = [a for a in args if a != '--write']
    for p in sorted(glob.glob(f'{ROOT}/songs/*.json')):
        base = os.path.basename(p)[:-5]
        if base == 'index' or (want and base not in want): continue
        s = json.load(open(p)); a = s.get('audio') or {}
        d = f'{ROOT}/local/audio/{s["id"]}'
        if not os.path.isdir(d): continue
        found = [k for k in ORDER if os.path.exists(f'{d}/{k}.mp3')]
        if not found or a.get('stems'): continue
        a['stems'] = {k: f'local/audio/{s["id"]}/{k}.mp3' for k in found}
        mix = a.get('mix') or {}
        a['mix'] = {k: mix.get(k, 0 if k in ('vocals', 'guitar', 'rhythm', 'lead', 'acoustic') else 1) for k in found}
        a.setdefault('format', 'vbr')
        a.setdefault('note', 'Demucs (htdemucs + hdemucs_mmi); guitar/piano split from the 6-source '
                             "model's ratios. local/audio/ is not in git.")
        print(f'{s["title"]}: relinked {len(found)} stems ({", ".join(found)})'
              + ('' if a.get('barTimes') else '  — still needs a bar grid'))
        if write:
            s['audio'] = a; s['rev'] = (s.get('rev') or 0) + 1
            json.dump(s, open(p, 'w'), indent=1)

if __name__ == '__main__':
    main()
