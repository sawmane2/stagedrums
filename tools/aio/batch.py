"""Run All-In-One over the library, one song at a time: our stems in, its beats/downbeats/sections out.
Loads the 8-model ensemble once; prepares and deletes each song's WAVs so the disk never holds more than
one song's worth. Resumable — a song with a result already on disk is skipped."""
import sys, os, glob, json, time, shutil
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pathlib import Path
import torch
from allin1.models import load_pretrained_model
from allin1.spectrogram import extract_spectrograms
from allin1.helpers import run_inference, save_results
from prep import prep
R = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..')); A = Path('/tmp/claude-0/aio')
ids = sys.argv[1:] or [os.path.basename(p)[:-5] for p in sorted(glob.glob(f'{R}/songs/*.json')) if not p.endswith('index.json')]
todo = []
for sid in ids:
    s = json.load(open(f'{R}/songs/{sid}.json')); s = s[0] if isinstance(s, list) else s
    if not (s.get('audio') or {}).get('stems') or not s['audio'].get('barTimes'): continue
    if (A / 'out' / f'{sid}.json').exists() or os.path.exists(f'{R}/local/aio/out/{sid}.json'): continue
    todo.append(sid)
print(f'{len(todo)} songs to analyse', flush=True)
torch.set_num_threads(2)
model = load_pretrained_model(model_name='harmonix-all', device='cpu')
for n, sid in enumerate(todo, 1):
    t = time.time()
    try:
        mix = prep(sid)
        spec = extract_spectrograms([A / 'demix' / 'htdemucs' / sid], A / 'spec', False)[0]
        with torch.no_grad():
            r = run_inference(path=Path(mix), spec_path=spec, model=model, device='cpu',
                              include_activations=False, include_embeddings=False)
        save_results(r, A / 'out'); shutil.copy(A / 'out' / f'{sid}.json', f'{R}/local/aio/out/{sid}.json')
        print(f'[{n}/{len(todo)}] {sid}: {time.time()-t:.0f}s, bpm {r.bpm}, {len(r.downbeats)} bars, {len(r.segments)} sections', flush=True)
    except Exception as e:
        print(f'[{n}/{len(todo)}] {sid}: FAILED {type(e).__name__}: {e}', flush=True)
    finally:
        shutil.rmtree(A / 'demix' / 'htdemucs' / sid, ignore_errors=True)
        try: os.remove(A / 'in' / f'{sid}.wav')
        except OSError: pass
print('done', flush=True)
