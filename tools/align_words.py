#!/usr/bin/env python3
"""StageDrums: place every lyric line on the bar where its words are actually sung.

Until now the chart was fitted by *listening for singing*: energy in the vocal stem told us when a
phrase started, and the typed lines were laid onto those onsets in order. That is exact when the
counts agree and wrong from that point on when they don't — one held note that breaks in two, or one
"mmm" before the verse, shifts every later line by one.

This listens to the *words*. The vocal stem is transcribed with word-level timestamps, the transcript
is aligned to the lines you typed (Needleman-Wunsch over fuzzy word similarity, so mishearings and
adlibs cost nothing), and each line is anchored at the moment its own first word is sung. A line the
transcriber missed entirely is interpolated between its anchored neighbours and reported, so you know
which handful to check by ear instead of all of them.

usage: align_words.py <song-json> [--model large-v3] [--chunk 90] [--beam 5] [--refresh] [--write] [--json out.json]
"""
import sys, os, subprocess, re, json, unicodedata, difflib
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sd_common import aligned_path, heard_path, bar_at as _bar_at_common

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# ---------------------------------------------------------------- the chart

def is_chord_line(l):
    """Same test the app uses: a line that is nothing but chord names (and bar pipes)."""
    toks = [t for t in l.split() if t not in ('|', '%')]
    if not toks: return False
    pat = re.compile(r'^\(?[A-G][#b]?(m|min|maj|dim|aug|sus|add|M)?[0-9°ø+\-#b()majinsudMD/A-G]*\)?$')
    return all(pat.match(t) or t in ('|', '%', 'N.C.') or re.match(r'^\(?x\d\)?$', t, re.I) for t in toks)

def rows_of(sec):
    """Rows exactly as sheetLines() cuts them: a chord line plus the words underneath it."""
    raw = [l for l in str(sec.get('sheet') or '').split('\n')]
    rows, i = [], 0
    while i < len(raw):
        l = raw[i]
        if not l.strip(): i += 1; continue
        if is_chord_line(l.strip()):
            nxt = raw[i + 1] if i + 1 < len(raw) else None
            has = nxt is not None and nxt.strip() and not is_chord_line(nxt.strip())
            rows.append({'chords': l, 'text': nxt.strip() if has else ''})
            i += 2 if has else 1
        else:
            rows.append({'chords': '', 'text': l.strip()}); i += 1
    return rows

# ---------------------------------------------------------------- words

WORD = re.compile(r"[a-z0-9']+")
def norm(w):
    w = unicodedata.normalize('NFKD', w.lower())
    w = ''.join(c for c in w if not unicodedata.combining(c))
    w = w.replace('’', "'").strip("'")
    w = re.sub(r"in'$", 'ing', w)          # singin' / singing are the same word to us
    return w

LABEL = re.compile(r'^[\s(\[]*[^)\]]*[)\]][\s]*$')
def words_of(text):
    t = text.strip()
    if not t or LABEL.match(t): return []          # "(solo)", "(to the end)" — a stage direction, not a lyric
    return [norm(m.group(0)) for m in WORD.finditer(t.lower()) if norm(m.group(0))]

def sim(a, b):
    if a == b: return 1.0
    if a[:1] != b[:1] and difflib.SequenceMatcher(None, a, b).ratio() < 0.6: return 0.0
    return difflib.SequenceMatcher(None, a, b).ratio()

