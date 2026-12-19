#!/usr/bin/env python3
"""StageDrums: find when every written word is sung, by following the lyrics through the vocal stem.

The old way (align_words.py) transcribes the singing with Whisper and then guesses which line of the chart each
heard phrase belongs to. That guess is where charts went wrong: a hook sung nine times ("I can't go for that")
is nine equally good matches, a verse the sheet does not print gets matched to the chorus words nearby, and
Need Your Love So Bad's last bridge drifted bars away from where it is sung.

This does it the other way round, the way lyric-sync and karaoke aligners do. A speech model trained to
recognise letters (wav2vec2, CTC) scores every 20 ms of the vocal stem against every letter, and a Viterbi pass
walks the chart's own words, in order, through those scores:
  - each word must be sung after the one before it, so a repeated hook can only land on its own repeat;
  - between lines there is a filler state that soaks up whatever the chart does not print — a repeated chorus,
    ad-libs, a verse written as chords only — at a cost, so it is only used when the words are not there;
  - a line the singer never sings can be skipped, at a larger cost.
What comes out is a time for every word and a confidence for every line (how much better the letters fit than
filler would have), in the same format align_words.py saves, so every other tool reads it unchanged.

usage: track_vocals.py <song-id ...> [--model lv60|mms] [--write] [--kappa K] [--skip S]
       writes local/aligned/<id>.json (with --write; the Whisper version is kept as <id>.whisper.json)
"""
import sys, os, re, json, time, subprocess
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sd_common import aligned_path
from align_words import rows_of

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SR = 16000
MODELS = {
    'lv60': dict(name='facebook/wav2vec2-large-960h-lv60-self', blank=0, sep='|', upper=True),
    'mms':  dict(name='MahmoudAshraf/mms-300m-1130-forced-aligner', blank=0, sep=None, upper=False),
}
CACHE = f'{ROOT}/local/aligned/emissions'


def load_audio(path):
    x = subprocess.run(['ffmpeg', '-v', 'quiet', '-i', path, '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'],
                       capture_output=True).stdout
    return np.frombuffer(x, dtype=np.float32).copy()


_M = {}
def model(key):
    if key not in _M:
        import torch
        from transformers import Wav2Vec2ForCTC, AutoTokenizer
        torch.set_num_threads(max(1, os.cpu_count() or 1))
        cfg = MODELS[key]
        m = Wav2Vec2ForCTC.from_pretrained(cfg['name']).eval()
        tok = AutoTokenizer.from_pretrained(cfg['name'])
        _M[key] = (m, tok.get_vocab(), cfg)
    return _M[key]


def emissions(sid, audio, key, win=20.0, ctx=2.0):
    """Log-probabilities of every letter for every 20 ms frame of the vocal stem (cached per song and model)."""
    os.makedirs(CACHE, exist_ok=True)
    cp = f'{CACHE}/{sid}.{key}.npy'
    if os.path.exists(cp): return np.load(cp)
    import torch
    m, vocab, cfg = model(key)
    hop = 320                                        # samples per frame at 16 kHz
    n = len(audio); T = n // hop
    out = np.full((T, len(vocab)), -1e4, np.float32)
    step = int(win * SR); pad = int(ctx * SR)
    x = (audio - audio.mean()) / (audio.std() + 1e-7)
    for a in range(0, n, step):
        lo, hi = max(0, a - pad), min(n, a + step + pad)
        with torch.no_grad():
            lg = m(torch.from_numpy(x[lo:hi]).unsqueeze(0)).logits[0]
            lp = torch.log_softmax(lg, -1).numpy()
        f0 = (a - lo) // hop; f1 = f0 + min(step, n - a) // hop
        t0 = a // hop
        k = min(f1 - f0, T - t0, len(lp) - f0)
        if k > 0: out[t0:t0 + k] = lp[f0:f0 + k]
    np.save(cp, out)
    return out


def words_of(text):
    text = text.replace('’', "'").replace('‘', "'")
    text = re.sub(r'\([^)]*\)', ' ', text)                   # "(x2)", "(solo)": directions, not words
    return [w for w in (re.sub(r"[^a-z']", '', t.lower()).strip("'") for t in text.split()) if w]


