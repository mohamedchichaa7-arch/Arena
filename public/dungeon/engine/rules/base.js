/* Base rules: 1 (deadly monsters), 2 (weaklings), 14 (deadly terrain), 15 (safe terrain & Bridge), 16 (Wall). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../registry'), require('./consts'));
  else (root.DD = root.DD || {}).rulesBase = factory(root.DD.registry, root.DD.ruleConsts);
})(typeof self !== 'undefined' ? self : globalThis, function (registry, C) {
  'use strict';
  const { IS_MONSTER, IS_DEADLY_TERRAIN, TYPE_LIST } = registry;

  return [
    {
      id: 1, title: 'The bad guys', scope: 'cell', stage: 6, requires: [], kind: 'effect',
      summary: 'Skeletons, Mummies, Witches, Ogres, Trolls, Demons, Cyclopes, Minotaurs, Spiders, Snakes, Zombies, Medusas, Wraiths and Dragons are deadly unless something neutralises them.',
      apply(ctx) {
        for (let i = 0; i < ctx.n; i++) {
          if (!IS_MONSTER[ctx.eff[i]]) continue;
          const copied = ctx.phys[i] !== ctx.eff[i];
          ctx.deadly(i, 1, (copied ? 'a Mimic copying a ' : 'a ') + TYPE_LIST[ctx.eff[i]].name + ' — deadly monsters kill on contact', ctx.mimicSrc[i] >= 0 ? [ctx.mimicSrc[i]] : [], { origin: 'creature' });
        }
      },
    },
    {
      id: 2, title: 'The Weaklings', scope: 'cell', stage: 6, requires: [], kind: 'presence',
      summary: 'Goblins, Imps, Bandits, Thieves, Cultists and Kobolds are safe by default. Other rules may still make their cells deadly.',
      apply() { /* safe by default: nothing to add */ },
    },
    {
      id: 14, title: 'Deadly terrain', scope: 'cell', stage: 6, requires: [], kind: 'effect',
      summary: 'Spikes, Swamps and Pits are deadly.',
      apply(ctx) {
        for (let i = 0; i < ctx.n; i++) {
          if (IS_DEADLY_TERRAIN[ctx.phys[i]]) ctx.deadly(i, 14, TYPE_LIST[ctx.phys[i]].name + ' is deadly terrain', [], { origin: 'terrain' });
        }
      },
    },
    {
      id: 15, title: 'Safe terrain and the Bridge', scope: 'cell', stage: 6, requires: [], kind: 'presence',
      summary: 'Rubble, Moss, Planks and Bridges are safe. From a Bridge you may hop over exactly one deadly neighbour onto a safe cell.',
      apply() { /* the hop is a movement rule handled by the path validator */ },
    },
    {
      id: 16, title: 'Wall', scope: 'cell', stage: 5, requires: [], kind: 'effect',
      summary: 'Walls are impassable and opaque: they block movement, Torch light, Bow arrows and Medusa gaze.',
      apply(ctx) {
        for (let i = 0; i < ctx.n; i++) {
          if (ctx.phys[i] === ctx.T.wall) ctx.flag(i, C.FLAG.WALL, 16, 'a Wall is impassable and opaque', []);
        }
      },
    },
  ];
});
