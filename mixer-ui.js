/* StageDrums — mixer panel UI (channel strips, meters, presets, device pickers). */
(function (global) {
  'use strict';
  const SD = global.StageDrums;
  const LS = 'stagedrums.mixer';
  // The mic-effects switch and amount are a property of the room and the night, not of a song or of a
  // mixer snapshot — a song must never be able to switch effects onto your voice by loading.
  const LSV = 'stagedrums.vox';
  const SCARLETT = /focusrite|scarlett|clarett/i;
  const fmtBacking = v => v <= -60 ? 'off' : `${v > 0 ? '+' : ''}${v} dB`;
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function setupMixerUI(ctx, kit) {
    const mixer = new SD.Mixer(ctx);
    let ready = false, raf = null;
    mixer.attachDrums(kit); // from the start, so the StageDrums fader works before the mixer is ever opened
    const picked = { input: false, output: false }; // you chose a device by hand since the page opened
    const panel = $('mixerPanel'), strips = $('strips');
    const saved = JSON.parse(localStorage.getItem(LS) || 'null');
    if (saved && saved.master && saved.master.backing != null) mixer.setBacking(saved.master.backing);
    // The base mixer is what every song gets unless it has its own snapshot. While a song's snapshot is
    // in force, edits go to the song (through app.js) and the base is left alone.
    const hooks = { perSong: () => false, saveSong: () => {}, songLabel: () => '' };
    // (a copy: serialize() hands back the live channel settings, and the filter may swap a song's pitch fix back out)
    const saveBase = () => { const snap = JSON.parse(JSON.stringify(Object.assign(mixer.serialize(), { auto: $('mixAuto').checked, autoStart: $('mixAuto').checked })));
      localStorage.setItem(LS, JSON.stringify(hooks.filterBase ? hooks.filterBase(snap) : snap)); };
    const save = () => { if (hooks.perSong()) hooks.saveSong(mixer.serialize()); else saveBase(); renderPerSong(); };
    const baseSnapshot = () => { try { return JSON.parse(localStorage.getItem(LS) || 'null'); } catch { return null; } };
    function renderPerSong() {
      const on = hooks.perSong(); const el = $('mixPerSong'), info = $('mixPerSongInfo'); if (!el) return;
      el.checked = on; info.textContent = on ? `${hooks.songLabel()} has its own mixer — changes save to this song only` : `${hooks.songLabel() || 'This song'} uses the base mixer`;
    }

    async function ensureReady() {
      if (ready) return; ready = true;
      await mixer.init();
      if (saved) mixer.load(saved);
      // once: guitar channels you already have get noise reduction at 50% (new guitar presets include it)
      try { if (!localStorage.getItem('stagedrums.nrInit')) {
        for (const ch of mixer.channels) if (ch.s.nr == null || ch.s.nr === 0) { if (/guit|gtr|acoustic/i.test(ch.s.name || '') || /acoustic|electric/.test(ch.s.preset || '')) { ch.s.nr = 0.5; ch.apply(); } }
        localStorage.setItem('stagedrums.nrInit', '1'); saveBase();
      } } catch (e) {}
      // once, for the rebuilt pitch fix (0.56.1): carry the base mixer's pitch numbers over to their new meaning
      try { if (!localStorage.getItem('stagedrums.pitchV2')) {
        for (const ch of mixer.channels) { const s = ch.s, a = +s.pitchAmount, r = +s.pitchRetune;
          if (a > 0) s.pitchAmount = a >= 0.7 ? 1 : a >= 0.6 ? 0.9 : 0.85;
          if (r >= 0.025) s.pitchRetune = Math.min(0.09, Math.max(0.04, Math.round(r * 600) / 1000)); ch.apply(); }
        localStorage.setItem('stagedrums.pitchV2', '1'); saveBase();
      } } catch (e) {}
      // once (0.58.2): pitch fix at 35% amount, 140 ms retune and a 30 ms delay on the base mixer
      try { if (!localStorage.getItem('stagedrums.pitchV3')) {
        for (const ch of mixer.channels) { const s = ch.s; if (+s.pitchAmount > 0) s.pitchAmount = 0.35; s.pitchRetune = 0.14; s.pitchDelay = 0.03; ch.apply(); }
        localStorage.setItem('stagedrums.pitchV3', '1'); saveBase();
      } } catch (e) {}
      // once (0.62.2): pitch fix off by default on the base mixer (amount and retune kept for when it is ticked)
      try { if (!localStorage.getItem('stagedrums.pitchV4')) {
        for (const ch of mixer.channels) { ch.s.pitchOn = false; ch.apply(); }
        localStorage.setItem('stagedrums.pitchV4', '1'); saveBase();
      } } catch (e) {}
      loadVox();
      if (!mixer.channels.length) { mixer.addChannel({ name: 'Vocal', input: 0, preset: 'vocal' }).setPreset('vocal'); mixer.addChannel({ name: 'Guitar', input: 1, preset: 'electric' }).setPreset('electric'); }
      $('mixBacking').value = mixer.masterSettings.backing || 0; $('mixBackingV').textContent = fmtBacking(mixer.masterSettings.backing || 0);
      $('mixMaster').value = mixer.masterSettings.master; $('mixRevDecay').value = mixer.masterSettings.revDecay; $('mixRevReturn').value = mixer.masterSettings.revReturn; $('mixRevTone').value = mixer.masterSettings.revTone;
      renderStrips(); renderVox();
      if (hooks.onReady) hooks.onReady(); // the song that's loaded may have its own mixer
    }

    async function refreshDevices() {
      try {
        const { inputs, outputs } = await mixer.listDevices();
        const inSel = $('mixInput'), outSel = $('mixOutput');
        inSel.innerHTML = inputs.map(d => `<option value="${d.deviceId}">${esc(d.label || 'Audio input')}</option>`).join('') || '<option value="">(allow microphone access to list devices)</option>';
        outSel.innerHTML = '<option value="">System default output</option>' + outputs.map(d => `<option value="${d.deviceId}">${esc(d.label || 'Audio output')}</option>`).join('');
        if (mixer.masterSettings.inputId) inSel.value = mixer.masterSettings.inputId;
        if (mixer.masterSettings.outputId) outSel.value = mixer.masterSettings.outputId;
        // The Scarlett wins whenever it's plugged in, for both input and output, unless you picked something
        // else since this page opened. (Chrome lists "Default - …" aliases too; take the device itself.)
        const scarlett = list => list.find(d => SCARLETT.test(d.label) && d.deviceId !== 'default' && d.deviceId !== 'communications') || list.find(d => SCARLETT.test(d.label));
        const fi = scarlett(inputs), fo = scarlett(outputs);
        if (fi && !picked.input) inSel.value = fi.deviceId;
        if (fo && !picked.output) outSel.value = fo.deviceId;
      } catch (e) { $('mixStatus').textContent = 'Cannot list devices: ' + e.message; }
    }

    async function startInterface() {
      await ensureReady();
      if (ctx.state === 'suspended') await ctx.resume();
      $('mixStatus').textContent = 'Opening…';
      try {
        let info = await mixer.openInput($('mixInput').value || undefined);
        await refreshDevices(); // labels appear after permission
        // Until the browser has the microphone, device names are blank, so nothing could be recognised as the
        // Scarlett and whatever was first (the Mac's own mic) got opened. Now the names are there: if the
        // Scarlett is plugged in and what opened isn't it, open the Scarlett instead.
        const want = $('mixInput').value, wantOpt = $('mixInput').selectedOptions[0];
        if (!picked.input && want && wantOpt && SCARLETT.test(wantOpt.textContent) && !SCARLETT.test(info.label || '')) {
          info = await mixer.openInput(want);
        }
        $('mixStatus').textContent = `${info.label || 'Interface'} — ${info.count} input${info.count === 1 ? '' : 's'} @ ${info.sampleRate || ctx.sampleRate} Hz` + (info.count < 3 ? '  (browser gave a stereo pair: channels 1–2)' : '');
        $('mixStatus').className = 'pill ok';
        if ($('mixOutput').value) { try { await mixer.setOutput($('mixOutput').value); } catch (e) { console.warn(e); } }
        renderStrips(); startMeters(); save(); renderVox();
      } catch (e) { $('mixStatus').textContent = 'Could not open input: ' + e.message; $('mixStatus').className = 'pill warn'; }
    }
    function stopInterface() { mixer.closeInput(); $('mixStatus').textContent = 'Interface closed'; $('mixStatus').className = 'pill'; }

    // ---------- strips ----------
    function slider(label, key, min, max, step, fmt) {
      return `<label class="prm"><span>${label}</span><input type="range" data-k="${key}" min="${min}" max="${max}" step="${step}"><b data-v="${key}"></b></label>`;
    }
    const FMT = { trim: v => `${(+v).toFixed(0)} dB`, fader: v => v <= -60 ? '−∞' : `${(+v).toFixed(0)} dB`, pan: v => Math.abs(v) < 0.05 ? 'C' : v < 0 ? `L${Math.round(-v * 100)}` : `R${Math.round(v * 100)}`,
      hpf: v => `${Math.round(v)} Hz`, low: v => `${(+v).toFixed(0)} dB`, mid: v => `${(+v).toFixed(0)} dB`, midHz: v => v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)} Hz`, high: v => `${(+v).toFixed(0)} dB`,
      nr: v => v > 0 ? `${Math.round(v * 100)}%` : 'off', pitchAmount: v => `${Math.round(v * 100)}%`, pitchRetune: v => v < 0.003 ? '0 ms · hard' : v <= 0.02 ? `${Math.round(v * 1000)} ms · robotic` : v >= 0.035 ? `${Math.round(v * 1000)} ms · natural` : `${Math.round(v * 1000)} ms`, gateThr: v => `${(+v).toFixed(0)} dB`, gateRel: v => `${Math.round(v * 1000)} ms`, compThr: v => `${(+v).toFixed(0)} dB`, ratio: v => `${(+v).toFixed(1)}:1`, attack: v => `${Math.round(v * 1000)} ms`, release: v => `${Math.round(v * 1000)} ms`, makeup: v => `+${(+v).toFixed(0)} dB`, rev: v => `${Math.round(v * 100)}%` };
    function stripHtml(ch, i) {
      const inputs = Array.from({ length: Math.max(2, mixer.inputCount || 2) }, (_, n) => `<option value="${n}" ${ch.s.input === n ? 'selected' : ''}>In ${n + 1}</option>`).join('');
      const presets = Object.entries(SD.MixerPresets).map(([k, p]) => `<option value="${k}" ${ch.s.preset === k ? 'selected' : ''}>${p.label}</option>`).join('');
      return `<div class="strip" data-i="${i}">
        <div class="strip-head"><button class="small sfx ${SD.FX && SD.FX.active(ch.s.fx) ? 'on' : ''}" title="Effects on this channel (drive, radio, EQ, reverb…)">fx</button><input class="sname" value="${esc(ch.s.name)}"><button class="small danger srem" title="Remove">✕</button></div>
        <div class="strip-row"><select class="sinput">${inputs}</select><select class="spreset">${presets}</select></div>
        <div class="meter"><div class="lvl"></div><div class="gr"></div><span class="gate-led" title="Gate"></span></div>
        <div class="grp"><div class="grp-title">Input</div>${slider('Trim', 'trim', -20, 20, 1)}${slider('HPF', 'hpf', 20, 400, 5)}<span title="Noise reduction: turns hiss down between notes and in the treble when the playing doesn't cover it. Learns the noise floor by itself; no added delay.">${slider('Noise', 'nr', 0, 1, 0.05)}</span></div>
        <div class="grp"><div class="grp-title">EQ</div>${slider('Low', 'low', -12, 12, 1)}${slider('Mid', 'mid', -12, 12, 1)}${slider('Mid Hz', 'midHz', 200, 8000, 50)}${slider('High', 'high', -12, 12, 1)}</div>
        <div class="grp"><div class="grp-title"><label class="chk"><input type="checkbox" data-k="gateOn"> Gate</label></div>${slider('Thresh', 'gateThr', -80, -10, 1)}${slider('Release', 'gateRel', 0.02, 1, 0.01)}</div>
        <div class="grp"><div class="grp-title"><label class="chk" title="Real-time pitch correction toward the song's key. It moves only the centre of each held note, by one steady amount per note, so your vibrato, scoops, slides and grit stay exactly as you sang them; the start of each note and anything still sliding are left alone. Amount: how much of the off-pitch is removed (100% = dead on; 0% = off). Retune: how quickly a note's correction glides in once it settles (35–90 ms sounds natural). Under 20 ms it also flattens the movement inside notes: the hard-tune effect."><input type="checkbox" data-k="pitchOn"> Pitch fix</label> <span class="pfx-read" title="detected pitch, how far it is being moved, and this corrector's share of the audio thread"></span></div>
          <div class="strip-row"><select class="skey" title="Key to tune to"><option value="-1">follow song</option>${[...'C C# D D# E F F# G G# A A# B'.split(' ')].map((k, n) => `<option value="${n}" ${ch.s.pitchRoot === n ? 'selected' : ''}>${k}</option>`).join('')}</select><select class="sscale" title="Scale"><option value="0" ${ch.s.pitchScale === 0 ? 'selected' : ''}>chromatic</option><option value="1" ${ch.s.pitchScale === 1 ? 'selected' : ''}>major</option><option value="2" ${ch.s.pitchScale === 2 ? 'selected' : ''}>minor</option></select><select class="spdelay" title="Pitch fix delay. More delay lets it hear each note before you do, so notes land in tune more often and sooner: 17 ms is tightest, 30 ms is the default, 60 ms is the most accurate (no gain beyond). It only delays this channel, and only while pitch fix is on.">${[[0.0174, '17 ms'], [0.03, '30 ms'], [0.045, '45 ms'], [0.06, '60 ms']].map(([v, l]) => `<option value="${v}" ${Math.abs((ch.s.pitchDelay || 0.0174) - v) < 0.002 ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
          ${slider('Amount', 'pitchAmount', 0, 1, 0.05)}${slider('Retune', 'pitchRetune', 0, 0.3, 0.005)}</div>
        <div class="grp"><div class="grp-title"><label class="chk" title="Adds automatic makeup gain, as the old browser compressor did (so saved settings sound the same), with no look-ahead delay. Makeup here is extra."><input type="checkbox" data-k="compOn"> Comp</label></div>${slider('Thresh', 'compThr', -50, 0, 1)}${slider('Ratio', 'ratio', 1, 12, 0.5)}${slider('Attack', 'attack', 0.001, 0.1, 0.001)}${slider('Release', 'release', 0.03, 1, 0.01)}${slider('Makeup', 'makeup', 0, 18, 1)}</div>
        <div class="grp"><div class="grp-title">Send / out</div>${slider('Reverb', 'rev', 0, 1, 0.01)}${slider('Pan', 'pan', -1, 1, 0.05)}${slider('Fader', 'fader', -60, 10, 1)}
          <button class="small smute ${ch.s.mute ? 'on' : ''}">Mute</button></div>
      </div>`;
    }
    function renderStrips() {
      strips.innerHTML = mixer.channels.map(stripHtml).join('') + `<button id="addStrip" class="strip add">+ Add channel</button>`;
      mixer.channels.forEach((ch, i) => {
        const el = strips.querySelector(`.strip[data-i="${i}"]`);
        const sync = () => {
          el.querySelectorAll('input[type=range]').forEach(r => { r.value = ch.s[r.dataset.k]; const v = el.querySelector(`[data-v="${r.dataset.k}"]`); if (v) v.textContent = (FMT[r.dataset.k] || (x => x))(+r.value); });
          el.querySelectorAll('input[type=checkbox][data-k]').forEach(c => { c.checked = !!ch.s[c.dataset.k]; });
        };
        sync();
        el.querySelectorAll('input[type=range]').forEach(r => r.oninput = () => { ch.s[r.dataset.k] = +r.value; ch.apply(); const v = el.querySelector(`[data-v="${r.dataset.k}"]`); if (v) v.textContent = (FMT[r.dataset.k] || (x => x))(+r.value); save(); });
        el.querySelectorAll('input[type=checkbox][data-k]').forEach(c => c.onchange = () => { ch.s[c.dataset.k] = c.checked; ch.apply(); save(); renderVox(); });
        el.querySelector('.sname').onchange = e => { ch.s.name = e.target.value; save(); };
        el.querySelector('.sinput').onchange = e => { mixer.setInput(ch, +e.target.value); save(); };
        el.querySelector('.spreset').onchange = e => { ch.setPreset(e.target.value); sync(); save(); renderVox(); };
        el.querySelector('.skey').onchange = e => { ch.s.pitchRoot = +e.target.value; ch.apply(); save(); };
        el.querySelector('.sscale').onchange = e => { ch.s.pitchScale = +e.target.value; ch.apply(); save(); };
        el.querySelector('.spdelay').onchange = e => { ch.s.pitchDelay = +e.target.value; ch.apply(); save(); };
        el.querySelector('.smute').onclick = e => { ch.s.mute = !ch.s.mute; ch.apply(); e.target.classList.toggle('on', ch.s.mute); save(); };
        el.querySelector('.srem').onclick = () => { if (confirm(`Remove ${ch.s.name}?`)) { mixer.removeChannel(ch); renderStrips(); save(); } };
        el.querySelector('.sfx').onclick = () => { if (!SD.openFxFor) return; SD.openFxFor({ label: ch.s.name + (ch.s.voice ? ' (live) — every song' : ' (live)'), everyday: !!ch.s.voice,
          get: () => ch.s.fx, set: sp => { ch.setFX(sp); save(); }, live: sp => ch.setFX(sp),
          onClose: () => { el.querySelector('.sfx').classList.toggle('on', !!(SD.FX && SD.FX.active(ch.s.fx))); } }); };
      });
      $('addStrip').onclick = () => { const n = mixer.channels.length; mixer.addChannel({ name: `Ch ${n + 1}`, input: Math.min(n, Math.max(1, mixer.inputCount - 1)) }); renderStrips(); save(); };
    }

    // ---------- meters ----------
    function startMeters() {
      if (raf) return;
      const tick = () => {
        raf = null;
        if (panel.hidden) return;
        mixer.channels.forEach((ch, i) => {
          const el = strips.querySelector(`.strip[data-i="${i}"]`); if (!el) return;
          const m = ch.readMeter();
          el.querySelector('.lvl').style.width = `${Math.max(0, Math.min(100, (m.level + 60) / 60 * 100))}%`;
          el.querySelector('.lvl').classList.toggle('hot', m.level > -3);
          el.querySelector('.gr').style.width = `${Math.max(0, Math.min(100, -m.reduction / 24 * 100))}%`;
          el.querySelector('.gate-led').classList.toggle('open', !ch.s.gateOn || m.gateOpen);
          const ps = ch.pitchState, pr = el.querySelector('.pfx-read');
          if (pr) pr.textContent = ch.s.pitchOn ? (ps.pitch ? `${ps.pitch.toFixed(0)} Hz ${ps.cents >= 0 ? '+' : ''}${ps.cents.toFixed(0)}¢ · ${Math.round(ps.latency * 1000)} ms` : `— · ${Math.round(ps.latency * 1000)} ms`) : '';
        });
        const mm = mixer.readMaster();
        $('masterLvl').style.width = `${Math.max(0, Math.min(100, (mm.level + 60) / 60 * 100))}%`;
        $('masterLvl').classList.toggle('hot', mm.level > -1);
        const bl = mixer.readBacking(); $('backingLvl').style.width = `${Math.max(0, Math.min(100, (bl + 60) / 60 * 100))}%`; $('backingLvl').classList.toggle('hot', bl > -1);
        $('masterGr').style.width = `${Math.max(0, Math.min(100, -mm.reduction / 12 * 100))}%`;
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    }

    // ---------- panel controls ----------
    $('btnMixer').onclick = async () => {
      panel.hidden = !panel.hidden;
      if (!panel.hidden) { await ensureReady(); await refreshDevices(); startMeters(); }
    };
    $('mixClose').onclick = () => { panel.hidden = true; };
    $('mixStart').onclick = startInterface;
    $('mixStop').onclick = stopInterface;
    $('mixOutput').onchange = async () => { picked.output = true; try { await ensureReady(); await mixer.setOutput($('mixOutput').value); save(); } catch (e) { alert(e.message); } };
    $('mixInput').onchange = () => { picked.input = true; if (mixer.stream) startInterface(); };
    $('mixBacking').oninput = () => { const v = +$('mixBacking').value; mixer.setBacking(v); $('mixBackingV').textContent = fmtBacking(v); save(); };
    $('mixMaster').oninput = () => { mixer.setMaster(+$('mixMaster').value); $('mixMasterV').textContent = `${$('mixMaster').value} dB`; save(); };
    $('mixRevDecay').oninput = () => { mixer.setReverb({ revDecay: +$('mixRevDecay').value }); $('mixRevDecayV').textContent = `${(+$('mixRevDecay').value).toFixed(1)} s`; save(); };
    $('mixRevReturn').oninput = () => { mixer.setReverb({ revReturn: +$('mixRevReturn').value }); $('mixRevReturnV').textContent = `${$('mixRevReturn').value} dB`; save(); };
    $('mixRevTone').oninput = () => { mixer.setReverb({ revTone: +$('mixRevTone').value }); $('mixRevToneV').textContent = `${Math.round($('mixRevTone').value / 100) / 10}k`; save(); };
    // Auto-start is on unless you've switched it off (older saves stored a never-touched box as false, so a
    // separate key remembers an explicit choice).
    const autoOn = saved && saved.autoStart != null ? !!saved.autoStart : true;
    $('mixAuto').checked = autoOn; $('mixAuto').onchange = save;
    // Point everything (backing tracks included — it's one audio context) at the Scarlett as soon as the
    // page opens, before anyone touches the mixer. Device names are only visible once the browser has been
    // allowed the microphone, which it remembers for this page after the first time.
    if (navigator.mediaDevices) refreshDevices().then(async () => {
      const o = $('mixOutput'), opt = o.selectedOptions[0];
      if (o.value && opt && SCARLETT.test(opt.textContent)) { try { await mixer.setOutput(o.value); } catch (e) { console.warn(e); } }
    });
    // plugged in (or back in) after the page opened: move to it, unless you've picked something by hand
    if (navigator.mediaDevices) navigator.mediaDevices.addEventListener('devicechange', async () => {
      const inBefore = $('mixInput').value, outBefore = $('mixOutput').value;
      await refreshDevices();
      const o = $('mixOutput'), oo = o.selectedOptions[0];
      if (!picked.output && o.value && o.value !== outBefore && oo && SCARLETT.test(oo.textContent)) { try { await mixer.setOutput(o.value); } catch (e) { console.warn(e); } }
      const i = $('mixInput'), io = i.selectedOptions[0];
      if (!picked.input && mixer.stream && i.value && i.value !== inBefore && io && SCARLETT.test(io.textContent) && !SCARLETT.test(mixer.inputLabel || '')) startInterface();
    });
    if (autoOn && navigator.mediaDevices) {
      // auto-start after the first user gesture (audio needs one anyway)
      // (a foot-pedal press counts as that gesture too, so the first Play from the pedal opens the Scarlett)
      const once = async () => { document.removeEventListener('pointerdown', once); document.removeEventListener('keydown', once); try { await startInterface(); } catch {} };
      document.addEventListener('pointerdown', once); document.addEventListener('keydown', once);
    }
    // per-song mixer: app.js drives these
    // ---------- mic effects: the master switch, the amount, and what the mic is costing you ----------
    function saveVox() { try { localStorage.setItem(LSV, JSON.stringify({ on: mixer.voxOn, amount: mixer.voxAmount })); } catch {} }
    function loadVox() {
      try { const v = JSON.parse(localStorage.getItem(LSV) || 'null'); if (v) { mixer.voxOn = !!v.on; mixer.voxAmount = v.amount == null ? 0.7 : v.amount; } } catch {}
    }
    function renderVox() {
      const sw = $('mixVoxOn'), amt = $('mixVoxAmt'), lat = $('mixVoxLatency');
      if (!sw) return;
      sw.checked = !!mixer.voxOn; amt.value = mixer.voxAmount; $('mixVoxAmtV').textContent = Math.round(mixer.voxAmount * 100) + '%';
      const ms = mixer.stream ? mixer.inputLatency() : 0;
      lat.hidden = !mixer.stream;
      if (mixer.stream) {
        const b = mixer.latencyParts();
        lat.textContent = `mic ${ms.toFixed(0)} ms round trip` + (b.processing >= 1 ? ` (${b.processing.toFixed(0)} from the strip)` : '');
        lat.title = `browser in ${b.input.toFixed(1)} ms + browser out ${b.output.toFixed(1)} ms + strip ${b.processing.toFixed(1)} ms` +
          ` (pitch correction adds 17 ms while it's switched on; the compressor adds nothing)`;
        lat.className = 'pill ' + (ms <= 12 ? 'ok' : ms <= 22 ? '' : 'warn');
      }
    }
    if ($('mixVoxOn')) {
      $('mixVoxOn').onchange = () => { mixer.voxOn = $('mixVoxOn').checked; saveVox(); renderVox(); if (SD.applyVoxNow) SD.applyVoxNow(); };
      $('mixVoxAmt').oninput = () => { mixer.voxAmount = +$('mixVoxAmt').value; $('mixVoxAmtV').textContent = Math.round(mixer.voxAmount * 100) + '%'; if (SD.applyVoxNow) SD.applyVoxNow(); };
      $('mixVoxAmt').onchange = () => saveVox();
    }
    mixer.ui = { hooks, baseSnapshot, renderPerSong, isReady: () => ready, saveMixer: saveVox, renderVox,
      writeBase: snap => localStorage.setItem(LS, JSON.stringify(Object.assign({}, snap, { auto: $('mixAuto').checked, autoStart: $('mixAuto').checked }))),
      applySnapshot: snap => { if (!ready) return; mixer.applySnapshot(snap); renderStrips(); renderPerSong(); } };
    $('mixPerSong').onchange = () => { hooks.togglePerSong && hooks.togglePerSong($('mixPerSong').checked); };
    return mixer;
  }
  SD.setupMixerUI = setupMixerUI;
})(window);
