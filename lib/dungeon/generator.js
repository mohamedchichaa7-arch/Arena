'use strict';
/**
 * Dead End Codex — procedural dungeon generator (server side).
 *
 * Pipeline (per attempt; every attempt is deterministic from `${seed}#${attempt}`):
 *   1  plan the Titan band (rule 12) so the corridor can avoid it
 *   2  grow an INDUCED TREE of safe cells over the whole book (physical adjacency from the topology service).
 *      Induced = no two corridor cells touch except parent/child, so before any rule gadget the corridor graph has
 *      exactly one simple path between any two cells.
 *   3  entrance/exit = the two ends of the tree's diameter; the solution is the tree path between them
 *   4  fill: corridor cells get safe content, everything else deadly content
 *   5  gadgets: one or more per enabled rule, each verified (solution path still replays; the rule really matters)
 *   6  Numbers (rule 19), decoration, then repair loop: solver finds a second solution -> seal it
 *   7  independent uniqueness verification (two solver runs), per-rule relevance, difficulty scoring
 * A puzzle is only published if solutionCount === 1 and every enabled rule is relevant.
 */
const DD = require('../../public/dungeon/engine');
const { makeRng, hashString } = require('./rng');
const { verifyUnique } = require('./solver');
const gadgets = require('./gadgets');
const { TYPE, TYPE_LIST, IS_CREATURE } = DD.registry;
const { FLAG, ST } = DD;

const PRESETS = {
  tutorial: { rules: [1, 2, 14, 15], pages: 2, rows: 8, density: 0.4 },
  easy: { rules: [1, 2, 3, 14, 15, 16, 20], pages: 2, rows: 10, density: 0.4 },
  normal: { rules: [1, 2, 3, 4, 5, 6, 7, 8, 9, 14, 15, 16, 17, 18, 19, 20, 21], pages: 4, rows: 12, density: 0.38 },
  hard: { rules: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25], pages: 6, rows: 14, density: 0.36 },
  expert: { rules: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 'L1', 'L2'], pages: 8, rows: 16, density: 0.34 },
};
const SIZES = { 2: 'tiny', 4: 'small', 8: 'medium', 16: 'large', 24: 'extended', 90: 'campaign' };
// Rules a gadget physically needs in order to be buildable.
const REQUIRES = { 10: [16], 13: [16], 9: [], 'L1': [16] };

// Rules whose effect only exists once the path has collected something.
const ACTIVATION_PART = { 22: 'bows', 25: 'molotovs', 23: 'swordKills', L2: 'weapons' };
const STATS = {};

const SEQUENCE = [
  ['chuck', 13], ['tunnel', 18], ['bridge', 15], ['oracle', 10], ['boss', 'L2'], ['bow', 22], ['sword', 23], ['mask', 24], ['molotov', 25],
  ['giants', 9], ['orc', 7], ['wolves', 4], ['mimic', 5], ['rats', 3], ['mage', 6], ['vampire', 8],
  ['reaper', 11], ['lava', 17], ['items', 20], ['torch', 21], ['medusa', 'L1'],
];
const PRESENCE_TYPES = {
  2: ['goblin', 'imp', 'bandit', 'thief', 'cultist', 'kobold'],
  15: ['rubble', 'moss', 'planks', 'bridge'],
};

function normalizeParams(raw) {
  const p = Object.assign({}, raw || {});
  p.difficulty = PRESETS[p.difficulty] ? p.difficulty : 'normal';
  const preset = PRESETS[p.difficulty];
  p.pages = Math.max(1, Math.min(90, (p.pages | 0) || preset.pages));
  p.rows = Math.max(6, Math.min(30, (p.rows | 0) || preset.rows));
  const ruleList = Array.isArray(p.rules) && p.rules.length ? p.rules.map(r => (/^\d+$/.test(String(r)) ? Number(r) : String(r))) : preset.rules.slice();
  const rules = new Set([1, 2, 14, 15].concat(ruleList));
  for (const r of Array.from(rules)) for (const d of (REQUIRES[r] || [])) rules.add(d);
  if (p.medusa) rules.add('L1');
  if (p.boss) rules.add('L2');
  for (const r of Array.from(rules)) if (!DD.RULE_BY_ID[r]) rules.delete(r);
  p.ruleSet = rules;
  p.rules = DD.ALL_RULE_IDS.filter(r => rules.has(r));
  p.density = p.density || preset.density;
  p.seed = String(p.seed == null ? 'seed' : p.seed);
  p.maxAttempts = p.maxAttempts || 30;
  p.timeoutMs = p.timeoutMs || 20000;
  p.bossPage = p.bossPage && p.bossPage <= p.pages ? p.bossPage : null;
  p.noBridge = !!p.noBridge;
  return p;
}

