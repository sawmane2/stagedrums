"""StageDrums: small operations on a chart's sections that the fitting tools share.

A section is {name, groove, bars:[chord per bar], sheet, lyrics, sheetBars, sheetLead, fill, crash, fade, ...}.
bars is the chord ringing in each bar ("G D" = two in one bar); sheet is the chord-over-words text shown on the
iPad, and sheetBars says how many bars each chord row of the sheet spans (sheetLead = bars before the first row).
"""
import re
from align_words import rows_of

CHORD = re.compile(r"^(N\.?C\.?|[A-G][#b]?[^\s|]*|%|/)$")


def has_words(sec):
    """True when a section has words to sing — "(guitar solo)" and the like label a passage, they are not lyrics."""
    return any(l.strip() and not re.fullmatch(r'\(.*\)', l.strip()) for l in str(sec.get('lyrics') or '').split('\n'))


def row_tokens(row):
    return [t for t in row['chords'].split() if CHORD.match(t)]


def chord_rows(sec):
    """Indices (into rows_of) of rows that carry chords."""
    return [i for i, r in enumerate(rows_of(sec)) if r['chords'].strip()]


def row_offsets(sec):
    """Bar offset (from the section start) of each chord row, as the app places them: {row index: bar}."""
    n = len(sec['bars']); cr = chord_rows(sec); sb = sec.get('sheetBars')
    if not cr: return {}
    if isinstance(sb, list) and len(sb) == len(cr):
        lead = max(0, min(n - 1, int(sec.get('sheetLead') or 0))); b = lead; out = {}
        for li, ri in enumerate(cr):
            out[ri] = min(n - 1, b); b += max(1, sb[li] - (lead if li == 0 else 0))
        return out
    per = n / len(cr)
    return {ri: round(li * per) for li, ri in enumerate(cr)}


def sheet_bars_from_starts(starts, n):
    """Row start bars (strictly increasing, inside [0, n)) -> (sheetBars, sheetLead)."""
    lead = starts[0]
    bars = [(starts[i + 1] if i + 1 < len(starts) else n) - starts[i] for i in range(len(starts))]
    bars[0] += lead
    return bars, lead


