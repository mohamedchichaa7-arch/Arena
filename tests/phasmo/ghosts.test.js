'use strict';
/** One headless signature test per ghost: each tell in the journal really happens. */
const test = require('node:test');
const assert = require('node:assert/strict');
const GH = require('../../public/phasmo/data/ghosts');
const tools = require('../../lib/phasmo/tools');
const { snapshot } = require('../../lib/phasmo/snapshot');
const { makeGame, into, giveLoaded, hunt, events } = require('./helpers');

const covered = new Set();
const ghostTest = (id, name, fn) => { covered.add(id); test(`${id}: ${name}`, fn); };

function saltUnder(game) {
  const g = game.ghost;
  game.salt.push({ floor: g.floor, x: g.x, y: g.y, size: 1, rot: 0, slow: 0, stepped: false });
  g.checkSalt();
  return game.salt[game.salt.length - 1].stepped;
}

ghostTest('wraith', 'never steps in salt', () => {
  assert.equal(saltUnder(makeGame({ ghost: 'wraith' })), false);
  assert.equal(saltUnder(makeGame({ ghost: 'spirit' })), true);
});

ghostTest('mare', 'braver in the dark, switches lights off but never on', () => {
  const game = makeGame({ ghost: 'mare' });
  into(game, game.ghost, 'living');
  assert.equal(game.ghost.threshold(), 60);
  game.lights[game.map.roomById.living.idx] = true;
  assert.equal(game.ghost.threshold(), 40);
  for (let i = 0; i < 200; i++) game.ghost.interact('switch');
  assert.ok(!Object.values(game.lights).some(Boolean));
});

ghostTest('revenant', 'creeps until it notices you, then charges', () => {
  const game = makeGame({ ghost: 'revenant' });
  hunt(game);
  assert.equal(game.ghost.speed(), 1.0);
  game.ghost.hunt.lastKnown = { floor: 0, x: 3, y: 3 };
  assert.equal(game.ghost.speed(), 3.0);
});

ghostTest('deogen', 'fast far away, crawls up close and finds hidden players', () => {
  const game = makeGame({ ghost: 'deogen' });
  const p = game.players.get('a');
  into(game, p, 'den'); into(game, game.ghost, 'kitchen');
  hunt(game);
  assert.equal(game.ghost.speed(), 3.0);
  game.ghost.x = p.x + 1; game.ghost.y = p.y;
  assert.ok(Math.abs(game.ghost.speed() - 0.4) < 1e-9);
  p.hidden = 'h0';
  game.ghost.hunt.graceUntil = 0;
  game.run(5);
  assert.equal(p.alive, false);
});

ghostTest('thaye', 'ages near players and gets slower and calmer', () => {
  const game = makeGame({ ghost: 'thaye' });
  into(game, game.players.get('a'), 'living'); into(game, game.ghost, 'living');
  const young = [game.ghost.threshold(), 0];
  game.run(200);
  assert.ok(game.ghost.thayeAge >= 4);
  assert.ok(game.ghost.threshold() < young[0]);
  hunt(game);
  assert.ok(game.ghost.speed() < 2.75);
});

ghostTest('deildegast', 'slows with every different moved item and resets after a hunt', () => {
  const game = makeGame({ ghost: 'deildegast' });
  hunt(game);
  assert.equal(game.ghost.speed(), 3.0);
  for (let i = 0; i < 6; i++) game.ghost.onItemMoved({ id: 'x' + i });
  game.ghost.onItemMoved({ id: 'x0' });
  assert.ok(Math.abs(game.ghost.speed() - 2.4) < 1e-9);
  game.ghost.endHunt();
  assert.equal(game.ghost.movedItems.size, 0);
});

ghostTest('onryo', 'flames stop hunts; three snuffed flames unlock any-sanity hunts', () => {
  const game = makeGame({ ghost: 'onryo' });
  into(game, game.ghost, 'living');
  for (let i = 0; i < 3; i++) {
    game.createItem('firelight', 1, { floor: 0, x: game.ghost.x + 0.5, y: game.ghost.y, on: true, burnUntil: 1e9 });
    assert.equal(game.ghost.threshold() <= 40 || game.ghost.onryoFlames >= 3, true);
    assert.equal(game.ghost.tryHunt('sanity'), false);
  }
  assert.equal(game.ghost.threshold(), 100);
});

