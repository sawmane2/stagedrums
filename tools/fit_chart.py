#!/usr/bin/env python3
"""StageDrums: lay a chart out on its recording, adding the sections the chord sheet left out.

A chord sheet is someone's memory of a song. It writes the verse once, forgets the intro, calls a 16-bar solo
"solo", and stops at the last chorus. Played against the record, every one of those slides the chart: Less Than
Love's sheet starts on Verse 1 over a 15-bar intro, so every line lit up 15 bars early.

This lays each section on the record using everything we can hear:

  sung lines    each heard line (align_words.py) pins its section: the section starts on the bar its first line
                is sung (less the bars the chart plays before that line), and every line sits on the bar it is
                sung in. A pickup sung in the last beat of the bar before counts as the next bar.
  whole song    All-In-One's section map of the full mix says where the arrangement changes and what kind of
                passage each stretch is (intro, solo, instrumental, outro) — that is what names and bounds a
                section the sheet never had.
  voice         the vocal stem, bar by bar, sung or not, bounds the instrumentals between sung sections.
  chords        a new section's chords are read off the record, restricted to the chords the sheet already uses
                (so they come out in the same capo shapes).

Sections the sheet has keep their names, grooves and words. Sections it lacks are added: an intro before the
first sung section, an instrumental or solo where the record plays one between sung sections, an outro after the
last. Every change is reported; --write saves it (bumping rev so the app takes it).

usage: fit_chart.py [song-id ...] [--write] [--quiet]
"""
import sys, os, json, glob, subprocess, statistics
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sd_common import aligned_path, bar_at
from align_words import rows_of
from chart_ops import chord_rows, row_offsets, place_section, resize_cycle, has_words, normalize_sheet_bars

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SR = 11025
PICKUP = 0.5          # a line whose first word comes this far into a bar belongs to the next bar
NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
FLAT = {'Db': 'C#', 'Eb': 'D#', 'Gb': 'F#', 'Ab': 'G#', 'Bb': 'A#', 'Cb': 'B', 'Fb': 'E'}


# ------------------------------------------------------------------ audio evidence

def load(paths):
    cmd = ['ffmpeg', '-v', 'quiet'] + sum((['-i', p] for p in paths), [])
    if len(paths) > 1: cmd += ['-filter_complex', f'amix=inputs={len(paths)}:normalize=0']
    return np.frombuffer(subprocess.run(cmd + ['-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'], capture_output=True).stdout, dtype=np.float32)


def stems_of(s):
    return {k: (v if os.path.isabs(v) else f'{ROOT}/{v}') for k, v in (s.get('audio') or {}).get('stems', {}).items()}


def sung_per_bar(s, bt):
    """Share of each bar's quarters with singing in them. The threshold sits between the stem's bleed floor and
    its singing level (two-cluster split of quarter-bar loudness), never lower than 26 dB under its peak."""
    st = stems_of(s)
    if 'vocals' not in st: return None
    v = load([st['vocals']])
    q = []
    for i in range(len(bt) - 1):
        e = np.linspace(bt[i], bt[i + 1], 5)
        for k in range(4):
            seg = v[int(e[k] * SR):int(e[k + 1] * SR)]
            q.append(10 * np.log10(np.mean(seg.astype(np.float64) ** 2) + 1e-12) if len(seg) else -120)
    q = np.array(q)
    lo, hi = np.percentile(q, 5), np.percentile(q, 99)
    best, thr = -1, hi - 26
    for t in np.linspace(lo, hi, 60):          # Otsu
        a, b = q[q < t], q[q >= t]
        if len(a) < 4 or len(b) < 4: continue
        var = len(a) * len(b) * (a.mean() - b.mean()) ** 2
        if var > best: best, thr = var, t
    thr = max(thr, hi - 26)
    return (q.reshape(-1, 4) > thr).mean(1)


def parse_root(tok):
    tok = tok.strip()
    if not tok or tok[0] not in 'ABCDEFG': return None, None
    r = tok[:2] if len(tok) > 1 and tok[1] in '#b' else tok[:1]
    r = FLAT.get(r, r)
    rest = tok[len(r) if r in NOTES and tok.startswith(r) else len(tok[:2] if len(tok) > 1 and tok[1] in '#b' else tok[:1]):]
    minor = rest.startswith('m') and not rest.startswith('maj')
    return NOTES.index(r), minor