class Gen {
  constructor(params, rng) {
    this.p = params;
    this.rng = rng;
    this.rules = params.ruleSet;
    this.book = new DD.Book({ pages: params.pages, rows: params.rows, cols: 8, firstPage: 1, local: { medusaSpreads: [], bossPage: null } });
    this.topo = this.book.topo;
    this.n = this.book.n;
    this.nb4 = this.topo.nb4;
    this.nb8 = this.topo.nb8;
    this.role = new Uint8Array(this.n);        // 0 wall region, 1 solution path, 2 decoy corridor
    this.reserved = new Uint8Array(this.n);
    this.forbid = new Uint8Array(this.n);      // Titan band
    this.path = [];
    this.pathPos = new Int32Array(this.n).fill(-1);
    this.state = { tunnelLeaves: new Set(), chuckPages: new Set(), blasts: [], noNumber: new Set(), allowedSafe: new Set() };
    this.numbers = { good: new Set(), trap: new Set() };
    this.titan = -1;
    this.log = [];
  }

  // ── small helpers used by gadgets ──
  set(i, type, val) { this.book.set(i, type, val || 0); }
  typeAt(i) { return this.book.types[i]; }
  reserve(...cells) { for (const c of cells) if (c >= 0) this.reserved[c] = 1; }
  pageOf(i) { return this.topo.pageOfIdx(i); }
  spreadOf(i) { return this.topo.spreadIndexOfIdx(i); }
  spreads() { const out = []; for (let s = this.topo.firstSpread(); s <= this.topo.lastSpread(); s++) out.push(s); return out; }
  nbr(i, d) { return this.nb4[i * 4 + d]; }
  walk(i, d, steps) { return this.topo.walk(i, d, steps); }
  dirBetween(a, b) { for (let d = 0; d < 4; d++) if (this.nb4[a * 4 + d] === b) return d; return -1; }
  isT(i) { return this.role[i] !== 0; }
  freeW(i) { return i >= 0 && this.role[i] === 0 && !this.reserved[i] && !this.forbid[i] && !this.state.chuckPages.has(this.pageOf(i)); }
  tFree() { const out = []; for (let i = 0; i < this.n; i++) if (this.role[i] !== 0 && !this.reserved[i]) out.push(i); return out; }
  inwardDir(i) { return this.topo.getPageSide(this.pageOf(i)) === 'left' ? 1 : 3; }
  reindex() { this.pathPos.fill(-1); this.path.forEach((c, k) => { this.pathPos[c] = k; }); }
  basicMonster(exclude) {
    const list = ['skeleton', 'mummy', 'witch', 'ogre', 'troll', 'demon', 'cyclops', 'minotaur', 'spider', 'snake'];
    let t; do { t = TYPE[this.rng.pick(list)]; } while (exclude !== undefined && t === exclude && list.length > 1);
    return t;
  }
  deadlyTerrain() { return TYPE[this.rng.pick(['spikes', 'swamp', 'pit'])]; }
  safeFiller(onPath) {
    const r = this.rng;
    if (this.rules.has(2) && r.chance(0.22)) return TYPE[r.pick(onPath ? ['goblin', 'imp', 'kobold'] : ['goblin', 'imp', 'kobold'])];
    return TYPE[r.pick(['rubble', 'rubble', 'moss', 'planks'])];
  }
  deadlyFill() {
    const r = this.rng;
    const x = r.next();
    if (this.rules.has(16) && x < 0.14) return TYPE.wall;
    if (x < 0.42) return this.deadlyTerrain();
    let t = this.basicMonster();
    if (r.chance(0.12) && !this.rules.has(25)) t = TYPE.zombie;
    return t;
  }