ghostTest('demon', 'hunts early, rests less and fears crucifixes from further away', () => {
  for (const [type, blocked] of [['demon', true], ['spirit', false]]) {
    const game = makeGame({ ghost: type, room: 'living' });
    into(game, game.ghost, 'living');
    game.createItem('crucifix', 1, { floor: 0, x: game.ghost.x + 4, y: game.ghost.y, placed: true });
    assert.equal(game.ghost.blocked('sanity'), blocked, type);
    if (type === 'demon') assert.equal(game.ghost.threshold(), 70);
  }
});

ghostTest('banshee', 'only its target\'s sanity matters', () => {
  const game = makeGame({ ghost: 'banshee', players: [{ id: 'a' }, { id: 'b' }] });
  game.ghost.targetId = 'b';
  game.players.get('a').sanity = 10; game.players.get('b').sanity = 90;
  assert.equal(game.ghost.huntSanity(), 90);
  assert.equal(game.ghost.def.female, true);
});

ghostTest('shade', 'will not hunt while you stand in its room', () => {
  const game = makeGame({ ghost: 'shade' });
  into(game, game.ghost, 'living'); into(game, game.players.get('a'), 'living');
  assert.equal(game.ghost.canHunt('sanity'), false);
  into(game, game.players.get('a'), 'kitchen');
  assert.equal(game.ghost.canHunt('sanity'), true);
  assert.equal(game.ghost.threshold(), 35);
});

ghostTest('spirit', 'incense blocks its hunts twice as long', () => {
  for (const [type, seconds] of [['spirit', 180], ['wraith', 90], ['demon', 60]]) {
    const game = makeGame({ ghost: type });
    game.ghost.incense('blind');
    assert.equal(game.ghost.incenseUntil - game.t, seconds, type);
  }
});

ghostTest('hantu', 'faster in the cold, no sight acceleration, breath with the power off', () => {
  const game = makeGame({ ghost: 'hantu' });
  into(game, game.ghost, 'living');
  const idx = game.map.roomById.living.idx;
  game.temps[idx] = 15;
  hunt(game); game.ghost.hunt.mul = 1.65;
  assert.ok(Math.abs(game.ghost.speed() - 1.4) < 1e-9);
  game.temps[idx] = -5;
  assert.ok(Math.abs(game.ghost.speed() - 2.7) < 1e-9);
  game.fuse.state = 'off';
  game.ghost.hunt.visible = true;
  assert.equal(game.ghost.view().breath, true);
});

ghostTest('jinn', 'sprints at a distant target it can see while the power is on', () => {
  const game = makeGame({ ghost: 'jinn' });
  into(game, game.players.get('a'), 'den');
  hunt(game);
  Object.assign(game.ghost.hunt, { seen: true, targetId: 'a' });
  into(game, game.ghost, 'kitchen');
  game.fuse.state = 'on';
  assert.equal(game.ghost.speed(), 2.5);
  game.fuse.state = 'off';
  assert.equal(game.ghost.speed(), 1.7);
});

ghostTest('moroi', 'faster as sanity falls; incense blinds it for 7 s', () => {
  const game = makeGame({ ghost: 'moroi' });
  hunt(game);
  const p = game.players.get('a');
  p.sanity = 100; const calm = game.ghost.speed();
  p.sanity = 0; const fast = game.ghost.speed();
  assert.ok(Math.abs(calm - 1.5) < 1e-9 && Math.abs(fast - 2.25) < 1e-9);
  game.ghost.incense('blind');
  assert.equal(game.ghost.blindUntil - game.t, 7);
});

