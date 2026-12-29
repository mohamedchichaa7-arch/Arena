'use strict';
/**
 * Rule gadgets for the generator. Each gadget receives the generator context `G` and returns true when it changed
 * the board. The caller snapshots the board first, then keeps the change only if the intended solution still replays
 * and the rule demonstrably matters (see Gen.ruleMatters), otherwise it restores the snapshot and tries again.
 */
const DD = require('../../public/dungeon/engine');
const { TYPE, IS_CREATURE, IS_MONSTER } = DD.registry;
const { FLAG } = DD;

const LEFT = 3, RIGHT = 1, UP = 0, DOWN = 2;

function isPlainFree(G, i) { return G.freeW(i); }

/** Random connected group of `size` free wall-region cells. */
function growGroup(G, size, seedCell) {
  const cells = [seedCell];
  const inSet = new Set(cells);
  for (let guard = 0; guard < 60 && cells.length < size; guard++) {
    const base = G.rng.pick(cells);
    const d = G.rng.int(4);
    const c = G.nbr(base, d);
    if (c >= 0 && !inSet.has(c) && isPlainFree(G, c)) { cells.push(c); inSet.add(c); }
  }
  return cells.length === size ? cells : null;
}

const gadgets = {
  // ── Rule 3: Rats ────────────────────────────────────────────
  rats(G) {
    const spreads = G.rng.shuffle(G.spreads().slice());
    let changed = false;
    const sA = spreads[0];
    const tA = G.tFree().filter(i => G.spreadOf(i) === sA && G.role[i] !== 0);
    if (tA.length >= 3) {
      G.rng.shuffle(tA);
      const k = Math.min(tA.length, G.rng.range(3, 6));
      for (let x = 0; x < k; x++) { G.set(tA[x], TYPE.rat); G.reserve(tA[x]); }
      changed = true;
    }
    if (spreads.length > 1) {
      const sB = spreads[1];
      const pool = [];
      for (let i = 0; i < G.n; i++) if (G.spreadOf(i) === sB && !G.reserved[i] && (G.role[i] === 2 || G.freeW(i))) pool.push(i);
      const decoys = pool.filter(i => G.role[i] === 2), walls = pool.filter(i => G.role[i] === 0);
      G.rng.shuffle(decoys); G.rng.shuffle(walls);
      if (pool.length >= 10) {
        const chosen = decoys.slice(0, 4).concat(walls).slice(0, 10 + G.rng.int(2));
        if (chosen.length >= 10) { for (const c of chosen) { G.set(c, TYPE.rat); G.reserve(c); } changed = true; }
      }
    }
    return changed;
  },

  // ── Rule 4: Wolves ──────────────────────────────────────────
  wolves(G) {
    let changed = false;
    // lone wolves on corridor cells
    const t = G.rng.shuffle(G.tFree());
    let lone = 0;
    for (const i of t) {
      if (lone >= 2) break;
      let ok = true;
      for (let d = 0; d < 4; d++) { const j = G.nbr(i, d); if (j >= 0 && G.typeAt(j) === TYPE.wolf) ok = false; }
      if (!ok) continue;
      G.set(i, TYPE.wolf); G.reserve(i); lone++; changed = true;
    }
    // a pack in the wall region, preferably attacking a decoy cell
    const free = [];
    for (let i = 0; i < G.n; i++) if (G.freeW(i)) free.push(i);
    G.rng.shuffle(free);
    let best = null;
    for (let tries = 0; tries < 40 && free.length; tries++) {
      const k = G.rng.range(2, 6);
      const group = growGroup(G, k, G.rng.pick(free));
      if (!group) continue;
      const set = new Set(group);
      let adjWolf = false;
      for (const c of group) for (let d = 0; d < 4; d++) { const j = G.nbr(c, d); if (j >= 0 && !set.has(j) && G.typeAt(j) === TYPE.wolf) adjWolf = true; }
      if (adjWolf) continue;
      let trap = false;
      if (k >= 3) {
        const dir = k === 3 ? RIGHT : k === 4 ? LEFT : k === 5 ? DOWN : UP;
        for (const c of group) { const tt = G.nbr(c, dir); if (tt >= 0 && G.role[tt] === 2) trap = true; }
      }
      if (!best || trap) best = group;
      if (trap) break;
    }
    if (best) { for (const c of best) { G.set(c, TYPE.wolf); G.reserve(c); } changed = true; }
    return changed;
  },

  // ── Rule 5: Mimic ───────────────────────────────────────────
  mimic(G) {
    let changed = false;
    const t = G.rng.shuffle(G.tFree());
    for (const i of t) {
      if (G.role[i] === 0) continue;
      const n = G.nbr(i, G.inwardDir(i));
      if (n < 0 || G.reserved[n]) continue;
      const nt = G.typeAt(n);
      if (IS_CREATURE[nt] && !DD.registry.IS_WEAKLING[nt]) continue;
      G.set(i, TYPE.mimic); G.reserve(i, n); changed = true; break;
    }
    const free = [];
    for (let i = 0; i < G.n; i++) if (G.freeW(i)) free.push(i);
    G.rng.shuffle(free);
    for (const m of free) {
      const n = G.nbr(m, G.inwardDir(m));
      if (n < 0 || G.reserved[n] || !IS_MONSTER[G.typeAt(n)] || G.typeAt(n) === TYPE.zombie) continue;
      let touchesCorridor = false;
      for (let d = 0; d < 4; d++) { const j = G.nbr(m, d); if (j >= 0 && G.role[j] !== 0) touchesCorridor = true; }
      if (!touchesCorridor) continue;
      G.set(m, TYPE.mimic); G.reserve(m, n); changed = true; break;
    }
    return changed;
  },

  // ── Rule 6: Mage and Wraiths ────────────────────────────────
  mage(G) {
    const pages = G.rng.shuffle(Array.from({ length: G.topo.pages }, (_, k) => k + G.topo.firstPage));
    for (const p of pages) {
      const cells = G.tFree().filter(i => G.pageOf(i) === p && G.role[i] !== 0);
      if (cells.length < 4) continue;
      G.rng.shuffle(cells);
      const decoys = cells.filter(i => G.role[i] === 2);
      const mageCell = decoys.length ? decoys[0] : cells[0];
      const rest = cells.filter(c => c !== mageCell);
      const nW = Math.min(rest.length, G.rng.range(1, 3));
      G.set(mageCell, TYPE.mage); G.reserve(mageCell);
      for (let x = 0; x < nW; x++) { G.set(rest[x], TYPE.wraith); G.reserve(rest[x]); }
      return true;
    }
    return false;
  },

  // ── Rule 7: Orcs and Dwarves ────────────────────────────────
  orc(G) {
    const path = G.path;
    const order = G.rng.shuffle(Array.from({ length: Math.max(0, path.length - 3) }, (_, k) => k + 1));
    for (const a of order) {
      const len = G.rng.range(1, 3);
      const seg = path.slice(a, a + len);
      if (seg.length < len || seg.some(c => G.reserved[c] || G.onChuckPage(c))) continue;
      let connected = true;
      for (let k = 0; k + 1 < seg.length; k++) if (G.dirBetween(seg[k], seg[k + 1]) < 0) connected = false;
      if (!connected) continue;
      const starts = [];
      for (const c of seg) for (let d = 0; d < 4; d++) { const j = G.nbr(c, d); if (j >= 0 && G.freeW(j)) starts.push(j); }
      if (!starts.length) continue;
      const group = growGroup(G, len + G.rng.range(1, 2), G.rng.pick(starts));
      if (!group) continue;
      const gs = new Set(group);
      void gs;
      for (const c of seg) { G.set(c, TYPE.orc); G.reserve(c); }
      for (const c of group) { G.set(c, TYPE.dwarf); G.reserve(c); }
      return true;
    }
    return false;
  },

  // ── Rule 8: Vampire ─────────────────────────────────────────
  vampire(G) {
    const decoys = G.rng.shuffle(G.tFree().filter(i => G.role[i] === 2));
    const prey = () => TYPE[G.rng.pick(['bandit', 'thief', 'cultist'])];
    for (const d of decoys) {
      const walls = [];
      for (let k = 0; k < 4; k++) { const w = G.nbr(d, k); if (w >= 0 && G.freeW(w)) walls.push(w); }
      if (!walls.length) continue;
      const w = G.rng.pick(walls);
      G.set(w, TYPE.vampire); G.reserve(w);
      G.set(d, prey()); G.reserve(d);
      for (let k = 0; k < 4; k++) {
        const d2 = G.nbr(d, k);
        if (d2 >= 0 && G.role[d2] === 2 && !G.reserved[d2] && G.rng.chance(0.6)) { G.set(d2, prey()); G.reserve(d2); }
      }
      return true;
    }
    return false;
  },

  // ── Rule 9: Giants ──────────────────────────────────────────
  giants(G) {
    const path = G.path;
    const order = G.rng.shuffle(Array.from({ length: Math.max(0, path.length - 2) }, (_, k) => k + 1));
    for (const k of order) {
      const P = path[k];
      if (G.reserved[P] || G.onChuckPage(P)) continue;
      for (const horizontal of G.rng.shuffle([true, false])) {
        const scan = (dir) => {
          const interior = [P];
          let cur = P;
          for (let step = 0; step < 4; step++) {
            cur = G.nbr(cur, dir);
            if (cur < 0) return null;
            if (horizontal && G.spreadOf(cur) !== G.spreadOf(P)) return null;
            if (G.freeW(cur)) return { end: cur, interior };
            if (G.reserved[cur] || G.forbid[cur] || G.role[cur] === 0) return null;
            interior.push(cur);
          }
          return null;
        };
        const A = scan(horizontal ? LEFT : UP), B = scan(horizontal ? RIGHT : DOWN);
        if (!A || !B) continue;
        const interior = Array.from(new Set(A.interior.concat(B.interior)));
        G.set(A.end, TYPE.giant); G.set(B.end, TYPE.giant); G.reserve(A.end, B.end);
        for (const c of interior) {
          if (G.role[c] === 1) { G.set(c, G.basicMonster()); G.reserve(c); }
        }
        // only the intended corridor cells may be crushed (no accidental alignment with other Giants)
        const ev = G.evaluate();
        for (let i = 0; i < G.n; i++) if (ev.inactive[i] === 1 && !interior.includes(i)) return false;
        return true;
      }
    }
    return false;
  },

  // ── Rule 10: Oracle ─────────────────────────────────────────
  // The Oracle stands on a corridor cell. Her ring is made of: the corridor neighbours (turned into disguised monsters),
  // Walls on the orthogonal wall-region neighbours (so no alternative route opens), and diagonal monsters.
  oracle(G) {
    if (!G.rules.has(16)) return false;
    const path = G.path;
    const order = G.rng.shuffle(Array.from({ length: Math.max(0, path.length - 2) }, (_, k) => k + 1));
    for (const k of order) {
      const b = path[k], a = path[k - 1], c = path[k + 1];
      if (G.reserved[b] || G.reserved[a] || G.reserved[c] || G.onChuckPage(b)) continue;
      const ring = [];
      for (let q = 0; q < 8; q++) ring.push(G.nb8[b * 8 + q]);
      if (ring.some(x => x < 0) || !ring.includes(a) || !ring.includes(c)) continue;
      const walls = [], diag = [], tree = [];
      let ok = true;
      for (let q = 0; q < 8 && ok; q++) {
        const x = ring[q];
        const orth = q % 2 === 0;           // nb8 order: up, up-right, right, ... even indexes are orthogonal
        if (x === a || x === c) continue;
        if (G.role[x] !== 0) { tree.push(x); continue; }
        if (!G.freeW(x)) { if (G.typeAt(x) !== TYPE.wall) ok = false; continue; }
        if (orth) { walls.push(x); continue; }
        let treeNb = 0;
        for (let d = 0; d < 4; d++) { const y = G.nbr(x, d); if (y >= 0 && G.role[y] !== 0) treeNb++; }
        (treeNb >= 2 ? walls : diag).push(x);
      }
      if (!ok) continue;
      const monsters = 2 + diag.length + tree.filter(x => !G.reserved[x] && G.role[x] === 2).length;
      if (monsters < 4) continue;
      G.set(b, TYPE.oracle); G.reserve(b);
      for (const x of [a, c]) { G.set(x, G.basicMonster()); G.reserve(x); }
      for (const x of walls) { G.set(x, TYPE.wall); G.reserve(x); }
      for (const x of diag) { G.set(x, G.basicMonster()); G.reserve(x); G.state.allowedSafe.add(x); }
      for (const x of tree) if (!G.reserved[x] && G.role[x] === 2) { G.set(x, G.basicMonster()); G.reserve(x); }
      return true;
    }
    return false;
  },

  // ── Rule 11: Reaper ─────────────────────────────────────────
  reaper(G) {
    const free = [];
    for (let i = 0; i < G.n; i++) if (G.freeW(i)) free.push(i);
    G.rng.shuffle(free);
    for (const r of free.slice(0, 200)) {
      let decoys = 0, bad = false;
      for (let dy = -2; dy <= 2 && !bad; dy++) for (let dx = -2; dx <= 2; dx++) {
        const j = G.topo.offsetIdx(r, dx, dy);
        if (j < 0) continue;
        if (G.role[j] === 1) { bad = true; break; }
        if (G.role[j] === 2) decoys++;
      }
      if (bad || decoys === 0) continue;
      G.set(r, TYPE.reaper); G.reserve(r);
      return true;
    }
    return false;
  },

  // ── Rule 13: Chuck ──────────────────────────────────────────
  chuck(G) {
    if (!G.rules.has(16)) return false;
    const pages = G.rng.shuffle(Array.from({ length: G.topo.pages }, (_, k) => k + G.topo.firstPage));
    for (const p of pages) {
      const cells = G.topo.pageCells(p);
      const t = cells.filter(i => G.role[i] !== 0 && !G.reserved[i] && !G.forbid[i]);
      if (t.length < 4) continue;
      const decoys = t.filter(i => G.role[i] === 2);
      const chuckCell = decoys.length ? G.rng.pick(decoys) : G.rng.pick(t);
      G.set(chuckCell, TYPE.chuck); G.reserve(chuckCell);
      for (const i of cells) {
        if (G.forbid[i]) continue;
        if (G.role[i] === 0) { G.set(i, TYPE.wall); G.reserve(i); }
        else if (i !== chuckCell && !G.reserved[i] && G.rng.chance(0.45)) {
          G.set(i, G.rng.chance(0.7) ? G.basicMonster() : G.deadlyTerrain());
        }
      }
      G.state.chuckPages.add(p);
      return true;
    }
    return false;
  },

  // ── Rule 17: Lava ───────────────────────────────────────────
  lava(G) {
    const decoys = G.rng.shuffle(G.tFree().filter(i => G.role[i] === 2));
    for (const d of decoys) {
      const walls = [];
      for (let k = 0; k < 4; k++) {
        const w = G.nbr(d, k);
        if (w < 0 || !G.freeW(w)) continue;
        let touchesPath = false;
        for (let q = 0; q < 4; q++) { const j = G.nbr(w, q); if (j >= 0 && G.role[j] === 1) touchesPath = true; }
        if (!touchesPath) walls.push(w);
      }
      if (!walls.length) continue;
      const w = G.rng.pick(walls);
      G.set(w, TYPE.lava); G.reserve(w, d);
      return true;
    }
    return false;
  },

  // ── Rule 18: Tunnel ─────────────────────────────────────────
  tunnel(G) {
    const path = G.path, topo = G.topo;
    const idx = G.rng.shuffle(Array.from({ length: Math.max(0, path.length - 5) }, (_, k) => k + 1));
    for (const i of idx) {
      const P = path[i];
      if (G.reserved[P] || G.reserved[path[i + 1]]) continue;
      const leafI = topo.getPhysicalLeaf(G.pageOf(P));
      if (G.state.tunnelLeaves.has(leafI.leaf)) continue;
      for (let j = i + 4; j < path.length - 1; j++) {
        const Q = path[j];
        if (G.reserved[Q]) continue;
        const leafJ = topo.getPhysicalLeaf(G.pageOf(Q));
        if (leafJ.leaf !== leafI.leaf || G.pageOf(P) === G.pageOf(Q)) continue;
        G.set(P, TYPE.tunnel); G.set(Q, TYPE.tunnel); G.reserve(P, Q);
        const cut = path[i + 1];
        G.set(cut, G.rng.chance(0.5) ? G.basicMonster() : G.deadlyTerrain());
        G.role[cut] = 0; G.reserve(cut);
        for (let k = i + 2; k < j; k++) G.role[path[k]] = 2;
        G.path = path.slice(0, i + 1).concat(path.slice(j));
        G.reindex();
        G.state.tunnelLeaves.add(leafI.leaf);
        return true;
      }
    }
    return false;
  },

  // ── Rule 15: Bridge ─────────────────────────────────────────
  bridge(G) {
    const path = G.path;
    const idx = G.rng.shuffle(Array.from({ length: Math.max(0, path.length - 3) }, (_, k) => k + 1));
    for (const k of idx) {
      const a = path[k], b = path[k + 1], c = path[k + 2];
      if (G.reserved[a] || G.reserved[b] || G.reserved[c]) continue;
      const d1 = G.dirBetween(a, b), d2 = G.dirBetween(b, c);
      if (d1 < 0 || d1 !== d2) continue;
      let tree = 0;
      for (let d = 0; d < 4; d++) { const j = G.nbr(b, d); if (j >= 0 && G.role[j] !== 0) tree++; }
      if (tree !== 2) continue;
      G.set(a, TYPE.bridge); G.reserve(a);
      G.set(b, G.rng.chance(0.5) ? G.basicMonster() : G.deadlyTerrain());
      G.role[b] = 0; G.reserve(b);
      G.path = path.slice(0, k + 1).concat(path.slice(k + 2));
      G.reindex();
      return true;
    }
    return false;
  },

  // ── Rule 22: Bow ────────────────────────────────────────────
  bow(G) {
    const path = G.path;
    const order = G.rng.shuffle(Array.from({ length: Math.max(0, path.length - 3) }, (_, k) => k + 1));
    for (const i of order) {
      const P = path[i];
      if (G.reserved[P] || G.onChuckPage(P)) continue;
      for (const d of G.rng.shuffle([0, 1, 2, 3])) {
        let cur = P, clear = true;
        for (let step = 1; step <= 5; step++) {
          cur = G.nbr(cur, d);
          if (cur < 0) { clear = false; break; }
          if (step < 5 && (G.typeAt(cur) === TYPE.wall || G.forbid[cur])) { clear = false; break; }
        }
        if (!clear || G.forbid[cur]) continue;
        const j = G.pathPos[cur];
        if (j < i + 2 || G.reserved[cur] || G.onChuckPage(cur)) continue;
        G.set(P, TYPE.bow); G.reserve(P);
        G.set(cur, G.basicMonster()); G.reserve(cur);
        for (const d2 of [0, 1, 2, 3]) {
          if (d2 === d) continue;
          const t = G.walk(P, d2, 5);
          if (t >= 0 && IS_MONSTER[G.typeAt(t)] && G.pathPos[t] < 0) G.set(t, TYPE.spikes);
        }
        return true;
      }
    }
    return false;
  },

  // ── Rule 23: Sword ──────────────────────────────────────────
  sword(G) {
    const path = G.path;
    const order = G.rng.shuffle(Array.from({ length: Math.max(0, path.length - 3) }, (_, k) => k + 1));
    for (const i of order) {
      if (G.reserved[path[i]] || G.onChuckPage(path[i])) continue;
      const page = G.pageOf(path[i]);
      for (let j = i + 2; j < path.length - 1; j++) {
        if (Math.abs(G.pageOf(path[j]) - page) > 1) break;
        if (G.reserved[path[j]] || G.onChuckPage(path[j])) continue;
        G.set(path[i], TYPE.sword); G.set(path[j], TYPE.dragon); G.reserve(path[i], path[j]);
        return true;
      }
    }
    return false;
  },

  // ── Rule 24: Mask ───────────────────────────────────────────
  mask(G) {
    const path = G.path;
    const order = G.rng.shuffle(Array.from({ length: Math.max(0, path.length - 6) }, (_, k) => k + 1));
    for (const m of order) {
      const len = G.rng.range(2, 3);
      const seg = path.slice(m, m + len + 2);
      if (seg.length < len + 2 || seg.some(c => G.reserved[c] || G.onChuckPage(c))) continue;
      let adj = true;
      for (let k = 0; k + 1 < seg.length; k++) if (G.dirBetween(seg[k], seg[k + 1]) < 0) adj = false;
      if (!adj) continue;
      const type = G.basicMonster();
      G.set(seg[0], TYPE.mask); G.reserve(seg[0]);
      for (let k = 1; k <= len; k++) { G.set(seg[k], type); G.reserve(seg[k]); }
      // no other creature may touch the Mask (it could be entered), and no chain cell may touch an identical creature
      for (let d = 0; d < 4; d++) {
        const w = G.nbr(seg[0], d);
        if (w >= 0 && G.role[w] === 0 && IS_CREATURE[G.typeAt(w)] && !G.reserved[w]) G.set(w, TYPE.spikes);
      }
      for (let k = 0; k <= len; k++) {
        for (let d = 0; d < 4; d++) {
          const w = G.nbr(seg[k], d);
          if (w >= 0 && G.role[w] === 0 && G.typeAt(w) === type && !G.reserved[w]) G.set(w, G.basicMonster(type));
        }
      }
      return true;
    }
    return false;
  },

  // ── Rule 25: Molotov ────────────────────────────────────────
  molotov(G) {
    const path = G.path;
    const order = G.rng.shuffle(Array.from({ length: Math.max(0, path.length - 5) }, (_, k) => k + 1));
    for (const k of order) {
      const seg = path.slice(k, k + 4);
      if (seg.length < 4 || seg.some(c => G.reserved[c] || G.onChuckPage(c))) continue;
      let adj = true;
      for (let q = 0; q + 1 < seg.length; q++) if (G.dirBetween(seg[q], seg[q + 1]) < 0) adj = false;
      if (!adj || G.dirBetween(seg[0], seg[1]) !== G.dirBetween(seg[1], seg[2])) continue;
      const Z = seg[2];
      G.set(seg[0], TYPE.molotov); G.set(Z, TYPE.zombie); G.set(seg[3], G.basicMonster());
      G.reserve(...seg);
      for (let q = 0; q < 8; q++) {
        const j = G.nb8[Z * 8 + q];
        if (j >= 0 && G.role[j] === 0 && (IS_CREATURE[G.typeAt(j)] || DD.registry.IS_ITEM[G.typeAt(j)]) && !G.reserved[j]) { G.set(j, TYPE.spikes); G.reserve(j); }
      }
      G.state.blasts.push(Z);
      return true;
    }
    return false;
  },

  // ── Rule 20: safe items ─────────────────────────────────────
  items(G) {
    let changed = false;
    const decoys = G.tFree().filter(i => G.role[i] === 2);
    G.rng.shuffle(decoys);
    for (const d1 of decoys) {
      if (G.reserved[d1]) continue;
      const d2 = [0, 1, 2, 3].map(k => G.nbr(d1, k)).find(j => j >= 0 && G.role[j] === 2 && !G.reserved[j]);
      if (d2 === undefined) continue;
      G.set(d1, TYPE.thief); G.set(d2, G.rng.chance(0.5) ? TYPE.gold : TYPE.gem); G.reserve(d1, d2);
      changed = true; break;
    }
    for (const e1 of decoys) {
      if (G.reserved[e1]) continue;
      const e2 = [0, 1, 2, 3, 4, 5, 6, 7].map(k => G.nb8[e1 * 8 + k]).find(j => j >= 0 && j !== e1 && G.role[j] === 2 && !G.reserved[j]);
      if (e2 === undefined) continue;
      G.set(e1, TYPE.mage); G.set(e2, TYPE.scroll); G.reserve(e1, e2);
      changed = true; break;
    }
    return changed;
  },

  // ── Rule 21: Torches and Shadows ────────────────────────────
  torch(G) {
    const cand = G.rng.shuffle(G.tFree().filter(i => G.role[i] === 1 && i !== G.path[0] && i !== G.path[G.path.length - 1]));
    for (const s of cand) {
      const lines = [];
      for (const dir of [UP, RIGHT, DOWN, LEFT]) {
        let cur = s;
        for (let step = 0; step < 16; step++) {
          cur = G.nbr(cur, dir);
          if (cur < 0) break;
          if ((dir === LEFT || dir === RIGHT) && G.spreadOf(cur) !== G.spreadOf(s)) break;
          if (G.typeAt(cur) === TYPE.wall || G.forbid[cur]) break;
          if (G.role[cur] !== 0 && !G.reserved[cur]) lines.push(cur);
        }
      }
      if (!lines.length) continue;
      const t = G.rng.pick(lines);
      G.set(s, TYPE.shadow); G.set(t, TYPE.torch); G.reserve(s, t);
      // one unlit decoy Shadow as a trap, if there is a decoy outside every Torch line
      const ev = G.evaluate();
      const decoys = G.rng.shuffle(G.tFree().filter(i => G.role[i] === 2 && !(ev.flags[i] & FLAG.LIT)));
      if (decoys.length) { G.set(decoys[0], TYPE.shadow); G.reserve(decoys[0]); }
      return true;
    }
    return false;
  },

  // ── Local rule: Medusa and Mirror ───────────────────────────
  medusa(G) {
    const spreads = G.rng.shuffle(G.spreads().filter(s => G.topo.spreadPages(s).length > 0));
    for (const s of spreads) {
      const inSpread = [];
      for (let i = 0; i < G.n; i++) if (G.spreadOf(i) === s) inSpread.push(i);
      if (G.rng.chance(0.5)) {
        // Mirror variant: a corridor cell is a Medusa, mirrored into stone
        const pathCells = inSpread.filter(i => G.role[i] === 1 && !G.reserved[i]);
        G.rng.shuffle(pathCells);
        for (const x of pathCells) {
          const lineCells = [];
          for (const dir of [UP, RIGHT, DOWN, LEFT]) {
            let cur = x;
            for (let step = 0; step < 16; step++) {
              cur = G.nbr(cur, dir);
              if (cur < 0) break;
              if ((dir === LEFT || dir === RIGHT) && G.spreadOf(cur) !== s) break;
              if (G.typeAt(cur) === TYPE.wall || G.forbid[cur]) break;
              if (G.role[cur] !== 0 && !G.reserved[cur]) lineCells.push(cur);
            }
          }
          if (!lineCells.length) continue;
          const q = G.rng.pick(lineCells);
          G.set(x, TYPE.medusa); G.set(q, TYPE.mirror); G.reserve(x, q);
          if (!G.book.local.medusaSpreads.includes(s)) G.book.local.medusaSpreads.push(s);
          return true;
        }
      } else {
        // Trap variant: an ordinary Medusa whose gaze petrifies a decoy corridor creature
        const free = inSpread.filter(i => G.freeW(i));
        G.rng.shuffle(free);
        for (const m of free) {
          const hit = [];
          for (const dir of [UP, RIGHT, DOWN, LEFT]) {
            let cur = m;
            for (let step = 0; step < 16; step++) {
              cur = G.nbr(cur, dir);
              if (cur < 0) break;
              if ((dir === LEFT || dir === RIGHT) && G.spreadOf(cur) !== s) break;
              if (G.typeAt(cur) === TYPE.wall || G.forbid[cur]) break;
              if (G.role[cur] !== 0) hit.push(cur);
            }
          }
          const decoys = hit.filter(c => G.role[c] === 2 && !G.reserved[c]);
          if (!decoys.length) continue;
          const pathCreature = hit.some(c => G.role[c] === 1 && IS_CREATURE[G.typeAt(c)]);
          for (const c of hit) if (G.role[c] === 1 && IS_CREATURE[G.typeAt(c)]) { if (G.reserved[c]) { return false; } G.set(c, TYPE.rubble); }
          void pathCreature;
          G.set(decoys[0], TYPE.goblin); G.reserve(decoys[0]);
          G.set(m, TYPE.medusa); G.reserve(m);
          if (!G.book.local.medusaSpreads.includes(s)) G.book.local.medusaSpreads.push(s);
          return true;
        }
      }
    }
    return false;
  },

  // ── Local rule: Boss ────────────────────────────────────────
  boss(G) {
    const path = G.path;
    const wanted = G.p.bossPage;
    const order = [];
    for (let k = 4; k < path.length - 1; k++) if (!wanted || G.pageOf(path[k]) === wanted) order.push(k);
    G.rng.shuffle(order);
    for (const kb of order) {
      if (G.reserved[path[kb]] || G.onChuckPage(path[kb])) continue;
      const pool = [];
      for (let k = 1; k < kb; k++) if (!G.reserved[path[k]]) pool.push(k);
      if (pool.length < 3) continue;
      G.rng.shuffle(pool);
      G.set(path[kb], TYPE.boss); G.reserve(path[kb]);
      ['bazooka', 'tweezers', 'excalibur'].forEach((w, x) => { G.set(path[pool[x]], TYPE[w]); G.reserve(path[pool[x]]); });
      G.book.local.bossPage = G.pageOf(path[kb]);
      return true;
    }
    return false;
  },
};

module.exports = gadgets;
