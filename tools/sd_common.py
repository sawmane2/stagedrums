"""StageDrums: the few things every tool needs, defined once.

Written after a review found `bar_at()` defined in five tools, per-bar level code in eleven, and the
word alignments — which half the pipeline reads — living in /tmp where a container reset would take
five hours of transcription with them. Tools import from here instead of carrying their own copy, so a
fix lands everywhere at once.
"""
import os, json, subprocess
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ALIGNED = os.path.join(ROOT, 'local', 'aligned')

# ---------------------------------------------------------------- where the measurements live

def aligned_path(song_id, write=False):
    """The word alignment for a song. Kept with the project, not in /tmp: re-transcribing the library
    is about five hours, and every structural tool reads these. Reading still falls back to the old
    /tmp location so nothing written before the move is lost."""
    p = os.path.join(ALIGNED, f'{song_id}.json')
    if write:
        os.makedirs(ALIGNED, exist_ok=True)
        return p
    if os.path.exists(p): return p
    old = f'/tmp/aligned-{song_id}.json'
    return old if os.path.exists(old) else p

def heard_path(song_id, model, write=False):
    """The raw transcript, cached per vocal stem and model. Same reasoning, same fallback."""
    p = os.path.join(ALIGNED, f'{song_id}.heard-{model}.json')
    if write:
        os.makedirs(ALIGNED, exist_ok=True)
        return p
    if os.path.exists(p): return p
    old = f'/tmp/heard-{song_id}-{model}.json'
    return old if os.path.exists(old) else p

def load_song(song_id):
    p = os.path.join(ROOT, 'songs', f'{song_id}.json')
    s = json.load(open(p))
    return (s[0] if isinstance(s, list) else s), p

# ---------------------------------------------------------------- time <-> bars

def bar_at(bt, t):
    """Fractional bar at time t in the recording. Before the first bar line is bar 0."""
    if t <= bt[0]: return 0.0
    for i in range(1, len(bt)):
        if t < bt[i]: return (i - 1) + (t - bt[i - 1]) / max(1e-6, bt[i] - bt[i - 1])
    return float(len(bt) - 1)

# ---------------------------------------------------------------- the full mix, from the stems

class PartialStems(Exception):
    """Some of a song's stems are not on this machine."""

def stem_paths(stems):
    """Absolute paths of all a song's stems — all of them, or PartialStems.

    Measuring a level from whatever stems happen to be present is how White Horse once 'started' 47
    seconds in: with only the vocal on hand, every bar the singer is out of reads as silence. A partial
    set is refused rather than guessed from."""
    paths, missing = [], []
    for rel in (stems or {}).values():
        p = rel if os.path.isabs(rel) else os.path.join(ROOT, rel)
        (paths if os.path.exists(p) else missing).append(p)
    if missing or not paths:
        raise PartialStems(f'{len(paths)} of {len(paths) + len(missing)} stems on this machine')
    return paths

def mix(stems, sr=11025):
    """The summed stems as one mono signal. Raises PartialStems rather than mix an incomplete set."""
    paths = stem_paths(stems)
    cmd = ['ffmpeg', '-v', 'quiet']
    for p in paths: cmd += ['-i', p]
    if len(paths) > 1: cmd += ['-filter_complex', f'amix=inputs={len(paths)}:normalize=0']
    cmd += ['-ac', '1', '-ar', str(sr), '-f', 'f32le', '-']
    x = np.frombuffer(subprocess.run(cmd, capture_output=True).stdout, dtype=np.float32)
    return x.astype(np.float64)

def mono(path, sr=11025):
    r = subprocess.run(['ffmpeg', '-v', 'quiet', '-i', path, '-ac', '1', '-ar', str(sr), '-f', 'f32le', '-'],
                       capture_output=True)
    return np.frombuffer(r.stdout, dtype=np.float32).astype(np.float64)

def bar_levels(x, bt, sr=11025):
    """Per-bar RMS of a signal, in dB relative to its loudest bar."""
    out = []
    for i in range(len(bt) - 1):
        seg = x[int(bt[i] * sr):int(bt[i + 1] * sr)]
        out.append(np.sqrt((seg ** 2).mean()) if seg.size else 0.0)
    v = 20 * np.log10(np.maximum(np.array(out), 1e-9))
    return v - v.max()

def first_sound(x, sr=11025, floor_db=-55.0, hold=0.15):
    """Seconds to the first moment the signal is actually playing something.

    Judged against an absolute level, not against the rest of the song. Anything relative — a
    percentile, a fraction of the loud part — is fooled by a quiet opening followed by a loud chorus,
    and reports the chorus. Digital silence and encoder noise sit below -70 dBFS; the quietest real
    playing sits well above -55. The level has to hold for a moment, so a click or a separation
    artifact does not count, and the attack in front of it is included."""
    win = max(1, int(sr * 0.05))
    n = (len(x) - win) // win
    if n <= 0: return None
    frames = x[:n * win].reshape(n, win)
    db = 20 * np.log10(np.sqrt((frames ** 2).mean(1)) + 1e-12)
    need = max(1, int(hold / 0.05))
    for i in range(len(db) - need):
        if (db[i:i + need] > floor_db).all():
            while i > 0 and db[i - 1] > floor_db - 12: i -= 1
            return max(0.0, i * 0.05 - 0.02)
    return None