  snapshot() {
    return {
      types: this.book.types.slice(), vals: this.book.vals.slice(), role: this.role.slice(), reserved: this.reserved.slice(),
      path: this.path.slice(), local: JSON.parse(JSON.stringify(this.book.local)),
      numbers: { good: new Set(this.numbers.good), trap: new Set(this.numbers.trap) },
      state: { tunnelLeaves: new Set(this.state.tunnelLeaves), chuckPages: new Set(this.state.chuckPages), blasts: this.state.blasts.slice(), noNumber: new Set(this.state.noNumber), allowedSafe: new Set(this.state.allowedSafe) },
    };
  }
  restore(s) {
    this.book.types.set(s.types); this.book.vals.set(s.vals); this.role.set(s.role); this.reserved.set(s.reserved);
    this.path = s.path.slice(); this.book.local = JSON.parse(JSON.stringify(s.local)); this.state = s.state; this.numbers = s.numbers; this.reindex();
  }

  evaluate(rules, activation) { return DD.evaluate(this.book, { rules: rules || this.rules, activation }); }
  onChuckPage(i) { return this.state.chuckPages.has(this.pageOf(i)); }
  /**
   * Global invariant: every cell of the wall region must stay unsafe — before and after the solution's pickups —
   * unless a gadget registered it as an intended safe stub. This keeps accidental shortcuts out of the dungeon.
   */
  invariantOK(session) {
    const s = session || this.validate();
    if (!s) return false;
    for (const act of [undefined, s.act]) {
      const ev = this.evaluate(undefined, act);
      for (let i = 0; i < this.n; i++) {
        if (this.role[i] === 0 && ev.state[i] === ST.SAFE && !this.state.allowedSafe.has(i)) return false;
      }
    }
    return true;
  }
  /** Replays the intended solution. Returns the session when valid+complete, otherwise null. */
  validate(rules) {
    const s = new DD.PathSession(this.book, { entrance: this.path[0], exit: this.path[this.path.length - 1], rules: rules || this.rules });
    const r = s.replay(this.path);
    return r.ok && s.complete ? s : null;
  }
  /** Does removing `rule` change any cell state (under the activation the solution collects) or break the solution? */
  ruleMatters(rule) {
    const s = this.validate();
    if (!s) return false;
    const without = new Set(this.rules); without.delete(rule);
    const e1 = DD.evaluate(this.book, { rules: this.rules, activation: s.act });
    const e2 = DD.evaluate(this.book, { rules: without, activation: s.act });
    for (let i = 0; i < this.n; i++) if (e1.state[i] !== e2.state[i]) return true;
    const part = ACTIVATION_PART[rule];
    if (part && s.act[part] && s.act[part].length) {
      const a2 = Object.assign({}, s.act, { [part]: [] });
      const e3 = DD.evaluate(this.book, { rules: this.rules, activation: a2 });
      for (let i = 0; i < this.n; i++) if (e1.state[i] !== e3.state[i]) return true;
    }
    return !this.validate(without);
  }

  // ── Stage 1: Titan ──
  planTitan() {
    const topo = this.topo;
    if (topo.rows < 9) return false;
    const spreads = this.spreads();
    const s = this.rng.pick(spreads);
    const row = this.rng.range(4, topo.rows - 3);
    const cells = [];
    for (let ss = s - 1; ss <= s + 1; ss++) for (const page of topo.spreadPages(ss)) for (let r = row - 1; r <= row + 1; r++) for (let c = 1; c <= topo.cols; c++) cells.push(topo.idx({ page, row: r, column: c }));
    for (const c of cells) this.forbid[c] = 1;
    const pagesOfS = topo.spreadPages(s);
    this.titan = topo.idx({ page: this.rng.pick(pagesOfS), row, column: this.rng.range(2, topo.cols - 1) });
    this.band = cells;
    return true;
  }

