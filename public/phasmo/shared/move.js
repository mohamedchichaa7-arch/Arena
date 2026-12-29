/* Movement and stamina step. The client predicts with exactly this code; the server applies it authoritatively. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./geom'), require('../data/misc'));
  else (root.PH = root.PH || {}).move = factory(root.PH.geom, root.PH.misc);
})(this, function (G, M) {
  'use strict';
  const T = M.TUNING;
  const STEP = 1 / 30;

  /**
   * @param p {x,y,stamina,exhausted,boost}
   * @param input {mx,my,sprint,crouch}
   * @param ctx {solid, rects, speedPct, sprinting: 'off'|'on'|'infinite'}
   */
  function step(p, input, ctx, dt) {
    let mx = Math.max(-1, Math.min(1, Number(input.mx) || 0));
    let my = Math.max(-1, Math.min(1, Number(input.my) || 0));
    const len = Math.hypot(mx, my);
    if (len > 1) { mx /= len; my /= len; }
    const moving = len > 0.05;
    const crouch = !!input.crouch;
    const infinite = ctx.sprinting === 'infinite';
    const sprint = moving && !!input.sprint && !crouch && ctx.sprinting !== 'off' && (infinite || (!p.exhausted && p.stamina > 0));
    const S = T.stamina;
    if (sprint && !infinite) {
      p.stamina = Math.max(0, p.stamina - S.drain * dt);
      if (p.stamina <= 0) p.exhausted = true;
    } else {
      p.stamina = Math.min(S.max, p.stamina + S.regen * dt);
      if (p.exhausted && p.stamina >= S.resume) p.exhausted = false;
    }
    let speed = crouch ? T.crouch : sprint ? T.sprint : T.walk;
    speed *= (ctx.speedPct || 100) / 100;
    if (p.boost && sprint) speed *= 1.15;
    if (moving) [p.x, p.y] = G.moveCircle(ctx.solid, ctx.rects, p.x, p.y, mx * speed * dt, my * speed * dt, T.radius);
    return { moving, sprint, crouch, speed: moving ? speed : 0 };
  }

  /** Walking onto a stair tile moves you to its other end; you must step off before it triggers again. */
  function stairs(p, map) {
    let near = false;
    for (const s of map.stairs) {
      for (const [from, to] of [[s.a, s.b], [s.b, s.a]]) {
        if (from.floor !== p.floor) continue;
        const d = Math.hypot(p.x - from.x, p.y - from.y);
        if (d < 0.45 && !p.stairLock) {
          p.floor = to.floor; p.x = to.x; p.y = to.y; p.stairLock = true;
          return true;
        }
        if (d < 0.8) near = true;
      }
    }
    if (!near) p.stairLock = false;
    return false;
  }

  /** The E key: use a stair from a short distance. Same transition as walking onto it. */
  function takeStairs(p, map, id, reach) {
    const s = map.stairs.find(x => x.id === id);
    if (!s) return false;
    for (const [from, to] of [[s.a, s.b], [s.b, s.a]]) {
      if (from.floor === p.floor && Math.hypot(p.x - from.x, p.y - from.y) <= reach) {
        p.floor = to.floor; p.x = to.x; p.y = to.y; p.stairLock = true;
        return true;
      }
    }
    return false;
  }

  return { step, stairs, takeStairs, STEP };
});
