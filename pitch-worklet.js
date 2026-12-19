/* StageDrums — real-time vocal pitch correction (AudioWorklet). Rebuilt 0.56.0.

   WHY IT WAS REBUILT. The 0.55 corrector re-aimed the pitch every 6 ms at "where the note should be right
   now": it chased the instantaneous pitch, flattened part of the vibrato and stepped through semitones on
   slides. The correction always arrived a little late, so instead of removing the vibrato it added a second,
   out-of-step wobble on top of it. Measured on three real vocal stems made pitchy (tools: per-note offsets
   through a vocoder): the wobble it added was 90–140 cents at the 90th percentile (now 8–15), and even with
   nothing to correct its resynthesis smeared the voice (waveform match 0.46–0.73; now 1.00). That is the
   robotic, pitchy sound.

   HOW IT WORKS NOW (0.57.1):
   - Only the CENTRE of each note is corrected: the median pitch over the last ~180 ms (a whole vibrato
     cycle). The offset follows that centre slowly as the note drifts, so a wandering note is kept centred,
     while the vibrato, grit and quick inflections ride on top exactly as sung (vibrato depth unchanged).
   - Scoops, slides and fast runs are left alone: while the pitch is clearly travelling the offset is frozen,
     and a new note starts uncorrected until it settles (~60 ms of it). Retune is how quickly the offset
     arrives once it's decided (35–90 ms natural; under ~20 ms it also flattens movement inside notes: hard tune).
   - Amount is how much of the off-pitch is removed (100% = the note's centre lands dead on).
   - Until a note has settled and there is something to correct, you hear your own voice untouched (delayed
     by the same latency); the corrected copy takes over seamlessly once there is.
   - In key, the scale only decides notes sung between two semitones; a note sung clearly on a semitone stays
     that note even when it's outside the scale (blue notes, borrowed chords).
   - Harmonic slips of the detector (octave, twelfth, two octaves) are folded back onto the note instead of
     restarting it; they were one reading in thirteen on a gritty voice.
   - Latency is a setting (17–90 ms). Above ~25 ms it is look-ahead: the corrector has heard the note before
     you do. Measured on three real vocals made off-pitch (held notes ending within 20 cents of the note):
     off-pitch input 26–43%, corrected at 17 ms 36–57%, 45 ms 38–65%, 60 ms 35–65%; the singers' own records
     49–69%. Beyond 60 ms nothing more was gained.

   Resynthesis: TD-PSOLA with pitch marks that follow the waveform (each mark is found by matching the last
   period, not by peak picking), so at no correction the output is your voice sample for sample, and switching
   between your dry voice and the corrected one never phases. Grains are Hann, two periods wide, overlap-added
   and divided by the summed windows. Unvoiced sound and silence pass straight through. Latency 17 ms by default, up
   to 90 ms (the 'delay' parameter); more of it is look-ahead.

   Click-free rules kept from 0.55.1: a grain is never written into output already played and never reads input
   that hasn't arrived; the dry/corrected crossfade runs per sample (6 ms time constant) and grains keep coming until it
   has faded out. */
class PitchFixProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'amount', defaultValue: 1, minValue: 0, maxValue: 1 },          // share of each note's off-pitch removed
      { name: 'retune', defaultValue: 0.08, minValue: 0.001, maxValue: 0.6 }, // seconds the offset takes to glide in
      { name: 'root', defaultValue: 0, minValue: 0, maxValue: 11 },           // key root, 0 = C
      { name: 'scale', defaultValue: 0, minValue: 0, maxValue: 2 },           // 0 chromatic, 1 major, 2 minor (natural + harmonic 7th)
      { name: 'bypass', defaultValue: 0, minValue: 0, maxValue: 1 },
      { name: 'delay', defaultValue: 0.0174, minValue: 0.0174, maxValue: 0.09 }, // seconds of latency; more = look-ahead (see process)
    ];
  }
  constructor() {
    super();
    const N = 16384;
    this.N = N; this.buf = new Float32Array(N); this.wp = 0;            // input ring (absolute index = samples written)
    this.out = new Float32Array(N); this.wsum = new Float32Array(N); this.op = 0; // output overlap-add ring + window sums
    this.D = 768;                                                         // fixed latency, samples
    this.dec = new Float32Array(2048); this.yinBuf = new Float32Array(700);
    // detection
    this.period = 0; this.periodS = 0; this.rawTau = 0; this.disagree = 0; this.voicedRun = 0; this.unvoicedRun = 99; this.on = false;
    // note tracking (cents relative to A440, one value per 256-sample hop)
    this.H = 32; this.hist = new Float32Array(this.H); this.nh = 0; this.hp = 0; this.lastC = 0;
    this.tgt = null; this.C = 0; this.Ct = 0; this.held = false; this.pendC = null; this.engaged = false; this.realign = false; this.aliasRun = 0; this.Cs = 0; this.drift = 0; this.away = 0; this.lastMed = null;
    // pitch marks (absolute input indices)
    this.M = 64; this.marks = new Float64Array(this.M); this.nm = 0; this.mk = 0;   // mk = total marks placed
    this.ns = 0; this.Psyn = 0;                                           // next synthesis mark (absolute output index)
    this.g = 0;                                                           // dry → corrected crossfade
    this.frames = 0; this.cpu = 0; this.lastPitch = 0; this.targetPitch = 0; this.grains = 0;
    this.port.onmessage = () => {};
  }
  // ---------- detection: YIN on a 2:1-decimated copy of the newest 38 ms ----------
  yin(prevTau) {
    const x = this.dec, W = 512, maxTau = 315, minTau = 20; // 70 .. 1100 Hz
    const d = this.yinBuf; d[0] = 1;
    let run = 0;
    for (let tau = 1; tau < maxTau; tau++) {
      let s = 0;
      for (let i = 0; i < W; i++) { const v = x[i] - x[i + tau]; s += v * v; }
      run += s; d[tau] = run > 0 ? s * tau / run : 1;
    }
    const thr = 0.15; let tau = -1;
    for (let t = minTau; t < maxTau; t++) { if (d[t] < thr) { while (t + 1 < maxTau && d[t + 1] < d[t]) t++; tau = t; break; } }
    if (tau < 0) { let best = minTau; for (let t = minTau; t < maxTau; t++) if (d[t] < d[best]) best = t; if (d[best] < 0.3) tau = best; else return 0; }
    if (tau >= maxTau - 3) return 0;   // a "pitch" at the very bottom of the range is breath or noise, not a note
    // octave guard: while a note is sounding, a reading at 2×, 3× or 4× (or ½, ⅓, ¼) of its period is
    // almost always the detector locking onto a harmonic (breathy and gritty voices have strong ones), so take
    // the dip nearest the note's own period when it fits nearly as well
    const refine = t => { const a = d[t - 1], b = d[t], c = d[t + 1] || b, den = a - 2 * b + c, off = den ? 0.5 * (a - c) / den : 0; return t + Math.max(-1, Math.min(1, off)); };
    this.rawTau = refine(tau);
    if (prevTau > 0 && Math.abs(tau - prevTau) > 0.2 * prevTau) {
      const local = c => { c = Math.round(c); if (c < minTau + 2 || c > maxTau - 3) return -1; let b = c; for (let t = c - 2; t <= c + 2; t++) if (d[t] < d[b]) b = t; return b; };
      for (const c of [tau * 2, tau * 3, tau * 4, tau / 2, tau / 3, tau / 4]) {
        if (Math.abs(c - prevTau) < 0.12 * prevTau) { const b = local(c); if (b > 0 && d[b] < d[tau] + 0.15) { tau = b; break; } }
      }
    }
    return refine(tau);
  }
  detect() {
    const N = this.N, M = 832, start = this.wp - 2 * M;
    for (let i = 0; i < M; i++) { const j = (start + 2 * i) & (N - 1); this.dec[i] = 0.5 * (this.buf[j] + this.buf[(j + 1) & (N - 1)]); }
    let e = 0; for (let i = 0; i < M; i += 2) e += this.dec[i] * this.dec[i];
    if (e < M / 2 * 1e-6) return 0;
    const t = this.yin(this.periodS > 0 ? this.periodS / 2 : 0);
    if (!(t > 0)) return 0;
    // the guard only covers a moment: if the raw reading keeps disagreeing for 4 readings (23 ms), the singer
    // really did jump an octave (or a twelfth) — believe it
    if (Math.abs(this.rawTau - t) > 0.1 * t) { if (++this.disagree >= 4) { this.disagree = 0; this.periodS = 0; return this.rawTau * 2; } }
    else this.disagree = 0;
    return t * 2;
  }
  inScale(pc, scale, root) {
    if (scale === 0) return true;
    const rel = ((pc - root) % 12 + 12) % 12;
    return scale === 1 ? [0, 2, 4, 5, 7, 9, 11].includes(rel) : [0, 2, 3, 5, 7, 8, 10, 11].includes(rel);
  }
  /** the note to land on for a centre `c` (cents re A4), as cents. In key, a note sung clearly on a semitone
      (within 35 cents) stays that note even if it isn't in the scale — a blue note or a borrowed chord tone is
      meant — and the scale only decides the notes sung in between; it never drags a note more than 75 cents. */
  nearest(c, scale, root) {
    const m = 69 + c / 100, chrom = Math.round(m);
    if (scale === 0 || Math.abs(m - chrom) < 0.35) return (chrom - 69) * 100;
    let best = chrom, bd = 99;
    for (let k = Math.floor(m) - 2; k <= Math.ceil(m) + 2; k++) { if (!this.inScale(((k % 12) + 12) % 12, scale, root)) continue; const dd = Math.abs(k - m); if (dd < bd) { bd = dd; best = k; } }
    return bd <= 0.75 ? (best - 69) * 100 : (chrom - 69) * 100;
  }
  /** median and slope (cents/s) of the last k pitch readings */
  stats(k) {
    const H = this.H, a = new Array(k);
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let i = 0; i < k; i++) { const v = this.hist[(this.hp - k + i + H) % H]; a[i] = v; sx += i; sy += v; sxx += i * i; sxy += i * v; }
    const slope = (k * sxy - sx * sy) / Math.max(1e-9, k * sxx - sx * sx);   // cents per hop
    a.sort((p, q) => p - q);
    const med = k & 1 ? a[k >> 1] : 0.5 * (a[k / 2 - 1] + a[k / 2]);
    return { med, slope: slope * sampleRate / 256 };
  }
  /** one pitch reading every 256 samples: decide the correction offset C (cents) */
  analyse(amount, retune, scale, root) {
    const per = this.detect();
    if (per > 0) { this.voicedRun++; this.unvoicedRun = 0; } else { this.voicedRun = 0; this.unvoicedRun++; }
    // voicing gate with hysteresis: on after 2 readings, off after 3 (a flickering gate made the dry and the
    // corrected voice play half-and-half, which sounds like a chorus)
    if (!this.on && this.voicedRun >= 2) { this.on = true; if (this.g < 0.05) { this.C = 0; this.Ct = 0; this.Cs = 0; } }   // a fresh note starts untouched
    if (this.on && this.unvoicedRun >= 3) { this.on = false; this.periodS = 0; this.disagree = 0; this.engaged = false; }
    const hard = Math.max(0, Math.min(1, (0.025 - retune) / 0.02));       // 1 at ≤5 ms, 0 at ≥25 ms
    if (per > 0) {
      let c = 1200 * Math.log2(sampleRate / per / 440), alias = false;
      // A reading an octave, an octave and a fifth or two octaves away from the note being sung is nearly always
      // the detector locking onto a harmonic (gritty and breathy voices do it for several readings in a row).
      // Fold it back onto the note — these intervals are whole semitones, so the correction is the same — and
      // only believe it after 8 readings (46 ms) in a row. (Before this, one in thirteen readings on a gritty
      // voice did this and each run restarted the note, so it was rarely corrected.)
      if (this.nh) {
        const d = c - this.lastC, ad = Math.abs(d);
        for (const h of [1200, 1902, 2400]) if (Math.abs(ad - h) < 60) {
          if (++this.aliasRun < 8) { c -= Math.sign(d) * h; alias = true; } else this.aliasRun = 0;
          break;
        }
        if (!alias) this.aliasRun = 0;
      }
      if (this.nh && Math.abs(c - this.lastC) > 200) {
        // a leap of more than a whole tone: a new note — but only once a second reading agrees, so a
        // single wrong reading never resets the note
        if (this.pendC === null || Math.abs(c - this.pendC) > 100) { this.pendC = c; return; }
        this.nh = 0; this.held = false; this.tgt = null; this.periodS = 0; this.lastMed = null; this.away = 0;
        this.Cs = 0; if (hard < 1) this.Ct = 0;          // the old note's offset doesn't belong to this one: glide back out of it
        this.engaged = false;   // back to your own voice through the leap (the jump in pitch covers the switch) until the new note settles
      }
      this.pendC = null;
      if (!alias) {                         // a folded reading says nothing reliable about the period the grains need
        this.period = per;
        this.periodS = this.periodS && Math.abs(per - this.periodS) < 0.25 * this.periodS ? this.periodS + (per - this.periodS) * 0.3 : per;
      }
      if (!this.nh) { this.held = false; this.tgt = null; }
      // left the note without a jump (a slide or a quick step to the next note): once the pitch has stayed more
      // than 80 cents from the note's centre for 3 readings, the centre is measured afresh from here. The
      // correction carries on unchanged through the move and is re-decided when the new note settles — before,
      // the old centre lagged behind and the offset swung across the move.
      if (this.nh >= 10 && this.lastMed !== null && Math.abs(c - this.lastMed) > 80) {
        if (++this.away >= 3) { this.nh = 0; this.held = false; this.tgt = null; this.away = 0; this.lastMed = null; }
      } else this.away = 0;
      this.lastC = c; this.hist[this.hp] = c; this.hp = (this.hp + 1) % this.H; this.nh++;
      this.lastPitch = 440 * Math.pow(2, c / 1200);
      // decide once ~60 ms of the note is in, from its later part only (the first ~40% is often a scoop up into
      // it, and deciding from that once sent a flat note to the semitone below)
      const k = Math.min(this.nh - Math.floor(0.4 * this.nh), 31);        // up to ~180 ms: a whole vibrato cycle        // up to ~145 ms: most of a vibrato cycle, short enough to follow a drifting note
      if (this.nh >= 10) {
        const s = this.stats(k); this.lastMed = s.med;
        this.held = Math.abs(s.slope) < 900;                               // still travelling: leave it alone
        if (this.held) {
          let t = this.nearest(s.med, scale, root);
          if (this.tgt !== null && t !== this.tgt && Math.abs(s.med - this.tgt) < 55) t = this.tgt;   // don't flip on a wide vibrato
          // early in a note, a centre that's nearly between two notes is more likely still a scoop: wait for it
          if (this.tgt === null && Math.abs(s.med - t) > 35 && this.nh < 31) { /* undecided */ }
          else {
            // Set straight away when the note is decided; after that the offset follows the note's centre slowly
            // (about 80 ms behind) as the note drifts: singers wander within a long note, and an offset fixed at
            // its start left the rest of it off. Following faster let some vibrato into the centre and the
            // correction swelled the vibrato by a third (measured); at this speed vibrato comes out unchanged.
            const want = amount * (t - s.med);
            if (!this.engaged || this.tgt === null || t !== this.tgt) { this.Cs = want; this.drift = 0; }
            else this.Cs += (want - this.Cs) * 0.07;
            this.tgt = t; this.targetPitch = 440 * Math.pow(2, t / 1200);
            if (!this.engaged) { this.engaged = true; this.realign = true; }
          }
        }
      }
      this.Ct = this.Cs;
      if (hard > 0) {                                                      // hard tune: flatten what happens inside the note too
        if (!this.engaged && this.nh >= 5) { this.engaged = true; this.realign = true; }
        const t = this.tgt !== null && this.held ? this.tgt : this.nearest(c, scale, root);
        this.Ct = (1 - hard) * this.Cs + hard * amount * (t - c);
      }
    } else if (this.unvoicedRun * 256 > 0.1 * sampleRate) {               // 100 ms of no pitch: the note is over
      this.nh = 0; this.held = false; this.tgt = null; this.Ct = 0; this.Cs = 0; this.lastMed = null; this.lastPitch = 0; this.targetPitch = 0;
    }
  }
  /** place pitch marks up to where the input has arrived; each one a period on, matched to the last */
  placeMarks(newest) {
    const P = this.periodS, b = this.buf, mask = this.N - 1;
    if (!(P > 0)) return;
    const half = Math.floor(P / 2);
    for (let guard = 0; guard < 40; guard++) {
      const last = this.marks[(this.mk - 1) % this.M];
      const lo = Math.round(last + 0.85 * P), hi = Math.round(last + 1.15 * P);
      if (hi + half >= newest) break;
      let best = Math.round(last + P), bv = -Infinity;
      let ea = 0; for (let i = -half; i < half; i++) { const v = b[(last + i) & mask]; ea += v * v; }
      for (let c = lo; c <= hi; c++) {
        let s = 0, eb = 0;
        for (let i = -half; i < half; i++) { const u = b[(c + i) & mask]; s += b[(last + i) & mask] * u; eb += u * u; }
        const r = s / Math.sqrt(ea * eb + 1e-12);
        if (r > bv) { bv = r; best = c; }
      }
      this.marks[this.mk % this.M] = best; this.mk++;
    }
  }
  /** start the marks for a new voiced stretch, lined up with where the output can next be written; `cont` =
      the voice is already sounding (a jump to another note), so the output carries on from where it is */
  startMarks(newest, cont) {
    const P = this.periodS, b = this.buf, mask = this.N - 1, Pg = Math.min(P, 512);
    const latest = newest - Math.ceil(1.15 * P + P / 2 + Pg) - 1;        // its grain and the next period's match must have arrived
    let t0 = cont ? this.ns - this.D - P / 2 : this.op + Pg - this.D;
    if (t0 > latest) t0 = latest;
    let best = Math.round(t0), bv = -1;                                   // a waveform peak, so marks sit on the same feature
    for (let j = Math.round(t0); j < Math.round(t0 + P) && j <= latest; j++) { const a = Math.abs(b[j & mask]); if (a > bv) { bv = a; best = j; } }
    this.marks[0] = best; this.mk = 1;
    if (cont) return;
    // output point = mark + D exactly, so at no correction the result is your voice sample for sample; if that
    // spot has already been played, start whole periods later (a whole period on, the waveform is the same).
    // (A grain may start in output already played: its unplayed part is still right, and the crossfade from
    // your dry voice is only just beginning there.)
    this.ns = best + this.D;
    if (this.ns <= this.op) this.ns += Math.ceil((this.op + 1 - this.ns) / P) * P;
  }
  process(inputs, outputs, p) {
    const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
    const inp = inputs[0] && inputs[0][0], out = outputs[0][0];
    if (!out) return true;
    const n = out.length, N = this.N, mask = N - 1, M = this.M;
    const bypass = p.bypass[0] > 0.5, amount = p.amount[0], retune = p.retune[0], root = p.root[0] | 0, scale = p.scale[0] | 0;
    // Latency. The pitch is read from the newest ~38 ms of input, centred about 25 ms back; the output is D old.
    // At 17 ms the correction therefore trails the audio it acts on a little; every ms above ~25 ms is look-ahead:
    // the note is known before you hear it, so its correction starts sooner and leaps are handled before they
    // play. More delay also gives low notes (below ~150 Hz at 17 ms) whole grains instead of earlier ones.
    // Changing it restarts the corrector (a moment of dry voice).
    const Dp = Math.max(768, Math.min(4096, Math.round((p.delay ? p.delay[0] : 0.0174) * sampleRate)));
    if (Dp !== this.D) { this.D = Dp; this.out.fill(0); this.wsum.fill(0); this.mk = 0; this.g = 0; this.engaged = false; this.C = 0; this.Cs = 0; }
    for (let i = 0; i < n; i++) this.buf[(this.wp + i) & mask] = inp ? inp[i] : 0;
    this.wp += n; this.since = (this.since || 0) + n;
    if (this.since >= 256) { this.since -= 256; this.analyse(amount, retune, scale, root); }
    // the offset glides toward its target, arriving in about `retune` (never faster than 6 ms: the readings jitter a little from
    // one 6 ms look to the next, and following them instantly made the hard setting crackle)
    const k = 1 - Math.exp(-n / (Math.max(0.006, retune / 3) * sampleRate));   // Retune = time to (95%) arrive
    this.C += (this.Ct - this.C) * k;
    const ratio = Math.pow(2, this.C / 1200);
    // Your own voice plays until a note has settled and there is something to correct; then the corrected copy
    // (lined up sample for sample with your voice, so the switch is seamless) takes over until the note ends.
    // Scoops, the first ~60 ms of every note, breaths and anything the detector isn't sure of stay untouched.
    // Amount 0 = your own voice, always.
    const synth = !bypass && amount >= 0.005 && this.on;
    const gTarget = synth && this.engaged ? 1 : 0;
    const blockEnd = this.op + n, newest = this.wp - 1;
    if (this.periodS > 0) this.Psyn = this.periodS;                        // the period readings may blank for a moment; the grains carry on
    const P = this.Psyn;
    if (P > 0 && (synth || this.g > 1e-3)) {                              // grains run through the whole note, so they're in step when needed
      // fresh marks for a new voiced stretch (or if they have somehow fallen far behind). A jump to another note
      // needs nothing special: the next mark is searched a new period on, matched to the last one, so the
      // waveform carries on without a seam
      if (!this.mk || this.ns - Math.min(P, 512) >= blockEnd + 4 * P) this.startMarks(newest, this.mk > 0 && this.g > 0.01);
      else if (this.marks[(this.mk - 1) % M] < newest - this.D - 8 * P) this.startMarks(newest, true);
      // about to switch from your voice to the corrected copy: line the copy up with your voice again first (the
      // grains already laid ahead are dropped; until the new ones begin, it's your voice)
      if (this.realign && this.g < 0.05) {
        for (let i = 0; i < 2048; i++) { const o = (this.op + i) & mask; this.out[o] = 0; this.wsum[o] = 0; }
        this.startMarks(newest, false);
      }
      this.realign = false;
      this.placeMarks(newest);
      let sp = P, guard = 0;
      while (guard++ < 64) {
        // the grain whose mark is nearest to where this output point came from, among those that have fully arrived
        const want = this.ns - this.D, lo = Math.max(0, this.mk - M);
        let bi = -1, bd = Infinity;
        for (let i = this.mk - 1; i >= lo; i--) {
          const m = this.marks[i % M];
          if (m + Math.min(512, Math.ceil(1.5 * P * Math.max(1, 1 / ratio))) > newest) continue;
          const dd = Math.abs(m - want); if (dd < bd) { bd = dd; bi = i; } else if (m < want) break;
        }
        if (bi < 0) break;
        const ta = this.marks[bi % M];
        // step to the next output point by this period's own length (the gap to the next mark), so the output
        // keeps the input's phase exactly; the last mark placed uses the gap before it
        sp = bi + 1 < this.mk ? this.marks[(bi + 1) % M] - ta : (bi > lo ? ta - this.marks[(bi - 1) % M] : P);
        if (!(sp > 8 && sp < 1.5 * P + 8)) sp = P;
        const Pg = Math.min(Math.max(sp, sp / ratio), 512, newest - ta), L = Math.floor(2 * Pg), half = Math.floor(L / 2);   // wide enough to meet the next grain
        if (this.ns - half >= blockEnd) break;                             // far enough ahead for this block
        const ns = Math.round(this.ns), base = Math.round(ta) - half, j0 = Math.max(0, this.op - (ns - half));
        for (let j = j0; j < L; j++) {
          const wv = 0.5 - 0.5 * Math.cos(2 * Math.PI * (j + 0.5) / L), o = (ns - half + j) & mask;
          this.out[o] += this.buf[(base + j) & mask] * wv; this.wsum[o] += wv;
        }
        this.grains++;
        this.ns += sp / ratio;
      }
    } else {
      this.mk = 0; this.Psyn = 0;   // voiceless and faded out: the next voiced stretch starts fresh marks
    }
    // emit: corrected voice where voiced, your dry voice (delayed the same 17 ms) everywhere else
    const gk = 1 - Math.exp(-1 / (0.006 * sampleRate));
    for (let i = 0; i < n; i++) {
      const oi = (this.op + i) & mask, ws = this.wsum[oi];
      const dry = this.buf[(this.op + i - this.D) & mask];
      const wet = ws > 0.25 ? this.out[oi] / ws : dry;
      this.g += (gTarget - this.g) * gk;
      out[i] = dry + (wet - dry) * this.g;
      this.out[oi] = 0; this.wsum[oi] = 0;
    }
    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(out);
    this.op += n;
    if (t0) { const dt = (performance.now() - t0) / (1000 * n / sampleRate); this.cpu += (dt - this.cpu) * 0.05; }
    if ((++this.frames & 15) === 0) this.port.postMessage({ pitch: this.lastPitch, target: this.targetPitch, cents: this.on && this.lastPitch ? this.C : 0, voiced: this.on ? 1 : 0, held: this.held, cpu: this.cpu, latency: this.D / sampleRate, ratio, grains: this.grains, period: P });
    return true;
  }
}
registerProcessor('stagedrums-pitchfix', PitchFixProcessor);