def template(root, minor):
    t = np.zeros(12); t[[root, (root + (3 if minor else 4)) % 12, (root + 7) % 12]] = [1.0, 0.8, 0.8]; return t / np.linalg.norm(t)


class ChordReader:
    """Chord in each bar of the record, chosen from the chart's own chords. The chart is in capo shapes (and a
    song may be tuned down), so the shift between shapes and sound is found first: the one under which the
    chart's chords best match the record where the chart already places them."""
    def __init__(self, s, bt):
        import librosa
        st = stems_of(s)
        harm = load([v for k, v in st.items() if k not in ('drums', 'vocals')] or list(st.values()))
        C = librosa.feature.chroma_cqt(y=harm, sr=SR, hop_length=512); ct = librosa.times_like(C, sr=SR, hop_length=512)
        self.V = []
        for i in range(len(bt) - 1):
            a, b = np.searchsorted(ct, bt[i]), np.searchsorted(ct, bt[i + 1]); v = C[:, a:max(a + 1, b)].mean(1)
            self.V.append(v / (np.linalg.norm(v) + 1e-9))
        self.V = np.array(self.V)
        vocab = {}
        for sec in s['sections']:
            for cell in sec['bars']:
                for tok in str(cell).split():
                    r, m = parse_root(tok)
                    if r is not None: vocab.setdefault(tok, (r, m))
        self.vocab = vocab
        # the shift: chart chords where the chart puts them (only a rough placement is needed for this)
        pairs, b = [], 0
        for sec in s['sections']:
            for cell in sec['bars']:
                tok = str(cell).split()[0] if str(cell).split() else ''
                r, m = parse_root(tok)
                if r is not None and b < len(self.V): pairs.append((b, r, m))
                b += 1
        scores = [np.mean([self.V[i] @ template((r + k) % 12, m) for i, r, m in pairs]) if pairs else 0 for k in range(12)]
        self.shift = int(np.argmax(scores))

    def bar(self, i):
        if not self.vocab or i >= len(self.V): return None
        return max(self.vocab, key=lambda tok: self.V[i] @ template((self.vocab[tok][0] + self.shift) % 12, self.vocab[tok][1]))


def aio_segments(sid, bt):
    p = f'{ROOT}/local/aio/out/{sid}.json'
    if not os.path.exists(p): return []
    out = []
    for g in json.load(open(p))['segments']:
        if g['label'] in ('start', 'end'): continue
        a, b = int(round(bar_at(bt, g['start']))), int(round(bar_at(bt, g['end'])))
        if b > a: out.append((a, b, g['label']))
    return out


# ------------------------------------------------------------------ the chart's lines on the record

def line_time(l):
    """When a line starts. The saved time is its first matched word — and a first word matched seconds away from
    the rest of the line (Less Than Love: "I" at 0:07, "want to look at you" at 0:29) is a mismatch, not the line.
    So: the matched words that sit together, and the first of those less a beat's worth per word before it."""
    wt = l.get('wt') or []
    pts = [(i, x) for i, x in enumerate(wt) if x is not None]
    if len(pts) < 2: return l['t']
    med = statistics.median(x for _, x in pts)
    near = [(i, x) for i, x in pts if abs(x - med) <= 3.0 + 0.4 * len(wt)]
    if not near: return l['t']
    i0, x0 = near[0]
    return max(0.0, x0 - 0.3 * i0) if i0 else x0


REL = {}          # {section: {row: share of the line's words the transcript found}}


