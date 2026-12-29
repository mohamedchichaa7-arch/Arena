'use strict';
/** Everything equipment does: flashlights, evidence tools, placement, consumables, sensors, photos and recordings. */
const G = require('../../public/phasmo/shared/geom');
const EQ = require('../../public/phasmo/data/equipment');
const MISC = require('../../public/phasmo/data/misc');

const DEG = Math.PI / 180;
const TOGGLE = new Set(['emf', 'spiritbox', 'uv', 'thermometer', 'parabolic', 'dots', 'camera']);

function beamOf(g, p) {
  if (!p.alive || p.hidden) return null;
  let beam = null;
  if (p.flash && g.settings.flashlights === 'on') {
    for (const it of g.carried(p)) {
      if (it.type !== 'flashlight') continue;
      const tp = g.param(it);
      if (!beam || tp.intensity > beam.intensity) beam = { fov: tp.fov, range: tp.range, intensity: tp.intensity };
    }
  }
  const head = p.head && g.items.get(p.head);
  if (head && head.on && g.param(head).mode === 'led' && !beam) beam = { fov: g.param(head).fov, range: g.param(head).range, intensity: 0.7 };
  return beam;
}

function toggleFlashlight(g, p) {
  if (!g.has(p, 'flashlight')) return;
  g.sound('click', p.floor, p.x, p.y, { radius: 3 });
  if (g.settings.flashlights !== 'on') return;
  p.flash = !p.flash;
}

function note(g, p, text) { g.emit({ ev: 'note', text }, p.id); }

/** Ignite with a match or lighter from the player's inventory. */
function spendFlame(g, p) {
  const lighter = g.carried(p).find(it => it.type === 'igniter' && (it.uses > 0 || it.fuel > 0));
  if (!lighter) return note(g, p, 'You need a match or a lighter');
  const room = g.roomAt(p.floor, p.x, p.y);
  const rain = MISC.WEATHER[g.weather].rain;
  if (rain && room && room.outdoor && !g.param(lighter).waterproof) { g.sound('match_fail', p.floor, p.x, p.y, { radius: 5 }); return false; }
  if (lighter.uses !== undefined && lighter.uses > 0) lighter.uses--;
  else lighter.fuel -= 30;
  if (!(lighter.uses > 0 || lighter.fuel > 0) && !g.param(lighter).reusable) g.consume(lighter);
  else g.itemsRev++;
  g.sound('ignite', p.floor, p.x, p.y, { radius: 5 });
  return true;
}

function light(g, p, item) {
  if (!spendFlame(g, p)) return false;
  item.on = true;
  item.burnUntil = g.t + (item.remaining || g.param(item).minutes * 60);
  g.itemsRev++;
  return true;
}

function use(g, p, a) {
  const it = g.held(p);
  if (!it) return;
  const tp = g.param(it);
  if (g.t < (it.cooldownUntil || 0)) return;
  if (it.type === 'uv' && tp.mode === 'glowstick') {
    it.cooldownUntil = g.t + 20;
    g.createItem('glowstick', 1, { floor: p.floor, x: p.x, y: p.y, on: true, placed: true, fixed: true, burnUntil: g.t + tp.duration, charge: tp.charge });
    return g.sound('glow', p.floor, p.x, p.y, { radius: 5 });
  }
  if (it.type === 'flashlight') return toggleFlashlight(g, p);
  if (TOGGLE.has(it.type)) {
    it.on = !it.on; g.itemsRev++;
    return g.sound(it.type === 'spiritbox' && it.on ? 'spiritbox_on' : 'click', p.floor, p.x, p.y, { radius: 4 });
  }
  if (it.type === 'headgear') { it.on = !it.on; g.itemsRev++; return g.sound('click', p.floor, p.x, p.y, { radius: 3 }); }
  if (it.type === 'photo') return takePhoto(g, p, it);
  if (it.type === 'recorder') return record(g, p, it);
  if (it.type === 'meds') {
    const restore = Number(g.settings.pillRestoration);
    p.medUntil = g.t + tp.seconds; p.medRate = restore / tp.seconds; p.boost = !!tp.boost; p.cursedSanity = false;
    g.sound('pills', p.floor, p.x, p.y, { radius: 4 });
    return g.consume(it);
  }
  if (it.type === 'igniter') {
    const target = [...g.items.values()].find(x => x.type === 'firelight' && !x.on && !x.holder && g.reachable(p, x.floor, x.x, x.y, 0.3));
    if (target) return void light(g, p, target);
    const circle = (g.cursed || []).find(c => c.type === 'circle' && !c.used && g.reachable(p, c.floor, c.x, c.y, 0.5));
    if (circle) return g.act(p.id, { act: 'cursed', id: circle.id });
    return;
  }
  if (it.type === 'firelight') return place(g, p, { x: p.x + Math.cos(p.aim) * 0.6, y: p.y + Math.sin(p.aim) * 0.6 });
  if (it.type === 'incense') {
    if (!spendFlame(g, p)) return;
    g.sound('incense', p.floor, p.x, p.y, { radius: 8 });
    g.emit({ ev: 'smoke', floor: p.floor, x: p.x, y: p.y, r: tp.range });
    const gh = g.ghost;
    if (gh.floor === p.floor && Math.hypot(gh.x - p.x, gh.y - p.y) <= tp.range) gh.incense(tp.effect);
    if (tp.reusable) { it.cooldownUntil = g.t + 10; return; }
    return g.consume(it);
  }
  if (it.type === 'salt') return pourSalt(g, p, it, p.x + Math.cos(p.aim) * 0.6, p.y + Math.sin(p.aim) * 0.6, p.aim);
  if (EQ.BY_ID[it.type] && EQ.BY_ID[it.type].placeable) return place(g, p, { x: p.x + Math.cos(p.aim) * 0.7, y: p.y + Math.sin(p.aim) * 0.7 });
}

