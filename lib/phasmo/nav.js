'use strict';
/** A* on the tile grid across floors (stairs connect floors). Ghosts open doors, so only walls/windows block. */

class Heap {
  constructor() { this.a = []; }
  push(v, p) {
    const a = this.a; a.push([p, v]);
    let i = a.length - 1;
    while (i > 0) { const j = (i - 1) >> 1; if (a[j][0] <= a[i][0]) break; [a[i], a[j]] = [a[j], a[i]]; i = j; }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1; let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m], a[i]]; i = m;
      }
    }
    return top[1];
  }
  get size() { return this.a.length; }
}

function createNav(map, opts) {
  const W = map.w, H = map.h, N = W * H;
  const shut = d => d.locked || (opts && opts.lockdown && d.exterior);
  const lockedEdges = new Set(map.doors.filter(shut).map(d => `${d.floor}:${d.horiz ? 'h' : 'v'}:${d.seg.x1}:${d.seg.y1}`));
  const open = (f, x, y, edge, key) => edge !== 1 && edge !== 3 && edge !== 4 && !(edge === 2 && lockedEdges.has(key));

  const links = map.floors.map((fl, f) => {
    const out = new Array(N);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (fl.grid[y * W + x] < 0) continue;
      const list = [];
      const add = (nx, ny) => { if (nx >= 0 && ny >= 0 && nx < W && ny < H && fl.grid[ny * W + nx] >= 0) list.push(f * N + ny * W + nx); };
      if (open(f, x, y, fl.vEdge[y * (W + 1) + x + 1], `${f}:v:${x + 1}:${y}`)) add(x + 1, y);
      if (open(f, x, y, fl.vEdge[y * (W + 1) + x], `${f}:v:${x}:${y}`)) add(x - 1, y);
      if (open(f, x, y, fl.hEdge[(y + 1) * W + x], `${f}:h:${x}:${y + 1}`)) add(x, y + 1);
      if (open(f, x, y, fl.hEdge[y * W + x], `${f}:h:${x}:${y}`)) add(x, y - 1);
      out[y * W + x] = list;
    }
    return out;
  });
  for (const s of map.stairs) {
    for (const [from, to] of [[s.a, s.b], [s.b, s.a]]) {
      const i = Math.floor(from.y) * W + Math.floor(from.x);
      if (links[from.floor][i]) links[from.floor][i].push(to.floor * N + Math.floor(to.y) * W + Math.floor(to.x));
    }
  }

  const id = (f, x, y) => f * N + Math.floor(y) * W + Math.floor(x);
  const point = n => { const f = Math.floor(n / N), r = n % N; return { floor: f, x: (r % W) + 0.5, y: Math.floor(r / W) + 0.5 }; };

  /** Returns waypoints [{floor,x,y}] from start to goal (excluding start), or null. */
  function path(sf, sx, sy, gf, gx, gy, opts) {
    const start = id(sf, sx, sy), goal = id(gf, gx, gy);
    if (!links[sf] || !links[sf][start % N] || !links[gf][goal % N]) return null;
    if (opts && opts.sameFloor && sf !== gf) return null;
    const g = new Map([[start, 0]]), from = new Map(), heap = new Heap();
    const gp = point(goal);
    heap.push(start, 0);
    while (heap.size) {
      const cur = heap.pop();
      if (cur === goal) {
        const out = [];
        for (let n = goal; n !== start; n = from.get(n)) out.push(point(n));
        out.reverse();
        if (out.length) out[out.length - 1] = { floor: gf, x: gx, y: gy };
        else out.push({ floor: gf, x: gx, y: gy });
        return out;
      }
      const f = Math.floor(cur / N);
      for (const nb of links[f][cur % N]) {
        if (opts && opts.sameFloor && Math.floor(nb / N) !== sf) continue;
        const cost = g.get(cur) + 1;
        if (cost < (g.has(nb) ? g.get(nb) : Infinity)) {
          g.set(nb, cost); from.set(nb, cur);
          const p = point(nb);
          heap.push(nb, cost + Math.abs(p.x - gp.x) + Math.abs(p.y - gp.y) + Math.abs(p.floor - gp.floor) * 8);
        }
      }
    }
    return null;
  }

  return { path, links };
}

module.exports = { createNav };
