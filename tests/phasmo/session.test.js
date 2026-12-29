'use strict';
/** Session host (in-memory platform), netcode under latency and loss, and the real server.js wiring. */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const { createHost } = require('../../lib/phasmo/session');
const { snapshot } = require('../../lib/phasmo/snapshot');
const MOVE = require('../../public/phasmo/shared/move');
const MC = require('../../public/phasmo/shared/mapc');
const { createRng } = require('../../lib/phasmo/rng');
const { makeGame, into } = require('./helpers');

const sleep = ms => new Promise(r => setTimeout(r, ms));

function platform() {
  const rooms = new Map();
  let next = 1;
  const host = createHost({
    send: (ws, m) => ws.sent.push(JSON.parse(JSON.stringify(m))),
    broadcastRoom: (roomId, m, except) => { for (const [id, p] of rooms.get(roomId).players) if (id !== except) p.ws.sent.push(JSON.parse(JSON.stringify(m))); },
    broadcastLobby: () => {}, log: () => {}, getDb: () => null,
    recordWin: () => {}, deleteRoom: id => rooms.delete(id),
  });
  const room = { id: 'R1', type: 'phasmo', players: new Map(), status: 'waiting' };
  rooms.set(room.id, room);
  const join = async uid => {
    const conn = { id: String(next++), uid, name: uid, ws: { sent: [] } };
    room.players.set(conn.id, { ws: conn.ws, name: uid, uid });
    host.onJoin(room, conn);
    await sleep(10);
    return conn;
  };
  const leave = conn => { room.players.delete(conn.id); host.onLeave(room, conn); };
  const last = (c, type) => c.ws.sent.filter(m => m.type === type).pop();
  return { host, room, join, leave, last, send: (c, m) => host.handle(room, c, m) };
}

test('session: host-only config, start, hidden ghost type, reconnect, spectator, results and profile', async () => {
  const P = platform();
  const a = await P.join('alice'), b = await P.join('bob');
  P.send(b, { type: 'ph-config', patch: { difficultyId: 'nightmare' } });
  assert.equal(P.last(a, 'ph-lobby').difficultyId, 'amateur');
  P.send(a, { type: 'ph-config', patch: { difficultyId: 'custom', custom: { evidenceGiven: 1, setupTime: 0 } } });
  assert.ok(P.last(b, 'ph-lobby').multiplier > 1);
  P.send(a, { type: 'ph-shop', op: 'buy', item: 'emf', n: 10 });
  assert.match(P.last(a, 'ph-error').msg, /Not enough money/);
  P.send(a, { type: 'ph-config', patch: { custom: { forcedGhost: 'yurei' } } });
  assert.equal(P.last(a, 'ph-lobby').multiplier, 0);

  P.send(a, { type: 'ph-start' });
  assert.ok(P.last(b, 'ph-start'));
  assert.equal(P.room.status, 'playing');
  await sleep(250);
  assert.ok(P.last(b, 'ph-snap'));
  const game = P.room.ph.game;
  assert.equal(game.ghost.type, 'yurei');
  for (const c of [a, b]) {
    const text = JSON.stringify(c.ws.sent.filter(m => m.type !== 'ph-lobby'));
    assert.ok(!text.includes('yurei') && !text.includes(game.ghost.name), 'ghost identity leaked');
  }

  P.leave(b);
  assert.equal(game.players.get('bob').connected, false);
  const b2 = await P.join('bob');
  assert.equal(game.players.get('bob').connected, true);
  assert.equal(P.last(b2, 'ph-start').you, 'bob');
  const late = await P.join('carol');
  assert.equal(game.players.get('carol').spectator, true);
  assert.ok(P.last(late, 'ph-start'));

  P.send(a, { type: 'ph-act', act: 'truck', cmd: 'guess', id: 'yurei' });
  game.toJournal('test');
  P.send(a, { type: 'ph-act', act: 'truck', cmd: 'submit' });
  await sleep(100);
  const results = P.last(b2, 'ph-results');
  assert.equal(results.correct, true);
  assert.equal(results.multiplier, 0);
  assert.equal(P.room.status, 'waiting');
  assert.equal(P.room.ph.game, null);
  assert.equal(P.host.profiles.peek('alice').stats.contracts, 1);
  P.host.dispose(P.room);
});

