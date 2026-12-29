/* Item rules: 20 (safe items), 22 (Bow), 23 (Sword), 24 (Mask), 25 (Molotov Cocktail). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../registry'), require('./consts'));
  else (root.DD = root.DD || {}).rulesItems = factory(root.DD.registry, root.DD.ruleConsts);
})(typeof self !== 'undefined' ? self : globalThis, function (registry, C) {
  'use strict';
  const { TYPE } = registry;

  return [
    {
      id: 20, title: 'Safe items', scope: 'global', stage: 6, requires: [5, 8, 9], kind: 'effect',
      summary: 'Gold and Gems are safe unless a Thief stands orthogonally beside them. A Scroll is safe unless a Mage is among its eight neighbours, in which case both the Scroll and the Mage are deadly.',
      apply(ctx) {
        for (let i = 0; i < ctx.n; i++) {
          const t = ctx.phys[i];
          if (t === TYPE.gold || t === TYPE.gem) {
            const thieves = [];
            for (let d = 0; d < 4; d++) { const j = ctx.nb4[i * 4 + d]; if (j >= 0 && ctx.effIs(j, TYPE.thief)) thieves.push(j); }
            if (thieves.length) ctx.deadly(i, 20, 'a Thief stands right beside it', thieves, { origin: 'item' });
          } else if (t === TYPE.scroll) {
            const mages = [];
            for (let k = 0; k < 8; k++) { const j = ctx.nb8[i * 8 + k]; if (j >= 0 && ctx.effIs(j, TYPE.mage)) mages.push(j); }
            if (mages.length) {
              ctx.deadly(i, 20, 'a Mage is among its eight neighbours', mages, { origin: 'item' });
              for (const m of mages) ctx.deadly(m, 20, 'a Scroll is among his eight neighbours', [i], { origin: 'creature' });
            }
          }
        }
      },
    },
    {
      id: 22, title: 'The Bow', scope: 'path', stage: 8, requires: [1, 16], kind: 'path',
      summary: 'When your path reaches the Bow it shoots the deadly monsters exactly five cells away in the four straight directions. Walls stop arrows. Shot monsters stop counting for groups but still count for Numbers.',
      apply: null,   // two-pass evaluation lives in the evaluator
    },
    {
      id: 23, title: 'The Sword', scope: 'three pages', stage: 8, requires: [1], kind: 'path',
      summary: 'Once picked up, the Sword slays every Dragon your path walks through while you stay on its page or the page before or after. Leave that zone and the Sword is gone.',
      apply: null,
    },
    {
      id: 24, title: 'The Mask', scope: 'path', stage: 8, requires: [1], kind: 'path',
      summary: 'At the Mask you may step onto an adjacent deadly creature and continue through an orthogonally connected chain of the same creature, leaving as soon as a safe cell touches the one you stand on.',
      apply: null,
    },
    {
      id: 25, title: 'The Molotov Cocktail', scope: 'path', stage: 0, requires: [5], kind: 'path',
      summary: 'When your path reaches the Molotov, every Zombie one or two cells away in a straight line is destroyed together with the monsters and items in its eight neighbouring cells; those cells become safe, terrain stays.',
      apply: null,
    },
  ];
});
