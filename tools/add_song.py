#!/usr/bin/env python3
"""StageDrums: turn a recording and a chord sheet into a finished, synced song. One command.

    add_song.py song.mp3 sheet.txt --id black-keys-lonely-boy \
                --title "Lonely Boy" --artist "The Black Keys" [--bpm 165] [--capo 2] [--no-drums]

Eight steps, always the same, always in this order:

    1 separate   two model architectures, one pass each
    2 encode     stems into local/audio/<id>/, guitar and piano split out of "other"
    3 grid       bar times measured off the drum stem
    4 chart      the chord sheet becomes sections, through the app's own parser
    5 transcribe the vocal stem, with a time on every word
    6 structure  section lengths set by where the singing actually moves
    7 place      each lyric line on the bar its own first word is sung
    8 bundle     rebuild songs/index.json, the one file the app loads

Every step writes a marker and is skipped if its output already exists, so a crash costs you one
step rather than the song: run the same command again and it picks up. Steps are run one at a time
on purpose — the separator and the transcriber together will exhaust a small machine and take each
other down with them.

    --from N / --only N     run from, or only, step N
    --redo                  ignore what is already done
    --json                  one JSON object per line on stderr, for a UI to read
"""
import sys, os, re, json, subprocess, shutil, time, argparse, glob
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sd_common import aligned_path, heard_path, bar_at as _bar_at_common

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tools'))

STEPS = [
    # The chord sheet is read first: it needs nothing but the text, the encoder needs the song file
    # it produces, and the grid needs its bar count as a check on the beat tracker.
    ('chart',     0.01, 'reading the chord sheet'),
    ('separate',  0.62, 'splitting the recording into stems'),
    ('encode',    0.06, 'encoding the stems'),
    ('grid',      0.05, 'measuring the bar grid'),
    ('transcribe',0.18, 'listening for the words'),
    ('structure', 0.02, 'setting the section lengths'),
    ('place',     0.05, 'placing the lines'),
    ('lineup',    0.08, 'lining the chart up with the record'),
    ('bundle',    0.01, 'rebuilding the library'),
]

class Progress:
    """A bar for a person, and a JSON line for a UI. Steps carry different weights because
    separation is most of the wall time and a bar that jumps 1/8 per step tells you nothing."""
    def __init__(self, machine=False, width=34):
        self.machine, self.width = machine, width
        self.done = 0.0
        self.i, self.name, self.weight, self.t0 = -1, '', 0.0, time.time()
    def step(self, i):
        if self.i >= 0: self.done += self.weight
        self.i = i; self.name, self.weight, self.label = STEPS[i][0], STEPS[i][1], STEPS[i][2]
        self.draw(0.0)
    def draw(self, frac, note=''):
        p = min(1.0, self.done + self.weight * max(0.0, min(1.0, frac)))
        if self.machine:
            sys.stderr.write(json.dumps({'step': self.i + 1, 'of': len(STEPS), 'name': self.name,
                                         'label': self.label, 'progress': round(p, 4),
                                         'note': note, 'elapsed': round(time.time() - self.t0)}) + '\n')
            sys.stderr.flush(); return
        filled = int(self.width * p)
        bar = '#' * filled + '.' * (self.width - filled)
        el = int(time.time() - self.t0)
        line = f'\r [{bar}] {p*100:5.1f}%  {self.i+1}/{len(STEPS)} {self.label:<38}{note:<22} {el//60}:{el%60:02d}'
        sys.stderr.write(line[:150]); sys.stderr.flush()
    def say(self, msg):
        sys.stderr.write('\r' + ' ' * 148 + '\r' + msg + '\n'); sys.stderr.flush()
    def finish(self):
        self.done = 1.0; self.draw(0.0); sys.stderr.write('\n')

