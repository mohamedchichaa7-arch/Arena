/* Dead End Codex UI — tiny Web Audio sound effects. Muted by default; enabled from Settings. */
(function () {
  'use strict';
  const DDUI = window.DDUI = window.DDUI || {};
  let ctx = null, enabled = false, master = null;

  function ensure() {
    if (!enabled) return null;
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try { ctx = new AC(); master = ctx.createGain(); master.gain.value = 0.18; master.connect(ctx.destination); } catch (e) { ctx = null; return null; }
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }
  function tone(freq, dur, type, delay, vol, slide) {
    const c = ensure(); if (!c) return;
    const t0 = c.currentTime + (delay || 0);
    const o = c.createOscillator(), g = c.createGain();
    o.type = type || 'sine';
    o.frequency.setValueAtTime(freq, t0);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, slide), t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol || 0.6, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(master);
    o.start(t0); o.stop(t0 + dur + 0.03);
  }
  function noise(dur, delay, vol) {
    const c = ensure(); if (!c) return;
    const n = Math.floor(c.sampleRate * dur), buf = c.createBuffer(1, n, c.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
    const s = c.createBufferSource(), g = c.createGain(), f = c.createBiquadFilter();
    f.type = 'bandpass'; f.frequency.value = 1800;
    s.buffer = buf; g.gain.value = vol || 0.25;
    s.connect(f); f.connect(g); g.connect(master);
    s.start(c.currentTime + (delay || 0));
  }
  const SFX = {
    click() { tone(520, 0.05, 'triangle', 0, 0.35); },
    select() { tone(660, 0.06, 'sine', 0, 0.3); },
    markDeadly() { tone(220, 0.14, 'sawtooth', 0, 0.35, 150); },
    markSafe() { tone(540, 0.09, 'sine', 0, 0.4); tone(810, 0.12, 'sine', 0.07, 0.35); },
    erase() { tone(330, 0.06, 'triangle', 0, 0.25, 260); },
    step() { tone(300, 0.07, 'triangle', 0, 0.3, 360); },
    special() { tone(440, 0.08, 'square', 0, 0.2); tone(660, 0.08, 'square', 0.07, 0.2); tone(880, 0.12, 'square', 0.14, 0.2); },
    activate() { tone(392, 0.1, 'sine', 0, 0.4); tone(587, 0.16, 'sine', 0.09, 0.4); },
    turn() { noise(0.18, 0, 0.18); },
    deadEnd() { tone(180, 0.35, 'sawtooth', 0, 0.45, 70); noise(0.25, 0, 0.3); },
    retract() { tone(260, 0.05, 'triangle', 0, 0.22, 200); },
    blocked() { tone(150, 0.1, 'square', 0, 0.25); },
    error() { tone(160, 0.18, 'square', 0, 0.3, 120); },
    hint() { tone(700, 0.1, 'sine', 0, 0.3); tone(940, 0.18, 'sine', 0.09, 0.3); },
    solve() { [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.22, 'triangle', i * 0.11, 0.45)); },
    lose() { [392, 330, 262].forEach((f, i) => tone(f, 0.28, 'sine', i * 0.16, 0.4)); },
  };
  function play(name) { try { const f = SFX[name]; if (f && enabled) f(); } catch (e) { /* audio is optional */ } }
  function setEnabled(v) { enabled = !!v; if (enabled) ensure(); }
  DDUI.audio = { play, setEnabled, isEnabled: () => enabled };
})();
