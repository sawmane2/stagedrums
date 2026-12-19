"""Third referee, from the words: where in the bar does each sung line start, under our bar lines and
under All-In-One's? Lines start on 1 or on a short pickup into it, so the true bar lines put line starts
in the last quarter-bar or the first eighth: [0.75, 1.0) or [0, 0.125). Chance is 37.5%."""
import json, glob, os, sys, numpy as np
sys.path.insert(0, '/home/claude/drum-daw/tools')
from sd_common import aligned_path
R='/home/claude/drum-daw'; A='/tmp/claude-0/aio/out'
def pos(times, grid):
    out=[]
    for t in times:
        j=np.searchsorted(grid,t)-1
        if j<0 or j+1>=len(grid): continue
        out.append((t-grid[j])/(grid[j+1]-grid[j]))
    return np.array(out)
near=lambda p: np.mean((p>=0.75)|(p<0.125)) if len(p) else np.nan
res=[]
for p in sorted(glob.glob(f'{A}/*.json')):
    sid=os.path.basename(p)[:-5]; ap=aligned_path(sid)
    if not os.path.exists(ap): continue
    s=json.load(open(f'{R}/songs/{sid}.json')); s=s[0] if isinstance(s,list) else s
    al=json.load(open(ap)); t=[l['t'] for l in al['lines'] if l.get('heard')]
    if len(t)<8: continue
    ours=near(pos(t,np.array(s['audio']['barTimes']))); theirs=near(pos(t,np.array(json.load(open(p))['downbeats'])))
    res.append((sid,ours,theirs,len(t)))
    print(f'{s["title"][:30]:30} lines starting at the top of the bar: ours {ours:4.0%}   All-In-One {theirs:4.0%}   ({len(t)} lines)')
if res:
    o=np.array([r[1] for r in res]); th=np.array([r[2] for r in res])
    print(f'\nmedian: ours {np.median(o):.0%}, All-In-One {np.median(th):.0%}  (chance 38%)  —  All-In-One higher on {np.sum(th>o)} of {len(res)} songs, ours higher on {np.sum(o>th)}')