  // ── Stage 2/3: corridor tree ──
  growTree() {
    const { n, nb4, rng } = this;
    const allowed = [];
    for (let i = 0; i < n; i++) if (!this.forbid[i]) allowed.push(i);
    if (allowed.length < 20) return false;
    const target = Math.floor(allowed.length * this.p.density);
    const inTree = new Uint8Array(n), treeNb = new Uint8Array(n);
    const start = rng.pick(allowed);
    const add = (c) => { inTree[c] = 1; for (let d = 0; d < 4; d++) { const j = nb4[c * 4 + d]; if (j >= 0) treeNb[j]++; } };
    add(start);
    const frontier = [start];
    let size = 1;
    while (size < target && frontier.length) {
      const fi = rng.chance(0.75) ? frontier.length - 1 : rng.int(frontier.length);
      const f = frontier[fi];
      const cand = [];
      for (let d = 0; d < 4; d++) {
        const c = nb4[f * 4 + d];
        if (c >= 0 && !inTree[c] && !this.forbid[c] && treeNb[c] === 1) cand.push(c);
      }
      if (!cand.length) { frontier[fi] = frontier[frontier.length - 1]; frontier.pop(); continue; }
      const c = rng.pick(cand);
      add(c); frontier.push(c); size++;
    }
    // diameter endpoints
    const bfs = (from) => {
      const dist = new Int32Array(n).fill(-1), prev = new Int32Array(n).fill(-1);
      const q = [from]; dist[from] = 0;
      let last = from;
      for (let h = 0; h < q.length; h++) {
        const c = q[h]; last = c;
        for (let d = 0; d < 4; d++) { const j = nb4[c * 4 + d]; if (j >= 0 && inTree[j] && dist[j] < 0) { dist[j] = dist[c] + 1; prev[j] = c; q.push(j); } }
      }
      return { last, prev, dist };
    };
    const a = bfs(start).last;
    const b = bfs(a);
    const exit = b.last;
    const path = [];
    for (let c = exit; c >= 0; c = b.prev[c]) path.push(c);
    path.reverse();   // from a to exit
    if (path.length < Math.max(10, Math.floor(Math.sqrt(allowed.length) * 1.2))) return false;
    this.path = path;
    this.role.fill(0);
    for (let i = 0; i < n; i++) if (inTree[i]) this.role[i] = 2;
    for (const c of path) this.role[c] = 1;
    this.reindex();
    this.reserve(path[0], path[path.length - 1]);
    return true;
  }

  // ── Stage 4: fill ──
  baseFill() {
    for (let i = 0; i < this.n; i++) {
      if (this.role[i] === 0) this.set(i, this.deadlyFill());
      else this.set(i, this.safeFiller(this.role[i] === 1));
    }
    if (this.titan >= 0) {
      for (const c of this.band) {
        const t = this.rng.pick(['rubble', 'moss', 'planks', 'gold', 'goblin', 'rubble']);
        this.set(c, this.rules.has(2) || t !== 'goblin' ? TYPE[t] : TYPE.rubble);
      }
      this.set(this.titan, TYPE.titan);
      this.reserve(...this.band);
    }
    // never let a Mage/Thief/Vampire style cell appear from the default fill; entrance and exit stay plain
    this.set(this.path[0], TYPE.rubble); this.set(this.path[this.path.length - 1], TYPE.rubble);
  }

