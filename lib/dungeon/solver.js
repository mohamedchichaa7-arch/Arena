/*
 * Dead End Codex — exhaustive solver (server side only; never shipped to the browser).
 *
 * The solver enumerates legal paths with the SAME PathSession the players use, so it understands physical
 * adjacency, Bridge hops, Tunnels, Mask chains, Sword/Dragon, Bow/Molotov activation and Boss requirements.
 * It stops as soon as `limit` solutions have been found (2 is enough to prove non-uniqueness).
 */
'use strict';
const DD = require('../../public/dungeon/engine');
const { PathSession, Evaluator, ST } = DD;
const { TYPE, IS_CREATURE } = DD.registry;

/**
 * Optimistic passability used only for pruning: a cell is passable if it can be safe (or traversable by a special
 * move) under SOME combination of pickups. Returns null when a sound bound is not cheap (several Molotovs, whose
 * effects depend on pickup order, or many pickups) — the caller then searches without pruning.
 */
function buildOptimistic(book, rules, evaluator) {
  const n = book.n;
  const bows = [], molotovs = [], dragons = [];
  let hasMask = false, hasSword = false, hasBoss = false;
  for (let i = 0; i < n; i++) {
    const t = book.types[i];
    if (t === TYPE.bow && rules.has(22)) bows.push(i);
    else if (t === TYPE.molotov && rules.has(25)) molotovs.push(i);
    else if (t === TYPE.mask && rules.has(24)) hasMask = true;
    else if (t === TYPE.sword && rules.has(23)) hasSword = true;
    else if (t === TYPE.boss && rules.has('L2')) hasBoss = true;
    if (t === TYPE.dragon || t === TYPE.mimic) dragons.push(i);
  }
  const items = bows.concat(molotovs);
  if (molotovs.length > 1 || items.length > 4) return null;
  const weapons = hasBoss ? ['bazooka', 'tweezers', 'excalibur'] : [];
  const killVariants = hasSword && dragons.length ? [[], dragons] : [[]];
  const passable = new Uint8Array(n);
  const structuralAlways = new Uint8Array(n).fill(1);
  for (let mask = 0; mask < (1 << items.length); mask++) {
    for (const kills of killVariants) {
      const act = { bows: [], molotovs: [], swordKills: kills, weapons };
      items.forEach((c, k) => { if (mask & (1 << k)) (bows.includes(c) ? act.bows : act.molotovs).push(c); });
      const ev = evaluator.at(act);
      for (let i = 0; i < n; i++) {
        if (ev.state[i] === ST.SAFE) passable[i] = 1;
        if (hasMask && ev.isDeadlyCreature(i)) passable[i] = 1;
        if (hasSword && ev.eff[i] === TYPE.dragon && !ev.isStructural(i)) passable[i] = 1;
        if (!ev.isStructural(i)) structuralAlways[i] = 0;
      }
    }
  }
  return { passable, structuralAlways, hasBridge: rules.has(15), tunnels: rules.has(18) ? book.tunnelLinks().links : new Map() };
}

function reachable(opt, book, from, exit, visited) {
  const nb4 = book.topo.nb4;
  const seen = new Uint8Array(book.n);
  const stack = [from];
  seen[from] = 1;
  while (stack.length) {
    const c = stack.pop();
    if (c === exit) return true;
    for (let d = 0; d < 4; d++) {
      const j = nb4[c * 4 + d];
      if (j >= 0 && !seen[j] && !visited[j] && opt.passable[j]) { seen[j] = 1; stack.push(j); }
      if (opt.hasBridge && book.types[c] === TYPE.bridge && j >= 0 && !opt.structuralAlways[j]) {
        const l = nb4[j * 4 + d];
        if (l >= 0 && !seen[l] && !visited[l] && opt.passable[l]) { seen[l] = 1; stack.push(l); }
      }
    }
    const p = opt.tunnels.get(c);
    if (p !== undefined && !seen[p] && !visited[p] && opt.passable[p]) { seen[p] = 1; stack.push(p); }
  }
  return false;
}

/**
 * @param {{book:Book, rules:Set|Array, entrance:number, exit:number}} puzzle
 * @param {{limit?:number, maxNodes?:number, reverse?:boolean, prune?:boolean}} opts
 * @returns {{count:number, solutions:number[][], nodes:number, aborted:boolean}}
 */
function solve(puzzle, opts) {
  opts = opts || {};
  const limit = opts.limit || 2;
  const maxNodes = opts.maxNodes || 1500000;
  const rules = puzzle.rules instanceof Set ? puzzle.rules : new Set(puzzle.rules);
  const evaluator = new Evaluator(puzzle.book, { rules });
  const session = new PathSession(puzzle.book, { entrance: puzzle.entrance, exit: puzzle.exit, evaluator });
  if (!session.entranceSafe) return { count: 0, solutions: [], nodes: 0, aborted: false };
  const opt = opts.prune !== false ? buildOptimistic(puzzle.book, rules, evaluator) : null;
  const prune = !!opt;
  const solutions = [];
  let nodes = 0, aborted = false;

  (function dfs() {
    if (aborted || solutions.length >= limit) return;
    if (++nodes > maxNodes) { aborted = true; return; }
    if (session.complete) { solutions.push(session.cells.slice()); return; }
    let moves = session.legalMoves();
    if (opts.reverse) moves = moves.reverse();
    const branching = moves.length > 1;
    for (const m of moves) {
      session.applyMove(m);
      if (!prune || !branching || reachable(opt, puzzle.book, m.to, puzzle.exit, session.visited)) dfs();
      session.undo(1);
      if (aborted || solutions.length >= limit) return;
    }
  })();
  return { count: solutions.length, solutions, nodes, aborted };
}

/**
 * Two independent runs (forward + pruned, reverse + unpruned). Both must agree that exactly one solution exists.
 */
function verifyUnique(puzzle, opts) {
  opts = opts || {};
  const a = solve(puzzle, { limit: 2, prune: true, maxNodes: opts.maxNodes });
  if (a.aborted) return { unique: false, reason: 'search budget exhausted', a };
  if (a.count !== 1) return { unique: false, reason: a.count === 0 ? 'no solution' : 'multiple solutions', a };
  const b = solve(puzzle, { limit: 2, prune: false, reverse: true, maxNodes: (opts.maxNodes || 1500000) * 2 });
  if (b.aborted) return { unique: false, reason: 'independent run exhausted its budget', a, b };
  if (b.count !== 1 || b.solutions[0].join() !== a.solutions[0].join()) return { unique: false, reason: 'solver runs disagree', a, b };
  return { unique: true, solution: a.solutions[0], a, b };
}

/** Length of the longest common prefix of an explorer path and the solution. */
function commonPrefix(path, solution) {
  let k = 0;
  while (k < path.length && k < solution.length && path[k] === solution[k]) k++;
  return k;
}

module.exports = { solve, verifyUnique, commonPrefix };