def heard_rows(s, bt, lines):
    """{section index: [(row index, fractional bar)]} for lines the transcript really heard. Sections are found by
    name and occurrence and rows by their words, so an alignment older than the chart still lands right."""
    runs, cur = [], None
    for l in lines:
        if cur is None or l.get('sec') != cur[0]: cur = (l.get('sec'), []); runs.append(cur)
        cur[1].append(l)
    seen, out = {}, {}
    for name, ls in runs:
        k = seen.get(name, 0); seen[name] = k + 1
        idx = [i for i, sec in enumerate(s['sections']) if sec['name'] == name]
        if k >= len(idx): continue
        si = idx[k]; rws = rows_of(s['sections'][si]); cr = set(chord_rows(s['sections'][si]))
        for l in ls:
            if not l.get('heard') or l.get('guessed') or l.get('t') is None: continue
            want = ' '.join(l['text'].lower().split())
            ri = next((i for i, r in enumerate(rws) if ' '.join(r['text'].lower().split()) == want), None)
            if ri is None: continue
            # a words-only row shares the bar of the chord row above it
            while ri not in cr and ri > 0: ri -= 1
            if ri not in cr: continue
            if any(r == ri for r, _ in out.get(si, [])): continue       # a repeated line: keep its first hearing
            wt = l.get('wt') or []
            out.setdefault(si, []).append((ri, bar_at(bt, line_time(l))))
            if l.get('conf') is not None:      # lyrics tracker: how well the letters fit, 0 = perfect, -3 = barely
                REL.setdefault(si, {})[ri] = max(0.0, min(1.0, 1 + l['conf'] / 3))
            else:
                REL.setdefault(si, {})[ri] = (sum(1 for x in wt if x is not None) / len(wt)) if wt else 0.5
    return out


def in_order(s, heard):
    """Lines are sung in chart order. Keep the largest (reliability-weighted) set of heard lines whose bars rise in
    chart order and drop the rest: a hook matched to the wrong repeat, a stray word heard in the intro."""
    items = []
    for si in sorted(heard):
        off = row_offsets(s['sections'][si])
        for ri, b in sorted(heard[si], key=lambda x: off.get(x[0], 0)):
            items.append((si, ri, b, 0.4 + 0.6 * REL.get(si, {}).get(ri, 0.5)))
    n = len(items)
    if not n: return heard
    best = [it[3] for it in items]; prev = [-1] * n
    for i in range(n):
        for j in range(i):
            if items[j][2] < items[i][2] - 0.3 and best[j] + items[i][3] > best[i]:
                best[i] = best[j] + items[i][3]; prev[i] = j
    i = int(np.argmax(best)); keep = set()
    while i >= 0: keep.add(i); i = prev[i]
    out = {}
    for i, (si, ri, b, _) in enumerate(items):
        if i in keep: out.setdefault(si, []).append((ri, b))
    return out


def line_bar(b):
    return int(np.floor(b)) + (1 if b - np.floor(b) >= PICKUP else 0)


def anchor_sections(s, heard):
    """Start bar per section that has heard lines, with outlier lines removed; then keep the largest set of
    sections whose starts are in order and leave room for their rows (a weighted longest chain)."""
    est = {}
    for si, hs in heard.items():
        off = row_offsets(s['sections'][si])
        cands = [(line_bar(b) - off.get(ri, 0), ri, b) for ri, b in hs]
        med = statistics.median(c for c, _, _ in cands)
        keep = [c for c in cands if abs(c[0] - med) <= 2.5]
        if not keep: continue
        # the section starts where its earliest heard row says, if that agrees with the rest
        # (the chart's own spacing of later rows is often wrong, so the earliest trustworthy row decides)
        first = min(keep, key=lambda c: c[1])
        start = first[0]
        est[si] = dict(start=start, rows=[(ri, b) for _, ri, b in keep], weight=len(keep))
    order = sorted(est)
    best = {}
    for i, si in enumerate(order):
        need = max(1, len(chord_rows(s['sections'][si])))
        best[si] = (est[si]['weight'], None)
        for sj in order[:i]:
            gap = est[si]['start'] - est[sj]['start']
            need_j = max(1, len(chord_rows(s['sections'][sj])))
            rows_between = sum(max(1, len(chord_rows(s['sections'][k]))) if s['sections'][k].get('sheet') else 1 for k in range(sj + 1, si))
            if gap >= need_j + rows_between and best[sj][0] + est[si]['weight'] > best[si][0]:
                best[si] = (best[sj][0] + est[si]['weight'], sj)
    if not best: return {}
    si = max(best, key=lambda k: best[k][0]); chain = []
    while si is not None: chain.append(si); si = best[si][1]
    return {si: est[si] for si in sorted(chain)}


# ------------------------------------------------------------------ layout

LABEL = {'intro': 'Intro', 'outro': 'Outro', 'solo': 'Solo', 'inst': 'Instrumental', 'bridge': 'Instrumental',
         'verse': 'Instrumental', 'chorus': 'Instrumental', 'break': 'Break'}


