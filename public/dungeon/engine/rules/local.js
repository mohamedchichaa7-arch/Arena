/* Local rules: Medusa & Mirror (designated spreads) and the Boss page. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../registry'), require('./consts'));
  else (root.DD = root.DD || {}).rulesLocal = factory(root.DD.registry, root.DD.ruleConsts);
})(typeof self !== 'undefined' ? self : globalThis, function (registry, C) {
  'use strict';
  const { TYPE, IS_CREATURE } = registry;
  const { FLAG, UP, RIGHT, DOWN, LEFT } = C;
  const WEAPONS = ['bazooka', 'tweezers', 'excalibur'];

  return [
    {
      id: 'L1', title: 'Medusa and Mirror', scope: 'designated spreads', stage: 6, requires: [5, 9, 16, 12], kind: 'effect',
      summary: 'On designated spreads every Medusa turns the creatures in her row and column to stone (impassable) up to the first Wall, except other Medusas. A Mirror in her line (no Wall between) petrifies her instead: her cell becomes safe and her gaze is cancelled.',
      apply(ctx) {
        const spreads = new Set(ctx.local.medusaSpreads);
        if (spreads.size === 0) return;
        for (let m = 0; m < ctx.n; m++) {
          if (!ctx.effIs(m, TYPE.medusa) || !spreads.has(ctx.spreadOf(m))) continue;
          const lines = [UP, RIGHT, DOWN, LEFT].map(d => C.lineUntilBlocked(ctx, m, d));
          let mirror = -1;
          for (const line of lines) for (const j of line) if (mirror < 0 && ctx.phys[j] === TYPE.mirror) mirror = j;
          if (mirror >= 0) {
            ctx.safe(m, 1, 'L1', 'a Mirror at ' + C.posName(ctx, mirror) + ' turned this Medusa to stone; her gaze is cancelled', [mirror]);
            continue;
          }
          for (const line of lines) {
            for (const j of line) {
              if (!IS_CREATURE[ctx.phys[j]] || ctx.eff[j] === TYPE.medusa) continue;
              ctx.flag(j, FLAG.PETRIFIED, 'L1', 'petrified by the Medusa at ' + C.posName(ctx, m), [m]);
            }
          }
        }
      },
    },
    {
      id: 'L2', title: 'The Boss', scope: 'boss page', stage: 6, requires: [1], kind: 'path',
      summary: 'The Boss can only be passed by a path that has already collected the Bazooka, the Tweezers and Excalibur. The weapons must be picked up on the path itself.',
      apply(ctx) {
        for (let i = 0; i < ctx.n; i++) {
          if (ctx.phys[i] !== TYPE.boss || !ctx.bossActive(i)) continue;
          const have = WEAPONS.filter(w => ctx.act.weapons.includes(w));
          if (have.length === WEAPONS.length) ctx.safe(i, 1, 'L2', 'the path carries the Bazooka, the Tweezers and Excalibur: the Boss falls', []);
          else ctx.deadly(i, 'L2', 'the Boss needs Bazooka, Tweezers and Excalibur (' + have.length + ' of 3 collected on the path)', [], { origin: 'creature' });
        }
      },
    },
  ];
});
