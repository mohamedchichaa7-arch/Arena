'use strict';
/**
 * Server-side ghost: idle/roam → interact → event → hunt. Per-type rules are keyed on `this.kind`, which is the
 * ghost's own type except for The Mimic (whose kind rotates while its evidence stays its own).
 */
const G = require('../../public/phasmo/shared/geom');
const GH = require('../../public/phasmo/data/ghosts');
const DIFF = require('../../public/phasmo/data/difficulty');
const MISC = require('../../public/phasmo/data/misc');

const T = MISC.TUNING;
const WANDER_SPEED = 0.8;
const INTERACT_MEAN = { low: 16, medium: 10, high: 6 };
const EVENT_MEAN = { low: 70, medium: 45, high: 28 };
const ROAM_MEAN = { low: 100, medium: 60, high: 35 };
const ROOM_CHANGE_RATE = { none: 0, low: 1 / 600, medium: 1 / 360, high: 1 / 180 };
const ELECTRONICS = new Set(['emf', 'spiritbox', 'thermometer', 'uv', 'camera', 'photo', 'parabolic', 'recorder', 'dots', 'motion', 'soundsensor', 'headgear']);
const DEG = Math.PI / 180;
// Furniture the ghost can fiddle with, and what it sounds like.
const APPLIANCES = {
  tv: ['tv_on', 'tv_off'], piano: ['piano'], car: ['car_alarm'], fridge: ['closet'], stove: ['microwave'],
  dresser: ['drawers', 'guitar'], desk: ['drawers', 'phone'], lockers: ['closet'], locker: ['closet'], shelf: ['creak'], toilet: ['flush'],
};

/** Which of the ghost's three evidence types this difficulty shows. Guaranteed evidence is never hidden. */
function visibleEvidence(def, given, rng) {
  const guaranteed = def.guaranteed || [];
  const others = rng.shuffle(def.evidence.filter(e => !guaranteed.includes(e)));
  const keep = Math.max(0, Math.min(3, given) - guaranteed.length);
  return new Set([...guaranteed, ...others.slice(0, keep)]);
}

function pickType(game, forced) {
  if (forced && GH.BY_ID[forced]) return forced;
  if (game.settings.forcedGhost && GH.BY_ID[game.settings.forcedGhost]) return game.settings.forcedGhost;
  if (game.training) return 'spirit';
  return game.rng.pick(GH.LIST.filter(g => game.originals || !g.original)).id;
}

class Ghost {
  constructor(game, opts) {
    const rng = game.rng;
    this.game = game;
    this.type = pickType(game, opts.type);
    this.def = GH.BY_ID[this.type];
    this.evidence = visibleEvidence(this.def, Number(game.settings.evidenceGiven), rng);
    this.gender = this.def.female || rng.chance(0.5) ? 'Female' : 'Male';
    this.name = `${rng.pick(MISC.NAMES[this.gender.toLowerCase()])} ${rng.pick(MISC.NAMES.last)}`;
    this.age = rng.int(12, 90);
    const candidates = game.map.rooms.filter(r => r.ghost);
    this.favRoom = (opts.room && game.map.roomById[opts.room]) || rng.pick(candidates);
    [this.floor, this.x, this.y] = this.randomIn(this.favRoom);
    this.heading = rng.range(-Math.PI, Math.PI);
    this.path = [];
    this.hunt = null;
    this.manifest = null;
    this.cooldownUntil = 0;
    this.incenseUntil = 0;
    this.confinedUntil = 0;
    this.blindUntil = 0;
    this.slowUntil = 0;
    this.haltUntil = 0;
    this.invisibleUntil = 0;
    this.dotsUntil = 0;
    this.roamUntil = 0;
    this.alonePref = rng.chance(0.4);
    this.targetId = null;
    this.thayeAge = 0; this.thayeTimer = 0;
    this.obamboAggressive = rng.chance(0.5); this.phaseAt = 120;
    this.galluMood = 'normal'; this.moodUntil = 0;
    this.movedItems = new Set();
    this.onryoFlames = 0;
    this.echoQueue = [];
    this.aswangSpot = null;
    this.saltSteps = 0;
    this.mimicOf = this.type === 'mimic' ? this.randomMimic() : null;
    this.mimicAt = this.type === 'mimic' ? rng.range(30, 120) : 0;
    this.nextInteract = rng.wait(8) + 3;
    this.nextEvent = rng.wait(EVENT_MEAN[game.settings.eventFrequency] || 45) + 20;
    this.nextRoam = rng.wait(ROAM_MEAN[game.settings.roaming] || 60);
    this.nextWander = 3;
    this.nextRoll = T.huntRollEvery;
    this.nextSpecial = rng.range(30, 70);
    this.nextSound = rng.range(12, 30);
    this.nextDots = rng.range(4, 10);
  }

  get kind() { return this.type === 'mimic' ? this.mimicOf : this.type; }
  get trait() { return GH.BY_ID[this.kind]; }
  is(id) { return this.kind === id; }
  get orbs() { return this.evidence.has('ORB') || this.type === 'mimic'; }
  randomMimic() { return this.game.rng.pick(GH.LIST.filter(g => g.id !== 'mimic' && !g.original)).id; }

  randomIn(room) {
    const rng = this.game.rng;
    const fl = this.game.map.floors[room.floor];
    for (let i = 0; i < 30; i++) {
      const x = room.x + 0.5 + rng.int(0, room.w - 1), y = room.y + 0.5 + rng.int(0, room.h - 1);
      if (fl.grid[Math.floor(y) * this.game.map.w + Math.floor(x)] === room.idx) return [room.floor, x, y];
    }
    return [room.floor, room.cx, room.cy];
  }

