#!/usr/bin/env python3
"""Transcribe short windows of a song's vocal stem, word by word with times, with no hint of the lyrics.
For checking a line by ear when the tracker and the whole-song transcript disagree or both missed it.
usage: clip_listen.py <song-id> <start-end> [<start-end> ...] [--model large-v3] [--stem vocals]"""
import sys, os, subprocess
import numpy as np
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SR = 16000
args = sys.argv[1:]
sid = args[0]
model = args[args.index('--model') + 1] if '--model' in args else 'large-v3'
stem = args[args.index('--stem') + 1] if '--stem' in args else 'vocals'
wins = [tuple(map(float, a.split('-'))) for a in args[1:] if '-' in a and a[0].isdigit()]
adir = f'{ROOT}/local/audio/{sid}'
p = next(f'{adir}/{stem}.{e}' for e in ('mp3', 'flac', 'wav') if os.path.exists(f'{adir}/{stem}.{e}'))
y = np.frombuffer(subprocess.run(['ffmpeg', '-v', 'quiet', '-i', p, '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'],
                                 capture_output=True).stdout, dtype=np.float32).copy()
from faster_whisper import WhisperModel
wm = WhisperModel(model, device='cpu', compute_type='int8', cpu_threads=2)
for a, b in wins:
    clip = y[int(a * SR):int(b * SR)]
    rms = 20 * np.log10(np.sqrt((clip ** 2).mean()) + 1e-9)
    segs, _ = wm.transcribe(clip, language='en', word_timestamps=True, beam_size=5, vad_filter=False,
                            condition_on_previous_text=False)
    ws = [(a + w.start, w.word.strip()) for s in segs for w in (s.words or [])]
    print(f'--- {a:.1f}-{b:.1f}s  ({rms:.0f} dB)')
    line = []
    for t, w in ws:
        line.append(f'{w}@{t:.1f}')
    print('   ' + ' '.join(line) if line else '   (nothing heard)')
    sys.stdout.flush()
