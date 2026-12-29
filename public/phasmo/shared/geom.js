/* Shared 2D geometry: collision, line of sight and visibility polygons. Units are metres. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.PH = root.PH || {}).geom = factory();
})(this, function () {
  'use strict';
  const CELL = 4;

  function wrapAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }
  const dist = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);

  /** Spatial hash of segments so queries only touch nearby walls. */
  function buildIndex(segments) {
    const cells = new Map();
    for (const s of segments) {
      const x0 = Math.floor(Math.min(s.x1, s.x2) / CELL), x1 = Math.floor(Math.max(s.x1, s.x2) / CELL);
      const y0 = Math.floor(Math.min(s.y1, s.y2) / CELL), y1 = Math.floor(Math.max(s.y1, s.y2) / CELL);
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        const k = x * 1000 + y;
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k).push(s);
      }
    }
    return { cells, all: segments };
  }

  function query(index, minX, minY, maxX, maxY) {
    const out = new Set();
    for (let x = Math.floor(minX / CELL); x <= Math.floor(maxX / CELL); x++) {
      for (let y = Math.floor(minY / CELL); y <= Math.floor(maxY / CELL); y++) {
        const list = index.cells.get(x * 1000 + y);
        if (list) for (const s of list) out.add(s);
      }
    }
    return out;
  }

  function segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
    const den = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
    if (Math.abs(den) < 1e-12) return false;
    const t = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / den;
    const u = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / den;
    return t > 1e-6 && t < 1 - 1e-6 && u >= -1e-6 && u <= 1 + 1e-6;
  }

  /** True when nothing in `segs` (iterable of {x1,y1,x2,y2,open?}) lies between the two points. */
  function lineClear(index, ax, ay, bx, by) {
    const near = query(index, Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by));
    for (const s of near) {
      if (s.open) continue;
      if (segmentsIntersect(ax, ay, bx, by, s.x1, s.y1, s.x2, s.y2)) return false;
    }
    return true;
  }

  function rayHit(ox, oy, dx, dy, maxD, segs) {
    let best = maxD;
    for (const s of segs) {
      const ex = s.x2 - s.x1, ey = s.y2 - s.y1;
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((s.x1 - ox) * ey - (s.y1 - oy) * ex) / den;
      const u = ((s.x1 - ox) * dy - (s.y1 - oy) * dx) / den;
      if (t >= 0 && t < best && u >= -1e-6 && u <= 1 + 1e-6) best = t;
    }
    return best;
  }

  /**
   * Visibility polygon by angular sweep. fov >= 2π gives a full disc (no origin vertex).
   * Returns an array of [x, y].
   */
  function visibility(index, ox, oy, aim, fov, range) {
    const full = fov >= Math.PI * 2 - 1e-3;
    const near = [];
    for (const s of query(index, ox - range, oy - range, ox + range, oy + range)) if (!s.open) near.push(s);
    const start = full ? -Math.PI : aim - fov / 2;
    const span = full ? Math.PI * 2 : fov;
    const rel = [];
    const step = Math.PI / 40;
    for (let a = 0; a < span; a += step) rel.push(a);
    rel.push(span);
    for (const s of near) {
      for (const [px, py] of [[s.x1, s.y1], [s.x2, s.y2]]) {
        const d = Math.hypot(px - ox, py - oy);
        if (d > range + 1) continue;
        let r = Math.atan2(py - oy, px - ox) - start;
        r = ((r % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
        for (const e of [r - 0.0005, r + 0.0005]) if (e >= 0 && e <= span) rel.push(e);
      }
    }
    rel.sort((a, b) => a - b);
    const pts = full ? [] : [[ox, oy]];
    for (const r of rel) {
      const a = start + r;
      const dx = Math.cos(a), dy = Math.sin(a);
      const t = rayHit(ox, oy, dx, dy, range, near);
      pts.push([ox + dx * t, oy + dy * t]);
    }
    return pts;
  }

  function closestOnSegment(px, py, s) {
    const ex = s.x2 - s.x1, ey = s.y2 - s.y1;
    const len2 = ex * ex + ey * ey || 1;
    const t = Math.max(0, Math.min(1, ((px - s.x1) * ex + (py - s.y1) * ey) / len2));
    return [s.x1 + ex * t, s.y1 + ey * t];
  }

  /**
   * Move a circle, sliding along walls, closed doors and solid furniture.
   * Deterministic: the client predicts with exactly the same call the server makes.
   */
  function moveCircle(index, rects, x, y, dx, dy, r) {
    const len = Math.hypot(dx, dy);
    const steps = Math.max(1, Math.ceil(len / (r * 0.5)));
    for (let i = 0; i < steps; i++) {
      const px = x, py = y;
      x += dx / steps; y += dy / steps;
      for (let pass = 0; pass < 2; pass++) {
        for (const s of query(index, x - r, y - r, x + r, y + r)) {
          if (s.open) continue;
          const [cx, cy] = closestOnSegment(x, y, s);
          const d = Math.hypot(x - cx, y - cy);
          if (d < r) {
            if (d < 1e-6) { x = px; y = py; continue; }
            x = cx + (x - cx) / d * r; y = cy + (y - cy) / d * r;
          }
        }
        for (const f of rects) {
          const cx = Math.max(f.x, Math.min(x, f.x + f.w));
          const cy = Math.max(f.y, Math.min(y, f.y + f.h));
          const d = Math.hypot(x - cx, y - cy);
          if (d < r) {
            if (d < 1e-6) { x = px; y = py; continue; }
            x = cx + (x - cx) / d * r; y = cy + (y - cy) / d * r;
          }
        }
      }
    }
    return [x, y];
  }

  /** Is (tx,ty) inside a cone of half-angle fov/2 around aim, within range? */
  function inCone(ox, oy, aim, fov, range, tx, ty) {
    const d = Math.hypot(tx - ox, ty - oy);
    if (d > range) return false;
    if (d < 0.05) return true;
    return Math.abs(wrapAngle(Math.atan2(ty - oy, tx - ox) - aim)) <= fov / 2;
  }

  return { wrapAngle, dist, buildIndex, query, lineClear, visibility, moveCircle, inCone, segmentsIntersect, closestOnSegment };
});