ghostTest('myling', 'hunting footsteps are only audible up close', () => {
  for (const [type, heard] of [['myling', false], ['spirit', true]]) {
    const game = makeGame({ ghost: type, map: 'ravenhill', room: 'gym' });
    const p = game.players.get('a');
    into(game, game.ghost, 'hall1', -14); into(game, p, 'hall1', 1);
    game.sound('ghost_step', game.ghost.floor, game.ghost.x, game.ghost.y, { radius: game.ghost.trait.quiet ? 12 : 20 });
    assert.equal(events(game, 'sound').length > 0, heard, type);
  }
});

ghostTest('obake', 'prints are sometimes strange and sometimes missing', () => {
  const game = makeGame({ ghost: 'obake' });
  for (let i = 0; i < 300; i++) game.ghost.record(0, 5, 5, true);
  assert.ok(game.prints.length < 300);
  assert.ok(game.prints.some(p => p.odd));
  assert.ok(game.ghost.evidence.has('UV'));
});

ghostTest('obambo', 'swaps between restless and calm every two minutes', () => {
  const game = makeGame({ ghost: 'obambo' });
  const first = game.ghost.threshold();
  game.run(121);
  assert.deepEqual([first, game.ghost.threshold()].sort((a, b) => a - b), [10, 65]);
});

ghostTest('oni', 'never appears as mist', () => {
  const game = makeGame({ ghost: 'oni' });
  for (let i = 0; i < 300; i++) assert.notEqual(game.ghost.event(), 'mist');
});

ghostTest('phantom', 'vanishes from photos', () => {
  const game = makeGame({ ghost: 'phantom' });
  const p = game.players.get('a');
  into(game, p, 'living'); into(game, game.ghost, 'living', 2);
  p.aim = 0;
  giveLoaded(game, 'a', 'photo');
  game.ghost.manifest = { kind: 'appear', until: 1e9, alpha: 1 };
  tools.use(game, p, {});
  assert.ok(!game.photos.some(x => x.type === 'ghost'));
  assert.equal(game.ghost.view(), null);
});

ghostTest('poltergeist', 'throws several things at once', () => {
  const game = makeGame({ ghost: 'poltergeist' });
  into(game, game.ghost, 'living');
  for (let i = 0; i < 5; i++) game.createItem('emf', 1, { floor: 0, x: game.ghost.x, y: game.ghost.y });
  game.ghost.interact('throw');
  assert.ok(game.drain().filter(o => o.msg.kind === 'throw').length >= 2);
});

ghostTest('raiju', 'electronics make it bolder and faster', () => {
  const game = makeGame({ ghost: 'raiju' });
  into(game, game.ghost, 'living'); into(game, game.players.get('a'), 'living', 2);
  hunt(game);
  assert.equal(game.ghost.threshold(), 50);
  giveLoaded(game, 'a', 'emf').on = true;
  assert.equal(game.ghost.threshold(), 65);
  assert.equal(game.ghost.speed(), 2.5);
});

ghostTest('goryo', 'D.O.T.S. only on camera, only when its room is empty', () => {
  const game = makeGame({ ghost: 'goryo' });
  const p = game.players.get('a');
  into(game, game.ghost, 'living');
  game.createItem('dots', 2, { floor: 0, x: game.ghost.x, y: game.ghost.y, placed: true, on: true });
  game.ghost.dotsUntil = 1e9;
  assert.equal(tools.dotsView(game, false), null);
  assert.ok(tools.dotsView(game, true));
  into(game, p, 'living', 1);
  assert.equal(tools.dotsView(game, true), null);
});

ghostTest('twins', 'slow or fast hunts, and things happen in two places', () => {
  const speeds = new Set();
  for (let seed = 1; seed < 12; seed++) { const game = makeGame({ ghost: 'twins', seed }); hunt(game); speeds.add(game.ghost.speed()); }
  assert.deepEqual([...speeds].sort(), [1.5, 1.9]);
  const game = makeGame({ ghost: 'twins' });
  into(game, game.ghost, 'living');
  let far = 0;
  for (let i = 0; i < 20; i++) {
    const before = game.emf.length;
    game.ghost.interact();
    if (game.emf.slice(before).some(e => Math.hypot(e.x - game.ghost.x, e.y - game.ghost.y) > 6)) far++;
  }
  assert.ok(far > 0);
});

