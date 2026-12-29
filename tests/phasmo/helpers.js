'use strict';
const assert = require('node:assert/strict');
const { Game } = require('../../lib/phasmo/game');
const DIFF = require('../../public/phasmo/data/difficulty');

/** A contract with no random interference: no setup, ghost timers pushed far away unless a test calls them. */
function makeGame(opts) {
  const o = opts || {};
  const settings = Object.assign({}, DIFF.BY_ID.amateur.settings, { setupTime: 0, weather: 'clear_night', cursedCount: 0 }, o.settings);
  const players = o.players || [{ id: 'a', name: 'Ana', loadout: o.loadout || {} }];
  const game = new Game({ seed: o.seed || 7, mapId: o.map || 'willow_court', settings, ghostType: o.ghost || 'spirit', ghostRoom: o.room || 'living', players, originals: true });
  if (!o.live) freeze(game);
  return game;
}

function freeze(game) {
  const g = game.ghost;
  g.nextInteract = g.nextEvent = g.nextRoam = g.nextWander = g.nextRoll = g.nextSpecial = g.nextSound = g.nextDots = 1e9;
}

/** Put something (player or ghost) in the middle of a room, optionally offset. */
function into(game, thing, roomId, dx, dy) {
  const r = game.map.roomById[roomId];
  assert.ok(r, 'room ' + roomId);
  thing.floor = r.floor; thing.x = r.cx + (dx || 0); thing.y = r.cy + (dy || 0);
  return thing;
}

function giveLoaded(game, pid, type, tier, props) {
  const p = game.players.get(pid);
  const it = game.createItem(type, tier || 1, Object.assign({ owner: pid, floor: p.floor, x: p.x, y: p.y }, props));
  game.giveItem(p, it);
  return it;
}

function hunt(game, cause) {
  game.ghost.cooldownUntil = 0;
  assert.ok(game.ghost.tryHunt(cause || 'test'), 'hunt should start');
  return game.ghost.hunt;
}

const events = (game, ev) => game.out.filter(o => o.msg.type === 'ph-ev' && o.msg.ev === ev);

module.exports = { makeGame, freeze, into, giveLoaded, hunt, events };