def region_label(segs, a, b, default):
    cover = {}
    for x, y, lab in segs:
        ov = min(b, y) - max(a, x)
        if ov > 0: cover[lab] = cover.get(lab, 0) + ov
    if not cover: return default
    lab = max(cover, key=cover.get)
    if default in ('Intro', 'Outro'): return default
    name = LABEL.get(lab, 'Instrumental')
    return 'Instrumental' if name in ('Intro', 'Outro') else name




def kind_of(name):
    n = name.lower()
    for k, keys in (('pre', ('pre-chorus', 'pre chorus', 'prechorus', 'pre-')), ('intro', ('intro',)), ('outro', ('outro', 'fade', 'ending', 'coda', 'tag')),
                    ('chorus', ('chorus', 'refrain', 'hook')), ('verse', ('verse',)), ('bridge', ('bridge', 'middle')),
                    ('solo', ('solo',)), ('inst', ('instrumental', 'link', 'interlude', 'break', 'riff', 'turnaround', 'orchard', 'build', 'jam'))):
        if any(x in n for x in keys): return k
    return 'other'


# how well a chart section kind fits a stretch All-In-One labelled (0 = same thing, 1 = unrelated)
RELATED = {('verse', 'pre'), ('pre', 'chorus'), ('inst', 'solo'), ('inst', 'break'), ('solo', 'break'), ('intro', 'inst'),
           ('outro', 'inst'), ('outro', 'chorus'), ('bridge', 'inst'), ('bridge', 'verse'), ('other', 'inst'), ('other', 'verse'),
           ('other', 'chorus'), ('other', 'bridge'), ('intro', 'verse'), ('inst', 'verse'), ('inst', 'chorus'), ('solo', 'verse'), ('solo', 'chorus')}


def compat(kind, lab):
    lab = {'start': 'intro', 'end': 'outro'}.get(lab, lab)
    if kind == lab or (kind == 'pre' and lab in ('verse', 'chorus')): return 0.0
    if (kind, lab) in RELATED or (lab, kind) in RELATED: return 0.5
    return 1.0


