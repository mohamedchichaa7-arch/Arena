'use strict';
/**
 * Per-player snapshots with interest management. Only what a player could perceive is sent: the ghost only when
 * visible to them (never its type), teammates only when close, items only on their floor. World and item lists are
 * resent only when they change.
 */
const MISC = require('../../public/phasmo/data/misc');
const tools = require('./tools');

const T = MISC.TUNING;
const r2 = v => Math.round(v * 100) / 100;
const band = s => (s > 70 ? 'high' : s > 40 ? 'mid' : s > 20 ? 'low' : 'critical');

function itemView(g, it) {
  const tp = g.param(it);
  const v = { id: it.id, type: it.type, tier: it.tier, on: it.on };
  if (it.uses !== undefined) v.uses = it.uses;
  if (it.fuel !== undefined) v.fuel = Math.max(0, Math.round(it.fuel));
  if (!it.holder) Object.assign(v, { floor: it.floor, x: r2(it.x), y: r2(it.y), rot: r2(it.rot), placed: it.placed });
  if (it.written) v.written = it.written;
  if (it.tripod) v.tripod = it.tripod;
  if (it.range) v.range = it.range;
  if (it.litUntil > g.t) v.lit = true;
  if (it.type === 'firelight' && it.on) v.radius = tp.radius;
  return v;
}

function world(g) {
  const lights = [];
  for (const r of g.map.rooms) if (g.lightOn(r.idx)) lights.push(r.idx);
  return {
    doors: g.effectiveDoors(), lights, lockdown: g.lockdown,
    fuse: { state: g.fuse.state, floor: g.fuse.spot.floor, x: g.fuse.spot.x, y: g.fuse.spot.y },
    switches: g.map.switches.filter(s => g.lights[s.room]).map(s => s.id),
    blocked: [...g.blockedSpots],
    sinks: g.map.sinks.filter(s => s.dirty).map(s => ({ floor: s.floor, x: s.x, y: s.y })),
  };
}

function ghostVisible(g, p, view) {
  if (!view) return false;
  if (!p.alive) return true;
  if (view.floor !== p.floor) return false;
  const d = Math.hypot(view.x - p.x, view.y - p.y);
  if (d <= T.awareness) return true;
  if (!g.canSee(p, view.floor, view.x, view.y)) return false;
  return g.isLit(view.floor, view.x, view.y, p) || (view.hunting && d < 6);
}

function feed(g, p) {
  const cam = g.cameras().find(c => c.id === p.watch);
  if (!cam) return null;
  const gh = g.ghost;
  const G = require('../../public/phasmo/shared/geom');
  const sight = g.geo(cam.floor).sight;
  const sees = (floor, x, y) => floor === cam.floor && G.inCone(cam.x, cam.y, cam.rot, cam.fov * Math.PI / 180, cam.range + 1, x, y) && G.lineClear(sight, cam.x, cam.y, x, y);
  const out = { id: cam.id, floor: cam.floor, x: r2(cam.x), y: r2(cam.y), rot: r2(cam.rot), fov: cam.fov, range: cam.range, kind: cam.kind, name: cam.name, players: [] };
  for (const o of g.alivePlayers()) if (!o.hidden && sees(o.floor, o.x, o.y) && !((cam.kind === 'head' || cam.kind === 'held') && cam.id.endsWith(':' + o.id))) out.players.push({ x: r2(o.x), y: r2(o.y), color: o.color });
  const view = gh.view();
  if (view && sees(view.floor, view.x, view.y)) { out.ghost = view; tools.recordVideo(g, cam, 'ghost'); }
  const dots = tools.dotsView(g, true);
  if (dots && sees(dots.floor, dots.x, dots.y)) { out.dots = dots; tools.recordVideo(g, cam, 'dots'); }
  if (tools.orbsInView(g, cam)) {
    const r = gh.favRoom;
    out.orbs = { x: r.x, y: r.y, w: r.w, h: r.h };
    tools.recordVideo(g, cam, 'orbs');
  }
  return out;
}

function truckData(g, p) {
  const s = g.settings;
  const players = [...g.players.values()].filter(o => !o.spectator).map(o => {
    const fake = g.fakeMarker && g.fakeMarker.id === o.id && g.fakeMarker.until > g.t && p.alive ? g.fakeMarker : null;
    const at = fake || o;
    return { id: o.id, name: o.name, color: o.color, floor: at.floor, x: r2(at.x), y: r2(at.y), alive: o.alive, ready: o.readyLeave };
  });
  const sensors = [...g.items.values()].filter(it => it.placed && (it.type === 'motion' || it.type === 'soundsensor')).map((it, i) => {
    const out = { id: it.id, n: i + 1, type: it.type, floor: it.floor, x: r2(it.x), y: r2(it.y), range: it.range };
    if (it.type === 'motion') {
      const last = g.motionLog.filter(l => l.id === it.id).pop();
      out.ago = last ? Math.round(g.t - last.t) : null;
    } else {
      out.level = g.soundLog.filter(l => l.id === it.id && g.t - l.t < 3).reduce((a, l) => Math.max(a, l.level), 0);
    }
    return out;
  });
  return {
    players,
    fuse: s.fuseBoxVisible === 'on' ? { state: g.fuse.state, floor: g.fuse.spot.floor, x: g.fuse.spot.x, y: g.fuse.spot.y } : null,
    sanity: s.sanityMonitor === 'on' ? [...g.players.values()].filter(o => o.alive).map(o => ({ id: o.id, sanity: Math.round(o.sanity) })) : null,
    activity: s.activityMonitor === 'on' ? Math.round(g.activity) : null,
    cameras: g.cameras().map((c, i) => ({ id: c.id, floor: c.floor, name: c.name ? `${c.name}'s head cam` : `Camera ${i + 1}`, remote: !!(c.kind === 'camera' && g.items.get(c.id).tripod && g.param(g.items.get(g.items.get(c.id).tripod)).remote) })),
    sensors, notes: g.notes.slice(-12),
  };
}

