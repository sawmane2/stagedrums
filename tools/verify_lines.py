#!/usr/bin/env python3
"""StageDrums: listen to every lyric line where the chart says it starts, independently of the tracker.

The tracker (track_vocals.py) walks the chart's words through the vocal stem in order, so it will always
put every line *somewhere*. This is the second opinion: for each line, cut the vocal stem from the line's
start to the next line's start and let a different model (Whisper) transcribe that clip with no hint of
what should be there. If the clip's words are the line's words, the line is where the chart says it is.

For each line it reports:
  heard    what Whisper heard in the clip
  match    share of the line's words found in the clip (fuzzy)
  lead     where the first of the line's words actually starts inside the clip (s) — a big lead means the
           line is shown early
  bar      the bar the chart lights the line on vs the bar it is sung in (line_audit's test)

usage: verify_lines.py <song-id> [--model small] [--json out.json]
"""
import sys, os, re, json, subprocess, difflib, tempfile
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sd_common import aligned_path

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SR = 16000


def norm(w):
    return re.sub(r"[^a-z0-9']", '', w.lower()).replace("'", '')


def words(t):
    return [x for x in (norm(w) for w in re.split(r'[\s\-,]+', re.sub(r'\([^)]*\)', ' ', t))) if x]


def sim(a, b):
    return difflib.SequenceMatcher(None, a, b).ratio()


def load(path):
    x = subprocess.run(['ffmpeg', '-v', 'quiet', '-i', path, '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'],
                       capture_output=True).stdout
    return np.frombuffer(x, dtype=np.float32).copy()


def main():
    args = sys.argv[1:]
    sid = args[0]
    model = args[args.index('--model') + 1] if '--model' in args else 'small'
    out = args[args.index('--json') + 1] if '--json' in args else None
    d = json.load(open(aligned_path(sid)))
    song = json.load(open(f'{ROOT}/songs/{sid}.json'))
    adir = f'{ROOT}/local/audio/{sid}'
    voc = next(p for p in (f'{adir}/vocals.mp3', f'{adir}/vocals.flac', f'{adir}/vocals.wav') if os.path.exists(p))
    y = load(voc)
    dur = len(y) / SR
    from faster_whisper import WhisperModel
    wm = WhisperModel(model, device='cpu', compute_type='int8', cpu_threads=2)

    # line_audit's own verdicts, for the bar test
    la = {}
    try:
        from line_audit import chart_rows
        from fit_chart import line_time
        from sd_common import bar_at
        rows = chart_rows(song)
        bt = song['audio']['barTimes']
        for l in d['lines']:
            k = (l['secIdx'], l['row'])
            if k in rows and l.get('t') is not None:
                b = rows[k]
                if b < len(bt) - 1:
                    off = (l['t'] - bt[b]) / (bt[b + 1] - bt[b])
                    la[k] = (b, off)
    except Exception as e:
        print('bar test unavailable:', e)

    lines = [l for l in d['lines'] if l.get('t') is not None]
    res = []
    for i, l in enumerate(lines):
        t0 = max(0.0, l['t'] - 0.4)
        nxt = lines[i + 1]['t'] if i + 1 < len(lines) else dur
        t1 = min(dur, max(nxt, l['t'] + 2.0), l['t'] + 9.0)
        clip = y[int(t0 * SR):int(t1 * SR)]
        segs, _ = wm.transcribe(clip, language='en', word_timestamps=True, beam_size=5,
                                vad_filter=False, condition_on_previous_text=False)
        hw = [(norm(w.word), t0 + w.start) for s in segs for w in (s.words or []) if norm(w.word)]
        want = words(l['text'])
        found, first = 0, None
        used = set()
        for w in want:
            best, bj = 0, None
            for j, (h, ht) in enumerate(hw):
                if j in used: continue
                r = sim(w, h)
                if r > best: best, bj = r, j
            if best >= 0.75:
                found += 1; used.add(bj)
                if first is None: first = hw[bj][1]
        match = found / max(1, len(want))
        k = (l['secIdx'], l['row'])
        bar, off = la.get(k, (None, None))
        res.append(dict(sec=l['sec'], row=l['row'], text=l['text'], t=l['t'],
                        heard=' '.join(h for h, _ in hw), match=round(match, 2),
                        lead=None if first is None else round(first - l['t'], 2),
                        bar=bar, off=None if off is None else round(off, 2)))
        r = res[-1]
        flag = '  ' if match >= 0.6 and (off is None or -0.55 <= off < 1.0) else '!!'
        print(f"{flag} {l['t']:7.2f}s  bar {str(bar):>4} off {str(r['off']):>5}  match {match:4.2f}  "
              f"{l['sec'][:10]:<10} | {l['text'][:44]:<44} | heard: {r['heard'][:60]}")
        sys.stdout.flush()
    ok = sum(1 for r in res if r['match'] >= 0.6)
    print(f'\n{sid}: {ok}/{len(res)} lines confirmed by an independent listen')
    if out: json.dump(res, open(out, 'w'), indent=1)


if __name__ == '__main__':
    main()