class Layout:
    """Where each chart section goes on the record, found all at once: a dynamic programme over (section, bar)
    that weighs, for every possible placement of every section,
      - its sung lines: every heard line has to fall inside its own section, and the section's first line should
        be sung on (or within a couple of bars of) the section's first bar
      - the voice: a section with words over sung bars, a wordless one over unsung bars
      - the whole-song map: sections start where All-In-One hears the arrangement change, and cover stretches of
        the kind it hears (verse, chorus, solo...)
      - the chart's own bar count, as a weak prior (it is the least reliable number on a chord sheet)
    and may add a section the sheet does not have wherever the record plays one (charged, so it only happens
    when the evidence asks for it)."""
    W = dict(line_out=5.0, first=1.2, pickup=0.5, lead=0.5, voc_words=0.35, voc_inst=0.7, lab=0.25, bound=1.2,
             length=2.2, insert=4.0, insert_bar=0.2, drop=8.0, chord=1.5)

    def __init__(self, s, bt, heard, segs, sung, chords=None):
        self.s, self.secs, self.NB = s, s['sections'], len(bt) - 1
        NB = self.NB
        self.sung = np.clip(np.array(sung if sung is not None else np.full(NB, 0.5))[:NB], 0, 1)
        if len(self.sung) < NB: self.sung = np.concatenate([self.sung, np.full(NB - len(self.sung), 0.5)])
        self.P_sung = np.concatenate([[0], np.cumsum(self.sung)])
        lab = ['other'] * NB
        for a, b, l in segs:
            for i in range(max(0, a), min(NB, b)): lab[i] = l
        self.lab = lab
        self.bounds = sorted({max(0, min(NB, x)) for x, _, _ in segs} | {max(0, min(NB, y)) for _, y, _ in segs} | {0, NB})
        self.bdist = np.array([min(abs(x - b) for b in self.bounds) for x in range(NB + 1)])
        self.P_lab = {}
        self.heard = heard
        hq = (s.get('check') or {}).get('heard')
        if hq is not None and hq < 0.55:
            # barely heard words: the lines are a hint, the chords, the voice and the whole-song map decide
            self.W = dict(self.W, line_out=self.W['line_out'] * 0.4, first=self.W['first'] * 0.4, pickup=self.W['pickup'] * 0.4)
        K = len(self.secs)
        self._words = [bool(sec.get('sheet') and has_words(sec) and chord_rows(sec)) for sec in self.secs]
        self._kind = [kind_of(sec['name']) for sec in self.secs]
        self._nrows = [len(chord_rows(sec)) for sec in self.secs]
        self._first = {}
        self._rows = {}
        for k in range(K):
            rows = heard.get(k, [])
            if not rows: continue
            rel = REL.get(k, {})
            self._rows[k] = [(line_bar(bb), 0.4 + 0.6 * rel.get(ri, 0.5)) for ri, bb in rows]
            r0 = min(rows); self._first[k] = line_bar(r0[1]) - row_offsets(self.secs[k]).get(r0[0], 0)
        # sections the sheet gives no words but whose name says they are sung (a verse written as chords only)
        self._sungish = [self._words[k] or self._kind[k] in ('verse', 'chorus', 'pre') for k in range(K)]
        # chords: how well the chart's own chords fit each bar, relative to the best-fitting chart chord there
        self.S = None; self._seq = []; self._chc = {}
        if chords is not None and chords.vocab and len(chords.V):
            toks = list(chords.vocab)
            T = np.array([template((chords.vocab[x][0] + chords.shift) % 12, chords.vocab[x][1]) for x in toks])
            S = chords.V[:NB] @ T.T
            if len(S) < NB: S = np.vstack([S, np.zeros((NB - len(S), len(toks)))])
            self.S = S.max(1, keepdims=True) - S           # 0 where the chart chord is the best one
            ix = {x: i for i, x in enumerate(toks)}
            for sec in self.secs:
                self._seq.append([ix.get(str(c).split()[0], -1) if str(c).split() else -1 for c in sec['bars']])

    def chord_cost(self, k, a, b):
        if self.S is None or not self._seq[k]: return 0.0
        L = b - a
        key = (k, L)
        if key not in self._chc:
            seq = self._seq[k]; n0 = len(seq); NB = self.NB
            acc = np.zeros(NB - L + 1)
            # a sung section played longer is sung slower (its chords stretch); a solo played longer goes round
            # its progression again (its chords repeat) — the same rule place_section uses to write the bars
            cyc = not isinstance(self.secs[k].get('sheetBars'), list)
            for j in range(L):
                tok = seq[j % n0] if cyc else seq[min(n0 - 1, int(j * n0 / L))]
                if tok >= 0: acc += self.S[j:j + NB - L + 1, tok]
            self._chc[key] = acc
        return self.W['chord'] * float(self._chc[key][a])

    def lab_cost(self, kind, a, b):
        if kind not in self.P_lab:
            self.P_lab[kind] = np.concatenate([[0], np.cumsum([compat(kind, l) for l in self.lab])])
        return self.W['lab'] * (self.P_lab[kind][b] - self.P_lab[kind][a])

    def words(self, k):
        return self._words[k]

    def voc_cost(self, words, a, b):
        sung = self.P_sung[b] - self.P_sung[a]
        return self.W['voc_words'] * ((b - a) - sung) if words else self.W['voc_inst'] * sung

    def place_cost(self, k, a, b):
        sec = self.secs[k]; n0 = max(1, len(sec['bars'])); W = self.W
        c = W['length'] * abs(np.log((b - a) / n0)) + W['bound'] * min(1.0, self.bdist[a] / 2.0)
        c += self.voc_cost(self._sungish[k], a, b) + self.lab_cost(self._kind[k], a, b) + self.chord_cost(k, a, b)
        if k in self._rows:
            for lb, w in self._rows[k]:
                if lb < a: c += W['line_out'] * w * min(1.0, (a - lb) / 2.0)
                elif lb >= b: c += W['line_out'] * w * min(1.0, (lb - b + 1) / 2.0)
            d = self._first[k] - a                    # bars between the section start and where its first line says
            # a first line can start a bar early (a pickup: "But then I | fooled around"), or a couple of bars late
            if d < 0: c += W['pickup'] if d == -1 else W['pickup'] + W['first'] * min(4.0, -d - 1)
            else: c += W['lead'] * d if d <= 2 else W['lead'] * 2 + W['first'] * (d - 2)
        return c

    def insert_cost(self, a, b):
        return self.W['insert'] + self.W['insert_bar'] * (b - a) + self.voc_cost(False, a, b) + self.W['bound'] * min(1.0, self.bdist[a] / 2.0) + \
               self.lab_cost('inst', a, b) * 0.5

    def solve(self):
        K, NB = len(self.secs), self.NB
        INF = 1e18
        F = np.full((K + 1, NB + 1), INF); H = np.full((K + 1, NB + 1), INF)
        bF = {}; bH = {}
        F[0][0] = 0.0
        maxlen = lambda k: min(NB, max(48, 4 * len(self.secs[k]['bars']) + 8))
        minlen = lambda k: max(1, self._nrows[k] if (self._words[k] or isinstance(self.secs[k].get('sheetBars'), list)) else 1)
        MAXINS = 48
        for k in range(K + 1):
            # an inserted section before chart section k (or after the last one, k == K)
            for x0 in range(NB + 1):
                if F[k][x0] >= INF: continue
                for x1 in range(x0 + 1, min(NB, x0 + MAXINS) + 1):
                    c = F[k][x0] + self.insert_cost(x0, x1)
                    if c < H[k][x1]: H[k][x1] = c; bH[(k, x1)] = x0
            if k == K: break
            lo, hi = minlen(k), maxlen(k)
            for x0 in range(NB + 1):
                base = min(F[k][x0], H[k][x0])
                if base >= INF: continue
                src = 'F' if F[k][x0] <= H[k][x0] else 'H'
                for x1 in range(x0 + lo, min(NB, x0 + hi) + 1):
                    c = base + self.place_cost(k, x0, x1)
                    if c < F[k + 1][x1]: F[k + 1][x1] = c; bF[(k + 1, x1)] = (x0, src, 'place')
                # a wordless chart section the record does not have at all
                if not self.words(k) and base + self.W['drop'] < F[k + 1][x0]:
                    F[k + 1][x0] = base + self.W['drop']; bF[(k + 1, x0)] = (x0, src, 'drop')
        end = 'F' if F[K][NB] <= H[K][NB] else 'H'
        cost = min(F[K][NB], H[K][NB])
        plan, k, x, st = [], K, NB, end
        while k > 0 or x > 0:
            if st == 'H':
                x0 = bH[(k, x)]; plan.append(('insert', None, x0, x)); x = x0; st = 'F'; continue
            x0, src, what = bF[(k, x)]
            plan.append((what, k - 1, x0, x)); k -= 1; x = x0; st = src
            if k == 0 and x == 0 and st == 'F': break
        return cost, plan[::-1]


