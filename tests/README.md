# Browser tests

Headless Chromium drives the real app against a real server, so transport, sync and audio
paths are exercised the way they run on stage.

```bash
node server.js 8099 &                 # serve the app (needs local/audio/ for the audio tests)
cd tests && npm i playwright          # once
node test-all.js                      # play every song, print bar/section/chord + console errors
```

| file | what it proves |
|---|---|
| `test-all.js` | every song loads, plays from the middle, chart lands on the right section/chord, no console errors |
| `test-audio.js` | audio backing mode: seek, hold, queue-now, stop, switch back to synth |
| `test-sync.js` | host + follower: bar events line up, follower's Go now moves the host, stop propagates |
| `test-stems.js` | stems load, faders and mutes apply, follower can move the host's stem mix |
| `test-sections.js` | per-section stem mixes switch at the bar line; "the section playing now" scope follows |
| `test-fills.js` | a held section splices a real fill into the kit stems on the turnaround |
| `test-fx.js` | 44.1 kHz context; effect presets build/apply/bypass; offline render sanity; chains survive song switches |
| `test-drive-level.js` | drive adds grit, not volume: a vocal at -36 to -6 dBFS comes out within 1 dB of dry, soft and loud phrases alike, and still distorts |
| `test-fade-pedal.js` | fade-out ramps near the end and is cancelled by Hold; pedal keys toggle hold / next song, repeat-guarded, ignored in dialogs |
| `test-key.js` | chord transposition; key change renders all stems, keeps duration and bar times, chart shows the new chords, back to original restores |
| `test-tempo.js` | tap tempo: ratio applied, stem length and bar times scale by the same ratio, drum hits still sit on bar lines, reset restores |
| `test-guided-shift.js` | two stems shifted together keep a constant relative lag (the guided WSOLA modification works) |
| `test-pitchfix.js` | pitch correction offline: a 224 Hz "voice" with vibrato lands on 220 Hz in chromatic and in-key modes, timbre (spectral centroid) preserved, render cost measured |
| `test-mixer-pitch.js` | worklet loads in the live mixer, song key reaches the strip, enabling un-bypasses |
| `test-misc.js` | health line, song search, drag reorder, punch preset, reverb kinds incl. hall |
| `test-cue.js` | follower click independent of drums; follower moves the host's backing level, effects and song |
| `test-countlead.js` | the count is four stick clicks; on Jolene (band enters a beat after bar 1) the silent beat is skipped so the band sounds on the beat after the count, nothing shows twice under the count, the chart reads bar 1 beat 2 after; a band on the bar line is untouched; an off-beat entry is left alone; with no count-in play starts at the band |
| `test-countlead-follower.js` | the iPad counts with the host's sticks and picks up on the same beat of bar 1 when a silent beat is skipped |
| `test-wave-edit.js` | waveform editor (Jolene): the start flag moves the top of the song — count-in and no-count starts land the first kept bar on its recorded downbeat and nothing before the flag sounds; a flag between bar lines plays the gap as lead-in; a cut is skipped with the right bar after the seam, on time, full-length bar before it; Hold / +1 / Go across a seam and with a section's tail cut; end flag + fade-out; a real fill on the turnaround; tempo ×0.9; the iPad hides the cut and crosses the seam with the host; mouse select/cut/start-flag drag, undo/redo/restore; edit survives reload and a shipped revision |

Each script hardcodes `http://localhost:8099` and the Chromium path
(`/opt/pw-browsers/chromium-1194/chrome-linux/chrome`) — change both for your machine.
