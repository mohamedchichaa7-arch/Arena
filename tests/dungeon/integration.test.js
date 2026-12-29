'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHost } = require('../../lib/dungeon/session');
const { WEIGHTS } = require('../../lib/dungeon/scoring');
const campaign = require('../../public/dungeon/campaign-data');

WEIGHTS.graceMs = 600;
WEIGHTS.raceLockoutMs = 300;

// ── in-memory platform ──────────────────────────────────────────
function makePlatform() {
  const conns = new Map(), rooms = new Map();
  let next = 1;
  const env = {
    send: (ws, msg) => { ws.sent.push(msg); },
    broadcastRoom: (roomId, msg, except) => { const r = rooms.get(roomId); if (!r) return; for (const [id, p] of r.players) if (id !== except) p.ws.sent.push(msg); },
    broadcastLobby: () => {},
    log: () => {},
    getConn: (id) => conns.get(id),
    getDb: () => null,
    roomExists: (id) => rooms.has(id),
    deleteRoom: (id) => { const r = rooms.get(id); if (r && r.players.size === 0) rooms.delete(id); },
  };
  const host = createHost(env);
  const api = {
    host, rooms, conns,
    room(id = 'R' + rooms.size) { const r = { id, type: 'dungeon', players: new Map(), status: 'waiting', maxPlayers: 4 }; rooms.set(id, r); return r; },
    conn(uid, name) {
      const c = { id: String(next++), uid, name: name || uid, ws: { sent: [], readyState: 1 }, mode: 'lobby', roomId: null };
      conns.set(c.id, c); return c;
    },
    join(room, c) {
      assert.ok(host.canJoin(room, c), 'canJoin');
      c.mode = 'room'; c.roomId = room.id;
      room.players.set(c.id, { ws: c.ws, name: c.name, uid: c.uid });
      host.onJoin(room, c);
    },
    leave(room, c) {
      room.players.delete(c.id); c.mode = 'lobby'; c.roomId = null;
      host.onLeave(room, c);
    },
    send(room, c, msg) { host.handle(room, c, msg); },
    last(c, type) { for (let i = c.ws.sent.length - 1; i >= 0; i--) if (c.ws.sent[i].type === type) return c.ws.sent[i]; return null; },
    all(c, type) { return c.ws.sent.filter(m => m.type === type); },
    async waitFor(c, type, ms = 20000) {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) { const m = api.last(c, type); if (m) return m; await new Promise(r => setTimeout(r, 15)); }
      throw new Error('timeout waiting for ' + type + '; got ' + c.ws.sent.map(m => m.type).join(','));
    },
  };
  return api;
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const sessionOf = (room, uid) => room.dd.solo.get(uid) || (room.dd.race && room.dd.race.sessions.get(uid)) || (room.dd.coop && room.dd.coop.session);

async function startSolo(P, mode, extra) {
  const room = P.room(), a = P.conn('uid-a', 'Ana');
  P.join(room, a);
  P.send(room, a, Object.assign({ type: 'dd-start', mode }, extra));
  const puzzle = await P.waitFor(a, 'dd-puzzle');
  return { room, a, puzzle };
}
function walk(P, room, c, cells, from = 1) {
  for (let k = from; k < cells.length; k++) P.send(room, c, { type: 'dd-step', to: cells[k] });
}

test('solo free play: puzzle payload never contains the solution; full solve; score', async () => {
  const P = makePlatform();
  const { room, a, puzzle } = await startSolo(P, 'free', { config: { difficulty: 'tutorial', seed: 'int-1' } });
  assert.equal(puzzle.mode, 'free');
  assert.ok(puzzle.cells.length === puzzle.size.pages * puzzle.size.rows * puzzle.size.cols);
  assert.ok(!JSON.stringify(puzzle).includes('solution'));
  const s = sessionOf(room, 'uid-a');
  assert.equal(puzzle.entrance, s.puzzle.entrance);
  walk(P, room, a, s.puzzle.solution);
  const results = P.all(a, 'dd-step-result');
  assert.ok(results.every(r => r.ok), 'every solution step accepted');
  assert.equal(results[results.length - 1].complete, true);
  P.send(room, a, { type: 'dd-submit' });
  assert.equal(P.last(a, 'dd-submit-result').valid, true);
  const solved = P.last(a, 'dd-solved');
  assert.ok(solved && solved.score > 0 && solved.deadEnds === 0);
});

