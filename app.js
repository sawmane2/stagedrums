/* StageDrums — UI, song library, chart tracking, voice cues, sync roles. */
(function () {
  'use strict';
  const SD = window.StageDrums;
  const $ = (id) => document.getElementById(id);
  let shippedPitch = new Map(); // song id -> the pitch-fix settings shipped for it (songs/index.json)
  const LS_SONGS = 'stagedrums.songs', LS_PREFS = 'stagedrums.prefs', LS_MIX = 'stagedrums.mix';

  // ---------- your mixer settings ----------
  // These live in their own store, keyed by song id, NOT inside the song. A shipped song update
  // replaces the song object wholesale, and anything kept in there — faders, mutes, effects, the
  // key, the fade — went with it. Sections are keyed by name so re-cutting an arrangement doesn't
  // scramble them. Nothing here is ever written by an update.
  const MIX_KEYS = ['mix', 'mute', 'fx', 'key', 'fade', 'splitDrums', 'offset', 'standard', 'edit', 'bar1'];   // edit = waveform editor's trim/cuts; bar1 = bar 1 dragged there
  let mixStore = {};
  try { mixStore = JSON.parse(localStorage.getItem(LS_MIX) || '{}') || {}; } catch { mixStore = {}; }
  function saveMix() {
    if (!song) return;
    const prev = mixStore[song.id] || {}, e = {};
    // Word timing you placed by hand is the slowest thing in this app to redo, so it is kept here —
    // outside the song — keyed by section name, along with how long the section was when you set it.
    // It survives a song update, a library reset, and a section being renumbered.
    const sync = {};
    for (const sc of song.sections) {
      if (!sc.synced || !Array.isArray(sc.sheetBars)) continue;
      sync[sc.name] = { bars: sc.sheetBars.slice(), lead: sc.sheetLead | 0, of: sc.bars.length };
    }
    if (Object.keys(sync).length) e.sync = sync; else if (prev.sync) e.sync = prev.sync;
    if (song.audio) {
      const a = song.audio;
      for (const k of MIX_KEYS) if (a[k] != null) e[k] = JSON.parse(JSON.stringify(a[k]));
      const secs = {};
      for (const s of song.sections) if (s.stems && Object.keys(s.stems).length) secs[s.name] = JSON.parse(JSON.stringify(s.stems));
      if (Object.keys(secs).length) e.sections = secs;
      if (prev.liveMixer) e.liveMixer = prev.liveMixer;   // the live-mixer snapshot lives here too
    }
    if (prev.pitch) e.pitch = prev.pitch;                 // pitch-fix settings you changed on this song
    // what the song puts on your voice — the song's own sound, plus any section that differs
    if (song.vox) e.vox = JSON.parse(JSON.stringify(song.vox));
    const vsecs = {};
    for (const sc of song.sections) if (Object.prototype.hasOwnProperty.call(sc, 'vox')) vsecs[sc.name] = sc.vox ? JSON.parse(JSON.stringify(sc.vox)) : null;
    if (Object.keys(vsecs).length) e.voxSections = vsecs;
    if (Object.keys(e).length) { e.title = song.title; mixStore[song.id] = e; } else delete mixStore[song.id];
    try { localStorage.setItem(LS_MIX, JSON.stringify(mixStore)); } catch {}
  }
  // When a song's stems are rebuilt the set of stems can change — "other" split into guitar and piano, the drums
  // into kit pieces, a backing-vocal stem appearing — and a fader you set on "other" has no stem of that name
  // to land on any more, so it quietly went back to full. A new stem takes the level of the stem it came out
  // of; a stem that was merged takes the level of the parts it came from.
  const STEM_PARENT = { guitar: 'other', piano: 'other', keys: 'other', organ: 'other', rhythm: 'guitar', lead: 'guitar',
    acoustic: 'guitar', kick: 'drums', snare: 'drums', toms: 'drums', hats: 'drums', cymbals: 'drums', perc: 'drums',
    backing: 'vocals', center: 'mix', sides: 'mix' };
  // You play the guitar live, so the record's guitar starts silent — like the vocal — in every song (0.55.1).
  const GUITAR_STEMS = ['guitar', 'rhythm', 'lead', 'acoustic'];
  /** Songs play at the same loudness: tools/level_songs.py measured each song's backing (as shipped — vocals and
      guitar out) and stored the gain that brings it to -18 LUFS in audio.level.db. Your Level slider, stem faders and
      the StageDrums fader all work on top of it. "Even out song volumes" (on unless you switch it off) applies it. */
  const songTrim = a => (prefs.levelSongs !== false && a && a.level && isFinite(a.level.db)) ? Math.pow(10, a.level.db / 20) : 1;
  const stemDefault = k => (k === 'vocals' || GUITAR_STEMS.includes(k)) ? 0 : 1;
  /** Once: take the guitar out of every song you already have on this device, including mixes you saved
      (a saved mix replaces the song's own, so the shipped change alone would not reach them). Per-section
      levels you set by hand are left alone. */
  /** Once, for the rebuilt pitch fix (0.56.1): pitch settings changed on a song under the old corrector were
      fighting its robotic sound, so they're dropped and the song's new settings apply; songs with their own full
      mixer get their pitch numbers carried over to the new meaning (Amount = share of the off-pitch removed,
      Retune = how fast a note's correction glides in). The base mixer is done in mixer-ui.js. */
  function pitchToV2() {
    if (prefs.pitchV2) return;
    const remap = c => { if (!c || c.pitchAmount == null) return; const a = +c.pitchAmount, r = +c.pitchRetune;
      if (a > 0) c.pitchAmount = a >= 0.7 ? 1 : a >= 0.6 ? 0.9 : 0.85;
      if (r >= 0.025) c.pitchRetune = Math.min(0.09, Math.max(0.04, Math.round(r * 600) / 1000)); };
    for (const e of Object.values(mixStore)) {
      if (!e) continue;
      delete e.pitch;
      if (e.liveMixer && Array.isArray(e.liveMixer.channels)) e.liveMixer.channels.forEach(remap);
    }
    try { localStorage.setItem(LS_MIX, JSON.stringify(mixStore)); } catch {}
    prefs.pitchV2 = 1; savePrefs();
  }
  /** Once (0.58.2): pitch fix lighter and slower on every song, 35% amount, 140 ms retune (Dalton). Pitch changes
      saved on a song on this device are dropped so the new shipped settings reach every song; songs with their own
      full mixer get the same numbers on their voice strip. The base mixer (and the 30 ms delay) is done in mixer-ui.js. */
  function pitchToV3() {
    if (prefs.pitchV3) return;
    const set = c => { if (!c || c.pitchAmount == null) return; if (+c.pitchAmount > 0) c.pitchAmount = 0.35; c.pitchRetune = 0.14; };
    for (const e of Object.values(mixStore)) {
      if (!e) continue;
      delete e.pitch;
      if (e.liveMixer && Array.isArray(e.liveMixer.channels)) e.liveMixer.channels.forEach(set);
    }
    try { localStorage.setItem(LS_MIX, JSON.stringify(mixStore)); } catch {}
    prefs.pitchV3 = 1; savePrefs();
  }
  /** Once (0.62.2): pitch fix is OFF by default (Dalton). Every shipped song now says off; this turns it off in what
      this device has saved too: a pitch change kept on a single song, and the voice strip of songs with their own
      full mixer. Amount and retune are left alone, so ticking PITCH FIX brings back the same 35% / 140 ms.
      The base mixer is done in mixer-ui.js. */
  function pitchToV4() {
    if (prefs.pitchV4) return;
    const off = c => { if (c && c.pitchOn != null) c.pitchOn = false; };
    for (const e of Object.values(mixStore)) {
      if (!e) continue;
      if (e.pitch) off(e.pitch);
      if (e.liveMixer && Array.isArray(e.liveMixer.channels)) e.liveMixer.channels.forEach(off);
    }
    try { localStorage.setItem(LS_MIX, JSON.stringify(mixStore)); } catch {}
    prefs.pitchV4 = 1; savePrefs();
  }
  function guitarsToZero() {
    if (prefs.guitarZero) return;
    for (const s of songs) {
      const a = s.audio; if (!a) continue;
      const fam = Object.keys(audioFiles(a)).filter(k => GUITAR_STEMS.includes(k)); if (!fam.length) continue;
      a.mix = a.mix || {}; for (const k of fam) a.mix[k] = 0;
    }
    for (const e of Object.values(mixStore)) {
      if (!e || !e.mix) continue;
      for (const k of GUITAR_STEMS) if (k === 'guitar' || e.mix[k] != null) e.mix[k] = 0;
    }
    try { localStorage.setItem(LS_MIX, JSON.stringify(mixStore)); } catch {}
    prefs.guitarZero = 1; savePrefs();
  }
  function carryLevels(saved, keys) {
    if (!saved || typeof saved !== 'object') return saved;
    const out = Object.assign({}, saved);
    for (const k of keys) {
      if (out[k] != null) continue;
      let p = STEM_PARENT[k]; while (p && out[p] == null) p = STEM_PARENT[p];   // guitar -> other, lead -> guitar -> other
      if (p && saved[p] != null) { out[k] = saved[p]; continue; }
      const kids = Object.keys(saved).filter(c => STEM_PARENT[c] === k && typeof saved[c] === 'number');
      if (kids.length) out[k] = kids.reduce((a, c) => a + saved[c], 0) / kids.length;
    }
    return out;
  }
  const normTitle = t => String(t || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]+/g, '');
  /** Your settings for a song: by its id, or — if a rebuild gave it a new id — by its title, moved to the new id. */
  function mixEntryFor(s) {
    if (!s) return null;
    if (mixStore[s.id]) return mixStore[s.id];
    const t = normTitle(s.title); if (!t) return null;
    const old = Object.keys(mixStore).find(id => mixStore[id] && mixStore[id].title && normTitle(mixStore[id].title) === t);
    if (!old) return null;
    mixStore[s.id] = JSON.parse(JSON.stringify(mixStore[old]));      // copied, not moved: the old copy may still be listed
    try { localStorage.setItem(LS_MIX, JSON.stringify(mixStore)); } catch {}
    return mixStore[s.id];
  }
  /** Lay your saved settings back over a song, whether it came from storage or a fresh update. */
  function applyMixStore(s) {
    const e = mixEntryFor(s); if (!e) return s;
    if (s.audio) {
      const keys = Object.keys(audioFiles(s.audio));
      for (const k of MIX_KEYS) if (e[k] != null) s.audio[k] = JSON.parse(JSON.stringify((k === 'mix' || k === 'mute') ? carryLevels(e[k], keys) : e[k]));
      if (e.sections) for (const sec of s.sections) if (e.sections[sec.name]) sec.stems = JSON.parse(JSON.stringify(carryLevels(e.sections[sec.name], keys)));
      applyBar1(s.audio);
    }
    if (e.vox) s.vox = JSON.parse(JSON.stringify(e.vox));
    if (e.voxSections) for (const sec of s.sections) if (Object.prototype.hasOwnProperty.call(e.voxSections, sec.name)) sec.vox = e.voxSections[sec.name] ? JSON.parse(JSON.stringify(e.voxSections[sec.name])) : null;
    if (e.sync) for (const sec of s.sections) {
      const t = e.sync[sec.name]; if (!t || !Array.isArray(t.bars)) continue;
      const n = sec.bars.length;
      const rows = Array.isArray(sec.sheetBars) ? sec.sheetBars.length : t.bars.length;
      if (t.bars.length !== rows) continue;               // the section now has a different number of lines
      if (t.of === n) {                                   // same length: your numbers still mean what they meant
        sec.sheetBars = t.bars.slice(); if (t.lead) sec.sheetLead = t.lead; else delete sec.sheetLead;
        sec.synced = true; delete sec.syncStale;
      } else if (t.of > 0 && rows <= n) {                 // I re-cut the section: scale rather than bin it
        // scale where each line STARTS, then take the differences — that always sums to the new
        // length and keeps the lines in order, which juggling the widths directly does not
        const k = n / t.of;
        const starts = []; let acc = 0;
        for (const b of t.bars) { starts.push(acc); acc += b; }
        const scaled = starts.map((x, i) => Math.min(n - (rows - i), Math.round(x * k)));
        for (let i = 1; i < scaled.length; i++) if (scaled[i] <= scaled[i - 1]) scaled[i] = scaled[i - 1] + 1;
        const out = scaled.map((x, i) => (i + 1 < scaled.length ? scaled[i + 1] : n) - x);
        if (out.every(x => x >= 1) && out.reduce((a, b) => a + b, 0) === n) {
          sec.sheetBars = out;
          const lead = Math.min(n - rows, Math.round((t.lead | 0) * k));
          if (lead > 0) sec.sheetLead = lead; else delete sec.sheetLead;
          sec.synced = true; sec.syncStale = true;        // scaled, so worth a listen
        }
      }
    }
    return s;
  }
  /** Entries saved before titles were kept get their song's title now, while the id still matches. */
  function tagMixTitles(list) {
    let changed = false;
    for (const s of list || []) { const e = mixStore[s.id]; if (e && !e.title && s.title) { e.title = s.title; changed = true; } }
    if (changed) try { localStorage.setItem(LS_MIX, JSON.stringify(mixStore)); } catch {}
  }
  /** One-time lift of whatever is already sitting in the saved songs, so nothing in flight is lost. */
  function seedMixStore(list) {
    if (localStorage.getItem(LS_MIX)) return;
    for (const s of list || []) {
      if (!s.audio) continue;
      const e = {};
      for (const k of MIX_KEYS) if (s.audio[k] != null) e[k] = s.audio[k];
      const secs = {}; for (const sec of s.sections) if (sec.stems && Object.keys(sec.stems).length) secs[sec.name] = sec.stems;
      if (Object.keys(secs).length) e.sections = secs;
      if (Object.keys(e).length) mixStore[s.id] = e;
    }
    try { localStorage.setItem(LS_MIX, JSON.stringify(mixStore)); } catch {}
  }

  // ---------- audio ----------
  // 44.1 kHz on purpose: the stems are 44.1 kHz files, and decodeAudioData resamples everything to the
  // context rate — matching it means no resampling at all. 'interactive' stays because the mic mixer shares this context.
  let ctx;
  try { ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 44100, latencyHint: 'interactive' }); }
  catch (e) { ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' }); }
  const kit = new SD.DrumKit(ctx);
  const transport = new SD.Transport(kit);
  const unlock = () => { if (ctx.state === 'suspended') ctx.resume(); };
  ['pointerdown', 'touchstart', 'keydown'].forEach(ev => document.addEventListener(ev, unlock, { passive: true }));

  // ---------- state ----------
  let songs = [], song = null, tl = null;
  let role = 'solo', sync = null;
  let prefs = Object.assign({ voice: true, countIn: true, followerAudio: false, syncUrl: '',
    pedalL: 'ArrowLeft', pedalR: 'ArrowRight', pedalActL: 'hold', pedalActR: 'nextSong' }, JSON.parse(localStorage.getItem(LS_PREFS) || '{}'));
  let currentBarEl = null, currentSectionIdx = -1, lastSpokenBar = null, lastSheetBar = -1;
  let wakeLock = null;

  function savePrefs() { localStorage.setItem(LS_PREFS, JSON.stringify(prefs)); }

  /** Once (0.57.3): a song's voice sound used to be written into the Vocal strip's own effects, so it was saved
      as yours and replaced anything you put there. Where a strip's saved effects are exactly some song's voice
      sound, they were never yours: clear them (the song still puts its sound on, in front of your own effects). */
  function unbakeVoxFx() {
    if (prefs.voxUnbaked) return;
    const chainOf = f => JSON.stringify((f && f.chain) || []);
    const songChains = new Set();
    for (const s of songs) { if (s.vox) songChains.add(chainOf(s.vox)); for (const sec of s.sections) if (sec.vox) songChains.add(chainOf(sec.vox)); }
    const clean = snap => { let n = 0; for (const c of (snap && snap.channels) || []) if (c.fx && songChains.has(chainOf(c.fx))) { delete c.fx; n++; } return n; };
    try {
      const base = JSON.parse(localStorage.getItem('stagedrums.mixer') || 'null');
      if (base && clean(base)) localStorage.setItem('stagedrums.mixer', JSON.stringify(base));
      let n = 0; for (const e of Object.values(mixStore)) if (e && e.liveMixer) n += clean(e.liveMixer);
      if (n) localStorage.setItem(LS_MIX, JSON.stringify(mixStore));
      if (mixer && mixer.ui && mixer.ui.isReady()) for (const ch of mixer.channels) if (ch.s.fx && songChains.has(chainOf(ch.s.fx))) ch.setFX(null);
    } catch (e) { console.warn('unbake vox fx', e); }
    prefs.voxUnbaked = 1; savePrefs();
  }
  // ---------- words follow their sections ----------
  const normWords = t => (t || '').toLowerCase().replace(/[^a-z0-9']+/g, ' ').trim();
  /** Pair each new section with the old section of the same name and the same repeat (the 2nd "Chorus" with the
      2nd "Chorus"). A section with no namesake gets nothing — it is new, and new sections bring their own words. */
  function sameNamed(oldSecs, newSecs) {
    const byName = {};
    oldSecs.forEach(o => (byName[o.name] = byName[o.name] || []).push(o));
    const seen = {};
    return newSecs.map(sec => { const k = seen[sec.name] = (seen[sec.name] || 0) + 1; return (byName[sec.name] || [])[k - 1] || null; });
  }
  /** True when an old section's words are already sung somewhere else in the new chart — carrying them would
      show the same lines twice, once where they are sung and once where they are not. */
  function wordsElsewhere(newSong, o, here) {
    const w = normWords(o.lyrics || o.sheet); if (!w) return false;
    return newSong.sections.some(sc => sc !== here && normWords(sc.lyrics || sc.sheet) === w);
  }
  /** Once (0.57.2): songs updated before the fix above can still be carrying words in the wrong sections — a
      verse's words on a solo, a chorus showing an older layout. Where a section on this device has words the
      shipped chart puts somewhere else, or words that differ from the shipped section's, take the shipped
      section's words and line timing. Words found nowhere in the shipped song are yours, typed here, and stay.
      The library as it was is kept in localStorage under stagedrums.songs.beforeWordsRepair. */
  function repairWords(shipped) {
    if (prefs.wordsRepair1) return;
    try { localStorage.setItem(LS_SONGS + '.beforeWordsRepair', localStorage.getItem(LS_SONGS) || '[]');
          localStorage.setItem(LS_MIX + '.beforeWordsRepair', localStorage.getItem(LS_MIX) || '{}'); } catch {}
    const fixed = [];
    for (const sh of shipped || []) {
      const s = songs.find(x => x.id === sh.id); if (!s) continue;
      // only where the arrangement on this device is the shipped one, so sections line up one for one
      if (s.sections.length !== sh.sections.length || s.sections.some((x, i) => x.name !== sh.sections[i].name || x.bars.length !== sh.sections[i].bars.length)) continue;
      const shippedWords = new Set(sh.sections.map(x => normWords(x.lyrics || x.sheet)).filter(Boolean));
      let n = 0;
      s.sections.forEach((sec, i) => {
        const ref = sh.sections[i];
        const mine = normWords(sec.lyrics || sec.sheet), theirs = normWords(ref.lyrics || ref.sheet);
        if (mine === theirs) return;
        if (mine && !shippedWords.has(mine) && !theirs) return;          // words you added to a section the sheet left empty
        if (ref.sheet) sec.sheet = ref.sheet; else delete sec.sheet;
        if (ref.lyrics) sec.lyrics = ref.lyrics; else delete sec.lyrics;
        if (ref.sheetBars) sec.sheetBars = ref.sheetBars.slice(); else delete sec.sheetBars;
        if (ref.sheetLead) sec.sheetLead = ref.sheetLead; else delete sec.sheetLead;
        delete sec.synced; delete sec.syncStale;
        const e = mixStore[s.id]; if (e && e.sync) delete e.sync[sec.name];   // timing placed for the wrong words
        n++;
      });
      if (n) fixed.push(s.title + ' (' + n + ')');
    }
    try { localStorage.setItem(LS_MIX, JSON.stringify(mixStore)); } catch {}
    prefs.wordsRepair1 = 1; savePrefs();
    if (fixed.length) console.log('[StageDrums] words put back in their sections: ' + fixed.join(', '));
  }

  // ---------- songs ----------
  async function loadSongs() {
    const local = JSON.parse(localStorage.getItem(LS_SONGS) || 'null');
    let shipped = []; try { shipped = await (await fetch('songs/index.json', { cache: 'no-store' })).json(); } catch {}
    shippedPitch = new Map(shipped.filter(s => s.pitchFix).map(s => [s.id, s.pitchFix]));
    if (local && local.length) {
      songs = local;
      // the three shipped demos were scaffolding, not his songs — clear them once, and only them
      if (!prefs.demosGone) {
        songs = songs.filter(s => !['demo-jam-g', 'demo-blues-a', 'demo-ballad'].includes(s.id));
        prefs.demosGone = 1; savePrefs();
      }
      seedMixStore(local); // rescue any settings still living inside the saved songs, once
      tagMixTitles(local);
      // an update may ship a newer revision of a built-in song: take it, but keep any lyrics/sheet the user attached
      for (const sh of shipped) {
        const i = songs.findIndex(s => s.id === sh.id);
        if (i < 0) { songs.push(applyMixStore(sh)); continue; }   // a song rebuilt under a new id finds your settings by title
        const old = songs[i];
        if ((sh.rev || 0) > (old.rev || 0)) {
          const merged = JSON.parse(JSON.stringify(sh));
          // Match sections by name (and which repeat of that name), never by position: a re-cut chart adds
          // wordless intros and solos, and falling back to "the old section at the same index" pasted a verse's
          // words into them and pushed every line after it out of place.
          const pair = sameNamed(old.sections, merged.sections);
          merged.sections.forEach((sec, k) => { const o = pair[k];
            if (!o) return;
            if (o.sheet && !sec.sheet && !wordsElsewhere(merged, o, sec)) { sec.sheet = o.sheet; if (o.lyrics) sec.lyrics = o.lyrics; }
            // timing you placed by ear beats timing I measured — as long as the section is still the same length
            if (o.synced && Array.isArray(o.sheetBars) && o.sheetBars.reduce((a, b) => a + b, 0) === sec.bars.length
                && Array.isArray(sec.sheetBars) && sec.sheetBars.length === o.sheetBars.length) {
              sec.sheetBars = o.sheetBars.slice(); sec.synced = true;
              if (o.sheetLead) sec.sheetLead = o.sheetLead; else delete sec.sheetLead;
            } });
          if (old.audio && !merged.audio) merged.audio = old.audio; // keep a recording the user attached
          songs[i] = applyMixStore(merged); // your faders, mutes and effects go back on top of the new copy
        } else {
          // the loudness measurement is ours, not a setting of yours: take it at any revision
          if (sh.audio && sh.audio.level && old.audio && JSON.stringify(old.audio.stems || old.audio.file) === JSON.stringify(sh.audio.stems || sh.audio.file)) old.audio.level = JSON.parse(JSON.stringify(sh.audio.level));
          // words are a pure addition: take a shipped sheet even at the same revision, so lyrics added
          // to a song you already have on this device still reach it. Never overwrite words you typed.
          const pair = sameNamed(old.sections, sh.sections);
          sh.sections.forEach((sec, k) => { const o = pair[k];
            if (!o || !sec.sheet || o.sheet) return;
            o.sheet = sec.sheet; if (sec.lyrics) o.lyrics = sec.lyrics; if (sec.sheetBars) o.sheetBars = sec.sheetBars;
          });
        }
      }
    } else songs = shipped.map(applyMixStore); // a cleared library still gets your mixes back
    repairWords(shipped);
    unbakeVoxFx();
    guitarsToZero();
    pitchToV2(); pitchToV3(); pitchToV4();
    persistSongs();
    renderSongList();
    const lastId = prefs.lastSong;
    selectSong(songs.find(s => s.id === lastId) || songs[0]);
  }
  // every fader, mute, effect and key change already routes through here, so this is the one place
  // that needs to also write the settings to their own store
  function persistSongs() { localStorage.setItem(LS_SONGS, JSON.stringify(songs)); saveMix(); }
  /** Chord as shown on stage: transposed when the song is playing in a different key than it was charted in. */
  const keySemis = () => (song && song.audio && song.audio.key && song.audio.key.semitones) || 0;
  const disp = name => keySemis() ? SD.transposeLine(name, keySemis()) : name;
  /** A record cut below standard pitch can be lifted back up (`audio.standard`), so you play the chart's shapes in
      standard tuning. That moves the recording only — the chart's chords are already the standard-tuning shapes. */
  const liftSemis = () => (song && song.audio && song.audio.standard && song.tuningSemis) ? -(song.tuningSemis | 0) : 0;
  /**
   * How much of a chart is measured rather than guessed, in one mark you can read at a glance.
   *   (nothing)  the words were found and placed from the recording
   *   ~          placed, but worth a listen — some of it was interpolated
   *   ?          the recording could not be transcribed; the chart is as the sheet had it
   *   ·          no recording at all, running on the click track
   * A mark is not a fault, it is how much to trust the chart when you are relying on it live.
   */
  function chartMark(s) {
    if (!(s.audio && (s.audio.stems || s.audio.file))) return ' <i class="mk click" title="No recording yet — this one runs on the click track">·</i>';
    const c = s.check;
    if (!c) return '';
    if (c.heard != null && c.heard < 0.55) return ` <i class="mk warn" title="Only ${Math.round(c.heard*100)}% of the words could be heard in the recording, so the lines sit where the chord sheet put them, not where they are sung. Worth an hour on the Sync page.">?</i>`;
    if ((c.notes || []).length) return ` <i class="mk soft" title="${esc((c.notes||[]).join(' · '))}">~</i>`;
    return '';
  }
  /**
   * Fuzzy match: every letter you type has to appear in order, but not next to each other, so
   * "wtl" finds Weight of Love and "fkpl" finds Fake Plastic Trees. Scoring rewards the things that
   * make a match feel right — letters that start a word, runs that stay together, and a hit early
   * in the title — so the song you meant comes first rather than merely appearing somewhere.
   * Returns null when a letter is missing, which is what filters the list.
   */
  function fuzzy(q, text) {
    const t = text.toLowerCase(); let score = 0, i = 0, run = 0, first = -1;
    for (const ch of q) {
      const at = t.indexOf(ch, i);
      if (at < 0) return null;
      if (first < 0) first = at;
      const starts = at === 0 || /[^a-z0-9]/.test(t[at - 1]);
      run = at === i ? run + 1 : 0;
      score += 1 + (starts ? 6 : 0) + run * 2;
      i = at + 1;
    }
    return score - first * 0.15 - (t.length - q.length) * 0.02;   // earlier and tighter wins
  }
  function searchScore(s, q) {
    if (!q) return 0;
    const title = fuzzy(q, s.title);
    const rest = fuzzy(q, `${s.title} ${s.artist || ''} ${(s.tags || []).join(' ')}`);
    if (title == null && rest == null) return null;
    return Math.max(title == null ? -99 : title + 8, rest == null ? -99 : rest);  // the title counts for more
  }
  function renderSongList() {
    const ul = $('songList'); ul.innerHTML = '';
    const q = ($('songSearch').value || '').trim().toLowerCase();
    // Alphabetical by title, so a song is where you expect it when you are looking for it in a hurry.
    // A search re-orders by how well each one matches instead.
    let list = songs.map(s => ({ s, score: searchScore(s, q) })).filter(x => x.score !== null);
    if (q) list.sort((a, b) => b.score - a.score || a.s.title.localeCompare(b.s.title));
    else list.sort((a, b) => a.s.title.localeCompare(b.s.title, undefined, { sensitivity: 'base' }));
    for (const { s } of list) {
      const li = document.createElement('li');
      li.innerHTML = `<div>${esc(s.title)}${chartMark(s)}</div><div class="artist">${esc(s.artist || '')} · ${s.bpm} bpm · ${s.time || '4/4'}${s.audio && (s.audio.stems || s.audio.file) ? ' · \u266a' : ''}</div>`;
      li.className = song && s.id === song.id ? 'active' : '';
      li.onclick = () => {
        if (role === 'follower') { sendCmd({ cmd: 'song', id: s.id }); return; } // the iPad drives the computer
        transport.stop(); selectSong(s); broadcastSong();
      };
      ul.appendChild(li);
    }
    if (q && !list.length) ul.innerHTML = '<li class="hint" style="padding:14px">Nothing matches that.</li>';
  }
  $('songSearch').oninput = () => renderSongList();

  // ---------- sets (running orders for a show) ----------
  // The library is every song you own; a set is the order you'll play some of them tonight. Sets live in
  // their own store so no song update can touch them, and the host sends them to the iPad so both show the
  // same list. Only the computer edits them; the iPad taps a song to make the computer load it.
  const LS_SETS = 'stagedrums.sets';
  let setsState = { sets: [], current: null, live: null };
  try { Object.assign(setsState, JSON.parse(localStorage.getItem(LS_SETS) || '{}') || {}); } catch {}
  const setById = id => setsState.sets.find(x => x.id === id) || null;
  const currentSet = () => setById(setsState.current);
  const liveSet = () => setById(setsState.live);
  function saveSets(broadcastToo) {
    try { localStorage.setItem(LS_SETS, JSON.stringify(setsState)); } catch {}
    if (broadcastToo !== false && role === 'host' && sync) sync.send({ type: 'sets', sets: setsState.sets, live: setsState.live });
    renderSets(); renderSetBadge();
  }
  function broadcastSets() { if (role === 'host' && sync) sync.send({ type: 'sets', sets: setsState.sets, live: setsState.live }); }
  function newSet() {
    const name = prompt('Name for the new set', 'Set ' + (setsState.sets.length + 1)); if (!name) return;
    const set = { id: 's' + Date.now().toString(36), name: name.trim(), songs: [] };
    setsState.sets.push(set); setsState.current = set.id; saveSets();
  }
  /** How long a song runs: the recording if we have one, otherwise the bar count at its tempo. */
  function songSeconds(sg) {
    const bt = sg.audio && sg.audio.barTimes;
    if (bt && bt.length > 1 && sg.audio.edit && SD.Edit) return SD.Edit.playedSeconds(sg.audio.edit, bt);
    if (bt && bt.length > 1) return bt[bt.length - 1] - bt[0];
    const bars = (sg.sections || []).reduce((a, sc) => a + (sc.bars ? sc.bars.length : 0) * (sc.repeat || 1), 0);
    return bars * 4 * 60 / (sg.bpm || 120);
  }
  function clock(sec) { sec = Math.round(sec); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; }
  /** "8 songs \u00b7 34 min \u00b7 2 without a recording" \u2014 what you want to know before a show. */
  function setSummary(st) {
    const list = st.songs.map(id => songs.find(x => x.id === id)).filter(Boolean);
    if (!list.length) return '';
    const secs = list.reduce((a, sg) => a + songSeconds(sg), 0);
    const noAudio = list.filter(sg => !(sg.audio && (sg.audio.stems || sg.audio.file))).length;
    return `${list.length} song${list.length === 1 ? '' : 's'} \u00b7 ${clock(secs)} of music`
      + (noAudio ? ` \u00b7 ${noAudio} still on the click track` : '')
      + ` \u00b7 about ${clock(secs + list.length * 45)} on stage with a little talking`;
  }
  function renderSets() {
    const pick = $('setPick'); pick.innerHTML = '';
    if (!setsState.sets.length) { const o = document.createElement('option'); o.textContent = 'No sets yet'; o.value = ''; pick.appendChild(o); }
    for (const st of setsState.sets) { const o = document.createElement('option'); o.value = st.id; o.textContent = st.name + (st.id === setsState.live ? '  · live' : ''); pick.appendChild(o); }
    const cur = currentSet() || setsState.sets[0] || null; if (cur) { setsState.current = cur.id; pick.value = cur.id; }
    const editable = role !== 'follower';
    $('btnNewSet').hidden = !editable; $('btnRenameSet').hidden = !editable || !cur; $('btnDeleteSet').hidden = !editable || !cur;
    $('chkSetLive').checked = !!cur && cur.id === setsState.live; $('chkSetLive').disabled = !cur || !editable;
    $('setAdd').hidden = !editable || !cur; $('setAddList').hidden = !editable || !cur;
    const ol = $('setList'); ol.innerHTML = '';
    $('setTotal').textContent = cur ? setSummary(cur) : '';
    if (!cur) return;
    const liveIdx = song && cur.id === setsState.live ? cur.songs.indexOf(song.id) : -1;
    cur.songs.forEach((id, idx) => {
      const sg = songs.find(x => x.id === id); if (!sg) return;
      const li = document.createElement('li'); li.draggable = editable;
      li.className = (song && sg.id === song.id ? 'active' : '') + (idx === liveIdx + 1 ? ' next' : '');
      li.innerHTML = `<div class="t"><div>${esc(sg.title)}</div><div class="artist">${esc(sg.artist || '')} · ${sg.bpm} bpm${sg.audio && (sg.audio.stems || sg.audio.file) ? ' · ♪' : ''}</div></div>` + (editable ? `<button class="rm" title="Remove from this set">✕</button>` : '');
      li.querySelector('.t').onclick = () => { if (role === 'follower') { sendCmd({ cmd: 'song', id: sg.id }); return; } transport.stop(); selectSong(sg); broadcastSong(); };
      const rm = li.querySelector('.rm'); if (rm) rm.onclick = e => { e.stopPropagation(); cur.songs.splice(idx, 1); saveSets(); };
      if (editable) {
        li.ondragstart = e => { e.dataTransfer.setData('text/plain', String(idx)); li.classList.add('dragging'); };
        li.ondragend = () => li.classList.remove('dragging');
        li.ondragover = e => { e.preventDefault(); li.classList.add('over'); };
        li.ondragleave = () => li.classList.remove('over');
        li.ondrop = e => { e.preventDefault(); li.classList.remove('over'); const from = +e.dataTransfer.getData('text/plain'); if (isNaN(from) || from === idx) return; const [m] = cur.songs.splice(from, 1); cur.songs.splice(idx, 0, m); saveSets(); };
      }
      ol.appendChild(li);
    });
    renderSetAdd();
  }
  function renderSetAdd() {
    const cur = currentSet(); const ul = $('setAddList'); ul.innerHTML = '';
    const q = ($('setAdd').value || '').trim().toLowerCase(); if (!cur || !q) return;
    songs.filter(sg => `${sg.title} ${sg.artist || ''}`.toLowerCase().includes(q)).slice(0, 12).forEach(sg => {
      const li = document.createElement('li');
      li.innerHTML = `<div>+ ${esc(sg.title)}</div><div class="artist">${esc(sg.artist || '')}${cur.songs.includes(sg.id) ? ' · already in this set' : ''}</div>`;
      li.onclick = () => { cur.songs.push(sg.id); $('setAdd').value = ''; saveSets(); };
      ul.appendChild(li);
    });
  }
  /** "Set: Friday · 3/12" in the header while a set is in use, so you always know where you are in the night. */
  function renderSetBadge() {
    const live = liveSet(); const el = $('setBadge'); if (!el) return;
    if (!live) { el.hidden = true; return; }
    const i = song ? live.songs.indexOf(song.id) : -1;
    el.hidden = false; el.textContent = `${live.name} · ${i < 0 ? '–' : i + 1}/${live.songs.length}`;
  }
  /** Play is the stage view; Sets and Sync are workbenches that get the whole window. */
  function showTab(which) {
    if (!['play', 'sets', 'sync'].includes(which)) which = 'play';
    prefs.tab = which; savePrefs();
    for (const t of ['play', 'sets', 'sync']) $('nav' + t[0].toUpperCase() + t.slice(1)).classList.toggle('on', which === t);
    document.querySelector('main.layout').hidden = which !== 'play';
    $('pageSets').hidden = which !== 'sets'; $('pageSync').hidden = which !== 'sync';
    document.body.classList.toggle('offstage', which !== 'play');
    if (which === 'sets') renderSets();
    if (which === 'sync' && typeof renderSync === 'function') { renderSync(true); if ($('syncMonitor').checked) syncMonitorOn(true); renderSyncNow(); }
    else if (typeof syncMonitorOn === 'function') syncMonitorOn(false);
  }
  $('navPlay').onclick = () => showTab('play'); $('navSets').onclick = () => showTab('sets'); $('navSync').onclick = () => showTab('sync');
  $('btnNewSet').onclick = newSet;
  $('setPick').onchange = () => { setsState.current = $('setPick').value || null; saveSets(false); };
  $('btnRenameSet').onclick = () => { const cur = currentSet(); if (!cur) return; const n = prompt('Rename this set', cur.name); if (n && n.trim()) { cur.name = n.trim(); saveSets(); } };
  $('btnDeleteSet').onclick = () => { const cur = currentSet(); if (!cur) return; if (!confirm(`Delete the set "${cur.name}"? The songs themselves stay in the library.`)) return;
    setsState.sets = setsState.sets.filter(x => x !== cur); if (setsState.live === cur.id) setsState.live = null; setsState.current = setsState.sets[0] ? setsState.sets[0].id : null; saveSets(); };
  $('chkSetLive').onchange = () => { const cur = currentSet(); if (!cur) return; setsState.live = $('chkSetLive').checked ? cur.id : null; saveSets(); };
  $('setAdd').oninput = renderSetAdd;

  // ---------- waveform editor: trimmed start + cuts (edit.js, wave-editor.js) ----------
  // The song keeps its full chart and timeline; bars the edit leaves out are skipped by the transport
  // and hidden from the chart. editMap.cut[b] = 1 for a bar that doesn't play.
  let editMap = null;
  const isCut = b => !!(editMap && editMap.cut[b]);
  const keptIn = (a, b) => { let n = 0; for (let i = a; i < b; i++) if (!isCut(i)) n++; return n; };
  function applyEditMap() {
    const a = song && song.audio;
    editMap = (a && a.edit && tl && SD.Edit) ? SD.Edit.toBars(a.edit, a.barTimes, tl.total) : null;
    if (editMap && !editMap.any) editMap = null;
    const ratio = (a && a.tempo && a.tempo.ratio) || 1;
    transport.setEdit(editMap ? { cut: editMap.cut, startSec: editMap.startSec / ratio } : null);
    renderEditStatus();
  }
  function renderEditStatus() {
    const el = $('editStatus'); if (!el) return;
    const a = song && song.audio, has = !!(a && a.barTimes && Object.keys(audioFiles(a)).length);
    $('btnWave').hidden = !has || role === 'follower';
    if (!editMap) { el.textContent = ''; return; }
    const cuts = SD.Edit.cuts(a.edit).length, sb = editMap.startSec;
    el.textContent = `✂ Edited: ${sb > 0.05 ? `starts at ${clock(sb)} (bar ${editMap.top + 1})` : 'starts at the top'}` +
      (editMap.cutBars ? ` · ${editMap.cutBars} bar${editMap.cutBars === 1 ? '' : 's'} left out${cuts ? ` in ${cuts} cut${cuts === 1 ? '' : 's'}` : ''}` : '') + ` · plays ${clock(songSeconds(song))}`;
  }
  /** Called by the editor with a new edit list (or null): save it, re-map it, redraw the chart, tell the iPad. */
  /**
   * Bar 1 moved by hand in the waveform editor: `audio.bar1 = { t, was }`, recording seconds. Only bar 1's line
   * moves — every later bar line stays where it was measured — so it is for putting the count-in's "1" on the
   * song's real downbeat, not for re-gridding. Kept with your mix, outside the song, so an update doesn't lose
   * it; if an update re-measures bar 1 itself (`was` no longer matches), the update wins and this is dropped.
   */
  function applyBar1(a) {
    const b = a && a.bar1, bt = a && a.barTimes;
    if (!b || !bt || bt.length < 3) return;
    if (Math.abs(bt[0] - b.t) < 1e-4) return;
    if (Math.abs(bt[0] - b.was) > 0.02 || !(b.t >= 0 && b.t < bt[1] - 0.2)) { delete a.bar1; return; }
    a.barTimes = bt.slice(); a.barTimes[0] = b.t;
  }
  function setBar1(t) {
    if (!song || !song.audio || !song.audio.barTimes) return;
    const a = song.audio, was = a.bar1 ? a.bar1.was : a.barTimes[0];
    a.barTimes = a.barTimes.slice();
    if (t == null || Math.abs(t - was) < 0.002) { a.barTimes[0] = was; delete a.bar1; }
    else { t = Math.max(0, Math.min(a.barTimes[1] - 0.2, +t)); a.bar1 = { t: +t.toFixed(3), was }; a.barTimes[0] = a.bar1.t; }
    transport.stop(true); setPlayUI();
    applyEditMap(); persistSongs(); broadcastSong();
    renderChart(); renderPads(); updateNow(transport._pausedPos || 0, true);
    applyBacking();   // the transport takes its bar grid when the recording is attached
  }
  function setSongEdit(edit) {
    if (!song || !song.audio) return;
    const e = SD.Edit.normalize(edit);
    if (e) song.audio.edit = e; else delete song.audio.edit;
    applyEditMap(); persistSongs(); broadcastSong();
    renderChart(); renderPads(); updateNow(transport.playing ? Math.max(0, transport.position()) : (transport._pausedPos || 0), true);
  }

  function selectSong(s) {
    if (!s) { song = null; tl = null; $('chart').innerHTML = '<p class="hint" style="padding:20px">Import a song to get started.</p>'; return; }
    song = s; transport.setSong(s); tl = transport.tl; applyEditMap();
    prefs.lastSong = s.id; savePrefs();
    $('bpm').value = transport.bpm;
    renderSongList(); renderChart(); renderBeats(); renderPads(); syncBandUI(); renderSets(); renderSetBadge(); renderKey();
    updateNow(0, true);
    applyBacking(); pushSongKey();
  }
  /** Tell the live mixer what key we're in so "follow song" pitch correction tunes to the right notes. */
  function pushSongKey() {
    try { renderKey(); } catch (e) {}
    try { applyLiveMixerForSong(); } catch (e) { console.warn('live mixer per song:', e); }
    try { if (SD.applyVoxNow) SD.applyVoxNow(); } catch (e) { console.warn('vocal fx per song:', e); }
    if (!song || !mixer || !mixer.setSongKey) return;
    // The same key the now-bar shows: the song's stated key, else the one worked out from all of its chords.
    // (It used to be the first chord, which for a song that opens on the IV or V — Heaven Sent, Trick To
    // Happy, Rooster, Bob Away My Blues — tuned you to the wrong scale.) Pitch correction follows the key,
    // never the chord of the moment, so a chart whose chord changes land late can't throw it off.
    let root = null, minor = false;
    const m = song.key && String(song.key).trim().match(/^([A-G](?:#|b)?)(m(?!aj)|min)?/);
    if (m) { root = ({ C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11 })[m[1]]; minor = !!m[2]; }
    else { const d = SD.detectKey && SD.detectKey(song); if (d) { root = d.root; minor = d.mode === 'minor'; } }
    if (root == null) return;
    // what you actually hear: the chart's key, moved by a record cut below standard pitch and by any key change
    const sounding = root + (song.tuningSemis | 0) + liftSemis() + keySemis();
    mixer.setSongKey(((sounding % 12) + 12) % 12, minor ? 2 : 1);
  }

  // ---------- chart ----------
  function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
  // ---------- sheet view (chords over lyrics, like a UG chords page) ----------
  function hasSheet() { return !!(song && song.sections.some(s => s.sheet)); }
  // Words whenever the song has them; the chord grid is only for songs without a sheet (no toggle since 0.55.1)
  function viewMode() { return hasSheet() ? 'sheet' : 'grid'; }
  /** Build sheet lines for a section with each chord token mapped to a timeline bar index. */
  function sheetLines(secIdx, synth) {
    const secDef = synth ? Object.assign({}, song.sections[secIdx], synth) : song.sections[secIdx];
    const sec = tl.sections[secIdx];
    const raw = String(secDef.sheet || '').split('\n');
    const lines = []; // {chordLine, text, tokens:[{col,name}]}
    for (let i = 0; i < raw.length; i++) {
      const l = raw[i]; if (!l.trim()) continue;
      if (SD.isChordLine(l.trim())) {
        // Bar pipes are punctuation on paper, not chords: the chips already read as separate bars,
        // and a "|" chip you can tap for a shape is nonsense.
        const tokens = []; const re = /\S+/g; let m;
        while ((m = re.exec(l))) if (!/^(\(?x\d\)?|\|)$/i.test(m[0])) tokens.push({ col: m.index, name: m[0] });
        const next = raw[i + 1]; const hasText = next != null && next.trim() && !SD.isChordLine(next.trim());
        lines.push({ chordLine: l, text: hasText ? next : '', tokens }); if (hasText) i++;
      } else lines.push({ chordLine: '', text: l, tokens: [] });
    }
    // "%" means "same chord again" — the way it is written on paper. Keep it on the page, but remember
    // what is actually ringing so that tapping it still shows you the shape.
    let ringing = null;
    for (const l of lines) for (const t of l.tokens) {
      if (t.name === '%' || t.name === '/') t.play = ringing;
      else ringing = t.play = t.name;
    }
    // map tokens → bars: sequential when the token count equals the bar count, else proportional per chord line
    const chordLines = lines.filter(l => l.tokens.length); const nTok = chordLines.reduce((n, l) => n + l.tokens.length, 0);
    const perRepeat = secDef.bars.length;
    if (Array.isArray(secDef.sheetBars) && secDef.sheetBars.length === chordLines.length) { // explicit bars per chord line
      // sheetLead: bars of the section that pass before the first line is sung (a verse that starts
      // two bars in). The first line's share still counts from the section start, so the sum of
      // sheetBars stays equal to the section length and every older chart reads exactly as before.
      const lead = Math.max(0, Math.min(perRepeat - 1, secDef.sheetLead | 0));
      let start = lead;
      chordLines.forEach((l, li) => { const lb = Math.max(1, secDef.sheetBars[li] - (li === 0 ? lead : 0)); const n = l.tokens.length, base = Math.floor(lb / n), rem = lb - base * n; let b = start;
        l.tokens.forEach((t, i) => { t.bar = sec.start + Math.min(perRepeat - 1, n > lb ? start + Math.floor(i * lb / n) : b); b += base + (i === 0 ? rem : 0); }); start += lb; });
    } else if (nTok === perRepeat) { let b = 0; for (const l of chordLines) for (const t of l.tokens) t.bar = sec.start + b++; }
    else {
      const per = perRepeat / Math.max(1, chordLines.length); let start = 0;
      chordLines.forEach((l, li) => { const lb = Math.round((li + 1) * per) - Math.round(li * per);
        const n = l.tokens.length, base = Math.floor(lb / n), rem = lb - base * n; let b = start;
        l.tokens.forEach((t, i) => { t.bar = sec.start + Math.min(perRepeat - 1, n > lb ? start + Math.floor(i * lb / n) : b); b += base + (i === 0 ? rem : 0); });
        start += lb; });
    }
    // every row gets a bar, not just the ones with chords over them: a chord row starts at its first token,
    // and rows of words alone are spread between their neighbours — that's what makes the highlight walk down
    // the page line by line and the page scroll itself
    const last = sec.start + perRepeat - 1;
    lines.forEach(l => { if (l.tokens.length) l.bar = l.tokens[0].bar; });
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].bar != null) continue;
      let p = i - 1; while (p >= 0 && lines[p].bar == null) p--;
      let n = i + 1; while (n < lines.length && lines[n].bar == null) n++;
      const from = p >= 0 ? lines[p].bar : sec.start, to = n < lines.length ? lines[n].bar : last + 1;
      const gapRows = (n < lines.length ? n : lines.length) - (p >= 0 ? p : -1);
      const k = i - (p >= 0 ? p : -1);
      lines[i].bar = Math.min(last, Math.round(from + (to - from) * k / gapRows));
    }
    return lines;
  }
  function renderSheetSection(sec, div, synth) {
    const lines = sheetLines(sec.index, synth);
    const wrap = document.createElement('div'); wrap.className = 'sheet';
    for (const l of lines) {
      const row = document.createElement('div'); row.className = 'sl'; if (l.bar != null) row.dataset.bar = l.bar;
      if (l.tokens.length) {
        const ch = document.createElement('div'); ch.className = 'sl-ch'; let pos = 0;
        for (const t of l.tokens) {
          ch.appendChild(document.createTextNode(l.chordLine.slice(pos, t.col)));
          const b = document.createElement('span'); b.className = 'chd'; b.textContent = disp(t.name); b.dataset.bar = t.bar; b.onclick = ev => { ev.stopPropagation(); if (t.play) showChordPop(t.play, t.bar, b); };
          ch.appendChild(b); pos = t.col + t.name.length;
        }
        row.appendChild(ch);
        row.dataset.from = Math.min(...l.tokens.map(t => t.bar));
      }
      const tx = document.createElement('div'); tx.className = 'sl-tx'; tx.textContent = l.text || ' '; row.appendChild(tx);
      // a chords-only line (an instrumental) doesn't spend a second, empty line on words; a blank spacer stays short
      if (!(l.text || '').trim()) row.classList.add(l.tokens.length ? 'nowords' : 'blank');
      wrap.appendChild(row);
    }
    div.appendChild(wrap);
  }
  /** Keep what's playing on screen. Scrolls only once whatever is lit drifts out of a comfortable band,
      so the page doesn't crawl under you on every bar — and never while you're scrolling it by hand.
      Uses rects rather than offsetTop because bars sit inside a positioned section and rows don't. */
  let scrollUntil = 0, handUntil = 0;
  function keepInView(el, padTop, padBottom, ahead) {
    if (!el) return;
    const now = performance.now(); if (now < scrollUntil || now < handUntil) return;
    const ch = $('chart'), r = el.getBoundingClientRect(), c = ch.getBoundingClientRect();
    // `ahead` is what must stay on screen — the line you'll be singing shortly, not the one you're on.
    // `el` is still what gets positioned, so the lit line never scrolls off the top to chase it.
    const w = (ahead || el).getBoundingClientRect();
    const top = padTop || 72, bottom = padBottom || 120;
    if (r.top >= c.top + top && w.bottom <= c.bottom - bottom) return;
    // sit the lit line higher when we're reading ahead, so there is room below for what's coming
    ch.scrollTo({ top: Math.max(0, ch.scrollTop + (r.top - c.top) - ch.clientHeight * (ahead && ahead !== el ? 0.24 : 0.32)), behavior: 'smooth' });
    scrollUntil = now + 450; // let the smooth scroll land before measuring again
  }
  // a hand on the chart wins for a few seconds — you looked ahead on purpose
  ['pointerdown', 'wheel', 'touchmove'].forEach(ev =>
    document.addEventListener(ev, e => { if ($('chart').contains(e.target)) handUntil = performance.now() + 4000; }, { passive: true, capture: true }));

  /** A readable chord line for a section that has no words: its bars, four to a row, with the bars
      each row covers so the highlight walks it at the same pace as a sung line. */
  function instrumentalSheet(sec, secDef) {
    const per = secDef.bars.length, rows = [], bars = [];
    for (let i = 0; i < per; i += 4) {
      const run = [];
      for (let j = i; j < Math.min(i + 4, per); j++) run.push(String(secDef.bars[j]).split(/\s+/)[0]);
      rows.push(run.map(c => c.padEnd(8)).join('').trimEnd());
      bars.push(Math.min(4, per - i));
    }
    const label = /solo|lead/i.test(sec.name) ? '(solo)' : /intro|interlude|break|riff|outro|ending|fade/i.test(sec.name) ? '(' + sec.name.toLowerCase() + ')' : '';
    return { sheet: rows.join('\n') + (label ? '\n ' + label : ''), sheetBars: bars };
  }
  function updateSheetHighlight(barIdx) {
    if (viewMode() !== 'sheet') return;
    const secIdx = tl.bars[barIdx].section; const secEl = document.querySelector(`.section[data-section="${secIdx}"]`); if (!secEl) return;
    // active chord token = last token whose bar <= current (within this section)
    let best = null; secEl.querySelectorAll('.chd').forEach(c => { const b = +c.dataset.bar; if (b <= barIdx && (!best || b >= +best.dataset.bar)) best = c; });
    document.querySelectorAll('.chd.on').forEach(c => { if (c !== best) c.classList.remove('on'); });
    if (best) best.classList.add('on');
    // the lit line is the last row that has started, chords or words alike
    let row = null; secEl.querySelectorAll('.sl[data-bar]').forEach(r => { const b = +r.dataset.bar; if (b <= barIdx && (!row || b >= +row.dataset.bar)) row = r; });
    document.querySelectorAll('.sl.now').forEach(r => { if (r !== row) r.classList.remove('now'); });
    if (!row) return;
    row.classList.add('now');
    // Lead the singer, don't chase them. Scrolling only when the lit line is about to leave the screen
    // puts the next verse under your chin exactly when you need to have already read it. So the line
    // that has to stay visible is the one LEAD rows ahead — across the section break, which is where
    // it matters most — and when the page does move, the lit line lands high enough to leave room
    // for what's coming. Rows are in document order, so this crosses into the next section by itself.
    const LEAD = 2;
    const all = [...document.querySelectorAll('.sl[data-bar]')];
    const i = all.indexOf(row);
    const ahead = i >= 0 ? all[Math.min(all.length - 1, i + LEAD)] : row;
    keepInView(row, 60, 140, ahead);
  }
  // ---------- chord shapes ----------
  // Tapping a chord used to jump the transport. On stage what you actually want from a chord you
  // half-remember is the shape, so a tap shows it and the popover keeps the jump on a button.
  let popJumpBar = null;
  function showChordPop(name, bar, el) {
    if (!SD.chordDiagram) return;
    const pop = $('chordPop'), body = $('chordPopBody');
    body.innerHTML = SD.chordDiagram(disp(name));
    popJumpBar = bar;
    $('chordPopJump').hidden = bar == null;
    pop.hidden = false;
    const r = el.getBoundingClientRect(), pr = pop.getBoundingClientRect();
    let left = r.left + r.width / 2 - pr.width / 2, top = r.bottom + 8;
    if (top + pr.height > innerHeight - 8) top = Math.max(8, r.top - pr.height - 8);
    pop.style.left = Math.max(8, Math.min(left, innerWidth - pr.width - 8)) + 'px';
    pop.style.top = top + 'px';
  }
  function hideChordPop() { $('chordPop').hidden = true; popJumpBar = null; }
  $('chordPopClose').onclick = hideChordPop;
  $('chordPopJump').onclick = () => { const b = popJumpBar; hideChordPop(); if (b == null) return;
    transport.playing ? queueSection(tl.bars[b].section, false) : jumpTo(b); };
  document.addEventListener('pointerdown', e => {
    if ($('chordPop').hidden) return;
    if (!$('chordPop').contains(e.target) && !e.target.closest('.chd,.chord')) hideChordPop();
  }, true);
  window.addEventListener('resize', hideChordPop);

  /** "Key of A · capo 2" under the section name, so you know what you are walking into. */
  function renderKey() {
    const el = $('nowKey'); if (!el) return;
    if (!song) { el.hidden = true; return; }
    const stated = song.key, capo = song.capo, tune = song.tuningSemis | 0;
    const k = stated || (SD.detectKey ? (SD.detectKey(song) || {}).name : null);
    if (!k && !capo && !tune) { el.hidden = true; return; }
    const shifted = keySemis() ? SD.transpose(k, keySemis()) : k;
    // A record cut below standard pitch is the usual reason a chart's shapes fight the track. Say it
    // as a guitarist would — the instruction, not the arithmetic — and note the alternative.
    const half = Math.abs(tune) === 1 ? '\u00bd step' : Math.abs(tune) === 2 ? 'a whole step' : Math.abs(tune) + ' semitones';
    el.hidden = false;
    el.innerHTML = (k ? `Key of <b>${esc(shifted)}</b>${stated ? '' : '<span title="worked out from the chords in this chart, not from the recording"> ?</span>'}` : '')
      + (capo ? `${k ? ' \u00b7 ' : ''}<span class="capo">capo ${esc(String(capo))}</span>` : '')
      + (tune && !liftSemis() ? `${(k || capo) ? ' \u00b7 ' : ''}<span class="capo" title="the recording is pitched below standard, so these shapes only line up if you tune down too — or tick Raise to standard tuning in the backing panel">tune down ${half}</span>` : '')
      + (tune && liftSemis() ? `${(k || capo) ? ' \u00b7 ' : ''}<span class="capo" title="the record is raised ${half} so these shapes work in standard tuning">standard tuning</span>` : '');
  }

  // the same toggle sits in the header, because on the iPad the sidebar is closed while you play

  function renderChart() {
    const chart = $('chart'); chart.innerHTML = '';
    const sheetOn = viewMode() === 'sheet';
    // the words get the screen: the now-bar shrinks to one line and stops repeating the line being sung
    document.body.classList.toggle('words', sheetOn);
    tl.sections.forEach(sec => {
      const secDef = song.sections[sec.index];
      const div = document.createElement('div'); div.className = 'section'; div.dataset.section = sec.index;
      const rep = secDef.repeat > 1 ? ` ×${secDef.repeat}` : '';
      if (secDef.fade) div.classList.add('fading');
      const kept = editMap ? keptIn(sec.start, sec.end) : sec.count, cutHere = sec.count - kept;
      div.innerHTML = `<div class="section-head"><span class="name">${esc(sec.name)}</span>
        <span class="meta">${kept} bars${rep}${cutHere ? ` (${cutHere} cut)` : ''} · ${esc(secDef.groove || song.groove || 'rock')}${secDef.fade ? ' · the record is fading here' : ''}</span>
        <span class="jump">tap to jump</span></div>`;
      if (!kept) {   // cut whole in the waveform editor: a thin marker, so you can see it's gone rather than wonder
        div.classList.add('cutsec'); div.querySelector('.meta').textContent = `✂ cut (${sec.count} bars)`; chart.appendChild(div); return;
      }
      div.querySelector('.section-head').onclick = () => transport.playing ? queueSection(sec.index, false) : jumpTo(transport._keptFrom(sec.start));
      if (sheetOn && (secDef.sheet || sec.count)) {
        // An intro, interlude or solo usually has no words. Left as a grid it gave the sheet nothing to
        // light and nothing to scroll to, so the iPad sat still through the whole interlude. Sections
        // without words get a chord line built from their own bars instead, four to a row.
        renderSheetSection(sec, div, secDef.sheet ? null : instrumentalSheet(sec, secDef));
        if (cutHere) markSheetCuts(div, sec);
        if (secDef.notes) { const nt = document.createElement('div'); nt.className = 'notes'; nt.textContent = secDef.notes; div.appendChild(nt); }
        chart.appendChild(div); return;
      }
      const bars = document.createElement('div'); bars.className = 'bars';
      bars.style.gridTemplateColumns = `repeat(${Math.min(4, Math.max(2, secDef.bars.length >= 4 ? 4 : secDef.bars.length))}, 1fr)`;
      for (let i = sec.start; i < sec.end; i++) {
        const b = tl.bars[i];
        const el = document.createElement('div'); el.className = 'bar' + (b.custom ? ' midi-bar' : ''); el.dataset.bar = i;
        el.innerHTML = `<span class="num">${b.barInSection + 1}${b.repeat ? `·${b.repeat + 1}` : ''}</span>` +
          b.chords.map((c, ci) => `<span class="chord" data-ci="${ci}">${esc(disp(c.name))}</span>`).join('') +
          (b.fill ? '<span class="fill">fill</span>' : '');
        el.onclick = () => jumpTo(i);
        el.querySelectorAll('.chord').forEach((sp, ci) => { sp.onclick = ev => { ev.stopPropagation(); showChordPop(b.chords[ci].name, i, sp); }; });
        if (isCut(i)) {
          el.classList.add('cut');
          if (!isCut(i - 1) || i === sec.start) { let n = 0; while (i + n < sec.end && isCut(i + n)) n++; bars.appendChild(cutMark(n)); }
        }
        bars.appendChild(el);
      }
      div.appendChild(bars);
      if (secDef.notes) { const nt = document.createElement('div'); nt.className = 'notes'; nt.textContent = secDef.notes; div.appendChild(nt); }
      if (secDef.lyrics) { const ly = document.createElement('div'); ly.className = 'lyric'; ly.textContent = secDef.lyrics; div.appendChild(ly); }
      chart.appendChild(div);
    });
  }
  function cutMark(n) { const m = document.createElement('div'); m.className = 'cutmark'; m.textContent = `✂ ${n} bar${n === 1 ? '' : 's'} cut`; return m; }
  /** Sheet view: a row whose bars are all cut is hidden (with one marker per run); a chord in a cut bar is struck through. */
  function markSheetCuts(div, sec) {
    const rows = [...div.querySelectorAll('.sl[data-bar]')];
    rows.forEach((r, k) => {
      const a = +r.dataset.bar, b = k + 1 < rows.length ? Math.max(a + 1, +rows[k + 1].dataset.bar) : sec.end;
      if (keptIn(a, b) === 0) r.classList.add('cut');
    });
    rows.forEach((r, k) => {
      if (!r.classList.contains('cut') || (k > 0 && rows[k - 1].classList.contains('cut'))) return;
      let e = k; while (e + 1 < rows.length && rows[e + 1].classList.contains('cut')) e++;
      const a = +r.dataset.bar, b = e + 1 < rows.length ? +rows[e + 1].dataset.bar : sec.end;
      r.parentNode.insertBefore(cutMark(Math.max(1, (b - a) - keptIn(a, b))), r);
    });
    div.querySelectorAll('.chd').forEach(c => { if (isCut(+c.dataset.bar)) c.classList.add('cutc'); });
  }
  function renderBeats() {
    const b = $('beats'); b.innerHTML = '';
    for (let i = 0; i < tl.sig.beats; i++) { const d = document.createElement('div'); d.className = 'beat' + (i === 0 ? ' one' : ''); b.appendChild(d); }
  }

  /** Lines of a section's lyrics mapped to bars: an explicit per-bar array ("lyricBars"), or lines spread evenly across the section. */
  function lyricForBar(barIdx) {
    const bar = tl.bars[barIdx]; if (!bar) return ['', ''];
    const secDef = song.sections[bar.section]; const sec = tl.sections[bar.section];
    let lines = Array.isArray(secDef.lyricBars) ? secDef.lyricBars : null;
    if (!lines) {
      const raw = String(secDef.lyrics || '').split('\n').map(s => s.trim()).filter(Boolean);
      if (!raw.length) return ['', ''];
      lines = new Array(secDef.bars.length).fill('');
      raw.forEach((l, i) => { const b = Math.min(secDef.bars.length - 1, Math.floor(i * secDef.bars.length / raw.length)); lines[b] = lines[b] ? lines[b] + ' / ' + l : l; });
    }
    const bi = bar.barInSection;
    let cur = ''; for (let i = bi; i >= 0; i--) if (lines[i]) { cur = lines[i]; break; }
    let next = ''; for (let i = bi + 1; i < lines.length; i++) if (lines[i]) { next = lines[i]; break; }
    if (!next) { const ns = song.sections[bar.section + 1]; if (ns && ns.lyrics) next = String(ns.lyrics).split('\n').map(s => s.trim()).filter(Boolean)[0] || ''; }
    return [cur, next];
  }

  // Called every animation frame while playing, and on jumps
  function updateNow(pos, force) {
    if (!tl) return;
    const beatsPerBar = tl.sig.beats;
    if (pos < 0) { // count-in
      $('nowSection').textContent = 'Count-in'; currentSectionIdx = -1;
      const first = tl.bars[Math.floor(transport._countFrom || 0)];
      $('nowChord').textContent = first ? disp(first.chords[0].name) : '—';
      const beat = Math.floor((pos + 1) * beatsPerBar);
      setBeat(beat);
      $('barCounter').textContent = `Bar — / ${tl.total}`;
      setWhere(`Count-in · ${Math.min(beatsPerBar, Math.max(1, beat + 1))} of ${beatsPerBar}`);
      return;
    }
    const barIdx = Math.min(tl.total - 1, Math.floor(pos));
    const bar = tl.bars[barIdx];
    if (!bar) return;
    const beatInBar = (pos - barIdx) * beatsPerBar;
    setBeat(Math.floor(beatInBar));
    // current chord within bar
    let chord = bar.chords[0];
    for (const c of bar.chords) if (beatInBar >= c.at - 1e-6) chord = c;
    $('nowChord').textContent = disp(chord.name);
    const sec = tl.sections[bar.section];
    if (bar.section !== currentSectionIdx || force) {
      currentSectionIdx = bar.section;
      $('nowSection').textContent = sec.name;
      document.querySelectorAll('.section.current').forEach(e => e.classList.remove('current'));
      const se = document.querySelector(`.section[data-section="${bar.section}"]`);
      if (se) { se.classList.add('current');
        if (viewMode() !== 'sheet') { const ch = $('chart'), r = se.getBoundingClientRect(), c = ch.getBoundingClientRect();
          ch.scrollTo({ top: Math.max(0, ch.scrollTop + (r.top - c.top) - 8), behavior: 'smooth' }); scrollUntil = performance.now() + 450; } }
      renderLive();
      if ($('stemScope').value === 'live') renderStemMix(); // faders follow the section that's playing
    }
    const barsLeft = editMap ? keptIn(barIdx, sec.end) : sec.end - barIdx;
    $('nextIn').textContent = `in ${barsLeft} bar${barsLeft === 1 ? '' : 's'}`;
    $('barCounter').textContent = `Bar ${barIdx + 1} / ${tl.total}  ·  ${sec.name} ${bar.barInSection + 1}/${sec.count}`;
    setWhere(whereText(barIdx));
    const [lyr, lyrNext] = lyricForBar(barIdx);
    if ($('nowLyric').textContent !== lyr) $('nowLyric').textContent = lyr;
    if ($('nextLyric').textContent !== lyrNext) $('nextLyric').textContent = lyrNext;
    // the sheet has no per-bar elements, so its highlight follows the bar number itself
    if (barIdx !== lastSheetBar || force) { lastSheetBar = barIdx; updateSheetHighlight(barIdx); }
    // bar highlighting (grid view)
    const el = document.querySelector(`.bar[data-bar="${barIdx}"]`);
    if (el !== currentBarEl || force) {
      if (currentBarEl) currentBarEl.classList.remove('now');
      document.querySelectorAll('.bar.done').forEach(e => e.classList.remove('done'));
      for (let i = 0; i < barIdx; i++) { const d = document.querySelector(`.bar[data-bar="${i}"]`); if (d && tl.bars[i].section === bar.section) d.classList.add('done'); }
      if (currentBarEl) currentBarEl.querySelectorAll('.chord.on').forEach(c => c.classList.remove('on'));
      currentBarEl = el; if (el) el.classList.add('now');
      keepInView(el); // a 24-bar verse is taller than the screen: follow the bar, not just the section
    }
    if (el) el.querySelectorAll('.chord').forEach((c, i) => c.classList.toggle('on', bar.chords[i] === chord));
  }
  let lastBeat = -1;
  function setBeat(beat) {
    if (beat === lastBeat) return; lastBeat = beat;
    $('beats').querySelectorAll('.beat').forEach((d, i) => d.classList.toggle('on', i === beat));
    flashBeat(beat);
  }

  // ---------- the big "where am I" line ----------
  // For the stretches you play without the record in your ears (a muted intro, a guitar-and-voice verse):
  // section, bar of the section, and which lyric line, in type you can read from the mic, plus the beat
  // as big numbers and a flash of the whole strip on every beat (stronger on 1).
  let whereLast = '';
  function setWhere(t) { if (t !== whereLast) { whereLast = t; $('whereText').textContent = t; } }
  function whereText(barIdx) {
    const bar = tl.bars[barIdx], sec = tl.sections[bar.section], secDef = song.sections[bar.section] || {};
    const n = editMap ? keptIn(sec.start, sec.end) : sec.count;
    const b = editMap ? keptIn(sec.start, barIdx) + 1 : bar.barInSection + 1;
    let out = `${sec.name} · bar ${b} of ${n}`;
    const lines = String(secDef.lyrics || '').split('\n').map(s => s.trim()).filter(Boolean);
    if (lines.length) {
      // lyric rows carry how many bars each spans (sheetBars); without them, spread the lines evenly
      let line = 1; const sb = secDef.sheetBars, lead = +secDef.sheetLead || 0;
      if (Array.isArray(sb) && sb.length === lines.length) { let acc = lead; sb.forEach((k, i) => { if (bar.barInSection >= acc) line = i + 1; acc += k; }); }
      else line = Math.min(lines.length, Math.floor(bar.barInSection * lines.length / Math.max(1, secDef.bars.length)) + 1);
      out += ` · line ${line} of ${lines.length}`;
    }
    return out;
  }
  let whereBeatsN = 0, flashT = 0;
  function flashBeat(beat) {
    const n = tl ? tl.sig.beats : 4, box = $('whereBeats');
    if (whereBeatsN !== n) { whereBeatsN = n; box.innerHTML = Array.from({ length: n }, (_, i) => `<span>${i + 1}</span>`).join(''); }
    box.querySelectorAll('span').forEach((s, i) => { s.classList.toggle('on', i === beat); s.classList.toggle('one', i === 0 && beat === 0); });
    if (beat < 0 || !transport.playing) return;
    const w = $('where'); w.classList.remove('flash', 'flash1'); void w.offsetWidth;
    w.classList.add(beat === 0 ? 'flash1' : 'flash');
    clearTimeout(flashT); flashT = setTimeout(() => w.classList.remove('flash', 'flash1'), 140);
  }

  function raf() {
    if (transport.playing) updateNow(transport.position());
    requestAnimationFrame(raf);
  }
  requestAnimationFrame(raf);

  // ---------- voice cues ----------
  function speak(text) {
    if (!prefs.voice || !('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text); u.rate = 1.15; u.volume = prefs.cueVoice ?? 1;
    if (u.volume <= 0.001) return;
    speechSynthesis.speak(u);
  }
  transport.onBar = (barIdx) => {
    if (!tl) return;
    if (barIdx < 0) { lastSpokenBar = null; const s = tl.bars[transport._countFrom || 0]; if (s) speak(tl.sections[s.section].name); return; }
    if (barIdx === lastSpokenBar) return; lastSpokenBar = barIdx;
    const bar = tl.bars[barIdx]; if (!bar) return;
    const sec = tl.sections[bar.section];
    // announce the upcoming section one bar early (or two bars early for long sections)
    const lead = sec.count >= 8 ? 2 : 1;
    if (barIdx === sec.end - lead) {
      const n = transport.predictNext(bar.section);
      if (n === bar.section) speak(transport.hold ? 'Again' : 'One more');
      else if (n >= 0) speak(tl.sections[n].name);
      else speak('Ending');
    }
  };
  transport.onLive = () => renderLive();
  transport.onStop = () => { updateNow(transport._pausedPos || 0, true); setPlayUI(); setBeat(-1); releaseWake(); };

  // ---------- controls ----------
  transport.onStart = () => setPlayUI();   // a start that had to wait for the audio engine to wake up
  function setPlayUI() { $('btnPlay').textContent = transport.playing ? '■ Stop' : '▶ Play'; $('btnPlay').classList.toggle('primary', !transport.playing); }
  // Hard jump (restarts with count-in when playing). Used when stopped, or for tapping a specific bar.
  function jumpTo(bar) {
    if (role === 'follower') return sendCmd({ cmd: 'jump', bar });
    transport.jumpTo(bar); updateNow(bar, true);
  }
  // ---- live arrangement (Prime-style) ----
  function queueSection(section, now) {
    if (!tl) return;
    if (role === 'follower') return sendCmd({ cmd: 'queue', section, now: !!now });
    if (!transport.playing) { transport.queueSection(section); updateNow(tl.sections[section].start, true); renderLive(); return; }
    if (transport.queued && transport.queued.section === section && !now) transport.clearQueue(); // tap again to un-queue
    else transport.queueSection(section, now);
  }
  function setHold(on) { if (role === 'follower') return sendCmd({ cmd: 'hold', on }); transport.setHold(on); }
  function addExtra() { if (role === 'follower') return sendCmd({ cmd: 'extra' }); transport.addExtra(1); }
  function goNow() { if (role === 'follower') return sendCmd({ cmd: 'go' }); transport.goNow(); }
  function renderPads() {
    const p = $('pads'); p.innerHTML = '';
    tl.sections.forEach(sec => {
      const b = document.createElement('button'); b.className = 'pad'; b.dataset.section = sec.index;
      // A fade is the recording getting quieter, so it is the one section holding makes no sense on.
      // Marked rather than blocked: you may well want to sit in it while you finish talking.
      if (song.sections[sec.index] && song.sections[sec.index].fade) b.classList.add('fade');
      if (editMap && !keptIn(sec.start, sec.end)) b.classList.add('cutsec');   // all of it cut in the waveform editor
      b.innerHTML = `<span class="pname">${esc(sec.name)}</span><span class="pmeta">${editMap ? keptIn(sec.start, sec.end) : sec.count} bars</span>`;
      b.onclick = () => queueSection(sec.index, false);
      // long-press (or right-click) = go at the next bar
      let timer; b.onpointerdown = () => { timer = setTimeout(() => { timer = null; queueSection(sec.index, true); }, 550); };
      b.onpointerup = b.onpointerleave = () => { if (timer) clearTimeout(timer); };
      b.oncontextmenu = e => { e.preventDefault(); queueSection(sec.index, true); };
      p.appendChild(b);
    });
    renderLive();
  }
  function renderLive() {
    if (!tl) return;
    const cur = tl.bars[transport.currentBar()] ? tl.bars[transport.currentBar()].section : 0;
    document.querySelectorAll('.pad').forEach(el => {
      const i = +el.dataset.section;
      el.classList.toggle('current', i === cur);
      el.classList.toggle('held', i === cur && (transport.hold || transport.extra > 0));
      el.classList.toggle('queued', !!transport.queued && transport.queued.section === i);
      el.classList.toggle('done', i < cur && !(transport.queued && transport.queued.section === i));
      const meta = el.querySelector('.pmeta'); const sec = tl.sections[i];
      const isFade = !!(song.sections[i] && song.sections[i].fade);
      meta.textContent = `${editMap ? keptIn(sec.start, sec.end) : sec.count} bars` + (isFade ? ' · fading' : '') + (i === cur && transport.extra > 0 ? ` · +${transport.extra}` : '') + (transport.queued && transport.queued.section === i ? (transport.queued.now ? ' · next bar' : ' · queued') : '');
    });
    const curPad = document.querySelector('.pad.current'); if (curPad) curPad.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
    $('btnHold').classList.toggle('on', transport.hold);
    $('btnExtra').textContent = transport.extra > 0 ? `+${transport.extra} pass${transport.extra > 1 ? 'es' : ''}` : '+1 pass';
    $('btnExtra').classList.toggle('on', transport.extra > 0);
    $('btnGo').classList.toggle('armed', !!transport.queued && transport.queued.now);
    // "Next:" readout
    const n = transport.predictNext(cur);
    $('nextSection').textContent = n === cur ? (transport.hold ? `${tl.sections[cur].name} (hold)` : `${tl.sections[cur].name} again`) : n >= 0 ? tl.sections[n].name : 'End';
  }
  $('btnHold').onclick = () => setHold(!transport.hold);
  $('btnExtra').onclick = addExtra;
  $('btnGo').onclick = goNow;
  function play() {
    if (!tl) return;
    if (role === 'follower') return sendCmd({ cmd: transport.playing ? 'stop' : 'play' });
    // Pressed while the song's recording is still loading: starting now would run without it, and the
    // recording arriving a moment later stops the transport (setAudio) — so Play seemed to need two
    // presses after switching songs. Hold the press instead and start the moment the recording is in.
    if (!transport.playing && backingLoading) {
      playWhenLoaded = !playWhenLoaded;
      setAudioStatus(playWhenLoaded ? 'Loading recording… starts as soon as it is ready.' : 'Loading recording…');
      $('btnPlay').textContent = playWhenLoaded ? '… Starting' : '▶ Play';
      return;
    }
    if (transport.playing) transport.stop();
    else { transport.countIn = $('chkCountIn').checked; transport.start(transport._pausedPos || 0); requestWake(); }
    setPlayUI();
  }
  function sectionStep(dir) {
    if (!tl) return;
    const cur = tl.bars[transport.currentBar()].section;
    const target = Math.min(tl.sections.length - 1, Math.max(0, cur + dir));
    if (transport.playing) queueSection(target, true); else jumpTo(tl.sections[target].start);
  }
  $('btnPlay').onclick = play;
  $('btnPrev').onclick = () => sectionStep(-1);
  $('btnNext').onclick = () => sectionStep(1);
  $('chkCountIn').checked = prefs.countIn; $('chkCountIn').onchange = () => { prefs.countIn = $('chkCountIn').checked; savePrefs(); };
  $('chkVoice').checked = prefs.voice; $('chkVoice').onchange = () => { prefs.voice = $('chkVoice').checked; savePrefs(); };
  $('chkFollowerAudio').checked = prefs.followerAudio; $('chkFollowerAudio').onchange = () => { prefs.followerAudio = $('chkFollowerAudio').checked; savePrefs(); applyRoleAudio(); };
  function setBpm(v) {
    if (role === 'follower') return sendCmd({ cmd: 'bpm', bpm: v });
    transport.setBpm(v); $('bpm').value = transport.bpm; if (song) { song.bpm = transport.bpm; persistSongs(); }
  }
  $('bpm').onchange = () => setBpm(+$('bpm').value);
  $('tempoDown').onclick = () => setBpm(transport.bpm - 2);
  $('tempoUp').onclick = () => setBpm(transport.bpm + 2);
  // ---------- foot pedal (a Bluetooth HID pedal is a keyboard; map its two keys) ----------
  const pedal = { learning: null, last: { L: 0, R: 0 } };
  function nextSong() {
    if (!songs.length) return;
    let s = null;
    const live = liveSet();
    if (live && live.songs.length) {
      // a set that's in use is the running order: the pedal walks it and stops at the end rather than wrapping
      const i = song ? live.songs.indexOf(song.id) : -1;
      const nextId = i < 0 ? live.songs[0] : live.songs[i + 1];
      if (!nextId) return;
      s = songs.find(x => x.id === nextId);
    }
    // No set in use: walk the library in the order you see it, which is alphabetical.
    if (!s) {
      const by = songs.slice().sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
      const i = song ? by.findIndex(x => x.id === song.id) : -1;
      s = by[(i + 1) % by.length];
    }
    if (role === 'follower') return sendCmd({ cmd: 'song', id: s.id });
    transport.stop(); selectSong(s); broadcastSong(); setPlayUI();
  }
  // What each side of the pedal does. A two-button pedal is worth more than one fixed pair of actions:
  // some nights you want to loop a section and jump songs, some nights you want to walk the chart.
  const PEDAL_ACTIONS = {
    hold:        ['Loop this section',   () => setHold(!transport.hold)],
    nextSong:    ['Next song',           () => nextSong()],
    nextSection: ['Next section',        () => sectionStep(1)],
    prevSection: ['Previous section',    () => sectionStep(-1)],
    goNow:       ['Go now (jump early)', () => goNow()],
    extra:       ['+1 pass',             () => addExtra()],
    playStop:    ['Play / stop',         () => play()],
    none:        ['Nothing',             () => {}],
  };
  function renderPedal() {
    for (const side of ['L', 'R']) {
      const sel = $('pedalAct' + side);
      if (!sel.options.length) sel.innerHTML = Object.entries(PEDAL_ACTIONS).map(([k, [label]]) => `<option value="${k}">${esc(label)}</option>`).join('');
      sel.value = prefs['pedalAct' + side] || 'none';
      sel.onchange = () => { prefs['pedalAct' + side] = sel.value; savePrefs(); };
    }
    $('pedalKeyL').textContent = prefs.pedalL || '—'; $('pedalKeyR').textContent = prefs.pedalR || '—';
    $('pedalLearnL').classList.toggle('learning', pedal.learning === 'L'); $('pedalLearnR').classList.toggle('learning', pedal.learning === 'R');
    $('pedalLearnL').textContent = pedal.learning === 'L' ? 'Tap pedal…' : 'Learn'; $('pedalLearnR').textContent = pedal.learning === 'R' ? 'Tap pedal…' : 'Learn';
  }
  $('pedalLearnL').onclick = () => { pedal.learning = pedal.learning === 'L' ? null : 'L'; renderPedal(); };
  $('pedalLearnR').onclick = () => { pedal.learning = pedal.learning === 'R' ? null : 'R'; renderPedal(); };
  renderPedal();
  window.addEventListener('keydown', e => {
    if (pedal.learning) { // capture the key this pedal button sends
      e.preventDefault(); e.stopPropagation();
      if (pedal.learning === 'L') prefs.pedalL = e.code; else prefs.pedalR = e.code;
      pedal.learning = null; savePrefs(); renderPedal(); return;
    }
    const side = e.code && e.code === prefs.pedalL ? 'L' : e.code && e.code === prefs.pedalR ? 'R' : null;
    if (!side) return;
    if (e.target.matches('input,textarea,select') || document.querySelector('dialog[open]')) return;
    e.preventDefault(); e.stopPropagation();
    if (e.repeat) return; // a held pedal must not machine-gun
    const t = Date.now(); if (t - pedal.last[side] < 250) return; pedal.last[side] = t;
    const el = $(side === 'L' ? 'pedalKeyL' : 'pedalKeyR'); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 300);
    const act = PEDAL_ACTIONS[prefs['pedalAct' + side]] || PEDAL_ACTIONS.none; act[1]();
  }, true);

  document.addEventListener('keydown', e => {
    if (e.target.matches('input,textarea,select')) return;
    if (e.code === 'Space') { e.preventDefault(); play(); }
    else if (e.key === 'ArrowRight' || e.key === ']') sectionStep(1);
    else if (e.key === 'ArrowLeft' || e.key === '[') sectionStep(-1);
    else if (e.key === 'l' || e.key === 'h') setHold(!transport.hold);
    else if (e.key === '+' || e.key === '=') addExtra();
    else if (e.key === 'Enter') goNow();
    else if (/^[1-9]$/.test(e.key) && tl && tl.sections[+e.key - 1]) queueSection(+e.key - 1, e.shiftKey);
    else if (e.key === 'f') document.body.classList.toggle('perform');
  });
  // double-tap the now-bar to hide the sidebar (performance mode)
  let lastTap = 0; $('nowSection').parentElement.addEventListener('click', () => { const t = Date.now(); if (t - lastTap < 350) document.body.classList.toggle('perform'); lastTap = t; });

  // mix
  const mixMap = { volKick: 'kick', volSnare: 'snare', volHat: 'hat', volCym: 'cym', volTom: 'tom', volPerc: 'perc', volClick: 'click', volCount: 'count' };
  for (const [id, bus] of Object.entries(mixMap)) {
    const el = $(id); if (prefs[id] != null) el.value = prefs[id];
    kit.setLevel(bus, +el.value);
    el.oninput = () => { kit.setLevel(bus, +el.value); prefs[id] = +el.value; savePrefs(); };
  }
  // cue panel: the click slider here and the one in Drum mix are the same control
  $('cueClick').value = $('volClick').value;
  $('cueClick').oninput = () => { $('volClick').value = $('cueClick').value; $('volClick').dispatchEvent(new Event('input')); };
  $('volClick').addEventListener('input', () => { $('cueClick').value = $('volClick').value; });
  if (prefs.cueVoice != null) $('cueVoice').value = prefs.cueVoice;
  $('cueVoice').oninput = () => { prefs.cueVoice = +$('cueVoice').value; savePrefs(); };
  $('cueMaster').oninput = () => { sendCmd({ cmd: 'master', value: +$('cueMaster').value }); };
  if (prefs.volMaster != null) $('volMaster').value = prefs.volMaster;
  kit.setMaster(+$('volMaster').value);
  $('volMaster').oninput = () => { kit.setMaster(+$('volMaster').value); prefs.volMaster = +$('volMaster').value; savePrefs(); };

  // wake lock (keeps iPad/laptop screen on)
  async function requestWake() { try { if ('wakeLock' in navigator && !wakeLock) wakeLock = await navigator.wakeLock.request('screen'); } catch {} }
  function releaseWake() { try { wakeLock && wakeLock.release(); } catch {} wakeLock = null; }

  // ---------- import / edit / export ----------
  const grooveNames = Object.keys(SD.GROOVES);
  $('impGroove').innerHTML = grooveNames.map(g => `<option value="${g}">${g} — ${SD.GROOVES[g].desc}</option>`).join('');
  $('grooveList').textContent = grooveNames.join(', ');
  $('btnNewSong').onclick = () => { $('impAttach').checked = false; $('impText').placeholder = 'Paste the chords text from Ultimate Guitar…'; $('dlgImport').showModal(); };
  // "Paste lyrics" = the same dialog, pre-set to attach the words to the song you're on (the chart keeps its bars)
  $('btnLyrics').onclick = () => {
    if (!song) return;
    if (role === 'follower') return alert('Paste the lyrics on the computer — it holds the song library.');
    $('impAttach').checked = true; $('impText').placeholder = `Paste the chords-and-lyrics text for "${song.title}" — keep the [Verse 1] / [Chorus] headers.`;
    $('dlgImport').showModal(); $('impText').focus();
  };
  $('dlgImport').addEventListener('close', () => {
    if ($('dlgImport').returnValue !== 'ok') return;
    const text = $('impText').value.trim(); if (!text) return;
    try {
      if ($('impAttach').checked && song) {
        const n = SD.attachSheet(song, text); persistSongs(); prefs.view = 'sheet'; savePrefs(); selectSong(song); broadcastSong();
        $('impText').value = ''; alert(n ? `Attached lyrics and chords to ${n} section${n === 1 ? '' : 's'} of "${song.title}".` : 'No sections matched — check the [Verse]/[Chorus] headers.');
        return;
      }
      let s;
      if (text.startsWith('{')) { s = JSON.parse(text); s.id = s.id || 'song-' + Date.now().toString(36); }
      else s = SD.parseChordSheet(text, { title: $('impTitle').value, artist: $('impArtist').value, bpm: +$('impBpm').value, time: $('impTime').value, groove: $('impGroove').value, barsPerLine: +$('impBarsPerLine').value });
      if ($('impTitle').value) s.title = $('impTitle').value;
      if ($('impArtist').value) s.artist = $('impArtist').value;
      songs.push(s); persistSongs(); transport.stop(); selectSong(s); broadcastSong();
      $('impText').value = ''; $('impTitle').value = ''; $('impArtist').value = '';
    } catch (e) { alert('Import failed: ' + e.message); }
  });
  $('btnAiPrompt').onclick = async () => {
    const p = SD.aiPrompt($('impText').value, { title: $('impTitle').value, artist: $('impArtist').value });
    try { await navigator.clipboard.writeText(p); alert('Prompt copied. Paste it (with the chord sheet) into Claude/ChatGPT, then paste the JSON it returns back here and Import.'); }
    catch { prompt('Copy this prompt:', p); }
  };
  $('btnEdit').onclick = () => { if (!song) return; $('editText').value = JSON.stringify(song, null, 2); $('dlgEdit').showModal(); };
  $('dlgEdit').addEventListener('close', () => {
    if ($('dlgEdit').returnValue !== 'ok') return;
    try {
      const s = JSON.parse($('editText').value); s.id = song.id;
      songs[songs.indexOf(song)] = s; persistSongs(); transport.stop(); selectSong(s); broadcastSong();
    } catch (e) { alert('Invalid JSON: ' + e.message); }
  });
  $('btnExport').onclick = () => {
    if (!song) return;
    const blob = new Blob([JSON.stringify(song, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = song.title.replace(/[^\w]+/g, '_') + '.json'; a.click();
  };
  $('btnDelete').onclick = () => {
    if (!song || !confirm(`Delete "${song.title}"?`)) return;
    songs = songs.filter(s => s !== song); persistSongs(); transport.stop(); selectSong(songs[0]);
  };

  // ---------- MIDI ----------
  const midiOut = new SD.MidiOut();
  async function initMidi() {
    try {
      const outs = await midiOut.init(ctx);
      const sel = $('midiOut');
      sel.innerHTML = '<option value="">MIDI out: off</option>' + outs.map(o => `<option value="${o.id}">${esc(o.name)}</option>`).join('');
      if (prefs.midiOut && outs.some(o => o.id === prefs.midiOut)) { sel.value = prefs.midiOut; midiOut.select(prefs.midiOut); transport.midi = midiOut; }
      midiOut.access.onstatechange = () => initMidi();
    } catch (e) { $('midiOut').innerHTML = '<option value="">MIDI out: unavailable</option>'; $('midiOut').title = e.message; }
  }
  $('midiOut').onchange = () => {
    prefs.midiOut = $('midiOut').value; savePrefs();
    midiOut.select(prefs.midiOut); transport.midi = midiOut.port ? midiOut : null;
  };
  $('midiOut').addEventListener('pointerdown', () => { if (!midiOut.access) initMidi(); }, { once: true });
  $('chkMidiNotes').onchange = () => { midiOut.sendNotes = $('chkMidiNotes').checked; };
  $('chkMidiClock').onchange = () => { midiOut.sendClock = $('chkMidiClock').checked; };
  $('btnMidiExport').onclick = () => {
    if (!song) return;
    const bytes = SD.exportMidi(song);
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([bytes], { type: 'audio/midi' }));
    a.download = song.title.replace(/[^\w]+/g, '_') + '.mid'; a.click();
  };
  $('btnMidiImport').onclick = () => { if (song) $('midiFile').click(); };
  $('midiFile').onchange = async () => {
    const f = $('midiFile').files[0]; if (!f) return;
    try {
      const parsed = SD.parseMidi(await f.arrayBuffer());
      const res = SD.midiToBars(parsed, song.time);
      const filled = res.bars.filter(Boolean).length;
      if (!filled) throw new Error('No drum notes found (looked for GM drum notes 35–59).');
      const useTempo = res.bpm && res.bpm !== song.bpm && confirm(`MIDI file tempo is ${res.bpm} BPM (song is ${song.bpm}). Use ${res.bpm}?`);
      song.midiBars = res.bars; if (useTempo) song.bpm = res.bpm;
      persistSongs(); transport.stop(); selectSong(song); broadcastSong();
      $('midiInfo').textContent = `Imported ${filled} bars of drums from ${f.name} (${res.bars.length} bars total; song has ${tl.total}). Bars marked ♪ play the imported part; others fall back to grooves.`;
    } catch (e) { alert('MIDI import failed: ' + e.message); }
    $('midiFile').value = '';
  };
  $('btnMidiClear').onclick = () => { if (song && song.midiBars) { delete song.midiBars; persistSongs(); transport.stop(); selectSong(song); broadcastSong(); } };

  // ---------- sync roles ----------
  // "server stopped" outranks the reconnect chatter that follows it: the socket is about to die on
  // purpose, and on stage the useful thing to read is why, not that we're still trying.
  let quitUntil = 0;
  function setSyncStatus(text, cls) {
    if (performance.now() < quitUntil && text !== 'server stopped') return;
    const p = $('syncStatus'); p.textContent = text; p.className = 'pill ' + (cls || '');
  }
  function defaultWsUrl() {
    if (location.protocol.startsWith('http') && location.hostname && location.hostname !== '' && !/github\.io|pages\.dev|netlify/.test(location.hostname))
      return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host;
    return prefs.syncUrl || '';
  }
  function applyRoleAudio() {
    transport.audible = role !== 'follower' || prefs.followerAudio;
    $('cueMasterRow').hidden = role !== 'follower';
    if (typeof setLatency === 'function') setLatency();
    if ($('btnWave') && song) renderEditStatus();
  }
  function connect(url) {
    if (sync) sync.close(); sync = null;
    if (!url) { setSyncStatus('offline'); return; }
    prefs.syncUrl = url; savePrefs();
    sync = new SD.SyncClient(url, role, {
      onStatus: (s) => setSyncStatus(s.connected ? `${role} · ±${(s.rtt / 2).toFixed(0)}ms` : 'reconnecting…', s.connected ? 'ok' : 'warn'),
      onMessage: onSyncMessage,
    });
    setSyncStatus('connecting…', 'warn');
    if (role === 'host') setTimeout(() => { broadcastSets(); broadcastSong(); broadcastState(); }, 1200);
  }
  function broadcastSong() { if (sync && role === 'host' && song) sync.send({ type: 'song', song }); }
  let lastState = null;
  function broadcastState() { if (lastState && sync && role === 'host') sync.send(lastState); }
  transport.onAnchor = (st) => {
    if (role !== 'host') return;
    lastState = { type: 'state', songId: song && song.id, playing: st.playing, bpm: st.bpm, hold: st.hold, extra: st.extra, queued: st.queued, pausedPos: st.pausedPos,
      anchorBar: st.anchorBar, anchorServerMs: sync ? SD.ctxToServer(ctx, sync, st.anchorCtxTime) : 0, countIn: st.countIn, countShift: st.countShift || 0, barSec: st.barSec, audio: st.audio, master: +$('volAudio').value };
    if (sync && sync.connected) sync.send(lastState);
  };
  function onSyncMessage(m) {
    if (m.type === 'updated') { showBanner(m.version); return; }
    // a follower just joined (or rejoined) and the server wants the real state, not its cache
    if (m.type === 'needState') { if (role === 'host') { broadcastSets(); broadcastSong(); if (lastState) sync.send(lastState); else sync.send({ type: 'state', songId: song && song.id, playing: false, bpm: transport.bpm, pausedPos: transport._pausedPos || 0 }); } return; }
    // the computer stopped the server on purpose: say so on the iPad rather than leaving it
    // guessing at a dead socket while it retries forever
    if (m.type === 'serverQuit') { quitUntil = performance.now() + 10000; setSyncStatus('server stopped', 'warn'); return; }
    if (role === 'host' && m.type === 'cmd') {
      switch (m.cmd) {
        case 'play': if (!transport.playing) play(); break;
        case 'stop': if (transport.playing) play(); break;
        case 'jump': jumpTo(m.bar); break;
        case 'bpm': setBpm(m.bpm); break;
        case 'hold': setHold(!!m.on); break;
        case 'extra': addExtra(); break;
        case 'go': goNow(); break;
        case 'queue': queueSection(m.section, m.now); break;
        case 'key': if (song && song.audio) setKey(+m.semitones || 0); break;
        case 'standard': if (song && song.audio) setStandard(!!m.on); break;
        case 'tempo': if (song && song.audio) setTempo(+m.ratio || 1); break;
        case 'master': { const v = Math.max(0, Math.min(1.5, +m.value || 0)); $('volAudio').value = v; $('volAudio').dispatchEvent(new Event('input')); break; }
        case 'resync': broadcastSong(); if (lastState) sync.send(lastState); break;
        case 'song': { const s = songs.find(x => x.id === m.id); if (s) { transport.stop(); selectSong(s); broadcastSong(); setPlayUI(); } break; }
        case 'fx': if (song && song.audio) { song.audio.fx = song.audio.fx || {}; if (m.fx) song.audio.fx[m.stem] = m.fx; else delete song.audio.fx[m.stem]; transport.setStemFX(m.stem, m.fx || null); persistSongs(); renderStemMix(); broadcastSong(); } break;
        case 'stem': if (song && song.audio) { const a = song.audio; a.mix = a.mix || {}; a.mute = a.mute || {};
            if (m.section != null) { const sc = song.sections[m.section]; if (sc) { sc.stems = sc.stems || {}; sc.stems[m.k] = m.level; } }
            else a.mix[m.k] = m.level;
            a.mute[m.k] = !!m.mute; applyStemsNow(); persistSongs(); renderStemMix(); broadcastSong(); } break;
      }
      return;
    }
    if (role !== 'follower') return;
    if (m.type === 'sets') { setsState.sets = m.sets || []; setsState.live = m.live || null; if (!currentSet()) setsState.current = setsState.live || (setsState.sets[0] && setsState.sets[0].id) || null; saveSets(false); return; }
    if (m.type === 'song') {
      const s = m.song; const i = songs.findIndex(x => x.id === s.id);
      if (i >= 0) songs[i] = s; else songs.push(s); persistSongs();
      const noAudio = x => JSON.stringify(Object.assign({}, x, { audio: x.audio ? { key: x.audio.key, tempo: x.audio.tempo, edit: x.audio.edit || null } : null, sections: x.sections.map(sc => Object.assign({}, sc, { stems: null })) }));
      if (song && s.id === song.id && noAudio(s) === noAudio(song)) { // only the stem mix changed: keep playing, just update the faders
        song.audio = s.audio; s.sections.forEach((sc, i) => { if (sc.stems) song.sections[i].stems = sc.stems; else delete song.sections[i].stems; });
        renderStemMix(); if ($('dlgFx').open) renderFx(); return; }
      selectSong(s); return;
    }
    if (m.type === 'state') {
      lastHeard = performance.now();
      if (song && m.songId && m.songId !== song.id) { const s = songs.find(x => x.id === m.songId); if (s) selectSong(s); }
      if (!tl) return;
      transport.syncTo(m, SD.serverToCtx(ctx, sync, m.anchorServerMs));
      if (m.master != null && document.activeElement !== $('cueMaster')) $('cueMaster').value = m.master;
      $('bpm').value = transport.bpm; setPlayUI(); renderLive();
      if (!m.playing) { updateNow(m.pausedPos || 0, true); setBeat(-1); }
      else requestWake();
    }
  }
  // A follower only ever plays because the host told it to. If the host has said nothing for a while
  // and we are still rolling, we are rolling alone — stop, rather than showing a song the computer
  // is not playing.
  let lastHeard = 0;
  setInterval(() => {
    if (role !== 'follower' || !transport.playing) return;
    if (lastHeard && performance.now() - lastHeard > 8000) {
      transport.stop(true); setPlayUI(); setSyncStatus('lost the computer', 'warn');
      if (sync && sync.connected) sync.send({ type: 'cmd', cmd: 'resync' });
    }
  }, 2000);
  function sendCmd(c) { if (sync) sync.send(Object.assign({ type: 'cmd' }, c)); }

  $('roleSelect').value = prefs.role || 'solo';
  $('roleSelect').onchange = () => {
    role = $('roleSelect').value; prefs.role = role; savePrefs(); applyRoleAudio();
    $('btnQuitTop').hidden = !(hasServer && canQuit && role !== 'follower'); renderSets();
    transport.stop(true); setPlayUI(); applyBacking();
    if (role === 'solo') { connect(null); return; }
    const url = defaultWsUrl();
    if (url && role === 'host') { connect(url); return; }
    $('syncUrl').value = url;
    if (location.protocol === 'https:') alert('Heads up: this page is loaded over HTTPS, so the browser will block a ws:// connection to your computer. For synced shows, open the app from the computer\'s own server (http://<computer-ip>:8080) on both devices instead.');
    $('dlgSync').showModal();
  };
  $('dlgSync').addEventListener('close', () => {
    if ($('dlgSync').returnValue !== 'ok') { $('roleSelect').value = 'solo'; role = 'solo'; return; }
    connect($('syncUrl').value.trim());
  });
  role = prefs.role || 'solo'; applyRoleAudio();
  if (role !== 'solo') { const u = defaultWsUrl(); if (u) connect(u); else { role = 'solo'; $('roleSelect').value = 'solo'; } }

  // ---------- band (bass / keys / guitar) ----------
  const band = new SD.Band(ctx, kit.comp); transport.band = band; // band joins after the drum saturation, before the bus compressor
  const fillSel = (id, obj) => { $(id).innerHTML = Object.keys(obj).map(k => `<option value="${k}">${k}</option>`).join(''); };
  fillSel('bandBass', SD.BASS_PATTERNS); fillSel('bandKeys', SD.KEYS_KINDS); fillSel('bandGtr', SD.GTR_PATTERNS);
  function syncBandUI() { const b = Object.assign({ bass: 'off', keys: 'off', gtr: 'off' }, song && song.band || {}); $('bandBass').value = b.bass; $('bandKeys').value = b.keys; $('bandGtr').value = b.gtr; }
  for (const [id, k] of [['bandBass', 'bass'], ['bandKeys', 'keys'], ['bandGtr', 'gtr']]) $(id).onchange = () => { if (!song) return; song.band = Object.assign({}, song.band || {}, { [k]: $(id).value }); persistSongs(); broadcastSong(); };
  for (const [id, k] of [['volBass', 'bass'], ['volKeys', 'keys'], ['volGtr', 'gtr']]) { const el = $(id); if (prefs[id] != null) el.value = prefs[id]; band.setLevel(k, +el.value); el.oninput = () => { band.setLevel(k, +el.value); prefs[id] = +el.value; savePrefs(); }; }

  // ---------- backing track: a real recording (e.g. the record with the vocals removed) instead of synth drums + band ----------
  // decoded stems, capped: a stereo minute at 44.1 kHz is ~21 MB, so a 5-minute 9-stem song is ~1 GB; keep ~1.2 GB max
  const audioCache = {}; let audioLoadToken = 0; let rawStems = null; let backingLoading = false, playWhenLoaded = false;
  const CACHE_BUDGET = 9e8; // ~900 MB of decoded audio; Chrome on an 8 GB Air has to live in here too
  function cachePut(url, buf) { audioCache[url] = buf; cacheTrim(); }
  function cacheTrim(keep = []) {
    const size = b => b.length * b.numberOfChannels * 4;
    let total = Object.values(audioCache).reduce((s, b) => s + size(b), 0);
    if (total <= CACHE_BUDGET) return;
    const cur = song && song.audio ? Object.values(audioFiles(song.audio)) : [];
    for (const url of Object.keys(audioCache)) { if (cur.includes(url) || keep.includes(url)) continue; total -= size(audioCache[url]); delete audioCache[url]; if (total <= CACHE_BUDGET) break; }
  }
  const shifter = new SD.Shifter(); let shiftCache = null; // one alternate key/tempo render at a time
  const STEM_LABELS = { drums: 'Drums', bass: 'Bass', other: 'Other', guitar: 'Guitar', rhythm: 'Rhythm guitar', lead: 'Lead guitar', acoustic: 'Acoustic guitar',
    piano: 'Piano', keys: 'Keys', organ: 'Organ', vocals: 'Vocals', backing: 'Backing vocals', mix: 'Recording',
    kick: 'Kick', snare: 'Snare', toms: 'Toms', hats: 'Hi-hat', cymbals: 'Cymbals', perc: 'Percussion', center: 'Guitar (centre)', sides: 'Guitar (wide)' };
  const STEM_ORDER = ['mix', 'drums', 'kick', 'snare', 'toms', 'hats', 'cymbals', 'perc', 'bass', 'guitar', 'rhythm', 'lead', 'acoustic', 'center', 'sides', 'piano', 'keys', 'organ', 'other', 'vocals', 'backing'];
  const stemSort = (a, b) => { const i = STEM_ORDER.indexOf(a), j = STEM_ORDER.indexOf(b); return (i < 0 ? 99 : i) - (j < 0 ? 99 : j) || a.localeCompare(b); };
  const stemLabel = k => STEM_LABELS[k] || k.replace(/^\w/, c => c.toUpperCase());
  /** The files a song's audio refers to: {stemName: url}. A single file counts as one stem called "mix". */
  function audioFiles(a) {
    let f = a ? (a.stems && Object.keys(a.stems).length ? a.stems : (a.file ? { mix: a.file } : {})) : {};
    const kit = a && a.kit && Object.keys(a.kit).length ? a.kit : null;
    // the kit parts are only loaded when they're being used: four buffers instead of one is four times the memory,
    // and a seven-minute song is already most of a gigabyte decoded
    if (kit) { f = Object.assign({}, f); if (a.splitDrums) { delete f.drums; Object.assign(f, kit); } else if (!f.drums) f.drums = Object.values(kit); }
    const out = {}; for (const k of Object.keys(f).sort(stemSort)) out[k] = f[k]; return out; // kit parts first, vocals last
  }
  const urlsOf = v => Array.isArray(v) ? v : [v];
  function audioName(a) { const f = audioFiles(a); const ks = Object.keys(f); return ks.length === 1 && ks[0] === 'mix' ? String(f.mix).split('/').pop() : ks.length + ' stems (' + ks.map(stemLabel).join(', ') + ')'; }
  function setAudioStatus(msg) {
    if (msg) { $('audioStatus').textContent = msg; return; }
    const a = song && song.audio, has = Object.keys(audioFiles(a)).length > 0;
    if (transport.audio) { const d = transport.audio.duration, ks = keySemis(), tr = (a.tempo && a.tempo.ratio) || 1;
      $('audioStatus').textContent = `Playing ${audioName(a)} (${Math.floor(d / 60)}:${String(Math.round(d % 60)).padStart(2, '0')})${ks ? ` in a different key (${ks > 0 ? '+' : ''}${ks} semitones)` : ''}${liftSemis() ? ' raised to standard pitch' : ''}${Math.abs(tr - 1) > 1e-4 ? ` at ×${tr.toFixed(3)} tempo` : ''}. Chart follows the recording; drums & band are muted.`; }
    else if (has && (prefs.backing || 'audio') !== 'audio') $('audioStatus').textContent = 'Synth drums + band (a recording is available — switch Source to use it).';
    else if (role === 'follower') $('audioStatus').textContent = 'Follower: the host plays the recording.';
    else $('audioStatus').textContent = 'No recording for this song — using synth drums + band. Add the song with "Load audio file…", or separated stems (drums / bass / vocals / other) with "Load stems…" to mix them on stage.';
    $('bpm').disabled = !!transport.audio;
    foldBacking(has);
  }
  // Whichever half of the backing track you're not using folds away, unless you've opened it by hand
  // since the last song change: stems in use → the synth drums & band fold; synth in use → the stems fold.
  let foldFor = null, foldHand = null, foldSetting = false;
  function foldBacking(hasStems) {
    const usingStems = !!transport.audio || (hasStems && (prefs.backing || 'audio') === 'audio');
    const st = $('stemsPanel'), sy = $('synthPanel'), id = song && song.id;
    const key = id + ':' + usingStems;
    if (foldFor !== key && foldHand !== key) { foldSetting = true; st.open = usingStems; sy.open = !usingStems; foldSetting = false; foldFor = key; }
    $('stemsPanelHint').textContent = usingStems ? '' : (hasStems ? '(not in use — Source is Synth)' : '(no recording for this song)');
    $('synthPanelHint').textContent = usingStems ? '(not in use — the recording is playing)' : '';
  }
  ['stemsPanel', 'synthPanel'].forEach(id => $(id).addEventListener('toggle', () => { if (!foldSetting) foldHand = foldFor; }));
  /**
   * Per-stem faders + mute buttons. Levels live in `song.audio.mix` (whole song) and `section.stems` (per-section
   * overrides, applied automatically at the bar line when that section starts); `song.audio.mute` is a global kill.
   * The "Mixing" selector says which of those the faders are editing.
   */
  function scopeIdx() { // null = whole song; otherwise a section index
    const v = $('stemScope').value;
    if (v === 'song') return null;
    if (v === 'live') return song ? tl.bars[Math.max(0, Math.min(tl.total - 1, transport.currentBar()))].section : null;
    return +v;
  }
  function renderStemScope() {
    const sel = $('stemScope'), keep = sel.value || 'song';
    const secs = song ? song.sections : [];
    sel.innerHTML = `<option value="song">the whole song</option><option value="live">the section playing now</option>`
      + secs.map((sc, i) => `<option value="${i}">${esc(sc.name || 'Section ' + (i + 1))}${sc.stems && Object.keys(sc.stems).length ? ' •' : ''}</option>`).join('');
    sel.value = [...sel.options].some(o => o.value === keep) ? keep : 'song';
  }
  /**
   * The mic's own row in the stem mixer. It sits with the stems because that is where you are already
   * deciding what each section sounds like — the difference is that this one lands on you, through the
   * interface, rather than on the recording.
   */
  function voxRow(sec, si) {
    const wrap = document.createElement('div'); wrap.className = 'stem vox';
    const own = sec && Object.prototype.hasOwnProperty.call(sec, 'vox');
    const spec = voxOf(sec);
    const on = SD.FX && SD.FX.active(spec);
    const ch = mixer.voiceChannel && mixer.voiceChannel();
    const where = sec ? (sec.name || 'this section') : 'the whole song';
    wrap.innerHTML = `<span title="The live channel you sing through, not the recording">Your mic${own ? ' <b title="set for this section">•</b>' : ''}</span>`
      + `<em class="voxwhat">${on ? esc(SD.FX.shapeOf(spec).replace(/>/g, ' → ')) : 'dry'}</em>`
      + `<button class="small ${mixer.voxOn ? 'on' : ''}" title="Master switch — until this is on, songs never touch your mic">${mixer.voxOn ? 'live' : 'off'}</button>`
      + `<button class="small fxbtn ${on ? 'on' : ''}" title="Effects on your voice for ${esc(where)}">fx</button>`;
    const sw = wrap.querySelector('button'), fxb = wrap.querySelector('.fxbtn');
    sw.onclick = () => { mixer.voxOn = !mixer.voxOn; mixer.ui.saveMixer(); applyVoxNow(); renderStemMix(); };
    fxb.onclick = () => {
      if (!ch) { alert('No live channel to put it on yet. Open the Mixer, start your interface, and name the strip you sing through "Vocal".'); return; }
      openFxFor(voxTarget(sec, si));
    };
    return wrap;
  }
  /** An FX-dialog target that writes to the song (or one section) instead of to a stem. */
  function voxTarget(sec, si) {
    const label = 'your mic — ' + (sec ? (sec.name || 'section ' + (si + 1)) : 'whole song');
    const put = sp => {
      if (sec) { if (sp) sec.vox = sp; else sec.vox = null; }
      else { if (sp) song.vox = sp; else delete song.vox; }
    };
    return { label, vox: true,
      get: () => voxOf(sec),
      set: sp => { put(sp); persistSongs(); broadcastSong(); applyVoxNow(); renderStemMix(); },
      live: sp => { put(sp); applyVoxNow(); },
      onClose: () => renderStemMix() };
  }
  function renderStemMix() {
    const box = $('stemMix'); box.innerHTML = '';
    const a = song && song.audio, files = audioFiles(a); const keys = Object.keys(files);
    const show = keys.length > 1 || (keys.length === 1 && keys[0] !== 'mix');
    box.classList.toggle('has', show); $('stemScopeRow').hidden = !show; renderKeyUI();
    const hasKit = !!(a && a.kit && Object.keys(a.kit).length);
    showLevelHint();
    $('splitDrumsRow').hidden = !hasKit; $('chkSplitDrums').checked = !!(a && a.splitDrums);
    $('fadeOut').value = (a && a.fade && a.fade.out) || 0;
    const nFills = (a && a.fills || []).length;
    $('loopFillsRow').hidden = !nFills; $('chkLoopFills').checked = prefs.loopFills !== false;
    $('loopFillsCount').textContent = nFills ? `(${nFills} in this recording)` : '';
    if (!show) return;
    a.mix = a.mix || {}; a.mute = a.mute || {};
    renderStemScope();
    const si = scopeIdx(), sec = si == null ? null : song.sections[si];
    if (sec && !sec.stems) sec.stems = {};
    for (const k of keys) {
      const base = a.mix[k] ?? stemDefault(k);
      const lvl = sec ? (sec.stems[k] ?? base) : base;
      const row = document.createElement('div'); row.className = 'stem';
      const over = sec && sec.stems[k] != null;
      const fxOn = SD.FX && SD.FX.active(a.fx && a.fx[k]);
      row.innerHTML = `<span>${esc(stemLabel(k))}${over ? ' <b title="set for this section">•</b>' : ''}</span>`
        + `<input type="range" min="0" max="1.5" step="0.01" value="${lvl}">`
        + `<button class="small ${a.mute[k] ? 'on' : ''}" title="${sec ? 'Silence this stem in this section' : 'Mute everywhere'}">M</button>`
        + `<button class="small fxbtn ${fxOn ? 'on' : ''}" title="Effects on this stem">fx</button>`;
      const range = row.querySelector('input'), mute = row.querySelector('button'), fxb = row.querySelector('.fxbtn');
      fxb.onclick = () => openFx(k);
      const push = () => { if (role === 'follower') sendCmd({ cmd: 'stem', k, level: +range.value, mute: !!a.mute[k], section: si }); else { applyStemsNow(); persistSongs(); } };
      range.oninput = () => { if (sec) sec.stems[k] = +range.value; else a.mix[k] = +range.value; if (role !== 'follower') applyStemsNow(); };
      range.onchange = () => { push(); if (role !== 'follower') { broadcastSong(); renderStemMix(); } };
      mute.onclick = () => {
        if (sec) { sec.stems[k] = sec.stems[k] > 0 || sec.stems[k] == null ? 0 : base; }
        else a.mute[k] = !a.mute[k];
        if (role !== 'follower') { applyStemsNow(); persistSongs(); broadcastSong(); }
        else sendCmd({ cmd: 'stem', k, level: sec ? sec.stems[k] : +range.value, mute: !!a.mute[k], section: si });
        renderStemMix();
      };
      box.appendChild(row);
    }
    box.appendChild(voxRow(sec, si));
    if (sec && Object.keys(sec.stems).length) {
      const b = document.createElement('button'); b.className = 'small'; b.textContent = 'Use the song mix for ' + (sec.name || 'this section');
      b.onclick = () => { delete sec.stems; if (role !== 'follower') { applyStemsNow(); persistSongs(); broadcastSong(); } renderStemMix(); };
      box.appendChild(b);
    }
  }
  $('fadeOut').onchange = () => { if (!song || !song.audio) return; const v = Math.max(0, Math.min(30, +$('fadeOut').value || 0)); song.audio.fade = v ? { out: v } : undefined; if (!v) delete song.audio.fade; transport.fadeOut = v; persistSongs(); broadcastSong(); };
  $('chkLoopFills').onchange = () => { prefs.loopFills = $('chkLoopFills').checked; savePrefs(); transport.fills = prefs.loopFills ? ((song && song.audio && song.audio.fills) || []) : []; };
  $('chkSplitDrums').onchange = () => {
    if (!song || !song.audio) return;
    song.audio.splitDrums = $('chkSplitDrums').checked; persistSongs(); broadcastSong();
    applyBacking(); // the set of stems changed, so the buffers are reloaded
  };
  $('stemScope').onchange = () => { prefs.stemScope = $('stemScope').value; savePrefs(); renderStemMix(); };
  if (prefs.stemScope) { const o = document.createElement('option'); o.value = prefs.stemScope; $('stemScope').appendChild(o); $('stemScope').value = prefs.stemScope; }
  /** Levels for a bar: song mix, overridden by the section's own stems, with global mutes on top. */
  // While syncing, the point is to hear the words: every stem plays and the voice comes up. This
  // never touches the song's own mix — leaving the page puts the stage mix straight back.
  let monitor = null;      // {vox, bed} while the Sync page is open
  function mixForBar(bar) {
    const a = song && song.audio; if (!a) return {};
    if (monitor) { const m = {}; for (const k of Object.keys(audioFiles(a))) m[k] = k === 'vocals' ? monitor.vox : monitor.bed; return m; }
    const sec = tl && tl.bars[bar] ? song.sections[tl.bars[bar].section] : null;
    const m = {};
    for (const k of Object.keys(audioFiles(a))) {
      let v = (a.mix && a.mix[k]) ?? stemDefault(k);
      if (sec && sec.stems && sec.stems[k] != null) v = sec.stems[k];
      m[k] = (a.mute && a.mute[k]) ? 0 : v;
    }
    return m;
  }
  /** Apply the mix for wherever we are right now (used when a fader moves mid-song). */
  function applyStemsNow() {
    if (!transport.audio) return;
    const m = mixForBar(transport.playing ? transport.currentBar() : (transport._pausedPos || 0));
    for (const k of Object.keys(m)) transport.setStemGain(k, m[k]);
  }
  transport.stemMixFor = bar => mixForBar(bar);

  // ---------- the effect the song puts on *your* voice ----------
  // Same shape as a stem's effect chain, but the target is the live mixer channel you sing through.
  // `song.vox` is the sound for the whole song; a section carrying its own `vox` overrides it, and a
  // section set to null is explicitly dry. Nothing reaches the mic until the Mic effects switch is on.
  const voxOf = sec => (sec && Object.prototype.hasOwnProperty.call(sec, 'vox')) ? sec.vox : (song && song.vox) || null;
  function voxForBar(bar) {
    if (!song) return null;
    const sec = tl && tl.bars[bar] ? song.sections[tl.bars[bar].section] : null;
    return voxOf(sec);
  }
  transport.voxFxFor = bar => voxForBar(bar);
  transport.onVoxFx = (spec, when) => { try { mixer.setVoiceFX(spec, when); } catch (e) { console.warn('vocal fx', e); } };
  /** Put the right vocal effect up for wherever we are now (song change, edit, switch flipped). */
  function applyVoxNow() {
    if (!mixer || !mixer.ui || !mixer.ui.isReady()) return;
    const bar = transport.playing ? transport.currentBar() : (transport._pausedPos || 0);
    transport._voxKey = undefined;
    transport.onVoxFx(voxForBar(Math.max(0, bar)), 0);
  }
  SD.applyVoxNow = applyVoxNow;
  async function applyBacking() {
    const token = ++audioLoadToken;
    playWhenLoaded = false; backingLoading = false;
    transport.setAudio(null); rawStems = null;
    $('backingMode').value = prefs.backing || 'audio';
    const a = song && song.audio, files = audioFiles(a);
    renderStemMix();
    if (!Object.keys(files).length || role === 'follower' || (prefs.backing || 'audio') !== 'audio') { setAudioStatus(); return; }
    setAudioStatus('Loading recording…'); backingLoading = true;
    cacheTrim(Object.values(files).flatMap(urlsOf)); // free the last song before decoding this one, not after
    const missing = [];
    try {
      const stems = {};
      await Promise.all(Object.entries(files).map(async ([k, v]) => {
        const bufs = [];
        for (const url of urlsOf(v)) {
          let buf = audioCache[url];
          if (!buf) { try { const r = await fetch(url); if (!r.ok) throw new Error('missing'); buf = await ctx.decodeAudioData(await r.arrayBuffer()); cachePut(url, buf); } catch { missing.push(url.split('/').pop()); continue; } }
          bufs.push(buf);
        }
        if (bufs.length) stems[k] = bufs;
      }));
      if (token !== audioLoadToken) return;
      if (!Object.keys(stems).length) throw new Error('missing');
      rawStems = stems;   // as recorded: what the waveform editor draws and auditions
      // key change / tempo change: rendered offline once per (song, semitones, ratio), then the buffers are swapped
      let useStems = stems, barTimes = a.barTimes;
      const kt = { semitones: ((a.key && a.key.semitones) || 0) + liftSemis(), tempo: (a.tempo && a.tempo.ratio) || 1 };
      if (kt.semitones || Math.abs(kt.tempo - 1) > 1e-4) {
        const same = shiftCache && shiftCache.songId === song.id && shiftCache.semitones === kt.semitones && Math.abs(shiftCache.tempo - kt.tempo) < 1e-4
          && Object.keys(stems).every(k => shiftCache.src[k] === stems[k]);
        if (!same) {
          shiftCache = null; // free the previous render before making another (these buffers are big)
          const flat = {}; for (const k of Object.keys(stems)) stems[k].forEach((b, i) => flat[k + (i ? '#' + i : '')] = b);
          const rendered0 = await shifter.render(ctx, flat, kt, (done, total, name) => setAudioStatus(`Rendering ${kt.semitones ? (kt.semitones > 0 ? '+' : '') + kt.semitones + ' semitones' : ''}${kt.semitones && kt.tempo !== 1 ? ', ' : ''}${kt.tempo !== 1 ? 'tempo ×' + kt.tempo.toFixed(3) : ''}… ${Math.min(total, Math.floor(done))} of ${total} stems`));
          if (token !== audioLoadToken) return;
          const rendered = {}; for (const k of Object.keys(rendered0)) { const [base] = k.split('#'); (rendered[base] = rendered[base] || []).push(rendered0[k]); }
          shiftCache = { songId: song.id, semitones: kt.semitones, tempo: kt.tempo, src: stems, stems: rendered };
        }
        useStems = shiftCache.stems;
        if (barTimes && Math.abs(kt.tempo - 1) > 1e-4) barTimes = barTimes.map(t => t / kt.tempo);
      }
      transport.setAudio({ stems: useStems, mix: mixForBar(transport._pausedPos || 0), barTimes, offset: (a.offset || 0) / kt.tempo, firstSound: (a.firstSound || 0) / kt.tempo,
        gain: +$('volAudio').value * songTrim(a), name: audioName(a), fills: prefs.loopFills === false ? [] : (a.fills || []), fadeOut: a.fade && a.fade.out || 0 });
      applyEditMap();   // the trimmed start's band entry is measured on the stems just loaded
      applyAllFx();
      backingLoaded(token);
      setAudioStatus(); if (missing.length) setAudioStatus($('audioStatus').textContent + ` Missing on this computer: ${missing.join(', ')}.`);
    } catch (e) {
      backingLoaded(token);
      setAudioStatus(`${audioName(a)} isn't on this computer — using synth drums + band. Add it with "Load audio file…" / "Load stems…" (files go in drum-daw/local/audio/).`);
    }
  }
  /** The recording for this load is in (or failed): release Play, and start if it was pressed while waiting. */
  function backingLoaded(token) {
    if (token !== audioLoadToken) return;
    backingLoading = false;
    const go = playWhenLoaded; playWhenLoaded = false;
    if (go && !transport.playing) play(); else setPlayUI();
  }
  $('backingMode').onchange = () => { prefs.backing = $('backingMode').value; savePrefs(); transport.stop(true); setPlayUI(); applyBacking(); };
  if (prefs.volAudio != null) $('volAudio').value = prefs.volAudio;
  $('volAudio').oninput = () => { prefs.volAudio = +$('volAudio').value; savePrefs(); transport.setAudioGain(prefs.volAudio * songTrim(song && song.audio)); };
  $('chkLevelSongs').checked = prefs.levelSongs !== false;
  $('chkLevelSongs').onchange = () => { prefs.levelSongs = $('chkLevelSongs').checked; savePrefs(); transport.setAudioGain(+$('volAudio').value * songTrim(song && song.audio)); showLevelHint(); };
  function showLevelHint() {
    const a = song && song.audio, l = a && a.level;
    $('levelSongsHint').textContent = l && prefs.levelSongs !== false ? `(${l.db > 0 ? '+' : ''}${l.db.toFixed(1)} dB on this song)` : '';
  }
  const hostOnly = () => { if (!song) return false; if (role === 'follower') { alert('Load the recording on the host computer (it plays the audio).'); return false; } return true; };
  $('btnAudioLoad').onclick = () => { if (hostOnly()) $('audioFile').click(); };
  $('btnStemsLoad').onclick = () => { if (hostOnly()) $('stemFiles').click(); };
  /** Where the music starts in a buffer (first onset) — the chart's bpm grid is laid from there when no bar times are known. */
  function firstOnset(buf) { const ch = buf.getChannelData(0); let pk = 0; for (let i = 0; i < ch.length; i += 4) pk = Math.max(pk, Math.abs(ch[i])); let on = 0; while (on < ch.length && Math.abs(ch[on]) < pk * 0.08) on++; return on / buf.sampleRate; }
  async function saveAudio(file, bytes) { try { const r = await fetch('/api/' + file.replace(/^local\//, ''), { method: 'POST', body: bytes }); return r.ok; } catch { return false; } }
  function stemNameFor(filename) {
    const n = filename.toLowerCase();
    for (const k of ['kick', 'snare', 'toms', 'hats', 'cymbals', 'rhythm', 'lead', 'acoustic', 'drums', 'bass', 'vocals', 'guitar', 'piano', 'keys', 'other']) if (n.includes(k)) return k;
    if (/bombo|bass ?drum|\bbd\b/.test(n)) return 'kick'; if (/redoblante|snr/.test(n)) return 'snare'; if (/platillos|cymbal|ride|crash/.test(n)) return 'cymbals'; if (/hi-?hat|hh/.test(n)) return 'hats';
    if (/drum|kit/.test(n)) return 'drums'; if (/perc/.test(n)) return 'perc'; if (/vox|vocal|voice|sing/.test(n)) return 'vocals'; if (/gtr|guit/.test(n)) return 'guitar'; if (/key|organ|synth|pad/.test(n)) return 'keys';
    return filename.replace(/\.\w+$/, '').replace(/[^\w-]/g, '_').slice(0, 20);
  }
  $('audioFile').onchange = async () => {
    const f = $('audioFile').files[0]; $('audioFile').value = ''; if (!f || !song) return;
    const ext = (f.name.match(/\.(\w+)$/) || [, 'mp3'])[1].toLowerCase();
    const file = 'local/audio/' + song.id.replace(/[^\w-]/g, '_') + '.' + ext;
    setAudioStatus('Reading ' + f.name + '…');
    try {
      const bytes = await f.arrayBuffer();
      const buf = await ctx.decodeAudioData(bytes.slice(0));
      const keep = song.audio && song.audio.barTimes && song.audio.file === file; // re-loading the same file keeps hand-fitted bar times
      song.audio = Object.assign({}, song.audio || {}, { file, offset: keep ? song.audio.offset : firstOnset(buf) });
      delete song.audio.stems; if (!keep) delete song.audio.barTimes;
      cachePut(file, buf);
      const saved = await saveAudio(file, bytes);
      persistSongs(); broadcastSong(); prefs.backing = 'audio'; savePrefs();
      await applyBacking();
      if (!saved) setAudioStatus($('audioStatus').textContent + ' (Not saved: run the app from its own server on this computer to keep it for next time.)');
    } catch (e) { setAudioStatus('Could not read that file: ' + e.message); }
  };
  $('stemFiles').onchange = async () => {
    const list = [...$('stemFiles').files]; $('stemFiles').value = ''; if (!list.length || !song) return;
    const dir = 'local/audio/' + song.id.replace(/[^\w-]/g, '_') + '/';
    setAudioStatus(`Reading ${list.length} stems…`);
    try {
      const a = song.audio = Object.assign({}, song.audio || {}); delete a.file;
      const sameSet = a.stems && Object.values(a.stems).every(u => u.startsWith(dir));
      a.stems = sameSet ? a.stems : {}; let unsaved = 0, longest = null;
      for (const f of list) {
        const ext = (f.name.match(/\.(\w+)$/) || [, 'mp3'])[1].toLowerCase(), k = stemNameFor(f.name), file = dir + k + '.' + ext;
        const bytes = await f.arrayBuffer(); const buf = await ctx.decodeAudioData(bytes.slice(0));
        cachePut(file, buf); a.stems[k] = file; if (!longest || buf.duration > longest.duration) longest = buf;
        if (!await saveAudio(file, bytes)) unsaved++;
      }
      if (!a.barTimes && longest) a.offset = firstOnset(longest);
      persistSongs(); broadcastSong(); prefs.backing = 'audio'; savePrefs();
      await applyBacking();
      if (unsaved) setAudioStatus($('audioStatus').textContent + ` (${unsaved} not saved: run the app from its own server on this computer to keep them.)`);
    } catch (e) { setAudioStatus('Could not read those files: ' + e.message); }
  };
  function nudgeAudio(d) {
    if (!song || !song.audio) return;
    song.audio.offset = +((song.audio.offset || 0) + d).toFixed(3);
    if (song.audio.barTimes) song.audio.barTimes = song.audio.barTimes.map(t => +(t + d).toFixed(3));
    // cuts were made on bar lines: they move with the chart, so they stay on the same bars
    if (song.audio.edit) song.audio.edit = SD.Edit.normalize({ keep: song.audio.edit.keep.map(k => [Math.max(0, k[0] + d), k[1] == null ? null : k[1] + d]) });
    transport.nudgeAudio(d); applyEditMap(); persistSongs(); broadcastSong();
    setAudioStatus(`Chart moved ${d > 0 ? 'later' : 'earlier'} by ${Math.round(Math.abs(d) * 1000)} ms (offset ${song.audio.offset.toFixed(3)} s).`);
  }
  $('btnAudioNudgeL').onclick = () => nudgeAudio(-0.05);
  $('btnAudioNudgeR').onclick = () => nudgeAudio(0.05);
  $('btnAudioClear').onclick = () => { if (!song || !song.audio) return; if (!confirm('Remove the recording from this song? (The files stay in local/audio/.)')) return; delete song.audio; persistSongs(); broadcastSong(); applyBacking(); };

  // ---------- key change (offline re-render of every stem) ----------
  $('keyShift').innerHTML = [-6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6].map(n => `<option value="${n}">${n === 0 ? 'as recorded' : (n > 0 ? '+' : '') + n + (Math.abs(n) === 1 ? ' semitone' : ' semitones')}</option>`).join('');
  function renderKeyUI() {
    const a = song && song.audio, has = !!(a && Object.keys(audioFiles(a)).length);
    $('keyRow').hidden = !has; $('tapToggleRow').hidden = !has; $('tempoRow').hidden = !has || !prefs.tapTempo; $('chkTapTempo').checked = !!prefs.tapTempo;
    if (!has) return;
    const ks = keySemis(); $('keyShift').value = String(ks);
    $('keyStatus').textContent = Math.abs(ks) > 3 ? 'big shifts start to sound stretched — ±2 is safe' : '';
    const tune = song.tuningSemis | 0; $('standardRow').hidden = !(tune < 0); $('chkStandard').checked = !!a.standard;
    $('standardHint').textContent = tune < 0 ? `the record is ${tune === -1 ? 'a ½ step' : tune === -2 ? 'a whole step' : -tune + ' semitones'} down — this raises it so you play in standard tuning` : '';
    renderTapUI();
  }
  $('keyShift').onchange = () => {
    if (!song || !song.audio) return;
    const n = +$('keyShift').value;
    if (role === 'follower') return sendCmd({ cmd: 'key', semitones: n });
    setKey(n);
  };
  $('chkStandard').onchange = () => {
    if (!song || !song.audio) return;
    const on = $('chkStandard').checked;
    if (role === 'follower') return sendCmd({ cmd: 'standard', on });
    setStandard(on);
  };
  function setStandard(on) {
    if (on) song.audio.standard = true; else delete song.audio.standard;
    persistSongs(); broadcastSong(); transport.stop(true); setPlayUI();
    renderChart(); updateNow(transport._pausedPos || 0, true); applyBacking(); pushSongKey(); renderKeyUI();
  }
  function setKey(n) {
    song.audio.key = n ? { semitones: n } : undefined; if (!n) delete song.audio.key;
    persistSongs(); broadcastSong(); transport.stop(true); setPlayUI();
    renderChart(); updateNow(transport._pausedPos || 0, true); applyBacking(); pushSongKey();
  }
  // ---------- tap tempo (experimental): same engine, time instead of pitch; bar times scale with it ----------
  const tap = { times: [] };
  function songBpm() { const bt = song && song.audio && song.audio.barTimes; if (!bt || bt.length < 3 || !tl) return song ? song.bpm : 120; const per = (bt[bt.length - 1] - bt[0]) / (bt.length - 1); return 60 * tl.sig.beats / per; }
  function renderTapUI() {
    const a = song && song.audio, r = (a && a.tempo && a.tempo.ratio) || 1;
    $('btnTapReset').hidden = Math.abs(r - 1) < 1e-4; $('btnTapApply').hidden = !tap.pending;
    if (tap.pending) $('tapInfo').textContent = `${tap.pending.bpm.toFixed(1)} BPM → ×${tap.pending.ratio.toFixed(3)} of the record's ${songBpm().toFixed(1)}`;
    else $('tapInfo').textContent = Math.abs(r - 1) < 1e-4 ? `tap along to set tonight's tempo (record: ${songBpm().toFixed(1)} BPM)` : `playing at ×${r.toFixed(3)} = ${(songBpm() * r).toFixed(1)} BPM`;
  }
  $('chkTapTempo').onchange = () => { prefs.tapTempo = $('chkTapTempo').checked; savePrefs(); renderKeyUI(); };
  $('btnTap').onclick = () => {
    const t = performance.now(); if (tap.times.length && t - tap.times[tap.times.length - 1] > 2500) tap.times = [];
    tap.times.push(t); if (tap.times.length < 4) { $('tapInfo').textContent = `${tap.times.length}…`; $('btnTapApply').hidden = true; return; }
    const d = tap.times.slice(-8).map((x, i, arr) => i ? x - arr[i - 1] : null).filter(Boolean).sort((a, b) => a - b);
    const med = d[Math.floor(d.length / 2)], good = d.filter(x => Math.abs(x - med) / med < 0.3);
    const bpm = 60000 / (good.reduce((s, x) => s + x, 0) / good.length);
    let ratio = bpm / songBpm(); const clamped = Math.max(0.88, Math.min(1.12, ratio));
    tap.pending = { bpm: songBpm() * clamped, ratio: clamped, raw: bpm };
    renderTapUI(); if (clamped !== ratio) $('tapInfo').textContent += ' (limited to ±12 %)';
  };
  $('btnTapApply').onclick = () => { if (!song || !song.audio || !tap.pending) return; setTempo(tap.pending.ratio); tap.pending = null; tap.times = []; };
  $('btnTapReset').onclick = () => { if (!song || !song.audio) return; setTempo(1); tap.pending = null; tap.times = []; };
  function setTempo(r) {
    if (role === 'follower') return sendCmd({ cmd: 'tempo', ratio: r });
    if (Math.abs(r - 1) < 1e-4) delete song.audio.tempo; else song.audio.tempo = { ratio: +r.toFixed(4) };
    persistSongs(); broadcastSong(); transport.stop(true); setPlayUI(); applyBacking();
  }

  SD.FX.init(ctx);
  // user impulse responses: drop .wav files in local/ir/ and they appear in the reverb's list
  (async () => { try { const r = await (await fetch('/api/ir', { cache: 'no-store' })).json(); for (const f of r.files || []) { const name = f.split('/').pop().replace(/\.\w+$/, ''); await SD.FX.loadIR(ctx, f, name); } } catch {} })();
  // ---------- engine health: dropouts, memory, latency (the numbers that matter on a fanless laptop) ----------
  const health = { drops: [], lastA: 0, lastW: 0 };
  setInterval(() => {
    const a = ctx.currentTime, w = performance.now() / 1000;
    if (health.lastW && ctx.state === 'running') {
      const dA = a - health.lastA, dW = w - health.lastW;
      if (dW > 0.5 && dA < dW - 0.03) health.drops.push(w); // the audio clock fell behind: an underrun / stall
    }
    health.lastA = a; health.lastW = w;
    health.drops = health.drops.filter(t => w - t < 60);
    const mb = Object.values(audioCache).reduce((s, b) => s + b.length * b.numberOfChannels * 4, 0) / 1e6 + (shiftCache ? Object.values(shiftCache.stems).reduce((s, b) => s + b.length * b.numberOfChannels * 4, 0) / 1e6 : 0);
    const lat = (ctx.outputLatency || ctx.baseLatency || 0) * 1000;
    // Keep the transport's idea of "now" tied to what the room hears, not to what has been handed
    // to the hardware. Re-read it every second: plugging in an interface changes it mid-set.
    setLatency();
    const el = $('health');
    el.textContent = `${(ctx.sampleRate / 1000).toFixed(1)} kHz · ${mb >= 1000 ? (mb / 1000).toFixed(2) + ' GB' : Math.round(mb) + ' MB'} stems in memory · out ${lat.toFixed(0)} ms · ${health.drops.length} dropout${health.drops.length === 1 ? '' : 's'}/min${ctx.sampleRate !== 44100 ? ' · not 44.1k!' : ''}`;
    el.classList.toggle('bad', health.drops.length > 0 || ctx.sampleRate !== 44100);
  }, 1000);

  /** Sound delay: what the browser reports, plus whatever the room adds on top. */
  function setLatency() {
    // A follower shows the computer's sound, not its own — the host already put its output delay
    // into the anchors it sends, so the iPad must not subtract anything a second time.
    transport.latency = role === 'follower' ? 0
      : (ctx.outputLatency || ctx.baseLatency || 0) + (prefs.audioTrim || 0) / 1000;
  }
  function renderTrim() {
    const auto = Math.round((ctx.outputLatency || ctx.baseLatency || 0) * 1000);
    const t = prefs.audioTrim || 0;
    $('audioTrim').value = t;
    $('audioTrimV').textContent = t ? `${auto} + ${t} ms` : `${auto} ms`;
    setLatency();
  }
  $('audioTrim').oninput = () => { prefs.audioTrim = +$('audioTrim').value; savePrefs(); renderTrim(); };
  renderTrim();

  // ---------- stem effects (effects.js) ----------
  function applyAllFx() {
    if (!transport.audio || !song || !song.audio) return;
    const fx = song.audio.fx || {};
    for (const k of Object.keys(transport.audio.gains)) transport.setStemFX(k, fx[k] || null);
  }
  /** Set a stem's chain: apply locally (host/solo) or ask the host (follower); persist; refresh rows. */
  function setFx(stem, spec) {
    if (!song || !song.audio) return;
    if (role === 'follower') { sendCmd({ cmd: 'fx', stem, fx: spec }); return; }
    song.audio.fx = song.audio.fx || {};
    if (spec) song.audio.fx[stem] = spec; else delete song.audio.fx[stem];
    transport.setStemFX(stem, spec); persistSongs(); broadcastSong(); renderStemMix();
  }
  // The effects dialog edits one target: a backing-track stem, or a live mixer channel (your vocal mic).
  // Both use the same chains and presets, so The Prowl's radio-fuzz can sit on the stem or on you.
  let fxStem = null, fxTarget = null;
  const stemTarget = stem => ({ label: stemLabel(stem),
    get: () => { const a = song && song.audio; return a && a.fx && a.fx[stem]; },
    set: sp => setFx(stem, sp),
    live: sp => { if (role === 'follower') return; song.audio.fx = song.audio.fx || {}; song.audio.fx[stem] = sp; transport.setStemFX(stem, sp); } });
  function fxSpec() { const cur = fxTarget && fxTarget.get(); return cur ? JSON.parse(JSON.stringify(cur)) : { enabled: true, intensity: 0.75, chain: [] }; }
  const fxCommit = sp => fxTarget && fxTarget.set(sp);
  function openFx(stem) { fxStem = stem; openFxFor(stemTarget(stem)); }
  function openFxFor(target) {
    fxTarget = target; $('fxStemName').textContent = target.label;
    $('fxReplaceRow').hidden = !target.vox;
    $('fxHint').textContent = target.vox
      ? 'For this song only, on top of your everyday mic effects (the fx button on your Vocal strip in the Mixer, used by every song). Tick "Replace" to use only these in this song.'
      : target.everyday
        ? 'Your everyday mic effects: every song uses these. A song can add its own on top, or replace them, from the fx button beside "Your mic".'
        : 'Saved with the song and loaded with it. The intensity knob scales every effect toward "off" together, so a preset can be dialled back without editing it. Order matters: filters before the drive keep the low end clean.';
    $('fxPreset').innerHTML = '<option value="">choose…</option>' + Object.entries(SD.FX.PRESETS).map(([id, p]) => `<option value="${id}">${esc(p.label)}</option>`).join('');
    $('fxAdd').innerHTML = '<option value="">choose…</option>' + Object.entries(SD.FX.TYPES).map(([id, t]) => `<option value="${id}">${esc(t.label)}</option>`).join('');
    renderFx(); $('dlgFx').showModal();
  }
  function renderFx() {
    const spec = fxSpec();
    $('fxReplace').checked = !!spec.replace;
    $('fxEnabled').checked = spec.enabled !== false; $('fxIntensity').value = spec.intensity ?? 0.75; $('fxIntensityVal').textContent = Math.round(($('fxIntensity').value) * 100) + '%';
    const box = $('fxChain'); box.innerHTML = '';
    spec.chain.forEach((e, i) => {
      const T = SD.FX.TYPES[e.type]; if (!T) return;
      const div = document.createElement('div'); div.className = 'fxeff';
      div.innerHTML = `<div class="fxtitle"><span>${i + 1}. ${esc(T.label)}</span><span><button type="button" class="small" data-up title="Move earlier">▲</button> <button type="button" class="small" data-down title="Move later">▼</button> <button type="button" class="small danger" data-del>remove</button></span></div><div class="fxparams"></div>`;
      const params = div.querySelector('.fxparams');
      for (const [key, opts] of Object.entries(T.choices || {})) {
        const l = document.createElement('label'); l.innerHTML = `<span>${esc(key)}</span><select>${Object.entries(Object.assign({}, opts, Object.fromEntries(Object.keys(SD.FX.userIRs).map(n => [n, n + ' (file)'])))).map(([v, lab]) => `<option value="${esc(v)}" ${(e[key] ?? T.defaults[key]) === v ? 'selected' : ''}>${esc(lab)}</option>`).join('')}</select>`;
        l.querySelector('select').onchange = ev => { const sp = fxSpec(); sp.chain[i][key] = ev.target.value; fxCommit(sp); };
        params.appendChild(l);
      }
      for (const [key, [min, max, label]] of Object.entries(T.params)) {
        const v = e[key] ?? T.defaults[key]; const step = (max - min) > 50 ? 1 : (max - min) > 5 ? 0.1 : 0.001;
        const l = document.createElement('label'); l.innerHTML = `<span>${esc(label)}</span><input type="range" min="${min}" max="${max}" step="${step}" value="${v}"><b>${fmt(v)}</b>`;
        const r = l.querySelector('input');
        r.oninput = () => { const sp = fxSpec(); sp.chain[i][key] = +r.value; l.querySelector('b').textContent = fmt(+r.value); setFxLive(sp); };
        r.onchange = () => { const sp = fxSpec(); sp.chain[i][key] = +r.value; fxCommit(sp); };
        params.appendChild(l);
      }
      div.querySelector('[data-del]').onclick = () => { const sp = fxSpec(); sp.chain.splice(i, 1); fxCommit(sp); renderFx(); };
      div.querySelector('[data-up]').onclick = () => { if (!i) return; const sp = fxSpec(); [sp.chain[i - 1], sp.chain[i]] = [sp.chain[i], sp.chain[i - 1]]; fxCommit(sp); renderFx(); };
      div.querySelector('[data-down]').onclick = () => { const sp = fxSpec(); if (i >= sp.chain.length - 1) return; [sp.chain[i + 1], sp.chain[i]] = [sp.chain[i], sp.chain[i + 1]]; fxCommit(sp); renderFx(); };
      box.appendChild(div);
    });
    if (!spec.chain.length) box.innerHTML = '<p class="hint">No effects here yet. Add a preset or a single effect — add as many as you like and they run in order, top to bottom.</p>';
  }
  const fmt = v => Math.abs(v) >= 100 ? Math.round(v) : Math.abs(v) >= 1 ? (+v).toFixed(1) : (+v).toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  /** Live preview while a slider is dragged: apply without persisting/broadcasting every pixel. */
  function setFxLive(sp) { if (fxTarget) fxTarget.live(sp); }
  $('fxEnabled').onchange = () => { const sp = fxSpec(); sp.enabled = $('fxEnabled').checked; fxCommit(sp); };
  $('fxIntensity').oninput = () => { const sp = fxSpec(); sp.intensity = +$('fxIntensity').value; $('fxIntensityVal').textContent = Math.round(sp.intensity * 100) + '%'; setFxLive(sp); };
  $('fxIntensity').onchange = () => { const sp = fxSpec(); sp.intensity = +$('fxIntensity').value; fxCommit(sp); };
  // a preset adds its effects to the end of the chain, so presets stack (chorus, then a room, then an echo…);
  // Remove all starts again. An empty chain takes the preset's own intensity.
  $('fxPreset').onchange = () => { const p = SD.FX.PRESETS[$('fxPreset').value]; if (!p) return; const sp = fxSpec(); if (!sp.chain.length) sp.intensity = p.intensity; sp.enabled = true; sp.chain.push(...JSON.parse(JSON.stringify(p.chain))); fxCommit(sp); $('fxPreset').value = ''; renderFx(); };
  $('fxAdd').onchange = () => { const t = $('fxAdd').value; if (!t) return; const sp = fxSpec(); sp.chain.push(Object.assign({ type: t }, SD.FX.TYPES[t].defaults)); fxCommit(sp); $('fxAdd').value = ''; renderFx(); };
  $('fxReplace').onchange = () => { const sp = fxSpec(); sp.replace = $('fxReplace').checked; if (!sp.replace) delete sp.replace; fxCommit(sp.chain.length || sp.replace ? sp : null); renderFx(); };
  $('fxClear').onclick = () => { fxCommit(null); renderFx(); };
  $('dlgFx').addEventListener('close', () => { renderStemMix(); if (fxTarget && fxTarget.onClose) fxTarget.onClose(); });
  SD.openFxFor = openFxFor;

  // ---------- drum kit (samples) ----------
  let kits = [];
  async function loadKit(id) {
    const k = kits.find(x => x.id === id) || kits[0];
    if (!k || !k.url) { kit.setMode('synth'); $('kitStatus').textContent = 'Synthesized drums'; return; }
    $('kitStatus').textContent = 'Loading ' + k.name + '…';
    try { await kit.loadSamples(k.url); kit.setMode('acoustic'); $('kitStatus').textContent = kit.kitName; }
    catch (e) { console.warn('kit load failed', e); kit.setMode('synth'); $('kitStatus').textContent = 'Kit unavailable — using synth'; }
  }
  $('kitSelect').onchange = () => { prefs.kit = $('kitSelect').value; savePrefs(); loadKit(prefs.kit); };
  $('chkVintage').checked = prefs.vintage !== false; kit.setBus($('chkVintage').checked ? 'vintage' : 'clean');
  $('chkVintage').onchange = () => { prefs.vintage = $('chkVintage').checked; savePrefs(); kit.setBus(prefs.vintage ? 'vintage' : 'clean'); };
  (async () => {
    try { kits = await (await fetch('kits/index.json')).json(); } catch { kits = [{ id: 'synth', name: 'Synth kit' }]; }
    $('kitSelect').innerHTML = kits.map(k => `<option value="${k.id}">${esc(k.name)}</option>`).join('');
    const want = kits.some(k => k.id === prefs.kit) ? prefs.kit : kits[0].id;
    $('kitSelect').value = want; loadKit(want);
  })();

  // ---------- version & updates ----------
  let localVersion = null, hasServer = false, updateInfo = null, canQuit = false;
  async function loadVersion() {
    try { localVersion = await (await fetch('version.json?t=' + Date.now(), { cache: 'no-store' })).json(); } catch { localVersion = { version: '?' }; }
    $('btnVersion').textContent = 'v' + localVersion.version;
    try { const r = await fetch('/api/version', { cache: 'no-store' }); const v = r.ok ? await r.json() : {};
      hasServer = v.server === true; canQuit = !!v.canUpdate; } catch { hasServer = false; canQuit = false; }
    $('btnQuitTop').hidden = !(hasServer && canQuit && role !== 'follower');
    if (hasServer && role !== 'follower') checkUpdates(true);
  }
  async function checkUpdates(quiet) {
    $('updLocal').textContent = 'v' + (localVersion ? localVersion.version : '?');
    $('updNotes').textContent = localVersion && localVersion.notes ? localVersion.notes : '';
    $('updApply').hidden = true; $('updReload').hidden = true;
    if (!quiet) $('updStatus').textContent = 'Checking for updates…';
    $('updQuit').hidden = $('quitHint').hidden = !(hasServer && canQuit);
    try {
      if (hasServer) {
        updateInfo = await (await fetch('/api/update/check', { cache: 'no-store' })).json();
        if (updateInfo.error && !updateInfo.remote) { $('updStatus').textContent = updateInfo.error; return; }
        if (updateInfo.updateAvailable) {
          $('updStatus').innerHTML = `<b>Version ${esc(updateInfo.remote.version)} is available</b> (${esc(updateInfo.remote.date || '')}) — ${esc(updateInfo.remote.notes || '')}<br>Method: ${updateInfo.method === 'git' ? 'git pull' : 'download from GitHub'}.` + (updateInfo.canUpdate ? '' : ' Open <code>http://localhost:8080</code> on the computer to install.');
          $('updApply').hidden = !updateInfo.canUpdate; $('btnVersion').classList.add('avail');
        } else { $('updStatus').textContent = `Up to date (GitHub: ${updateInfo.repo}, ${updateInfo.branch}).`; $('btnVersion').classList.remove('avail'); }
      } else {
        // static hosting (GitHub Pages): compare the served version.json with what's running
        const fresh = await (await fetch('version.json?t=' + Date.now(), { cache: 'no-store' })).json();
        if (fresh.version !== localVersion.version) { $('updStatus').innerHTML = `<b>Version ${esc(fresh.version)} is available</b> — ${esc(fresh.notes || '')}`; $('updReload').hidden = false; $('btnVersion').classList.add('avail'); }
        else $('updStatus').textContent = 'Up to date. (This copy is served from a web host; it updates whenever the site is redeployed.)';
      }
    } catch (e) { $('updStatus').textContent = 'Could not check: ' + e.message; }
  }
  async function applyUpdate() {
    $('updApply').disabled = true; $('updStatus').textContent = 'Installing… (the server restarts when done)'; $('updLog').hidden = false; $('updLog').textContent = '';
    try {
      const r = await (await fetch('/api/update/apply', { method: 'POST' })).json();
      $('updLog').textContent = (r.log || []).join('\n');
      if (r.error) { $('updStatus').textContent = 'Update failed: ' + r.error; $('updApply').disabled = false; return; }
      $('updStatus').textContent = `Installed ${r.after.version}. Waiting for the server to come back…`;
      const t0 = Date.now();
      const poll = async () => {
        try { const v = await (await fetch('/api/version', { cache: 'no-store' })).json(); if (v.local.version === r.after.version) { showBanner(v.local.version); $('updStatus').textContent = 'Server is back. Reload to use the new version.'; $('updReload').hidden = false; return; } } catch {}
        if (Date.now() - t0 < 30000) setTimeout(poll, 700); else $('updStatus').textContent = 'Server did not come back — start it again with start.command / start.bat.';
      };
      setTimeout(poll, 1500);
    } catch (e) { $('updStatus').textContent = 'Update failed: ' + e.message; $('updApply').disabled = false; }
  }
  function showBanner(v) { $('updBannerText').textContent = `Version ${v} is installed.`; $('updBanner').hidden = false; }
  const hardReload = async () => { try { const regs = await navigator.serviceWorker?.getRegistrations(); for (const r of regs || []) await r.update(); } catch {} location.reload(); };
  $('btnVersion').onclick = () => { $('dlgUpdate').showModal(); checkUpdates(); };
  $('updCheck').onclick = () => checkUpdates();
  $('updApply').onclick = applyUpdate;
  // Stop the server. Offered only on the computer running it: the server refuses the call from
  // anywhere else, so the iPad can never kill the PA mid-set.
  async function quitServer() {
    if (transport.playing && !confirm('The backing track is playing. Stop the server anyway?')) return;
    $('updQuit').disabled = true; $('updStatus').textContent = 'Stopping the server…';
    try { const r = await (await fetch('/api/quit', { method: 'POST' })).json();
      if (r.error) { $('updStatus').textContent = r.error; $('updQuit').disabled = false; return; }
    } catch { /* the socket dying on us is the expected outcome */ }
    try { transport.stop(); } catch {}
    $('updStatus').textContent = 'Server stopped. Open StageDrums again to start it.';
  }
  $('updQuit').onclick = quitServer; $('btnQuitTop').onclick = quitServer;
  $('updReload').onclick = hardReload; $('updBannerReload').onclick = hardReload; $('updBannerClose').onclick = () => { $('updBanner').hidden = true; };
  loadVersion();

  // ---------- mixer ----------
  const mixer = SD.setupMixerUI(ctx, kit);
  mixer.attachBacking(transport); // the backing recording plays through the mixer's StageDrums fader
  // ---------- per-song live mixer ----------
  // A song can carry its own live-mixer snapshot — every strip's EQ, gate, pitch fix, effects, fader —
  // in the same store as its stem faders. When the song loads the snapshot lands on the channels that
  // exist now (matched by name), and songs without one get the base mixer back. So The Prowl can put
  // the growl on your vocal and the next song takes it off again, with no hands on the computer.
  const liveMixOf = () => song && mixStore[song.id] && mixStore[song.id].liveMixer;
  mixer.ui.hooks.perSong = () => !!liveMixOf();
  mixer.ui.hooks.songLabel = () => song ? song.title : '';
  mixer.ui.hooks.onReady = () => applyLiveMixerForSong();
  mixer.ui.hooks.saveSong = snap => { if (!song) return; mixStore[song.id] = mixStore[song.id] || {}; mixStore[song.id].liveMixer = JSON.parse(JSON.stringify(snap)); try { localStorage.setItem(LS_MIX, JSON.stringify(mixStore)); } catch {} };
  // the base mixer as it stood when this song loaded — so ticking "save for this song" after tweaking
  // keeps those tweaks on the song and hands the base back exactly as it was before you touched it
  let baseAtLoad = null;
  mixer.ui.hooks.togglePerSong = on => {
    if (!song) return;
    if (on) { pitchOverlay = null; mixer.ui.hooks.saveSong(mixer.serialize()); if (baseAtLoad) mixer.ui.writeBase(baseAtLoad); }
    else { if (mixStore[song.id]) { delete mixStore[song.id].liveMixer; try { localStorage.setItem(LS_MIX, JSON.stringify(mixStore)); } catch {} } applyLiveMixerForSong(); }
    mixer.ui.renderPerSong();
  };
  // ---------- pitch fix per song ----------
  // Each song can carry pitch-fix settings for your voice (`song.pitchFix`, chosen for that song). They're laid
  // over the voice channel when the song loads, without touching your base mixer: the rest of your mixer stays
  // shared by every song. Change pitch fix while a song is up and the change is kept for that song only
  // (`mixStore[id].pitch`). A song with its own full mixer ("Save for this song") uses that instead.
  const PITCH_KEYS = ['pitchOn', 'pitchAmount', 'pitchRetune', 'pitchRoot', 'pitchScale'];
  let pitchOverlay = null;
  // (declared up here so loadSongs can fill it) — the shipped pitch settings by song id   // { name, base: {pitch fields of the base mixer}, applied: {fields laid on} }
  function songPitch() {
    const e = song && mixStore[song.id];
    if (e && e.pitch) return e.pitch;
    // the shipped settings win over the copy saved with the song on this device, so a retune of every song reaches it
    const pf = song && (shippedPitch.get(song.id) || song.pitchFix); if (!pf) return null;
    return { pitchOn: !!pf.on, pitchAmount: pf.amount ?? 1, pitchRetune: pf.retune ?? 0.06, pitchRoot: pf.root ?? -1, pitchScale: pf.scale ?? 0 };
  }
  const pick = (o, keys) => Object.fromEntries(keys.map(k => [k, o[k]]));
  /** Before the base mixer is saved: keep a pitch change made on this song with the song, and save the base's own values. */
  mixer.ui.hooks.filterBase = snap => {
    if (!pitchOverlay || !song) return snap;
    const ch = (snap.channels || []).find(c => c.name === pitchOverlay.name); if (!ch) return snap;
    const now = pick(ch, PITCH_KEYS);
    if (PITCH_KEYS.some(k => now[k] !== pitchOverlay.applied[k])) {
      const e = mixStore[song.id] = mixStore[song.id] || {}; e.pitch = now; if (!e.title) e.title = song.title;
      pitchOverlay.applied = now; try { localStorage.setItem(LS_MIX, JSON.stringify(mixStore)); } catch {}
    }
    Object.assign(ch, pitchOverlay.base);
    return snap;
  };
  function applyLiveMixerForSong() {
    if (!mixer.ui.isReady()) return;
    // a song's pitch settings were briefly stored as a partial "own mixer"; they live beside it now
    const e0 = song && mixStore[song.id];
    if (e0 && e0.liveMixer && e0.liveMixer.partial) { delete e0.liveMixer; try { localStorage.setItem(LS_MIX, JSON.stringify(mixStore)); } catch {} }
    pitchOverlay = null;
    const own = liveMixOf(); const snap = own || mixer.ui.baseSnapshot();
    if (snap) mixer.ui.applySnapshot(snap); else mixer.ui.renderPerSong();
    if (!own) baseAtLoad = JSON.parse(JSON.stringify(mixer.serialize()));
    const sp = !own && songPitch(), v = sp && mixer.voiceChannel();
    if (v) {
      pitchOverlay = { name: v.s.name, base: pick(v.s, PITCH_KEYS), applied: Object.assign({}, sp) };
      mixer.ui.applySnapshot({ partial: true, channels: [Object.assign({ name: v.s.name }, sp)] });
    }
  }

  // ---------- boot ----------
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
  loadSongs();
  if (navigator.requestMIDIAccess) initMidi();

  // ---------- word sync: stamp each line on the bar it is sung ----------
  // The first pass comes from measuring the vocal stem; this is for the singer to correct it by ear.
  // Every lyric line in the song is listed with the bar it starts on. Play, and each Tap stamps the
  // next line on the bar you're in; the arrows nudge a bar either way. Nothing touches the song until
  // Save, which turns the line bars back into each section's sheetBars (plus a lead for a first line
  // that starts late) and sends the chart to the iPad.
  const syncSt = { lines: [], next: 0, dirty: false, songId: null };
  function syncCollect() {
    // one entry per chord row that has words under it, in chart order, with its current start bar
    const out = [];
    if (!song || !tl) return out;
    tl.sections.forEach(sec => {
      const secDef = song.sections[sec.index]; if (!secDef.sheet) return;
      const lines = sheetLines(sec.index).filter(l => l.tokens.length);
      lines.forEach((l, li) => {
        const words = (l.text || '').trim();
        if (!words || /^\(.*\)$/.test(words)) return;      // "(solo)" is a label, not a line to sing
        out.push({ secIdx: sec.index, secName: sec.name, secStart: sec.start, secEnd: sec.end, li, nLines: lines.length,
                   text: words, bar: l.bar, orig: l.bar,
                   guessed: Array.isArray(secDef.guessed) && secDef.guessed.includes(li) });
      });
    });
    return out;
  }
  function renderSync(reset) {
    if (reset || syncSt.songId !== (song && song.id)) { syncSt.lines = syncCollect(); syncSt.next = 0; syncSt.dirty = false; syncSt.songId = song && song.id; }
    $('syncSongName').textContent = song ? song.title : '';
    const ol = $('syncLines'); ol.innerHTML = '';
    let lastSec = null;
    syncSt.lines.forEach((ln, i) => {
      if (ln.secName !== lastSec) { const h = document.createElement('div'); h.className = 'sec'; h.textContent = ln.secName; ol.appendChild(h); lastSec = ln.secName; }
      const li = document.createElement('li');
      li.className = (i === syncSt.next ? 'next' : '') + (ln.bar !== ln.orig ? ' changed' : '') + (i < syncSt.next ? ' done' : '');
      const stale = song.sections[ln.secIdx].syncStale;
      // A line we could not hear is where your ear is actually needed. The rest were measured off
      // the recording and are almost certainly right, so they are worth skipping past.
      if (ln.guessed) li.classList.add('guess');
      li.innerHTML = `<span class="bar">bar ${ln.bar + 1}</span><span class="t">${esc(ln.text)}</span>`
        + (ln.guessed ? '<span class="stale" title="this line was not found in the recording — its bar is a guess between the lines either side of it">guess</span>' : '')
        + (stale ? '<span class="stale" title="this section changed length in an update, so your timing was scaled to fit — worth a listen">~</span>' : '')
        + `<span class="nudge"><button title="a bar earlier">◂</button><button title="a bar later">▸</button></span>`;
      li.onclick = () => { syncSt.next = i; renderSync(); };
      const [minus, plus] = li.querySelectorAll('.nudge button');
      minus.onclick = e => { e.stopPropagation(); syncMove(i, ln.bar - 1); };
      plus.onclick  = e => { e.stopPropagation(); syncMove(i, ln.bar + 1); };
      ol.appendChild(li);
    });
    if (!syncSt.lines.length) ol.innerHTML = '<p class="hint">This song has no words yet. Paste lyrics on the Play page (Paste lyrics, in the sidebar), then come back to place them.</p>';
    const guesses = syncSt.lines.filter(l => l.guessed).length;
    $('syncGuessJump').hidden = !guesses;
    $('syncGuessJump').textContent = `Next guess (${guesses})`;
    $('syncApply').disabled = $('syncRevert').disabled = !syncSt.dirty;
    const nx = ol.querySelector('li.next'); if (nx) nx.scrollIntoView({ block: 'nearest' });
  }
  /** Move one line to a bar, keeping lines in order and inside their section. */
  function syncMove(i, bar) {
    const ln = syncSt.lines[i]; if (!ln) return;
    const prev = syncSt.lines[i - 1], nextLn = syncSt.lines[i + 1];
    let lo = ln.secStart, hi = ln.secEnd - 1;
    if (prev && prev.secIdx === ln.secIdx) lo = Math.max(lo, prev.bar + 1);
    if (nextLn && nextLn.secIdx === ln.secIdx) hi = Math.min(hi, nextLn.bar - 1);
    const b = Math.max(lo, Math.min(hi, bar));
    if (b === ln.bar) return;
    ln.bar = b; syncSt.dirty = true; renderSync();
  }
  /** Tap: the next line starts on the bar we are in right now. */
  function syncTap() {
    if (!syncSt.lines.length) return;
    const i = syncSt.next; const ln = syncSt.lines[i]; if (!ln) return;
    const pos = transport.playing ? transport.position() : (transport._pausedPos || 0);
    const bar = Math.max(0, Math.round(pos));           // a pickup just before the bar line counts as that bar
    if (bar < ln.secStart) { flashSync('not in ' + ln.secName + ' yet'); return; }
    syncMove(i, bar);
    syncSt.next = Math.min(syncSt.lines.length - 1, i + 1); renderSync();
  }
  function flashSync(msg) { const b = $('syncTap'); const t = b.textContent; b.textContent = msg; setTimeout(() => { b.textContent = t; }, 900); }
  /** Save: line bars -> sheetLead + sheetBars per section, then persist, re-render, broadcast. */
  function syncApply() {
    if (!song) return;
    const bySec = new Map();
    for (const ln of syncSt.lines) { if (!bySec.has(ln.secIdx)) bySec.set(ln.secIdx, []); bySec.get(ln.secIdx).push(ln); }
    for (const [secIdx, lines] of bySec) {
      const secDef = song.sections[secIdx], count = lines[0].secEnd - lines[0].secStart, nRows = lines[0].nLines;
      // rows of chords with no words keep their old share; only sung rows are placed here
      const rows = sheetLines(secIdx).filter(l => l.tokens.length);
      const starts = rows.map(r => r.bar);
      for (const ln of lines) starts[ln.li] = ln.bar;
      for (let k = 1; k < starts.length; k++) if (starts[k] <= starts[k - 1]) starts[k] = starts[k - 1] + 1;   // keep order after edits
      const lead = Math.max(0, starts[0] - lines[0].secStart);
      const sb = starts.map((b, k) => (k + 1 < starts.length ? starts[k + 1] : lines[0].secEnd) - b);
      sb[0] += lead;                                       // the first row's share counts from the section start
      while (sb.reduce((a, b) => a + b, 0) > count) { const k = sb.indexOf(Math.max(...sb)); sb[k]--; }
      while (sb.reduce((a, b) => a + b, 0) < count) sb[sb.length - 1]++;
      secDef.sheetBars = sb; if (lead) secDef.sheetLead = lead; else delete secDef.sheetLead;
      secDef.synced = true; delete secDef.syncStale;                                // yours now: a shipped update won't overwrite it
    }
    song.rev = (song.rev || 0) + 1;
    persistSongs(); renderChart(); updateNow(transport.playing ? transport.position() : (transport._pausedPos || 0), true); broadcastSong();
    syncSt.dirty = false; renderSync(true);
  }
  function syncMonitorOn(on) {
    monitor = on ? { vox: +$('syncVox').value, bed: +$('syncBed').value } : null;
    if (transport.audio) applyStemsNow();
  }
  $('syncMonitor').onchange = () => syncMonitorOn($('syncMonitor').checked);
  $('syncVox').oninput = $('syncBed').oninput = () => { if (monitor) syncMonitorOn(true); };
  $('syncBack').onclick = () => { const b = Math.max(0, (transport.playing ? Math.floor(transport.position()) : (transport._pausedPos || 0)) - 4); jumpTo(b); };
  /** The side rail: where we are, what is sounding, and how far through. */
  function renderSyncNow() {
    if ($('pageSync').hidden || !tl) return;
    const pos = transport.playing ? transport.position() : (transport._pausedPos || 0);
    const bar = Math.max(0, Math.min(tl.total - 1, Math.floor(pos)));
    $('syncBar').textContent = bar + 1;
    $('syncSec').textContent = tl.sections[tl.bars[bar].section].name;
    const bt = song && song.audio && song.audio.barTimes;
    const t = bt ? bt[Math.min(bar, bt.length - 1)] : bar * 4 * 60 / (transport.bpm || 120);
    $('syncTime').textContent = `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
    $('syncProg').style.width = ((bar + 1) / tl.total * 100).toFixed(1) + '%';
    let cur = null;
    for (const ln of syncSt.lines) if (ln.bar <= bar) cur = ln;
    $('syncNowLine').textContent = cur ? cur.text : '—';
    const placed = syncSt.lines.filter(l => l.bar !== l.orig).length;
    $('syncCount').textContent = `${syncSt.lines.length} lines · ${placed} moved${syncSt.dirty ? ' · not saved yet' : ''}`;
  }
  setInterval(renderSyncNow, 200);
  // Jump straight to the next line the transcriber could not find. On a song where nine lines in ten
  // were measured, this is the whole job.
  $('syncGuessJump').onclick = () => {
    const n = syncSt.lines.length;
    for (let k = 1; k <= n; k++) {
      const i = (syncSt.next + k) % n;
      if (syncSt.lines[i].guessed) { syncSt.next = i; renderSync(); $('syncLines').children[0] && jumpTo(Math.max(0, syncSt.lines[i].bar - 2)); return; }
    }
  };
  $('syncTap').onclick = syncTap;
  $('syncApply').onclick = syncApply;
  $('syncRevert').onclick = () => renderSync(true);
  $('syncEven').onclick = () => { if (!song) return;
    for (const sec of song.sections) { if (!sec.sheetBars) continue; const n = sec.bars.length, k = sec.sheetBars.length, base = Math.floor(n / k), rem = n - base * k;
      sec.sheetBars = Array.from({ length: k }, (_, i) => base + (i < rem ? 1 : 0)); delete sec.sheetLead; }
    song.rev = (song.rev || 0) + 1; persistSongs(); renderChart(); broadcastSong(); renderSync(true); };
  $('syncPlay').onclick = () => { const ln = syncSt.lines[syncSt.next]; if (!ln) return;
    const from = Math.max(0, ln.bar - 2); if (transport.playing) transport.stop(); jumpTo(from); play(); };
  // the space bar taps while the Sync tab is open and nothing else has focus
  document.addEventListener('keydown', e => {
    if ($('pageSync').hidden || e.target.matches('input,textarea,select') || document.querySelector('dialog[open]')) return;
    if (e.code === 'Space') { e.preventDefault(); e.stopPropagation(); syncTap(); }
  }, true);
  PEDAL_ACTIONS.syncTap = ['Sync: stamp next line', () => syncTap()];
  showTab(prefs.tab);          // now that every page's state exists
  $('pedalActL').innerHTML = $('pedalActR').innerHTML = ''; renderPedal();   // the dropdowns learn the new action

  // ---------- the waveform editor dialog (wave-editor.js) ----------
  if (SD.WaveEditor) SD.WaveEditor.init({
    ctx, transport, song: () => song, tl: () => tl, stems: () => rawStems,
    levels: () => { const m = mixForBar(transport._pausedPos || 0) || {}, mute = (song && song.audio && song.audio.mute) || {}; const o = {}; for (const k of Object.keys(rawStems || {})) o[k] = mute[k] ? 0 : (m[k] ?? 1); return o; },
    master: () => +$('volAudio').value * songTrim(song && song.audio),
    out: () => transport.out || ctx.destination,
    tempo: () => (song && song.audio && song.audio.tempo && song.audio.tempo.ratio) || 1,
    setEdit: setSongEdit,
    setBar1,
    playFrom: bar => { if (role === 'follower' || !tl) return; transport.stop(true); const ci = transport.countIn; transport.countIn = false; transport.start(bar); transport.countIn = ci; setPlayUI(); },
    stop: () => { if (transport.playing) { transport.stop(); setPlayUI(); } },
  });
  $('btnWave').onclick = () => SD.WaveEditor && SD.WaveEditor.open();

  // ---------- the song drawer and the column widths ----------
  // The song list lives in a drawer: rest the pointer on the left edge of the screen (or press Songs) and it
  // slides out over the mixer; move off it and it slides away. Picking a song with a touch closes it.
  (function drawerAndWidths() {
    const dr = $('songDrawer'), edge = $('drawerEdge'), btn = $('btnSongs'); if (!dr) return;
    let closeT = 0, pinned = false;
    const setOpen = (on, pin) => {
      clearTimeout(closeT); pinned = on && !!pin;
      dr.classList.toggle('open', on); btn.setAttribute('aria-expanded', on ? 'true' : 'false');
      if (on && pin) setTimeout(() => { const s = $('songSearch'); if (s) s.focus({ preventScroll: true }); }, 60);
    };
    const later = () => { if (pinned) return; clearTimeout(closeT); closeT = setTimeout(() => { if (!dr.matches(':hover') && !dr.contains(document.activeElement)) setOpen(false); }, 280); };
    edge.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse' && !document.body.classList.contains('resizing')) setOpen(true); });
    dr.addEventListener('pointerenter', () => clearTimeout(closeT));
    dr.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse' && !document.body.classList.contains('resizing')) later(); });
    btn.onclick = () => setOpen(!dr.classList.contains('open'), true);
    document.addEventListener('pointerdown', e => { if (dr.classList.contains('open') && !dr.contains(e.target) && !btn.contains(e.target)) setOpen(false); }, true);
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && dr.classList.contains('open')) { setOpen(false); btn.focus(); } });
    $('songList').addEventListener('click', e => { if (e.target.closest('li') && (pinned || matchMedia('(hover: none)').matches)) setTimeout(() => setOpen(false), 120); });

    // Widths: drag a handle; double-click it to go back to the default. Kept on this computer.
    const LS_W = 'stagedrums.widths', lim = { mix: [240, 640, 330], drawer: [240, 520, 300] }, cssVar = { mix: '--mixW', drawer: '--drawerW' };
    let w = {}; try { w = JSON.parse(localStorage.getItem(LS_W) || '{}') || {}; } catch {}
    const apply = (k, px) => { const [lo, hi] = lim[k]; px = Math.round(Math.max(lo, Math.min(hi, px))); document.documentElement.style.setProperty(cssVar[k], px + 'px'); return px; };
    for (const k of Object.keys(lim)) if (w[k]) w[k] = apply(k, w[k]);
    const save = () => { try { localStorage.setItem(LS_W, JSON.stringify(w)); } catch {} };
    document.querySelectorAll('.resizer').forEach(h => {
      const k = h.dataset.col; if (!lim[k]) return;
      h.addEventListener('pointerdown', e => {
        e.preventDefault(); h.setPointerCapture(e.pointerId); h.classList.add('dragging'); document.body.classList.add('resizing');
        const move = ev => { w[k] = apply(k, ev.clientX); };
        const up = () => { h.classList.remove('dragging'); document.body.classList.remove('resizing'); h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up); save(); };
        h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
      });
      h.addEventListener('dblclick', () => { delete w[k]; apply(k, lim[k][2]); save(); });
      h.addEventListener('keydown', e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return; e.preventDefault();
        const cur = w[k] || lim[k][2]; w[k] = apply(k, cur + (e.key === 'ArrowRight' ? 20 : -20)); save();
      });
    });
  })();

  window.stagedrums = { transport, kit, mixer, get song() { return song; }, get tl() { return tl; }, get editMap() { return editMap; }, setSongEdit,
                        get songs() { return songs; }, nextSong };
})();
