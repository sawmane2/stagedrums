/* StageDrums — synthesized drum kit, groove library and transport/scheduler.
   Everything is Web Audio; no samples required. */
(function (global) {
  'use strict';

  // ---------- Drum kit (synthesized) ----------
  class DrumKit {
    constructor(ctx) {
      this.ctx = ctx;
      this.master = ctx.createGain(); this.master.gain.value = 0.8;
      // drum bus: saturation → tone → glue compressor (+ short room in parallel)
      this.sat = ctx.createWaveShaper(); this.sat.oversample = '2x';
      this.tone = { low: ctx.createBiquadFilter(), mid: ctx.createBiquadFilter(), lp: ctx.createBiquadFilter() };
      this.tone.low.type = 'lowshelf'; this.tone.low.frequency.value = 100;
      this.tone.mid.type = 'peaking'; this.tone.mid.frequency.value = 2500; this.tone.mid.Q.value = 0.8;
      this.tone.lp.type = 'lowpass'; this.tone.lp.frequency.value = 20000; this.tone.lp.Q.value = 0.5;
      this.room = ctx.createConvolver(); this.roomGain = ctx.createGain(); this.roomGain.gain.value = 0;
      this.comp = ctx.createDynamicsCompressor();
      this.comp.threshold.value = -12; this.comp.ratio.value = 4; this.comp.attack.value = 0.003; this.comp.release.value = 0.15;
      this.master.connect(this.sat); this.sat.connect(this.tone.low); this.tone.low.connect(this.tone.mid); this.tone.mid.connect(this.tone.lp); this.tone.lp.connect(this.comp);
      this.master.connect(this.room); this.room.connect(this.roomGain); this.roomGain.connect(this.comp);
      this.comp.connect(ctx.destination);
      this.setBus('vintage');
      this.bus = {};
      for (const name of ['kick', 'snare', 'hat', 'cym', 'tom', 'perc', 'click', 'count']) {
        const g = ctx.createGain(); g.connect(this.master); this.bus[name] = g;
      }
      this.bus.click.gain.value = 0;
      this.noise = this._makeNoise();
      this.samples = null; this.mode = 'synth'; this.kitName = 'Synth';
      this._openHat = null;
    }
    /** Load a sampled kit (kits/<name>/kit.json). Falls back to synth if anything fails. */
    async loadSamples(url) {
      const base = url.replace(/[^/]*$/, '');
      const manifest = await (await fetch(url, { cache: 'force-cache' })).json();
      const insts = {};
      await Promise.all(Object.entries(manifest.instruments).map(async ([inst, e]) => {
        const layers = await Promise.all(e.layers.map(async l => ({ v: l.v, buffers: await Promise.all(l.files.map(async f => {
          const ab = await (await fetch(base + f, { cache: 'force-cache' })).arrayBuffer();
          const buffer = await this.ctx.decodeAudioData(ab);
          // find the true onset so every hit lands exactly on the grid regardless of encoder padding
          const ch = buffer.getChannelData(0); let pk = 0; for (let i = 0; i < ch.length; i++) { const a = Math.abs(ch[i]); if (a > pk) pk = a; }
          let on = 0; const thr = pk * 0.03; while (on < ch.length && Math.abs(ch[on]) < thr) on++;
          return { buffer, offset: Math.max(0, on - 8) / buffer.sampleRate };
        })) })));
        insts[inst] = { gain: e.gain ?? 1, layers };
      }));
      this.samples = insts; this.kitName = manifest.name || 'Sampled'; this.mode = 'acoustic';
      return manifest;
    }
    setMode(m) { this.mode = (m === 'acoustic' && this.samples) ? 'acoustic' : 'synth'; }
    _sample(key, vel, t, bus) {
      const s = this.samples && this.samples[key]; if (!s) return null;
      const layer = s.layers.find(l => vel <= l.v + 1e-6) || s.layers[s.layers.length - 1];
      const pick = layer.buffers[Math.floor(Math.random() * layer.buffers.length)];
      const src = this.ctx.createBufferSource(); src.buffer = pick.buffer;
      src.playbackRate.value = 1 + (Math.random() - 0.5) * 0.015; // tiny natural variation
      const g = this.ctx.createGain(); g.gain.value = s.gain * (0.8 + 0.2 * Math.min(1, vel)) * (1 + (Math.random() - 0.5) * 0.12);
      src.connect(g); g.connect(this.bus[bus]); src.start(t, pick.offset);
      return { src, g };
    }
    _choke(node, t) { if (!node) return; try { node.g.gain.setTargetAtTime(0, t, 0.01); node.src.stop(t + 0.08); } catch {} }
    _makeNoise() {
      const len = this.ctx.sampleRate * 2;
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      return buf;
    }
    setLevel(bus, v) { if (this.bus[bus]) this.bus[bus].gain.value = v; }
    /** 'clean' = transparent; 'vintage' = tape-style saturation, darker top, a little room, glue. */
    setBus(mode) {
      this.busMode = mode;
      const drive = mode === 'vintage' ? 1.6 : 1.0;
      const n = 2048, curve = new Float32Array(n);
      for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; curve[i] = Math.tanh(x * drive) / Math.tanh(drive); }
      this.sat.curve = curve;
      this.tone.low.gain.value = mode === 'vintage' ? 2 : 0;
      this.tone.mid.gain.value = mode === 'vintage' ? 1.5 : 0;
      this.tone.lp.frequency.value = mode === 'vintage' ? 11000 : 20000;
      if (!this.room.buffer) this.room.buffer = this._roomIR(0.35);
      this.roomGain.gain.value = mode === 'vintage' ? 0.16 : 0;
      this.comp.threshold.value = mode === 'vintage' ? -16 : -12; this.comp.ratio.value = mode === 'vintage' ? 3 : 4;
    }
    _roomIR(sec) {
      const sr = this.ctx.sampleRate, len = Math.floor(sr * sec), buf = this.ctx.createBuffer(2, len, sr);
      for (let c = 0; c < 2; c++) { const d = buf.getChannelData(c); let lp = 0;
        for (let i = 0; i < len; i++) { const t = i / len; const n = Math.random() * 2 - 1; lp += (n - lp) * 0.5; d[i] = lp * Math.pow(1 - t, 3) * (i < sr * 0.004 ? 0 : 1); } }
      return buf;
    }
    setMaster(v) { this.master.gain.value = v; }

    _noiseSrc(t, dur) {
      const s = this.ctx.createBufferSource(); s.buffer = this.noise; s.loop = true;
      s.start(t); s.stop(t + dur + 0.05); return s;
    }
    _env(t, peak, dur, curve) {
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0001), t + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      return g;
    }

    kick(t, v = 1) {
      const ctx = this.ctx;
      const osc = ctx.createOscillator(); osc.type = 'sine';
      osc.frequency.setValueAtTime(160, t);
      osc.frequency.exponentialRampToValueAtTime(48, t + 0.09);
      const g = this._env(t, 1.2 * v, 0.45);
      osc.connect(g); g.connect(this.bus.kick);
      osc.start(t); osc.stop(t + 0.5);
      // click transient
      const n = this._noiseSrc(t, 0.02);
      const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 1500;
      const ng = this._env(t, 0.35 * v, 0.02);
      n.connect(f); f.connect(ng); ng.connect(this.bus.kick);
    }
    snare(t, v = 1) {
      const ctx = this.ctx;
      const n = this._noiseSrc(t, 0.25);
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 0.7;
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 600;
      const ng = this._env(t, 0.9 * v, 0.22);
      n.connect(f); f.connect(hp); hp.connect(ng); ng.connect(this.bus.snare);
      for (const fr of [185, 330]) {
        const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.setValueAtTime(fr, t);
        o.frequency.exponentialRampToValueAtTime(fr * 0.8, t + 0.08);
        const og = this._env(t, 0.5 * v, 0.12);
        o.connect(og); og.connect(this.bus.snare); o.start(t); o.stop(t + 0.15);
      }
    }
    ghost(t) { this.snare(t, 0.3); }
    rim(t, v = 1) { // side-stick / cross-stick
      const ctx = this.ctx;
      const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = 820;
      const g = this._env(t, 0.5 * v, 0.06);
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 2400; f.Q.value = 3;
      o.connect(f); f.connect(g); g.connect(this.bus.snare); o.start(t); o.stop(t + 0.08);
    }
    hat(t, v = 1, open = false) {
      const ctx = this.ctx;
      const dur = open ? 0.35 : 0.06;
      const n = this._noiseSrc(t, dur);
      const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 7000;
      const bp = ctx.createBiquadFilter(); bp.type = 'peaking'; bp.frequency.value = 10000; bp.gain.value = 6;
      const g = this._env(t, 0.5 * v, dur);
      n.connect(f); f.connect(bp); bp.connect(g); g.connect(this.bus.hat);
    }
    ride(t, v = 1) {
      const ctx = this.ctx;
      const n = this._noiseSrc(t, 0.5);
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 5200; f.Q.value = 1.2;
      const g = this._env(t, 0.35 * v, 0.5);
      n.connect(f); f.connect(g); g.connect(this.bus.cym);
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = 3150;
      const og = this._env(t, 0.12 * v, 0.6);
      o.connect(og); og.connect(this.bus.cym); o.start(t); o.stop(t + 0.7);
    }
    crash(t, v = 1) {
      const ctx = this.ctx;
      const n = this._noiseSrc(t, 1.8);
      const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 3000;
      const g = this._env(t, 0.8 * v, 1.8);
      n.connect(f); f.connect(g); g.connect(this.bus.cym);
      for (const fr of [2170, 3400, 4600]) {
        const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = fr;
        const og = this._env(t, 0.05 * v, 1.2);
        o.connect(og); og.connect(this.bus.cym); o.start(t); o.stop(t + 1.3);
      }
    }
    tom(t, v = 1, pitch = 'hi') {
      const ctx = this.ctx;
      const base = { hi: 240, mid: 170, lo: 110 }[pitch] || 170;
      const o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(base * 1.3, t); o.frequency.exponentialRampToValueAtTime(base, t + 0.06);
      o.frequency.exponentialRampToValueAtTime(base * 0.85, t + 0.35);
      const g = this._env(t, 0.9 * v, 0.4);
      o.connect(g); g.connect(this.bus.tom); o.start(t); o.stop(t + 0.45);
    }
    cowbell(t, v = 1) { // modal model of a steel cowbell: inharmonic partials, fast-damped top, stick click
      const ctx = this.ctx;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 4200; lp.Q.value = 0.7;
      lp.connect(this.bus.perc);
      const partials = [[560, 1, 0.22], [845, 0.55, 0.16], [1180, 0.3, 0.1], [1650, 0.22, 0.08], [2460, 0.12, 0.06], [3300, 0.07, 0.04]];
      for (const [fr, amp, dec] of partials) {
        const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = fr * (1 + (Math.random() - 0.5) * 0.01);
        const g = this._env(t, 0.5 * v * amp, dec);
        o.connect(g); g.connect(lp); o.start(t); o.stop(t + dec + 0.05);
      }
      const n = this._noiseSrc(t, 0.012); const nf = ctx.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 2500; nf.Q.value = 1;
      const ng = this._env(t, 0.25 * v, 0.012); n.connect(nf); nf.connect(ng); ng.connect(lp);
    }
    /**
     * A drummer's count: two hickory sticks knocked together. Synthesized so it sounds the same on every
     * kit, and on its own bus (Drum mix → Count-in) so pulling the hats down doesn't lose the count.
     * The wood is a few stiff, quickly damped modes over a very short crack of noise.
     */
    sticks(t, accent = false) {
      const ctx = this.ctx, v = accent ? 1 : 0.82, out = this.bus.count;
      const tune = 1 + (Math.random() - 0.5) * 0.02;
      for (const [fr, amp, dec] of [[2380, 1, 0.045], [3610, 0.6, 0.03], [5150, 0.32, 0.018], [1210, 0.35, 0.025]]) {
        const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = fr * tune;
        const g = this._env(t, 0.42 * v * amp, dec);
        o.connect(g); g.connect(out); o.start(t); o.stop(t + dec * 4 + 0.02);
      }
      const n = this._noiseSrc(t, 0.02); const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 3200; bp.Q.value = 1.4;
      const ng = this._env(t, 0.9 * v, 0.006); n.connect(bp); bp.connect(ng); ng.connect(out);
    }
    click(t, accent = false) {
      const ctx = this.ctx;
      const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = accent ? 1600 : 1000;
      const g = this._env(t, accent ? 0.7 : 0.45, 0.04);
      o.connect(g); g.connect(this.bus.click); o.start(t); o.stop(t + 0.05);
    }

    /** Play one step token for an instrument letter */
    hit(inst, ch, t) {
      const v = ch === 'X' ? 1.15 : ch === 'x' ? 0.85 : ch === 'g' ? 0.35 : ch === 'o' ? 0.9 : 0.85;
      if (this.mode === 'acoustic' && this.samples && (inst !== 'B' || this.samples.B)) {
        const vel = Math.min(1, v);
        switch (inst) {
          case 'K': return this._sample('K', vel, t, 'kick');
          case 'S': return this._sample(ch === 'X' && this.samples.Sx ? 'Sx' : 'S', vel, t, 'snare'); // accents = rimshot
          case 'R': return this._sample('R', vel, t, 'snare');
          case 'H': {
            if (ch === 'o') { this._choke(this._openHat, t); this._openHat = this._sample('Ho', vel, t, 'hat'); return this._openHat; }
            this._choke(this._openHat, t); this._openHat = null; return this._sample('H', vel, t, 'hat');
          }
          case 'D': return this._sample(ch === 'X' && this.samples.Db ? 'Db' : 'D', vel, t, 'cym');
          case 'Db': return this._sample(this.samples.Db ? 'Db' : 'D', vel, t, 'cym');
          case 'Hp': { this._choke(this._openHat, t); this._openHat = null; return this._sample(this.samples.Hp ? 'Hp' : 'H', vel * 0.8, t, 'hat'); }
          case 'C': return this._sample('C', vel, t, 'cym');
          case 'T': return this._sample('T', vel, t, 'tom');
          case 'M': return this._sample('M', vel, t, 'tom');
          case 'F': return this._sample('F', vel, t, 'tom');
          case 'B': return this._sample('B', vel, t, 'perc');
        }
      }
      switch (inst) {
        case 'K': return this.kick(t, v);
        case 'S': return ch === 'g' ? this.ghost(t) : this.snare(t, v);
        case 'R': return this.rim(t, v);
        case 'H': return this.hat(t, v, ch === 'o');
        case 'D': return this.ride(t, v);
        case 'C': return this.crash(t, v);
        case 'T': return this.tom(t, v, 'hi');
        case 'M': return this.tom(t, v, 'mid');
        case 'F': return this.tom(t, v, 'lo');
        case 'B': return this.cowbell(t, v);
        case 'Hp': return this.hat(t, v * 0.6, false);
        case 'Db': return this.ride(t, v * 1.2);
      }
    }
  }

  // ---------- Groove library ----------
  // 16 steps per 4/4 bar (16ths). Letters: K kick, S snare (g = ghost), R rim/cross-stick,
  // H hats (o = open), D ride, C crash, T/M/F hi/mid/floor tom, B cowbell. 'x' hit, 'X' accent, '.' rest.
  const GROOVES = {
    'rock':        { sig: '4/4', desc: 'Straight 8ths rock', K: 'x.......x.......', S: '....x.......x...', H: 'x.x.x.x.x.x.x.x.' },
    'rock-16':     { sig: '4/4', desc: 'Driving 16th hats',   K: 'x.......x.x.....', S: '....x.......x...', H: 'xxxxxxxxxxxxxxxx' },
    'rock-heavy':  { sig: '4/4', desc: 'Heavy, open hats',    K: 'x.....x.x.....x.', S: '....x.......x...', H: 'o.o.o.o.o.o.o.o.' },
    'pop':         { sig: '4/4', desc: 'Pop with syncopated kick', K: 'x......xx.....x.', S: '....x.......x...', H: 'x.x.x.x.x.x.x.x.' },
    'four-floor':  { sig: '4/4', desc: 'Kick every beat (dance/pop)', K: 'x...x...x...x...', S: '....x.......x...', H: '..x...x...x...x.' },
    'half-time':   { sig: '4/4', desc: 'Half-time feel',      K: 'x...............', S: '........x.......', H: 'x.x.x.x.x.x.x.x.' },
    'ballad':      { sig: '4/4', desc: 'Slow ballad, cross-stick', K: 'x.........x.....', R: '....x.......x...', H: 'x.x.x.x.x.x.x.x.' },
    'ballad-ride': { sig: '4/4', desc: 'Ballad on the ride',  K: 'x.......x.......', S: '....x.......x...', D: 'x.x.x.x.x.x.x.x.' },
    'country':     { sig: '4/4', desc: 'Train / country 2-step', K: 'x...x...x...x...', S: '..x...x...x...x.', H: 'x.x.x.x.x.x.x.x.' },
    'shuffle':     { sig: '4/4', desc: 'Blues shuffle',       K: 'x.......x.......', S: '....x.......x...', H: 'x..xx..xx..xx..x' },
    'funk':        { sig: '4/4', desc: 'Funk 16ths w/ ghosts', K: 'x..x..x...x..x..', S: '....x..g..g.x..g', H: 'x.x.x.x.x.x.x.xo' },
    'reggae':      { sig: '4/4', desc: 'One drop',            K: '........x.......', R: '........x.......', H: 'x.x.x.x.x.x.x.x.' },
    'bossa':       { sig: '4/4', desc: 'Bossa nova',          K: 'x..x..x.x..x..x.', R: '..x..x...x..x...', H: 'x.x.x.x.x.x.x.x.' },
    'punk':        { sig: '4/4', desc: 'Fast punk',           K: 'x...x...x...x...', S: '..x...x...x...x.', H: 'x.x.x.x.x.x.x.x.' },
    'motown':      { sig: '4/4', desc: 'Snare on every beat', K: 'x.......x.......', S: 'x...x...x...x...', H: 'x.x.x.x.x.x.x.x.' },
    'train':       { sig: '4/4', desc: 'Brushy train beat',   K: 'x.......x.......', S: 'xgxgXgxgxgxgXgxg', H: '................' },
    // Ginger Baker (Cream, 1967): loose, jazz-schooled, ride-heavy, kick doubled under the riff, hi-hat foot on 2 & 4,
    // ghosted snare, tom accents. A touch of swing and laid-back snare.
    'baker-blues': { sig: '4/4', desc: 'Ginger Baker-style blues rock (Cream) — ride, doubled kick, ghosts', swing: 0.18, feel: 'loose',
      K: 'x.....x.x.....x.', S: '....X.g.....X..g', D: 'x.x.x.x.x.x.x.x.', Hp: '....x.......x...',
      vars: [
        { K: 'x.....x.x..x..x.', S: '....X.g...g.X..g', D: 'x.x.x.x.x.x.x.x.', Hp: '....x.......x...' },
        { K: 'x.....x.x.....x.', S: '....X.......X.gg', D: 'X.x.x.x.X.x.x.x.', Hp: '....x.......x...', F: '..............x.' },
        { K: 'x.....x.x.....x.', S: '....X.g.....X...', D: 'x.x.x.x.x.x.x.x.', Hp: '....x.......x...', T: '..............xx' },
      ] },
    'baker-busy':  { sig: '4/4', desc: 'Baker, second verse — busier kick, ghosts, tom answers', swing: 0.2, feel: 'loose',
      K: 'x..x..x.x..x..x.', S: '....X.g.g...X.g.', D: 'x.x.x.x.x.x.x.x.', Hp: '....x.......x...',
      vars: [
        { K: 'x..x..x.x.xx..x.', S: '....X.g.....X.gg', D: 'x.x.x.x.x.x.x.x.', Hp: '....x.......x...', T: '..............x.' },
        { K: 'x..x..x.x..x..xx', S: '....X...g.g.X...', D: 'X.x.x.x.X.x.x.x.', Hp: '....x.......x...', F: '..........x.....' },
        { K: 'x..x..x.x..x..x.', S: '....X.g.....X...', D: 'x.x.x.x.x.x.x...', Hp: '....x.......x...', T: '............x.x.', F: '..............x.' },
        { K: 'x..x..x.x..x..x.', S: '....X.gg....X.g.', D: 'x.x.x.x.x.x.x.x.', Hp: '....x.......x...', M: '.......x........' },
      ] },
    'baker-jazz':  { sig: '4/4', desc: 'Baker jazz ride (ding-ding-da-ding), hat on 2 & 4, snare comping', swing: 0.3, feel: 'loose',
      K: 'x.......x.......', S: '....X..g..g.X...', D: 'x...x.x.x...x.x.', Hp: '....x.......x...',
      vars: [
        { K: 'x.....x.x.......', S: '....X...g...X.g.', D: 'x...x.x.x...x.x.', Hp: '....x.......x...', T: '......x.........' },
        { K: 'x.......x..x....', S: '..g.X.....g.X...', D: 'X...x.x.X...x.x.', Hp: '....x.......x...', F: '..............x.' },
        { K: 'x.......x.......', S: '....X.g...g.X.g.', D: 'x...x.x.x...x.x.', Hp: '....x.......x...', Db: '........x.......' },
      ] },
    'baker-heavy': { sig: '4/4', desc: 'Baker, last verse — double kick, crashing ride, toms', swing: 0.15, feel: 'loose',
      K: 'x.xx..x.x.xx..x.', S: '....X.......X..g', D: 'X.x.X.x.X.x.X.x.', Hp: '....x.......x...',
      vars: [
        { K: 'x.xx..x.x.xx..xx', S: '....X.......X...', D: 'X.x.X.x.X.x.X.x.', Hp: '....x.......x...', F: '..............x.' },
        { K: 'x.xx..x.x.xxx.x.', S: '....X.g.....X.g.', C: 'x...............', D: '..x.X.x.X.x.X.x.', Hp: '....x.......x...', T: '............x...', F: '.............x..' },
        { K: 'x.xx..x.x.xx..x.', S: '....X.......X...', D: 'X.x.X.x.X.x.X...', Hp: '....x.......x...', T: '..............xx' },
      ] },
    'baker-ride':  { sig: '4/4', desc: 'Baker on the ride bell, opened up (solo)', swing: 0.18, feel: 'loose',
      K: 'x.....x.x.....x.', S: '....X.g.....X..g', D: 'X.x.X.x.X.x.X.x.', Hp: '....x.......x...',
      vars: [{ K: 'x.....x.x..x..x.', S: '....X.g.g...X.gg', D: 'X.x.X.x.X.x.X.x.', Hp: '....x.......x...', F: '............x...' }] },
    'baker-toms':  { sig: '4/4', desc: 'Baker riff feel — kick and floor tom under the riff', swing: 0.18, feel: 'loose',
      K: 'x.....x.x.....x.', S: '....X.......X...', F: 'x.x...x.x.x...x.', T: '......x.......x.', Hp: '....x.......x...',
      vars: [{ K: 'x.....x.x.....x.', S: '....X.......X.g.', F: 'x.x...x.x.x.....', T: '......x.....x.xx', Hp: '....x.......x...' }] },
    // Corky Laing (Mountain, 1970): big, heavy, slightly ahead of the beat, cowbell 8ths, rimshot backbeats, open hats.
    'cowbell-count': { sig: '4/4', desc: 'Cowbell 8ths only (Mississippi Queen count-off)', feel: 'tight', B: 'X.x.x.x.X.x.x.x.' },
    'laing-cowbell': { sig: '4/4', desc: 'Heavy rock 8ths with cowbell on top (Mountain)', feel: 'push',
      K: 'x......xx.......', S: '....X.......X...', B: 'X.x.x.x.X.x.x.x.', Hp: '....x.......x...',
      vars: [{ K: 'x......xx.....x.', S: '....X.......X.g.', B: 'X.x.x.x.X.x.x.x.', Hp: '....x.......x...' },
             { K: 'x......xx.......', S: '....X.......X...', B: 'X.x.x.x.X.x.xxx.', Hp: '....x.......x...' }] },
    'laing-heavy':   { sig: '4/4', desc: 'Heavy rock, open hats, pushing kick (Mountain verse)', feel: 'push',
      K: 'x......xx.....x.', S: '....X.......X...', H: 'o.o.o.o.o.o.o.o.',
      vars: [{ K: 'x......xx.x...x.', S: '....X.......X...', H: 'o.o.o.o.o.o.o.o.' },
             { K: 'x......xx.....x.', S: '....X.....g.X..g', H: 'o.o.o.o.o.o.o.oo' }] },
    'laing-ride':    { sig: '4/4', desc: 'Heavy rock on the ride, cowbell on 1 & 3 (solo)', feel: 'push',
      K: 'x......xx.....x.', S: '....X.......X...', D: 'x.x.x.x.x.x.x.x.', B: 'X.......X.......',
      vars: [{ K: 'x......xx.....x.', S: '....X.......X.g.', D: 'X.x.x.x.X.x.x.x.', B: 'X.......X.......', Db: '..............x.' }] },
    'laing-boogie':  { sig: '4/4', desc: 'Mid-tempo heavy boogie, half-swung (Sittin\' on a Rainbow)', swing: 0.28, feel: 'push',
      K: 'x.....x.x.....x.', S: '....X.......X...', H: 'x.x.x.x.x.x.x.o.',
      vars: [{ K: 'x.....x.x..x..x.', S: '....X.......X.g.', H: 'x.x.x.x.x.x.x.o.' },
             { K: 'x.....x.x.....x.', S: '....X.....g.X...', H: 'x.x.x.x.x.x.x.x.', B: '..............x.' }] },
    'hats-only':   { sig: '4/4', desc: 'Just hats (intro/breakdown)', H: 'x.x.x.x.x.x.x.x.' },
    'kick-only':   { sig: '4/4', desc: 'Kick + hats build',   K: 'x...x...x...x...', H: 'x.x.x.x.x.x.x.x.' },
    'silence':     { sig: '4/4', desc: 'Drums out' },
    'waltz':       { sig: '3/4', desc: '3/4 waltz',           K: 'x...........', S: '....x...x...', H: 'x.x.x.x.x.x.' },
    'waltz-ride':  { sig: '3/4', desc: '3/4 on ride',         K: 'x...........', R: '....x...x...', D: 'x.x.x.x.x.x.' },
    'six-eight':   { sig: '6/8', desc: '6/8 ballad',          K: 'x.....x.....', S: '......x.....', H: 'x.x.x.x.x.x.' },
    'six-eight-drive': { sig: '6/8', desc: '6/8 driving',    K: 'x.....x..x..', S: '......x.....', H: 'xxxxxxxxxxxx', C: '............' },
  };

  // Fills (replace the last bar of a section when section.fill is true)
  const FILLS = {
    '4/4': [
      { K: 'x.......x.......', S: '....x...xxxx....', T: '............xx..', F: '..............xx', H: 'x.x.x.x.........' },
      { K: 'x.......x...x...', S: '....x.x.x.x.x.x.', T: '.............x..', M: '..............x.', F: '...............x', H: 'x.x.x.x.........' },
      { K: 'x...x...x...x...', S: 'x.x.x.x.xxxxxxxx', H: '................' },
      { K: 'x.......x.......', S: '....xx..........', T: '......xx........', M: '........xx......', F: '..........xxxxxx' },
      { K: 'x...x...x...x...', S: '....X...x.x.X.xx', T: '..........x.....', F: '............x...', D: 'x.x.x.x.........' },
      { K: 'x.......x.......', S: '....X.....xx....', T: '........xx..x...', M: '..............x.', F: '............x..x' },
      { K: 'x.......x.....x.', S: '....X.......xxxx', H: 'x.x.x.x.x.x.....' },
    ],
    '3/4': [{ K: 'x...........', S: '....x...xxxx', T: '........x...', F: '..........x.' }],
    '6/8': [{ K: 'x.....x.....', S: '......x.xxxx', T: '........x...', F: '..........xx' }],
  };

  // Ginger Baker-style fills: tom rolls, triplet-ish tumbles, double-kick under the toms, snare-tom answers
  const BAKER_FILLS = [
    { K: 'x.......x.....xx', S: '....X...xx......', T: '..........xx....', M: '............x...', F: '.............x..' },
    { K: 'x.xx....x.xx....', S: '....X.x.x.......', T: '........x.x.....', M: '..........x.x...', F: '............x.xx' },
    { K: 'x.......x.......', S: '....X.......xxx.', T: '........xxx.....', F: '...............x' },
    { K: 'x...x...x...x.xx', S: '....X.g.X.g.X.g.', T: '.........x...x..', F: '...........x...x' },
    { K: 'x.......x.xx..x.', S: '....X..x..x.....', T: '..........x.x...', M: '............x...', F: '..............xx' },
    { K: 'x.......x.......', S: '....X...x.x.x.x.', F: '.........x.x.x.x' },
  ];
  const BAKER_MINIS = [{ S: '............x.x.', F: '.............x.x' }, { T: '............xx..', F: '..............xx' }, { S: '............X...', K: '..............xx' }, { S: '............x.xx' }];
  for (const g of ['baker-blues', 'baker-busy', 'baker-jazz', 'baker-heavy', 'baker-ride', 'baker-toms']) { GROOVES[g].fills = BAKER_FILLS; GROOVES[g].minis = BAKER_MINIS; }
  // short fills on the last beat of a 4-bar phrase (drummers "turn the corner" every 4 bars)
  const MINIFILLS = {
    '4/4': [{ S: '............x.xx' }, { S: '............xx..', T: '..............x.', F: '...............x' }, { T: '............xx..', F: '..............xx' }, { S: '............X.x.', F: '...............x' }],
    '3/4': [{ S: '........x.xx' }], '6/8': [{ S: '.........xxx' }],
  };
  function parseSig(sig) {
    const [n, d] = (sig || '4/4').split('/').map(Number);
    // steps per beat: 4 for quarter-note beats; 2 for 6/8 (eighth-note beats)
    const stepsPerBeat = d === 8 ? 2 : 4;
    return { beats: n, stepsPerBeat, steps: n * stepsPerBeat, sig: `${n}/${d}` };
  }

  function grooveFor(name, sig) {
    let g = GROOVES[name];
    if (!g || g.sig !== sig) {
      // fallback: first groove matching signature
      g = Object.values(GROOVES).find(x => x.sig === sig && x !== GROOVES.silence) || GROOVES.rock;
    }
    return g;
  }

  // ---------- Song → bar timeline ----------
  const HOLD = new Set(['.', '/', '-', '%', '_', '|']);
  function parseBar(str, beats, prevBar) {
    const s = String(str || '').trim();
    if (s === '%' && prevBar) return prevBar.chords.map(c => ({ ...c }));
    const toks = s.split(/\s+/).filter(Boolean);
    if (!toks.length) return [{ name: '—', beats, at: 0 }];
    // Each token = equal slice; holds extend previous chord
    const slice = beats / toks.length;
    const out = [];
    toks.forEach((t, i) => {
      if (HOLD.has(t) && out.length) { out[out.length - 1].beats += slice; }
      else out.push({ name: HOLD.has(t) ? '—' : t, beats: slice, at: i * slice });
    });
    return out;
  }

  function buildTimeline(song) {
    const sig = parseSig(song.time);
    const bars = [];
    const sections = [];
    (song.sections || []).forEach((sec, si) => {
      const repeat = Math.max(1, sec.repeat | 0 || 1);
      const groove = grooveFor(sec.groove || song.groove || 'rock', sig.sig);
      const start = bars.length;
      let prev = null;
      for (let r = 0; r < repeat; r++) {
        (sec.bars || []).forEach((b, bi) => {
          const bar = {
            index: bars.length, section: si, barInSection: bi, repeat: r,
            chords: parseBar(b, sig.beats, prev),
            groove, grooveName: sec.groove || song.groove || 'rock',
            fill: !!sec.fill && bi === sec.bars.length - 1,
            mini: !(sec.fill && bi === sec.bars.length - 1) && sec.bars.length >= 4 && (bi % 4 === 3),
            varIdx: (groove.vars && bi > 0 && (bi % 2 === 1)) ? ((bi * 7 + r * 3) % (groove.vars.length + 1)) : 0, // 0 = main pattern
            swing: sec.swing ?? song.swing ?? groove.swing ?? 0,
            feel: sec.feel || song.feel || groove.feel || 'normal',
            custom: (sec.midi && sec.midi[bi]) || (song.midiBars && song.midiBars[bars.length]) || null,
            crash: (sec.crash !== false) && bi === 0 && r === 0 && si > 0,
            lastOfSection: bi === sec.bars.length - 1 && r === repeat - 1,
          };
          bars.push(bar); prev = bar;
        });
      }
      sections.push({ index: si, name: sec.name || `Section ${si + 1}`, start, end: bars.length, count: bars.length - start, lyrics: sec.lyrics || '' });
    });
    return { sig, bars, sections, total: bars.length };
  }

  // ---------- Transport / scheduler ----------
  /**
   * Where the song's sound begins, in seconds: the first moment the whole band (every stem, muted or not —
   * a part the band plays live still starts the song) comes up out of the file's leading silence.
   * Measured on 10 ms windows against the loud part of the first 40 s, at -40 dB, and it has to stay up
   * for 30 ms so a click or a breath of tape noise doesn't count.
   */
  function songStart(stems, from = 0) {
    // `from`: where the song now begins (a trimmed start, waveform editor) — measure the entry from there
    const bufs = []; for (const v of Object.values(stems)) for (const b of v) if (b) bufs.push(b);
    if (!bufs.length) return from;
    const sr = bufs[0].sampleRate, win = Math.round(sr * 0.01), off = Math.max(0, Math.round(from * sr));
    const len = Math.min(Math.round(sr * 40), ...bufs.map(b => b.length - off)), n = Math.floor(len / win);
    if (n < 4) return from;
    const chans = bufs.map(b => b.getChannelData(0));
    const rms = new Float32Array(n);
    for (let w = 0; w < n; w++) {
      let acc = 0;
      for (let i = off + w * win, e = i + win; i < e; i += 2) { let x = 0; for (const c of chans) x += c[i]; acc += x * x; }
      rms[w] = Math.sqrt(acc / (win / 2));
    }
    const sorted = Array.from(rms).sort((x, y) => x - y), ref = sorted[Math.floor(n * 0.99)];
    if (!(ref > 0)) return from;
    const thr = ref * Math.pow(10, -40 / 20);
    for (let w = 0; w < n - 3; w++) if (rms[w] > thr && rms[w + 1] > thr && rms[w + 2] > thr) return from + w * 0.01;
    return from;
  }

  class Transport {
    constructor(kit) {
      this.kit = kit; this.ctx = kit.ctx;
      this.bpm = 120; this.song = null; this.tl = null;
      this.playing = false;
      // Live arrangement (Prime-style): hold = keep repeating the current section; extra = extra passes of the
      // current section before moving on; queued = {section, now} section to go to (at section end, or next bar if now)
      this.hold = false; this.extra = 0; this.queued = null;
      this.onLive = null;  // callback when hold/extra/queued change
      this.countIn = true; this.audible = true; this.humanize = true;
      this.lookahead = 0.12; this.tick = 25;
      this.seamFade = 0.03;  // crossfade (each side) at a cut made in the waveform editor
      this._cut = null; this._startSec = 0;
      this.latency = 0;   // seconds of output delay to subtract when reporting the position
      this.onBar = null; this.onBeat = null; this.onStop = null; this.onAnchor = null;
      this._timer = null;
      this._anchor = null; // {bar, ctxTime, bpm}
    }
    setSong(song) {
      const changed = !this.song || this.song.id !== song.id;
      this.song = song; this.tl = buildTimeline(song); this.bpm = song.bpm || 120; if (this.audio) this.setAudio(null);
      // a different song starts at the top: the bar you stopped the last one on is not a place in this one
      if (changed) { this._pausedPos = 0; this.hold = false; this.extra = 0; this.queued = null; }
    }
    /**
     * Audio backing mode: play a real recording (an AudioBuffer, e.g. the song with the vocals removed) instead of
     * synthesized drums + band. `barTimes` = seconds into the recording where each bar starts (total+1 entries,
     * the last one is the end). The chart, cues, hold/+1/queue and follower sync all keep working; jumps seek.
     */
    setAudio(a) {
      if (this.playing) this.stop();
      if (this._aGain) { try { this._aGain.disconnect(); } catch (e) {} }
      if (this.audio && this.audio.fx) for (const c of Object.values(this.audio.fx)) { try { c.dispose(); } catch (e) {} }
      this.audio = null; this._aGain = null; this.fills = [];
      // one buffer (`buffer`) or several stems (`stems: {drums: AudioBuffer, bass: …}`) played in lock-step, each with its own level
      const raw = a && (a.stems || (a.buffer ? { mix: a.buffer } : null));
      if (!raw || !Object.keys(raw).length) return;
      const stems = {}; for (const k of Object.keys(raw)) { const v = Array.isArray(raw[k]) ? raw[k] : [raw[k]]; if (v.length && v[0]) stems[k] = v; }
      if (!Object.keys(stems).length) return;
      const total = this.tl ? this.tl.total : 0;
      let bt = (a.barTimes || []).map(Number);
      if (bt.length < total + 1) { // fill from bpm grid after the last known bar time
        const spb = this.secPerBar(); let last = bt.length ? bt[bt.length - 1] : (a.offset || 0);
        if (!bt.length) bt.push(last);
        while (bt.length < total + 1) { last += spb; bt.push(last); }
      }
      this._aGain = this.ctx.createGain(); this._aLevel = a.gain ?? 1; this._aGain.gain.value = this._aLevel; this._aGain.connect(this.out || this.ctx.destination); // out = the mixer's StageDrums fader
      this.fadeOut = +(a.fadeOut || 0); this._fading = false;
      const gains = {}, fxIn = {}; const mix = a.mix || {};
      for (const k of Object.keys(stems)) {
        const g = this.ctx.createGain(); g.gain.value = mix[k] ?? 1; g.connect(this._aGain); gains[k] = g;
        const i = this.ctx.createGain(); i.connect(g); fxIn[k] = i; // effect chains are inserted between fxIn and the fader (pre-fader)
      }
      const duration = Math.max(...Object.values(stems).map(v => Math.max(...v.map(b => b.duration))));
      this.audio = { stems, gains, fxIn, fx: {}, barTimes: bt, name: a.name || '', duration, buffer: stems[Object.keys(stems)[0]][0], firstSound: +(a.firstSound || 0) };
      this.audio.songStart = songStart(stems, this._startSec || 0);
      this.fills = (a.fills || []).filter(b => b >= 0 && b < total); // bars of the recording that contain a drum fill
    }
    setAudioGain(g) { this._aLevel = g; if (this._aGain && !this._fading) this._aGain.gain.value = g; }
    /**
     * Put an effect chain on one stem (spec = {enabled, intensity, chain:[{type,…}]}, or null to clear).
     * Rebuilds the nodes only when the chain's shape changes; otherwise just moves parameters. Bypass = the
     * stem's fxIn wired straight to its fader, with the chain disconnected so it costs nothing.
     */
    setStemFX(stem, spec) {
      const a = this.audio; if (!a || !a.fxIn[stem] || !global.StageDrums.FX) return;
      const FX = global.StageDrums.FX, inp = a.fxIn[stem], fader = a.gains[stem];
      const cur = a.fx[stem];
      if (!FX.active(spec)) {
        if (cur) { cur.dispose(); delete a.fx[stem]; }
        try { inp.disconnect(); } catch (e) {} inp.connect(fader); return;
      }
      if (cur && cur.shape === FX.shapeOf(spec)) { cur.update(spec); return; }
      if (cur) cur.dispose();
      const chain = FX.build(this.ctx, spec);
      try { inp.disconnect(); } catch (e) {}
      inp.connect(chain.input); chain.output.connect(fader);
      a.fx[stem] = chain;
    }
    /** Level of one stem (0 = off). Takes effect immediately, mid-song. */
    setStemGain(name, v, when) { const g = this.audio && this.audio.gains[name]; if (g) g.gain.setTargetAtTime(Math.max(0, v), Math.max(when || 0, this.ctx.currentTime), 0.02); }
    /** Apply the stem levels for a bar (per-section mixes come from `stemMixFor`), ramping at time `when`. */
    applyStemMix(bar, when) {
      if (!this.audio || !this.stemMixFor) return;
      const mix = this.stemMixFor(bar) || {};
      for (const k of Object.keys(this.audio.gains)) if (mix[k] != null) this.setStemGain(k, mix[k], when);
    }
    /**
     * The effect the song wants on the *singer* through this section — not on the recording, on the
     * live mic. Rides on the same bar line as the stem mix, so a verse that wants a telephone filter
     * and a chorus that wants it gone are one chart, not two pedal presses.
     */
    applyVoxFx(bar, when) {
      if (!this.voxFxFor || !this.onVoxFx) return;
      const spec = this.voxFxFor(bar);
      const key = spec ? JSON.stringify(spec) : '';
      if (key === this._voxKey) return;          // nothing changed at this boundary; leave the mic alone
      this._voxKey = key;
      this.onVoxFx(spec || null, when);
    }
    /** Shift every bar time by `sec` (nudge the chart against the recording). */
    nudgeAudio(sec) { if (this.audio) this.audio.barTimes = this.audio.barTimes.map(t => t + sec); }
    /** Duration of bar `b` in seconds (audio mode uses the recording's real bar lengths). */
    barSec(b) {
      if (this.audio) { const bt = this.audio.barTimes; b = Math.max(0, Math.min(bt.length - 2, b)); return Math.max(0.2, bt[b + 1] - bt[b]); }
      return this.secPerBar();
    }
    /**
     * How long to count for. A count-in is a tempo reference — four clicks that tell the room what is
     * coming — so it has to be a bar of the *song*, not a bar of the grid. Bar 1 is the single least
     * reliable measurement in a recording: it is where the beat tracker has the least to go on, and on
     * Fake Plastic Trees it came out at 1.23s against a 3.26s song. Counting that bar gives four quick
     * clicks and then an apparent wait for the band. The median of the bars around where we are
     * starting is the tempo a person would count, and it survives one bad bar.
     */
    countBar(from = 0) {
      if (!this.audio) return this.secPerBar();
      const bt = this.audio.barTimes, n = bt.length - 1;
      const a = Math.max(0, Math.min(n - 1, from)), b = Math.min(n, a + 8);
      const lens = [];
      for (let i = a; i < b; i++) lens.push(bt[i + 1] - bt[i]);
      if (!lens.length) return this.barSec(from);
      lens.sort((x, y) => x - y);
      return Math.max(0.2, lens[lens.length >> 1]);
    }
    /**
     * Where a counted-in start actually begins. The count ends and the song should sound on the very next
     * beat — but bar 1 of the grid is measured from the drums, and on some records the band doesn't come
     * in on it: Jolene, Cowpoke and Holding Out for a Hero all sit a full beat of silence after their bar
     * line, so a count went "1, 2, 3, 4, (nothing), song". Here the silent beats are skipped in whole beats
     * of the grid, so the record's own pulse still lines up with the count. An entry on an off-beat (the
     * "and" of 1) is left where it is: that half beat is the music, not silence.
     * Returns {bar, beats, shift}: start the chart at `bar`, with `beats` (= `shift` seconds) of it
     * already gone when the count ends. Only from the top of the song.
     */
    countLead(from = 0) {
      const none = { bar: from, beats: 0, shift: 0 };
      const top = this._top();
      if (!this.audio || from !== top || !this.tl) return none;
      const bt = this.audio.barTimes, nb = this.tl.sig.beats, start = this.audio.songStart || 0;
      const beat = this.barSec(top) / nb, d = (start - bt[top]) / beat;
      if (!(d > 0.7)) return none;
      const r = Math.round(d), k = Math.abs(d - r) <= 0.3 ? r : Math.floor(d);
      const bar = top + Math.min(Math.floor(k / nb), Math.max(0, this.tl.total - 1 - top)), beats = k - (bar - top) * nb;
      if (this._cut && this._cut[bar]) return none;
      if (beats < 0 || beats >= nb) return none;
      return { bar, beats, shift: beats * this.barSec(bar) / nb };
    }
    /**
     * Where the pickup in front of bar `top` starts in the recording, or null if there is none worth playing.
     * Only the stems you can hear count (the parts the band plays live are muted and shouldn't start the
     * song), and only real sound: within 20 dB of how loud the song is once it's going, held for 20 ms —
     * not the -40 dB tape hiss `songStart` notices. Across the library the grids put beat 1 where the kick
     * lands hardest, so what sits up to `maxBeats` in front of it is a pickup, not a misplaced bar line.
     * Longer than that is an uncharted intro, which the count still skips.
     */
    pickup(top, maxBeats = 2.25) {
      const a = this.audio; if (!a || !this.tl) return null;
      const bt0 = a.barTimes[top], beat = this.barSec(top) / this.tl.sig.beats;
      const lo = Math.max(this._startSec || 0, bt0 - maxBeats * beat, 0);
      if (!(bt0 - lo > 0.08)) return null;
      const bufs = [];
      for (const k of Object.keys(a.stems)) { const g = a.gains && a.gains[k]; if (g && g.gain.value < 0.001) continue; for (const b of a.stems[k]) if (b) bufs.push(b); }
      if (!bufs.length) return null;
      const sr = bufs[0].sampleRate, win = Math.round(sr * 0.005), i0 = Math.round(lo * sr), i1 = Math.round((bt0 + 2 * this.barSec(top)) * sr);
      const chans = bufs.map(b => b.getChannelData(0)), end = Math.min(i1, ...bufs.map(b => b.length));
      const n = Math.floor((end - i0) / win); if (n < 8) return null;
      const e = new Float32Array(n);
      for (let w = 0; w < n; w++) { let acc = 0; for (let i = i0 + w * win, j = i + win; i < j; i += 2) { let x = 0; for (const c of chans) x += c[i]; acc += x * x; } e[w] = acc; }
      const tail = Array.from(e.subarray(Math.floor((bt0 - lo) * sr / win))).sort((x, y) => x - y);
      const ref = tail[Math.floor(tail.length * 0.99)] || 0, thr = ref * 0.01;   // -20 dB in power
      // the song has to be going at bar 1 (louder than -40 dBFS); on a record that's still near-silent there,
      // whatever is "20 dB down" is tape noise
      if (!(ref / (win / 2) > 1e-4)) return null;
      for (let w = 0; w < n - 4; w++) {
        const t = lo + w * win / sr; if (t > bt0 - 0.08) return null;
        if (e[w] > thr && e[w + 1] > thr && e[w + 2] > thr && e[w + 3] > thr) {
          // already sounding where the window opens: that's a longer intro running through, not a pickup
          if (w === 0 && lo > Math.max(0, this._startSec || 0) + 0.001) return null;
          return Math.max(lo, t - 0.02);
        }
      }
      return null;
    }
    setBpm(bpm) {
      bpm = Math.min(240, Math.max(40, bpm));
      if (this.audio) { this.bpm = bpm; return; } // tempo is the recording's in audio mode
      if (this.playing) {
        // re-anchor at current position so position stays continuous
        const pos = this.position();
        this.bpm = bpm;
        this._anchor = { bar: pos, ctxTime: this.ctx.currentTime, bpm };
        this._nextStepTime = this.ctx.currentTime; this._bar = Math.floor(pos); this._step = Math.round((pos - this._bar) * this.tl.sig.steps) % this.tl.sig.steps;
        this._emitAnchor();
      } else this.bpm = bpm;
    }
    secPerStep() { return 60 / this.bpm / this.tl.sig.stepsPerBeat; }
    secPerBar() { return this.secPerStep() * this.tl.sig.steps; }

    /** Fractional bar position (may be negative during count-in). */
    /**
     * Where the music is *at the speakers*, as a fractional bar.
     *
     * ctx.currentTime is the scheduling clock: it is already counting the audio the hardware has
     * been handed but has not played yet. Over an interface or a Bluetooth pair that buffer is
     * tens to hundreds of milliseconds deep, so a chart driven straight off currentTime runs ahead
     * of what the room hears, and the recording sounds late. `latency` pulls the reported position
     * back by the output delay (plus the player's own trim for a PA), so the highlight, the iPad
     * and the sound in the room are the same moment.
     */
    position(ctxTime) {
      if (!this.playing || !this._anchor) return this._pausedPos || 0;
      const t = (ctxTime ?? this.ctx.currentTime) - (this.latency || 0);
      const a = this._anchor;
      const barSec = a.barSec || this.secPerBar();
      if (this._countEnd && t < this._countEnd) return Math.max(-1, (t - this._countEnd) / (this._countDur || barSec)); // count-in progress (-1..0)
      if (a.countIn && t < a.ctxTime) return (t - a.ctxTime) / barSec; // negative: count-in progress (-1..0)
      if (this.audio && this._aSegs && this._aSegs.length) {
        // map ctx time → recording time (via the playing segment) → fractional bar (via barTimes)
        let seg = this._aSegs[0]; for (const s of this._aSegs) if (s.ctx <= t) seg = s;
        if (t < seg.ctx) return this._anchor.countIn ? Math.max(-1, (t - seg.ctx) / barSec)
                                                     : this._barAt(seg.offset);   // sound not out yet
        return Math.min(this.tl.total, this._barAt(seg.offset + (t - seg.ctx)));
      }
      let pos = a.bar + (t - a.ctxTime) / barSec;
      if (this.tl && pos >= this.tl.total) pos = this.tl.total;
      return pos;
    }
    /** Fractional bar at a time in the recording (audio mode). */
    _barAt(sec) {
      const bt = this.audio.barTimes;
      if (sec <= bt[0]) return this._top();       // in the lead-in: the chart waits on the first bar
      let lo = 0, hi = bt.length - 2;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (bt[m] <= sec) lo = m; else hi = m - 1; }
      // a cut bar is never "where we are": in a trimmed lead-in, or the few ms of crossfade at a seam,
      // the chart waits on the next bar that plays
      if (this._cut && this._cut[lo]) return Math.min(this.tl ? this.tl.total : lo, this._keptFrom(lo));
      return lo + Math.min(0.9999, (sec - bt[lo]) / Math.max(0.2, bt[lo + 1] - bt[lo]));
    }
    /**
     * Start (or re-start at a seek) the recording at ctx time `when`, from `offset` seconds into it.
     * `keys` limits it to some stems — that's how a fill is spliced in: the drums jump to a bar the drummer
     * filled while the rest of the band carries on. Every start/stop is crossfaded so seams don't click.
     */
    _aStart(when, offset, keys, xf) {
      const all = !keys;
      if (all && this._fading) { const g = this._aGain.gain; g.cancelScheduledValues(when); g.setValueAtTime(g.value, when); g.linearRampToValueAtTime(this._aLevel, when + 0.05); this._fading = false; }
      keys = keys || Object.keys(this.audio.stems);
      this._aSrc = this._aSrc || {};
      const fade = xf || 0.012;
      // A seam (a cut made in the waveform editor) is a true crossfade centred on the bar line: the new
      // side starts `fade` early from `fade` before its bar line, so both sides are at half level on the line.
      const pre = xf ? Math.min(fade, Math.max(0, when - this.ctx.currentTime), offset) : 0;
      for (const k of keys) {
        for (const old of (this._aSrc[k] || [])) { try { old.g.gain.setValueAtTime(old.g.gain.value, Math.max(when - fade, this.ctx.currentTime)); old.g.gain.linearRampToValueAtTime(0, when + fade); old.src.stop(when + fade + 0.01); } catch (e) {} }
        const started = [];
        for (const buffer of this.audio.stems[k]) {
          if (!buffer || offset >= buffer.duration - 0.01) continue;
          const src = this.ctx.createBufferSource(); src.buffer = buffer;
          const g = this.ctx.createGain();
          g.gain.setValueAtTime(0, Math.max(when - fade, 0)); g.gain.linearRampToValueAtTime(1, when + fade);
          src.connect(g); g.connect(this.audio.fxIn[k]);
          src.start(Math.max(when - pre, this.ctx.currentTime), Math.max(0, offset - pre));
          started.push({ src, g });
        }
        this._aSrc[k] = started;
      }
      // Record when the sound *actually* starts, not when we asked for it. If the schedule time has
      // already gone by — a resume, a stall, a slow first decode — the source starts now, and a
      // segment claiming the earlier time would leave the chart permanently ahead of the recording.
      if (all) { this._aSegs.push({ ctx: Math.max(when, this.ctx.currentTime), offset }); if (this._aSegs.length > 4) this._aSegs.shift(); }
    }
    _aStop() {
      for (const k of Object.keys(this._aSrc || {})) for (const o of (this._aSrc[k] || [])) { try { o.src.stop(); } catch (e) {} }
      this._aSrc = null; this._aSegs = [];
    }
    /** Stems that carry the kit — a fill splice moves these and leaves the band alone. */
    _drumKeys() {
      const ks = Object.keys(this.audio.stems).filter(k => /^(drums|kick|snare|toms|hats|cymbals|perc)$/.test(k));
      return ks.length && ks.length < Object.keys(this.audio.stems).length ? ks : null;
    }
    /** True when the pass ends at `bar` and the transport will loop or jump instead of carrying straight on. */
    _willTurnAround(bar) {
      const tl = this.tl, sec = tl.sections[tl.bars[bar].section];
      if (bar !== this._secEnd(sec) - 1) return false;
      return this.hold || this.extra > 0 || !!this.queued;
    }
    /** Integer bar the transport is in (or about to enter during count-in / when stopped). */
    currentBar() {
      if (!this.playing) return this._pausedPos || 0;
      const p = this.position();
      return p < 0 ? (this._countFrom ?? this._anchor.bar) : Math.min(this.tl.total - 1, Math.floor(p));
    }
    sectionOf(bar) { const b = this.tl.bars[Math.max(0, Math.min(this.tl.total - 1, bar))]; return b ? b.section : 0; }
    /** Which section will play after the given one, given hold/extra/queued. */
    predictNext(sectionIdx) {
      if (this.hold || this.extra > 0) return sectionIdx;
      if (this.queued) return this.queued.section;
      return sectionIdx + 1 < this.tl.sections.length ? sectionIdx + 1 : -1;
    }
    setHold(on) { this.hold = !!on; this._liveChanged(); }
    addExtra(n = 1) { this.extra = Math.max(0, this.extra + n); this._liveChanged(); }
    /** Queue a section: plays when the current section ends (or at the next bar if now=true). */
    queueSection(section, now = false) {
      if (section < 0 || section >= this.tl.sections.length) return;
      if (!this.playing) { this._pausedPos = Math.min(this.tl.total - 1, this._secFirst(this.tl.sections[section])); if (this.onBar) this.onBar(this._pausedPos); return; }
      this.queued = { section, now: !!now }; if (now) { this.hold = false; this.extra = 0; }
      this._liveChanged();
    }
    clearQueue() { this.queued = null; this._liveChanged(); }
    /** "Go": if something is queued make it happen at the next bar; otherwise go to the natural next section at the next bar. */
    goNow() {
      if (!this.playing) return;
      const cur = this.sectionOf(this.currentBar());
      const target = this.queued ? this.queued.section : Math.min(this.tl.sections.length - 1, cur + 1);
      this.hold = false; this.extra = 0; this.queued = { section: target, now: true };
      this._liveChanged();
    }
    _liveChanged() { if (this.onLive) this.onLive(this); this._emitAnchor(); }
    /** Called when the scheduler leaves bar `prev` and has tentatively advanced to this._bar. Returns true if it moved non-linearly. */
    _resolveBoundary(prev) {
      const tl = this.tl; const sec = tl.sections[tl.bars[prev].section];
      this._seam = false;
      if (this.queued && this.queued.now) {
        this._bar = this._secFirst(tl.sections[this.queued.section]); this.queued = null; this._fire(() => this._liveChanged(), null, this._nextStepTime); return true;
      }
      // Cut bars (waveform editor) are never played: a section "ends" after its last bar that plays,
      // so Hold and +1 loop what is left of it, and running on skips straight across the cut.
      const next = this._keptFrom(this._bar);
      if (next >= this._secEnd(sec)) {
        if (this.hold) { this._bar = this._secFirst(sec); return true; }
        if (this.extra > 0) { this.extra--; this._bar = this._secFirst(sec); this._fire(() => this._liveChanged(), null, this._nextStepTime); return true; }
        if (this.queued) { this._bar = this._secFirst(tl.sections[this.queued.section]); this.queued = null; this._fire(() => this._liveChanged(), null, this._nextStepTime); return true; }
      }
      if (next !== this._bar) { this._bar = next; this._seam = true; return true; }
      return false;
    }
    /**
     * Waveform-editor edit, already mapped to bars: `cut[b]` = 1 for bars that don't play, `startSec` = where
     * the recording may begin (a trimmed start; seconds of transport time, i.e. after a tempo change).
     */
    setEdit(e) {
      const cut = e && e.cut && Array.prototype.some.call(e.cut, x => x) ? Uint8Array.from(e.cut) : null;
      this._cut = cut; this._startSec = Math.max(0, +(e && e.startSec) || 0);
      if (this.audio) this.audio.songStart = songStart(this.audio.stems, this._startSec);
      if (!this.playing && this.tl && cut && cut[this._pausedPos | 0]) this._pausedPos = Math.min(this.tl.total - 1, this._keptFrom(this._pausedPos | 0));
    }
    /** First bar at or after `b` that plays (tl.total if none). */
    _keptFrom(b) { const c = this._cut, n = this.tl ? this.tl.total : b; if (!c) return b; while (b < n && c[b]) b++; return b; }
    /** The song's first bar that plays. */
    _top() { return this._cut ? this._keptFrom(0) : 0; }
    /** First bar of a section that plays (the next section's, if all of it is cut). */
    _secFirst(sec) { return this._keptFrom(sec.start); }
    /** One past the last bar of a section that plays (sec.start if none does). */
    _secEnd(sec) { const c = this._cut; if (!c) return sec.end; let e = sec.end; while (e > sec.start && c[e - 1]) e--; return e; }
    /** Seconds of recording still to play from the start of bar `b`, cut bars left out. */
    _remain(b) { let s = 0; for (let i = b; i < this.tl.total; i++) if (!(this._cut && this._cut[i])) s += this.barSec(i); return s; }

    start(fromBar = 0) {
      if (!this.tl || !this.tl.total) return;
      // Resuming is asynchronous, and the clock does not move while suspended. Scheduling against a
      // frozen currentTime and then waiting a few hundred milliseconds for the hardware to come up
      // is how the recording ends up behind the chart for the whole song. Wait for it, then start.
      if (this.ctx.state !== 'running') {
        if (this._resuming) return;
        this._resuming = true;
        Promise.resolve(this.ctx.resume()).catch(() => {}).then(() => { this._resuming = false; this.start(fromBar); if (this.onStart) this.onStart(); });
        return;
      }
      this.stop(true);
      this.playing = true;
      // A little ahead of the clock so the first sound is scheduled, not late — but only a little: every
      // millisecond here is a millisecond between pressing play and hearing anything.
      const now = this.ctx.currentTime + 0.02;
      // counted in from the top: skip whole beats of silence between bar 1 and where the band comes in
      fromBar = this._keptFrom(Math.max(0, fromBar | 0));
      if (fromBar >= this.tl.total) fromBar = this._top();
      if (fromBar >= this.tl.total) { this.playing = false; return; }
      const top = this._top(), atTop = fromBar === top, startSec = this._startSec || 0;
      const lead = this.countIn && this.audio ? this.countLead(fromBar) : { bar: fromBar, beats: 0, shift: 0 };
      fromBar = lead.bar; this._lead = lead;
      // Counted in from the top of a song whose music starts a little before bar 1 (a pickup, or a first
      // chord the grid placed late): the count ends where the sound starts, and bar 1 follows as on the
      // record. Dalton plays the count's "1 2 3 4" and expects the song on the next beat — music under the
      // last click (the 0.63 rule) read as the song starting early (Maybe I'm Amazed, Lord Is It Mine).
      // The wait after the count is whole beats of the count's pulse, so the band still lands on a beat:
      // a lead-in within 0.3 of a whole number of beats is that many (a note leaning ahead of the beat sounds
      // just before it, after the last click), anything else rounds up (Need Your Love So Bad's three
      // guitar notes on 3&, 4, 4& follow a count that ends on beat 3).
      let gap = 0, puFrom = null;
      if (this.countIn && this.audio && atTop && !lead.beats) {
        const pu = this.pickup(top);
        if (pu != null) {
          puFrom = pu;
          const cb = this.countBar(fromBar) / this.tl.sig.beats, k = Math.max(0, this.audio.barTimes[top] - pu) / cb, r = Math.round(k);
          gap = (Math.abs(k - r) <= 0.3 ? r : Math.ceil(k)) * cb;
        }
      }
      this._puGap = gap; this._puFrom = puFrom;
      this._bar = this.countIn ? -1 : fromBar; this._step = 0;
      this._nextStepTime = now;
      this._countFrom = fromBar; this._barHits = null; this.queued = null;
      const firstBar = this.countIn ? this.countBar(fromBar) : this.barSec(fromBar);
      this._countDur = this.countIn ? firstBar : 0; this._countEnd = this.countIn ? now + firstBar : 0;
      // Whatever is on the tape before the drummer's first hit — a pickup, a held chord, a count-off —
      // is part of the song, and the bar grid is measured from the hit. Played from the top, that lead-in
      // has to go somewhere: with no count-in the grid waits for it, and with a count-in it plays under
      // the clicks, so either way bar 1 lands on the downbeat instead of a beat ahead of it.
      // Played from the top without a count, the recording starts where its sound starts: many files open
      // with a second or two of nothing, and pressing play into silence feels like the app lagging.
      // And when the band doesn't come in until after bar 1's line (Jolene: half a second in), play starts
      // where the band does — the chart is already that far into bar 1 when the sound arrives.
      // A trimmed start (waveform editor) moves "the top": bar `top` and the recording from `startSec`.
      // Whatever sits between the flag and that bar line is the lead-in, under exactly the rules above.
      const bt0 = this.audio ? (this.audio.barTimes[top] || 0) : 0, ss = this.audio ? (this.audio.songStart || 0) : 0;
      const fs = (top === 0 && !startSec) ? (this.audio && this.audio.firstSound || 0) : startSec + 0.02;
      const skip = (this.audio && atTop && !this.countIn)
        ? (ss > bt0 + 0.05 ? ss - 0.02 : Math.max(startSec ? Math.max(0, startSec - 0.005) : 0, Math.min(fs - 0.02, bt0 - 0.02))) : 0;
      const leadIn = (this.audio && atTop) ? Math.max(0, bt0 - skip) : 0;
      const into = (this.audio && atTop && !this.countIn) ? Math.max(0, skip - bt0) : 0;   // seconds of bar 1 already gone
      this._skipUntil = this.countIn ? this._countEnd : (into ? now : 0);
      this._anchor = { bar: fromBar, ctxTime: this.countIn ? now + firstBar - lead.shift + gap : now + leadIn - into, bpm: this.bpm, countIn: this.countIn, barSec: firstBar,
        countShift: lead.beats - (gap ? gap / (firstBar / this.tl.sig.beats) : 0) };   // negative: bar 1 comes that many beats after the count
      if (this.audio) {
        this._aSegs = []; this._aSrc = null; this._aNextBarCtx = now + (this.countIn ? 0 : leadIn - into); this._aPrev = null; this._aSec = null; this._aFill = false; this._fading = false;
        // Starting at the top means starting the recording at the top. The bar grid is measured from
        // the drums, so bar 1 is wherever the drummer first hits — not where the music begins. Seeking
        // to it threw away whatever came before: a pickup, a held chord, a count-off. Every song in
        // the library was losing between half a bar and two bars off the front. From bar 0 we play the
        // file from its beginning and let the chart sit on bar 1 until the downbeat arrives.
        if (!this.countIn) this._aStart(now, atTop ? skip : this.audio.barTimes[fromBar]);
        this._emitAnchor();
        this._timer = setInterval(() => this._scheduleAudio(), this.tick);
        this._scheduleAudio();
        return;
      }
      this._emitAnchor();
      if (this.midi) this.midi.start(this.countIn ? now + this.secPerBar() : now);
      this._timer = setInterval(() => this._schedule(), this.tick);
      this._schedule();
    }
    stop(silent) {
      if (this.midi && this.playing) this.midi.stop();
      if (this.band) this.band.stopAll();
      this._pausedPos = this.playing ? Math.max(0, Math.floor(this.position())) : (this._pausedPos || 0);
      if (this.audio) { this._aStop(); if (this._fading) { const g = this._aGain.gain; g.cancelScheduledValues(0); g.value = this._aLevel; this._fading = false; } }
      this.playing = false; this._follow = false; this._voxKey = undefined; this._countEnd = 0; this._skipUntil = 0;
      if (this._timer) clearInterval(this._timer); this._timer = null;
      if (!silent && this.onStop) this.onStop();
      if (!silent) this._emitAnchor();
    }
    toggle() { this.playing ? this.stop() : this.start(this._pausedPos || 0); }
    jumpTo(bar) { if (this.playing) this.start(bar); else { this._pausedPos = bar; if (this.onBar) this.onBar(bar); } }

    /** Follower mode: align this transport to a host anchor expressed in local ctx time. */
    syncTo(state, anchorCtxTime) {
      if (!this.tl) return;
      this.hold = !!state.hold; this.extra = state.extra || 0; this.queued = state.queued || null;
      if (this.onLive) this.onLive(this);
      this.bpm = state.bpm || this.bpm;
      if (!state.playing) {
        if (this.playing) { this.playing = false; clearInterval(this._timer); this._timer = null; }
        this._follow = false;
        this._pausedPos = state.pausedPos || 0;
        if (this.onBar) this.onBar(this._pausedPos);
        return;
      }
      const sig = this.tl.sig;
      const now = this.ctx.currentTime;
      const stepSec = this.secPerStep();
      const countIn = !!state.countIn && anchorCtxTime > now;
      const prevAnchor = this._anchor;
      this._anchor = { bar: state.anchorBar, ctxTime: anchorCtxTime, bpm: this.bpm, countIn: !!state.countIn, barSec: state.barSec };
      this._countFrom = state.anchorBar;
      if (state.audio) { // host plays a recording: follow its per-bar anchors (variable bar lengths, jumps at bar lines)
        const barSec = state.barSec || this.secPerBar(), beatSec = barSec / sig.beats;
        this._fAnch = (this._fAnch || []).filter(a => a.ctx > now && !(a.bar === state.anchorBar && Math.abs(a.ctx - anchorCtxTime) < 0.02));
        if (this._follow && this.playing && this._timer && anchorCtxTime > now - beatSec / 2) {
          // already running: the host announces each bar (and every jump) ahead of time — queue it, the loop re-seats on it
          this._fAnch.push({ bar: state.anchorBar, ctx: anchorCtxTime, barSec }); this._fAnch.sort((a, b) => a.ctx - b.ctx);
          if (anchorCtxTime > now) this._anchor = prevAnchor; // position() keeps reading from the bar we are actually in
          return;
        }
        // a count that skips silent beats (countShift) ends that many beats after the chart's bar line
        // negative: the music starts before bar 1, so the count ends on the sound and bar 1 comes that many beats later
        const shift = countIn ? Math.max(-sig.beats, state.countShift || 0) : 0; this._fShift = shift;
        const start = countIn ? anchorCtxTime + shift * beatSec - barSec : anchorCtxTime;
        this._countEnd = countIn ? start + barSec : 0; this._countDur = barSec;
        let beatsAhead = Math.max(0, Math.ceil((now - start) / beatSec));
        this._fNext = start + beatsAhead * beatSec; this._fBarSec = barSec;
        this._fEnter = false;
        if (countIn) { if (beatsAhead < sig.beats) { this._fBar = -1; this._fBeat = beatsAhead; } else { this._fBar = state.anchorBar; this._fBeat = Math.max(0, beatsAhead - sig.beats + shift); } }
        else { this._fBar = state.anchorBar + Math.floor(beatsAhead / sig.beats); this._fBeat = beatsAhead % sig.beats; }
        if (!this._follow || !this._timer) { if (this._timer) clearInterval(this._timer); this._timer = setInterval(() => this._scheduleFollow(), this.tick); }
        this._follow = true; this.playing = true;
        return;
      }
      if (this._follow) { this._follow = false; if (this._timer) { clearInterval(this._timer); this._timer = null; } }
      this._countEnd = 0;
      let bar, step;
      if (countIn) {
        const startCtx = anchorCtxTime - this.secPerBar();
        let stepsAhead = Math.max(0, Math.ceil((now - startCtx) / stepSec));
        this._nextStepTime = startCtx + stepsAhead * stepSec;
        bar = -1; step = stepsAhead % sig.steps;
        if (stepsAhead >= sig.steps) { bar = state.anchorBar; step = stepsAhead - sig.steps; }
      } else {
        let stepsAhead = Math.max(0, Math.ceil((now - anchorCtxTime) / stepSec));
        this._nextStepTime = anchorCtxTime + stepsAhead * stepSec;
        bar = state.anchorBar + Math.floor(stepsAhead / sig.steps); step = stepsAhead % sig.steps;
      }
      if (bar >= 0) bar = Math.min(this.tl.total, bar);
      this._bar = bar; this._step = step; this._barHits = null;
      if (!this.playing) {
        this.playing = true;
        this._timer = setInterval(() => this._schedule(), this.tick);
      }
    }

    _emitAnchor() {
      if (this.onAnchor) this.onAnchor({
        playing: this.playing, bpm: this.bpm, hold: this.hold, extra: this.extra, queued: this.queued,
        anchorBar: this._anchor ? this._anchor.bar : (this._pausedPos || 0),
        // Send the moment the bar is *heard*, not the moment it was handed to the hardware. The iPad
        // makes no sound of its own, so it cannot know the computer's output delay; putting it into
        // the anchor means every follower lines up with the room without knowing anything about it.
        anchorCtxTime: (this._anchor ? this._anchor.ctxTime : this.ctx.currentTime) + (this.latency || 0),
        countIn: !!(this._anchor && this._anchor.countIn),
        countShift: this._anchor && this._anchor.countIn ? (this._anchor.countShift || 0) : 0,
        barSec: this._anchor && this._anchor.barSec ? this._anchor.barSec : undefined,
        audio: !!this.audio || undefined,
        pausedPos: this._pausedPos || 0,
      });
    }

    /** Audio-mode scheduler: the recording is the clock; we fire bar/beat events, count-in clicks and seeks ahead of time. */
    _scheduleAudio() {
      const tl = this.tl, sig = tl.sig, bt = this.audio.barTimes;
      // schedule a little further ahead than followers do, so our per-bar anchors reach them before they place that bar
      while (this._aNextBarCtx < this.ctx.currentTime + this.lookahead + 0.1) {
        const t = this._aNextBarCtx;
        if (this._bar < 0) { // count-in: one bar of clicks at the song's tempo where we are starting
          const dur = this.countBar(this._countFrom), beat = dur / sig.beats;
          for (let b = 0; b < sig.beats; b++) {
            if (this.audible) this.kit.sticks(t + b * beat, b === 0);
            this.kit.click(t + b * beat, b === 0);
            this._fire(this.onBeat, b, t + b * beat, -1);
          }
          this._fire(this.onBar, -1, t);
          const lead = this._lead || { beats: 0, shift: 0 };
          this._countEnd = this._skipUntil = t + dur; this._countDur = dur;
          const gap = this._puGap || 0;
          this._bar = this._countFrom; this._aNextBarCtx = t + dur - lead.shift + gap;
          // A count-in *is* the pickup: you count the band in and the band comes in. So the count ends
          // and the song starts, and whatever sits on the tape in front of bar 1 does not sound under
          // the clicks. Treating that material as a pickup worth playing was wrong — across this
          // library it is a beat and a half on the median song and three beats on plenty of them,
          // which is not a pickup, it is the tracker's idea of where bar 1 begins. Only the downbeat's
          // own attack is taken early, so the first note is not clipped off its own front.
          // When silent beats are being skipped (countLead), the beat the band comes in on is what lands
          // on the count's downbeat; a note that leans in just ahead of it still gets its front.
          const down = (bt[this._countFrom] || 0) + lead.shift;
          let from = Math.max(0, down - Math.min(down, 0.06));
          if (this._countFrom === this._top() && this._startSec) from = Math.max(from, Math.min(down, this._startSec));
          if (lead.beats && this.audio.songStart > 0) from = Math.max(0, Math.min(from, this.audio.songStart - 0.02));
          // A real pickup (up to a couple of beats of music in front of a bar 1 that is right) plays under the
          // end of the count, so the count lands on the song's "1" instead of cutting its first notes off.
          else if (this._puFrom != null) from = Math.min(from, this._puFrom);   // the lead-in plays from its first sound
          this._aStart(t + dur + gap - (down - from), from);
          continue;
        }
        // a bar line is about to pass (within lookahead): decide NOW what starts there, so Hold / +1 / Go / queue
        // pressed anywhere in the previous bar still land on this bar line
        if (this._aPrev != null) {
          this._nextStepTime = t;
          const jumped = this._resolveBoundary(this._aPrev);
          if (this._bar < tl.total && (jumped || this._bar !== this._aPrev + 1)) this._aStart(Math.max(t, this.ctx.currentTime), bt[this._bar], null, this._seam ? this.seamFade : 0);
          this._aPrev = null;
        }
        if (this._bar >= tl.total) { for (const k of Object.keys(this._aSrc || {})) for (const o of (this._aSrc[k] || [])) { try { o.src.stop(t + 0.05); } catch (e) {} } this._fire(() => this.stop(), null, t); return; }
        const dur = this.barSec(this._bar), beat = dur / sig.beats;
        // per-song fade-out: once the end of the recording is within `fadeOut` seconds and nothing will loop or jump,
        // ramp the backing level down so a studio fade doesn't end in a hard cut
        if (this.fadeOut > 0) {
          const left = this._cut ? this._remain(this._bar) : bt[tl.total] - bt[this._bar], startsFade = left <= this.fadeOut + 0.01;
          if (startsFade && !this._willTurnAround(this._bar) && !this._fading) {
            const g = this._aGain.gain; g.cancelScheduledValues(t); g.setValueAtTime(this._aLevel, t); g.linearRampToValueAtTime(0.0005, t + left);
            this._fading = true;
          }
        }
        // per-section stem mix: ramp at the bar line whenever the section changes (and on the first bar / after a jump)
        const secNow = tl.bars[this._bar].section;
        if (secNow !== this._aSec) { this.applyStemMix(this._bar, t); this.applyVoxFx(this._bar, t); this._aSec = secNow; }
        // the beats of a skipped lead (countLead) pass under the count: they're not played or shown twice
        const ce = this._skipUntil || 0;
        this._fire(this.onBar, this._bar, Math.max(t, ce));
        for (let b = 0; b < sig.beats; b++) { const tb = t + b * beat; if (tb < ce - 0.005) continue; this.kit.click(tb, b === 0); this._fire(this.onBeat, b, tb, this._bar); }
        // Fills: when this bar is the last of a pass that will loop, borrow a bar the drummer actually filled
        // (from this same recording) for the kit stems only — the band keeps playing this bar as written.
        const dk = this.fills && this.fills.length ? this._drumKeys() : null;
        if (dk) {
          if (this._willTurnAround(this._bar) && !this.fills.includes(this._bar)) {
            const f = this.fills[(this._fillN = (this._fillN || 0) + 1) % this.fills.length];
            this._aStart(t, bt[f], dk); this._aFill = true;
          } else if (this._aFill) { this._aStart(t, bt[this._bar], dk); this._aFill = false; }
        }
        this._anchor = { bar: this._bar, ctxTime: t, bpm: this.bpm, barSec: dur };
        this._emitAnchor(); // every bar: real recordings drift in tempo, so followers re-anchor often
        this._aPrev = this._bar; this._bar++;
        this._aNextBarCtx = t + dur;
      }
    }
    /** Follower in audio mode: no drums here (the host plays the recording); just track bars/beats from the anchor. */
    _scheduleFollow() {
      const now = this.ctx.currentTime, sig = this.tl.sig;
      while (this._fNext < now + 0.05) { // short lookahead: give the host's anchors time to arrive first
        let t = this._fNext, bar = this._fBar, beat = this._fBeat;
        const beatSec = (this._fBarSec || this.secPerBar()) / sig.beats;
        // a host anchor due around this beat re-seats us (exact bar line, new bar length, or a jump to another section)
        const pa = this._fAnch && this._fAnch[0];
        if (pa && pa.ctx <= t + beatSec / 2) {
          this._fAnch.shift();
          if (pa.ctx < t - beatSec / 2) continue; // stale duplicate
          if (pa.ctx < (this._countEnd || 0) - 0.01) continue; // a bar line under the count (silent beats skipped): the count carries on
          bar = pa.bar; beat = 0; t = Math.max(pa.ctx, now); this._fBarSec = pa.barSec;
          this._anchor = { bar, ctxTime: pa.ctx, bpm: this.bpm, barSec: pa.barSec };
        }
        if (bar >= this.tl.total) { this._fire(() => this.stop(), null, t); return; }
        if (beat === 0 || this._fEnter) this._fire(this.onBar, bar, t);
        this._fEnter = false;
        this.kit.click(t, beat === 0); this._fire(this.onBeat, beat, t, bar);
        let wait = 0;   // beats between the end of the count and bar 1, when the music starts before the bar line
        beat++; if (beat >= sig.beats) { this._fEnter = bar < 0; if (bar < 0 && (this._fShift || 0) < 0) wait = -this._fShift; beat = bar < 0 ? Math.max(0, this._fShift || 0) : 0; bar = bar < 0 ? this._countFrom : bar + 1; }
        this._fBar = bar; this._fBeat = beat;
        this._fNext = t + (1 + wait) * (this._fBarSec || this.secPerBar()) / sig.beats;
      }
    }

    _schedule() {
      const tl = this.tl, sig = tl.sig;
      while (this._nextStepTime < this.ctx.currentTime + this.lookahead) {
        const t = this._nextStepTime;
        if (this._bar < 0) {
          // count-in bar: clicks on beats, always audible through master (not click bus)
          if (this._step % sig.stepsPerBeat === 0 && this.audible) this.kit.sticks(t, this._step === 0);
          if (this._step % sig.stepsPerBeat === 0) this.kit.click(t, this._step === 0);
          if (this._step === 0) this._fire(this.onBar, this._bar, t);
          if (this._step % sig.stepsPerBeat === 0) this._fire(this.onBeat, this._step / sig.stepsPerBeat, t, this._bar);
        } else {
          if (this._bar >= tl.total) { this._fire(() => this.stop(), null, t); return; }
          const bar = tl.bars[this._bar];
          if (this._step === 0) {
            this._fire(this.onBar, this._bar, t);
          }
          if (this._step % sig.stepsPerBeat === 0) {
            this._fire(this.onBeat, this._step / sig.stepsPerBeat, t, this._bar);
            this.kit.click(t, this._step === 0);
          }
          if (this._step === 0 || !this._barHits) this._barHits = global.StageDrums.barHits(bar, this._bar, tl);
          if (this.audible || this.midi) {
            const stepSec = this.secPerStep();
            for (const h of (this._barHits || [])) {
              if (h.step !== this._step) continue;
              const th = this.humanize ? t + global.StageDrums.humanOffset(h, this._step, sig, bar, stepSec) : t;
              const ch = this.humanize ? global.StageDrums.humanVel(h, this._step, sig, bar) : h.ch;
              if (this.audible) this.kit.hit(h.inst, ch, th);
              if (this.midi) this.midi.note(h.inst, ch, th);
            }
          }
          if (this.band && this.audible) this.band.step(bar, this._step, t, sig, this.song, this.song.sections[bar.section] || {}, this.bpm);
        }
        if (this.midi) { // MIDI clock: 24 pulses per quarter note
          const pulses = (24 * 4 / +sig.sig.split('/')[1]) / sig.stepsPerBeat;
          for (let c = 0; c < pulses; c++) this.midi.clock(t + c * this.secPerStep() / pulses);
        }
        // advance
        this._step++;
        this._nextStepTime += this.secPerStep();
        if (this._step >= sig.steps) {
          this._step = 0;
          if (this._bar < 0) {
            this._bar = this._countFrom;
          } else {
            const prev = this._bar; this._bar++;
            if (this._resolveBoundary(prev)) {
              this._anchor = { bar: this._bar, ctxTime: this._nextStepTime, bpm: this.bpm };
              this._emitAnchor();
            } else if (this._bar % 4 === 0) {
              // periodic re-anchor keeps followers tight
              this._anchor = { bar: this._bar, ctxTime: this._nextStepTime, bpm: this.bpm };
              this._emitAnchor();
            }
          }
        }
      }
    }
    _fire(cb, a, t, b) {
      if (!cb) return;
      const delay = Math.max(0, (t - this.ctx.currentTime) * 1000);
      setTimeout(() => cb(a, b), delay);
    }
  }

  // ---------- Feel: how a real drummer places and weights hits ----------
  const FEEL = {
    normal: { jitter: 0.004, lay: { S: 0.004, K: 0, H: -0.002, D: 0, T: 0.003, M: 0.003, F: 0.004, C: 0.002, B: -0.001 } },
    loose:  { jitter: 0.007, lay: { S: 0.009, K: 0.002, H: -0.002, D: 0.001, T: 0.005, M: 0.005, F: 0.006, C: 0.004, B: 0 } },
    push:   { jitter: 0.004, lay: { S: -0.003, K: -0.004, H: -0.004, D: -0.003, T: 0, M: 0, F: 0.001, C: -0.002, B: -0.005 } },
    tight:  { jitter: 0.0015, lay: {} },
  };
  function gauss() { let s = 0; for (let i = 0; i < 4; i++) s += Math.random(); return (s - 2) / 1.15; }
  /** Timing offset (seconds) for one hit: swing + per-instrument lay-back/push + small random jitter. */
  function humanOffset(h, step, sig, bar, stepSec) {
    const f = FEEL[bar.feel] || FEEL.normal;
    let off = (f.lay[h.inst] || 0) + gauss() * f.jitter;
    const sw = bar.swing || 0;
    if (sw > 0 && sig.stepsPerBeat === 4) {
      const inBeat = step % 4;
      if (inBeat === 2) off += sw * 0.667 * stepSec;        // off-beat 8th → toward the triplet
      else if (inBeat === 1 || inBeat === 3) off += sw * 0.33 * stepSec; // 16ths lean the same way
    }
    if (h.step === 0 && h.inst === 'K') off -= 0.001; // downbeat kick leads slightly
    return off;
  }
  /** Velocity shaping: hi-hat/ride accent on the beat, random ±, crescendo through fills. */
  function humanVel(h, step, sig, bar) {
    let v = h.ch === 'X' ? 1.0 : h.ch === 'g' ? 0.35 : h.ch === 'o' ? 0.9 : 0.82;
    if ((h.inst === 'H' || h.inst === 'D' || h.inst === 'B') && h.ch !== 'X') {
      const inBeat = step % sig.stepsPerBeat;
      v *= inBeat === 0 ? 1.0 : inBeat === 2 ? 0.78 : 0.62;
      if (step === 0) v *= 1.08;
    }
    if (bar.fill) v *= 0.75 + 0.35 * (step / sig.steps);
    v *= 1 + gauss() * 0.06;
    v = Math.max(0.15, Math.min(1.15, v));
    return v >= 1.0 ? 'X' : v < 0.45 ? 'g' : v >= 0.88 && h.ch === 'o' ? 'o' : h.ch === 'o' ? 'o' : 'x';
  }
  global.StageDrums = { DrumKit, GROOVES, FILLS, MINIFILLS, FEEL, Transport, buildTimeline, parseSig, parseBar, humanOffset, humanVel };
})(window);