test('dead end on a deadly cell: counted, path retracts, marks untouched; walls and revisits are only blocked', async () => {
  const P = makePlatform();
  const { room, a } = await startSolo(P, 'free', { config: { difficulty: 'easy', seed: 'int-2' } });
  const s = sessionOf(room, 'uid-a');
  const sol = s.puzzle.solution, book = s.puzzle.book;
  // walk part of the solution, then try every neighbour of the head that is not on the path
  walk(P, room, a, sol.slice(0, 6));
  const head = sol[5];
  let deadly = -1, wall = -1;
  for (let d = 0; d < 4; d++) {
    const j = book.topo.nb4[head * 4 + d];
    if (j < 0 || sol.includes(j)) continue;
    const ev = s.path.ev;
    if (ev.state[j] === 1 && deadly < 0) deadly = j;
    if (ev.state[j] === 2 && wall < 0) wall = j;
  }
  assert.ok(deadly >= 0, 'test board has a deadly neighbour');
  P.send(room, a, { type: 'dd-step', to: deadly });
  const r = P.last(a, 'dd-step-result');
  assert.equal(r.ok, false); assert.equal(r.deadEnd, true); assert.equal(r.retract.goBack, 0);
  assert.equal(r.deadEnds, 1);
  assert.deepEqual(r.cells, sol.slice(0, 6));
  // stepping back onto the path is blocked, not a dead end
  P.send(room, a, { type: 'dd-step', to: sol[4] });
  const back = P.last(a, 'dd-step-result');
  assert.equal(back.blocked, true); assert.equal(back.deadEnds, 1);
  // not adjacent
  P.send(room, a, { type: 'dd-step', to: sol[sol.length - 1] });
  assert.equal(P.last(a, 'dd-step-result').blocked, true);
});

test('wrong safe branch: stuck is a dead end and retracts to the last valid position', async () => {
  const P = makePlatform();
  const { room, a } = await startSolo(P, 'free', { config: { difficulty: 'normal', seed: 'int-3', pages: 2, rows: 10 } });
  const s = sessionOf(room, 'uid-a');
  const sol = s.puzzle.solution, topo = s.puzzle.book.topo;
  // find a decoy branch: a safe neighbour of a solution cell that is not on the solution
  let startK = -1, branchCell = -1;
  for (let k = 1; k < sol.length - 2 && branchCell < 0; k++) {
    for (let d = 0; d < 4; d++) {
      const j = topo.nb4[sol[k] * 4 + d];
      if (j >= 0 && !sol.includes(j) && s.path.ev.state[j] === 0) { startK = k; branchCell = j; break; }
    }
  }
  assert.ok(branchCell >= 0, 'has a decoy branch');
  walk(P, room, a, sol.slice(0, startK + 1));
  // walk down the decoy until stuck
  let last = null, cur = branchCell, guard = 0;
  const visited = new Set(sol.slice(0, startK + 1));
  while (cur >= 0 && guard++ < 80) {
    P.send(room, a, { type: 'dd-step', to: cur });
    last = P.last(a, 'dd-step-result');
    if (!last.ok || last.stuck) break;
    visited.add(cur);
    let nxt = -1;
    for (let d = 0; d < 4; d++) { const j = topo.nb4[cur * 4 + d]; if (j >= 0 && !visited.has(j) && s.path.ev.state[j] === 0) nxt = j; }
    cur = nxt;
  }
  assert.ok(last.stuck, 'ended stuck');
  assert.equal(last.ok, true);
  assert.equal(last.deadEnds, 1);
  assert.equal(last.cells.length, startK + 1, 'retracted to the last cell on the solution');
  assert.ok(last.retract.goBack >= 1);
});

