/* Shared constants and helpers for the rule modules (kept separate to avoid circular requires). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../registry'));
  else (root.DD = root.DD || {}).ruleConsts = factory(root.DD.registry);
})(typeof self !== 'undefined' ? self : globalThis, function (registry) {
  'use strict';
  const ST = { SAFE: 0, DEADLY: 1, IMPASSABLE: 2 };
  const FLAG = { WALL: 1, BAND: 2, PETRIFIED: 4, IMMUNE: 8, LIT: 16, CLEARED: 32 };
  const INACTIVE = { NONE: 0, CRUSHED: 1, NEUTRALIZED: 2, SWORD: 3 };
  const UP = 0, RIGHT = 1, DOWN = 2, LEFT = 3;

  /**
   * Cells met when walking from `start` in direction `dir` until a Wall / Titan band (not included) or the end of
   * the spread. Horizontal walks stay inside the spread (they may cross the gutter but never the outer edge of a
   * spread); vertical walks stay on the page. Used by Torches (21) and the Medusa (L1).
   */
  function lineUntilBlocked(ctx, start, dir) {
    const out = [];
    const s0 = ctx.spreadOf(start);
    let cur = start;
    for (;;) {
      cur = ctx.nb4[cur * 4 + dir];
      if (cur < 0) break;
      if ((dir === LEFT || dir === RIGHT) && ctx.spreadOf(cur) !== s0) break;
      if (ctx.blocked(cur)) break;
      out.push(cur);
    }
    return out;
  }
  function posName(ctx, i) { return ctx.topo.label(ctx.topo.cell(i)); }
  function nameOf(t) { return registry.TYPE_LIST[t].name; }

  return { ST, FLAG, INACTIVE, UP, RIGHT, DOWN, LEFT, lineUntilBlocked, posName, nameOf };
});