def run(cmd, pr=None, pat=None):
    """Run a child process, optionally turning a percentage it prints into bar movement."""
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                         text=True, bufsize=1, errors='replace')
    tail = []
    for line in p.stdout:
        tail.append(line.rstrip()); tail[:] = tail[-25:]
        if pr and pat:
            m = None
            for m in re.finditer(pat, line): pass
            if m:
                try: pr.draw(float(m.group(1)) / 100.0, m.group(2) if m.lastindex and m.lastindex >= 2 else '')
                except Exception: pass
    p.wait()
    if p.returncode != 0:
        raise SystemExit('\n'.join(['step failed: ' + ' '.join(cmd[:3])] + tail))
    return '\n'.join(tail)

# ---------------------------------------------------------------- steps

MODELS = ['htdemucs', 'hdemucs_mmi']

def separate(a, work, pr):
    """Demucs names its output folder after the input file and nests it under the model name.
    prepare_song.py looks for <work>/ens/<anything>/<name>/, so flatten it once here rather than
    discovering the mismatch again on the next song."""
    os.makedirs(work, exist_ok=True)
    name = a.stem
    src = f'{work}/{name}.mp3'
    if not os.path.exists(src): shutil.copy(a.audio, src)
    jobs = [(m, f'{work}/ens/{m}') for m in MODELS] + [('htdemucs_6s', f'{work}/out')]
    for n, (model, out) in enumerate(jobs):
        if os.path.exists(f'{out}/{name}/vocals.wav') or os.path.exists(f'{out}/{model}/{name}/vocals.wav'):
            pr.draw((n + 1) / len(jobs), f'{model} already done')
        else:
            base = n / len(jobs)
            class Sub:
                def draw(s, f, note=''): pr.draw(base + f / len(jobs), f'{model} {int(f*100)}%')
            # hdemucs_mmi holds the whole track in memory at once and a seven-minute song is enough
            # to have it killed on a small box. Segmenting costs a little quality at the seams and
            # saves the run. The transformer models chunk themselves and must not be segmented past
            # the length they were trained on, so they are left alone.
            cmd = ['python3', '-m', 'demucs', '-n', model, '--overlap', '0.15', '-o', out, src]
            if model == 'hdemucs_mmi': cmd[5:5] = ['--segment', '20']   # after the model name, not before it
            run(cmd, Sub(), r'(\d+)%\|')
        deep = f'{out}/{model}/{name}'
        if os.path.isdir(deep) and out.endswith(model):
            shutil.rmtree(f'{out}/{name}', ignore_errors=True)
            shutil.move(deep, f'{out}/{name}')
            try: os.rmdir(f'{out}/{model}')
            except OSError: pass
    pr.draw(1.0)

def encode(a, work, pr):
    run(['python3', f'{ROOT}/tools/prepare_song.py', song_path(a), work, a.stem])
    pr.draw(1.0)