def fit_starts(want, n):
    """Make a row-start list valid: fill the unknown (None) rows between known ones, keep it strictly increasing,
    and fit every row inside n bars. The same rules align_words.py uses."""
    k = len(want)
    if not any(w is not None for w in want): want = [round(i * n / k) for i in range(k)]
    want = list(want)
    for i in range(k):
        if want[i] is not None: continue
        p = next((j for j in range(i - 1, -1, -1) if want[j] is not None), None)
        q = next((j for j in range(i + 1, k) if want[j] is not None), None)
        if p is not None and q is not None: want[i] = int(round(want[p] + (want[q] - want[p]) * (i - p) / (q - p)))
        elif p is not None: want[i] = want[p] + (i - p) * max(1, (n - want[p]) // max(1, k - p))
        elif q is not None: want[i] = max(0, want[q] - (q - i))
    want = [max(0, int(w)) for w in want]
    for i in range(1, k):
        if want[i] <= want[i - 1]: want[i] = want[i - 1] + 1
    for i in range(k - 1, -1, -1):
        cap = n - (k - i)
        if want[i] > cap: want[i] = cap
    for i in range(1, k):
        if want[i] <= want[i - 1]: want[i] = want[i - 1] + 1
    return want


def bars_from_sheet(sec, n, old_bars=None):
    """Chord per bar for n bars, read off the sheet exactly where the app would show each chord."""
    rws = rows_of(sec); cr = [i for i, r in enumerate(rws) if r['chords'].strip()]
    sb = sec.get('sheetBars'); lead = int(sec.get('sheetLead') or 0)
    old_bars = old_bars or sec.get('bars') or []
    if not cr or not isinstance(sb, list) or len(sb) != len(cr) or sum(sb) != n:
        return resize_cycle(old_bars, n)
    out = [None] * n
    start = lead
    for li, ri in enumerate(cr):
        lb = max(1, sb[li] - (lead if li == 0 else 0)); toks = row_tokens(rws[ri])
        if not toks: start += lb; continue
        cells = [[] for _ in range(lb)]
        if len(toks) > lb:
            for i, t in enumerate(toks): cells[min(lb - 1, i * lb // len(toks))].append(t)
        else:
            base, rem = lb // len(toks), lb - (lb // len(toks)) * len(toks); b = 0
            for i, t in enumerate(toks):
                cells[b].append(t); b += base + (rem if i == 0 else 0)
        for j in range(lb):
            if start + j < n and cells[j]: out[start + j] = ' '.join(cells[j])
        start += lb
    # bars with no chord of their own hold the chord ringing before them; '%' means the same
    ring = (old_bars[0].split()[0] if old_bars else None)
    for i in range(n):
        if out[i] is None or out[i] in ('%', '/'): out[i] = ring
        else:
            toks = [t for t in out[i].split() if t not in ('%', '/')]
            if toks: ring = toks[-1]
            out[i] = ' '.join(toks) if toks else ring
    return [c or (old_bars[0] if old_bars else 'N.C.') for c in out]


def resize_cycle(bars, n):
    """Lengthen by carrying on the section's own progression from the top; shorten by cutting the end."""
    if not bars: return ['N.C.'] * n
    return [bars[i % len(bars)] for i in range(n)]


def stretch(seg, n):
    """A run of bar chords played over n bars instead: each chord keeps its share of the run."""
    if not seg: return []
    return [seg[min(len(seg) - 1, int(j * len(seg) / n))] for j in range(n)]


def normalize_sheet_bars(sec):
    """Make sheetBars agree with the section: one entry per chord row, summing to the section's bar count. The app
    only honours sheetBars that fit exactly — otherwise it spreads the rows evenly and every line placement is
    silently ignored (Fooled Around and I Can't Go For That had none; a fade split left others one short)."""
    cr = chord_rows(sec); n = len(sec.get('bars') or [])
    if not cr or not n: return sec
    sb = sec.get('sheetBars')
    if isinstance(sb, list) and len(sb) == len(cr) and sum(sb) == n and all(x >= 1 for x in sb): return sec
    if len(cr) > n:                              # more rows than bars: nothing valid to write; the app spreads them
        sec.pop('sheetBars', None); sec.pop('sheetLead', None); return sec
    off = row_offsets(sec)                       # where the app shows the rows today
    starts = fit_starts([off[ri] for ri in cr], max(n, len(cr)))
    sb, lead = sheet_bars_from_starts(starts, max(n, len(cr)))
    sec['sheetBars'] = sb
    if lead: sec['sheetLead'] = lead
    else: sec.pop('sheetLead', None)
    return sec


def place_section(sec, n, row_bars):
    """Give a section n bars and put its chord rows on the given bars (offsets from its start; None = unknown).
    Rewrites sheetBars/sheetLead and the per-bar chords: each row keeps the chords the chart gave it, stretched or
    squeezed to the bars it now spans (the sheet's own bar list is more detailed than its chord-over-words text,
    so it is the one kept). Returns the section (modified in place)."""
    normalize_sheet_bars(sec)
    cr = chord_rows(sec)
    old_bars = list(sec.get('bars') or [])
    n0 = len(old_bars)
    if cr and isinstance(sec.get('sheetBars'), list) and len(sec['sheetBars']) == len(cr):
        n = max(n, len(cr))
        old_off = row_offsets(sec)
        old_starts = [old_off[ri] for ri in cr]
        starts = fit_starts([row_bars.get(ri) for ri in cr], n)
        sb, lead = sheet_bars_from_starts(starts, n)
        if n == n0 and starts == old_starts:
            return sec
        sec['sheetBars'] = sb
        if lead: sec['sheetLead'] = lead
        else: sec.pop('sheetLead', None)
        if n == n0 and old_bars:
            pass                          # same length: the bar chords stay exactly as charted
        elif old_bars:
            bars = []
            # bars before the first row: the chart's own lead bars, or the first row's first chord
            olead = old_starts[0]
            bars += stretch(old_bars[:olead], starts[0]) if olead else [old_bars[0]] * starts[0]
            for i in range(len(cr)):
                a0 = old_starts[i]; a1 = old_starts[i + 1] if i + 1 < len(cr) else n0
                b0 = starts[i]; b1 = starts[i + 1] if i + 1 < len(cr) else n
                bars += stretch(old_bars[a0:max(a1, a0 + 1)], b1 - b0)
            sec['bars'] = bars[:n] + [bars[-1]] * max(0, n - len(bars))
        else:
            sec['bars'] = bars_from_sheet(sec, n, old_bars)
    else:
        sec['bars'] = stretch(old_bars, n) if n < n0 else resize_cycle(old_bars, n)
    sec.pop('syncStale', None)
    return sec


def retime(song, old_bt, new_bt):
    """Carry a chart from one bar grid to another by time: each section keeps the stretch of the recording it
    covered, so a grid with half-length bars (or a slightly different count) does not slide the chart."""
    import numpy as np
    old_bt = np.asarray(old_bt, float); new_bt = np.asarray(new_bt, float)
    NB = len(new_bt) - 1
    def t_of(bar):          # time of an old bar line, extrapolating past the ends
        if bar <= 0: return old_bt[0] + bar * (old_bt[1] - old_bt[0])
        if bar >= len(old_bt) - 1: return old_bt[-1] + (bar - len(old_bt) + 1) * (old_bt[-1] - old_bt[-2])
        return old_bt[bar]
    def bar_of(t):
        return int(np.argmin(np.abs(new_bt - t)))
    starts, b = [], 0
    for sec in song['sections']: starts.append(b); b += len(sec['bars'])
    ends = starts[1:] + [b]
    nb = [bar_of(t_of(x)) for x in starts] + [NB]
    nb[0] = 0
    for i in range(1, len(nb)):
        if nb[i] < nb[i - 1]: nb[i] = nb[i - 1]
    for i, sec in enumerate(song['sections']):
        n0 = len(sec['bars']); n = max(1, nb[i + 1] - nb[i]) if i + 1 < len(song['sections']) else max(1, NB - nb[i])
        if n == n0: continue
        off = row_offsets(sec)
        if sec.get('sheet') and isinstance(sec.get('sheetBars'), list) and chord_rows(sec):
            place_section(sec, n, {ri: int(round(o * n / max(1, n0))) for ri, o in off.items()})
        else:
            # scale the progression itself: half-length bars mean each chord takes twice as many
            sec['bars'] = [sec['bars'][min(n0 - 1, int(i * n0 / n))] for i in range(n)]
    return song
