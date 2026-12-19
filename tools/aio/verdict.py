"""Per song: where All-In-One puts beat 1 relative to our bar lines, and what three independent referees
say about it. A referee votes only when its margin is clear; a song is settled only when at least two
vote the same way and none dissents. Everything else is 'unclear' and is left alone."""
import json, glob, os, sys, subprocess, collections, numpy as np, librosa
sys.path.insert(0, '/home/claude/drum-daw/tools')
from sd_common import aligned_path
R='/home/claude/drum-daw'; A='/tmp/claude-0/aio/out'; SR=11025
def load(paths):
    cmd=['ffmpeg','-v','quiet']+sum((['-i',p] for p in paths),[])
    if len(paths)>1: cmd+=['-filter_complex',f'amix=inputs={len(paths)}:normalize=0']
    return np.frombuffer(subprocess.run(cmd+['-ac','1','-ar',str(SR),'-f','f32le','-'],capture_output=True).stdout,dtype=np.float32)
def barpos(times, grid):
    out=[]
    for t in times:
        j=np.searchsorted(grid,t)-1
        if 0<=j<len(grid)-1: out.append((t-grid[j])/(grid[j+1]-grid[j]))
    return np.array(out)
top=lambda p: float(np.mean((p>=0.75)|(p<0.125))) if len(p) else np.nan
rows=[]
for p in sorted(glob.glob(f'{A}/*.json')):
    sid=os.path.basename(p)[:-5]
    s=json.load(open(f'{R}/songs/{sid}.json')); s=s[0] if isinstance(s,list) else s
    r=json.load(open(p)); bt=np.array(s['audio']['barTimes']); db=np.array(r['downbeats']); beats=np.array(r['beats'])
    # where is All-In-One's 1, in beats after ours (0..3)?
    ph=collections.Counter()
    for b in bt[2:-2]:
        j=np.searchsorted(db,b)-1
        if 0<=j<len(db)-1: ph[(4-int(round((b-db[j])/(db[j+1]-db[j])*4))%4)%4]+=1
    if not ph: continue
    shift, share = ph.most_common(1)[0]; share/=sum(ph.values())
    row=dict(id=sid,title=s['title'],shift=shift,consistency=share,votes={})
    if shift==0:
        row['verdict']='agree'; rows.append(row); print(f'{s["title"][:30]:30} same bar lines ({share:.0%} of bars)', flush=True); continue
    st={k:(v if os.path.isabs(v) else f'{R}/{v}') for k,v in s['audio']['stems'].items()}
    bp=np.median(np.diff(beats))
    # --- referee 1: chord change (band without drums and voice)
    harm=load([v for k,v in st.items() if k not in ('drums','vocals')])
    C=librosa.feature.chroma_stft(y=harm,sr=SR,hop_length=256); ct=librosa.frames_to_time(np.arange(C.shape[1]),sr=SR,hop_length=256)
    def cv(t0,t1):
        m=(ct>=t0)&(ct<t1); v=C[:,m].mean(1) if m.any() else np.zeros(12); return v/(np.linalg.norm(v)+1e-9)
    # --- referee 2: kick share (drum stem, 40-120 Hz) just after the beat
    dr=load([st['drums']]); S=np.abs(librosa.stft(dr,n_fft=1024,hop_length=256)); f=librosa.fft_frequencies(sr=SR,n_fft=1024)
    dt=librosa.frames_to_time(np.arange(S.shape[1]),sr=SR,hop_length=256); low=S[(f>=40)&(f<=120)].sum(0); allb=S[(f>=40)&(f<=5000)].sum(0)+1e-9
    def kick(t):
        m=(dt>=t)&(dt<t+0.08); return low[m].sum()/allb[m].sum() if m.any() else 0
    Hs={0:[],shift:[]}; Ks={0:[],shift:[]}
    for b in bt[2:-2]:
        j=int(np.argmin(np.abs(beats-b)))
        if abs(beats[j]-b)>0.15 or j+shift+1>=len(beats): continue
        for k in (0,shift):
            t=beats[j+k]; Hs[k].append(1-float(cv(t-bp,t)@cv(t,t+bp))); Ks[k].append(kick(t))
    h0,h1=np.mean(Hs[0]) if Hs[0] else 0,np.mean(Hs[shift]) if Hs[shift] else 0
    k0,k1=np.mean(Ks[0]) if Ks[0] else 0,np.mean(Ks[shift]) if Ks[shift] else 0
    v=row['votes']
    if max(h0,h1)>1e-6: v['chords']=('theirs' if h1>h0 else 'ours') if abs(h1-h0)/max(h0,h1)>0.25 else '-'
    if max(k0,k1)>1e-6: v['kick']=('theirs' if k1>k0 else 'ours') if abs(k1-k0)/max(k0,k1)>0.15 else '-'
    # --- referee 3: where sung lines start
    ap=aligned_path(sid)
    if os.path.exists(ap):
        t=[l['t'] for l in json.load(open(ap))['lines'] if l.get('heard')]
        if len(t)>=8:
            lo,lt=top(barpos(t,bt)),top(barpos(t,db))
            v['words']=('theirs' if lt>lo else 'ours') if abs(lt-lo)>=0.15 else '-'
    th=sum(x=='theirs' for x in v.values()); ou=sum(x=='ours' for x in v.values())
    row['verdict']='All-In-One' if th>=2 and ou==0 else ('ours' if ou>=2 and th==0 else 'unclear')
    row.update(h=(h0,h1),k=(k0,k1))
    rows.append(row)
    print(f'{s["title"][:30]:30} its 1 is {shift} beat(s) after ours ({share:.0%} of bars)  chords {v.get("chords","n/a"):6} kick {v.get("kick","n/a"):6} words {v.get("words","n/a"):6}  -> {row["verdict"]}', flush=True)
c=collections.Counter(r['verdict'] for r in rows)
print(f'\n{len(rows)} songs:  same bar lines {c["agree"]}   All-In-One right {c["All-In-One"]}   ours right {c["ours"]}   unclear {c["unclear"]}')
json.dump(rows, open('/tmp/claude-0/aio/verdict.json','w'), default=float, indent=1)