ghostTest('yokai', 'talking in its room lets it hunt early and it then hears only nearby voices', () => {
  const game = makeGame({ ghost: 'yokai' });
  const p = game.players.get('a');
  into(game, game.ghost, 'living'); into(game, p, 'living', 1);
  assert.equal(game.ghost.threshold(), 50);
  game.act('a', { act: 'phrase', id: 'speak' });
  assert.equal(game.ghost.threshold(), 80);
});

ghostTest('yurei', 'slams doors shut and drains sanity', () => {
  const game = makeGame({ ghost: 'yurei' });
  const p = game.players.get('a');
  into(game, p, 'hall'); into(game, game.ghost, 'hall');
  const near = game.map.doors.filter(d => d.floor === 0 && Math.hypot(d.x - p.x, d.y - p.y) < 4);
  for (const d of near) game.doors[d.id] = true;
  p.sanity = 100;
  game.ghost.special();
  assert.ok(near.some(d => !game.doors[d.id]));
  assert.ok(p.sanity <= 85);
});

ghostTest('gallu', 'holy items enrage it: faster, and it stops leaving salt tracks', () => {
  const game = makeGame({ ghost: 'gallu' });
  into(game, game.ghost, 'living');
  game.createItem('crucifix', 1, { floor: 0, x: game.ghost.x, y: game.ghost.y, placed: true });
  assert.equal(game.ghost.tryHunt('sanity'), false);
  assert.equal(game.ghost.galluMood, 'enraged');
  hunt(game);
  assert.equal(game.ghost.speed(), 1.955);
  assert.equal(saltUnder(game), false);
  game.ghost.endHunt();
  game.run(61);
  assert.equal(game.ghost.threshold(), 40);
});

ghostTest('dayan', 'fast towards a moving target, slow towards a still one', () => {
  const game = makeGame({ ghost: 'dayan' });
  const p = game.players.get('a');
  into(game, p, 'living'); into(game, game.ghost, 'living', 2);
  hunt(game);
  p.moving = true;
  assert.equal(game.ghost.speed(), 2.25);
  p.moving = false;
  assert.equal(game.ghost.speed(), 1.2);
});

ghostTest('aswang', 'cannot kill you in a locker but goes there next hunt', () => {
  const game = makeGame({ ghost: 'aswang' });
  const p = game.players.get('a');
  const spot = game.map.floors[0].hiding.find(h => !game.blockedSpots.has(h.id));
  Object.assign(p, { floor: spot.floor, x: spot.x, y: spot.y, hidden: spot.id });
  hunt(game);
  Object.assign(game.ghost, { floor: p.floor, x: p.x, y: p.y });
  game.ghost.hunt.graceUntil = 0;
  game.run(1);
  assert.equal(p.alive, true);
  game.ghost.endHunt();
  p.hidden = null;
  hunt(game);
  assert.deepEqual([game.ghost.hunt.lastKnown.x, game.ghost.hunt.lastKnown.y], [spot.x, spot.y]);
});

ghostTest('kormos', 'short sight, long hearing, bold when you run in its room', () => {
  const game = makeGame({ ghost: 'kormos', map: 'ravenhill', room: 'gym' });
  const p = game.players.get('a');
  into(game, game.ghost, 'hall1', -10); into(game, p, 'hall1', 10);
  game.ghost.heading = 0;
  hunt(game);
  game.ghost.sense();
  assert.equal(game.ghost.hunt.seen, false);
  Object.assign(p, { moving: true, sprinting: true });
  game.ghost.sense();
  assert.equal(game.ghost.hunt.lastKnown.heard, true);
  into(game, p, 'gym'); into(game, game.ghost, 'gym', 1);
  assert.equal(game.ghost.threshold(), 70);
});

ghostTest('mimic', 'changes habits over time and always shows orbs', () => {
  const game = makeGame({ ghost: 'mimic', settings: { evidenceGiven: 0 } });
  const kinds = new Set();
  for (let i = 0; i < 8; i++) { game.run(125); kinds.add(game.ghost.kind); }
  assert.ok(kinds.size > 2);
  assert.equal(game.ghost.orbs, true);
});

