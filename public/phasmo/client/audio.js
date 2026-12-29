/*
 * Audio from public/assets/phasmo_audio, positional and floor-muffled. Synthesis is only used for sounds that have no
 * file (breath, whispers, salt, incense, airball, pin) or when a file fails to load.
 */
(function (root) {
  'use strict';
  const PH = root.PH = root.PH || {};
  const BASE = '/assets/phasmo_audio/';
  let ctx = null, master = null, noiseBuf = null;

  const n = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const files = (list, fn) => list.map(fn);
  const s = (f, extra) => Object.assign({ f: [].concat(f) }, extra);

  /* kind → { f: variants, g: gain, max: seconds, rand: random start offset, rate: [lo, hi], seq: notes } */
  const SAMPLES = {
    step_wood: s(files(n(1, 8), i => `FOOTSTEP_Trainers_Wood_Boards_Walk_RR${i}_mono.wav`), { g: 0.6 }),
    step_carpet: s(files(n(1, 8), i => `FootstepCarpet${i}.wav`), { g: 0.6 }),
    step_gravel: s(files(n(1, 8), i => `FOOTSTEP_Trainers_Gravel_Compact_Walk_Slow_RR${i}_mono.wav`), { g: 0.55 }),
    step_asphalt: s(files(n(1, 8), i => `FOOTSTEP_Asphalt_Trainers_Walk_Slow_RR${i}_mono.wav`), { g: 0.55 }),
    step_under: s(files(n(1, 9), i => `Underneath stairs footsteps ${i}.wav`), { g: 0.8 }),
    ghost_step: s(files(n(1, 8), i => `GhostFootstepCarpet${i}.wav`), { g: 1.2 }),
    stairs: s(['Stairs footstep 1.wav', ...files([3, 4, 5, 6, 7, 8, 10], i => `Stairs footsteps ${i}.wav`)], { g: 0.7 }),
    door_open: s(files(['01', '02', '03', '04', '05', '07'], i => `Door handle open ${i}.wav`), { g: 0.8 }),
    door_close: s([...files(['03', '04', '05', '06', '07'], i => `Door close ${i}.wav`), 'DOOR_Indoor_Wood_Close_Gentle_stereo.wav'], { g: 0.8 }),
    cell_door: s(files(['01', '02', '03'], i => `cellDoorClose_${i}.wav`), { g: 0.9 }),
    squeak: s('SQUEAK_Metal_Hinge_04_mono.wav', { g: 0.6 }),
    slam: s('DOOR_Indoor_Wood_Close_stereo.wav', { g: 1.6, rate: [0.85, 0.95] }),
    creak: s(files(['04', '06', '10', '11', '12', '13', '26', '28', '29'], i => `Creak Floorboard ${i} SOUND Effect.wav`), { g: 0.8 }),
    locked: s(files(n(1, 3), i => `Key lock ${i}.wav`), { g: 0.8 }),
    unlock: s(files(n(1, 3), i => `Key unlock ${i}.wav`), { g: 0.8 }),
    switch: s(files(n(1, 4), i => `Lightswitch ${i}.wav`), { g: 0.9 }),
    click: s(['Button Click 1.wav', 'Button_on_off_1.wav'], { g: 0.6 }),
    flashlight: s('Flashlight Click.wav', { g: 0.8 }),
    remote: s('Remote Click.wav', { g: 0.7 }),
    breaker: s('IMPACT_Metal_Deep_Smooth_mono.wav', { g: 0.9 }),
    fuse_on: s('Butto_on_off_2.wav', { g: 1 }),
    knock: s('DoorKnocking.wav', { g: 1 }),
    window_knock: s(files(n(1, 6), i => `Window Knocking ${i}.wav`), { g: 1 }),
    throw: s(files(n(1, 11), i => `Throwing ${i}.wav`), { g: 1 }),
    land: s(files(n(1, 6), i => `wood-${i}.wav`), { g: 0.8 }),
    drop: s(files(n(1, 6), i => `Wood Impact ${i}.wav`), { g: 0.7 }),
    place: s(['Wood Impact 3.wav', 'Wood Impact 4.wav'], { g: 0.45 }),
    pickup: s(['Key Pickup 1.wav', 'Key Pickup 4.wav'], { g: 0.5 }),
    flush: s('TOILET_Flush_Model_01_mono.wav', { g: 0.8 }),
    closet: s(files(n(1, 5), i => `Cabinet Close ${i}.wav`), { g: 0.9 }),
    drawers: s(files(n(1, 5), i => `Drawers close ${i}.wav`), { g: 0.9 }),
    write: s('JournalWritingSound.wav', { g: 1 }),
    journal: s(['Journal Open 1.wav', 'Journal Open 2.wav'], { g: 0.6 }),
    card: s('Journal Open 2.wav', { g: 0.6, rate: [1.2, 1.35] }),
    water: s('Sink loop.wav', { g: 0.7, max: 3 }),
    crunch: s(files([1, 3, 5], i => `FOOTSTEP_Trainers_Gravel_Compact_Walk_Slow_RR${i}_mono.wav`), { g: 0.9, rate: [1.3, 1.5] }),
    ignite: s('Lighter Click.wav', { g: 0.9 }),
    match_fail: s('Lighter Click.wav', { g: 0.5, rate: [0.7, 0.8] }),
    blow: s('Candle Blow 2.wav', { g: 1 }),
    pills: s(['Pills 1.wav', 'Pills 5.wav'], { g: 0.8 }),
    glow: s('Button Click 1.wav', { g: 0.6, rate: [0.7, 0.8] }),
    shutter: s(['CameraTake.wav', 'CAMERA_DSLR_Button_Off_02_mono.wav'], { g: 1 }),
    beep: s('Beep.wav', { g: 0.5 }),
    spiritbox_on: s('Walkie Talkie On.wav', { g: 0.8 }),
    static: s('Radio Static Noise.wav', { g: 0.45, max: 0.9, rand: true }),
    radio: s('Walkie Talkie On.wav', { g: 0.5 }),
    radio_hiss: s('Walkie Talkie Static.wav', { g: 0.2, max: 0.7, rand: true }),
    crucifix: s('CrucifixBurn.wav', { g: 1 }),
    death: s('Player Dying SFX.wav', { g: 1 }),
    death_riser: s('Death Jumpscare Riser.wav', { g: 0.8, max: 5 }),
    scare: s(['Ghost 1 (light attack).wav', 'Ghost 2 (light attack).wav'], { g: 0.6 }),
    groan: s(['Ghost 1 (damaged).wav', 'Ghost 2 (damaged).wav'], { g: 0.6, rate: [0.8, 0.95] }),
    wail: s('Ghost 2 (strong attack).wav', { g: 0.9, rate: [1.1, 1.25] }),
    hunt_start: s('Ghost 2 (light attack).wav', { g: 1, rate: [0.7, 0.8] }),
    laugh: s('BearLaugh.wav', { g: 0.9, rate: [0.8, 0.9] }),
    hum: s('ManHumming.wav', { g: 0.8, max: 4, rand: true }),
    sing_f: s('WomanHumming.wav', { g: 0.9, max: 5, rand: true }),
    sing_m: s('ManHumming.wav', { g: 0.9, max: 5, rand: true }),
    summon: s('Death Jumpscare Riser.wav', { g: 0.9 }),
    glass: s('LightbulbSmashSFX.wav', { g: 1 }),
    piano: s(files(n(1, 5), i => `PianoKey${i}.wav`), { g: 0.8 }),
    musicbox: s(files(n(1, 5), i => `PianoKey${i}.wav`), { g: 0.5, seq: [0.36, 0.72, 1.08], rate: [1.5, 1.5] }),
    guitar: s('GuitarSound.wav', { g: 0.8 }),
    phone: s('PhoneRing.wav', { g: 0.8 }),
    tv_on: s('Tv On.wav', { g: 0.8 }),
    tv_off: s('Tv Off.wav', { g: 0.8 }),
    car_alarm: s('CarAlarm.wav', { g: 0.7, max: 6 }),
    car_lock: s('CarLock.wav', { g: 0.8 }),
    microwave: s('Microwave Beep.wav', { g: 0.8 }),
    fence: s(['FOLEY_Metal_Fence_Shake_mono.wav', 'FOLEY_Metal_Fence_Shake_Subtle_mono.wav', 'FOLEY_Metal_Fence_Shake_Very_Subtle_mono.wav'], { g: 0.8 }),
    pipe: s(['metal-pipe-2.wav', 'metal-pipe-6.wav', 'IMPACT_Metal_Pipe_Hits_Pipe_mono.wav', 'IMPACT_Metal_Tank_Stick_RR1_mono.wav'], { g: 0.8 }),
    whine: s(['MetalWhine1.wav', 'MetalWhine2.wav'], { g: 0.6 }),
    scrape: s('BoardWoodScraping.wav', { g: 0.7, max: 3, rand: true }),
    ouija: s('Rope Squeak Sound.wav', { g: 0.6, max: 1.8, rand: true }),
    stone: s('IMPACT_Stone_On_Stone_04_Subtle_mono.wav', { g: 0.8 }),
    thunder: s(['ThunderClap_A.wav', 'ThunderClap_C.wav', 'ThunderClap_D.wav', 'THUNDER_Clap_Rumble_01_stereo.wav', 'THUNDER_Clap_Rumble_02_stereo.wav'], { g: 0.7, max: 8, late: 6 }),
    notify: s('Mobile Vibration.wav', { g: 0.6 }),
    arrival: s(['Arrival 1.wav', 'Arrival 2.wav'], { g: 0.6, late: 8 }),
    truck_exit: s('TruckExitSoundEffect.wav', { g: 0.5, max: 5, late: 8 }),
    truck_leave: s('TruckStopExitSoundEffect.wav', { g: 0.7, late: 8 }),
    hint_friendly: s(['Hint Friendly Ghost.wav', 'Hint Friendly Ghost 2.wav'], { late: 8 }),
    hint_aggressive: s('Hint Aggressive Ghost.wav', { late: 8 }),
    hint_wary: s(['Hint Non Friendly Ghost 1.wav', 'Hint Non Friendly Ghost 2.wav'], { late: 8 }),
    hint_none: s(['Hint None.wav', 'Hint None 2.wav', 'Hint None 3.wav'], { late: 8 }),
    welcome: s(files(n(1, 3), i => `Welcome Back ${i}.wav`), { late: 8 }),
    intro: s('Main Menu First Session Introduction.wav', { late: 10 }),
    lobby_found: s(['Lobby Found Players 1.wav', 'Lobby Found Players 2.wav'], { late: 5 }),
    lobby_alone: s(['Lobby no players 1.wav', 'Lobby no players 2.wav'], { late: 5 }),
  };
  // The Spirit Box answers with the recorded words.
  const WORDS = ['Adult', 'Attack', 'Away', 'Baby', 'Behind', 'Child', 'Close', 'Dad', 'Daughter', 'Death', 'Die', 'Far', 'Hate', 'Here', 'Hurt', 'Kid', 'Kill', 'Mum', 'Next', 'Old', 'Son', 'Young'];
  for (const w of WORDS) SAMPLES['word_' + w.toUpperCase()] = s(`${w}.wav`, { g: 1.1, late: 2 });

  const PRELOAD = ['step_wood', 'step_carpet', 'step_gravel', 'step_asphalt', 'step_under', 'ghost_step', 'stairs', 'door_open', 'door_close', 'slam', 'creak', 'switch', 'click', 'flashlight', 'knock', 'window_knock', 'throw', 'land', 'drop', 'place', 'pickup', 'closet', 'drawers', 'static', 'hunt_start', 'scare', 'death'];

  // ───────────────────────── loading ─────────────────────────
  const cache = new Map(); // file → {buffer, scale} | Promise | null when unavailable
  function load(name) {
    if (cache.has(name)) return Promise.resolve(cache.get(name));
    const p = fetch(BASE + encodeURIComponent(name))
      .then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then(data => ctx.decodeAudioData(data))
      .then(buffer => {
        let peak = 0;
        const d = buffer.getChannelData(0);
        for (let i = 0; i < d.length; i += 7) { const v = Math.abs(d[i]); if (v > peak) peak = v; }
        // Normalise very quiet or hot files to a common level.
        const entry = { buffer, scale: Math.min(3, 0.75 / (peak || 0.75)) };
        cache.set(name, entry);
        return entry;
      })
      .catch(() => { cache.set(name, null); return null; });
    cache.set(name, p);
    return p;
  }
  function preload() { for (const k of PRELOAD) for (const f of SAMPLES[k].f) load(f); }

  function init() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
    const AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = PH.input.prefs.volume;
    const comp = ctx.createDynamicsCompressor();
    master.connect(comp); comp.connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    preload();
  }
  const setVolume = v => { if (master) master.gain.value = v; };

  // ───────────────────────── one-shots ─────────────────────────
  function out(pan, gain, lowpass) {
    const g = ctx.createGain(); g.gain.value = gain;
    let node = g;
    if (lowpass) { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = lowpass; g.connect(f); node = f; }
    if (ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = pan || 0; node.connect(p); p.connect(master); }
    else node.connect(master);
    return g;
  }

  const pick = list => list[Math.floor(Math.random() * list.length)];

  function playBuffer(entry, def, o, when) {
    const src = ctx.createBufferSource();
    src.buffer = entry.buffer;
    if (def.rate) src.playbackRate.value = def.rate[0] + Math.random() * (def.rate[1] - def.rate[0]);
    const gain = (o.gain ?? 1) * (def.g ?? 1) * entry.scale;
    const dest = out(o.pan || 0, gain, o.lowpass || 0);
    src.connect(dest);
    const start = when || ctx.currentTime;
    const offset = def.rand && entry.buffer.duration > (def.max || 0) ? Math.random() * (entry.buffer.duration - (def.max || 0)) : 0;
    src.start(start, offset);
    if (def.max && entry.buffer.duration > def.max) {
      dest.gain.setValueAtTime(gain, start + def.max * 0.75);
      dest.gain.linearRampToValueAtTime(0.0001, start + def.max);
      src.stop(start + def.max + 0.02);
    }
  }

  function playFile(kind, def, name, o, when) {
    const entry = cache.get(name);
    if (entry && entry.buffer) return playBuffer(entry, def, o, when);
    if (entry === null) return synth(kind, o);
    const asked = ctx.currentTime;
    load(name).then(e => {
      if (ctx.currentTime - asked > (def.late || 1)) return;
      if (e) playBuffer(e, def, o); else synth(kind, o);
    });
  }

  function play(kind, opts) {
    if (!ctx) return;
    const o = opts || {};
    if ((o.gain ?? 1) < 0.02) return;
    const def = SAMPLES[kind];
    if (!def) return synth(kind, o);
    playFile(kind, def, pick(def.f), o);
    if (def.seq) for (const d of def.seq) playFile(kind, def, pick(def.f), o, ctx.currentTime + d);
    if (kind === 'throw') playFile('land', SAMPLES.land, pick(SAMPLES.land.f), o, ctx.currentTime + 0.35);
  }

  /** Positional playback relative to the listener. */
  function at(kind, x, y, listener, opts) {
    const o = opts || {};
    const dx = x - listener.x, dy = y - listener.y, d = Math.hypot(dx, dy);
    const gain = (o.amplified ? 1.4 : 1) / (1 + Math.pow(d / (o.amplified ? 12 : 4), 1.6)) * (o.muffled ? 0.55 : 1) * (o.gain ?? 1);
    play(kind, { pan: Math.max(-1, Math.min(1, dx / 8)), gain, lowpass: o.muffled ? 420 : d > 9 ? 2200 : 0 });
  }

  const hasWord = w => !!SAMPLES['word_' + w];

  // ───────────────────────── loops ─────────────────────────
  const LOOPS = {
    room: { f: 'Dark Cinematic Horror Room Tone 2.wav', synth: ['lowpass', 180] },
    night: { f: 'Nights Ambience Neighborhood.wav', synth: ['bandpass', 3800] },
    wind: { f: 'AMBIENCE_Forest_Wind_14sec_loop_stereo.wav', synth: ['bandpass', 420] },
    rain: { f: 'Rain.wav', synth: ['highpass', 1600] },
    window_rain: { f: 'Window_Rain_Audio.wav', synth: ['highpass', 2400] },
    hunt: { f: 'DeathZoneLoop.wav', synth: ['lowpass', 300] },
    heart: { f: 'Heartbeat (loop) 2.wav' },
    emf: { f: 'EMF Sound.wav' },
    spiritbox: { f: 'EVP White Noise Loop.wav', synth: ['bandpass', 1900] },
    lights: { f: 'Light_Humming.wav' },
    fridge: { f: 'Fridge loop.wav' },
    tv: { f: 'Tv Noise.wav', synth: ['highpass', 3000] },
    lobby: { f: 'MainToneLoop.wav' },
  };
  const active = new Map();

  function loop(id, gain, rate) {
    if (!ctx) return;
    const def = LOOPS[id];
    let l = active.get(id);
    if (!def || !(gain > 0.005)) {
      if (l) {
        active.delete(id);
        if (l.node) { l.node.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.25); l.src.stop(ctx.currentTime + 1.2); }
      }
      return;
    }
    if (!l) {
      l = { gain, rate: rate || 1, node: null, src: null, scale: 1 };
      active.set(id, l);
      const start = entry => {
        if (active.get(id) !== l) return;
        let src;
        if (entry) { src = ctx.createBufferSource(); src.buffer = entry.buffer; l.scale = entry.scale; }
        else if (def.synth) {
          src = ctx.createBufferSource(); src.buffer = noiseBuf; l.scale = 0.3;
        } else return;
        src.loop = true;
        src.playbackRate.value = l.rate;
        const g = ctx.createGain(); g.gain.value = 0.0001;
        if (entry) src.connect(g);
        else { const f = ctx.createBiquadFilter(); f.type = def.synth[0]; f.frequency.value = def.synth[1]; src.connect(f); f.connect(g); }
        g.connect(master);
        g.gain.setTargetAtTime(l.gain * l.scale, ctx.currentTime, 0.4);
        src.start(0, entry ? Math.random() * entry.buffer.duration : 0);
        l.node = g; l.src = src;
      };
      load(def.f).then(start);
      return;
    }
    if (Math.abs(l.gain - gain) > 0.01) { l.gain = gain; if (l.node) l.node.gain.setTargetAtTime(gain * l.scale, ctx.currentTime, 0.2); }
    if (rate && l.rate !== rate) { l.rate = rate; if (l.src) l.src.playbackRate.value = rate; }
  }

  function stopAll(keep) { for (const id of [...active.keys()]) if (id !== keep) loop(id, 0); }

  // ───────────────────────── synthesis fallback ─────────────────────────
  function env(dest, t, attack, decay, peak) {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    g.connect(dest);
    return g;
  }
  function noise(dest, t, dur, type, freq, q, peak, attack) {
    const src = ctx.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q || 1;
    src.connect(f); f.connect(env(dest, t, attack || 0.005, dur, peak));
    src.start(t, Math.random()); src.stop(t + dur + (attack || 0) + 0.05);
  }
  function tone(dest, t, dur, wave, f0, f1, peak) {
    const o = ctx.createOscillator(); o.type = wave;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    o.connect(env(dest, t, 0.01, dur, peak));
    o.start(t); o.stop(t + dur + 0.05);
  }
  const SYNTH = {
    breath: (d, t) => { noise(d, t, 0.7, 'bandpass', 500, 2, 0.6, 0.35); noise(d, t + 0.9, 0.8, 'bandpass', 380, 2, 0.6, 0.3); },
    whisper: (d, t) => { for (let i = 0; i < 7; i++) noise(d, t + i * 0.13 + Math.random() * 0.05, 0.11, 'bandpass', 1200 + Math.random() * 1800, 6, 0.55, 0.03); },
    airball: (d, t) => { noise(d, t, 0.6, 'lowpass', 1500, 0.7, 0.9, 0.2); tone(d, t, 0.6, 'sine', 60, 30, 0.6); },
    salt: (d, t) => noise(d, t, 0.35, 'highpass', 4500, 1, 0.3, 0.05),
    incense: (d, t) => noise(d, t, 1.2, 'bandpass', 2600, 0.7, 0.14, 0.5),
    pin: (d, t) => tone(d, t, 0.25, 'square', 900, 300, 0.12),
    generic: (d, t) => noise(d, t, 0.12, 'lowpass', 800, 1, 0.4),
  };
  function synth(kind, o) {
    (SYNTH[kind] || SYNTH.generic)(out(o.pan || 0, o.gain ?? 1, o.lowpass || 0), ctx.currentTime + 0.01);
  }

  PH.audio = { init, play, at, loop, stopAll, setVolume, hasWord, SAMPLES, LOOPS };
})(window);