function pourSalt(g, p, it, x, y, rot) {
  const tp = g.param(it);
  g.salt.push({ floor: p.floor, x, y, rot: rot + Math.PI / 2, size: tp.size, slow: tp.slow || 0, stepped: false });
  g.itemsRev++;
  g.sound('salt', p.floor, x, y, { radius: 5 });
  it.uses--;
  if (it.uses <= 0) g.consume(it);
}

function place(g, p, a) {
  const it = g.held(p);
  if (!it) return;
  const def = EQ.BY_ID[it.type];
  if (!def || !def.placeable) return;
  if (it.type === 'dots' && g.param(it).mode === 'pen') return note(g, p, 'This projector is handheld only');
  let x = Number(a.x), y = Number(a.y);
  if (!Number.isFinite(x) || !Number.isFinite(y) || Math.hypot(x - p.x, y - p.y) > 2.2 || !G.lineClear(g.geo(p.floor).solid, p.x, p.y, x, y)) { x = p.x; y = p.y; }
  const rot = Number.isFinite(a.rot) ? a.rot : p.aim;
  if (it.type === 'salt') return pourSalt(g, p, it, x, y, rot);
  g.dropItem(p, it.id, { x, y });
  it.x = x; it.y = y; it.rot = rot; it.placed = true; it.on = true;
  if (it.type === 'camera') {
    const tripod = [...g.items.values()].find(t => t.type === 'tripod' && t.placed && !t.mounted && t.floor === it.floor && Math.hypot(t.x - x, t.y - y) < 1);
    if (tripod) { tripod.mounted = it.id; it.tripod = tripod.id; it.x = tripod.x; it.y = tripod.y; }
  }
  if (it.type === 'firelight') { it.on = false; if (g.has(p, 'igniter')) light(g, p, it); }
  if (it.type === 'soundsensor') it.range = g.param(it).ranges[0];
  g.sound('place', it.floor, it.x, it.y, { radius: 5 });
  g.ghost.onItemMoved(it);
}