test('undo, reset, hints and explanations are charged and never leak the solution', async () => {
  const P = makePlatform();
  const { room, a } = await startSolo(P, 'free', { config: { difficulty: 'normal', seed: 'int-4', pages: 2, rows: 10 } });
  const s = sessionOf(room, 'uid-a');
  const sol = s.puzzle.solution;
  walk(P, room, a, sol.slice(0, 5));
  P.send(room, a, { type: 'dd-undo', n: 2 });
  assert.equal(P.last(a, 'dd-path-state').cells.length, 3);
  P.send(room, a, { type: 'dd-reset-path' });
  assert.deepEqual(P.last(a, 'dd-path-state').cells, [sol[0]]);
  P.send(room, a, { type: 'dd-hint', level: 1 });
  const h1 = P.last(a, 'dd-hint-result');
  assert.equal(typeof h1.spread, 'number'); assert.ok(!('cells' in h1) && !('path' in h1));
  P.send(room, a, { type: 'dd-hint', level: 2 });
  const h2 = P.last(a, 'dd-hint-result');
  assert.ok(h2.rule !== undefined && Number.isInteger(h2.cell));
  P.send(room, a, { type: 'dd-hint', level: 3 });
  const h3 = P.last(a, 'dd-hint-result');
  assert.ok(['SAFE', 'DEADLY', 'IMPASSABLE'].includes(h3.state) && h3.lines.length > 0);
  assert.equal(h3.hintsUsed, 6);
  // explanation of an unvisited cell costs; of a stepped cell is free
  P.send(room, a, { type: 'dd-explain', i: sol[0] });
  assert.equal(P.last(a, 'dd-explain-result').charged, false);
  const far = sol[sol.length - 1];
  P.send(room, a, { type: 'dd-explain', i: far });
  const ex = P.last(a, 'dd-explain-result');
  assert.equal(ex.charged, true); assert.equal(ex.hintsUsed, 9);
  // the whole thing never exposes the stored path
  for (const m of a.ws.sent) assert.ok(!('solution' in m));
});

test('invalid client requests are rejected without corrupting state', async () => {
  const P = makePlatform();
  const room = P.room(), a = P.conn('uid-a'), b = P.conn('uid-b');
  P.join(room, a); P.join(room, b);
  P.send(room, a, { type: 'dd-step', to: 3 });
  assert.equal(P.last(a, 'dd-error').msg.includes('No dungeon'), true);
  P.send(room, b, { type: 'dd-start', mode: 'race', config: { difficulty: 'tutorial' } });
  assert.match(P.last(b, 'dd-error').msg, /host/i);
  P.send(room, a, { type: 'dd-start', mode: 'warp' });
  assert.match(P.last(a, 'dd-error').msg, /mode/i);
  P.send(room, a, { type: 'dd-start', mode: 'campaign', level: 99 });
  assert.match(P.last(a, 'dd-error').msg, /level/i);
  P.send(room, a, { type: 'dd-start', mode: 'coop', config: {} });
  // solo room with a running session: garbage inputs
  P.send(room, a, { type: 'dd-start', mode: 'free', config: { difficulty: 'tutorial', seed: 'bad input', pages: '999', rows: -5 } });
  await P.waitFor(a, 'dd-puzzle');
  const before = JSON.stringify(P.last(a, 'dd-path-state'));
  for (const bad of [{ to: -1 }, { to: 1e9 }, { to: 'x' }, { to: 1.5 }, {}]) P.send(room, a, Object.assign({ type: 'dd-step' }, bad));
  P.send(room, a, { type: 'dd-hint', level: 9 });
  P.send(room, a, { type: 'dd-mark', i: 1, mark: 2 });          // co-op only → ignored in solo
  P.send(room, a, { type: 'dd-submit' });
  assert.equal(P.last(a, 'dd-submit-result').valid, false);
  assert.equal(JSON.stringify(P.last(a, 'dd-path-state')), before);
  // another player cannot submit or step in someone else's solo session
  P.send(room, b, { type: 'dd-submit' });
  assert.match(P.last(b, 'dd-error').msg, /No dungeon/);
});

test('campaign: 25 levels, deterministic puzzles, level data complete', async () => {
  assert.equal(campaign.levels.length, 25);
  for (const l of campaign.levels) { assert.ok(l.title && l.intro && l.rules.length >= 4); }
  const P = makePlatform();
  const x = await startSolo(P, 'campaign', { level: 7 });
  const P2 = makePlatform();
  const y = await startSolo(P2, 'campaign', { level: 7 });
  assert.equal(x.puzzle.cells, y.puzzle.cells);
  assert.equal(x.puzzle.entrance, y.puzzle.entrance);
  assert.equal(x.puzzle.level, 7);
});

