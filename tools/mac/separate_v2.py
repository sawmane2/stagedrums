#!/usr/bin/env python3
"""StageDrums: re-separate songs with the stronger 2025-26 models, on the Mac's own GPU.

Runs natively on macOS (Apple Silicon: PyTorch uses the GPU through Metal). Started by "Separate Stems.command",
which sets up its own Python the first time. Songs to do are listed in local/separate-queue.txt, one per line:

    <song-id> <TAB> <path of the original recording, relative to the drum-daw folder>

The cascade, model by model (each loaded once for the whole queue):
  1. BS-RoFormer drum-bass  (viperx 1053)   the record -> drums+bass together | everything else
     Pulling the rhythm section out as one piece first is what keeps guitar out of the bass and cymbals out of
     the guitars: the hard boundary (bass vs a low guitar) is decided by a model trained on exactly that.
  2. htdemucs_ft on drums+bass              -> drums, bass   (an easy split once nothing else is in there)
  3. MelBand-RoFormer vocals (Kim)          everything else -> vocals | instruments
  4. htdemucs_6s on the instruments         -> guitar, piano, other
Whatever a later stage puts in a stem that does not belong there (a trace of vocal in the drum-bass pass) is
added to "other", so the stems still sum to the record.

Output: local/audio/<id>/v2/{drums,bass,vocals,guitar,piano,other}.flac, untouched originals left in place.
Progress: local/separate.log (the cloud session reads it). Nothing in the song files is changed here.
"""
import os, sys, time, glob, shutil, traceback

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
QUEUE = f'{ROOT}/local/separate-queue.txt'
LOG = f'{ROOT}/local/separate.log'
MODELS = f'{ROOT}/local/sep-models'
WORK = f'{ROOT}/local/sep-work'


def log(msg):
    line = time.strftime('%H:%M:%S ') + msg
    print(line, flush=True)
    with open(LOG, 'a') as f: f.write(line + '\n')


def stem_of(path):
    """'song_(Drum-Bass)_model...flac' -> 'drum-bass'"""
    b = os.path.basename(path)                      # a stage-2 file carries both names: take the last one
    return b[b.rfind('(') + 1:b.rfind(')')].lower() if '(' in b else b.lower()


def main():
    import numpy as np, soundfile as sf
    from audio_separator.separator import Separator
    try:
        import torch
        dev = 'Apple GPU (Metal)' if torch.backends.mps.is_available() else 'CPU only'
    except Exception:
        dev = 'unknown'
    jobs = []
    for line in open(QUEUE):
        line = line.strip()
        if not line or line.startswith('#'): continue
        sid, src = line.split('\t', 1)
        src = src if os.path.isabs(src) else os.path.join(ROOT, src)
        if os.path.exists(f'{ROOT}/local/audio/{sid}/v2/bass.flac'): log(f'{sid}: already done, skipping'); continue
        if not os.path.exists(src): log(f'{sid}: original not found at {src}'); continue
        jobs.append((sid, src))
    log(f'{len(jobs)} songs to separate on {dev}')
    if not jobs: return
    os.makedirs(MODELS, exist_ok=True)

    def run(model, inputs, tag, params):
        sep = Separator(model_file_dir=MODELS, output_dir=WORK, output_format='FLAC', normalization_threshold=1.0, **params)
        t = time.time(); log(f'loading {model}')
        sep.load_model(model_filename=model)
        out = {}
        for sid, path in inputs:
            t1 = time.time()
            try:
                files = sep.separate(path)
                files = [f if os.path.isabs(f) else os.path.join(WORK, f) for f in files]
                out[sid] = {stem_of(f): f for f in files}
                log(f'  {sid}: {tag} done in {time.time() - t1:.0f}s -> {", ".join(sorted(out[sid]))}')
            except Exception as e:
                log(f'  {sid}: {tag} FAILED {type(e).__name__}: {e}')
        log(f'{tag}: {time.time() - t:.0f}s for {len(inputs)} songs')
        return out

    os.makedirs(WORK, exist_ok=True)
    # Song by song, so each one is finished (and can be listened to) before the next starts. The three models stay
    # loaded. Vocals come from htdemucs_6s along with guitar/piano/other: the vocal stem is muted on stage, and a
    # separate vocal model pass would double the time for the whole library.
    fast = os.environ.get('SEP_FAST', '1') != '0'
    mdxc = dict(mdxc_params={'segment_size': 256, 'override_model_segment_size': False, 'batch_size': 1,
                             'overlap': 2 if fast else 4, 'pitch_shift': 0})
    dmx = dict(demucs_params={'segment_size': 'Default', 'shifts': 1 if fast else 2, 'overlap': 0.25, 'segments_enabled': True})
    def loaded(model, params):
        sep = Separator(model_file_dir=MODELS, output_dir=WORK, output_format='FLAC', normalization_threshold=1.0, **params)
        log(f'loading {model}'); sep.load_model(model_filename=model); return sep
    seps = {}
    def sep(model, params):
        if model not in seps: seps[model] = loaded(model, params)
        return seps[model]
    def split(model, params, path):
        files = sep(model, params).separate(path)
        files = [f if os.path.isabs(f) else os.path.join(WORK, f) for f in files]
        return {stem_of(f): f for f in files}
    rd = lambda p: sf.read(p, dtype='float32', always_2d=True)
    for i, (sid, src) in enumerate(jobs, 1):
        t0 = time.time()
        try:
            s1 = split('model_bs_roformer_ep_937_sdr_10.5309.ckpt', mdxc, src)
            s2 = split('htdemucs.yaml' if fast else 'htdemucs_ft.yaml', dmx, s1['drum-bass'])   # drums vs bass is easy once nothing else is in there
            s4 = split('htdemucs_6s.yaml', dmx, s1['no drum-bass'])
            parts = {'drums': s2['drums'], 'bass': s2['bass'], 'vocals': s4['vocals'], 'guitar': s4['guitar'],
                     'piano': s4['piano'], 'other': s4['other']}
            data = {k: rd(p) for k, p in parts.items()}
            sr = data['drums'][1]; n = max(x[0].shape[0] for x in data.values())
            pad = lambda x: np.pad(x, ((0, n - x.shape[0]), (0, 0)))
            data = {k: pad(v[0]) for k, v in data.items()}
            for p in [s2.get('other'), s2.get('vocals'), s4.get('drums'), s4.get('bass')]:   # strays -> other
                if p: data['other'] = data['other'] + pad(rd(p)[0])
            out = f'{ROOT}/local/audio/{sid}/v2'; os.makedirs(out, exist_ok=True)
            for k, x in data.items(): sf.write(f'{out}/{k}.flac', np.clip(x, -1, 1), sr, subtype='PCM_16')
            log(f'[{i}/{len(jobs)}] {sid}: done in {time.time() - t0:.0f}s -> local/audio/{sid}/v2/')
        except Exception as e:
            log(f'[{i}/{len(jobs)}] {sid}: FAILED {type(e).__name__}: {e}')
        for f in os.listdir(WORK):
            try: os.remove(os.path.join(WORK, f))
            except OSError: pass
    shutil.rmtree(WORK, ignore_errors=True)
    log('all done')


if __name__ == '__main__':
    try: main()
    except Exception as e:
        log(f'FAILED {type(e).__name__}: {e}\n{traceback.format_exc()}'); sys.exit(1)