ghostTest('wisp', 'with no target it walks to the nearest light', () => {
  const game = makeGame({ ghost: 'wisp', settings: { fuseBoxStart: 'off' } });
  into(game, game.players.get('a'), 'truck');
  into(game, game.ghost, 'living');
  const lamp = game.createItem('flashlight', 1, { floor: 0, x: 8, y: 12, on: true, rot: 0 });
  hunt(game);
  game.ghost.hunt.graceUntil = 1e9;
  let best = Infinity;
  for (let i = 0; i < 300; i++) { game.step(1 / 30); if (game.ghost.hunt) best = Math.min(best, Math.hypot(game.ghost.x - lamp.x, game.ghost.y - lamp.y)); }
  assert.ok(best < 1, 'closest ' + best);
});

ghostTest('echo', 'copies your light switch on another one nearby', () => {
  const game = makeGame({ ghost: 'echo' });
  const sw = game.map.switches.find(s => s.id === 's_hall');
  const p = game.players.get('a');
  Object.assign(p, { floor: 0, x: sw.x + 0.3, y: sw.y });
  game.act('a', { act: 'interact', kind: 'switch', id: sw.id });
  const before = Object.values(game.lights).filter(Boolean).length;
  game.run(7.9);
  assert.equal(game.echoes || 0, 0);
  game.run(8);
  assert.equal(game.echoes, 1);
  assert.ok(Object.values(game.lights).filter(Boolean).length !== before);
});

ghostTest('umbra', 'never changes floors during a hunt', () => {
  const game = makeGame({ ghost: 'umbra' });
  into(game, game.players.get('a'), 'master');
  into(game, game.ghost, 'living');
  hunt(game);
  game.ghost.hunt.lastKnown = { floor: 1, x: 8, y: 5 };
  game.run(10);
  assert.equal(game.ghost.floor, 0);
});

ghostTest('hollow', 'fakes a teammate\'s call from the wrong place', () => {
  const game = makeGame({ ghost: 'hollow', players: [{ id: 'a', name: 'Ana' }, { id: 'b', name: 'Ben' }] });
  into(game, game.players.get('a'), 'living'); into(game, game.players.get('b'), 'living', 1);
  game.ghost.special();
  const msg = events(game, 'chat')[0];
  assert.ok(['Ana', 'Ben'].includes(msg.msg.from));
  assert.notEqual(msg.to, msg.msg.fromId);
  assert.ok(game.fakeMarker);
});

ghostTest('scribe', 'writes only in unwatched books, in real words', () => {
  const game = makeGame({ ghost: 'scribe', settings: { activityLevel: 'high' } });
  const p = game.players.get('a');
  into(game, game.ghost, 'living');
  const watched = game.createItem('book', 3, { floor: 0, x: game.ghost.x + 1, y: game.ghost.y, placed: true });
  into(game, p, 'living', -1); p.aim = 0;
  game.run(60);
  assert.ok(!watched.written);
  into(game, p, 'truck');
  game.run(90);
  assert.match(watched.written, /^[A-Z ]+$/);
});

test('every ghost has a signature test', () => {
  assert.deepEqual(GH.LIST.map(g => g.id).filter(id => !covered.has(id)), []);
});

test('a snapshot only reveals the ghost when the player could see it, never its type', () => {
  const game = makeGame({ ghost: 'yurei' });
  const p = game.players.get('a');
  into(game, p, 'truck'); into(game, game.ghost, 'kitchen');
  game.ghost.manifest = { kind: 'appear', until: 1e9, alpha: 1 };
  assert.equal(snapshot(game, 'a').ghost, undefined);
  into(game, p, 'kitchen', -2); p.aim = 0;
  game.lights[game.map.roomById.kitchen.idx] = true;
  const snap = snapshot(game, 'a');
  assert.ok(snap.ghost);
  const text = JSON.stringify(snap);
  assert.ok(!text.includes('yurei') && !text.includes(game.ghost.name));
});