def chart_lines(song):
    """Every sung line of the chart, in order: (section name, section index, row index, text, words)."""
    out = []
    for si, sec in enumerate(song['sections']):
        for ri, r in enumerate(rows_of(sec)):
            ws = words_of(r['text'])
            if ws: out.append(dict(sec=sec['name'], secIdx=si, row=ri, text=r['text'].strip(), words=ws))
    return out


def align(lp, lines, vocab, cfg, kappa=2.0, skip=25.0):
    """Viterbi through the lines (see the module notes). Returns per line: word (start, end) frames or None, and a
    confidence. States: for each line i, a filler G_i then the CTC states of line i; G_end after the last line."""
    T = len(lp); blank = cfg['blank']
    sep = vocab.get(cfg['sep']) if cfg['sep'] else None
    cid = lambda ch: vocab.get(ch.upper() if cfg['upper'] else ch)
    chars = [i for k, i in vocab.items() if len(k) == 1 and (k.isalpha() or k == "'")]
    lp_blank = lp[:, blank]
    lp_sep = np.maximum(lp[:, sep], lp_blank) if sep is not None else lp_blank
    best_char = lp[:, chars].max(1)
    g_emit = np.maximum(lp_blank, best_char - kappa)          # filler: silence is free, unwritten singing costs kappa
    # --- build states
    emit_idx, kind, p1, p2, p3, pen3 = [], [], [], [], [], []   # kind: 0 blank, 1 char, 2 sep, 3 filler
    line_of, word_of, gidx, ends = [], [], [], []
    def add(k, e, a=-1, b=-1, c=-1, pc=0.0, li=-1, wi=-1):
        emit_idx.append(e); kind.append(k); p1.append(a); p2.append(b); p3.append(c); pen3.append(pc)
        line_of.append(li); word_of.append(wi); return len(kind) - 1
    prev_g = None; prev_end = None
    for li, L in enumerate(lines):
        # filler before line li: from itself, from the end of the previous line, or skipping the previous line
        g = add(3, -1, prev_end[0] if prev_end else -1, prev_end[1] if prev_end else -1,
                prev_g if prev_g is not None else -1, skip)
        gidx.append(g)
        labels = []
        for wi, w in enumerate(L['words']):
            if wi and sep is not None: labels.append(('sep', sep, wi))
            for ch in w:
                c = cid(ch)
                if c is not None: labels.append(('c', c, wi))
        first = None; last_c = None; last_b = None
        s_prev_b = add(0, blank, g, -1, -1, 0.0, li, -1)   # leading blank
        first = s_prev_b; prev_label_state = None; prev_label = None
        for (typ, c, wi) in labels:
            # label state: from the blank before it, or straight from the label before (different label), or from G
            b2 = prev_label_state if (prev_label_state is not None and prev_label != c) else (g if prev_label_state is None else -1)
            s = add(2 if typ == 'sep' else 1, c, s_prev_b, b2, -1, 0.0, li, -1 if typ == 'sep' else wi)
            sb = add(0, blank, s, -1, -1, 0.0, li, -1)
            prev_label_state, prev_label, s_prev_b = s, c, sb
            last_c, last_b = s, sb
        prev_end = (last_c, last_b) if last_c is not None else (first, first)
        prev_g = g
    gend = add(3, -1, prev_end[0], prev_end[1], prev_g, skip)
    S = len(kind)
    kind = np.array(kind); emit_idx = np.array(emit_idx)
    p1 = np.array(p1); p2 = np.array(p2); p3 = np.array(p3); pen3 = np.array(pen3)
    # blank-state self transitions, label self transitions: all states stay
    NEG = -1e9
    score = np.full(S, NEG); score[gidx[0]] = 0.0
    back = np.zeros((T, S), np.int8)
    v1 = p1 >= 0; v2 = p2 >= 0; v3 = p3 >= 0
    p1c = np.where(v1, p1, 0); p2c = np.where(v2, p2, 0); p3c = np.where(v3, p3, 0)
    for t in range(T):
        row = lp[t]
        e = np.empty(S)
        e[kind == 0] = row[blank]
        m1 = kind == 1; e[m1] = row[emit_idx[m1]]
        e[kind == 2] = lp_sep[t]
        e[kind == 3] = g_emit[t]
        c0 = score
        c1 = np.where(v1, score[p1c], NEG)
        c2 = np.where(v2, score[p2c], NEG)
        c3 = np.where(v3, score[p3c] - pen3, NEG)
        stack = np.vstack([c0, c1, c2, c3])
        arg = stack.argmax(0)
        score = stack[arg, np.arange(S)] + e
        back[t] = arg
    # end: finished all lines (G_end) or the last line's final states
    cand = [gend, p1[gend], p2[gend]]
    s = max((c for c in cand if c >= 0), key=lambda c: score[c])
    path = np.empty(T, np.int32)
    for t in range(T - 1, -1, -1):
        path[t] = s
        a = back[t, s]
        s = s if a == 0 else (p1[s] if a == 1 else (p2[s] if a == 2 else p3[s]))
    # --- read words and confidences off the path
    line_of = np.array(line_of); word_of = np.array(word_of)
    res = []
    for li, L in enumerate(lines):
        on = (line_of[path] == li)
        spans = [None] * len(L['words'])
        frames = np.where(on & (word_of[path] >= 0))[0]
        for f in frames:
            wi = word_of[path[f]]
            if wi < 0: continue
            if spans[wi] is None: spans[wi] = [f, f]
            else: spans[wi][1] = f
        cf = np.where(on & (kind[path] == 1))[0]
        if len(cf):
            got = lp[cf, emit_idx[path[cf]]]
            conf = float(np.mean(got - best_char[cf]))      # 0 = every letter was the model's top pick
            fill = float(np.mean(np.maximum(got, best_char[cf] - kappa) - (best_char[cf] - kappa)))
        else:
            conf, fill = None, None
        res.append(dict(spans=spans, conf=conf, gain=fill, frames=int(on.sum())))
    return res, float(score[s])