def fit(s, bt, lines, segs, sung, chords):
    secs = s['sections']; NB = len(bt) - 1
    REL.clear()
    heard = in_order(s, heard_rows(s, bt, lines))
    lay = Layout(s, bt, heard, segs, sung, chords)
    cost, plan = lay.solve()
    # A wordless section the programme dropped is usually still on the record, just somewhere the sheet does not
    # put it (Need Your Love So Bad: the sheet has the solo before verse 3, the band plays it after). Where a
    # stretch was added, the sheet's own dropped section of the same kind takes it — name, groove and chords.
    moved = []
    fam = lambda k: {'solo': 'inst', 'other': 'inst', 'bridge': 'inst', 'break': 'inst'}.get(k, k)
    for i, d in enumerate(plan):
        if d[0] != 'drop': continue
        kd = fam(kind_of(secs[d[1]]['name']))
        cands = [j for j, n in enumerate(plan) if n[0] == 'insert'
                 and fam(kind_of(region_label(segs, n[2], n[3], 'Intro' if n[2] == 0 else ('Outro' if n[3] == NB else 'Instrumental')))) in (kd, 'inst')
                 and (kd in ('inst', 'intro', 'outro'))]
        if not cands: continue
        j = min(cands, key=lambda j: abs(j - i))
        n = plan[j]; plan[j] = ('place', d[1], n[2], n[3]); plan[i] = ('skip', None, 0, 0)
        if abs(j - i) > 1: moved.append(secs[d[1]]['name'])
    plan = [x for x in plan if x[0] != 'skip']
    log, new, used = [], [], set(x['name'] for x in secs)
    for name in moved: log.append(f'moved "{name}" to where the record plays it')
    for what, k, a, b in plan:
        if what == 'drop':
            log.append(f'dropped "{secs[k]["name"]}" — the record has no room for it'); continue
        if what == 'insert':
            default = 'Intro' if a == 0 else ('Outro' if b == NB else 'Instrumental')
            name = region_label(segs, a, b, default); base = name; c = 2
            while name in used: name = f'{base} {c}'; c += 1
            used.add(name)
            like = new[-1] if new else secs[0]
            sec = {'name': name, 'groove': like.get('groove', s.get('groove', 'rock')), 'fill': True,
                   'bars': [chords.bar(a + i) or (like.get('bars') or ['N.C.'])[-1] for i in range(b - a)], 'added': 'fit_chart'}
            new.append(sec)
            log.append(f'added "{name}": {b - a} bars at bar {a + 1}, which the sheet does not have')
            continue
        sec = json.loads(json.dumps(secs[k])); n0 = len(sec['bars']); n = b - a
        rows = heard.get(k)
        if rows:
            place_section(sec, n, {ri: max(0, line_bar(bb) - a) for ri, bb in rows})
        elif n != n0:
            if sec.get('sheet') and isinstance(sec.get('sheetBars'), list) and chord_rows(sec):
                place_section(sec, n, {ri: int(round(o * n / max(1, n0))) for ri, o in row_offsets(sec).items()})
            else: sec['bars'] = resize_cycle(sec['bars'], n)
        if len(sec['bars']) != n: log.append(f'internal: "{sec["name"]}" wanted {n} bars, has {len(sec["bars"])}')
        if len(sec['bars']) != n0: log.append(f'"{sec["name"]}": {n0} -> {len(sec["bars"])} bars (starts bar {a + 1})')
        new.append(sec)
    # an added stretch right next to a wordless section of the same kind is that section, played longer than the
    # sheet says: fold it in rather than list "Intro 2" in front of "Intro"
    fam = lambda k: {'solo': 'inst', 'other': 'inst', 'bridge': 'inst'}.get(k, k)
    i = 0
    while i < len(new):
        sec = new[i]
        if sec.get('added'):
            ka = fam(kind_of(sec['name']))
            for j in (i + 1, i - 1):
                if 0 <= j < len(new) and not new[j].get('added') and not has_words(new[j]) \
                        and (fam(kind_of(new[j]['name'])) == ka or (new[j].get('fade') and ka == 'outro')):
                    nb = new[j]; d = len(sec['bars'])
                    nb['bars'] = (sec['bars'] + nb['bars']) if j > i else (nb['bars'] + sec['bars'])
                    sb = nb.get('sheetBars')
                    if isinstance(sb, list) and sb:                 # keep its rows where they were
                        if j > i: sb[0] += d; nb['sheetLead'] = int(nb.get('sheetLead') or 0) + d
                        else: sb[-1] += d
                    normalize_sheet_bars(nb)
                    log = [l for l in log if not l.startswith(f'added "{sec["name"]}"')]
                    log.append(f'"{nb["name"]}" is {len(sec["bars"])} bars longer on the record than on the sheet')
                    del new[i]; i -= 1
                    break
        i += 1
    total = sum(len(x['bars']) for x in new)
    if total != NB: log.append(f'chart is {total} bars against {NB} in the grid')
    return new, log