def grid(a, work, pr):
    out = f'{work}/grid.json'
    if not os.path.exists(out):
        # Prefer the raw separation output, but fall back to the encoded stems: the raw files are
        # cleared once a song is finished, and re-measuring a grid should not mean separating again.
        d = f'{ROOT}/local/audio/{a.id}'
        drums = f'{work}/final/drums.wav' if os.path.exists(f'{work}/final/drums.wav') else f'{d}/drums.mp3'
        harm = next((p for p in (f'{work}/final/other.wav', f'{d}/other.mp3', f'{d}/guitar.mp3', f'{d}/bass.mp3')
                     if os.path.exists(p)), drums)
        run(['python3', f'{ROOT}/tools/grid.py', drums, harm, out])
    g = json.load(open(out))
    bt = g['barTimes']
    # The beat tracker starts where the drums start. A song that opens on a guitar figure would lose
    # those bars off the front of the chart, so carry the grid back to the top at the same spacing.
    step = (bt[-1] - bt[0]) / max(1, len(bt) - 1)
    raw = len(bt) - 1
    # Carry the grid back to the top for a pickup or a short lead-in, but no further. When the first
    # downbeat is twenty seconds in, the tracker did not miss a bar — it missed an entire intro, and
    # inventing a dozen bars over it is a guess that also wrecks the bar count the halving check
    # below depends on. Helplessness Blues gained twelve invented bars and was then halved to 64 bpm.
    pre, t = [], bt[0] - step
    while t > step * 0.06 and len(pre) < 4: pre.append(round(t, 3)); t -= step
    bt = sorted(pre) + bt
    s = json.load(open(song_path(a)))
    # Beat trackers halve and double. The chord sheet is an independent count of the same song, and
    # while it is never exact, it is never out by a factor of two either — so a measured grid with
    # twice (or half) the chart's bars is the tracker latching onto eighths (or half-bars), not a
    # song in an unusual meter. Rooster measured 225 bars at 145 bpm against a 103-bar chart.
    charted = s.get('chartBars') or sum(len(x['bars']) * int(x.get('repeat', 1) or 1) for x in s.get('sections', []))
    note = ''
    bpm_of = lambda st: 4 * 60 / st
    # The tempo you gave at ingest is a human listening to the song, which is a weak signal but an
    # independent one — and the tracker's failures are almost always a clean factor of two. Wet Sand
    # measured 174 against an estimate of 92; the bar count could not catch it because the sheet's
    # own count was inflated.
    if a.bpm and abs(bpm_of(step) / (2.0 * a.bpm) - 1) < 0.12 and bpm_of(step * 2) >= 55:
        bt = bt[::2]; step *= 2
        note = f' (halved: {bpm_of(step/2):.0f} against your estimate of {a.bpm})'
    elif a.bpm and abs(bpm_of(step) / (0.5 * a.bpm) - 1) < 0.12 and bpm_of(step / 2) <= 200:
        mid = [(bt[i] + bt[i + 1]) / 2 for i in range(len(bt) - 1)]
        bt = sorted(bt + [round(m, 3) for m in mid]); step /= 2
        note = f' (doubled: {bpm_of(step*2):.0f} against your estimate of {a.bpm})'
    elif charted >= 8:
        ratio = raw / charted          # the tracker's own count, before anything was prepended
        # The correction only applies if it lands somewhere a person would actually count. Wake Up
        # measured 154 bars at 82 bpm against an 85-bar chart — a ratio of 1.8 — but halving it gives
        # 41 bpm, a bar nearly six seconds long. Nobody counts that; the chart was simply written
        # compactly. A bar count from a sheet is a weak signal, and it does not get to overrule the
        # difference between a plausible tempo and an absurd one.
        if 1.7 <= ratio <= 2.4 and bpm_of(step * 2) >= 55:
            bt = bt[::2]; step *= 2; note = ' (halved: the tracker was counting eighths)'
        elif 0.42 <= ratio <= 0.6 and bpm_of(step / 2) <= 200:
            mid = [(bt[i] + bt[i + 1]) / 2 for i in range(len(bt) - 1)]
            bt = sorted(bt + [round(m, 3) for m in mid]); step /= 2
            note = ' (doubled: the tracker was counting two bars as one)'
        elif step > 3.6 and bpm_of(step / 2) <= 180:
            # A bar longer than three and a half seconds means a quarter note under 66 bpm. Almost
            # nothing with drums on it is that slow; the tracker has counted two bars as one.
            # Helplessness Blues measured 64 bpm this way when it is nearer 128.
            mid = [(bt[i] + bt[i + 1]) / 2 for i in range(len(bt) - 1)]
            bt = sorted(bt + [round(m, 3) for m in mid]); step /= 2
            note = ' (doubled: a bar that long is the tracker counting two as one)'
        elif 1.7 <= ratio <= 2.4 or 0.42 <= ratio <= 0.6:
            note = f' (chart and recording differ by about 2x, but correcting it would mean {bpm_of(step*2 if ratio>1 else step/2):.0f} bpm — left alone)'
    s.setdefault('audio', {})['barTimes'] = bt
    s['bpm'] = max(40, min(220, round(4 * 60 / step)))
    json.dump(s, open(song_path(a), 'w'), indent=1)
    pr.say(f'   grid: {len(bt)-1} bars at {s["bpm"]} bpm, first downbeat {bt[0]:.2f}s'
           + (f', chart says {charted}' if charted else '') + note)
    pr.draw(1.0)

