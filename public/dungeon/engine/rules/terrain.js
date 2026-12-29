/* Terrain rules: 17 (Lava), 18 (Tunnel), 19 (Number), 21 (Torches and Shadows). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../registry'), require('./consts'));
  else (root.DD = root.DD || {}).rulesTerrain = factory(root.DD.registry, root.DD.ruleConsts);
})(typeof self !== 'undefined' ? self : globalThis, function (registry, C) {
  'use strict';
  const { TYPE, IS_CREATURE } = registry;
  const { FLAG, UP, RIGHT, DOWN, LEFT } = C;

  return [
    {
      id: 17, title: 'Lava', scope: 'global', stage: 5, requires: [], kind: 'effect',
      summary: 'Lava is deadly and so are its four orthogonal neighbours — whatever they hold. Creatures there still exist for counting rules. Diagonals are unaffected.',
      apply(ctx) {
        for (let i = 0; i < ctx.n; i++) {
          if (ctx.phys[i] !== TYPE.lava) continue;
          ctx.deadly(i, 17, 'Lava burns', [], { origin: 'terrain' });
          for (let d = 0; d < 4; d++) {
            const j = ctx.nb4[i * 4 + d];
            if (j >= 0) ctx.deadly(j, 17, 'orthogonally next to Lava', [i], { area: true, origin: 'terrain' });
          }
        }
      },
    },
    {
      id: 18, title: 'Tunnel', scope: 'leaf', stage: 6, requires: [], kind: 'path',
      summary: 'Tunnels come in pairs: one on each face of the same leaf, at any coordinates. Both are safe and you may continue from the other one.',
      apply(ctx) {
        for (let i = 0; i < ctx.n; i++) {
          if (ctx.phys[i] !== TYPE.tunnel) continue;
          if (ctx.tunnels.has(i)) ctx.note(i, 18, 'info', 'linked to the Tunnel on the other face of this leaf', [ctx.tunnels.get(i)]);
          else ctx.note(i, 18, 'info', 'this Tunnel has no partner on the reverse of its leaf', []);
        }
      },
    },
    {
      id: 19, title: 'Number', scope: 'global', stage: 6, requires: [], kind: 'effect',
      summary: 'A Number is safe only if exactly that many of its eight neighbours hold creatures (drawn creatures count, even crushed, petrified or neutralised ones). Otherwise it is deadly.',
      apply(ctx) {
        for (let i = 0; i < ctx.n; i++) {
          if (ctx.phys[i] !== TYPE.number) continue;
          const found = [];
          for (let k = 0; k < 8; k++) { const j = ctx.nb8[i * 8 + k]; if (j >= 0 && IS_CREATURE[ctx.phys[j]]) found.push(j); }
          if (found.length !== ctx.val[i]) {
            ctx.deadly(i, 19, 'the digit says ' + ctx.val[i] + ' but ' + found.length + ' neighbouring cell(s) hold creatures', found, { origin: 'terrain' });
          } else {
            ctx.note(i, 19, 'info', 'the digit ' + ctx.val[i] + ' matches the ' + found.length + ' neighbouring creature(s)', found);
          }
        }
      },
    },
    {
      id: 21, title: 'Torches and Shadows', scope: 'spread', stage: 6, requires: [16, 12], kind: 'effect',
      summary: 'A Torch lights its whole row and column inside its spread, through creatures and terrain but not through Walls or a Titan band. A Shadow is deadly unless lit.',
      apply(ctx) {
        const litBy = new Map();
        for (let i = 0; i < ctx.n; i++) {
          if (ctx.phys[i] !== TYPE.torch || ctx.blocked(i)) continue;
          for (const dir of [UP, RIGHT, DOWN, LEFT]) {
            for (const j of C.lineUntilBlocked(ctx, i, dir)) {
              ctx.flags[j] |= FLAG.LIT;
              if (!litBy.has(j)) litBy.set(j, i);
            }
          }
        }
        for (let i = 0; i < ctx.n; i++) {
          if (ctx.phys[i] !== TYPE.shadow) continue;
          if (ctx.flags[i] & FLAG.LIT) ctx.note(i, 21, 'info', 'lit by the Torch at ' + C.posName(ctx, litBy.get(i)), [litBy.get(i)]);
          else ctx.deadly(i, 21, 'an unlit Shadow is deadly', [], { origin: 'terrain' });
        }
      },
    },
  ];
});
