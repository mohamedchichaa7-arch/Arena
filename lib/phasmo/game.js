'use strict';
/**
 * Authoritative simulation of one contract. Time is simulated (this.t, seconds) and all randomness comes from a
 * seeded RNG, so tests can replay a contract exactly. Ghost behaviour lives in ghost.js, held/placed equipment in
 * tools.js, cursed possessions in cursed.js and per-player snapshots in snapshot.js.
 */
const G = require('../../public/phasmo/shared/geom');
const MC = require('../../public/phasmo/shared/mapc');
const MOVE = require('../../public/phasmo/shared/move');
const MAPS = require('../../public/phasmo/data/maps');
const DIFF = require('../../public/phasmo/data/difficulty');
const MISC = require('../../public/phasmo/data/misc');
const EQ = require('../../public/phasmo/data/equipment');
const GH = require('../../public/phasmo/data/ghosts');
const { computePayMultiplier, penalisedMultiplier } = require('../../public/phasmo/shared/pay');
const { createRng } = require('./rng');
const { createNav } = require('./nav');
const { Ghost } = require('./ghost');
const tools = require('./tools');
const cursed = require('./cursed');

const T = MISC.TUNING;
const DT = MOVE.STEP;

class Game {
  constructor(opts) {
    this.rng = createRng(opts.seed || 1);
    this.seed = opts.seed || 1;
    this.settings = Object.assign({}, DIFF.BY_ID.amateur.settings, opts.settings || {});
    this.difficultyId = opts.difficultyId || null;
    this.training = !!opts.training;
    this.originals = opts.originals !== false;
    this.mapMemory = opts.mapMemory || 'walls';
    this.sandbox = !!opts.sandbox;

    const spec = MAPS.BY_ID[opts.mapId] || MAPS.BY_ID.willow_court;
    this.section = spec.sections ? (opts.section !== undefined ? opts.section : this.rng.int(0, spec.sections.length - 1)) : 0;
    this.map = MC.compile(spec, { section: this.section });
    this.nav = createNav(this.map);
    this.huntNav = createNav(this.map, { lockdown: true });
    this.size = this.map.size;

    this.weather = this.settings.weather;
    if (this.weather === 'random' || !MISC.WEATHER[this.weather]) {
      this.weather = this.rng.chance(MISC.BLOOD_MOON_CHANCE) ? 'blood_moon' : this.rng.pick(Object.keys(MISC.WEATHER).filter(w => w !== 'blood_moon'));
    }

    this.t = 0;
    this.phase = this.settings.setupTime > 0 ? 'setup' : 'investigation';
    this.setupEnds = this.settings.setupTime;
    this.out = [];
    this.geomRev = 1;
    this.worldRev = 1;
    this.itemsRev = 1;
    this.geoCache = new Map();

    this.doors = {};
    const frac = (this.size === 'small' ? DIFF.DOORS_OPEN_FRACTION.small : DIFF.DOORS_OPEN_FRACTION.other)[this.settings.doorsOpen] || 0;
    for (const d of this.map.doors) this.doors[d.id] = !d.exterior && !d.locked && this.rng.chance(frac);
    this.lockdown = false;
    this.lights = {};
    const liveSpots = this.map.fuseSpots.filter(s => !this.map.rooms[s.room].sealed);
    this.fuse = { state: this.settings.fuseBoxStart, spot: this.rng.pick(liveSpots.length ? liveSpots : this.map.fuseSpots) };

    this.items = new Map();
    this.nextItem = 1;
    this.prints = [];
    this.emf = [];
    this.salt = [];
    this.ghostSounds = [];
    this.motionLog = [];
    this.soundLog = [];
    this.activity = 0;
    this.photos = [];
    this.recordings = [];
    this.videos = [];
    this.notes = [];
    this.journal = { evidence: {}, crossed: {}, guess: null, room: null };
    this.bodies = [];
    this.stats = { hunts: 0, kills: 0 };

    // Hiding places: fewer on harder difficulties (a couple more stay open for 3–4 players).
    const spots = this.map.floors.flatMap(f => f.hiding);
    let keep = Math.round(spots.length * (DIFF.HIDING_KEEP[this.settings.hidingPlaces] ?? 1));
    if (opts.players && opts.players.length >= 3 && keep < spots.length) keep += this.rng.int(1, 2);
    this.blockedSpots = new Set(this.rng.shuffle(spots).slice(Math.min(spots.length, keep)).map(s => s.id));

    this.temps = this.map.rooms.map(r => {
      if (r.outdoor || r.truck) return MISC.WEATHER[this.weather].outdoor;
      return (this.fuse.state === 'on' ? 15 : 11) + this.rng.range(-1, 1.5);
    });

    this.players = new Map();
    (opts.players || []).forEach((p, i) => this.addPlayer(p, i));
    this.spawnLoadout(opts.players || []);

    this.ghost = new Ghost(this, { type: opts.ghostType, room: opts.ghostRoom });
    this.cursed = cursed.place(this);

    const boneRooms = this.map.rooms.filter(r => r.ghost);
    const br = this.rng.pick(boneRooms);
    this.bone = br ? { floor: br.floor, x: br.cx - 0.5, y: br.cy + 0.4, found: false } : null;

    // Only offer objectives the team actually has the gear for (never chosen by ghost type, which would leak it).
    const has = type => [...this.items.values()].some(it => it.type === type);
    const needs = { photo: ['photo'], cleanse: ['incense', 'igniter'], prevent: ['incense', 'igniter'], motion: ['motion'], record: ['recorder'], flame: ['firelight', 'igniter'], salt: ['salt'], crucifix: ['crucifix'] };
    const pool = Object.keys(MISC.OBJECTIVES).filter(id => (needs[id] || []).every(has));
    this.objectives = this.rng.shuffle(pool).slice(0, 3).map(id => ({ id, done: false }));
    this.results = null;
  }

