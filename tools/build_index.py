#!/usr/bin/env python3
"""Rebuild songs/index.json — the single file the app actually ships and loads.

Every song lives in its own songs/<name>.json so the tools can work on one at a time; the app fetches
one bundle. This walks the per-song files and writes the bundle in the order they already appear in
it, so the library does not reshuffle itself under you when a song is edited.
"""
import json, os, glob

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
idx_path = f'{ROOT}/songs/index.json'
old = json.load(open(idx_path)) if os.path.exists(idx_path) else []
order = {s['id']: i for i, s in enumerate(old)}

songs, bumped, seen, misnamed = [], [], {}, []
for p in sorted(glob.glob(f'{ROOT}/songs/*.json')):
    if p.endswith('index.json'): continue
    s = json.load(open(p))
    # One id, one file. Two files carrying the same id both went into the bundle and took turns
    # overwriting each other's revision on every rebuild — Linger was listed twice for weeks, and a set
    # holding its id resolved to whichever copy came first. The file must be named after its id.
    base = os.path.basename(p)[:-5]
    if s['id'] in seen:
        raise SystemExit(f"two songs claim the id '{s['id']}': songs/{seen[s['id']]}.json and songs/{base}.json "
                         f"— keep the one named after its id and retire the other")
    seen[s['id']] = base
    if base != s['id']: misnamed.append(base)
    was = next((o for o in old if o['id'] == s['id']), None)
    if was and (was.get('rev') or 0) != (s.get('rev') or 0): bumped.append((s['title'], was.get('rev'), s.get('rev')))
    songs.append(s)
songs.sort(key=lambda s: order.get(s['id'], 10_000))
json.dump(songs, open(idx_path, 'w'), indent=1)
print(f'songs/index.json: {len(songs)} songs'
      + (f'  ({len(misnamed)} older files not named after their id — harmless while ids stay unique)' if misnamed else ''))
for t, a, b in bumped: print(f'  {t}: rev {a} -> {b}')
new = [s['id'] for s in songs if s['id'] not in order]
for i in new: print(f'  new: {i}')