test('daily: one shared dungeon per day, one official attempt, leaderboard', async () => {
  const P = makePlatform();
  const room = P.room(), a = P.conn('uid-a', 'Ana'), b = P.conn('uid-b', 'Ben');
  P.join(room, a); P.join(room, b);
  P.send(room, a, { type: 'dd-start', mode: 'daily' });
  P.send(room, b, { type: 'dd-start', mode: 'daily' });
  const pa = await P.waitFor(a, 'dd-puzzle'), pb = await P.waitFor(b, 'dd-puzzle');
  assert.equal(pa.cells, pb.cells); assert.equal(pa.entrance, pb.entrance); assert.equal(pa.id, pb.id);
  const sa = sessionOf(room, 'uid-a');
  walk(P, room, a, sa.puzzle.solution);
  P.send(room, a, { type: 'dd-submit' });
  assert.ok(P.last(a, 'dd-solved'));
  // a second attempt is refused, even after finishing
  P.send(room, a, { type: 'dd-start', mode: 'daily' });
  await sleep(50);
  assert.match(P.last(a, 'dd-error').msg, /already completed/);
  P.send(room, a, { type: 'dd-daily-board' });
  const board = await P.waitFor(a, 'dd-daily-board');
  assert.equal(board.entries[0].name, 'Ana'); assert.equal(board.entries[0].status, 'completed');
  assert.equal(board.mine.rank, 1);
  // Ben leaves for good: the attempt is burned after the grace period
  P.leave(room, b);
  await sleep(WEIGHTS.graceMs + 80);
  P.send(room, a, { type: 'dd-daily-board' });
  await sleep(30);
  const board2 = P.last(a, 'dd-daily-board');
  assert.equal(board2.entries.find(e => e.name === 'Ben').status, 'abandoned');
});

test('race: identical dungeon, percent-only progress, dead-end lockout, server-validated winner, reconnection, rematch', async () => {
  const P = makePlatform();
  const room = P.room(), a = P.conn('uid-a', 'Ana'), b = P.conn('uid-b', 'Ben');
  P.join(room, a); P.join(room, b);
  P.send(room, a, { type: 'dd-start', mode: 'race', config: { difficulty: 'easy', seed: 'race-1' } });
  const pa = await P.waitFor(a, 'dd-puzzle'), pb = await P.waitFor(b, 'dd-puzzle');
  assert.equal(pa.cells, pb.cells);
  assert.equal(room.status, 'playing');
  assert.equal(P.host.canJoin(room, P.conn('uid-c')), false, 'room locked for newcomers');
  const sa = sessionOf(room, 'uid-a'), sol = sa.puzzle.solution, topo = sa.puzzle.book.topo;
  // Ana walks 4 cells: Ben only learns a percentage
  walk(P, room, a, sol.slice(0, 5));
  const prog = P.last(b, 'dd-opponent-progress');
  assert.ok(prog.percent > 0 && prog.percent < 100); assert.ok(!('cells' in prog) && !('path' in prog));
  // dead end ⇒ lockout
  let deadly = -1;
  for (let d = 0; d < 4; d++) { const j = topo.nb4[sol[4] * 4 + d]; if (j >= 0 && !sol.includes(j) && sa.path.ev.state[j] === 1) deadly = j; }
  assert.ok(deadly >= 0);
  P.send(room, a, { type: 'dd-step', to: deadly });
  assert.equal(P.last(a, 'dd-step-result').deadEnd, true);
  P.send(room, a, { type: 'dd-step', to: sol[5] });
  assert.equal(P.last(a, 'dd-step-result').locked, true);
  assert.ok(P.last(b, 'dd-opponent-progress').penaltyUntil > Date.now());
  // Ana disconnects and reconnects within the grace period: progress preserved
  P.leave(room, a);
  assert.equal(P.last(b, 'dd-player-status').connected, false);
  const a2 = P.conn('uid-a', 'Ana');
  P.join(room, a2);
  const resumed = P.last(a2, 'dd-puzzle');
  assert.deepEqual(resumed.path, sol.slice(0, 5));
  assert.equal(P.last(b, 'dd-player-status').connected, true);
  await sleep(WEIGHTS.raceLockoutMs + 50);
  walk(P, room, a2, sol, 5);
  // a client can never submit an arbitrary solved state: only the server-held path counts
  P.send(room, b, { type: 'dd-submit' });
  assert.equal(P.last(b, 'dd-submit-result').valid, false);
  P.send(room, a2, { type: 'dd-submit' });
  const over = P.last(b, 'dd-game-over');
  assert.equal(over.winnerName, 'Ana'); assert.equal(over.reason, 'solved');
  assert.equal(room.status, 'waiting');
  // rematch needs both players
  P.send(room, a2, { type: 'dd-rematch-request' });
  assert.equal(P.last(b, 'dd-rematch-update').requests.length, 1);
  const before = P.all(b, 'dd-puzzle').length;
  P.send(room, b, { type: 'dd-rematch-accept' });
  assert.ok(P.last(a2, 'dd-rematch-start'));
  await sleep(200);
  const again = await P.waitFor(b, 'dd-puzzle');
  assert.ok(P.all(b, 'dd-puzzle').length > before);
  assert.notEqual(again.cells, pb.cells, 'a rematch is a fresh dungeon');
});

