/* StageDrums — per-stem effect chains (drive, radio band, EQ, compressor, reverb) with one intensity knob.
   A chain sits between a stem's fxIn node and its fader (pre-fader). Intensity 0 = bypassed (nodes disconnected),
   so an idle chain costs nothing. Parameter moves go through setTargetAtTime so knobs don't zipper. */
(function (global) {
  'use strict';
  const SD = global.StageDrums;
  const lerp = (a, b, t) => a + (b - a) * t;
  const now = ctx => ctx.currentTime;
  const ramp = (param, v, ctx, tc = 0.02) => { try { param.setTargetAtTime(v, now(ctx), tc); } catch (e) { param.value = v; } };

  /** Normalised soft-clip curve: ((1+k)x)/(1+k|x|). 4× oversampled in the shaper to keep aliasing down. */
  function driveCurve(k, n = 4096) {
    const c = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = (i * 2) / (n - 1) - 1; c[i] = ((1 + k) * x) / (1 + k * Math.abs(x)); }
    return c;
  }
  /** Fixed make-up gain for a −12 dBFS sine. Only the fallback now: it's right at that one level and too loud below it. */
  function driveMakeup(k) {
    let inR = 0, outR = 0; const N = 512, A = 0.25;
    for (let i = 0; i < N; i++) { const x = A * Math.sin((i / N) * 2 * Math.PI); const y = ((1 + k) * x) / (1 + k * Math.abs(x)); inR += x * x; outR += y * y; }
    return Math.sqrt(inR / Math.max(outR, 1e-9));
  }
  /** Generated impulse responses — no downloads. `kind`: room (dense, short), plate (bright, smooth), hall (long, dark tail,
      slow build), spring (bouncy, metallic flutter). User IRs are loaded by SD.FX.loadIR(url). */
  const IR_KINDS = { room: 'Room', plate: 'Plate', hall: 'Hall', spring: 'Spring' };
  const irCache = {};
  function irBuffer(ctx, decay, tone = 0.5, kind = 'room') {
    const key = [ctx.sampleRate, decay.toFixed(2), tone.toFixed(2), kind].join('/');
    if (irCache[key]) return irCache[key];
    const sr = ctx.sampleRate, len = Math.max(1, Math.floor(sr * Math.min(6, Math.max(0.1, decay)))), buf = ctx.createBuffer(2, len, sr);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c); let lp = 0, lp2 = 0; const a = 0.15 + 0.8 * tone;
      for (let i = 0; i < len; i++) {
        const t = i / len; let n = Math.random() * 2 - 1;
        if (kind === 'spring') { const f = 2.6 + 0.4 * c; n = 0.6 * n + 0.6 * Math.sin(2 * Math.PI * 1800 * (i / sr) * (1 + 0.15 * Math.sin(2 * Math.PI * f * i / sr))) * (Math.random() > 0.97 ? 1 : 0.15); }
        lp += (n - lp) * a;
        let env = Math.pow(1 - t, kind === 'plate' ? 1.6 : kind === 'hall' ? 2.8 : 2.2);
        if (kind === 'hall') env *= Math.min(1, i / (sr * 0.06)) * (1 + 0.5 * Math.pow(1 - t, 8)); // slow build, dark
        if (kind === 'plate') { lp2 += (lp - lp2) * 0.3; env *= 1; }
        d[i] = (kind === 'hall' ? (lp2 += (lp - lp2) * 0.25) : kind === 'plate' ? lp : lp) * env * (i < sr * 0.003 ? 0 : 1);
      }
    }
    irCache[key] = buf; return buf;
  }
  const userIRs = {}; // name → AudioBuffer, from local/ir/*.wav
  async function loadIR(ctx, url, name) { const ab = await (await fetch(url)).arrayBuffer(); userIRs[name || url] = await ctx.decodeAudioData(ab); return userIRs[name || url]; }

  const TYPES = {
    drive: {
      label: 'Drive / fuzz', defaults: { drive: 0.5, tone: 0.5 },
      params: { drive: [0, 1, 'Drive'], tone: [0, 1, 'Tone'] },
      make(ctx) {
        // Drive changes the character, not the volume. A soft-clipper adds a lot of gain to quiet signals and
        // little to loud ones, so no fixed make-up gain can be right for a live mic whose level you don't know.
        // Instead the level matcher (punch-worklet.js) follows the loudness going in and coming out and sets the
        // make-up gain so they stay equal, moment to moment, quiet lines and loud ones alike. No look-ahead, so
        // no added latency. Without the worklet it falls back to the old fixed make-up.
        const inp = ctx.createGain();
        const shaper = ctx.createWaveShaper(); shaper.oversample = '4x';
        const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.7;
        const makeup = ctx.createGain();
        inp.connect(shaper); shaper.connect(lp); lp.connect(makeup);
        let match = null;
        if (SD.FX && SD.FX.punchOk) {
          try {
            match = new AudioWorkletNode(ctx, 'stagedrums-levelmatch', { numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [1] });
            inp.connect(match, 0, 0); lp.connect(match, 0, 1);
            makeup.gain.value = 0; match.connect(makeup.gain); // the matcher's output *is* the make-up gain
          } catch (e) { match = null; makeup.gain.value = 1; }
        }
        let lastK = -1;
        return { input: inp, output: makeup, set(p, I) {
          const k = lerp(0, 60, Math.pow(Math.max(0, Math.min(1, p.drive * I)), 1.6));
          if (Math.abs(k - lastK) > 0.05) { shaper.curve = driveCurve(k); lastK = k; if (!match) ramp(makeup.gain, driveMakeup(k), ctx); }
          ramp(lp.frequency, lerp(20000, lerp(1800, 12000, p.tone), I), ctx);
        }, dispose() {
          if (!match) return;
          try { inp.disconnect(); lp.disconnect(match); match.disconnect(); } catch (e) {}
          try { match.port.postMessage('stop'); } catch (e) {}
        } };
      },
    },
    radio: {
      label: 'Radio band', defaults: { low: 200, high: 4000, q: 0.8 },
      params: { low: [40, 1000, 'Low cut Hz'], high: [1200, 12000, 'High cut Hz'], q: [0.5, 4, 'Resonance'] },
      make(ctx) {
        const hp = ctx.createBiquadFilter(); hp.type = 'highpass';
        const lp = ctx.createBiquadFilter(); lp.type = 'lowpass';
        hp.connect(lp);
        return { input: hp, output: lp, set(p, I) {
          ramp(hp.frequency, Math.exp(lerp(Math.log(20), Math.log(p.low), I)), ctx); ramp(hp.Q, lerp(0.7, p.q, I), ctx);
          ramp(lp.frequency, Math.exp(lerp(Math.log(20000), Math.log(p.high), I)), ctx); ramp(lp.Q, lerp(0.7, p.q, I), ctx);
        } };
      },
    },
    eq: {
      label: 'EQ (low / mid / high)', defaults: { low: 0, mid: 0, midF: 1200, high: 0 },
      params: { low: [-12, 12, 'Low dB'], mid: [-12, 12, 'Mid dB'], midF: [200, 6000, 'Mid Hz'], high: [-12, 12, 'High dB'] },
      make(ctx) {
        const l = ctx.createBiquadFilter(); l.type = 'lowshelf'; l.frequency.value = 200;
        const m = ctx.createBiquadFilter(); m.type = 'peaking'; m.Q.value = 1.1;
        const h = ctx.createBiquadFilter(); h.type = 'highshelf'; h.frequency.value = 4000;
        l.connect(m); m.connect(h);
        return { input: l, output: h, set(p, I) { ramp(l.gain, p.low * I, ctx); ramp(m.gain, p.mid * I, ctx); ramp(m.frequency, p.midF, ctx); ramp(h.gain, p.high * I, ctx); } };
      },
    },
    comp: {
      label: 'Compressor', defaults: { threshold: -18, ratio: 3, attack: 0.006, release: 0.18, makeup: 3 },
      params: { threshold: [-40, 0, 'Threshold dB'], ratio: [1, 12, 'Ratio'], attack: [0.001, 0.05, 'Attack s'], release: [0.05, 0.6, 'Release s'], makeup: [0, 12, 'Make-up dB'] },
      make(ctx) {
        const c = ctx.createDynamicsCompressor(); c.knee.value = 6; const g = ctx.createGain(); c.connect(g);
        return { input: c, output: g, set(p, I) {
          ramp(c.threshold, lerp(0, p.threshold, I), ctx); ramp(c.ratio, lerp(1, p.ratio, I), ctx); ramp(c.attack, p.attack, ctx); ramp(c.release, p.release, ctx);
          ramp(g.gain, Math.pow(10, (p.makeup * I) / 20), ctx);
        } };
      },
    },
    delay: {
      label: 'Echo / slapback', defaults: { time: 0.12, feedback: 0.15, wet: 0.3, tone: 0.6, pingpong: 0 },
      params: { time: [0.02, 1.2, 'Time s'], feedback: [0, 0.85, 'Repeats'], wet: [0, 1, 'Wet'], tone: [0, 1, 'Brightness'], pingpong: [0, 1, 'Stereo spread'] },
      make(ctx) {
        // One slap at `time` with `feedback` of itself fed back — a 90ms slap with no feedback is the
        // rockabilly sound (Susie Q), a 400ms quarter-note with feedback is the long echo. The repeats
        // get darker each pass, the way tape does, so they sit behind the voice instead of fighting it.
        const inp = ctx.createGain(), out = ctx.createGain(), dry = ctx.createGain(), wet = ctx.createGain();
        const dl = ctx.createDelay(2.0), dr = ctx.createDelay(2.0), fb = ctx.createGain();
        const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.7;
        const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 180; hp.Q.value = 0.7;
        const pan = ctx.createStereoPanner(), panR = ctx.createStereoPanner();
        inp.connect(dry); dry.connect(out);
        inp.connect(dl); dl.connect(hp); hp.connect(lp); lp.connect(fb); fb.connect(dl);
        const tapB = ctx.createGain();                          // second tap, opposite side
        lp.connect(pan); pan.connect(wet);
        lp.connect(dr); dr.connect(tapB); tapB.connect(panR); panR.connect(wet);
        wet.connect(out);
        return { input: inp, output: out, set(p, I) {
          ramp(dl.delayTime, p.time, ctx, 0.05); ramp(dr.delayTime, p.time * 2, ctx, 0.05);
          ramp(fb.gain, Math.min(0.85, p.feedback) * I, ctx);
          ramp(lp.frequency, lerp(1400, 9000, p.tone), ctx);
          ramp(wet.gain, p.wet * I, ctx); ramp(dry.gain, 1, ctx);
          // the offside tap only exists to make an echo travel across the stage; at spread 0 a slapback
          // is one slap, not two
          ramp(tapB.gain, p.pingpong * I, ctx);
          ramp(pan.pan, -p.pingpong * I, ctx); ramp(panR.pan, p.pingpong * I, ctx);
        } };
      },
    },
    double: {
      label: 'Doubler (ADT / chorus)', defaults: { spread: 0.5, depth: 0.35, wet: 0.5 },
      params: { spread: [0, 1, 'Width'], depth: [0, 1, 'Detune'], wet: [0, 1, 'Amount'] },
      make(ctx) {
        // Two short delays either side of the voice, each slowly wandering by a few cents. That is what
        // a manually doubled take sounds like from the audience — one singer, two of them.
        const inp = ctx.createGain(), out = ctx.createGain(), dry = ctx.createGain(), wet = ctx.createGain();
        const taps = [0.019, 0.031].map((base, i) => {
          const d = ctx.createDelay(0.2), g = ctx.createGain(), p = ctx.createStereoPanner();
          const lfo = ctx.createOscillator(), amt = ctx.createGain();
          lfo.frequency.value = 0.21 + 0.13 * i; lfo.type = 'sine';
          lfo.connect(amt); amt.connect(d.delayTime); try { lfo.start(); } catch (e) {}
          d.delayTime.value = base; p.pan.value = i ? 1 : -1;
          inp.connect(d); d.connect(g); g.connect(p); p.connect(wet);
          return { d, g, p, amt, base };
        });
        inp.connect(dry); dry.connect(out); wet.connect(out);
        return { input: inp, output: out, set(p, I) {
          for (const t of taps) { ramp(t.amt.gain, 0.004 * p.depth * I, ctx); ramp(t.p.pan, (t.p.pan.value < 0 ? -1 : 1) * p.spread * I, ctx); ramp(t.g.gain, 1, ctx); }
          ramp(wet.gain, p.wet * I * 0.7, ctx); ramp(dry.gain, 1, ctx);
        } };
      },
    },
    chorus: {
      label: 'Chorus', defaults: { rate: 0.9, depth: 0.45, mix: 0.4, width: 0.8 },
      params: { rate: [0.1, 3, 'Speed Hz'], depth: [0, 1, 'Depth'], mix: [0, 1, 'Mix'], width: [0, 1, 'Width'] },
      make(ctx) {
        // The classic pedal: two copies 8–14 ms behind the dry sound, their delay swept by one slow sine in
        // opposite directions (so one is a touch sharp while the other is flat), spread left and right.
        // The dry signal is untouched, so the guitar itself arrives with no added delay.
        const inp = ctx.createGain(), out = ctx.createGain(), dry = ctx.createGain(), wet = ctx.createGain();
        const lfo = ctx.createOscillator(); lfo.type = 'sine'; try { lfo.start(); } catch (e) {}
        const voices = [[0.009, 1, -1], [0.012, -1, 1]].map(([base, dir, side]) => {
          const d = ctx.createDelay(0.05), amt = ctx.createGain(), p = ctx.createStereoPanner();
          d.delayTime.value = base; lfo.connect(amt); amt.connect(d.delayTime);
          inp.connect(d); d.connect(p); p.connect(wet);
          return { amt, p, dir, side };
        });
        inp.connect(dry); dry.connect(out); wet.connect(out);
        return { input: inp, output: out, set(p, I) {
          ramp(lfo.frequency, p.rate, ctx);
          for (const v of voices) { ramp(v.amt.gain, v.dir * 0.0035 * p.depth, ctx); ramp(v.p.pan, v.side * p.width, ctx); }
          ramp(wet.gain, p.mix * I * 0.8, ctx); ramp(dry.gain, 1, ctx);
        } };
      },
    },
    verb: {
      label: 'Reverb', defaults: { wet: 0.25, decay: 1.4, tone: 0.5, kind: 'room', predelay: 0.01 },
      params: { wet: [0, 1, 'Wet'], decay: [0.2, 5, 'Decay s'], tone: [0, 1, 'Brightness'], predelay: [0, 0.12, 'Pre-delay s'] },
      choices: { kind: IR_KINDS },
      make(ctx) {
        const inp = ctx.createGain(), out = ctx.createGain(), dry = ctx.createGain(), wet = ctx.createGain(), conv = ctx.createConvolver(), pre = ctx.createDelay(0.5);
        inp.connect(dry); dry.connect(out); inp.connect(pre); pre.connect(conv); conv.connect(wet); wet.connect(out);
        let last = null;
        return { input: inp, output: out, set(p, I) {
          const key = [p.decay.toFixed(2), p.tone.toFixed(2), p.kind].join('/');
          if (key !== last) { conv.buffer = userIRs[p.kind] || irBuffer(ctx, p.decay, p.tone, IR_KINDS[p.kind] ? p.kind : 'room'); last = key; }
          ramp(pre.delayTime, p.predelay || 0, ctx);
          ramp(wet.gain, p.wet * I, ctx); ramp(dry.gain, 1 - 0.25 * p.wet * I, ctx);
        } };
      },
    },
    punch: {
      label: 'Drum punch (transients)', defaults: { attack: 0.5, sustain: 0.3, tilt: 0.3 },
      params: { attack: [0, 1, 'Attack'], sustain: [0, 1, 'Sustain cut'], tilt: [0, 1, 'Snap (tilt EQ)'] },
      make(ctx) {
        // transient shaper (punch-worklet.js: fast vs slow envelope followers) then a tilt EQ for snap
        const shaper = SD.FX && SD.FX.punchOk ? new AudioWorkletNode(ctx, 'stagedrums-punch', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] }) : ctx.createGain();
        const tiltHi = ctx.createBiquadFilter(); tiltHi.type = 'highshelf'; tiltHi.frequency.value = 3000;
        const tiltLo = ctx.createBiquadFilter(); tiltLo.type = 'lowshelf'; tiltLo.frequency.value = 150;
        shaper.connect(tiltLo); tiltLo.connect(tiltHi);
        return { input: shaper, output: tiltHi, set(p, I) {
          if (shaper.parameters) { ramp(shaper.parameters.get('attack'), p.attack * I, ctx); ramp(shaper.parameters.get('sustain'), p.sustain * I, ctx); }
          ramp(tiltHi.gain, 6 * p.tilt * I, ctx); ramp(tiltLo.gain, -3 * p.tilt * I, ctx);
        } };
      },
    },
  };

  const PRESETS = {
    'radio-fuzz-vocal': { label: 'Radio fuzz vocal (The Prowl)', intensity: 0.75, chain: [
      { type: 'radio', low: 200, high: 4000, q: 0.9 }, { type: 'drive', drive: 0.5, tone: 0.45 }, { type: 'eq', low: 0, mid: 3, midF: 1400, high: 0 } ] },
    'warm-vocal': { label: 'Warm vocal (comp + air)', intensity: 0.7, chain: [ { type: 'comp', threshold: -20, ratio: 3, attack: 0.008, release: 0.2, makeup: 3 }, { type: 'eq', low: -1, mid: 0, midF: 1000, high: 2 } ] },
    'telephone': { label: 'Telephone', intensity: 1, chain: [ { type: 'radio', low: 400, high: 3000, q: 1.5 } ] },
    'crunch-guitar': { label: 'Crunch guitar', intensity: 0.6, chain: [ { type: 'drive', drive: 0.35, tone: 0.6 }, { type: 'eq', low: -2, mid: 2, midF: 800, high: -1 } ] },
    'room': { label: 'Room reverb', intensity: 0.6, chain: [ { type: 'verb', wet: 0.3, decay: 1.2, tone: 0.5 } ] },
    'glue': { label: 'Glue compressor', intensity: 0.7, chain: [ { type: 'comp', threshold: -16, ratio: 2.5, attack: 0.01, release: 0.25, makeup: 2 } ] },
  };

  /**
   * Build a chain from a spec {enabled, intensity, chain:[{type, ...params}]}.
   * Returns {input, output, update(spec), dispose(), shape} — `shape` identifies the node structure so callers
   * can decide whether an update needs a rebuild (types/order changed) or just new parameter values.
   */
  function build(ctx, spec) {
    const input = ctx.createGain(), output = ctx.createGain();
    const fx = [];
    let prev = input;
    for (const e of (spec.chain || [])) {
      const T = TYPES[e.type]; if (!T) continue;
      const node = T.make(ctx); prev.connect(node.input); prev = node.output; fx.push({ type: e.type, node });
    }
    prev.connect(output);
    const chain = {
      input, output, shape: shapeOf(spec),
      update(s) {
        const I = Math.max(0, Math.min(1, s.intensity ?? 1));
        (s.chain || []).forEach((e, i) => { const f = fx[i]; if (!f || f.type !== e.type) return; f.node.set(Object.assign({}, TYPES[e.type].defaults, e), I); });
      },
      dispose() { try { input.disconnect(); output.disconnect(); for (const f of fx) { f.node.input.disconnect(); f.node.output.disconnect(); } } catch (e) {} for (const f of fx) if (f.node.dispose) try { f.node.dispose(); } catch (e) {} },
    };
    chain.update(spec);
    return chain;
  }
  function shapeOf(spec) { return (spec && spec.chain || []).map(e => e.type).join('>'); }
  /** Is this spec audible at all? (enabled, intensity > 0, at least one known effect) */
  function active(spec) { return !!(spec && spec.enabled !== false && (spec.intensity ?? 1) > 0.001 && (spec.chain || []).some(e => TYPES[e.type])); }

  PRESETS['punch-kit'] = { label: 'Punchy drums', intensity: 0.7, chain: [ { type: 'punch', attack: 0.6, sustain: 0.3, tilt: 0.3 } ] };
  PRESETS['plate-vocal'] = { label: 'Plate on the vocal', intensity: 0.6, chain: [ { type: 'verb', wet: 0.3, decay: 1.8, tone: 0.7, kind: 'plate', predelay: 0.02 } ] };
  PRESETS['slapback'] = { label: 'Slapback (rockabilly)', intensity: 0.7, chain: [ { type: 'delay', time: 0.095, feedback: 0.08, wet: 0.32, tone: 0.5, pingpong: 0 } ] };
  PRESETS['tape-echo'] = { label: 'Tape echo (long)', intensity: 0.6, chain: [ { type: 'delay', time: 0.38, feedback: 0.34, wet: 0.28, tone: 0.42, pingpong: 0.3 } ] };
  PRESETS['doubled'] = { label: 'Doubled vocal (ADT)', intensity: 0.7, chain: [ { type: 'double', spread: 0.6, depth: 0.35, wet: 0.5 } ] };
  // for an acoustic guitar on a live channel (fx button on the strip)
  PRESETS['acoustic-chorus'] = { label: 'Acoustic: chorus', intensity: 0.8, chain: [ { type: 'chorus', rate: 0.9, depth: 0.45, mix: 0.45, width: 0.8 } ] };
  PRESETS['acoustic-room'] = { label: 'Acoustic: warm room', intensity: 0.8, chain: [ { type: 'verb', wet: 0.22, decay: 1.1, tone: 0.55, kind: 'room', predelay: 0.012 } ] };
  PRESETS['acoustic-ballad'] = { label: 'Acoustic: ballad (chorus + hall)', intensity: 0.75, chain: [ { type: 'chorus', rate: 0.6, depth: 0.5, mix: 0.4, width: 0.9 }, { type: 'verb', wet: 0.28, decay: 2.6, tone: 0.6, kind: 'hall', predelay: 0.03 } ] };
  PRESETS['acoustic-slap'] = { label: 'Acoustic: country slap', intensity: 0.7, chain: [ { type: 'delay', time: 0.085, feedback: 0.05, wet: 0.22, tone: 0.55, pingpong: 0 } ] };
  SD.FX = { TYPES, PRESETS, build, shapeOf, active, loadIR, userIRs, IR_KINDS, punchOk: false,
    async init(ctx) { try { await ctx.audioWorklet.addModule('punch-worklet.js'); SD.FX.punchOk = true; } catch (e) { console.warn('punch worklet unavailable', e); } } };
})(window);
