"""Hand allin1 our stems so it skips its own separation: bass, drums, vocals as they are, and 'other' as
other + guitar + piano (allin1 was trained on htdemucs' four sources)."""
import sys, os, json, subprocess
R = '/home/claude/drum-daw'
def prep(sid, root='/tmp/claude-0/aio'):
    s = json.load(open(f'{R}/songs/{sid}.json')); s = s[0] if isinstance(s, list) else s
    st = {k: (v if os.path.isabs(v) else f'{R}/{v}') for k, v in s['audio']['stems'].items()}
    d = f'{root}/demix/htdemucs/{sid}'; os.makedirs(d, exist_ok=True)
    enc = ['-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le']
    for k in ('bass', 'drums', 'vocals'):
        if os.path.exists(f'{d}/{k}.wav'): continue
        if k in st: subprocess.run(['ffmpeg', '-v', 'quiet', '-y', '-i', st[k]] + enc + [f'{d}/{k}.wav'], check=True)
        else:   # a song with no bass (or no drums) gets a silent copy of its vocal stem, so every stem is the same length
            subprocess.run(['ffmpeg', '-v', 'quiet', '-y', '-i', st['vocals'], '-af', 'volume=0'] + enc + [f'{d}/{k}.wav'], check=True)
    rest = [st[k] for k in ('other', 'guitar', 'piano') if k in st]
    if not os.path.exists(f'{d}/other.wav'):
        cmd = ['ffmpeg', '-v', 'quiet', '-y'] + sum((['-i', p] for p in rest), [])
        if len(rest) > 1: cmd += ['-filter_complex', f'amix=inputs={len(rest)}:normalize=0']
        subprocess.run(cmd + enc + [f'{d}/other.wav'], check=True)
    mix = f'{root}/in/{sid}.wav'; os.makedirs(f'{root}/in', exist_ok=True)
    if not os.path.exists(mix):
        allp = list(st.values())
        cmd = ['ffmpeg', '-v', 'quiet', '-y'] + sum((['-i', p] for p in allp), []) + ['-filter_complex', f'amix=inputs={len(allp)}:normalize=0']
        subprocess.run(cmd + enc + [mix], check=True)
    return mix
if __name__ == '__main__':
    for sid in sys.argv[1:]: print(prep(sid))
