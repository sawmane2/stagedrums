#!/usr/bin/env python3
"""Make the lyrics tracker's alignment (local/aligned/<id>.lv60.json) the one every tool reads
(local/aligned/<id>.json), keeping the Whisper version beside it as <id>.whisper.json.
usage: adopt_tracker.py <song-id ...>"""
import sys, os, json, shutil
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sd_common import aligned_path
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
for sid in sys.argv[1:]:
    src = f'{ROOT}/local/aligned/{sid}.lv60.json'
    if not os.path.exists(src): print(f'{sid}: no tracker output'); continue
    ap = aligned_path(sid, write=True); wh = ap.replace('.json', '.whisper.json')
    if os.path.exists(ap) and not os.path.exists(wh) and not str(json.load(open(ap)).get('source', '')).startswith('ctc'):
        shutil.copy(ap, wh)
    shutil.copy(src, ap); print(f'{sid}: tracker alignment in use')