  room() { return this.game.roomAt(this.floor, this.x, this.y); }
  playersInRoom(room) {
    return this.game.alivePlayers().filter(p => this.game.roomAt(p.floor, p.x, p.y) === room);
  }
  distTo(p) { return p.floor === this.floor ? Math.hypot(p.x - this.x, p.y - this.y) : Infinity; }
  nearestPlayer(filter) {
    let best = null, bd = Infinity;
    for (const p of this.game.alivePlayers()) {
      if (filter && !filter(p)) continue;
      const d = p.floor === this.floor ? this.distTo(p) : 1000 * Math.abs(p.floor - this.floor) + Math.hypot(p.x - this.x, p.y - this.y);
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }
  clearTo(x, y) { return G.lineClear(this.game.geo(this.floor).sight, this.x, this.y, x, y); }

  activeElectronicsNear(range) {
    const g = this.game;
    for (const p of g.alivePlayers()) {
      if (this.distTo(p) > range) continue;
      if (p.flash || g.carried(p).some(it => it.on && ELECTRONICS.has(it.type))) return true;
    }
    for (const it of g.items.values()) {
      if (!it.holder && it.on && ELECTRONICS.has(it.type) && it.floor === this.floor && Math.hypot(it.x - this.x, it.y - this.y) <= range) return true;
    }
    return false;
  }

  // ───────────────────────── hunt rules ─────────────────────────
  threshold() {
    const g = this.game;
    switch (this.kind) {
      case 'mare': { const r = this.room(); return r && g.lightOn(r.idx) ? 40 : 60; }
      case 'yokai': {
        const r = this.room();
        return this.playersInRoom(r).some(p => p.speakingUntil > g.t) ? 80 : 50;
      }
      case 'thaye': return Math.max(15, 75 - 6 * this.thayeAge);
      case 'obambo': return this.obamboAggressive ? 65 : 10;
      case 'gallu': return this.galluMood === 'enraged' ? 60 : this.galluMood === 'weakened' ? 40 : 50;
      case 'onryo': {
        if (this.onryoFlames >= 3) return 100;
        return this.flameNear(6) ? 40 : 60;
      }
      case 'dayan': {
        const near = g.alivePlayers().filter(p => this.distTo(p) <= 10);
        return near.length ? (near.some(p => p.moving) ? 65 : 45) : 50;
      }
      case 'raiju': return this.activeElectronicsNear(DIFF.RAIJU_RANGE[g.size]) ? 65 : 50;
      case 'kormos': {
        const r = this.room();
        return this.playersInRoom(r).some(p => p.sprinting) ? 70 : 50;
      }
      default: return this.trait.threshold;
    }
  }

  huntSanity() {
    if (this.is('banshee')) {
      const t = this.target();
      if (t) return t.sanity;
    }
    return this.game.teamSanity();
  }

  target() {
    let p = this.targetId && this.game.players.get(this.targetId);
    if (!p || !p.alive) {
      const alive = this.game.alivePlayers();
      p = alive.length ? this.game.rng.pick(alive) : null;
      this.targetId = p ? p.id : null;
    }
    return p;
  }

  flameNear(range) {
    for (const it of this.game.items.values()) {
      if (it.type === 'firelight' && it.on && it.floor === this.floor && Math.hypot(it.x - this.x, it.y - this.y) <= range) return it;
    }
    return null;
  }

  canHunt(cause) {
    const g = this.game;
    if (this.hunt || g.settings.friendlyGhost === 'on' || g.phase !== 'investigation') return false;
    if (cause === 'cursed') return true;
    if (g.t < this.cooldownUntil || g.t < this.incenseUntil) return false;
    if (this.is('shade') && this.playersInRoom(this.room()).length) return false;
    return g.alivePlayers().length > 0;
  }

  /** A crucifix (or, for the Onryo, a flame) in range stops the hunt before it starts. */
  blocked(cause) {
    const g = this.game;
    if (this.is('onryo') && cause !== 'cursed') {
      const f = this.flameNear(4);
      if (f) { this.blowOut(f); return true; }
    }
    for (const it of g.items.values()) {
      if (it.type !== 'crucifix' || it.uses <= 0) continue;
      const holder = it.holder && g.players.get(it.holder);
      const floor = holder ? holder.floor : it.floor, x = holder ? holder.x : it.x, y = holder ? holder.y : it.y;
      if (floor !== this.floor) continue;
      const tp = g.param(it);
      if (cause === 'cursed' && (!tp.cursed || it.cursedUsed)) continue;
      const range = tp.range * (this.trait.crucifixMul || 1);
      if (Math.hypot(x - this.x, y - this.y) > range) continue;
      it.uses--;
      if (cause === 'cursed') it.cursedUsed = true;
      g.sound('crucifix', floor, x, y, { radius: 14 });
      g.emit({ ev: 'crucifix', x, y, floor });
      if (this.is('gallu')) this.enrage();
      if (it.uses <= 0) g.consume(it); else g.itemsRev++;
      this.cooldownUntil = g.t + 8;
      g.complete('crucifix');
      return true;
    }
    return false;
  }

  tryHunt(cause) {
    if (!this.canHunt(cause)) return false;
    if (this.blocked(cause)) return false;
    this.startHunt(cause);
    return true;
  }

  startHunt(cause) {
    const g = this.game, rng = g.rng, s = g.settings;
    const duration = DIFF.HUNT_DURATION[g.size][s.huntDuration];
    let grace = Number(s.gracePeriod);
    if (this.is('aswang') && rng.chance(0.15)) grace = 0;
    this.manifest = null;
    this.preventCheckAt = 0;
    this.hunt = {
      start: g.t, end: g.t + duration, graceUntil: g.t + grace, mul: 1, lastKnown: null, seen: false, targetId: null,
      visible: true, flickerAt: g.t, repathAt: 0, goal: null, path: [], stride: 0, cause,
      twinSpeed: rng.chance(0.5) ? 1.5 : 1.9,
    };
    if (this.is('aswang') && this.aswangSpot) this.hunt.lastKnown = Object.assign({}, this.aswangSpot);
    for (const p of g.players.values()) p.inDanger = false;
    g.lockdown = true;
    for (const d of g.map.doors) if (d.exterior) g.doors[d.id] = false;
    g.geomRev++; g.worldRev++;
    g.stats.hunts++;
    if (rng.chance(0.15)) g.tripBreaker();
    g.sound('hunt_start', this.floor, this.x, this.y, { radius: 40, ghost: true });
    g.emit({ ev: 'hunt', on: true, grace });
  }

  endHunt(silent) {
    const g = this.game;
    if (!this.hunt) return;
    this.hunt = null;
    g.lockdown = false;
    g.geomRev++; g.worldRev++;
    this.cooldownUntil = g.t + (this.trait.cooldown || T.huntCooldown);
    this.movedItems.clear();
    [this.floor, this.x, this.y] = this.randomIn(this.favRoom);
    this.path = [];
    this.invisibleUntil = 0;
    if (g.alivePlayers().some(p => p.inDanger)) g.complete('escape');
    for (const d of g.map.doors) if (d.exterior) g.sound('unlock', d.floor, d.x, d.y, { radius: 15 });
    if (!silent) g.emit({ ev: 'hunt', on: false });
  }

  onKill() {
    const g = this.game;
    if (!this.hunt) return;
    const scale = DIFF.KILL_EXTEND_SCALE[g.settings.killsExtendHunts] || 0;
    this.hunt.end += DIFF.KILL_EXTEND[g.size] * scale;
    this.haltUntil = g.t + 2;
    this.hunt.lastKnown = null;
    this.targetId = null;
  }

  speed() {
    const g = this.game, h = this.hunt, def = this.trait;
    let base = def.speed, accel = !def.noAccel;
    const target = h && h.targetId ? g.players.get(h.targetId) : null;
    switch (this.kind) {
      case 'revenant': base = h && (h.seen || h.lastKnown) ? 3.0 : 1.0; accel = false; break;
      case 'deogen': {
        const p = this.nearestPlayer();
        const d = p ? this.distTo(p) : 99;
        base = d > 6 ? 3.0 : d < 2.5 ? 0.4 : 0.4 + (d - 2.5) / 3.5 * 2.6; break;
      }
      case 'hantu': {
        const r = this.room();
        const temp = r ? g.temps[r.idx] : 10;
        base = Math.max(1.4, Math.min(2.7, 2.7 - Math.max(0, temp) / 15 * 1.3)); break;
      }
      case 'jinn': if (h && h.seen && target && this.distTo(target) > 3 && g.power()) { base = 2.5; accel = false; } break;
      case 'moroi': base = 1.5 + 0.75 * Math.max(0, Math.min(1, (50 - g.teamSanity()) / 50)); break;
      case 'thaye': base = Math.max(1.0, 2.75 - 0.175 * this.thayeAge); break;
      case 'twins': base = h ? h.twinSpeed : 1.5; break;
      case 'deildegast': base = Math.max(0.4, 3.0 - 0.1 * this.movedItems.size); break;
      case 'obambo': base = this.obamboAggressive ? 1.955 : 1.445; break;
      case 'gallu': base = this.galluMood === 'enraged' ? 1.955 : this.galluMood === 'weakened' ? 1.36 : 1.7; break;
      case 'dayan': {
        const p = this.nearestPlayer();
        base = p && this.distTo(p) <= 10 ? (p.moving ? 2.25 : 1.2) : 1.7; accel = false; break;
      }
      case 'raiju': if (this.activeElectronicsNear(DIFF.RAIJU_RANGE[g.size])) { base = 2.5; accel = false; } break;
      case 'kormos': if (h && !h.seen && h.lastKnown && h.lastKnown.heard) base = 1.7 * 1.3; break;
    }
    let v = base * (accel && h ? h.mul : 1) * Number(g.settings.ghostSpeed) / 100;
    v *= MISC.WEATHER[g.weather].ghostSpeed || 1;
    if (g.t < this.slowUntil) v *= 0.5;
    return v;
  }

  sense() {
    const g = this.game, h = this.hunt;
    const kind = this.kind;
    const blind = g.t < this.blindUntil;
    let seen = null, seenD = Infinity, heard = null, heardD = Infinity;
    const range = this.trait.sight || T.huntSight.range;
    for (const p of g.alivePlayers()) {
      if (p.hidden && kind !== 'deogen') continue;
      if (kind === 'banshee' && this.target() && p !== this.target()) continue;
      if (p.floor !== this.floor) continue;
      const d = this.distTo(p);
      if (!blind && d <= range && (d < 2.5 || G.inCone(this.x, this.y, this.heading, T.huntSight.fov * DEG, range, p.x, p.y)) && this.clearTo(p.x, p.y)) {
        if (d < seenD) { seen = p; seenD = d; }
        continue;
      }
      const electronics = g.carried(p).some(it => it.on && ELECTRONICS.has(it.type));
      const voice = p.speakingUntil > g.t;
      let hears = false;
      if (kind === 'kormos') hears = p.moving && d <= (p.sprinting ? 30 : p.crouch ? 10 : 15);
      else if (kind === 'yokai') hears = d <= 2.5 && (voice || electronics);
      else hears = (p.sprinting && d <= T.hearSprint) || (voice && d <= T.hearVoice) || (electronics && d <= T.hearElectronics);
      if (hears && d < heardD) { heard = p; heardD = d; }
    }
    if (kind === 'deogen') {
      const p = this.nearestPlayer();
      if (p && !seen) { seen = p; }
    }
    if (seen) {
      h.targetId = seen.id; h.seen = true;
      h.lastKnown = { floor: seen.floor, x: seen.x, y: seen.y };
    } else {
      h.seen = false;
      if (heard) h.lastKnown = { floor: heard.floor, x: heard.x, y: heard.y, heard: true };
    }
  }

  lightTarget() {
    const g = this.game;
    let best = null, bd = Infinity;
    const consider = (floor, x, y) => {
      const d = Math.hypot(x - this.x, y - this.y) + Math.abs(floor - this.floor) * 20;
      if (d < bd && d > 0.8) { bd = d; best = { floor, x, y }; }
    };
    for (const it of g.items.values()) if (!it.holder && it.on && (it.type === 'firelight' || it.type === 'flashlight' || it.type === 'glowstick')) consider(it.floor, it.x, it.y);
    if (!best) for (const r of g.map.rooms) if (g.lightOn(r.idx)) consider(r.floor, r.cx, r.cy);
    return best;
  }

  wanderGoal() {
    const g = this.game;
    const sameFloor = this.is('umbra');
    let rooms = g.map.rooms.filter(r => !r.truck && !r.sealed && r.id !== 'yard' && (!sameFloor || r.floor === this.floor));
    const nearby = rooms.filter(r => r.floor === this.floor && Math.hypot(r.cx - this.x, r.cy - this.y) < 12);
    if (nearby.length && g.rng.chance(0.75)) rooms = nearby;
    const room = g.rng.pick(rooms);
    const [floor, x, y] = this.randomIn(room);
    return { floor, x, y };
  }

  updateHunt(dt) {
    const g = this.game, h = this.hunt, rng = g.rng;
    if (g.t >= h.end) return this.endHunt();
    this.flicker();
    for (const p of g.alivePlayers()) {
      if (this.distTo(p) < 12) p.inDanger = true;
      if (p.hidden && this.is('aswang')) this.aswangSpot = { floor: p.floor, x: p.x, y: p.y };
    }
    if (g.t < this.haltUntil) return;
    this.sense();
    const accel = this.trait.accel || T.accel;
    h.mul = h.seen ? Math.min(T.maxMul, h.mul + accel * dt) : Math.max(1, h.mul - T.decay * dt);

    let goal = h.lastKnown;
    if (goal && this.is('umbra') && goal.floor !== this.floor) goal = h.lastKnown = null;
    if (goal && goal.floor === this.floor && Math.hypot(goal.x - this.x, goal.y - this.y) < 0.4 && !h.seen) {
      h.lastKnown = null; goal = null;
      if (this.is('aswang')) this.aswangSpot = null;
    }
    if (!goal) {
      if (this.is('wisp')) {
        const light = this.lightTarget();
        if (light) goal = light;
      }
      if (!goal) {
        if (!h.goal || (h.goal.floor === this.floor && Math.hypot(h.goal.x - this.x, h.goal.y - this.y) < 0.6)) h.goal = this.wanderGoal();
        goal = h.goal;
      }
    }
    const moved = this.moveToward(goal, this.speed(), dt, h);
    h.stride += moved;
    if (h.stride > 0.85) {
      h.stride = 0;
      g.sound('ghost_step', this.floor, this.x, this.y, { radius: this.trait.quiet ? 12 : 20, ghost: true });
    }
    this.checkSalt();
    if (g.t < h.graceUntil || g.t < this.blindUntil) return;
    const banshee = this.is('banshee') && this.target();
    for (const p of g.alivePlayers()) {
      if (banshee && p !== banshee) continue;
      if (p.hidden && !this.is('deogen')) continue;
      if (this.distTo(p) < 0.62 && (p.hidden || this.clearTo(p.x, p.y))) {
        g.die(p, 'hunt');
        if (rng.chance(0.5)) g.sound('laugh', this.floor, this.x, this.y, { radius: 20, ghost: true });
        break;
      }
    }
  }

  flicker() {
    const g = this.game, h = this.hunt, rng = g.rng;
    if (g.t < h.flickerAt) return;
    h.visible = !h.visible;
    let on = rng.range(0.4, 1.0), off = rng.range(0.15, 0.55);
    if (this.is('phantom')) { on = rng.range(0.2, 0.45); off = rng.range(1.4, 2.6); }
    if (this.is('oni')) { on = rng.range(0.8, 1.4); off = rng.range(0.1, 0.25); }
    h.flickerAt = g.t + (h.visible ? on : off);
    h.form = this.is('obake') && rng.chance(0.15) ? 'shift' : 'figure';
  }

  /** Follow an A* path; ghosts open the doors they walk through. Returns metres moved. */
  moveToward(goal, speed, dt, holder) {
    const g = this.game;
    if (!goal) return 0;
    const store = holder || this;
    const direct = goal.floor === this.floor && Math.hypot(goal.x - this.x, goal.y - this.y) < 6 && this.clearPath(goal.x, goal.y);
    if (direct) store.path = [goal];
    else if (!store.path.length || g.t >= store.repathAt || !store.pathGoal || Math.hypot(store.pathGoal.x - goal.x, store.pathGoal.y - goal.y) > 1.2 || store.pathGoal.floor !== goal.floor) {
      const nav = this.hunt ? g.huntNav : g.nav;
      store.path = nav.path(this.floor, this.x, this.y, goal.floor, goal.x, goal.y, this.is('umbra') && this.hunt ? { sameFloor: true } : null) || [];
      store.pathGoal = goal;
      store.repathAt = g.t + 0.8;
    }
    let budget = speed * dt, moved = 0;
    while (budget > 1e-6 && store.path.length) {
      const n = store.path[0];
      if (n.floor !== this.floor) { this.floor = n.floor; this.x = n.x; this.y = n.y; store.path.shift(); continue; }
      const dx = n.x - this.x, dy = n.y - this.y, d = Math.hypot(dx, dy);
      if (d < 1e-6) { store.path.shift(); continue; }
      const step = Math.min(d, budget);
      this.x += dx / d * step; this.y += dy / d * step;
      this.heading = Math.atan2(dy, dx);
      budget -= step; moved += step;
      if (step >= d) store.path.shift();
    }
    for (const door of g.map.doors) {
      if (door.floor === this.floor && !g.doors[door.id] && !door.locked && Math.hypot(door.x - this.x, door.y - this.y) < 0.75) {
        if (!(g.lockdown && door.exterior)) g.setDoor(door, true, { ghost: true });
      }
    }
    return moved;
  }

  clearPath(x, y) {
    const g = this.game;
    const geo = g.geo(this.floor);
    const key = this.hunt ? 'huntWalls' : 'walls';
    const walls = geo[key] || (geo[key] = G.buildIndex(g.map.floors[this.floor].walls.concat(g.map.floors[this.floor].glass,
      g.map.doors.filter(d => d.floor === this.floor && (d.locked || (this.hunt && d.exterior))).map(d => d.seg))));
    const dx = x - this.x, dy = y - this.y, d = Math.hypot(dx, dy) || 1;
    const ox = -dy / d * 0.2, oy = dx / d * 0.2;
    return G.lineClear(walls, this.x + ox, this.y + oy, x + ox, y + oy) && G.lineClear(walls, this.x - ox, this.y - oy, x - ox, y - oy);
  }

  checkSalt() {
    const g = this.game;
    if (this.is('wraith') || (this.is('gallu') && this.galluMood === 'enraged')) return;
    for (const s of g.salt) {
      if (s.stepped || s.floor !== this.floor || Math.hypot(s.x - this.x, s.y - this.y) > s.size / 2 + 0.25) continue;
      s.stepped = true;
      this.saltSteps++;
      g.itemsRev++;
      g.sound('crunch', s.floor, s.x, s.y, { radius: 10, ghost: true });
      if (this.evidence.has('UV')) {
        for (let i = 1; i <= 3; i++) g.prints.push({ kind: 'foot', floor: s.floor, x: s.x + Math.cos(this.heading) * i * 0.35, y: s.y + Math.sin(this.heading) * i * 0.35, rot: this.heading, until: this.printExpiry(), charge: 0 });
      }
      g.complete('salt');
      if (this.hunt && s.slow) this.slowUntil = g.t + s.slow;
      if (this.is('gallu')) this.enrage();
    }
  }

  enrage() {
    this.galluMood = 'enraged';
    this.moodUntil = this.game.t + 60;
  }

  // ───────────────────────── outside hunts ─────────────────────────
  update(dt) {
    const g = this.game, rng = g.rng, s = g.settings;
    this.updateMoods(dt);
    if (this.preventCheckAt && g.t >= this.preventCheckAt) { this.preventCheckAt = 0; g.complete('prevent'); }
    if (this.hunt) return this.updateHunt(dt);
    if (this.manifest) this.updateManifest(dt);

    if (rng() < (ROOM_CHANGE_RATE[s.changingRoom] || 0) * dt) this.changeRoom();

    if (!this.manifest) {
      if (g.t >= this.nextRoam) this.roam();
      if (g.t < this.confinedUntil && this.room() !== this.favRoom) this.path = [];
      if (this.path.length) this.moveToward(this.path[this.path.length - 1], WANDER_SPEED, dt);
      else if (g.t >= this.nextWander) {
        this.nextWander = g.t + rng.range(3, 9);
        const room = g.t < this.roamUntil ? this.room() || this.favRoom : this.favRoom;
        const [floor, x, y] = this.randomIn(room);
        this.path = g.nav.path(this.floor, this.x, this.y, floor, x, y) || [];
      }
    }
    this.checkSalt();

    if (g.t >= this.nextInteract) {
      let mean = INTERACT_MEAN[s.activityLevel] / (this.trait.activityMul || 1);
      if (this.is('myling')) mean *= 0.85;
      this.nextInteract = g.t + rng.wait(mean);
      if (!(this.is('shade') && this.playersInRoom(this.room()).length)) this.interact();
    }
    if (g.t >= this.nextEvent) {
      this.nextEvent = g.t + rng.wait(EVENT_MEAN[s.eventFrequency] / (this.is('banshee') ? 1.3 : this.is('oni') ? 1.5 : 1));
      if (g.phase === 'investigation' && !(this.is('shade') && this.playersInRoom(this.room()).length)) this.event();
    }
    if (g.t >= this.nextSpecial) { this.nextSpecial = g.t + rng.range(35, 80); this.special(); }
    if (g.t >= this.nextSound) {
      this.nextSound = g.t + rng.range(14, 34) * (this.is('myling') ? 0.45 : 1);
      this.paranormalSound();
    }
    if (g.t >= this.nextDots) this.updateDots();
    this.processEcho();

    if (g.t >= this.nextRoll) {
      this.nextRoll = g.t + T.huntRollEvery;
      if (this.is('demon') && rng.chance(0.012)) this.tryHunt('ability');
      else if (this.huntSanity() <= this.threshold() && rng.chance(this.is('demon') ? 0.45 : T.huntChance)) this.tryHunt('sanity');
    }
  }

  updateMoods(dt) {
    const g = this.game, rng = g.rng;
    if (this.type === 'mimic' && g.t >= this.mimicAt && !this.hunt) {
      this.mimicOf = this.randomMimic();
      this.mimicAt = g.t + rng.range(30, 120);
    }
    if (this.is('thaye') && g.alivePlayers().some(p => this.distTo(p) < 6)) {
      this.thayeTimer += dt;
      if (this.thayeTimer >= 45 && this.thayeAge < 10) { this.thayeTimer = 0; this.thayeAge++; }
    }
    if (g.t >= this.phaseAt) { this.phaseAt = g.t + 120; this.obamboAggressive = !this.obamboAggressive; }
    if (this.galluMood !== 'normal' && g.t >= this.moodUntil) {
      if (this.galluMood === 'enraged') { this.galluMood = 'weakened'; this.moodUntil = g.t + 40; }
      else this.galluMood = 'normal';
    }
  }

  changeRoom() {
    const g = this.game;
    const options = g.map.rooms.filter(r => r.ghost && r !== this.favRoom && Math.abs(r.floor - this.favRoom.floor) <= 1);
    if (options.length) this.favRoom = g.rng.pick(options);
  }

  roam() {
    const g = this.game, rng = g.rng;
    this.nextRoam = g.t + rng.wait(ROAM_MEAN[g.settings.roaming]);
    if (g.t < this.confinedUntil || rng() > (this.trait.roamMul ?? 1)) return;
    const players = g.alivePlayers().filter(p => !g.inTruck(p));
    let room = players.length && rng.chance(0.6) ? g.roomAt(rng.pick(players).floor, rng.pick(players).x, rng.pick(players).y) : null;
    if (!room || room.truck || room.id === 'yard') room = rng.pick(g.map.rooms.filter(r => r.ghost));
    const [floor, x, y] = this.randomIn(room);
    this.path = g.nav.path(this.floor, this.x, this.y, floor, x, y) || [];
    this.roamUntil = g.t + rng.range(12, 30);
  }

  printExpiry() {
    const d = Number(this.game.settings.fingerprintDuration);
    return d ? this.game.t + d : 0;
  }

  /** Every physical interaction leaves an EMF reading and, on surfaces, maybe prints. */
  record(floor, x, y, surface) {
    const g = this.game, rng = g.rng;
    const five = this.evidence.has('EMF') && rng.chance(0.25);
    g.emf.push({ floor, x, y, level: five ? 5 : rng.int(2, 4), until: g.t + 20 });
    g.activity = Math.min(10, g.activity + 1.4);
    if (surface && this.evidence.has('UV') && rng() * 100 < Number(g.settings.fingerprintChance)) {
      let odd = false;
      if (this.is('obake')) {
        if (rng.chance(1 / 6)) return;
        odd = rng.chance(1 / 6);
      }
      g.prints.push({ kind: 'hand', floor, x, y, rot: rng.range(0, 6.28), odd, until: this.printExpiry(), charge: 0 });
    }
  }

  near(list, range) {
    return list.filter(o => o.floor === this.floor && Math.hypot(o.x - this.x, o.y - this.y) <= range);
  }

  interact(forceKind, at) {
    const g = this.game, rng = g.rng;
    const pos = at || this;
    const nearOf = (list, r) => list.filter(o => o.floor === pos.floor && Math.hypot(o.x - pos.x, o.y - pos.y) <= r);
    const fewDoors = this.is('deildegast') ? 0.25 : 1;
    const doors = nearOf(g.map.doors.filter(d => !d.locked), 4.5);
    const switches = nearOf(g.map.switches, 4.5).filter(sw => !(this.is('mare') && !g.lights[sw.room] && forceKind !== 'on'));
    const things = nearOf([...g.items.values()].filter(it => !it.holder && !it.fixed && !it.placed && it.type !== 'firelight' && it.type !== 'saltpile'), 3.5);
    const flames = nearOf([...g.items.values()].filter(it => it.type === 'firelight' && it.on && !it.holder), 4);
    const windows = g.map.floors[pos.floor].windows.filter(w => Math.hypot(w.x - pos.x, w.y - pos.y) <= 4);
    const sinks = nearOf(g.map.sinks, 3.5);
    const fuse = nearOf([g.fuse.spot], 4);
    const options = [];
    if (doors.length) options.push(['door', 4 * fewDoors]);
    if (switches.length) options.push(['switch', (this.is('mare') ? 6 : 3) * fewDoors]);
    if (things.length) options.push(['throw', 2.5 * (this.trait.throwMul || 1)]);
    if (flames.length) options.push(['flame', 2]);
    if (windows.length) options.push(['window', 1.5]);
    if (sinks.length) options.push(['sink', 1]);
    if (fuse.length && g.fuse.state !== 'broken') options.push(['fuse', 0.5]);
    const appliances = g.map.floors[pos.floor].furniture.filter(f => APPLIANCES[f.type] && Math.hypot(f.x + f.w / 2 - pos.x, f.y + f.h / 2 - pos.y) <= 3.5);
    if (appliances.length) options.push(['object', 1.5]);
    options.push(['surface', 1]);
    const kind = forceKind && options.some(o => o[0] === forceKind) ? forceKind : rng.weighted(options);

    if (kind === 'door') {
      const d = rng.pick(doors);
      const open = g.doors[d.id];
      const slam = this.is('yurei') && open;
      if (g.setDoor(d, !open, { ghost: true, slam })) this.record(d.floor, d.x, d.y, true);
      else this.record(d.floor, d.x, d.y, true);
    } else if (kind === 'switch') {
      const sw = rng.pick(switches);
      // Ghosts mostly switch lights off; turning one on is the rarer scare.
      if (!g.lights[sw.room] && (this.is('mare') || rng.chance(0.75))) return;
      g.toggleLight(sw, 'ghost');
      this.record(sw.floor, sw.x, sw.y, true);
    } else if (kind === 'throw') {
      const count = this.is('poltergeist') ? Math.min(things.length, rng.int(2, 5)) : 1;
      for (const it of rng.shuffle(things).slice(0, count)) this.throwItem(it);
    } else if (kind === 'flame') {
      this.blowOut(rng.pick(flames));
    } else if (kind === 'object') {
      const f = rng.pick(appliances);
      const x = f.x + f.w / 2, y = f.y + f.h / 2;
      const sound = rng.pick(APPLIANCES[f.type]);
      g.sound(sound, pos.floor, x, y, { radius: sound === 'car_alarm' ? 30 : 16, ghost: true });
      this.record(pos.floor, x, y, f.type === 'tv' || f.type === 'piano' || f.type === 'fridge');
    } else if (kind === 'window') {
      const w = rng.pick(windows);
      g.sound('window_knock', pos.floor, w.x, w.y, { radius: 18, ghost: true });
      this.record(pos.floor, w.x, w.y, true);
    } else if (kind === 'sink') {
      const sk = rng.pick(sinks);
      sk.dirty = true;
      g.sound('water', sk.floor, sk.x, sk.y, { radius: 10, ghost: true });
      this.record(sk.floor, sk.x, sk.y, false);
      g.worldRev++;
    } else if (kind === 'fuse') {
      if (g.fuse.state === 'on' && !this.is('jinn')) g.tripBreaker();
      else if (g.fuse.state === 'off' && !this.is('hantu') && !this.is('mare')) { g.fuse.state = 'on'; g.worldRev++; g.sound('fuse_on', fuse[0].floor, fuse[0].x, fuse[0].y, { radius: 20, ghost: true }); }
      this.record(fuse[0].floor, fuse[0].x, fuse[0].y, true);
    } else {
      const x = pos.x + rng.range(-0.6, 0.6), y = pos.y + rng.range(-0.6, 0.6);
      g.sound('creak', pos.floor, x, y, { radius: 10, ghost: true });
      this.record(pos.floor, x, y, rng.chance(0.5));
    }
    if (!forceKind && !at && this.is('twins') && rng.chance(0.6)) {
      const rooms = g.map.rooms.filter(r => r.ghost && r.floor === this.floor && Math.hypot(r.cx - this.x, r.cy - this.y) > 6 && Math.hypot(r.cx - this.x, r.cy - this.y) < 16);
      if (rooms.length) { const r = rng.pick(rooms); this.interact(null, { floor: r.floor, x: r.cx, y: r.cy }); }
    }
  }

  throwItem(it) {
    const g = this.game, rng = g.rng;
    const a = rng.range(0, Math.PI * 2), d = rng.range(0.6, 1.8);
    const nx = it.x + Math.cos(a) * d, ny = it.y + Math.sin(a) * d;
    if (G.lineClear(g.geo(it.floor).solid, it.x, it.y, nx, ny)) { it.x = nx; it.y = ny; }
    g.itemsRev++;
    g.sound('throw', it.floor, it.x, it.y, { radius: 16, ghost: true });
    this.record(it.floor, it.x, it.y, false);
  }

  blowOut(item) {
    const g = this.game;
    item.on = false;
    g.itemsRev++;
    g.sound('blow', item.floor, item.x, item.y, { radius: 10, ghost: true });
    this.record(item.floor, item.x, item.y, false);
    g.complete('flame');
    if (this.is('onryo')) this.onryoFlames++;
  }

  // ───────────────────────── events ─────────────────────────
  event(forceType) {
    const g = this.game, rng = g.rng;
    const target = this.nearestPlayer(p => !g.inTruck(p) && !p.hidden);
    const close = target && this.distTo(target) < 10;
    const types = [['appear', 3], ['mist', this.trait.noMist ? 0 : 2], ['airball', 2], ['sing', this.is('banshee') ? 5 : 1.5],
      ['chase', 2], ['flicker', 3], ['slam', this.is('yurei') ? 4 : 1], ['shadow', 2]].filter(t => t[1] > 0);
    const type = forceType || rng.weighted(types);
    const drain = { appear: 12, mist: 10, airball: 10, sing: 6, chase: 15, flicker: 5, slam: 6, shadow: 8 }[type];

    if (type === 'flicker') g.emit({ ev: 'flicker', floor: this.floor, x: this.x, y: this.y, radius: 8 });
    if (type === 'airball') { g.sound('airball', this.floor, this.x, this.y, { radius: 16, ghost: true }); g.emit({ ev: 'flicker', floor: this.floor, x: this.x, y: this.y, radius: 6 }); }
    if (type === 'sing') g.sound(this.is('banshee') ? 'wail' : 'sing', this.floor, this.x, this.y, { radius: 16, ghost: true, text: this.gender });
    if (type === 'slam') {
      for (const d of this.near(g.map.doors, 6)) if (g.doors[d.id]) g.setDoor(d, false, { ghost: true, slam: true });
    }
    if (type === 'appear' || type === 'shadow') this.manifest = { kind: type, until: g.t + rng.range(2, 4), alpha: type === 'shadow' ? 0.55 : 1 };
    if (type === 'mist' || type === 'chase') this.manifest = { kind: type, until: g.t + 5, alpha: type === 'mist' ? 0.6 : 1, targetId: close ? target.id : null };
    if (type === 'sing') this.manifest = { kind: 'appear', until: g.t + 3, alpha: 0.8 };
    if (this.manifest) g.sound('whisper', this.floor, this.x, this.y, { radius: 8, ghost: true });
    g.activity = Math.min(10, g.activity + 3);

    const flame = this.flameNear(3);
    if (flame && rng.chance(0.5)) this.blowOut(flame);

    let watched = false;
    for (const p of g.alivePlayers()) {
      const d = this.distTo(p);
      if (d > 9 || g.inTruck(p)) continue;
      if (d > 2.5 && !this.clearTo(p.x, p.y)) continue;
      watched = true;
      g.drainSanity(p, drain * (d < 4 ? 1 : 0.6));
      g.emit({ ev: 'scare', strength: drain }, p.id);
    }
    if (watched) g.complete('event');
    return type;
  }

  updateManifest(dt) {
    const g = this.game, m = this.manifest;
    if (g.t >= m.until) { this.manifest = null; return; }
    const target = m.targetId && g.players.get(m.targetId);
    if (target && target.alive && target.floor === this.floor) {
      this.moveToward({ floor: target.floor, x: target.x, y: target.y }, m.kind === 'mist' ? 1.0 : 1.5, dt);
      if (this.distTo(target) < 0.7) {
        g.drainSanity(target, this.is('oni') ? 20 : 10);
        g.sound('airball', this.floor, this.x, this.y, { radius: 12, ghost: true });
        g.emit({ ev: 'scare', strength: 20 }, target.id);
        this.manifest = null;
      }
    }
  }

  // ───────────────────────── abilities & sounds ─────────────────────────
  special() {
    const g = this.game, rng = g.rng;
    const players = g.alivePlayers().filter(p => !g.inTruck(p));
    if (!players.length || g.phase !== 'investigation') return;
    if (this.is('wraith') && rng.chance(0.6)) {
      const p = rng.pick(players);
      this.floor = p.floor; this.x = p.x; this.y = p.y; this.path = [];
      g.emf.push({ floor: p.floor, x: p.x, y: p.y, level: this.evidence.has('EMF') && rng.chance(0.25) ? 5 : 2, until: g.t + 20 });
    } else if (this.is('jinn') && g.power()) {
      const f = g.fuse.spot;
      for (const p of players) {
        if (p.floor === f.floor && Math.hypot(p.x - f.x, p.y - f.y) < 4) {
          g.drainSanity(p, 25);
          g.emf.push({ floor: f.floor, x: f.x, y: f.y, level: this.evidence.has('EMF') ? 5 : 2, until: g.t + 20 });
          g.sound('airball', f.floor, f.x, f.y, { radius: 10, ghost: true });
        }
      }
    } else if (this.is('yurei')) {
      for (const d of this.near(g.map.doors, 5)) if (g.doors[d.id]) g.setDoor(d, false, { ghost: true, slam: true });
      for (const p of players) if (this.distTo(p) < 6) g.drainSanity(p, 15);
    } else if (this.is('hollow')) {
      this.fakeCall(players);
    } else if (this.is('banshee') && this.target()) {
      g.sound('wail', this.floor, this.x, this.y, { radius: 7, ghost: true });
    }
  }

  /** Hollow: a message in a teammate's name, pointing somewhere they are not. */
  fakeCall(players) {
    const g = this.game, rng = g.rng;
    const speaker = rng.pick(players);
    const listeners = g.alivePlayers().filter(p => p !== speaker);
    const rooms = g.map.rooms.filter(r => !r.truck && Math.hypot(r.cx - speaker.x, r.cy - speaker.y) > 8);
    if (!rooms.length) return;
    const room = rng.pick(rooms);
    const line = rng.pick(['Come here, I found something', 'Help me', 'It\'s in here', 'Over here, quick']);
    const msg = { ev: 'chat', from: speaker.name, fromId: speaker.id, color: speaker.color, text: `${line} (${room.name})`, channel: 'radio' };
    if (!listeners.length) g.emit(Object.assign(msg, { from: 'Dispatch', fromId: null }), speaker.id);
    else for (const p of listeners) g.emit(msg, p.id);
    g.fakeMarker = { id: speaker.id, floor: room.floor, x: room.cx, y: room.cy, until: g.t + 8 };
  }

  paranormalSound() {
    const g = this.game, rng = g.rng;
    const room = this.room();
    const pool = ['whisper', 'groan', 'knock', 'hum', 'scrape', 'whine'];
    if (g.map.floors[this.floor].level < 0 || /hollowmere|blackmere/.test(g.map.id)) pool.push('pipe', 'pipe');
    if (room && room.outdoor) pool.push('fence', 'fence');
    const kind = this.is('banshee') && rng.chance(0.35) ? 'wail' : this.is('deogen') && rng.chance(0.4) ? 'breath' : rng.pick(pool);
    g.sound(kind, this.floor, this.x, this.y, { radius: this.is('myling') ? 9 : 6, ghost: true, text: this.gender });
  }

  updateDots() {
    const g = this.game, rng = g.rng;
    this.nextDots = g.t + rng.range(5, 12);
    if (!this.evidence.has('DOTS')) return;
    this.dotsUntil = g.t + rng.range(1.8, 3.2);
  }

  onPlayerToggle(kind, obj) {
    if (this.is('echo')) this.echoQueue.push({ at: this.game.t + this.game.rng.range(8, 15), kind, id: obj.id, floor: obj.floor, x: obj.x, y: obj.y });
  }

  processEcho() {
    const g = this.game;
    while (this.echoQueue.length && this.echoQueue[0].at <= g.t) {
      const e = this.echoQueue.shift();
      const list = e.kind === 'door' ? g.map.doors.filter(d => !d.locked) : g.map.switches;
      const options = list.filter(o => o.id !== e.id && o.floor === e.floor && Math.hypot(o.x - e.x, o.y - e.y) <= 12);
      if (!options.length) continue;
      options.sort((a, b) => Math.hypot(a.x - e.x, a.y - e.y) - Math.hypot(b.x - e.x, b.y - e.y));
      const o = options[0];
      if (e.kind === 'door') g.setDoor(o, !g.doors[o.id], { ghost: true });
      else g.toggleLight(o, 'ghost');
      this.record(o.floor, o.x, o.y, true);
      g.echoes = (g.echoes || 0) + 1;
    }
  }

  onSpeak() {}

  onCommunicate(p, comm) {
    const g = this.game, rng = g.rng;
    if (this.hunt || this.distTo(p) > 6 || (this.is('shade') && this.playersInRoom(this.room()).includes(p))) return;
    if (!rng.chance(g.settings.activityLevel === 'high' ? 0.5 : 0.35)) return;
    if (comm === 'sign') { g.sound('knock', this.floor, this.x, this.y, { radius: 14, ghost: true }); this.record(this.floor, this.x, this.y, false); }
    else if (comm === 'show') this.event('appear');
    else if (comm === 'open' || comm === 'close') {
      const doors = g.map.doors.filter(d => !d.locked && d.floor === p.floor && !!g.doors[d.id] === (comm === 'close') && Math.hypot(d.x - this.x, d.y - this.y) < 6);
      if (doors.length) { const d = rng.pick(doors); g.setDoor(d, comm === 'open', { ghost: true }); this.record(d.floor, d.x, d.y, true); }
    } else if (comm === 'throw') this.interact('throw');
    else this.interact('switch');
  }

  onHide() {}
  onItemMoved(it) { this.movedItems.add(it.id); }

  onPhotographed() {
    if (!this.is('phantom')) return;
    this.manifest = null;
    this.invisibleUntil = this.game.t + 4;
  }

  /** Incense smoke reached the ghost. */
  incense(effect) {
    const g = this.game;
    g.complete('cleanse');
    if (this.is('gallu')) this.enrage();
    if (this.hunt) {
      const seconds = this.trait.blind || 5;
      this.blindUntil = g.t + seconds;
      if (effect === 'slow') this.slowUntil = g.t + 5;
      if (effect === 'halt') this.haltUntil = g.t + 5;
      this.hunt.lastKnown = null;
      this.hunt.mul = 1;
      return;
    }
    this.incenseUntil = g.t + (this.trait.incenseBlock || T.incenseBlock);
    // "Prevent a hunt for 90 s": counts once 90 s pass without one starting.
    this.preventCheckAt = this.preventCheckAt || g.t + 90;
    if (this.is('yurei')) {
      this.confinedUntil = g.t + 90;
      [this.floor, this.x, this.y] = this.randomIn(this.favRoom);
      this.path = [];
    }
  }

  /** What an observer could see right now (never includes the type). */
  view() {
    const g = this.game;
    if (g.t < this.invisibleUntil) return null;
    if (this.hunt) {
      return this.hunt.visible ? { floor: this.floor, x: this.x, y: this.y, a: this.heading, alpha: 1, form: this.hunt.form || 'figure', hunting: true, breath: this.is('hantu') && !g.power() } : null;
    }
    if (!this.manifest) return null;
    return { floor: this.floor, x: this.x, y: this.y, a: this.heading, alpha: this.manifest.alpha, form: this.manifest.kind === 'mist' ? 'mist' : this.manifest.kind === 'shadow' ? 'shadow' : 'figure' };
  }
}

module.exports = { Ghost, visibleEvidence, ELECTRONICS };
