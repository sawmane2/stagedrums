import json, glob, os, numpy as np, collections
R='/home/claude/drum-daw'; A='/tmp/claude-0/aio/out'
tot=collections.Counter()
for p in sorted(glob.glob(f'{A}/*.json')):
    sid=os.path.basename(p)[:-5]
    s=json.load(open(f'{R}/songs/{sid}.json')); s=s[0] if isinstance(s,list) else s
    r=json.load(open(p)); bt=np.array(s['audio']['barTimes']); db=np.array(r['downbeats']); be=np.array(r['beats'])
    beat=np.median(np.diff(be))
    # for each of our bar lines (away from the edges): which beat of its bar is it on?
    pos=[]
    for b in bt[2:-2]:
        j=np.searchsorted(db,b)-1
        if j<0 or j+1>=len(db): continue
        frac=(b-db[j])/(db[j+1]-db[j])      # 0 = its downbeat, 0.25 = its beat 2, ...
        pos.append(int(round(frac*4))%4)
    c=collections.Counter(pos); n=len(pos); tot.update(c)
    print(f'{s["title"][:30]:30} our bar 1 falls on its beat: ' + '  '.join(f'{k+1}:{100*c[k]/n:3.0f}%' for k in range(4)))
n=sum(tot.values())
print(f'\nall songs so far: ' + '  '.join(f'beat {k+1}: {100*tot[k]/n:.0f}%' for k in range(4)))