def align(ref, hyp, gap=-0.55, floor=0.55):
    """Needleman-Wunsch. ref/hyp are word lists; returns ref-index -> hyp-index for confident pairs."""
    n, m = len(ref), len(hyp)
    NEG = float('-inf')
    prev = [0.0] + [gap * j for j in range(1, m + 1)]
    back = []
    for i in range(1, n + 1):
        cur = [gap * i] + [0.0] * m
        row = bytearray(m + 1); row[0] = 2
        ri = ref[i - 1]
        for j in range(1, m + 1):
            s = sim(ri, hyp[j - 1])
            d = prev[j - 1] + (2 * s - 0.85)          # a good match pays, a poor one costs
            u = prev[j] + gap
            l = cur[j - 1] + gap
            if d >= u and d >= l: cur[j] = d; row[j] = 1
            elif u >= l:          cur[j] = u; row[j] = 2
            else:                 cur[j] = l; row[j] = 3
        back.append(row); prev = cur
    pairs = {}
    i, j = n, m
    while i > 0 and j > 0:
        step = back[i - 1][j]
        if step == 1:
            if sim(ref[i - 1], hyp[j - 1]) >= floor: pairs[i - 1] = j - 1
            i -= 1; j -= 1
        elif step == 2: i -= 1
        else: j -= 1
    return pairs

# ---------------------------------------------------------------- main

def transcribe(path, model_name, chunk=90.0, overlap=4.0, beam=5):
    """
    Word-level transcript of the vocal stem, a chunk at a time.

    Handing the whole track to the model at once is how this gets killed: a 5:09 song took the process
    past 8 GB and the kernel ended it, with no error to catch — just a dead step. Ninety seconds at a
    time keeps the footprint flat however long the song is, and the chunks overlap so a word sitting on
    a boundary is not lost. The overlap transcribes some words twice; a word starting at a time already
    covered is dropped, which is safe because words only ever move forward.
    """
    from faster_whisper import WhisperModel
    import tempfile
    dur = float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration',
                                '-of', 'csv=p=0', path], capture_output=True, text=True).stdout.strip() or 0)
    model = WhisperModel(model_name, device='cpu', compute_type='int8')
    out, t0 = [], 0.0
    while t0 < max(dur, 1.0):
        span = min(chunk, max(0.0, dur - t0)) + (overlap if t0 + chunk < dur else 0.0)
        if span <= 0.2: break
        tmp = tempfile.mktemp(suffix='.wav')
        subprocess.run(['ffmpeg', '-v', 'quiet', '-y', '-ss', f'{t0:.3f}', '-t', f'{span:.3f}',
                        '-i', path, '-ac', '1', '-ar', '16000', tmp], check=False)
        try:
            segs, _ = model.transcribe(tmp, word_timestamps=True, vad_filter=True, beam_size=beam,
                                       condition_on_previous_text=False)
            for s in segs:
                for w in (s.words or []):
                    t = norm(w.word)
                    if not t: continue
                    st = float(w.start) + t0
                    if out and st <= out[-1]['t'] + 0.05: continue      # already heard, in the overlap
                    out.append({'w': t, 't': st, 'e': float(w.end) + t0, 'p': float(w.probability or 0)})
        finally:
            try: os.unlink(tmp)
            except OSError: pass
        t0 += chunk
    return out

def bar_at(bar_times, t):
    """The bar a moment falls in, as a float so we can round toward the downbeat the singer is on."""
    if t <= bar_times[0]: return 0.0
    for i in range(1, len(bar_times)):
        if t < bar_times[i]:
            span = bar_times[i] - bar_times[i - 1]
            return (i - 1) + (t - bar_times[i - 1]) / max(1e-6, span)
    return float(len(bar_times) - 1)

