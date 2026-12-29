'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const DD = require('../../public/dungeon/engine');

// Regressions found by the independent review of the engine.

test('the Boss only exists on the designated Boss page', () => {
  const b = new DD.Book({ pages: 4, rows: 4, local: { bossPage: 3 } });
  b.setAt({ page: 2, row: 2, column: 2 }, 'boss');
  b.setAt({ page: 3, row: 2, column: 2 }, 'boss');
  const ev = DD.evaluate(b);
  assert.equal(ev.state[b.at({ page: 2, row: 2, column: 2 })], DD.ST.SAFE, 'a Boss off its page is inert');
  assert.equal(ev.state[b.at({ page: 3, row: 2, column: 2 })], DD.ST.DEADLY);
  const armed = DD.evaluate(b, { activation: { weapons: ['bazooka', 'tweezers', 'excalibur'] } });
  assert.equal(armed.state[b.at({ page: 3, row: 2, column: 2 })], DD.ST.SAFE);
});

test('a Tunnel partner that another rule made deadly is a dead end, not a mistake in adjacency', () => {
  const b = new DD.Book({ pages: 2, rows: 6 });
  b.setAt({ page: 1, row: 2, column: 3 }, 'tunnel');
  b.setAt({ page: 2, row: 5, column: 6 }, 'tunnel');
  b.setAt({ page: 2, row: 3, column: 6 }, 'reaper');
  const entrance = b.at({ page: 1, row: 2, column: 3 }), partner = b.at({ page: 2, row: 5, column: 6 });
  const s = new DD.PathSession(b, { entrance, exit: partner });
  const r = s.tryStep(partner);
  assert.equal(r.ok, false);
  assert.equal(r.deadEnd, true);
});

test('info() of an Oracle inside a Titan band is consistent (safe and passable)', () => {
  const b = new DD.Book({ pages: 9, rows: 9 });
  b.setAt({ page: 4, row: 5, column: 3 }, 'titan');
  b.setAt({ page: 7, row: 5, column: 4 }, 'oracle');
  const ev = DD.evaluate(b);
  const i = b.at({ page: 7, row: 5, column: 4 });
  assert.equal(ev.state[i], DD.ST.SAFE);
  assert.equal(ev.info(i).passable, true);
  assert.equal(ev.info(i).impassable, false);
});

test('solver rejects a deadly entrance and handles Molotov-dependent Shadows without pruning errors', () => {
  const { solve } = require('../../lib/dungeon/solver');
  const b = new DD.Book({ pages: 2, rows: 3 });
  for (let i = 0; i < b.n; i++) b.set(i, 'spikes');
  b.setAt({ page: 1, row: 1, column: 1 }, 'troll');
  b.setAt({ page: 1, row: 1, column: 2 }, 'rubble');
  const r = solve({ book: b, rules: new Set(DD.ALL_RULE_IDS), entrance: b.at({ page: 1, row: 1, column: 1 }), exit: b.at({ page: 1, row: 1, column: 2 }) });
  assert.equal(r.count, 0, 'a deadly entrance has no solution');
});
