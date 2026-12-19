/* StageDrums — live mixer for an audio interface (e.g. Focusrite Scarlett).
   Per channel: trim → HPF → 3-band EQ → noise gate (AudioWorklet) → compressor → makeup → pan → fader → master,
   with a post-fader send to a shared reverb. Master → limiter → output device. */
(function (global) {
  'use strict';
  const SD = global.StageDrums;
  const dB = v => Math.pow(10, v / 20);
  const toDb = v => 20 * Math.log10(Math.max(v, 1e-6));

  const PRESETS = {
    'flat':        { label: 'Flat / off', hpf: 20, low: 0, mid: 0, midHz: 1000, high: 0, gateOn: false, gateThr: -60, compOn: false, compThr: -24, ratio: 2, attack: 0.01, release: 0.15, makeup: 0, rev: 0 },
    'vocal':       { label: 'Vocal', hpf: 100, low: -2, mid: 2, midHz: 3000, high: 3, gateOn: true, gateThr: -45, compOn: true, compThr: -18, ratio: 3, attack: 0.005, release: 0.1, makeup: 2, rev: 0.3 },
    'vocal-bgv':   { label: 'Backing vocal', hpf: 140, low: -4, mid: 1, midHz: 3500, high: 2, gateOn: true, gateThr: -42, compOn: true, compThr: -20, ratio: 4, attack: 0.005, release: 0.12, makeup: 2, rev: 0.4 },
    'acoustic':    { label: 'Acoustic guitar', hpf: 80, low: -3, mid: -3, midHz: 300, high: 2, gateOn: false, gateThr: -55, compOn: true, compThr: -20, ratio: 3, attack: 0.01, release: 0.15, makeup: 1, rev: 0.2, nr: 0.5 },
    'electric':    { label: 'Electric guitar (DI/amp)', hpf: 90, low: 0, mid: 1, midHz: 1200, high: -1, gateOn: true, gateThr: -50, compOn: true, compThr: -20, ratio: 4, attack: 0.003, release: 0.1, makeup: 1, rev: 0.15, nr: 0.5 },
    'keys':        { label: 'Keys', hpf: 40, low: 0, mid: 0, midHz: 1000, high: 1, gateOn: false, gateThr: -60, compOn: true, compThr: -18, ratio: 2.5, attack: 0.01, release: 0.2, makeup: 1, rev: 0.2 },
    'bass':        { label: 'Bass', hpf: 35, low: 1, mid: -2, midHz: 500, high: -2, gateOn: false, gateThr: -60, compOn: true, compThr: -20, ratio: 4, attack: 0.02, release: 0.25, makeup: 2, rev: 0 },
    'harmonica':   { label: 'Harmonica / horn mic', hpf: 120, low: -3, mid: -2, midHz: 2500, high: 0, gateOn: true, gateThr: -45, compOn: true, compThr: -16, ratio: 3, attack: 0.005, release: 0.12, makeup: 1, rev: 0.25 },
  };

  const CHANNEL_DEFAULTS = { name: 'Channel', input: 0, trim: 0, pan: 0, fader: 0, mute: false, preset: 'flat',
    hpf: 20, low: 0, mid: 0, midHz: 1000, high: 0,
    gateOn: false, gateThr: -45, gateAtk: 0.005, gateHold: 0.06, gateRel: 0.12, gateRange: -80,
    nr: 0, // noise reduction amount (0 = off, out of the path)
    pitchOn: false, pitchAmount: 0.35, pitchRetune: 0.14, pitchRoot: -1, pitchScale: 0, pitchDelay: 0.03, // delay = pitch fix latency in s (more = look-ahead, more accurate) // -1 root = follow the song's key
    compOn: false, compThr: -24, ratio: 2, attack: 0.01, release: 0.15, knee: 6, makeup: 0, rev: 0 };

  class Channel {
    constructor(mixer, settings) {
      this.mixer = mixer; const ctx = mixer.ctx; this.ctx = ctx;
      this.s = Object.assign({}, CHANNEL_DEFAULTS, settings);
      this.trim = ctx.createGain();
      this.hpf = ctx.createBiquadFilter(); this.hpf.type = 'highpass'; this.hpf.Q.value = 0.7;
      this.low = ctx.createBiquadFilter(); this.low.type = 'lowshelf'; this.low.frequency.value = 200;
      this.mid = ctx.createBiquadFilter(); this.mid.type = 'peaking'; this.mid.Q.value = 1;
      this.high = ctx.createBiquadFilter(); this.high.type = 'highshelf'; this.high.frequency.value = 6000;
      this.gate = mixer.workletOk ? new AudioWorkletNode(ctx, 'stagedrums-gate', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] }) : ctx.createGain();
      this.gateState = { open: true, gain: 1 };
      if (this.gate.port) this.gate.port.onmessage = e => { this.gateState = e.data; };
      // real-time pitch correction (pitch-worklet.js) sits after the gate so it never chases room noise
      this.pitch = mixer.pitchOk ? new AudioWorkletNode(ctx, 'stagedrums-pitchfix', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] }) : ctx.createGain();
      this.pitchState = { pitch: 0, cents: 0, voiced: 0, cpu: 0, latency: 0 };
      if (this.pitch.port) this.pitch.port.onmessage = e => { this.pitchState = e.data; };
      // the worklet compressor (gate-worklet.js) has no look-ahead; the browser's adds 6 ms, so it's only the fallback
      this.compWorklet = !!mixer.compOk;
      this.comp = this.compWorklet ? new AudioWorkletNode(ctx, 'stagedrums-comp', { numberOfInputs: 1, numberOfOutputs: 1 }) : ctx.createDynamicsCompressor();
      if (this.compWorklet) { this.comp.reduction = 0; this.comp.port.onmessage = e => { this.comp.reduction = e.data; }; }
      this.cp = name => this.compWorklet ? this.comp.parameters.get(name) : this.comp[name];
      this.makeup = ctx.createGain();
      this.meter = ctx.createAnalyser(); this.meter.fftSize = 512;
      this.pan = ctx.createStereoPanner();
      this.fader = ctx.createGain();
      this.revSend = ctx.createGain();
      this.trim.connect(this.hpf); this.hpf.connect(this.low); this.low.connect(this.mid); this.mid.connect(this.high);
      // an effects insert (the same chains as the stems: drive, radio band-pass, EQ, reverb…) sits between
      // pitch correction and the compressor, so the compressor levels whatever the drive does to the dynamics
      this.fxIn = ctx.createGain(); this.fx = null;
      // `dyn` is where the compressor goes. Pitch correction (17 ms) and, where the worklet compressor isn't available, the browser's compressor
      // (6 ms of look-ahead) delay the signal, so each is only patched in while it's switched on — a strip with
      // them off is a straight wire, which on a live mic is the difference you hear. See _route().
      this.dyn = ctx.createGain();
      // noise reduction (gate-worklet.js) sits before the gate, so the gate sees the cleaned signal; patched in only while it's on
      this.denoise = mixer.workletOk ? new AudioWorkletNode(ctx, 'stagedrums-denoise', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] }) : null;
      this.nrState = { floor: null, cut: 0 };
      if (this.denoise) this.denoise.port.onmessage = e => { this.nrState = e.data; };
      this.fxIn.connect(this.dyn);
      this._pitchIn = null; this._compIn = null; this._nrIn = null;
      this.makeup.connect(this.meter); this.makeup.connect(this.pan); this.pan.connect(this.fader);
      this.fader.connect(mixer.master); this.fader.connect(this.revSend); this.revSend.connect(mixer.reverbBus);
      this._buf = new Float32Array(this.meter.fftSize);
      this.apply(); if (this.s.fx) this.setFX(this.s.fx);
    }
    apply() {
      const s = this.s, now = this.ctx.currentTime;
      const set = (p, v) => { p.cancelScheduledValues(now); p.setTargetAtTime(v, now, 0.01); };
      set(this.trim.gain, dB(s.trim));
      set(this.hpf.frequency, s.hpf); set(this.low.gain, s.low); set(this.mid.gain, s.mid); set(this.mid.frequency, s.midHz); set(this.high.gain, s.high);
      if (this.gate.parameters) {
        const gp = this.gate.parameters;
        gp.get('bypass').value = s.gateOn ? 0 : 1; gp.get('threshold').value = s.gateThr; gp.get('attack').value = s.gateAtk;
        gp.get('hold').value = s.gateHold; gp.get('release').value = s.gateRel; gp.get('range').value = s.gateRange;
      }
      if (this.denoise) {
        const a = this.denoise.parameters.get('amount'); a.cancelScheduledValues(now); a.setTargetAtTime(s.nr || 0, now, 0.02);
      }
      if (this.pitch.parameters) {
        const pp = this.pitch.parameters, key = this.mixer.songKey || { root: 0, scale: 0 };
        pp.get('bypass').value = s.pitchOn ? 0 : 1; pp.get('amount').value = s.pitchAmount; pp.get('retune').value = s.pitchRetune;
        if (pp.get('delay')) pp.get('delay').value = s.pitchDelay || 0.0174;
        pp.get('root').value = s.pitchRoot >= 0 ? s.pitchRoot : key.root; pp.get('scale').value = s.pitchRoot >= 0 ? s.pitchScale : (s.pitchScale || key.scale);
      }
      // compressor "off" = threshold 0 dB, ratio 1
      set(this.cp('threshold'), s.compOn ? s.compThr : 0); set(this.cp('ratio'), s.compOn ? s.ratio : 1);
      set(this.cp('attack'), s.attack); set(this.cp('release'), s.release); set(this.cp('knee'), s.knee);
      set(this.makeup.gain, dB(s.compOn ? s.makeup : 0));
      set(this.pan.pan, s.pan);
      set(this.fader.gain, s.mute ? 0 : dB(s.fader));
      set(this.revSend.gain, s.rev);
      this._route();
    }
    /** Patch pitch correction and the compressor in or out of the strip to match their switches. */
    _route() {
      const s = this.s, pitchIn = !!(s.pitchOn && s.pitchAmount > 0 && this.pitch.parameters), compIn = !!s.compOn; // amount 0 = out of the path: no delay, no processing
      const nrIn = !!(this.denoise && s.nr > 0);
      if (nrIn !== this._nrIn) {
        try { this.high.disconnect(); } catch (e) {} if (this.denoise) try { this.denoise.disconnect(); } catch (e) {}
        if (nrIn) { this.high.connect(this.denoise); this.denoise.connect(this.gate); } else this.high.connect(this.gate);
        this._nrIn = nrIn;
      }
      if (pitchIn !== this._pitchIn) {
        try { this.gate.disconnect(); } catch (e) {} try { this.pitch.disconnect(); } catch (e) {}
        if (pitchIn) { this.gate.connect(this.pitch); this.pitch.connect(this.fxIn); } else this.gate.connect(this.fxIn);
        this._pitchIn = pitchIn;
      }
      if (compIn !== this._compIn) {
        try { this.dyn.disconnect(); } catch (e) {} try { this.comp.disconnect(); } catch (e) {}
        if (compIn) { this.dyn.connect(this.comp); this.comp.connect(this.makeup); } else this.dyn.connect(this.makeup);
        this._compIn = compIn;
      }
    }
    /** Milliseconds this strip's own processing delays the signal by. */
    processingDelay() {
      let ms = 0;
      if (this._pitchIn) ms += 1000 * (this.s.pitchDelay || this.pitchState.latency || 768 / this.ctx.sampleRate);
      if (this._compIn && !this.compWorklet) ms += 6; // the browser's DynamicsCompressor always looks 6 ms ahead
      return ms;
    }
    setPreset(name) { const p = PRESETS[name]; if (!p) return; const { label, ...vals } = p; Object.assign(this.s, vals, { preset: name }); this.apply(); }
    /** Effects chain on this channel, same spec as a stem's ({enabled, intensity, chain:[…]}); null clears it. */
    setFX(spec) { this.s.fx = spec || undefined; this.wireFX(); }
    /** The song's sound on this strip (your mic in The Prowl). It sits in front of the strip's own effects and is
        never saved into them, so a delay you put on the strip survives every song change. */
    setSongFX(spec) { this.songFx = spec || null; this.wireFX(); }
    wireFX() {
      const FX = global.StageDrums.FX; if (!FX) return;
      const fit = (spec, cur) => {
        if (!FX.active(spec)) { if (cur) cur.dispose(); return null; }
        if (cur && cur.shape === FX.shapeOf(spec)) { cur.update(spec); return cur; }
        if (cur) cur.dispose(); return FX.build(this.ctx, spec);
      };
      const song = fit(this.songFx, this.fxSong), own = fit(this.songFx && this.songFx.replace ? null : this.s.fx, this.fx);
      const rewire = song !== this.fxSong || own !== this.fx || !this._wired;
      this.fxSong = song; this.fx = own;
      if (!rewire) return;
      for (const n of [this.fxIn, song && song.output, own && own.output]) { try { n && n.disconnect(); } catch (e) {} }
      let at = this.fxIn;
      for (const c of [song, own]) if (c) { at.connect(c.input); at = c.output; }
      at.connect(this.dyn); this._wired = true;
    }
    connectInput(node, outputIndex = 0) { try { this.src && this.src.disconnect(this.trim); } catch {} this.src = node; this.srcIdx = outputIndex; node.connect(this.trim, outputIndex); }
    /** Returns {level dB, reduction dB, gateOpen} */
    readMeter() {
      this.meter.getFloatTimeDomainData(this._buf);
      let pk = 0; for (let i = 0; i < this._buf.length; i++) { const a = Math.abs(this._buf[i]); if (a > pk) pk = a; }
      return { level: toDb(pk), reduction: this.comp.reduction, gateOpen: this.gateState.open };
    }
    dispose() { for (const f of [this.fx, this.fxSong]) if (f) { try { f.dispose(); } catch (e) {} } for (const n of [this.trim, this.hpf, this.low, this.mid, this.high, this.denoise, this.gate, this.pitch, this.fxIn, this.dyn, this.comp, this.makeup, this.meter, this.pan, this.fader, this.revSend]) { try { n.disconnect(); } catch {} } }
  }

  class Mixer {
    constructor(ctx) {
      this.ctx = ctx; this.channels = []; this.stream = null; this.source = null; this.splitter = null; this.inputCount = 0;
      this.workletOk = false;
      this.master = ctx.createGain();
      this.limiter = ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -1; this.limiter.knee.value = 0; this.limiter.ratio.value = 20; this.limiter.attack.value = 0.001; this.limiter.release.value = 0.05;
      this.masterMeter = ctx.createAnalyser(); this.masterMeter.fftSize = 512; this._mbuf = new Float32Array(512);
      this.master.connect(this.limiter); this.limiter.connect(this.masterMeter); this.limiter.connect(ctx.destination);
      // reverb
      this.reverbBus = ctx.createGain();
      this.reverbPre = ctx.createDelay(0.2);
      this.convolver = ctx.createConvolver();
      this.reverbLp = ctx.createBiquadFilter(); this.reverbLp.type = 'lowpass';
      this.reverbReturn = ctx.createGain();
      this.reverbBus.connect(this.reverbPre); this.reverbPre.connect(this.convolver); this.convolver.connect(this.reverbLp); this.reverbLp.connect(this.reverbReturn); this.reverbReturn.connect(this.master);
      // Everything StageDrums itself plays — the recording's stems and the synth drums/band — has its own
      // fader, apart from your live channels and their master. It goes straight to the output, not through the
      // mic limiter, so the record sounds exactly as it did before this fader existed.
      this.backing = ctx.createGain();
      this.backingMeter = ctx.createAnalyser(); this.backingMeter.fftSize = 512; this._bbuf = new Float32Array(512);
      this.backing.connect(this.backingMeter); this.backing.connect(ctx.destination);
      this.masterSettings = { master: 0, backing: 0, revDecay: 1.8, revPre: 0.02, revTone: 5000, revReturn: 0, limiter: true, inputId: '', outputId: '' };
      // Songs can put effects on your voice, but not until you say so: off until switched on, and then
      // only as far as this amount. A studio reverb at full wet on a stage mic is a feedback loop.
      this.voxOn = false; this.voxAmount = 0.7;
      this.setReverb(this.masterSettings);
    }
    async init() {
      try { await this.ctx.audioWorklet.addModule('gate-worklet.js'); this.workletOk = true; this.compOk = true; }
      catch (e) { console.warn('Gate worklet unavailable, gates bypassed:', e); this.workletOk = false; }
      try { await this.ctx.audioWorklet.addModule('pitch-worklet.js'); this.pitchOk = true; }
      catch (e) { console.warn('Pitch worklet unavailable:', e); this.pitchOk = false; }
      // The browser's compressor, used as the master limiter, delays everything by 6 ms of look-ahead —
      // mics included. The worklet limiter catches peaks on the sample they arrive instead (instant attack,
      // 50 ms release, ceiling -1 dBFS), so nothing ever goes over and nothing waits.
      if (this.workletOk) {
        try {
          const lim = new AudioWorkletNode(this.ctx, 'stagedrums-limiter', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
          lim.parameters.get('ceiling').value = -1; lim.parameters.get('release').value = 0.05;
          lim.reduction = 0; lim.port.onmessage = e => { lim.reduction = e.data; };
          try { this.master.disconnect(this.limiter); } catch (e) {} try { this.limiter.disconnect(); } catch (e) {}
          this.master.connect(lim); lim.connect(this.masterMeter); lim.connect(this.ctx.destination);
          this.limiter = lim;
        } catch (e) { console.warn('Worklet limiter unavailable, keeping the compressor:', e); }
        // The backing gets its own limiter (same one: no look-ahead, so the record isn't delayed). Songs are levelled
        // to the same loudness, which turns the quiet ones up, and a quiet record's loudest hit can then go past full
        // scale — this catches it at -1 dBFS instead of clipping. It touches nothing below that.
        try {
          const bl = new AudioWorkletNode(this.ctx, 'stagedrums-limiter', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
          bl.parameters.get('ceiling').value = -1; bl.parameters.get('release').value = 0.05;
          bl.reduction = 0; bl.port.onmessage = e => { bl.reduction = e.data; };
          try { this.backing.disconnect(this.ctx.destination); } catch (e) {}
          this.backing.connect(bl); bl.connect(this.ctx.destination);
          this.backingLimiter = bl;
        } catch (e) { console.warn('Backing limiter unavailable:', e); }
      }
    }
    /** The song's key (root 0-11, scale 1 major / 2 minor) so "follow the song" pitch correction knows the notes. */
    setSongKey(root, scale) { this.songKey = { root, scale }; for (const ch of this.channels) if (ch.s.pitchRoot < 0) ch.apply(); }
    /**
     * Which strip is you. Everything the song asks for on the voice lands here: a song can put a
     * telephone filter on the verses and take it off for the chorus without a hand on the computer.
     * Flagged explicitly if you've said so, otherwise the first strip that reads like a voice.
     */
    voiceChannel() {
      return this.channels.find(c => c.s.voice)
          || this.channels.find(c => /voc|voice|mic|sing|lead/i.test(c.s.name || ''))
          || null;
    }
    setVoice(ch) { for (const c of this.channels) c.s.voice = (c === ch); }
    /**
     * Put a song's effect on the voice, at `when` (a bar line) if one is given.
     *
     * Two things make this safe to do live. `voxAmount` scales every effect's intensity, and intensity
     * is what every chain multiplies its wet level by — so one knob rides the whole thing down, and 0
     * is silent bypass. And a change that alters the *shape* of the chain has to rebuild nodes, which
     * on a live mic would click, so the insert is ducked across the swap instead. A chain that only
     * changes its numbers is rebuilt by nobody and just ramps.
     */
    setVoiceFX(spec, when) {
      const ch = this.voiceChannel(); if (!ch) return;
      const FX = global.StageDrums.FX;
      const amt = this.voxAmount == null ? 1 : this.voxAmount;
      const scaled = (!this.voxOn || !spec) ? null : !amt ? (spec.replace ? { replace: true, chain: [] } : null)
        : Object.assign({}, spec, { intensity: (spec.intensity == null ? 1 : spec.intensity) * amt });
      const same = FX && ch.fxSong && FX.active(scaled) && ch.fxSong.shape === FX.shapeOf(scaled);
      if (same || !FX) { ch.setSongFX(scaled); return; }
      const t = Math.max(this.ctx.currentTime, when || 0), g = ch.fxIn.gain, fade = 0.012;
      g.cancelScheduledValues(this.ctx.currentTime);
      g.setValueAtTime(g.value, Math.max(this.ctx.currentTime, t - fade));
      g.linearRampToValueAtTime(0.0001, t);
      const swap = () => { ch.setSongFX(scaled); g.cancelScheduledValues(this.ctx.currentTime); g.setValueAtTime(0.0001, this.ctx.currentTime); g.linearRampToValueAtTime(1, this.ctx.currentTime + fade); };
      const ms = (t - this.ctx.currentTime) * 1000;
      if (ms <= 2) swap(); else setTimeout(swap, ms);
    }
    /** What the mic is actually costing you, end to end, in milliseconds: the browser's input and output
        buffers plus whatever the strip's own processing adds (pitch correction, compressor). `ch` defaults
        to the voice strip. */
    inputLatency(ch) {
      const b = this.latencyParts(ch); return b.input + b.output + b.processing;
    }
    latencyParts(ch) {
      ch = ch || this.voiceChannel() || this.channels[0];
      const track = this.stream && this.stream.getAudioTracks()[0];
      const inp = (track && track.getSettings && track.getSettings().latency) || 0;
      return { input: 1000 * inp, output: 1000 * ((this.ctx.baseLatency || 0) + (this.ctx.outputLatency || 0)), processing: ch ? ch.processingDelay() : 0 };
    }
    /** Route the drum kit's output through the mixer master/limiter. */
    attachDrums(kit) {
      if (this.drumGain) return;
      try { kit.comp.disconnect(); } catch {}
      this.drumGain = this.ctx.createGain(); kit.comp.connect(this.drumGain); this.drumGain.connect(this.backing);
    }
    /** Send the backing recording through the StageDrums fader (now, and for every song loaded later). */
    attachBacking(transport) {
      transport.out = this.backing;
      if (transport._aGain) { try { transport._aGain.disconnect(); } catch {} transport._aGain.connect(this.backing); }
    }
    setBacking(v) { this.masterSettings.backing = v; this.backing.gain.setTargetAtTime(v <= -60 ? 0 : dB(v), this.ctx.currentTime, 0.02); }
    readBacking() {
      this.backingMeter.getFloatTimeDomainData(this._bbuf);
      let pk = 0; for (let i = 0; i < this._bbuf.length; i++) { const a = Math.abs(this._bbuf[i]); if (a > pk) pk = a; }
      return toDb(pk);
    }
    async listDevices() {
      const devs = await navigator.mediaDevices.enumerateDevices();
      return { inputs: devs.filter(d => d.kind === 'audioinput'), outputs: devs.filter(d => d.kind === 'audiooutput') };
    }
    /** Open the interface. Asks for as many channels as the device offers, with all browser processing off. */
    async openInput(deviceId) {
      this.closeInput();
      const constraints = { audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        channelCount: { ideal: 32 }, sampleRate: { ideal: this.ctx.sampleRate },
        echoCancellation: false, noiseSuppression: false, autoGainControl: false,
        // Chrome-specific extras
        googEchoCancellation: false, googAutoGainControl: false, googNoiseSuppression: false, googHighpassFilter: false,
      } };
      this.stream = await navigator.mediaDevices.getUserMedia(constraints);
      const track = this.stream.getAudioTracks()[0];
      const settings = track.getSettings();
      this.inputCount = settings.channelCount || 2;
      this.inputLabel = track.label;
      this.source = this.ctx.createMediaStreamSource(this.stream);
      this.inputCount = Math.max(this.inputCount, this.source.channelCount || 1);
      this.splitter = this.ctx.createChannelSplitter(Math.max(2, this.inputCount));
      this.source.connect(this.splitter);
      this.masterSettings.inputId = deviceId || '';
      for (const ch of this.channels) this._patch(ch);
      return { count: this.inputCount, label: this.inputLabel, sampleRate: settings.sampleRate, latency: settings.latency };
    }
    closeInput() {
      if (this.stream) { this.stream.getTracks().forEach(t => t.stop()); this.stream = null; }
      if (this.source) { try { this.source.disconnect(); } catch {} this.source = null; }
      this.splitter = null;
    }
    _patch(ch) { if (this.splitter) ch.connectInput(this.splitter, Math.min(ch.s.input, this.splitter.numberOfOutputs - 1)); }
    addChannel(settings) { const ch = new Channel(this, settings); this.channels.push(ch); this._patch(ch); return ch; }
    removeChannel(ch) { ch.dispose(); this.channels = this.channels.filter(c => c !== ch); }
    setInput(ch, index) { ch.s.input = index; this._patch(ch); }
    async setOutput(deviceId) {
      if (typeof this.ctx.setSinkId !== 'function') throw new Error('This browser cannot pick an output device (use Chrome/Edge). It will use the system default output.');
      await this.ctx.setSinkId(deviceId || ''); this.masterSettings.outputId = deviceId || '';
    }
    setMaster(v) { this.masterSettings.master = v; this.master.gain.setTargetAtTime(dB(v), this.ctx.currentTime, 0.01); }
    setReverb(o) {
      Object.assign(this.masterSettings, o);
      const m = this.masterSettings;
      if (o.revDecay != null || !this.convolver.buffer) this.convolver.buffer = this._impulse(m.revDecay);
      this.reverbPre.delayTime.value = m.revPre; this.reverbLp.frequency.value = m.revTone;
      this.reverbReturn.gain.setTargetAtTime(dB(m.revReturn), this.ctx.currentTime, 0.01);
    }
    _impulse(decay) {
      const sr = this.ctx.sampleRate, len = Math.max(1, Math.floor(sr * Math.min(8, Math.max(0.2, decay))));
      const buf = this.ctx.createBuffer(2, len, sr);
      for (let c = 0; c < 2; c++) {
        const d = buf.getChannelData(c);
        let lp = 0;
        for (let i = 0; i < len; i++) {
          const t = i / len;
          const env = Math.pow(1 - t, 2.2) * Math.exp(-3 * t);
          // early reflections: a few sparse taps, then dense diffuse tail
          const noise = Math.random() * 2 - 1;
          lp += (noise - lp) * (0.9 - 0.6 * t); // gets darker as it decays
          d[i] = lp * env * (i < sr * 0.01 ? 0.3 : 1);
        }
      }
      return buf;
    }
    readMaster() {
      this.masterMeter.getFloatTimeDomainData(this._mbuf);
      let pk = 0; for (let i = 0; i < this._mbuf.length; i++) { const a = Math.abs(this._mbuf[i]); if (a > pk) pk = a; }
      return { level: toDb(pk), reduction: this.limiter.reduction };
    }
    serialize() { return { master: this.masterSettings, channels: this.channels.map(c => c.s) }; }
    /** Lay a saved set of channel settings over the channels that exist now, matched by name (then by
        position), without touching which interface input each one is on. This is what a per-song mixer
        snapshot uses, so switching songs never re-patches the interface. */
    applySnapshot(snap) {
      if (!snap || !snap.channels) return;
      const byName = new Map(snap.channels.map(c => [c.name, c]));
      this.channels.forEach((ch, i) => {
        // a partial snapshot (a song's own pitch-fix settings, say) names the channels it changes and touches
        // nothing else — not by position, and not a channel's effects unless it says so
        const src = byName.get(ch.s.name) || (snap.partial ? null : snap.channels[i]); if (!src) return;
        const { name, input, fx, ...vals } = src;
        Object.assign(ch.s, vals); ch.apply(); if (!snap.partial || 'fx' in src) ch.setFX(fx || null);
      });
      if (snap.master) { const { inputId, outputId, ...m } = snap.master; Object.assign(this.masterSettings, m); this.setMaster(this.masterSettings.master); this.setBacking(this.masterSettings.backing || 0); this.setReverb({}); }
    }
    load(data) {
      if (!data) return;
      if (data.master) { Object.assign(this.masterSettings, data.master); this.setMaster(this.masterSettings.master); this.setBacking(this.masterSettings.backing || 0); this.setReverb({}); }
      for (const ch of this.channels) ch.dispose(); this.channels = [];
      (data.channels || []).forEach(s => this.addChannel(s));
    }
  }

  SD.Mixer = Mixer; SD.MixerPresets = PRESETS; SD.ChannelDefaults = CHANNEL_DEFAULTS;
})(window);