def main():
    args = [a for a in sys.argv[1:]]
    write = '--write' in args; args = [a for a in args if a != '--write']
    model = 'large-v3'
    if '--model' in args: k = args.index('--model'); model = args[k + 1]; del args[k:k + 2]
    # Memory, not accuracy, is what stops this on a long song: the kernel kills the process and there
    # is nothing to catch. Smaller chunks and a narrower beam are the knobs that bring it back.
    chunk = 90.0
    if '--chunk' in args: k = args.index('--chunk'); chunk = float(args[k + 1]); del args[k:k + 2]
    beam = 5
    if '--beam' in args: k = args.index('--beam'); beam = int(args[k + 1]); del args[k:k + 2]
    outjson = None
    if '--json' in args: k = args.index('--json'); outjson = args[k + 1]; del args[k:k + 2]

    if not args: raise SystemExit(__doc__)
    path = args[0]
    if not os.path.exists(path): path = f'{ROOT}/songs/{args[0]}.json'
    song = json.load(open(path))
    a = song.get('audio') or {}
    bt = a.get('barTimes')
    if not bt: raise SystemExit(f'{song["title"]}: no bar times yet — this song is still on the click track.')
    voc = f'{ROOT}/local/audio/{song["id"]}/vocals.mp3'
    if not os.path.exists(voc): raise SystemExit('no vocal stem at ' + voc)

    # --- the lines we are placing, flattened, in the order they are sung
    rows = []           # {sec, row, text, words}
    for si, sec in enumerate(song['sections']):
        for ri, r in enumerate(rows_of(sec)):
            rows.append({'sec': si, 'row': ri, 'text': r['text'], 'words': words_of(r['text'])})
    sung = [r for r in rows if r['words']]
    if not sung: raise SystemExit('no typed words in this chart yet')

    ref, owner = [], []
    for r in sung:
        for w in r['words']: ref.append(w); owner.append(r)

    print(f'{song["title"]}  —  {len(sung)} lines, {len(ref)} words typed')
    # Transcribing is the expensive step — fifteen minutes on a five-minute song — and re-running the
    # *alignment* after a chart is re-cut is something you want to do freely. The transcript depends
    # only on the vocal stem and the model, so it is kept and reused; --refresh throws it away.
    cache = heard_path(song['id'], model)
    hyp = None
    if os.path.exists(cache) and '--refresh' not in sys.argv:
        try:
            c = json.load(open(cache))
            if c.get('stem_mtime') == int(os.path.getmtime(voc)): hyp = c['words']
        except Exception: hyp = None
        if hyp: print(f'  transcript: {len(hyp)} words heard (kept from an earlier listen)')
    if hyp is None:
        hyp = transcribe(voc, model, chunk=chunk, beam=beam)
        print(f'  transcript: {len(hyp)} words heard')
        try: json.dump({'stem_mtime': int(os.path.getmtime(voc)), 'model': model, 'words': hyp},
                       open(heard_path(song['id'], model, write=True), 'w'))
        except OSError: pass
    pairs = align(ref, [h['w'] for h in hyp])
    print(f'  matched {len(pairs)}/{len(ref)} words ({100*len(pairs)//max(1,len(ref))}%)')

    # --- each line is anchored by the first of its own words that we actually matched,
    #     walked back by the words in front of it that we didn't
    k = 0
    for r in sung:
        n = len(r['words']); hit = None
        r['wt'] = [None] * n
        for off in range(n):
            if k + off in pairs: r['wt'][off] = hyp[pairs[k + off]]['t']
        for off in range(n):
            if k + off in pairs:
                h = hyp[pairs[k + off]]
                dur = (h['e'] - h['t']) or 0.25
                hit = {'t': h['t'] - off * dur, 'off': off, 'word': r['words'][off], 'heard': h['w']}
                break
        r['anchor'] = hit
        k += n
    got = [r for r in sung if r['anchor']]
    print(f'  {len(got)}/{len(sung)} lines heard directly; {len(sung)-len(got)} interpolated')
    # A sanity check that costs nothing: singers come in on or just before a downbeat. If these
    # anchors are really where the words are, most of them sit close to a bar line. If they are
    # scattered evenly through the bar, either the alignment or the bar grid is wrong — and the
    # chart should not be rewritten on that evidence.
    if got:
        # Compare against chance rather than a fixed threshold. Anchors thrown at random sit a quarter
        # of a bar from the nearest bar line on average, and an eighth of a bar from the nearest beat.
        # Real singing comes in on the beat, so the measured averages should be well under those.
        pos = [bar_at(bt, r['anchor']['t']) for r in got]
        d_bar = sum(abs(((p + 0.5) % 1) - 0.5) for p in pos) / len(pos)
        d_bt = sum(abs(((p * 4 + 0.5) % 1) - 0.5) / 4 for p in pos) / len(pos)
        score = d_bt / 0.125                     # 0 = dead on the beat, 1 = no better than chance
        print(f'  on the grid: {d_bar:.3f} bars from the nearest downbeat (chance 0.250),'
              f' {d_bt*4:.3f} beats from the nearest beat (chance 0.500)')
        print('  ' + ('solid — the words and the bar grid agree' if score <= 0.65 else
                      'usable, but worth a listen' if score <= 0.85 else
                      'NOT TRUSTWORTHY — this is no better than chance, leaving the chart alone'))
        if score > 0.85 and write:
            print('  refusing to write: the words and the bar grid do not agree'); return

    # --- monotonic: a line can never start before the one above it
    last = -1e9
    for r in sung:
        if r['anchor']:
            if r['anchor']['t'] < last: r['anchor'] = None      # out of order = a mis-match, drop it
            else: last = r['anchor']['t']
    for i, r in enumerate(sung):
        if r['anchor']: continue
        p = next((sung[j] for j in range(i - 1, -1, -1) if sung[j]['anchor']), None)
        n = next((sung[j] for j in range(i + 1, len(sung)) if sung[j]['anchor']), None)
        if p and n:
            gapn = sung.index(n) - sung.index(p)
            r['t'] = p['anchor']['t'] + (n['anchor']['t'] - p['anchor']['t']) * (i - sung.index(p)) / gapn
        elif p: r['t'] = p['anchor']['t'] + 4.0
        elif n: r['t'] = max(0.0, n['anchor']['t'] - 4.0)
        else:   r['t'] = 0.0
        r['guessed'] = True
    for r in sung:
        if r['anchor']: r['t'] = r['anchor']['t']

    # --- times to bars, then bars to sheetBars per section
    sec_bars = []
    off = 0
    for sec in song['sections']:
        n = len(sec['bars']) * int(sec.get('repeat', 1) or 1)
        sec_bars.append((off, n)); off += n

    report, changes = [], {}
    for si, sec in enumerate(song['sections']):
        rws = rows_of(sec)
        chord_rows = [i for i, r in enumerate(rws) if r['chords'].strip()]
        if not chord_rows or not isinstance(sec.get('sheetBars'), list) or len(sec['sheetBars']) != len(chord_rows):
            continue
        start, n = sec_bars[si]
        # the bar each chord row should start on
        want, spill = [], []
        for ci, ri in enumerate(chord_rows):
            r = next((x for x in sung if x['sec'] == si and x['row'] == ri), None)
            if r is None: want.append(None); continue
            b = bar_at(bt, r['t']) - start
            # A line whose words are sung outside the bars this section owns is not a timing problem,
            # it is a structure problem: the section starts or ends in the wrong place, or there is an
            # instrumental in here that the chart does not know about.
            if r['anchor'] and (b < -0.6 or b > n - 0.4): spill.append((r['text'], round(b, 1)))
            want.append(max(0, min(n - 1, int(round(b)))))
        if not any(w is not None for w in want): continue
        # fill the rows with no words of their own between their neighbours
        for i in range(len(want)):
            if want[i] is not None: continue
            p = next((want[j] for j in range(i - 1, -1, -1) if want[j] is not None), None)
            q = next((want[j] for j in range(i + 1, len(want)) if want[j] is not None), None)
            if p is not None and q is not None:
                pi = max(j for j in range(i) if want[j] is not None)
                qi = min(j for j in range(i + 1, len(want)) if want[j] is not None)
                want[i] = int(round(p + (q - p) * (i - pi) / (qi - pi)))
            elif p is not None: want[i] = p + 1
            elif q is not None: want[i] = max(0, q - 1)
            else: want[i] = 0
        # strictly increasing, and every row has to fit before the section ends
        for i in range(1, len(want)):
            if want[i] <= want[i - 1]: want[i] = want[i - 1] + 1
        for i in range(len(want) - 1, -1, -1):
            cap = n - (len(want) - i)
            if want[i] > cap: want[i] = cap
        for i in range(1, len(want)):
            if want[i] <= want[i - 1]: want[i] = want[i - 1] + 1
        lead = want[0]
        bars = [(want[i + 1] if i + 1 < len(want) else n) - want[i] for i in range(len(want))]
        bars[0] += lead                                   # sheetBars sums to the section length; lead is separate
        old = list(sec['sheetBars']); oldlead = int(sec.get('sheetLead') or 0)
        # Never re-place lines inside a section whose own words are sung outside it. The words are
        # right and the boundary is wrong, so squeezing them into these bars would only make the
        # chart confidently incorrect. Flag it for a look instead.
        if (bars != old or lead != oldlead) and not spill:
            changes[si] = {'sheetBars': bars, 'sheetLead': lead}
        guessed = [x['text'] for x in sung if x['sec'] == si and x.get('guessed')]
        report.append({'section': sec['name'], 'was': old, 'now': bars, 'lead': lead, 'wasLead': oldlead,
                       'moved': bars != old or lead != oldlead, 'unheard': guessed, 'spill': spill,
                       'bars': n})

    for r in report:
        flag = '   ' if not r['moved'] else '-> '
        print(f'  {flag}{r["section"]:<16} {r["was"]}' + (f' lead {r["wasLead"]}' if r['wasLead'] else '')
              + (f'   ==>  {r["now"]} lead {r["lead"]}' if r['moved'] else ''))
        for u in r['unheard']: print(f'        ? not heard: "{u}"')
        if r['spill']: print(f'        (left alone — the boundary is what is wrong here, not the lines)')
        for txt, b in r['spill']:
            where = 'before this section starts' if b < 0 else f'{b - r["bars"]:+.1f} bars past its end'
            print(f'        !! STRUCTURE: "{txt}" is sung at bar {b:+.1f} of {r["bars"]} — {where}')

    # Where is someone singing that the chart says nobody is? Runs of transcript that no typed line
    # claimed, landing in a section with no words of its own, are the "this is a verse, actually it is
    # a solo" cases — or a whole line you never typed.
    claimed = set(pairs.values())
    runs, cur = [], []
    for j, h in enumerate(hyp):
        if j in claimed:
            if len(cur) >= 4: runs.append(cur)
            cur = []
        else: cur.append(j)
    if len(cur) >= 4: runs.append(cur)
    if runs:
        print('  singing the chart does not account for:')
        for run in runs:
            t0, t1 = hyp[run[0]]['t'], hyp[run[-1]]['e']
            b0 = bar_at(bt, t0)
            sec_i = next((i for i, (st, ln) in enumerate(sec_bars) if st <= b0 < st + ln), None)
            nm = song['sections'][sec_i]['name'] if sec_i is not None else 'past the end'
            words = ' '.join(hyp[j]['w'] for j in run[:12])
            print(f'    bar {b0:6.1f}  {t0:6.1f}-{t1:.1f}s  [{nm}]  "{words}"')

    if outjson:
        json.dump({'song': song['id'], 'report': report,
                   'lines': [{'sec': song['sections'][r['sec']]['name'], 'secIdx': r['sec'], 'row': r['row'],
                              'text': r['text'], 't': round(r['t'], 2), 'heard': bool(r['anchor']),
                              'words': r['words'],
                              'wt': [None if x is None else round(x, 2) for x in r['wt']]} for r in sung]},
                  open(outjson, 'w'), indent=1)
    if write and changes:
        for si, ch in changes.items():
            song['sections'][si]['sheetBars'] = ch['sheetBars']
            if ch['sheetLead']: song['sections'][si]['sheetLead'] = ch['sheetLead']
            else: song['sections'][si].pop('sheetLead', None)
        song['rev'] = (song.get('rev') or 0) + 1
        json.dump(song, open(path, 'w'), indent=1)
        print(f'  written: {len(changes)} sections changed, rev {song["rev"]}')
    elif write:
        print('  nothing to change — the chart already matches what is sung')

if __name__ == '__main__':
    main()