// ───────────────────────── evidence ─────────────────────────
function spiritAnswer(g, p, phrase) {
  const box = g.held(p);
  if (!box || box.type !== 'spiritbox' || !box.on) return;
  const tp = g.param(box), gh = g.ghost, rng = g.rng;
  const room = g.roomAt(p.floor, p.x, p.y);
  const d = gh.floor === p.floor ? Math.hypot(gh.x - p.x, gh.y - p.y) : Infinity;
  const dark = !room || !g.lightOn(room.idx);
  const alone = !gh.alonePref || !g.alivePlayers().some(o => o !== p && o.floor === p.floor && Math.hypot(o.x - p.x, o.y - p.y) < 6);
  const answers = gh.evidence.has('SPB') && dark && alone && d <= tp.range && (rng.chance(tp.response) || (gh.is('deogen') && d <= 1));
  if (!answers) return g.sound('static', p.floor, p.x, p.y, { radius: 6 });
  // Every answer has a recording in assets/phasmo_audio.
  let text;
  if (gh.is('deogen') && d <= 1) text = '*heavy breathing*';
  else if (phrase.id === 'where') text = d < 1.5 ? 'HERE' : d < 2.5 ? 'CLOSE' : rng.pick(['BEHIND', 'FAR', 'AWAY']);
  else if (phrase.id === 'friendly') text = rng.pick(['HATE', 'DIE', 'ATTACK', 'HURT', 'KILL']);
  else if (phrase.id === 'old') text = gh.age < 13 ? rng.pick(['CHILD', 'KID']) : gh.age < 30 ? 'YOUNG' : gh.age < 60 ? 'ADULT' : 'OLD';
  else text = rng.pick(['DEATH', 'HERE', 'KILL', 'NEXT', 'AWAY', 'HURT', 'MUM', 'DAD', 'SON', 'DAUGHTER', 'BABY']);
  for (const o of g.players.values()) {
    if (!o.alive || (o.floor === p.floor && Math.hypot(o.x - p.x, o.y - p.y) < 5)) g.emit({ ev: 'spirit', text, x: p.x, y: p.y, floor: p.floor }, o.id);
  }
  if (gh.is('moroi')) p.cursedSanity = true;
}

function updateReadings(g, p, dt) {
  const it = g.held(p);
  const gh = g.ghost;
  const glitchRange = gh.hunt ? (gh.is('myling') ? 12 : gh.is('raiju') ? 15 : 10) : 0;
  p.glitch = !!gh.hunt && gh.floor === p.floor && Math.hypot(gh.x - p.x, gh.y - p.y) <= glitchRange;
  if (!it || !it.on) { p.readings = {}; return; }
  const tp = g.param(it), rng = g.rng;
  if (it.type === 'emf') {
    const spots = g.emf.filter(e => e.floor === p.floor && Math.hypot(e.x - p.x, e.y - p.y) <= tp.range);
    let level = spots.reduce((a, e) => Math.max(a, e.level), 1);
    if (level > 1 && level < 5 && tp.acc < 0.5 && rng.chance(0.01)) level = Math.max(2, Math.min(4, level + (rng.chance(0.5) ? 1 : -1)));
    if (p.glitch) level = rng.int(1, 5);
    const r = { type: 'emf', level };
    if (tp.track) {
      r.spots = g.emf.filter(e => e.floor === p.floor && Math.hypot(e.x - p.x, e.y - p.y) <= tp.range * 2.5)
        .sort((a, b) => b.level - a.level).slice(0, tp.track)
        .map(e => ({ level: e.level, d: Math.hypot(e.x - p.x, e.y - p.y), a: Math.atan2(e.y - p.y, e.x - p.x) }));
    }
    p.readings = r;
  } else if (it.type === 'thermometer') {
    if (p.readings.type !== 'thermo' || g.t - p.readings.at >= tp.interval) {
      const room = g.roomAt(p.floor, p.x, p.y);
      const value = (room ? g.temps[room.idx] : 10) + rng.range(-0.5, 0.5) * tp.noise;
      p.readings = { type: 'thermo', temp: p.glitch ? rng.range(-20, 40) : Math.round(value * 10) / 10, at: g.t };
    }
  } else if (it.type === 'spiritbox') {
    p.readings = { type: 'spirit', display: !!tp.display };
  } else if (it.type === 'parabolic') {
    let best = null;
    for (const s of g.ghostSounds) {
      if (g.t - s.t > 2.5) continue;
      const d = Math.hypot(s.x - p.x, s.y - p.y);
      const floorDiff = g.map.floors[s.floor].level - g.map.floors[p.floor].level;
      if (d > tp.range || (floorDiff && !tp.floors)) continue;
      const a = Math.atan2(s.y - p.y, s.x - p.x);
      if (!tp.floors && Math.abs(G.wrapAngle(a - p.aim)) > 30 * DEG) continue;
      if (!best || s.t > best.t) best = { t: s.t, kind: s.kind, d, a, floorDiff, x: s.x, y: s.y };
    }
    const r = { type: 'parabolic', level: 0 };
    if (best) {
      r.level = Math.max(1, Math.round(5 * (1 - best.d / tp.range)));
      r.kind = tp.screen ? best.kind : undefined;
      if (tp.floors) { r.d = Math.round(best.d); r.a = best.a; r.floor = best.floorDiff; }
      if (best.t !== p.lastAmplified) {
        p.lastAmplified = best.t;
        g.emit({ ev: 'sound', kind: best.kind, x: best.x, y: best.y, floor: p.floor, amplified: true }, p.id);
      }
    }
    p.readings = r;
  } else p.readings = {};
}