test('race forfeit after the reconnection grace period', async () => {
  const P = makePlatform();
  const room = P.room(), a = P.conn('uid-a', 'Ana'), b = P.conn('uid-b', 'Ben');
  P.join(room, a); P.join(room, b);
  P.send(room, a, { type: 'dd-start', mode: 'race', config: { difficulty: 'tutorial', seed: 'race-2' } });
  await P.waitFor(b, 'dd-puzzle');
  P.leave(room, b);
  await sleep(WEIGHTS.graceMs + 100);
  const over = P.last(a, 'dd-game-over');
  assert.equal(over.reason, 'forfeit'); assert.equal(over.winnerName, 'Ana');
});

test('co-op: shared path, conflict-safe marks and notes, cursors, reconnection', async () => {
  const P = makePlatform();
  const room = P.room(), a = P.conn('uid-a', 'Ana'), b = P.conn('uid-b', 'Ben'), c = P.conn('uid-c', 'Cy');
  P.join(room, a); P.join(room, b);
  P.send(room, a, { type: 'dd-start', mode: 'coop', config: { difficulty: 'tutorial', seed: 'coop-1' } });
  const pa = await P.waitFor(a, 'dd-puzzle'); await P.waitFor(b, 'dd-puzzle');
  assert.equal(pa.shared, true);
  const s = room.dd.coop.session, sol = s.puzzle.solution;
  P.send(room, a, { type: 'dd-step', to: sol[1] });
  P.send(room, b, { type: 'dd-step', to: sol[2] });
  assert.deepEqual(P.last(a, 'dd-coop-path').cells, sol.slice(0, 3));
  assert.deepEqual(P.last(b, 'dd-step-result').cells, sol.slice(0, 3));
  // simultaneous marks on the same cell: last writer wins, revision grows, both clients get both updates
  P.send(room, a, { type: 'dd-mark', i: 40, mark: 1 });
  P.send(room, b, { type: 'dd-mark', i: 40, mark: 2 });
  const upA = P.all(a, 'dd-mark-update'), upB = P.all(b, 'dd-mark-update');
  assert.deepEqual(upA.map(m => [m.mark, m.rev]), [[1, 1], [2, 2]]);
  assert.deepEqual(upB.map(m => [m.mark, m.rev]), [[1, 1], [2, 2]]);
  P.send(room, a, { type: 'dd-mark', i: 41, mark: 7 });        // invalid mark ignored
  assert.equal(P.all(b, 'dd-mark-update').length, 2);
  P.send(room, a, { type: 'dd-note', i: 40, text: 'x'.repeat(500) });
  assert.equal(P.last(b, 'dd-note-update').text.length, 120);
  P.send(room, b, { type: 'dd-cursor', i: 12, page: 1 });
  assert.equal(P.last(a, 'dd-cursor-update').i, 12);
  P.send(room, b, { type: 'dd-page', page: 2 });
  assert.equal(P.last(a, 'dd-page-update').page, 2);
  // locked for strangers, reconnection restores shared data
  assert.equal(P.host.canJoin(room, c), false);
  P.leave(room, b);
  const b2 = P.conn('uid-b', 'Ben'); P.join(room, b2);
  const resumed = P.last(b2, 'dd-puzzle');
  assert.deepEqual(resumed.path, sol.slice(0, 3));
  assert.deepEqual(resumed.marks, [[40, 2, 2]]);
  // complete it together
  walk(P, room, b2, sol, 3);
  P.send(room, a, { type: 'dd-submit' });
  const over = P.last(a, 'dd-game-over');
  assert.equal(over.mode, 'coop'); assert.equal(over.results.every(r => r.solved), true);
});

