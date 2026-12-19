#!/usr/bin/env python3
"""Lay a chart out from line times checked by ear.

When the tracker and the transcript disagree, or a hook repeats so often that neither can tell the repeats apart,
the lines are timed by hand (clip_listen.py, read_transcript.py) and written into a small spec. This applies it:
section boundaries are given as bars, each line as the time it is sung; every chord row goes on the bar its line is
sung in (a line starting in the last ~45% of a bar counts as a pickup into the next, as line_audit.py scores it).

spec (JSON):
  {"sections": [{"name": "Intro", "start": 1, "times": [9.3, 13.5, null, ...]}, ...]}
  start  = first bar of the section, 1-based; a section ends where the next begins, the last at the grid's end
  times  = one entry per lyric line of the section, in order (null = not sung / let it be interpolated)
  rows   = optional explicit row start bars (offsets from the section start) instead of times

The alignment file (local/aligned/<id>.json) gets the hand times too, marked source "hand", so line_audit and the
other tools score the chart against what was actually heard. The tracker's own version stays in <id>.lv60.json.

usage: hand_place.py <song-id> <spec.json> [--write]
"""
import sys, os, json, bisect
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from align_words import rows_of
from chart_ops import place_section, chord_rows, normalize_sheet_bars
from sd_common import aligned_path

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PICKUP = 0.45


def bar_of(bt, t):
    """The bar a line sung at t is shown on: its own bar, or the next one if it starts late as a pickup."""
    i = bisect.bisect_right(bt, t) - 1
    i = max(0, min(len(bt) - 2, i))
    L = bt[i + 1] - bt[i]
    if t >= bt[i + 1] - PICKUP * L: i += 1
    return min(i, len(bt) - 2)


def main():
    sid, specp = sys.argv[1], sys.argv[2]
    write = '--write' in sys.argv
    sp = f'{ROOT}/songs/{sid}.json'
    s = json.load(open(sp))
    spec = json.load(open(specp))
    bt = s['audio']['barTimes']
    NB = len(bt) - 1
    byname = {}
    for i, sec in enumerate(s['sections']): byname.setdefault(sec['name'], []).append(i)
    seen = {}
    plan = []
    for k, e in enumerate(spec['sections']):
        nm = e['name']; j = seen.get(nm, 0); seen[nm] = j + 1
        if nm not in byname or j >= len(byname[nm]): raise SystemExit(f'no section {nm!r} (#{j+1}) in the chart')
        si = byname[nm][j]
        start = e['start'] - 1
        end = spec['sections'][k + 1]['start'] - 1 if k + 1 < len(spec['sections']) else NB
        plan.append((si, start, end, e))
    if [p[0] for p in plan] != list(range(len(s['sections']))):
        raise SystemExit('the spec must list every section of the chart, in order: ' + ', '.join(x['name'] for x in s['sections']))
    al_p = aligned_path(sid)
    al = json.load(open(al_p)) if os.path.exists(al_p) else None
    new_lines = []
    for si, start, end, e in plan:
        sec = s['sections'][si]
        n = end - start
        rws = rows_of(sec)
        line_rows = [ri for ri, r in enumerate(rws) if r['text'] and not (r['text'].startswith('(') and r['text'].endswith(')'))]
        times = e.get('times') or []
        if times and len(times) != len(line_rows):
            raise SystemExit(f'{sec["name"]}: {len(times)} times for {len(line_rows)} lines')
        cr = chord_rows(sec)
        if 'rows' in e:
            row_bars = {ri: b for ri, b in zip(cr, e['rows'])}
        else:
            row_bars = {}
            for ri, t in zip(line_rows, times):
                if t is not None and ri in cr: row_bars[ri] = bar_of(bt, t) - start
            # a chord row with no words of its own (an instrumental tag) is left for fit_starts to fill
        n0 = len(sec['bars'])
        place_section(sec, n, row_bars)
        if len(sec['bars']) != n:   # place_section keeps the bars when only the rows move; make the length exact
            from chart_ops import resize_cycle, stretch
            sec['bars'] = stretch(sec['bars'], n) if n < len(sec['bars']) else resize_cycle(sec['bars'], n)
            normalize_sheet_bars(sec)
        if 'bars' in e:             # the chord in each bar, as heard (chord_view.py), e.g. "E*4 A*2 E*2"
            bl = []
            for tok in e['bars'].split():
                c, _, k = tok.partition('*'); bl += [c.replace('_', ' ')] * int(k or 1)
            if len(bl) != n: raise SystemExit(f'{sec["name"]}: {len(bl)} bar chords for {n} bars')
            sec['bars'] = bl
        # report
        from chart_ops import row_offsets
        off = row_offsets(sec)
        print(f"[{sec['name']}] bars {start+1}-{end} ({n}, was {n0})  {bt[start]:.1f}s")
        for ri, t in zip(line_rows, times or [None] * len(line_rows)):
            shown = off.get(ri)
            tag = '' if shown is None else f'shown bar {start + shown + 1:>4} ({bt[start + shown]:6.1f}s)'
            sung = '' if t is None else f'sung {t:6.1f}s (bar {bar_of(bt, t) + 1})'
            ok = '  ' if t is None or shown is None or bar_of(bt, t) == start + shown else '!!'
            print(f"   {ok} {tag:<28} {sung:<24} {rws[ri]['text'][:60]}")
            new_lines.append((si, ri, t))
    if write:
        json.dump(s, open(sp, 'w'), indent=1)
        # the alignment every tool reads, rebuilt from the hand times (rows may have been renumbered by a sheet edit)
        lines = []
        for si, ri, t in new_lines:
            sec = s['sections'][si]; txt = rows_of(sec)[ri]['text']
            lines.append(dict(sec=sec['name'], secIdx=si, row=ri, text=txt,
                              t=None if t is None else round(t, 2), heard=t is not None, words=[], wt=[]))
        out = dict(song=sid, source='hand', lines=lines,
                   report=dict(note='line times checked by ear (clip_listen / read_transcript); tracker in .lv60.json'))
        json.dump(out, open(aligned_path(sid, write=True), 'w'), indent=1)
        print('written')


if __name__ == '__main__':
    main()