function record(g, p, it) {
  const tp = g.param(it);
  const heard = g.ghostSounds.slice().reverse().find(s => g.t - s.t < 4 && s.floor === p.floor && Math.hypot(s.x - p.x, s.y - p.y) <= tp.range &&
    (!tp.directional || Math.abs(G.wrapAngle(Math.atan2(s.y - p.y, s.x - p.x) - p.aim)) < 45 * DEG));
  it.cooldownUntil = g.t + 3;
  g.sound('click', p.floor, p.x, p.y, { radius: 3 });
  if (!heard) return note(g, p, 'Nothing recorded');
  if (g.recordings.some(r => r.at === heard.t)) return note(g, p, 'Already recorded that one');
  g.recordings.push({ kind: heard.kind, by: p.name, bonus: tp.bonus, at: heard.t });
  g.complete('record');
  note(g, p, `Recorded: ${heard.kind}`);
}

function addPhoto(g, subjects, bonus, by) {
  const pay = MISC.PROGRESSION.payout.photoValue;
  const type = subjects.filter(s => !g.photos.some(x => x.type === s)).sort((a, b) => pay[b] - pay[a])[0];
  if (!type) return null;
  g.photos.push({ type, value: pay[type] + bonus, by });
  return { type, value: pay[type] + bonus };
}

function takePhoto(g, p, it) {
  const tp = g.param(it);
  if (it.uses <= 0) return note(g, p, 'Out of film');
  it.uses--; it.cooldownUntil = g.t + tp.cooldown; g.itemsRev++;
  g.sound('shutter', p.floor, p.x, p.y, { radius: 10 });
  g.emit({ ev: 'flash', floor: p.floor, x: p.x, y: p.y, a: p.aim });
  const inFrame = (floor, x, y, range) => floor === p.floor && G.inCone(p.x, p.y, p.aim, 62 * DEG, range || 9, x, y) && G.lineClear(g.geo(floor).sight, p.x, p.y, x, y);
  const subjects = [];
  const view = g.ghost.view();
  if (view && inFrame(view.floor, view.x, view.y)) {
    // Photographing it counts for the objective even when (Phantom) nothing shows up on film.
    g.complete('photo');
    if (!g.ghost.is('phantom')) subjects.push('ghost');
    g.ghost.onPhotographed();
  }
  if (g.bodies.some(b => inFrame(b.floor, b.x, b.y))) subjects.push('body');
  if (g.prints.some(x => x.charge > 0 && inFrame(x.floor, x.x, x.y, 6))) subjects.push('print');
  if (g.bone && !g.bone.found && inFrame(g.bone.floor, g.bone.x, g.bone.y, 5)) { subjects.push('bone'); g.bone.found = true; }
  if ((g.cursed || []).some(c => inFrame(c.floor, c.x, c.y, 6))) subjects.push('cursed');
  if (g.salt.some(s => s.stepped && inFrame(s.floor, s.x, s.y, 6))) subjects.push('salt');
  if (g.map.sinks.some(s => s.dirty && inFrame(s.floor, s.x, s.y, 6))) subjects.push('sink');
  if (g.emf.some(e => inFrame(e.floor, e.x, e.y, 6))) subjects.push('interaction');
  const shot = addPhoto(g, subjects, tp.bonus, p.name);
  if (!shot) return note(g, p, subjects.length ? 'Nothing new in that photo' : 'Photo: nothing of interest');
  note(g, p, `Photo: ${shot.type} (+$${shot.value})`);
}

// ───────────────────────── continuous ─────────────────────────
function dotsSources(g) {
  const out = [];
  for (const p of g.players.values()) {
    const it = p.alive && g.held(p);
    if (it && it.type === 'dots' && it.on && g.param(it).mode === 'pen') out.push({ floor: p.floor, x: p.x, y: p.y, rot: p.aim, fov: g.param(it).fov, range: g.param(it).range });
  }
  for (const it of g.items.values()) {
    if (it.type !== 'dots' || !it.placed || !it.on) continue;
    const tp = g.param(it);
    if (tp.mode === 'area') out.push({ floor: it.floor, x: it.x, y: it.y, rot: 0, fov: 360, range: tp.range });
    else out.push({ floor: it.floor, x: it.x, y: it.y, rot: it.rot + (tp.mode === 'scan' ? Math.sin(g.t * 0.7) * 0.9 : 0), fov: tp.fov || 30, range: tp.range });
  }
  return out;
}