  // ───────────────────────── players ─────────────────────────
  addPlayer(info, index) {
    const sp = this.map.spawns[index % this.map.spawns.length];
    const p = {
      id: info.id, name: info.name || 'Player', color: info.color || MISC.PROGRESSION.colors[index % 4],
      level: info.level || 0, tiers: info.tiers || {}, alive: !info.spectator, spectator: !!info.spectator,
      connected: true, disconnectedAt: 0, floor: sp.floor, x: sp.x, y: sp.y, aim: 0, stamina: 100, exhausted: false,
      sanity: Number(this.settings.startingSanity), inv: [null, null, null], head: null, slot: 0, hidden: null,
      flash: false, inputs: [], lastSeq: 0, budget: 4, stairLock: false, watch: null, moving: false, sprinting: false,
      crouch: false, speakingUntil: 0, boost: false, medUntil: 0, medRate: 0, cursedSanity: false, readyLeave: false,
      deaths: 0, inDanger: false, readings: {}, photoCooldown: 0,
    };
    this.players.set(p.id, p);
    return p;
  }

  spawnLoadout(list) {
    const truck = this.map.truck;
    let n = 0;
    const counts = {};
    for (const info of list) {
      const player = this.players.get(info.id);
      for (const [type, count] of Object.entries(info.loadout || {})) {
        const def = EQ.BY_ID[type];
        if (!def) continue;
        for (let i = 0; i < count; i++) {
          if ((counts[type] || 0) >= def.max) break;
          counts[type] = (counts[type] || 0) + 1;
          const tier = Math.max(1, Math.min(3, (info.tiers || {})[type] || 1));
          this.createItem(type, tier, {
            owner: info.id, floor: truck.floor,
            x: truck.x + 0.4 + (n % 5) * 0.5, y: truck.y + truck.h - 0.5 - Math.floor(n / 5) * 0.55,
          });
          n++;
        }
      }
      // Everyone steps out of the truck already holding one of their flashlights.
      const torch = [...this.items.values()].find(it => it.type === 'flashlight' && it.owner === info.id && !it.holder);
      if (torch && player && player.alive) { torch.holder = player.id; player.inv[0] = torch.id; player.slot = 0; }
    }
  }

  createItem(type, tier, props) {
    const def = EQ.BY_ID[type];
    const tp = def ? def.tiers[tier - 1] : {};
    const it = Object.assign({
      id: 'i' + this.nextItem++, type, tier, holder: null, placed: false, on: false, rot: 0,
      uses: tp.uses ?? (type === 'photo' ? tp.shots : undefined), fuel: tp.seconds, owner: null, lost: false, consumed: false,
    }, props);
    this.items.set(it.id, it);
    this.itemsRev++;
    return it;
  }

  param(it) { const d = EQ.BY_ID[it.type]; return d ? d.tiers[it.tier - 1] : {}; }

  held(p) {
    const id = p.slot === 3 ? p.head : p.inv[p.slot];
    return id ? this.items.get(id) || null : null;
  }
  carried(p) { return p.inv.concat(p.head).filter(Boolean).map(id => this.items.get(id)).filter(Boolean); }
  has(p, type) { return this.carried(p).find(it => it.type === type) || null; }

  giveItem(p, it) {
    if (it.type === 'headgear' && !p.head) { p.head = it.id; }
    else {
      let slot = p.slot < 3 && !p.inv[p.slot] ? p.slot : p.inv.indexOf(null);
      if (slot < 0) { slot = p.slot < 3 ? p.slot : 0; this.dropItem(p, p.inv[slot]); }
      p.inv[slot] = it.id; p.slot = slot;
    }
    it.holder = p.id; it.placed = false; it.mounted = null;
    if (it.type === 'headgear') it.on = true;
    this.ghost.onItemMoved(it);
    this.itemsRev++;
  }