test('review regressions: reserved seeds, one daily attempt across rooms, solo submit after a finished race', async () => {
  const P = makePlatform();
  // reserved seeds cannot be used to rehearse an official dungeon
  const solo = await startSolo(P, 'free', { config: { difficulty: 'tutorial', seed: 'daily-2026-01-01' } });
  assert.ok(!/^daily/.test(solo.puzzle.seed), 'reserved seed replaced');
  // two rooms, same account, started in the same instant: only one official attempt
  const r1 = P.room('D1'), r2 = P.room('D2'), a1 = P.conn('uid-x', 'Xan'), a2 = P.conn('uid-x', 'Xan');
  P.join(r1, a1); P.join(r2, a2);
  P.send(r1, a1, { type: 'dd-start', mode: 'daily' });
  P.send(r2, a2, { type: 'dd-start', mode: 'daily' });
  await sleep(1500);
  const got = [a1, a2].filter(c => P.last(c, 'dd-puzzle')).length;
  assert.equal(got, 1, 'exactly one daily dungeon was issued');
  // a finished race must not block later submissions in the same room
  const room = P.room('RR'), a = P.conn('uid-a', 'Ana'), b = P.conn('uid-b', 'Ben');
  P.join(room, a); P.join(room, b);
  P.send(room, a, { type: 'dd-start', mode: 'race', config: { difficulty: 'tutorial', seed: 'reg-race' } });
  await P.waitFor(a, 'dd-puzzle');
  walk(P, room, a, sessionOf(room, 'uid-a').puzzle.solution);
  P.send(room, a, { type: 'dd-submit' });
  assert.ok(P.last(b, 'dd-game-over'));
  P.send(room, a, { type: 'dd-start', mode: 'free', config: { difficulty: 'tutorial', seed: 'reg-free' } });
  await sleep(800);
  const s = room.dd.solo.get('uid-a');
  assert.ok(s, 'solo session started after the race');
  walk(P, room, a, s.puzzle.solution);
  P.send(room, a, { type: 'dd-submit' });
  assert.equal(P.last(a, 'dd-submit-result').valid, true);
});

test('a stranger using a participant’s name cannot be admitted to a running race', async () => {
  const P = makePlatform();
  const room = P.room(), a = P.conn('uid-a', 'Ana'), b = P.conn('uid-b', 'Ben');
  P.join(room, a); P.join(room, b);
  P.send(room, a, { type: 'dd-start', mode: 'race', config: { difficulty: 'tutorial', seed: 'reg-race-2' } });
  await P.waitFor(b, 'dd-puzzle');
  assert.equal(P.host.canJoin(room, P.conn('uid-evil', 'Ben')), false);
});

test('solo reconnection within 60 s keeps progress; after the grace period the room is dropped', async () => {
  const P = makePlatform();
  const { room, a } = await startSolo(P, 'free', { config: { difficulty: 'tutorial', seed: 'int-9' } });
  const s = sessionOf(room, 'uid-a'), sol = s.puzzle.solution;
  walk(P, room, a, sol.slice(0, 7));
  P.leave(room, a);
  assert.equal(P.host.keepAlive(room), true);
  const a2 = P.conn('uid-a', 'Ana'); P.join(room, a2);
  assert.deepEqual(P.last(a2, 'dd-puzzle').path, sol.slice(0, 7));
  P.leave(room, a2);
  await sleep(WEIGHTS.graceMs + 80);
  assert.equal(P.rooms.has(room.id), false, 'empty room removed after grace');
});
