#!/usr/bin/env node
/* StageDrums: turn a pasted chord sheet into a song skeleton, using the app's own parser
   so a song built here reads exactly as one imported by hand.

   The bar counts it produces are the sheet's own reading, which is a starting point, not the truth —
   grid.py measures the recording, align_chords.py says which sections are the wrong length, and
   align_words.py puts the lines where they are actually sung.

   usage: ingest.js <sheet.txt> <id> <title> <artist> [bpm] [groove] */
const fs = require('fs'), path = require('path');
const ROOT = path.dirname(__dirname);
const g = { StageDrums: {} };
new Function('global', 'window', fs.readFileSync(ROOT + '/parser.js', 'utf8'))(g, g);
const SD = g.StageDrums;

const [sheetPath, id, title, artist, bpm, groove] = process.argv.slice(2);
if (!sheetPath) { console.error('usage: ingest.js <sheet.txt> <id> <title> <artist> [bpm] [groove]'); process.exit(1); }
const text = fs.readFileSync(sheetPath, 'utf8');
const song = SD.parseChordSheet(text, { bpm: +bpm || 120, groove: groove || 'rock' });
song.id = id; song.title = title; song.artist = artist || '';
song.bpm = +bpm || song.bpm || 120;
song.rev = 1;
song.band = song.band || { bass: 'roots', keys: 'off', gtr: 'off' };
const out = `${ROOT}/songs/${id}.json`;   // file name = song id, so every tool can take one name
console.log(`${song.title}: ${song.sections.length} sections, ${song.sections.reduce((a, s) => a + s.bars.length, 0)} bars`);
for (const s of song.sections) console.log(`  ${s.name.padEnd(20)} ${String(s.bars.length).padStart(3)} bars  ${(s.lyrics||'').split('\n').filter(Boolean).length} lines`);
if (process.argv.includes('--write')) { fs.writeFileSync(out, JSON.stringify(song, null, 1)); console.log('wrote ' + out); }
