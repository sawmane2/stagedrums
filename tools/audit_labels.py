#!/usr/bin/env python3
"""StageDrums: find sections whose label disagrees with what the record is doing.

A chart calls a stretch "Verse 2" and the record has a guitar playing there; a chart calls it
"Solo" and somebody is singing. Both make the iPad wrong in a way that reads as a timing bug on
stage, so it is worth checking directly rather than inferring it from lyric drift.

The measurement is deliberately simple and independent of the transcription work: how loud is the
isolated vocal stem, bar by bar, relative to this song's own singing. A bar is "sung" when the voice
is within 12 dB of the song's median sung bar. Then every section is scored by the fraction of its
bars that are sung, and compared with what its name claims.

usage: audit_labels.py [song-id ...]
"""
import sys, os, json, glob, numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SUNG_NAME = ('verse', 'chorus', 'refrain', 'bridge', 'pre-chorus', 'tag', 'hook')
INSTR_NAME = ('solo', 'instrumental', 'interlude', 'intro', 'riff', 'turnaround', 'break', 'outro',
              'ending', 'fade', 'reprise', 'coda', 'bass part')

def bar_energy(path, bt):
    import librosa
    y, sr = librosa.load(path, sr=16000, mono=True)
    out = []
    for i in range(len(bt) - 1):
        a, b = int(bt[i] * sr), int(min(bt[i + 1], len(y) / sr) * sr)
        seg = y[a:b]
        out.append(20 * np.log10(np.sqrt((seg ** 2).mean()) + 1e-9) if len(seg) > 10 else -99)
    return np.array(out)

def main():
    want = sys.argv[1:]
    for p in sorted(glob.glob(f'{ROOT}/songs/*.json')):
        base = os.path.basename(p)[:-5]
        if base == 'index' or (want and base not in want): continue
        song = json.load(open(p))
        bt = (song.get('audio') or {}).get('barTimes')
        voc = f'{ROOT}/local/audio/{song["id"]}/vocals.mp3'
        if not bt or not os.path.exists(voc): continue
        e = bar_energy(voc, bt)
        loud = e[e > np.percentile(e, 60)]
        if not len(loud): continue
        thr = np.median(loud) - 12
        sung = e > thr

        rows, off = [], 0
        for sec in song['sections']:
            n = len(sec['bars']) * int(sec.get('repeat', 1) or 1)
            frac = float(sung[off:off + n].mean()) if off < len(sung) else 0.0
            import re as _re
            words = [l for l in str(sec.get('lyrics') or '').split('\n')
                     if l.strip() and not _re.match(r'^[\s(\[][^)\]]*[)\]]\s*$', l.strip())]
            rows.append((sec['name'], n, frac, bool(words)))
            off += n
        bad = []
        for name, n, frac, has_words in rows:
            low = name.lower()
            # A name wins over a keyword buried in it: "Solo (on the chorus)" is a solo, not a chorus.
            named_instr = any(k in low for k in INSTR_NAME)
            claims_sung = has_words and not named_instr
            claims_instr = not has_words
            if claims_sung and frac < 0.15:
                bad.append((name, n, frac, 'labelled as sung, but nobody sings here — this is an instrumental'))
            elif claims_instr and frac > 0.55:
                bad.append((name, n, frac, 'labelled as instrumental, but there is singing all through it'))
        if bad:
            print(f'{song["title"]}')
            for name, n, frac, why in bad:
                print(f'    {name:<24} {n:>3} bars, voice in {100*frac:>3.0f}% of them   {why}')

if __name__ == '__main__':
    main()