def track(sid, key='lv60', kappa=2.0, skip=25.0):
    song = json.load(open(f'{ROOT}/songs/{sid}.json'))
    st = (song.get('audio') or {}).get('stems', {})
    if 'vocals' not in st: return None
    vp = st['vocals'] if os.path.isabs(st['vocals']) else f'{ROOT}/{st["vocals"]}'
    lines = chart_lines(song)
    if not lines: return None
    audio = load_audio(vp)
    lp = emissions(sid, audio, key)
    _, vocab, cfg = model(key)
    res, _ = align(lp, lines, vocab, cfg, kappa, skip)
    fr = 320 / SR
    out = []
    for L, r in zip(lines, res):
        wt = [round(sp[0] * fr, 2) if sp else None for sp in r['spans']]
        we = [round(sp[1] * fr + fr, 2) if sp else None for sp in r['spans']]
        heard = r['conf'] is not None and sum(1 for x in wt if x is not None) >= max(1, len(wt) // 2) and r['conf'] > -3.0
        t = next((x for x in wt if x is not None), None)
        out.append(dict(sec=L['sec'], secIdx=L['secIdx'], row=L['row'], text=L['text'], t=t, heard=bool(heard and t is not None),
                        words=L['words'], wt=wt, we=we, conf=None if r['conf'] is None else round(r['conf'], 2)))
    return dict(song=sid, source=f'ctc:{key}', kappa=kappa, skip=skip, lines=out, report=[])


def main():
    args = sys.argv[1:]
    key = args[args.index('--model') + 1] if '--model' in args else 'lv60'
    kappa = float(args[args.index('--kappa') + 1]) if '--kappa' in args else 2.0
    skip = float(args[args.index('--skip') + 1]) if '--skip' in args else 25.0
    write = '--write' in args
    vals = {args[i + 1] for i, a in enumerate(args) if a in ('--model', '--kappa', '--skip')}
    ids = [a for a in args if not a.startswith('--') and a not in vals]
    for sid in ids:
        t0 = time.time()
        r = track(sid, key, kappa, skip)
        if not r: print(f'{sid}: no vocal stem or no words'); continue
        n = len(r['lines']); h = sum(l['heard'] for l in r['lines'])
        print(f"{sid}: {h}/{n} lines placed confidently  ({time.time() - t0:.0f}s)", flush=True)
        out = f'{ROOT}/local/aligned/{sid}.{key}.json'
        json.dump(r, open(out, 'w'), indent=0)
        if write:
            ap = aligned_path(sid, write=True)
            if os.path.exists(ap) and not os.path.exists(ap.replace('.json', '.whisper.json')):
                d = json.load(open(ap))
                if not str(d.get('source', '')).startswith('ctc'):
                    os.rename(ap, ap.replace('.json', '.whisper.json'))
            json.dump(r, open(ap, 'w'), indent=0)


if __name__ == '__main__':
    main()
