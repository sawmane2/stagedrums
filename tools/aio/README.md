# All-In-One prototype (24 Sept 2026)

Runs All-In-One (github.com/mir-aidj/all-in-one) on our own stems and scores it against the library.
Results: `local/aio/out/<id>.json` (its beats, downbeats, sections) and `local/aio/verdict.json` (the
per-song beat-1 verdicts). Write-up: the project doc `all-in-one-prototype.md`.

Setup that worked (cloud container, Python 3.11, torch 2.14 CPU, numpy 2.4):
- `pip install --no-deps allin1==1.1.0` then `pip install hydra-core omegaconf huggingface-hub`
- madmom from source: `git clone https://github.com/CPJKU/madmom && pip install cython mido && pip install --no-build-isolation .`
- natten: not installed — `natten/` here is a pure-PyTorch stand-in; put this folder on `sys.path`.
  `python3 test_shim.py` checks it against natten's reference window formulas.

`batch.py` loads the model once and runs song by song (about 3 min each), deleting each song's WAVs as
it goes. `evaluate.py` scores downbeats and sections; `verdict.py` runs the three beat-1 referees.
Paths inside the scripts still point at /tmp/claude-0 and /home/claude — adjust before re-running.

## Lining songs up (27 Sept 2026)

- `lineup.py` — bar lines against the drum stem, 8-bar stretch by stretch, ours vs All-In-One's (after removing
  All-In-One's constant 15-45 ms lead). This is how the timing half of "slips on nearly every song" was measured.
- `../regrid.py <id>` — a new bar grid from All-In-One's beats (tempo-octave switches undone, bias removed), beat 1
  by a Viterbi over 8-bar stretches (All-In-One's downbeat + chord change + kick + sung-line starts). Writes
  `local/aio/regrid/<id>.json`; the song file is only changed by `line_up.py`.
- `../fit_chart.py` / `../line_up.py` — lays the chart on the record (see the project doc `lining-up.md`).
- `batch.py` / `prep.py` now take their paths from the repo and give a song with no bass or no drums a silent stem.