function dotsCover(g, floor, x, y) {
  return dotsSources(g).some(s => s.floor === floor && G.inCone(s.x, s.y, s.rot, Math.min(359.9, s.fov) * DEG, s.range, x, y) && G.lineClear(g.geo(floor).sight, s.x, s.y, x, y));
}

/** Ghost silhouette in the dots, or null. `viaCamera` matters for the Goryo. */
function dotsView(g, viaCamera) {
  const gh = g.ghost;
  if (!gh.evidence.has('DOTS') || g.t >= gh.dotsUntil || gh.hunt) return null;
  if (gh.is('goryo') && (!viaCamera || g.alivePlayers().some(p => g.roomAt(p.floor, p.x, p.y) === gh.favRoom))) return null;
  if (!dotsCover(g, gh.floor, gh.x, gh.y)) return null;
  return { floor: gh.floor, x: gh.x, y: gh.y, a: gh.heading };
}

/** What a camera sees that counts as video evidence. */
function recordVideo(g, cam, what) {
  const key = cam.id + ':' + what;
  if (g.videos.some(v => v.key === key) || g.videos.some(v => v.what === what) && g.videos.length >= 3) return;
  const tier = cam.tier || 1;
  g.videos.push({ key, what, bonus: EQ.BY_ID.camera.tiers[tier - 1].bonus });
}

function orbsInView(g, cam) {
  const gh = g.ghost, r = gh.favRoom;
  if (!gh.orbs || r.floor !== cam.floor) return false;
  const sight = g.geo(cam.floor).sight;
  return [[r.cx, r.cy], [r.cx - 1.2, r.cy - 0.8], [r.cx + 1.2, r.cy + 0.8]].some(([x, y]) =>
    g.map.roomAt(r.floor, x, y) === r && G.inCone(cam.x, cam.y, cam.rot, cam.fov * DEG, cam.range + 1, x, y) && G.lineClear(sight, cam.x, cam.y, x, y));
}

function hearSensors(g, kind, floor, x, y, opts) {
  if (!g.items || kind === 'click') return;
  for (const s of g.items.values()) {
    if (s.type !== 'soundsensor' || !s.placed || s.floor !== floor) continue;
    const cone = g.param(s).cone && s.range === 15;
    const range = s.range || 5;
    const d = Math.hypot(s.x - x, s.y - y);
    if (d > (cone ? 20 : range)) continue;
    if (cone && !G.inCone(s.x, s.y, s.rot, 70 * DEG, 20, x, y)) continue;
    g.soundLog.push({ id: s.id, t: g.t, level: Math.max(1, Math.round(5 * (1 - d / 22))) });
    if (g.soundLog.length > 40) g.soundLog.shift();
  }
}

function motionHit(g, s, floor, x, y) {
  if (s.floor !== floor) return false;
  const tp = g.param(s);
  if (tp.shape === 'circle') return Math.hypot(x - s.x, y - s.y) <= tp.length;
  if (tp.shape === 'cone') return G.inCone(s.x, s.y, s.rot, 60 * DEG, tp.length, x, y);
  const [cx, cy] = G.closestOnSegment(x, y, { x1: s.x, y1: s.y, x2: s.x + Math.cos(s.rot) * tp.length, y2: s.y + Math.sin(s.rot) * tp.length });
  return Math.hypot(x - cx, y - cy) < 0.4;
}

