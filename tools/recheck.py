#!/usr/bin/env python3
"""StageDrums: refresh a song's review verdict after it has been edited by hand.

add_song.py writes `check` at the end of an ingest — how much of the lyric was heard and what the
pipeline could not settle. Anything that re-cuts a chart afterwards (structure.py, fit_intro.py,
extend_grid.py) leaves that verdict describing a song that no longer exists, and the app shows it
before a show. This re-runs the same review against the song as it stands now.

usage: recheck.py [song-id ...] [--write]
"""
import sys, os, re, json, glob, time, types
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sd_common import aligned_path, heard_path, bar_at as _bar_at_common

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tools'))
import add_song

def main():
    args = sys.argv[1:]
    write = '--write' in args
    ids = [a for a in args if not a.startswith('--')]
    if not ids:
        ids = [os.path.basename(p)[:-5] for p in sorted(glob.glob(f'{ROOT}/songs/*.json'))
               if os.path.basename(p) != 'index.json']
    for sid in ids:
        p = f'{ROOT}/songs/{sid}.json'
        s = json.load(open(p)); s = s[0] if isinstance(s, list) else s
        a = types.SimpleNamespace(slug=sid, skip_key=True)
        notes = add_song.review(a, s)
        # the key check decodes the stems and is slow; it is also unaffected by re-cutting a chart,
        # so whatever it said last time still stands
        notes += [n for n in ((s.get('check') or {}).get('notes') or [])
                  if re.search(r'(mismatch|off by|semitone|disagree)', n, re.I)]
        al = aligned_path(sid)
        heard = (s.get('check') or {}).get('heard')   # keep what was measured if the words are gone
        if os.path.exists(al):
            d = json.load(open(al))
            heard = round(sum(1 for l in d['lines'] if l['heard']) / max(1, len(d['lines'])), 2)
        was = (s.get('check') or {}).get('notes') or []
        if notes != was or not s.get('check'):
            print(f'{s["title"]}')
            for n in was:
                if n not in notes: print('   - ' + n[:100])
            for n in notes:
                if n not in was: print('   + ' + n[:100])
            if not notes: print('   (nothing left to settle)')
        if write:
            s['check'] = {'heard': heard, 'notes': notes, 'on': time.strftime('%Y-%m-%d')}
            json.dump(s, open(p, 'w'), indent=1)

main()