  dropItem(p, id, at) {
    const it = this.items.get(id);
    if (!it) return;
    const i = p.inv.indexOf(id);
    if (i >= 0) p.inv[i] = null;
    if (p.head === id) p.head = null;
    it.holder = null; it.floor = p.floor;
    const ax = at ? at.x : p.x + Math.cos(p.aim) * 0.45;
    const ay = at ? at.y : p.y + Math.sin(p.aim) * 0.45;
    const clear = G.lineClear(this.geo(p.floor).sight, p.x, p.y, ax, ay);
    it.x = clear ? ax : p.x; it.y = clear ? ay : p.y; it.rot = p.aim;
    // A dropped flashlight stays on (handy for lighting a corridor).
    if (it.type === 'flashlight') it.on = p.flash && !p.inv.some(o => o && this.items.get(o)?.type === 'flashlight');
    if (it.type === 'flashlight' && it.on) p.flash = false;
    this.itemsRev++;
  }

  removeItem(it) {
    for (const p of this.players.values()) {
      p.inv = p.inv.map(x => (x === it.id ? null : x));
      if (p.head === it.id) p.head = null;
    }
    this.items.delete(it.id);
    this.itemsRev++;
  }

  consume(it) {
    it.consumed = true;
    this.consumed = this.consumed || [];
    this.consumed.push(it);
    this.removeItem(it);
  }

  inTruck(p) {
    const tr = this.map.truck;
    return p.floor === tr.floor && p.x >= tr.x && p.x <= tr.x + tr.w && p.y >= tr.y && p.y <= tr.y + tr.h;
  }

  alivePlayers() { return [...this.players.values()].filter(p => p.alive); }

  teamSanity() {
    const alive = this.alivePlayers();
    return alive.length ? alive.reduce((a, p) => a + p.sanity, 0) / alive.length : 100;
  }

  drainSanity(p, amount) {
    if (!p.alive) return;
    p.sanity = Math.max(0, Math.min(100, p.sanity - amount));
  }

  // ───────────────────────── geometry ─────────────────────────
  geo(floor) {
    let c = this.geoCache.get(floor);
    if (!c || c.rev !== this.geomRev) {
      c = MC.geometry(this.map, floor, this.lockdown ? this.effectiveDoors() : this.doors);
      c.rev = this.geomRev;
      this.geoCache.set(floor, c);
    }
    return c;
  }
  effectiveDoors() {
    if (!this.lockdown) return this.doors;
    const out = Object.assign({}, this.doors);
    for (const d of this.map.doors) if (d.exterior) out[d.id] = false;
    return out;
  }
  roomAt(floor, x, y) { return this.map.roomAt(floor, x, y); }

  setDoor(door, open, opts) {
    if (door.locked || (this.lockdown && door.exterior)) return false;
    if (this.doors[door.id] === open) return false;
    this.doors[door.id] = open;
    this.geomRev++; this.worldRev++;
    const slam = opts && opts.slam;
    this.sound(slam ? 'slam' : open ? 'door_open' : 'door_close', door.floor, door.x, door.y, { radius: slam ? 30 : 14, ghost: opts && opts.ghost });
    return true;
  }

  power() { return this.fuse.state === 'on'; }
  lightOn(roomIdx) { return this.power() && !!this.lights[roomIdx]; }
  lightsOnCount() { return Object.values(this.lights).filter(Boolean).length; }

  toggleLight(sw, by) {
    this.lights[sw.room] = !this.lights[sw.room];
    this.worldRev++;
    this.sound('switch', sw.floor, sw.x, sw.y, { radius: 8, ghost: by === 'ghost' });
    if (this.power() && this.lightsOnCount() > DIFF.BREAKER_LIMIT[this.size]) this.tripBreaker();
  }
  tripBreaker() {
    if (this.fuse.state !== 'on') return;
    this.fuse.state = 'off';
    this.worldRev++;
    this.sound('breaker', this.fuse.spot.floor, this.fuse.spot.x, this.fuse.spot.y, { radius: 25 });
  }

  // ───────────────────────── sound, events, light & sight ─────────────────────────
  emit(ev, to) { this.out.push({ to: to === undefined ? null : to, msg: Object.assign({ type: 'ph-ev' }, ev) }); }

  /** Positional sound: heard on the same floor, muffled from adjacent floors. */
  sound(kind, floor, x, y, opts) {
    const o = opts || {};
    const radius = o.radius || 20;
    const level = f => this.map.floors[f].level;
    for (const p of this.players.values()) {
      if (p.id === o.except) continue;
      const d = Math.hypot(p.x - x, p.y - y);
      const dead = !p.alive;
      const same = p.floor === floor;
      const near = Math.abs(level(p.floor) - level(floor)) === 1;
      if (dead || (same && d <= radius) || (near && d <= radius * 0.55)) {
        this.emit({ ev: 'sound', kind, x, y, floor, muffled: !same && !dead, text: o.text }, p.id);
      }
    }
    if (o.ghost) {
      this.ghostSounds.push({ kind, floor, x, y, t: this.t });
      if (this.ghostSounds.length > 30) this.ghostSounds.shift();
    }
    tools.hearSensors(this, kind, floor, x, y, o);
  }