function update(g, dt) {
  for (const p of g.players.values()) if (p.alive) updateReadings(g, p, dt);
  const gh = g.ghost;
  const ghostActive = gh.path.length > 0 || gh.hunt || gh.manifest;

  for (const it of [...g.items.values()]) {
    if (it.type === 'book' && it.placed && !it.written && g.t >= (it.nextTry || 0)) {
      it.nextTry = g.t + 3;
      const tp = g.param(it);
      if (gh.floor !== it.floor || Math.hypot(gh.x - it.x, gh.y - it.y) > tp.range) continue;
      if (!gh.evidence.has('WRT')) { if (g.rng.chance(0.03)) gh.throwItem(it), it.placed = false; continue; }
      if (gh.is('scribe') && (g.alivePlayers().some(p => g.canSee(p, it.floor, it.x, it.y)) || g.inCameraView(it.floor, it.x, it.y))) continue;
      const rate = { low: 0.7, medium: 1, high: 1.4 }[g.settings.activityLevel] || 1;
      if (g.rng.chance((0.08 + 0.14 * tp.rate) * rate)) {
        it.written = gh.is('scribe') ? g.rng.pick(MISC.WRITTEN_WORDS) : g.rng.pick(['~scribble~', '✗✗✗', '◎ spiral', '☠', '||||| |||']);
        g.itemsRev++;
        g.sound('write', it.floor, it.x, it.y, { radius: 8, ghost: true });
        gh.record(it.floor, it.x, it.y, false);
      }
    } else if (it.type === 'dots' && it.placed && g.param(it).mode === 'scan') {
      // Motorised scanner sweeps; the sweep angle is derived from time in dotsSources.
    } else if (it.type === 'motion' && it.placed && g.t >= (it.readyAt || 0)) {
      const ghostHit = ghostActive && motionHit(g, it, gh.floor, gh.x, gh.y);
      const playerHit = g.alivePlayers().some(p => p.moving && motionHit(g, it, p.floor, p.x, p.y));
      if (ghostHit || playerHit) {
        it.readyAt = g.t + 3; it.litUntil = g.t + 1.5; g.itemsRev++;
        g.motionLog.push({ id: it.id, t: g.t });
        if (g.motionLog.length > 30) g.motionLog.shift();
        if (g.param(it).audio) g.sound('beep', it.floor, it.x, it.y, { radius: 14 });
        if (ghostHit) g.complete('motion');
        // Tier III takes a picture when something trips it.
        if (g.param(it).photo) {
          g.emit({ ev: 'flash', floor: it.floor, x: it.x, y: it.y, a: it.rot });
          const view = ghostHit && gh.view();
          if (view) {
            g.complete('photo');
            if (!gh.is('phantom')) addPhoto(g, ['ghost'], 0, 'Motion sensor');
            gh.onPhotographed();
          }
        }
      }
    } else if (it.type === 'firelight' && it.on) {
      const room = it.floor >= 0 && g.roomAt(it.floor, it.x, it.y);
      const tp = g.param(it);
      if (g.t >= it.burnUntil) {
        it.on = false;
        if (tp.reusable) it.remaining = 0; else g.consume(it);
        g.itemsRev++;
      } else if (room && room.outdoor && MISC.WEATHER[g.weather].rain && !tp.waterproof) { it.on = false; it.remaining = it.burnUntil - g.t; g.itemsRev++; }
    } else if (it.type === 'glowstick' && g.t >= it.burnUntil) g.removeItem(it);
  }

  // UV charges prints; the glow fades once the light moves away.
  if (g.prints.length) {
    const sources = [];
    for (const p of g.players.values()) {
      const it = p.alive && g.held(p);
      if (it && it.type === 'uv' && it.on && g.param(it).mode === 'beam') sources.push({ floor: p.floor, x: p.x, y: p.y, rot: p.aim, fov: g.param(it).fov, range: g.param(it).range, charge: g.param(it).charge });
    }
    for (const it of g.items.values()) if (it.type === 'glowstick') sources.push({ floor: it.floor, x: it.x, y: it.y, rot: 0, fov: 359.9, range: 3.5, charge: it.charge || 10 });
    for (const print of g.prints) {
      const s = sources.find(src => src.floor === print.floor && G.inCone(src.x, src.y, src.rot, src.fov * DEG, src.range, print.x, print.y) &&
        G.lineClear(g.geo(src.floor).sight, src.x, src.y, print.x + (src.x - print.x) * 0.15, print.y + (src.y - print.y) * 0.15));
      print.charge = s ? Math.min(1, print.charge + dt / (s.charge * 0.5)) : Math.max(0, print.charge - dt * 0.08);
    }
  }

  // A held, switched-on video camera records what it sees.
  if (Math.floor(g.t * 2) !== Math.floor((g.t - dt) * 2)) {
    for (const p of g.alivePlayers()) {
      const it = g.held(p);
      if (it && it.type === 'camera' && it.on) {
        const tp = g.param(it);
        if (orbsInView(g, { floor: p.floor, x: p.x, y: p.y, rot: p.aim, fov: tp.fov, range: tp.range })) recordVideo(g, it, 'orbs');
      }
    }
  }
}

module.exports = { beamOf, toggleFlashlight, use, place, update, hearSensors, spiritAnswer, dotsSources, dotsView, dotsCover, orbsInView, recordVideo, light, spendFlame };
