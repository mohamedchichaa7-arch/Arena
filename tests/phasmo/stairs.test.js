'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const MAPS = require('../../public/phasmo/data/maps');
const G = require('../../public/phasmo/shared/geom');
const { makeGame, into, events } = require('./helpers');

const RADIUS = 0.28;
const hitsRect = (rects, x, y) => rects.some(r => Math.hypot(x - Math.max(r.x, Math.min(x, r.x + r.w)), y - Math.max(r.y, Math.min(y, r.y + r.h))) < RADIUS);

for (const spec of MAPS.LIST.filter(m => m.stairs && !m.restrictedOf)) {
  test(`${spec.id}: every staircase end is clear, usable with E, and does not bounce you back`, () => {
    const game = makeGame({ map: spec.id });
    const p = game.players.get('a');
    let seq = 0;
    for (const s of game.map.stairs) {
      for (const [from, to] of [[s.a, s.b], [s.b, s.a]]) {
        const geo = game.geo(from.floor);
        assert.ok(!hitsRect(geo.rects, from.x, from.y), `${s.id}: furniture on the stair at ${from.floor}`);
        assert.ok(game.map.roomAt(from.floor, from.x, from.y), `${s.id}: stair is not inside a room`);

        let spot = null;
        for (let k = 0; k < 16 && !spot; k++) {
          const x = from.x + Math.cos(k * Math.PI / 8) * 1.2, y = from.y + Math.sin(k * Math.PI / 8) * 1.2;
          if (game.map.roomAt(from.floor, x, y) && !hitsRect(geo.rects, x, y) && G.lineClear(geo.sight, from.x, from.y, x, y)) spot = [x, y];
        }
        assert.ok(spot, `${s.id}: nowhere to stand next to the stair`);

        Object.assign(p, { floor: from.floor, x: spot[0], y: spot[1], stairLock: false });
        game.act('a', { act: 'interact', kind: 'stairs', id: s.id });
        assert.equal(p.floor, to.floor, `${s.id}: E did not change floor`);
        assert.deepEqual([p.x, p.y], [to.x, to.y]);

        game.input('a', [{ seq: ++seq, mx: 0, my: 0, aim: 0 }]);
        game.step(1 / 30);
        assert.equal(p.floor, to.floor, `${s.id}: bounced straight back`);
      }
    }
  });
}

test('walking onto the stair works too, but only from close by', () => {
  const game = makeGame({ map: 'willow_court' });
  const p = game.players.get('a');
  const s = game.map.stairs[0];
  Object.assign(p, { floor: s.a.floor, x: s.a.x + 0.3, y: s.a.y, stairLock: false });
  game.input('a', [{ seq: 1, mx: 0, my: 0, aim: 0 }]);
  game.step(1 / 30);
  assert.equal(p.floor, s.b.floor);

  Object.assign(p, { floor: s.a.floor, x: s.a.x + 3, y: s.a.y, stairLock: false });
  game.act('a', { act: 'interact', kind: 'stairs', id: s.id });
  assert.equal(p.floor, s.a.floor, 'used a staircase from 3 m away');
});

test('stairs cannot be used through a wall', () => {
  const game = makeGame({ map: 'willow_court' });
  const p = game.players.get('a');
  const s = game.map.stairs[0];
  into(game, p, 'den');
  Object.assign(p, { x: s.a.x - 1.1, y: s.a.y, stairLock: false });
  assert.ok(Math.hypot(p.x - s.a.x, p.y - s.a.y) < 1.7, 'should be within reach');
  assert.equal(G.lineClear(game.geo(s.a.floor).sight, p.x, p.y, s.a.x, s.a.y), false, 'a wall must be in the way');
  game.act('a', { act: 'interact', kind: 'stairs', id: s.id });
  assert.equal(p.floor, s.a.floor);
});

test('a hidden or dead player cannot use stairs, and nearby players hear them', () => {
  const game = makeGame({ map: 'willow_court', players: [{ id: 'a' }, { id: 'b' }] });
  const a = game.players.get('a'), b = game.players.get('b');
  const s = game.map.stairs[0];
  Object.assign(a, { floor: s.a.floor, x: s.a.x + 1, y: s.a.y, stairLock: false });
  Object.assign(b, { floor: s.a.floor, x: s.a.x + 3, y: s.a.y });
  a.hidden = 'h0';
  game.act('a', { act: 'interact', kind: 'stairs', id: s.id });
  assert.equal(a.floor, s.a.floor);
  a.hidden = null;
  game.out.length = 0;
  game.act('a', { act: 'interact', kind: 'stairs', id: s.id });
  assert.equal(a.floor, s.b.floor);
  const heard = events(game, 'sound').filter(o => o.msg.kind === 'stairs');
  assert.ok(heard.some(o => o.to === 'b'), 'the other investigator should hear the stairs');
  assert.ok(!heard.some(o => o.to === 'a'), 'you do not hear your own stair sound twice');
  assert.equal(events(game, 'stairs')[0].to, 'a');
});