test('crafted settings are rejected and a forced ghost stays hidden from guests', async () => {
  const P = platform();
  const a = await P.join('alice'), b = await P.join('bob');
  P.send(a, { type: 'ph-config', patch: { difficultyId: 'custom', custom: { forcedGhost: '__proto__', cursedChoices: ['constructor'] } } });
  assert.equal(P.room.ph.config.custom.forcedGhost, 'random');
  assert.deepEqual(P.room.ph.config.custom.cursedChoices, []);
  P.send(a, { type: 'ph-config', patch: { custom: { forcedGhost: 'yurei' } } });
  assert.ok(!JSON.stringify(P.last(b, 'ph-lobby')).includes('yurei'));
  assert.equal(P.last(a, 'ph-lobby').settings.forcedGhost, 'yurei');
});

test('a dropped investigator keeps their seat during the grace period', async () => {
  const P = platform();
  P.room.maxPlayers = 2;
  const a = await P.join('alice'), b = await P.join('bob');
  P.send(a, { type: 'ph-start' });
  P.leave(b);
  assert.equal(P.host.canJoin(P.room, { uid: 'carol' }), false);
  assert.equal(P.host.canJoin(P.room, { uid: 'bob' }), true);
  P.host.dispose(P.room);
});

test('restricted maps keep the fuse box reachable and ghosts stay out of sealed rooms', () => {
  for (let seed = 1; seed < 40; seed++) {
    const game = makeGame({ map: 'blackmere_r', seed, room: 'intake' });
    assert.ok(!game.map.rooms[game.fuse.spot.room].sealed, 'fuse sealed at seed ' + seed);
  }
  const game = makeGame({ map: 'willow_court' });
  into(game, game.ghost, 'living', -2.5);
  game.lockdown = true;
  const front = game.map.doors.find(d => d.exterior);
  assert.equal(game.huntNav.path(0, game.ghost.x, game.ghost.y, 0, front.x - 1.5, front.y), null);
});

test('netcode: four clients with latency and loss reconcile to the server position', () => {
  const ids = ['a', 'b', 'c', 'd'];
  const game = makeGame({ players: ids.map(id => ({ id })) });
  const map = MC.compile(require('../../public/phasmo/data/maps').BY_ID.willow_court);
  const rng = createRng(99);
  const clients = ids.map(id => ({ id, pred: { x: game.players.get(id).x, y: game.players.get(id).y, floor: 0, stamina: 100, exhausted: false, stairLock: false }, pending: [], seq: 0, up: [], down: [] }));
  const predict = (c, i) => {
    const geo = MC.geometry(map, c.pred.floor, game.doors);
    MOVE.step(c.pred, i, { solid: geo.solid, rects: geo.rects, speedPct: 100, sprinting: 'on' }, MOVE.STEP);
    MOVE.stairs(c.pred, map);
  };
  for (let tick = 0; tick < 900; tick++) {
    for (const c of clients) {
      if (tick < 700) {
        const i = { seq: ++c.seq, mx: Math.sin(tick / 40 + c.seq) > 0 ? 1 : -0.3, my: Math.cos(tick / 23), aim: 0, sprint: tick % 200 < 60, crouch: false };
        c.pending.push(i);
        predict(c, i);
        if (!rng.chance(0.1)) c.up.push({ at: tick + rng.int(3, 7), i });
      }
      c.up.sort((x, y) => x.at - y.at);
      while (c.up.length && c.up[0].at <= tick) game.input(c.id, [c.up.shift().i]);
    }
    game.step(MOVE.STEP);
    if (tick % 2) continue;
    for (const c of clients) c.down.push({ at: tick + rng.int(3, 7), snap: snapshot(game, c.id) });
    for (const c of clients) {
      while (c.down.length && c.down[0].at <= tick) {
        const s = c.down.shift().snap;
        Object.assign(c.pred, { x: s.me.x, y: s.me.y, floor: s.me.floor, stamina: s.me.stamina, exhausted: s.me.exhausted, stairLock: s.me.lock });
        c.pending = c.pending.filter(i => i.seq > s.ack);
        if (tick < 700) for (const i of c.pending) predict(c, i);
      }
    }
  }
  for (const c of clients) {
    const p = game.players.get(c.id);
    assert.ok(Math.hypot(c.pred.x - p.x, c.pred.y - p.y) < 0.02, `${c.id} drifted`);
  }
});