  // ── Stage 6: Numbers & decoration ──
  chebyshev(a, b) {
    const ca = this.topo.cell(a), cb = this.topo.cell(b);
    const xa = (ca.page - 1) * this.topo.cols + ca.column, xb = (cb.page - 1) * this.topo.cols + cb.column;
    return Math.max(Math.abs(xa - xb), Math.abs(ca.row - cb.row));
  }
  creatureCount(i) { let c = 0; for (let k = 0; k < 8; k++) { const j = this.nb8[i * 8 + k]; if (j >= 0 && IS_CREATURE[this.typeAt(j)]) c++; } return c; }
  /** Re-derives every Number: good ones match their neighbourhood, trap ones are always off by one. */
  fixNumbers() {
    for (const i of this.numbers.good) this.set(i, TYPE.number, this.creatureCount(i));
    for (const i of this.numbers.trap) { const c = this.creatureCount(i); this.set(i, TYPE.number, c < 8 ? c + 1 : c - 1); }
  }
  placeNumbers() {
    if (!this.rules.has(19)) return;
    const rng = this.rng;
    const blastNear = (i) => { for (const z of this.state.blasts) { if (this.chebyshev(i, z) <= 3) return true; } return false; };
    const cand = this.tFree().filter(i => !blastNear(i));
    rng.shuffle(cand);
    const want = Math.max(3, Math.floor(cand.length * 0.12));
    const decoys = cand.filter(i => this.role[i] === 2);
    const walls = [];
    for (let i = 0; i < this.n; i++) if (this.freeW(i) && !blastNear(i)) walls.push(i);
    rng.shuffle(walls);
    // trap Numbers: off by one, on corridor decoys or wall cells; keep only those that visibly matter
    const trapCells = [];
    for (const i of decoys.concat(walls)) {
      if (trapCells.length >= Math.max(1, Math.ceil(want / 3))) break;
      const keep = { t: this.typeAt(i), v: this.book.vals[i] };
      this.numbers.trap.add(i); this.set(i, TYPE.number, 0); this.reserve(i); this.fixNumbers();
      if (this.validate() && this.ruleMatters(19)) trapCells.push(i);
      else { this.numbers.trap.delete(i); this.reserved[i] = 0; this.set(i, keep.t, keep.v); this.fixNumbers(); }
    }
    const chosen = new Set(trapCells);
    const goodCells = [];
    for (const i of cand) { if (goodCells.length >= want) break; if (!chosen.has(i) && this.role[i] !== 0) goodCells.push(i); }
    for (const i of goodCells) { this.numbers.good.add(i); this.set(i, TYPE.number, 0); this.reserve(i); }
    this.fixNumbers();
  }
  decorate() {
    const rng = this.rng;
    for (const i of this.tFree()) {
      if (this.typeAt(i) !== TYPE.rubble && this.typeAt(i) !== TYPE.moss && this.typeAt(i) !== TYPE.planks) continue;
      if (this.rules.has(20) && rng.chance(0.07)) {
        let ok = true;
        for (let d = 0; d < 4; d++) { const j = this.nb4[i * 4 + d]; if (j >= 0 && this.typeAt(j) === TYPE.thief) ok = false; }
        for (let k = 0; k < 8; k++) { const j = this.nb8[i * 8 + k]; if (j >= 0 && this.typeAt(j) === TYPE.mage) ok = false; }
        if (ok) this.set(i, TYPE[rng.pick(['gold', 'gem', 'scroll'])]);
      }
    }
  }
}

function tryPlace(G, name, rule, needMatter) {
  const st = STATS[name] || (STATS[name] = { noSite: 0, invalid: 0, leak: 0, irrelevant: 0, ok: 0 });
  for (let t = 0; t < 40; t++) {
    const snap = G.snapshot();
    let r = false;
    try { r = gadgets[name](G); } catch (e) { r = false; G.log.push(name + ' threw ' + e.message); }
    let ok = false;
    if (!r) st.noSite++;
    else {
      G.fixNumbers();
      const s = G.validate();
      if (!s) st.invalid++;
      else if (!G.invariantOK(s)) st.leak++;
      else if (needMatter && !G.ruleMatters(rule)) st.irrelevant++;
      else { ok = true; st.ok++; }
    }
    if (ok) return true;
    G.restore(snap);
  }
  return false;
}
const GADGET_OF = new Map(SEQUENCE.map(([name, rule]) => [rule, name]));