  canSee(p, floor, x, y, fovDeg, range) {
    if (p.floor !== floor) return false;
    const d = Math.hypot(x - p.x, y - p.y);
    if (d > T.awareness && !G.inCone(p.x, p.y, p.aim, (fovDeg || T.fov + 10) * Math.PI / 180, range || T.viewRange, x, y)) return false;
    return G.lineClear(this.geo(floor).sight, p.x, p.y, x, y);
  }

  isLit(floor, x, y, viewer) {
    const room = this.roomAt(floor, x, y);
    if (room && this.lightOn(room.idx)) return true;
    const sight = this.geo(floor).sight;
    for (const it of this.items.values()) {
      if (it.floor !== floor || it.holder) continue;
      let r = 0;
      if (it.type === 'firelight' && it.on) r = this.param(it).radius + 0.8;
      else if (it.type === 'glowstick' && it.on) r = 3.5;
      else if (it.type === 'flashlight' && it.on && G.inCone(it.x, it.y, it.rot, this.param(it).fov * Math.PI / 180, this.param(it).range, x, y)) r = 99;
      if (r && Math.hypot(it.x - x, it.y - y) <= r && G.lineClear(sight, it.x, it.y, x, y)) return true;
    }
    for (const p of this.players.values()) {
      if (!p.alive || p.floor !== floor) continue;
      const beam = tools.beamOf(this, p);
      if (beam && G.inCone(p.x, p.y, p.aim, beam.fov * Math.PI / 180, beam.range, x, y) && G.lineClear(sight, p.x, p.y, x, y)) return true;
    }
    if (viewer) {
      const head = viewer.head && this.items.get(viewer.head);
      if (head && head.on && this.param(head).mode === 'nv') return true;
    }
    return false;
  }

  /** Fixed and worn cameras (used by truck feeds, Goryo and Scribe). */
  cameras() {
    const out = [];
    for (const it of this.items.values()) {
      if (it.type === 'camera' && it.placed) out.push({ id: it.id, floor: it.floor, x: it.x, y: it.y, rot: it.rot, fov: this.param(it).fov, range: this.param(it).range, kind: 'camera', tier: it.tier });
    }
    for (const p of this.players.values()) {
      const head = p.head && this.items.get(p.head);
      if (p.alive && head && head.on && this.param(head).mode === 'cam') out.push({ id: 'head:' + p.id, floor: p.floor, x: p.x, y: p.y, rot: p.aim, fov: 70, range: 8, kind: 'head', name: p.name, tier: head.tier });
      const it = p.alive && this.held(p);
      if (it && it.type === 'camera' && it.on) out.push({ id: 'held:' + p.id, floor: p.floor, x: p.x, y: p.y, rot: p.aim, fov: this.param(it).fov, range: this.param(it).range, kind: 'held', name: p.name, tier: it.tier });
    }
    return out;
  }
  inCameraView(floor, x, y) {
    return this.cameras().some(c => c.floor === floor && G.inCone(c.x, c.y, c.rot, c.fov * Math.PI / 180, c.range, x, y) && G.lineClear(this.geo(floor).sight, c.x, c.y, x, y));
  }

  // ───────────────────────── input & actions ─────────────────────────
  input(pid, list) {
    const p = this.players.get(pid);
    if (!p || !Array.isArray(list)) return;
    for (const i of list.slice(0, 10)) {
      if (!i || !Number.isFinite(i.seq) || i.seq <= p.lastSeq || (p.inputs.length && i.seq <= p.inputs[p.inputs.length - 1].seq)) continue;
      p.inputs.push({ seq: i.seq, mx: +i.mx || 0, my: +i.my || 0, aim: Number.isFinite(i.aim) ? i.aim : p.aim, sprint: !!i.sprint, crouch: !!i.crouch });
    }
    if (p.inputs.length > 20) p.inputs.splice(0, p.inputs.length - 20);
  }

  moveContext(p) {
    const geo = this.geo(p.floor);
    return { solid: geo.solid, rects: geo.rects, speedPct: Number(this.settings.playerSpeed), sprinting: this.settings.sprinting };
  }