def propose(sid, s, lines):
    """Fit song dict s (with its barTimes) and judge the result against the evidence that did not decide it.
    Returns dict(new, log, ok, before, after) — before/after are (lines on their bar, chord match, voice match)."""
    import line_audit, chart_score
    bt = s['audio']['barTimes']
    segs = aio_segments(sid, bt); sung = sung_per_bar(s, bt); chords = ChordReader(s, bt)
    new, log = fit(s, bt, lines, segs, sung, chords)
    def measure(song):
        r = line_audit.audit_song(song, lines)
        return (line_audit.on_share(r[1]) if r else None, chart_score.chord_score(song, chords)[1], chart_score.voice_score(song, sung))
    before = measure(s)
    if new is None: return dict(new=None, log=log, ok=False, before=before, after=before)
    cand = json.loads(json.dumps(s)); cand['sections'] = new
    after = measure(cand)
    (b_l, b_c, b_v), (a_l, a_c, a_v) = before, after
    b_l, a_l = b_l or 0, a_l or 0
    heard = (s.get('check') or {}).get('heard')
    if lines and any('conf' in l for l in lines):          # the lyrics tracker's own measure of how much it found
        heard = sum(1 for l in lines if l.get('heard')) / len(lines)
    # keep the new layout only if the evidence that did not decide it agrees: the chords the band plays and where
    # the voice is must not get worse, and the lines must get better. Where the words were barely heard, the lines
    # prove little, so the chords have to improve instead.
    # One gain over the three measures, each with a floor it may not fall through. Lines count for less where
    # the transcript found under 55% of the words, and there the chords may not drop at all.
    good = heard is None or heard >= 0.55
    gain = (a_c - b_c) + (0.10 if good else 0.05) * (a_l - b_l) + 0.05 * (a_v - b_v)
    ok = gain > 0.005 and a_c >= b_c - (0.02 if good else 0.01) and a_v >= b_v - 0.05 and a_l >= b_l - 0.02
    if not ok:
        # The re-cut was not borne out. Keep every section where it is and only move lines inside their own section
        # to the bar they are sung in — that cannot move a chord, so it is only a question of the lines improving.
        REL.clear()
        heard_r = in_order(s, heard_rows(s, bt, lines))
        rc = json.loads(json.dumps(s)); start = 0; moved = []
        for si, sec in enumerate(rc['sections']):
            n = len(sec['bars'])
            rows = {ri: line_bar(bb) - start for ri, bb in heard_r.get(si, []) if start - 1 <= line_bar(bb) < start + n}
            if rows and isinstance(sec.get('sheetBars'), list):
                before_sb = (list(sec['sheetBars']), sec.get('sheetLead'))
                place_section(sec, n, {ri: max(0, min(n - 1, b)) for ri, b in rows.items()})
                if (sec.get('sheetBars'), sec.get('sheetLead')) != before_sb: moved.append(sec['name'])
            start += n
        r_after = measure(rc)
        if (r_after[0] or 0) >= b_l + 0.05 and abs(r_after[1] - b_c) < 1e-6:
            return dict(new=rc['sections'], log=[f'sections kept where they were; lines re-placed in: {", ".join(moved)}'], ok=True,
                        before=(b_l, b_c, b_v), after=(r_after[0] or 0, r_after[1], r_after[2]))
    return dict(new=new, log=log, ok=ok, before=(b_l, b_c, b_v), after=(a_l, a_c, a_v))