function snapshot(g, pid) {
  const p = g.players.get(pid);
  if (!p) return null;
  const spectate = !p.alive;
  const snap = {
    type: 'ph-snap', t: r2(g.t), ack: p.lastSeq, phase: g.phase,
    setupLeft: g.phase === 'setup' ? Math.max(0, Math.round(g.setupEnds - g.t)) : 0,
    journalLeft: g.phase === 'journal' ? Math.max(0, Math.round(g.journalEnds - g.t)) : 0,
    hunting: !!g.ghost.hunt,
    me: {
      x: r2(p.x), y: r2(p.y), floor: p.floor, stamina: Math.round(p.stamina * 10) / 10, exhausted: p.exhausted,
      sanity: Math.round(p.sanity * 10) / 10, alive: p.alive, spectator: p.spectator, hidden: p.hidden, flash: p.flash,
      slot: p.slot, inv: p.inv.map(id => (id && g.items.get(id) ? itemView(g, g.items.get(id)) : null)),
      head: p.head && g.items.get(p.head) ? itemView(g, g.items.get(p.head)) : null,
      glitch: !!p.glitch, readings: p.readings, boost: p.boost, ready: p.readyLeave, inTruck: g.inTruck(p), mirror: !!p.mirror,
      lock: p.stairLock,
    },
    team: [],
    journal: g.journal,
    media: { photos: g.photos.map(x => ({ type: x.type, value: x.value, by: x.by })), recordings: g.recordings.map(x => ({ kind: x.kind, by: x.by })), videos: g.videos.length },
    objectives: g.objectives.map(o => ({ id: o.id, done: o.done })),
  };

  for (const o of g.players.values()) {
    if (o === p || o.spectator) continue;
    const entry = { id: o.id, name: o.name, color: o.color, alive: o.alive, connected: o.connected, band: o.alive ? band(o.sanity) : 'dead' };
    if (o.alive && (spectate || (o.floor === p.floor && Math.hypot(o.x - p.x, o.y - p.y) <= 22))) {
      const held = g.held(o);
      const beam = tools.beamOf(g, o);
      Object.assign(entry, {
        x: r2(o.x), y: r2(o.y), floor: o.floor, a: r2(o.aim), crouch: o.crouch, moving: o.moving, hidden: !!o.hidden,
        beam: beam ? [beam.fov, beam.range, beam.intensity] : null,
        held: held ? held.type : null, on: held ? held.on : false, tier: held ? held.tier : 0,
      });
    }
    snap.team.push(entry);
  }

  const view = g.ghost.view();
  if (ghostVisible(g, p, view)) snap.ghost = Object.assign({}, view, { x: r2(view.x), y: r2(view.y), a: r2(view.a) });
  const dots = tools.dotsView(g, false);
  if (dots && (spectate || (dots.floor === p.floor && g.canSee(p, dots.floor, dots.x, dots.y)))) snap.dots = dots;

  const key = `${g.worldRev}:${g.geomRev}`;
  if (p.sentWorld !== key) { snap.world = world(g); p.sentWorld = key; }
  const itemKey = `${g.itemsRev}:${p.floor}:${spectate}`;
  const slow = Math.floor(g.t * 2) !== p.sentItemsTick;
  if (p.sentItems !== itemKey || slow) {
    p.sentItems = itemKey; p.sentItemsTick = Math.floor(g.t * 2);
    const onFloor = o => spectate || o.floor === p.floor;
    snap.items = [...g.items.values()].filter(it => !it.holder && onFloor(it)).map(it => itemView(g, it));
    snap.salt = g.salt.filter(onFloor).map(s => ({ floor: s.floor, x: r2(s.x), y: r2(s.y), rot: s.rot, size: s.size, stepped: s.stepped }));
    snap.bodies = g.bodies.filter(onFloor);
    snap.cursed = (g.cursed || []).filter(onFloor).map(c => ({ id: c.id, type: c.type, floor: c.floor, x: c.x, y: c.y, broken: !!c.broken, uses: c.uses, playing: c.playingUntil > g.t }));
    snap.bone = g.bone && !g.bone.found && onFloor(g.bone) ? { floor: g.bone.floor, x: g.bone.x, y: g.bone.y } : null;
  }
  snap.prints = g.prints.filter(x => x.charge > 0.05 && (spectate || x.floor === p.floor))
    .map(x => ({ kind: x.kind, floor: x.floor, x: r2(x.x), y: r2(x.y), rot: x.rot, odd: x.odd, glow: r2(x.charge) }));

  if (p.watch && (spectate || snap.me.inTruck || String(p.watch).startsWith('head:') || String(p.watch) === 'held:' + p.id || g.phase === 'journal')) snap.feed = feed(g, p);
  if (spectate || snap.me.inTruck || g.phase === 'journal') snap.truck = truckData(g, p);
  return snap;
}

module.exports = { snapshot, ghostVisible };