def song_path(a): return f'{ROOT}/songs/{a.slug}.json'

def chart(a, work, pr):
    if not (os.path.exists(song_path(a)) and json.load(open(song_path(a))).get('sections')):
        run(['node', f'{ROOT}/tools/ingest.js', a.sheet, a.id, a.title, a.artist, str(a.bpm), a.groove, '--write'])
    # Remember the sheet's own bar count before anything re-cuts the sections. The grid uses it as an
    # independent check on the beat tracker, and once structure.py has reshaped the chart to match a
    # measurement, the chart can no longer check that measurement — re-running the grid then compares
    # the tracker against itself. Helplessness Blues halved a correct 128 bpm grid to 64 that way.
    s = json.load(open(song_path(a)))
    if 'chartBars' not in s:
        s['chartBars'] = sum(len(x['bars']) * int(x.get('repeat', 1) or 1) for x in s['sections'])
        json.dump(s, open(song_path(a), 'w'), indent=1)
    pr.draw(1.0)

def transcribe(a, work, pr):
    out = aligned_path(a.slug, write=True)
    if not os.path.exists(out):
        run(['python3', f'{ROOT}/tools/align_words.py', a.slug, '--json', out])
    d = json.load(open(out))
    heard = sum(1 for l in d['lines'] if l['heard'])
    pr.say(f'   heard {heard}/{len(d["lines"])} lines ({100*heard//max(1,len(d["lines"]))}%)')
    pr.draw(1.0)

def structure(a, work, pr):
    al = aligned_path(a.slug)
    txt = run(['python3', f'{ROOT}/tools/structure.py', a.slug, al, '--write'])
    for line in txt.split('\n'):
        if 'bars' in line and ('+' in line or '-' in line): pr.say('   ' + line.strip())
    # structure.py seeds an even spread; the placing step needs one entry per chord row to work on
    pr.draw(1.0)

def place(a, work, pr):
    run(['python3', f'{ROOT}/tools/apply_sync.py', '--write', a.slug])
    # chords carried into any section whose lines had none of their own
    run(['python3', f'{ROOT}/tools/chart_chords.py', a.slug, '--times', aligned_path(a.slug), '--write'])
    pr.draw(1.0)

def tidy(work, pr):
    """Raw separation output is a gigabyte a song and is dead weight once the stems are encoded.
    Clearing it as we go is what keeps a long queue from filling the disk halfway through."""
    import shutil
    for sub in ('ens', 'out', 'final', 'split', 'ds'):
        d = os.path.join(work, sub)
        if os.path.isdir(d): shutil.rmtree(d, ignore_errors=True)
    m = os.path.join(work, '.done')
    if os.path.exists(m):
        keep = [x for x in open(m).read().split() if x not in ('separate', 'encode')]
        open(m, 'w').write(' '.join(keep))
    pr.say('   cleared the raw separation files')

def bundle(a, work, pr):
    # Re-reading a chord sheet writes a fresh song file and drops the audio block with it, leaving a
    # song silent while its stems sit on disk. Cheap to check, and it costs an evening to notice.
    run(['python3', f'{ROOT}/tools/relink_stems.py', a.slug, '--write'])
    # The bars the drummer actually filled, for the app to borrow when a held section turns around.
    # This was a separate tool for months and 34 of 54 songs never got it; it belongs here, after the
    # chart's final shape is settled, so a fill is never picked from inside a recorded fade.
    if not a.no_drums:
        try: run(['python3', f'{ROOT}/tools/find_fills.py', a.slug, '--write'])
        except SystemExit: pr.say('   fills: skipped (no drum stem)')
    txt = run(['python3', f'{ROOT}/tools/build_index.py'])
    pr.say('   ' + txt.split('\n')[0])
    tidy(work, pr)
    pr.draw(1.0)