test('netcode: flooding inputs cannot speed a player up', () => {
  const game = makeGame({ map: 'pinewatch', room: 'mess' });
  const p = game.players.get('a');
  into(game, p, 'grounds');
  const x = p.x, y = p.y;
  let seq = 0;
  for (let tick = 0; tick < 60; tick++) {
    game.input('a', Array.from({ length: 10 }, () => ({ seq: ++seq, mx: 1, my: 0, aim: 0 })));
    game.step(MOVE.STEP);
  }
  assert.ok(Math.hypot(p.x - x, p.y - y) <= 1.6 * 2 * 1.2, 'moved ' + Math.hypot(p.x - x, p.y - y));
});

test('interest management: far teammates and other floors are not sent', () => {
  const game = makeGame({ map: 'ravenhill', room: 'gym', players: [{ id: 'a' }, { id: 'b' }] });
  into(game, game.players.get('a'), 'hall1', -16); into(game, game.players.get('b'), 'hall1', 16);
  game.createItem('emf', 1, { floor: 2, x: 20, y: 12 });
  const snap = snapshot(game, 'a');
  assert.equal(snap.team[0].x, undefined);
  assert.ok(!snap.items.some(i => i.floor !== 0));
});

test('server.js: route, audio with spaces, protected score API and a networked contract', async t => {
  const port = 40000 + Math.floor(Math.random() * 20000);
  const server = spawn(process.execPath, [path.join(__dirname, '../../scripts/phasmo-dev-server.js')], { env: Object.assign({}, process.env, { PORT: String(port) }), stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => server.kill());
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not start')), 20000);
    server.stdout.on('data', d => { if (String(d).includes('server-start')) { clearTimeout(timer); resolve(); } });
    server.on('exit', code => reject(new Error('server exited ' + code)));
  });
  const base = `http://127.0.0.1:${port}`;
  assert.equal((await fetch(base + '/phasmo')).status, 200);
  const audio = await fetch(base + '/assets/phasmo_audio/' + encodeURIComponent('Door close 03.wav'));
  assert.ok(audio.status === 200 || audio.status === 404);
  if (audio.status === 200) assert.equal(audio.headers.get('content-type'), 'audio/wav');
  assert.equal((await fetch(base + '/assets/phasmo_audio/..%2F..%2Fserver.js')).status, 404);
  const score = await fetch(base + '/api/score', { method: 'POST', headers: { Authorization: 'Bearer dev:x' }, body: JSON.stringify({ game: 'phasmo', score: 1 }) });
  assert.equal(score.status, 403);

  const open = () => new Promise(resolve => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    ws.got = [];
    ws.on('message', raw => ws.got.push(JSON.parse(raw)));
    ws.on('open', () => resolve(ws));
  });
  const wait = async (ws, type) => {
    for (let i = 0; i < 300; i++) {
      const m = ws.got.find(x => x.type === type);
      if (m) return m;
      await sleep(20);
    }
    throw new Error('timeout ' + type + ' got ' + ws.got.map(x => x.type));
  };
  const lobby = await open();
  lobby.send(JSON.stringify({ type: 'lobby', token: 'dev:hana', name: 'Hana' }));
  await wait(lobby, 'room-list');
  lobby.send(JSON.stringify({ type: 'create-room', gameType: 'phasmo', maxPlayers: 8 }));
  const { roomId, roomType } = await wait(lobby, 'room-created');
  assert.equal(roomType, 'phasmo');
  const game = await open();
  t.after(() => { lobby.close(); game.close(); });
  game.send(JSON.stringify({ type: 'join-room', roomId, name: 'Hana', token: 'dev:hana' }));
  await wait(game, 'room-joined');
  assert.equal((await wait(game, 'ph-lobby')).hostUid, 'dev-hana');
  game.send(JSON.stringify({ type: 'ph-start' }));
  await wait(game, 'ph-start');
  game.send(JSON.stringify({ type: 'ph-input', inputs: [{ seq: 1, mx: 1, my: 0, aim: 0 }] }));
  const snap = await wait(game, 'ph-snap');
  assert.ok(snap.me && snap.world);
});
