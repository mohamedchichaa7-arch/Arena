/* Client preferences (keys, accessibility), keyboard/mouse/gamepad input. */
(function (root) {
  'use strict';
  const PH = root.PH = root.PH || {};

  const DEFAULT_KEYS = {
    up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD', sprint: 'ShiftLeft', crouch: 'KeyC', crouchAlt: 'ControlLeft',
    interact: 'KeyE', flashlight: 'KeyF', drop: 'KeyG', rotate: 'KeyR', journal: 'Tab', map: 'KeyM', wheel: 'KeyQ', chat: 'Enter',
    slot1: 'Digit1', slot2: 'Digit2', slot3: 'Digit3', slot4: 'Digit4',
  };
  const DEFAULT_PREFS = { brightness: 0, flicker: 1, shake: 1, colorblind: false, subtitles: true, noJumpscare: false, volume: 0.8 };

  function load(key, dflt) {
    try { return Object.assign({}, dflt, JSON.parse(localStorage.getItem(key) || '{}')); } catch { return Object.assign({}, dflt); }
  }
  const prefs = load('ph-prefs', DEFAULT_PREFS);
  const keys = load('ph-keys', DEFAULT_KEYS);
  const save = () => { localStorage.setItem('ph-prefs', JSON.stringify(prefs)); localStorage.setItem('ph-keys', JSON.stringify(keys)); };

  const down = new Set();
  const mouse = { x: 0, y: 0, left: false, right: false };
  const pad = { active: false, mx: 0, my: 0, ax: 0, ay: 0, prev: [] };
  const handlers = {};
  const on = (name, fn) => { handlers[name] = fn; };
  const fire = (name, arg) => handlers[name] && handlers[name](arg);
  const actionFor = code => Object.keys(keys).find(a => keys[a] === code);
  const typing = () => { const el = document.activeElement; return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT'); };

  addEventListener('keydown', e => {
    if (handlers.capture) { e.preventDefault(); return fire('capture', e.code); }
    if (typing()) { if (e.code === 'Escape') document.activeElement.blur(); return; }
    const a = actionFor(e.code);
    if (e.code === 'Escape') return fire('escape');
    if (!a) return;
    if (PH.inGame && PH.inGame()) e.preventDefault();
    if (e.repeat) return;
    down.add(a);
    pad.active = false;
    fire('press', a);
  });
  addEventListener('keyup', e => {
    const a = actionFor(e.code);
    if (a) { down.delete(a); fire('release', a); }
  });
  addEventListener('blur', () => { down.clear(); mouse.left = mouse.right = false; });

  function attachCanvas(canvas) {
    canvas.addEventListener('mousemove', e => { const r = canvas.getBoundingClientRect(); mouse.x = e.clientX - r.left; mouse.y = e.clientY - r.top; pad.active = false; });
    canvas.addEventListener('mousedown', e => {
      if (e.button === 0) { mouse.left = true; fire('press', 'use'); }
      if (e.button === 2) { mouse.right = true; fire('press', 'place'); }
    });
    addEventListener('mouseup', e => {
      if (e.button === 0) mouse.left = false;
      if (e.button === 2 && mouse.right) { mouse.right = false; fire('release', 'place'); }
    });
    canvas.addEventListener('contextmenu', e => e.preventDefault());
    canvas.addEventListener('wheel', e => { e.preventDefault(); fire('scroll', Math.sign(e.deltaY)); }, { passive: false });
  }

  /* Standard mapping: left stick move, right stick aim, A interact, B drop, X flashlight, Y journal,
     LT place, RT use, LB/RB slots, L3 sprint, R3 crouch, Back phrase wheel, Start truck map. */
  const PAD_BUTTONS = { 0: 'interact', 1: 'drop', 2: 'flashlight', 3: 'journal', 4: 'slotPrev', 5: 'slotNext', 6: 'place', 7: 'use', 8: 'wheel', 9: 'map', 10: 'sprint', 11: 'crouch' };
  function pollPad() {
    const gp = navigator.getGamepads && [...navigator.getGamepads()].find(Boolean);
    if (!gp) return;
    const dz = v => (Math.abs(v) < 0.2 ? 0 : v);
    pad.mx = dz(gp.axes[0]); pad.my = dz(gp.axes[1]);
    const ax = dz(gp.axes[2]), ay = dz(gp.axes[3]);
    if (ax || ay) { pad.ax = ax; pad.ay = ay; pad.active = true; }
    if (pad.mx || pad.my) pad.active = true;
    gp.buttons.forEach((b, i) => {
      const a = PAD_BUTTONS[i];
      if (!a) return;
      if (b.pressed && !pad.prev[i]) { down.add(a); fire('press', a); pad.active = true; }
      if (!b.pressed && pad.prev[i]) { down.delete(a); fire('release', a); }
      pad.prev[i] = b.pressed;
    });
  }

  function movement() {
    let mx = (down.has('right') ? 1 : 0) - (down.has('left') ? 1 : 0);
    let my = (down.has('down') ? 1 : 0) - (down.has('up') ? 1 : 0);
    if (pad.mx || pad.my) { mx = pad.mx; my = pad.my; }
    return { mx, my, sprint: down.has('sprint'), crouch: down.has('crouch') || down.has('crouchAlt') };
  }

  PH.input = { prefs, keys, DEFAULT_KEYS, save, down, mouse, pad, on, off: n => delete handlers[n], attachCanvas, pollPad, movement };
})(window);