def main():
    args = sys.argv[1:]
    write, quiet = '--write' in args, '--quiet' in args
    jout = args[args.index('--json') + 1] if '--json' in args else None
    ids = [a for a in args if not a.startswith('--') and a != jout] or sorted(os.path.basename(p)[:-5] for p in glob.glob(f'{ROOT}/songs/*.json') if not p.endswith('index.json'))
    res = {}
    for sid in ids:
        p = f'{ROOT}/songs/{sid}.json'; s = json.load(open(p))
        bt = (s.get('audio') or {}).get('barTimes'); al = aligned_path(sid)
        if not bt or not os.path.exists(al): continue
        r = propose(sid, s, json.load(open(al))['lines'])
        (b_l, b_c, b_v), (a_l, a_c, a_v) = r['before'], r['after']
        print(f"{s['title']}   lines {b_l or 0:.0%} -> {a_l or 0:.0%}   chords {b_c:.3f} -> {a_c:.3f}   voice {b_v:.0%} -> {a_v:.0%}   "
              f"{'KEEP NEW' if r['ok'] else 'keep old'}")
        if not quiet:
            for l in r['log']: print('   ' + l)
        res[sid] = dict(title=s['title'], before=r['before'], after=r['after'], kept=r['ok'], log=r['log'])
        if r['ok'] and write:
            s['sections'] = r['new']; s['rev'] = (s.get('rev') or 0) + 1
            s.setdefault('check', {})['fit'] = dict(on='2026-09-27', notes=r['log'])
            json.dump(s, open(p, 'w'), indent=1, default=lambda o: o.item() if hasattr(o, 'item') else str(o))
    if jout: json.dump(res, open(jout, 'w'), indent=1, default=float)


if __name__ == '__main__':
    main()