function buildAttempt(params, rng) {
  const G = new Gen(params, rng);
  const rules = G.rules;
  if (rules.has(12) && !G.planTitan()) return { ok: false, reason: 'book too short for a Titan band' };
  if (!G.growTree()) return { ok: false, reason: 'corridor too short' };
  G.baseFill();
  if (!G.validate()) return { ok: false, reason: 'base corridor invalid' };

  for (const [name, rule] of SEQUENCE) {
    if (!rules.has(rule)) continue;
    if (name === 'bridge' && params.noBridge) continue;
    const reps = name === 'wolves' || name === 'giants' || name === 'orc' || name === 'mimic' || name === 'lava' || name === 'reaper' ? 1 + (params.pages >= 4 ? 1 : 0) : 1;
    for (let rep = 0; rep < reps; rep++) {
      const ok = tryPlace(G, name, rule, rep === 0);
      if (!ok && rep === 0) return { ok: false, reason: 'gadget ' + name + ' could not be placed' };
    }
  }
  if (rules.has(12) && !G.ruleMatters(12)) return { ok: false, reason: 'Titan band irrelevant' };
  G.placeNumbers();
  G.decorate();
  if (!G.validate()) return { ok: false, reason: 'solution invalid after decoration' };
  if (!G.invariantOK()) return { ok: false, reason: 'decoration opened a shortcut' };

  // Uniqueness with repair: when a second solution exists, seal one of its cells.
  let uni = null;
  for (let round = 0; round < 12; round++) {
    uni = verifyUnique({ book: G.book, rules, entrance: G.path[0], exit: G.path[G.path.length - 1] });
    if (uni.unique) break;
    if (!uni.a || uni.a.aborted || uni.a.count < 2) break;
    const alt = uni.a.solutions.find(s => s.join() !== G.path.join());
    if (!alt) break;
    const sealable = alt.filter(c => G.pathPos[c] < 0 && !G.reserved[c] && G.role[c] !== 1);
    if (!sealable.length) break;
    const snap = G.snapshot();
    const c = rng.pick(sealable);
    G.set(c, G.rules.has(14) && rng.chance(0.5) ? G.deadlyTerrain() : G.basicMonster());
    G.role[c] = 0; G.reserve(c);
    if (!G.validate()) { G.restore(snap); G.reserve(c); }
  }
  if (!uni || !uni.unique) {
    if (uni && uni.a && uni.a.count >= 2) {
      const alt = uni.a.solutions.find(s => s.join() !== G.path.join()) || [];
      const diff = alt.filter(c => G.pathPos[c] < 0);
      const h = STATS.__multi || (STATS.__multi = {});
      for (const c of diff.slice(0, 3)) { const key = TYPE_LIST[G.typeAt(c)].id + (G.reserved[c] ? ':R' : '') + (G.role[c] === 2 ? ':decoy' : G.role[c] === 0 ? ':W' : ''); h[key] = (h[key] || 0) + 1; }
    }
    return { ok: false, reason: 'uniqueness: ' + (uni ? uni.reason : 'unverified') };
  }
  const solutionCells = uni.solution;
  if (solutionCells.join() !== G.path.join()) return { ok: false, reason: 'solver solution differs from construction' };

  // Rule relevance (later gadgets can mask an earlier one, so irrelevant rules get another chance)
  let session = G.validate();
  let irrelevant = [];
  const checkRelevance = () => {
    irrelevant = [];
    for (const r of G.p.rules) {
      if (!rules.has(r)) continue;
      if (PRESENCE_TYPES[r]) {
        const types = PRESENCE_TYPES[r].map(id => TYPE[id]);
        let found = false;
        for (let i = 0; i < G.n && !found; i++) if (types.includes(G.typeAt(i))) found = true;
        if (!found) irrelevant.push(r);
        continue;
      }
      if (!G.ruleMatters(r)) irrelevant.push(r);
    }
  };
  checkRelevance();
  for (const r of irrelevant.slice()) {
    const name = GADGET_OF.get(r);
    if (!name || name === 'boss' || (name === 'bridge' && params.noBridge)) continue;
    if (tryPlace(G, name, r, true)) { /* numbers are refreshed inside tryPlace */ }
  }
  if (irrelevant.length) {
    session = G.validate();
    checkRelevance();
  }
  if (irrelevant.length) { const h = STATS.__irr || (STATS.__irr = {}); for (const r of irrelevant) h[r] = (h[r] || 0) + 1; return { ok: false, reason: 'rules without effect: ' + irrelevant.join(',') }; }
  if (!G.validate() || !G.invariantOK()) return { ok: false, reason: 'relevance repair broke the dungeon' };
  // a repaired dungeon must be re-verified for uniqueness
  const again = verifyUnique({ book: G.book, rules, entrance: G.path[0], exit: G.path[G.path.length - 1] });
  if (!again.unique) return { ok: false, reason: 'uniqueness after relevance repair: ' + again.reason };

  const id = params.seed + '|' + params.pages + 'x' + params.rows + '|' + params.difficulty + '|' + params.rules.join(',');
  return {
    ok: true,
    puzzle: {
      id: hashString(id).toString(36) + '-' + hashString(params.seed + '#').toString(36),
      seed: params.seed,
      params: { pages: params.pages, rows: params.rows, difficulty: params.difficulty },
      book: G.book,
      rules: params.rules,
      entrance: G.path[0],
      exit: G.path[G.path.length - 1],
      solution: G.path.slice(),
      activation: session ? session.act : null,
      meta: difficultyMetrics(G),
    },
  };
}