  applyInputs(p) {
    p.budget = Math.min(6, p.budget + 1);
    let n = p.inputs.length > 3 ? 2 : 1;
    while (n-- > 0 && p.inputs.length && p.budget >= 1) {
      const i = p.inputs.shift();
      p.budget -= 1;
      p.lastSeq = i.seq;
      p.aim = i.aim;
      if (!p.alive || p.hidden) continue;
      const fromX = p.x, fromY = p.y, fromFloor = p.floor;
      const r = MOVE.step(p, i, this.moveContext(p), DT);
      p.moving = r.moving; p.sprinting = r.sprint; p.crouch = r.crouch;
      p.lastInputAt = this.t;
      // Footsteps others can hear (crouching is silent).
      p.stride = (p.stride || 0) + Math.hypot(p.x - fromX, p.y - fromY);
      if (p.stride > (r.sprint ? 1 : 0.8)) {
        p.stride = 0;
        if (!r.crouch) this.sound('footstep', p.floor, p.x, p.y, { radius: r.sprint ? 14 : 9, except: p.id });
      }
      const atX = p.x, atY = p.y;
      if (MOVE.stairs(p, this.map)) this.usedStairs(p, fromFloor, atX, atY);
    }
    if (p.lastInputAt === undefined || this.t - p.lastInputAt > 0.3) { p.moving = false; p.sprinting = false; }
  }

  /** Someone changed floors: a fade for them, footsteps on the stairs for everyone who can hear. */
  usedStairs(p, fromFloor, x, y) {
    this.emit({ ev: 'stairs' }, p.id);
    this.sound('stairs', fromFloor, x, y, { radius: 12, except: p.id });
    this.sound('stairs', p.floor, p.x, p.y, { radius: 12, except: p.id });
  }

  reachable(p, floor, x, y, extra) {
    return p.floor === floor && Math.hypot(x - p.x, y - p.y) <= T.reach + (extra || 0.25);
  }
  reachableSeen(p, floor, x, y) {
    return this.reachable(p, floor, x, y) && G.lineClear(this.geo(floor).sight, p.x, p.y, x, y);
  }

  act(pid, a) {
    const p = this.players.get(pid);
    if (!p || !a || this.phase === 'ended') return;
    if (a.act === 'chat') return this.chat(p, a);
    if (a.act === 'truck') return this.truckCommand(p, a);
    if (this.phase === 'journal' || !p.alive) return;
    if (a.act === 'select') {
      const s = Number(a.slot);
      if (s >= 0 && s <= 3) p.slot = Math.floor(s);
      return;
    }
    if (a.act === 'flashlight') return tools.toggleFlashlight(this, p);
    if (a.act === 'phrase') return this.phrase(p, a.id);
    if (a.act === 'interact') return this.interact(p, a);
    // The Training map can stage a harmless practice hunt for the tutorial.
    if (a.act === 'practice-hunt' && this.training && !this.ghost.hunt) {
      this.ghost.startHunt('training');
      this.ghost.hunt.graceUntil = this.ghost.hunt.end + 60;
      return;
    }
    if (p.hidden) return;
    if (a.act === 'drop') {
      const it = this.held(p);
      if (it) { this.dropItem(p, it.id); this.ghost.onItemMoved(it); this.sound('drop', p.floor, p.x, p.y, { radius: 6 }); }
      return;
    }
    if (a.act === 'use') return tools.use(this, p, a);
    if (a.act === 'place') return tools.place(this, p, a);
    if (a.act === 'cursed') return cursed.act(this, p, a);
  }