def lineup(a, work, pr):
    # The sheet's sections, laid on the record as a whole: sung lines, All-In-One's section map of the full mix,
    # the voice and the chords, adding the sections the sheet leaves out (tools/line_up.py). All-In-One also
    # re-measures the bar grid from a trained beat tracker. Without it installed, the chart is still laid out on
    # the librosa grid.
    try:
        import allin1  # noqa: F401
        run(['python3', f'{ROOT}/tools/aio/batch.py', a.slug])
        run(['python3', f'{ROOT}/tools/regrid.py', a.slug])
    except (Exception, SystemExit) as e:
        pr.say(f'   All-In-One not available here ({type(e).__name__}) — laying the chart out on the measured grid only')
    txt = run(['python3', f'{ROOT}/tools/line_up.py', a.slug, '--write'])
    for l in txt.strip().split('\n')[-12:]: pr.say('   ' + l)
    pr.draw(1.0)

FUNCS = dict(separate=separate, encode=encode, grid=grid, chart=chart,
             transcribe=transcribe, structure=structure, place=place, lineup=lineup, bundle=bundle)

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('audio'); ap.add_argument('sheet')
    ap.add_argument('--id', required=True); ap.add_argument('--title', required=True)
    ap.add_argument('--artist', default=''); ap.add_argument('--bpm', type=int, default=120)
    ap.add_argument('--groove', default='rock'); ap.add_argument('--capo', type=int, default=0)
    ap.add_argument('--no-drums', action='store_true')
    ap.add_argument('--work', default=None)
    ap.add_argument('--from', dest='start', type=int, default=1)
    ap.add_argument('--only', type=int, default=0)
    ap.add_argument('--redo', action='store_true')
    ap.add_argument('--json', action='store_true')
    a = ap.parse_args()
    a.slug = a.id                     # songs/<id>.json — one name for the song everywhere
    work = a.work or f'/tmp/work/{a.id}'
    a.stem = os.path.basename(work.rstrip('/'))
    marks = f'{work}/.done'
    os.makedirs(work, exist_ok=True)
    done = set(open(marks).read().split()) if os.path.exists(marks) and not a.redo else set()

    pr = Progress(a.json)
    pr.say(f'{a.title} — {a.artist}' if a.artist else a.title)
    for i, (name, _, label) in enumerate(STEPS):
        pr.step(i)
        # --from and --only are how you re-run a step on purpose, so they beat the "already done"
        # markers; without that, asking to redo step 5 quietly does nothing.
        forced = (a.only and i + 1 == a.only) or (a.start > 1 and i + 1 >= a.start)
        if (a.only and i + 1 != a.only) or (i + 1 < a.start) or (name in done and not a.redo and not forced):
            pr.draw(1.0, 'already done'); continue
        FUNCS[name](a, work, pr)
        done.add(name); open(marks, 'w').write(' '.join(sorted(done)))
    pr.finish()

    s = json.load(open(song_path(a)))
    if a.capo: s['capo'] = a.capo
    if a.no_drums:
        for sec in s['sections']: sec['groove'] = 'silence'; sec['fill'] = False; sec['crash'] = False
        s['noDrums'] = True
    if a.capo or a.no_drums:
        json.dump(s, open(song_path(a), 'w'), indent=1)
        run(['python3', f'{ROOT}/tools/build_index.py'])
    bars = sum(len(x['bars']) * int(x.get('repeat', 1) or 1) for x in s['sections'])
    print(f'{s["title"]}: {len(s["sections"])} sections, {bars} bars, '
          f'{len(s["audio"]["barTimes"])-1} measured, {s["bpm"]} bpm — songs/{a.slug}.json')
    notes = review(a, s)
    for line in notes: print('  ! ' + line)
    # Carry the verdict into the song itself, so the app can tell you before a show which charts are
    # measured and which are still somebody's guess. A note here is the pipeline saying "I could not
    # settle this" — it is not an error, and the song is perfectly playable either way.
    al = aligned_path(a.slug)
    heard = None
    if os.path.exists(al):
        d = json.load(open(al))
        heard = round(sum(1 for l in d['lines'] if l['heard']) / max(1, len(d['lines'])), 2)
    s = json.load(open(song_path(a)))
    s['check'] = {'heard': heard, 'notes': notes, 'on': time.strftime('%Y-%m-%d')}
    json.dump(s, open(song_path(a), 'w'), indent=1)
    run(['python3', f'{ROOT}/tools/build_index.py'])