/** Difficulty by deduction complexity, not by grid size. */
function difficultyMetrics(G) {
  const ev = DD.evaluate(G.book, { rules: G.rules, activation: (G.validate() || { act: {} }).act });
  let creatures = 0, special = 0, interacting = 0, crossPage = 0, chained = 0, longRange = 0;
  const topo = G.topo;
  for (let i = 0; i < G.n; i++) {
    const t = G.typeAt(i);
    if (IS_CREATURE[t]) creatures++;
    if (t === TYPE.bow || t === TYPE.sword || t === TYPE.mask || t === TYPE.molotov || t === TYPE.bridge || t === TYPE.tunnel) special++;
    const recs = ev.fx[i];
    if (!recs) continue;
    const rulesHere = new Set(recs.filter(r => r.kind !== 'info').map(r => r.rule));
    if (rulesHere.size >= 2) interacting++;
    if (rulesHere.size >= 3) chained++;
    for (const r of recs) for (const s of r.sources || []) {
      if (topo.pageOfIdx(s) !== topo.pageOfIdx(i)) crossPage++;
      if (G.chebyshev(s, i) >= 4) longRange++;
    }
  }
  const decoys = G.role.reduce((a, r) => a + (r === 2 ? 1 : 0), 0);
  const nRules = G.p.rules.length;
  const score = Math.round(nRules * 4 + interacting * 0.6 + chained * 1.5 + crossPage * 0.4 + longRange * 0.3 + special * 2 + G.topo.spreadCount() * 1.5 + decoys * 0.08);
  const band = score < 30 ? 'tutorial' : score < 70 ? 'easy' : score < 140 ? 'normal' : score < 260 ? 'hard' : 'expert';
  return { score, band, rules: nRules, creatures, special, interacting, crossPage, chained, longRange, decoys, pathLength: G.path.length, spreads: G.topo.spreadCount() };
}

/**
 * @param {{seed:string, pages?:number, rows?:number, difficulty?:string, rules?:Array, medusa?:boolean, boss?:boolean, maxAttempts?:number, timeoutMs?:number}} raw
 * @returns {{ok:boolean, puzzle?:object, attempts:number, reason?:string, ms:number}}
 */
function generate(raw) {
  const params = normalizeParams(raw);
  const t0 = Date.now();
  let reason = 'no attempt';
  let attempts = 0;
  for (let a = 0; a < params.maxAttempts; a++) {
    if (Date.now() - t0 > params.timeoutMs) { reason = 'timeout'; break; }
    attempts++;
    const rng = makeRng(params.seed + '#' + a + '#' + params.pages + 'x' + params.rows);
    let r;
    try { r = buildAttempt(params, rng); } catch (e) { r = { ok: false, reason: 'exception: ' + e.message }; }
    if (r.ok) return { ok: true, puzzle: r.puzzle, attempts, ms: Date.now() - t0 };
    reason = r.reason;
    const hist = STATS.__reasons || (STATS.__reasons = {});
    const key = String(r.reason).replace(/\d+/g, '#');
    hist[key] = (hist[key] || 0) + 1;
  }
  return { ok: false, reason, attempts, ms: Date.now() - t0 };
}

/** The public payload sent to clients (never the solution). */
function publicPuzzle(puzzle, extra) {
  const t = puzzle.book.topo;
  return Object.assign({
    id: puzzle.id, seed: puzzle.seed, difficulty: puzzle.params.difficulty,
    size: { pages: t.pages, rows: t.rows, cols: t.cols, firstPage: t.firstPage },
    local: puzzle.book.local, rules: puzzle.rules, cells: puzzle.book.encode(),
    entrance: puzzle.entrance, exit: puzzle.exit,
  }, extra || {});
}

module.exports = { generate, normalizeParams, publicPuzzle, PRESETS, difficultyMetrics, STATS, Gen };