  interact(p, a) {
    if (a.kind === 'unhide' || (p.hidden && a.kind === 'hide')) return this.unhide(p);
    if (p.hidden) return;
    if (a.kind === 'door') {
      const d = this.map.doors.find(x => x.id === a.id);
      if (!d || !this.reachable(p, d.floor, d.x, d.y, 0.3)) return;
      if (d.locked || (this.lockdown && d.exterior)) return this.sound('locked', d.floor, d.x, d.y, { radius: 5 });
      if (this.setDoor(d, !this.doors[d.id])) this.ghost.onPlayerToggle('door', d);
    } else if (a.kind === 'switch') {
      const s = this.map.switches.find(x => x.id === a.id);
      if (!s || !this.reachableSeen(p, s.floor, s.x, s.y)) return;
      this.toggleLight(s, p.id);
      this.ghost.onPlayerToggle('switch', s);
    } else if (a.kind === 'fuse') {
      const f = this.fuse.spot;
      if (!this.reachableSeen(p, f.floor, f.x, f.y)) return;
      if (this.fuse.state === 'broken') return this.sound('locked', f.floor, f.x, f.y, { radius: 6 });
      this.fuse.state = this.fuse.state === 'on' ? 'off' : 'on';
      this.worldRev++;
      this.sound(this.fuse.state === 'on' ? 'fuse_on' : 'breaker', f.floor, f.x, f.y, { radius: 20 });
    } else if (a.kind === 'item') {
      const it = this.items.get(a.id);
      if (!it || it.holder || it.fixed || !this.reachableSeen(p, it.floor, it.x, it.y)) return;
      if (it.type === 'glowstick' || it.type === 'saltpile') return;
      if (it.type === 'firelight' && it.on) { it.on = false; this.itemsRev++; return; }
      if (it.mounted) { const cam = this.items.get(it.mounted); if (cam) cam.tripod = null; }
      if (it.tripod) { const tr = this.items.get(it.tripod); if (tr) tr.mounted = null; it.tripod = null; }
      this.giveItem(p, it);
      this.sound('pickup', p.floor, p.x, p.y, { radius: 6 });
    } else if (a.kind === 'hide') {
      const spot = this.map.floors[p.floor].hiding.find(h => h.id === a.id);
      if (!spot || this.blockedSpots.has(spot.id) || !this.reachableSeen(p, spot.floor, spot.x, spot.y)) return;
      p.hideFrom = { x: p.x, y: p.y };
      p.hidden = spot.id; p.x = spot.x; p.y = spot.y; p.moving = false; p.sprinting = false;
      this.sound('closet', p.floor, p.x, p.y, { radius: 10 });
      this.ghost.onHide(p, spot);
    } else if (a.kind === 'stairs') {
      const s = this.map.stairs.find(x => x.id === a.id);
      const end = s && (s.a.floor === p.floor ? s.a : s.b.floor === p.floor ? s.b : null);
      if (!end || !this.reachable(p, end.floor, end.x, end.y, 0.5) || !G.lineClear(this.geo(end.floor).sight, p.x, p.y, end.x, end.y)) return;
      const fromFloor = p.floor, fromX = p.x, fromY = p.y;
      if (MOVE.takeStairs(p, this.map, s.id, T.reach + 0.5)) this.usedStairs(p, fromFloor, fromX, fromY);
    } else if (a.kind === 'cursed') {
      cursed.act(this, p, a);
    }
  }

  unhide(p) {
    if (!p.hidden) return;
    p.hidden = null;
    if (p.hideFrom) { p.x = p.hideFrom.x; p.y = p.hideFrom.y; }
    this.sound('closet', p.floor, p.x, p.y, { radius: 10 });
  }

  phrase(p, id) {
    const phrase = MISC.PHRASES.find(x => x.id === id);
    if (!phrase || this.t - (p.lastPhraseAt || -9) < 1) return;
    p.lastPhraseAt = this.t;
    p.speakingUntil = this.t + 2;
    this.say(p, phrase.text, 'near');
    this.ghost.onSpeak(p);
    if (phrase.spirit) tools.spiritAnswer(this, p, phrase);
    if (phrase.comm) this.ghost.onCommunicate(p, phrase.comm);
  }

  chat(p, a) {
    const text = String(a.text || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 160);
    if (!text || this.t - (p.lastChatAt || -9) < 0.5) return;
    p.lastChatAt = this.t;
    if (p.alive) { p.speakingUntil = this.t + 2; this.ghost.onSpeak(p); }
    this.say(p, text, a.channel === 'radio' ? 'radio' : 'near');
  }

  /** Dead players only reach the dead; proximity chat carries through walls only at short range. */
  say(from, text, channel) {
    for (const p of this.players.values()) {
      if (!from.alive) { if (p.alive) continue; }
      else if (channel === 'near' && p.alive && p !== from) {
        if (p.floor !== from.floor) continue;
        const d = Math.hypot(p.x - from.x, p.y - from.y);
        const los = G.lineClear(this.geo(from.floor).sight, from.x, from.y, p.x, p.y);
        if (d > (los ? 12 : 4)) continue;
      }
      this.emit({ ev: 'chat', from: from.name, fromId: from.id, color: from.color, text, channel: from.alive ? channel : 'dead' }, p.id);
    }
  }