def review(a, s):
    """What the machine could not settle. Everything else in this pipeline is mechanical; these are
    the four places a song actually needs an ear, so they get said out loud instead of decided
    quietly. An empty list means the song is as measured as it can be."""
    out = []
    al = aligned_path(a.slug)
    if os.path.exists(al):
        d = json.load(open(al))
        heard = sum(1 for l in d['lines'] if l['heard'])
        rate = heard / max(1, len(d['lines']))
        if rate < 0.55:
            out.append(f'only {100*rate:.0f}% of the words were found — the line placement was left '
                       f'as the sheet had it, not measured. Worth doing by hand on the Sync page.')
        elif rate < 0.75:
            out.append(f'{100*rate:.0f}% of the words were found — usable, but give it one listen.')
    # A chart that does not add up to the recording will either run past the end or finish early.
    bt = (s.get('audio') or {}).get('barTimes') or []
    charted = sum(len(x['bars']) * int(x.get('repeat', 1) or 1) for x in s.get('sections', []))
    if bt and charted:
        d = charted - (len(bt) - 1)
        if abs(d) >= max(4, 0.08 * charted):
            out.append(f'the chart is {charted} bars and the recording is {len(bt)-1} — '
                       + (f'{d} bars of chart with no song under them' if d > 0
                          else f'the song runs {-d} bars past the end of the chart')
                       + '. The section lengths need settling before this one is stage-ready.')
    # A section that came out several times longer than the sheet said is not a measurement, it is
    # the chart missing something: the recording has an outro, a repeat or an instrumental that was
    # never written down, and the last section it could see swallowed it. Sleeping In's final chorus
    # came out 58 bars against a 4-bar chart.
    try:
        from align_words import rows_of
        swollen = []
        for sec in s.get('sections', []):
            rows = len([r for r in rows_of(sec) if r['chords'].strip()])
            n = len(sec['bars']) * int(sec.get('repeat', 1) or 1)
            if rows and n >= 16 and n > rows * 6:
                swollen.append(f'{sec["name"]} ({n} bars for {rows} lines)')
        if swollen:
            out.append('these ran far longer than the sheet describes, so the recording probably has '
                       'a repeat or an instrumental the chart is missing: ' + ', '.join(swollen))
    except Exception: pass
    # sections whose length nobody could measure: no words of their own
    guessed = [sec['name'] for sec in s['sections']
               if not str(sec.get('lyrics') or '').strip() and len(sec['bars']) >= 4]
    if guessed:
        out.append('length interpolated, not measured (no words to go on): ' + ', '.join(guessed))
    # a charted key that disagrees with the recording is not an error the pipeline would trip over
    try:
        if getattr(a, 'skip_key', False): raise RuntimeError('skipped')
        txt = subprocess.run(['python3', f'{ROOT}/tools/audit_key.py', a.slug],
                             capture_output=True, text=True, timeout=300).stdout
        for line in txt.split('\n'):
            if re.search(r'(mismatch|off by|semitone|disagree)', line, re.I): out.append(line.strip())
    except Exception: pass
    # bar 1 on the song's real downbeat: a count-in ends on it, so a bar 1 a beat out feels like the whole song is
    try:
        sys.path.insert(0, f'{ROOT}/tools'); from check_downbeat import notes as downbeat_notes
        out += downbeat_notes(s)
    except Exception: pass
    # sheet lines the parser could not classify are the usual cause of a mangled chart
    raw = open(a.sheet, errors='replace').read().split('\n') if getattr(a, 'sheet', None) else []
    odd = [l.strip() for l in raw if re.match(r'^[\s|]*[A-G][#b]?[^\s]*(\s+[/0-9x|+]+){3,}\s*$', l)]
    if odd:
        out.append('lines in the sheet that look like strum counts, not chords: '
                   + '; '.join(odd[:2]) + (' …' if len(odd) > 2 else ''))
    return out

if __name__ == '__main__':
    main()