  truckCommand(p, a) {
    const inTruck = this.inTruck(p) || !p.alive || this.phase === 'journal';
    const cmd = a.cmd;
    // The pocket journal works anywhere; the rest needs the truck.
    if (cmd === 'evidence' && GH.EVIDENCE.includes(a.ev)) {
      this.journal.evidence[a.ev] = a.state === 'found' || a.state === 'no' ? a.state : null;
    } else if (cmd === 'cross' && GH.BY_ID[a.id]) {
      this.journal.crossed[a.id] = !!a.on;
    } else if (cmd === 'guess') {
      if (a.id && !GH.BY_ID[a.id]) return;
      this.journal.guess = a.id || null;
    } else if (!inTruck) {
      return;
    } else if (cmd === 'note') {
      const text = String(a.text || '').trim().slice(0, 140);
      if (text) { this.notes.push({ name: p.name, text }); if (this.notes.length > 30) this.notes.shift(); }
    } else if (cmd === 'room') {
      const r = this.map.roomById[a.id];
      if (!r) return;
      this.journal.room = r.id;
      const obj = this.objectives.find(o => o.id === 'room');
      if (obj && r.idx === this.ghost.favRoom.idx) this.complete('room');
    } else if (cmd === 'leave' && p.alive && this.phase !== 'journal') {
      p.readyLeave = !p.readyLeave;
    } else if (cmd === 'submit' && this.phase === 'journal') {
      this.finish();
    } else if (cmd === 'rotate') {
      const cam = this.items.get(a.id);
      const tripod = cam && cam.tripod && this.items.get(cam.tripod);
      if (tripod && this.param(tripod).remote) { cam.rot += Math.sign(+a.dir || 0) * Math.PI / 8; this.itemsRev++; }
    } else if (cmd === 'sensorRange') {
      const s = this.items.get(a.id);
      if (s && s.type === 'soundsensor') {
        const ranges = this.param(s).ranges;
        s.range = ranges[(ranges.indexOf(s.range || ranges[0]) + 1) % ranges.length];
        this.itemsRev++;
      }
    } else return;
    this.emit({ ev: 'journal' });
  }

  complete(id) {
    const o = this.objectives.find(x => x.id === id);
    if (o && !o.done) { o.done = true; this.emit({ ev: 'objective', id }); }
  }

  // ───────────────────────── death & end ─────────────────────────
  die(p, cause) {
    if (!p.alive) return;
    p.alive = false; p.hidden = null; p.deaths++;
    this.stats.kills++;
    this.bodies.push({ id: p.id, name: p.name, color: p.color, floor: p.floor, x: p.x, y: p.y });
    for (const it of this.carried(p)) {
      if (this.settings.loseItems === 'on') it.lost = true;
      this.dropItem(p, it.id, { x: p.x + this.rng.range(-0.4, 0.4), y: p.y + this.rng.range(-0.4, 0.4) });
    }
    p.flash = false;
    this.sound('death', p.floor, p.x, p.y, { radius: 30 });
    this.emit({ ev: 'death', id: p.id, name: p.name, cause });
    this.ghost.onKill(p);
  }

  setConnected(pid, connected) {
    const p = this.players.get(pid);
    if (!p) return;
    p.connected = connected;
    p.disconnectedAt = connected ? 0 : this.t;
    if (!connected) { p.inputs.length = 0; p.moving = false; p.sprinting = false; p.readyLeave = false; }
    else { p.lastSeq = 0; p.inputs.length = 0; }
  }

  checkEnd() {
    if (this.phase === 'ended') return;
    if (this.phase === 'journal') {
      if (this.t >= this.journalEnds) this.finish();
      return;
    }
    const participants = [...this.players.values()].filter(p => !p.spectator);
    const alive = participants.filter(p => p.alive);
    if (!alive.length) {
      this.allDeadAt = this.allDeadAt ?? this.t;
      if (this.t - this.allDeadAt > 4) this.toJournal('Everyone died');
      return;
    }
    const present = alive.filter(p => p.connected);
    if (present.length && present.every(p => p.readyLeave && this.inTruck(p))) this.toJournal('The team drove away');
  }

  toJournal(reason) {
    this.phase = 'journal';
    this.endReason = reason;
    this.journalEnds = this.t + 60;
    if (this.ghost.hunt) this.ghost.endHunt(true);
    this.emit({ ev: 'phase', phase: 'journal', reason });
  }

  finish() {
    if (this.phase === 'ended') return;
    this.phase = 'ended';
    const g = this.ghost;
    const guess = this.journal.guess;
    const correct = guess === g.type;
    const info = computePayMultiplier(this.settings);
    let mult = this.training ? 0 : info.multiplier;
    if (!correct && !info.preset && mult > 1) mult = penalisedMultiplier(mult);
    const pay = MISC.PROGRESSION.payout;

    const photoSum = this.photos.slice().sort((a, b) => b.value - a.value).slice(0, pay.maxPhotos).reduce((a, x) => a + x.value, 0);
    const videoSum = this.videos.reduce((a, v) => a + pay.video + v.bonus, 0);
    const recordSum = this.recordings.slice(0, 3).reduce((a, r) => a + pay.record + r.bonus, 0);
    const done = this.objectives.filter(o => o.done).length;
    const team = (correct ? pay.correct : 0) + done * pay.objective + photoSum + videoSum + recordSum;

    const perPlayer = {};
    for (const p of this.players.values()) {
      if (p.spectator) continue;
      const survival = p.alive ? pay.survival : 0;
      const money = Math.round((team + survival) * mult);
      // Items lost on death, plus consumables used up.
      const lost = {};
      const all = [...this.items.values(), ...(this.consumed || [])];
      for (const it of all) {
        if (it.owner !== p.id || !(it.consumed || it.lost)) continue;
        if (this.settings.loseItems !== 'on' || this.training) continue;
        lost[it.type] = (lost[it.type] || 0) + 1;
      }
      perPlayer[p.id] = { name: p.name, money, xp: money, survived: p.alive, survival, lost };
    }
    this.results = {
      reason: this.endReason, correct,
      ghost: { type: g.type, name: g.name, age: g.age, gender: g.gender, room: g.favRoom.name, evidence: GH.BY_ID[g.type].evidence },
      guess, objectives: this.objectives.map(o => ({ id: o.id, text: MISC.OBJECTIVES[o.id], done: o.done })),
      photos: this.photos.map(x => ({ type: x.type, value: x.value, by: x.by })),
      videos: this.videos.length, recordings: this.recordings.length,
      breakdown: { correct: correct ? pay.correct : 0, objectives: done * pay.objective, photos: photoSum, videos: videoSum, recordings: recordSum, survival: pay.survival },
      multiplier: mult, baseMultiplier: info.multiplier, penalised: !correct && !info.preset && info.multiplier > 1,
      perPlayer, difficulty: this.difficultyId, weather: this.weather, map: this.map.id,
    };
    this.emit({ ev: 'phase', phase: 'ended' });
  }

  // ───────────────────────── tick ─────────────────────────
  step(dt) {
    dt = dt || DT;
    if (this.phase === 'ended') return;
    this.t += dt;
    if (this.phase === 'journal') { this.checkEnd(); return; }
    if (this.phase === 'setup' && this.t >= this.setupEnds) { this.phase = 'investigation'; this.emit({ ev: 'phase', phase: 'investigation' }); }

    for (const p of this.players.values()) {
      if (!p.connected && p.alive && this.t - p.disconnectedAt > T.disconnectGrace) this.die(p, 'disconnect');
      this.applyInputs(p);
      if (p.alive) this.updatePlayer(p, dt);
    }
    tools.update(this, dt);
    cursed.update(this, dt);
    this.ghost.update(dt);
    this.updateTemps(dt);
    this.expire(dt);
    this.checkEnd();
  }

  updatePlayer(p, dt) {
    if (p.medUntil > this.t) p.sanity = Math.min(100, p.sanity + p.medRate * dt);
    else p.boost = false;
    if (this.inTruck(p)) return;
    const drain = DIFF.DRAIN[this.size];
    let rate = (this.phase === 'setup' ? drain.setup : drain.main) * Number(this.settings.sanityDrain) / 100;
    const room = this.roomAt(p.floor, p.x, p.y);
    if (room && this.lightOn(room.idx)) rate *= T.litDrain;
    let mates = 0;
    for (const o of this.players.values()) if (o !== p && o.alive && o.floor === p.floor && Math.hypot(o.x - p.x, o.y - p.y) < T.mateRange) mates++;
    rate *= Math.pow(T.mateDrain, Math.min(2, mates));
    let flame = 0;
    for (const it of this.items.values()) {
      if (it.type === 'firelight' && it.on && !it.holder && it.floor === p.floor) {
        const tp = this.param(it);
        if (Math.hypot(it.x - p.x, it.y - p.y) <= tp.radius) flame = Math.max(flame, tp.reduce);
      }
    }
    rate *= 1 - flame;
    if ([...this.players.values()].filter(x => !x.spectator).length === 1) rate *= T.soloDrain;
    if (p.cursedSanity) rate *= 1.6;
    this.drainSanity(p, rate * dt);
  }

  updateTemps(dt) {
    const outdoor = MISC.WEATHER[this.weather].outdoor;
    const g = this.ghost;
    const freezing = g.evidence.has('FRZ');
    for (const r of this.map.rooms) {
      let target = r.outdoor || r.truck ? outdoor : (this.power() ? 15 : 10) + (this.lightOn(r.idx) ? 2 : 0);
      let rate = 0.15;
      if (!r.outdoor && !r.truck && r.idx === g.favRoom.idx) { target = freezing ? -7 : Math.max(3.5, target - 7); rate = 0.14; }
      else if (!r.outdoor && g.floor === r.floor && this.roomAt(g.floor, g.x, g.y) === r) { target -= freezing ? 9 : 3; rate = 0.1; }
      const cur = this.temps[r.idx];
      this.temps[r.idx] = cur + Math.sign(target - cur) * Math.min(Math.abs(target - cur), rate * dt);
    }
  }

  expire() {
    this.emf = this.emf.filter(e => e.until > this.t);
    this.prints = this.prints.filter(x => !x.until || x.until > this.t);
    this.activity = Math.max(0, this.activity - 0.004);
  }

  /** Test helper and server loop: advance by whole ticks. */
  run(seconds) { for (let i = 0; i < Math.round(seconds / DT); i++) this.step(DT); }

  drain() { const o = this.out; this.out = []; return o; }
}

module.exports = { Game, DT };
