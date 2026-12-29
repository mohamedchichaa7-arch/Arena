/*
 * Dead End Codex — rules evaluator.
 *
 * evaluate(book, {rules?, activation?}) never mutates the book. It builds derived arrays, runs the rule
 * modules in documented STAGES, and resolves every cell to SAFE / DEADLY / IMPASSABLE with a full trail of
 * which rules touched it and which cells caused it.
 *
 * STAGE ORDER (each stage only depends on stages before it)
 *   0  patch      Molotov blasts (path-activated) remove creatures and items from the blast cells
 *   1  identity   rule 5   Mimic copies (follows chains, cycle-safe)
 *   2  crush      rule 9   Giants crush the creatures between them (they stop counting for group rules)
 *   3  convert    rule 8   Vampires convert prey (identity change) and are deadly
 *   4  groups     rules 3, 4, 6, 7   Rat spreads, Wolf packs, Mage vs Wraith, Orc/Dwarf melees
 *   5  area       rules 11, 12, 16, 17, local L1   Reaper zone, Titan band, Walls, Lava, Medusa/Mirror
 *   6  intrinsic  rules 1, 14, 19, 20, 21, local L2  what the cell itself does (monsters, terrain, Numbers, items)
 *   7  protect    rules 10, 13   Oracle and Chuck overrides (the Oracle threshold is read BEFORE any override)
 *   8  resolve    precedence: Wall/Band > Petrified > deadly sources after cancellations > SAFE
 *
 * PATH-ACTIVATED EFFECTS (activation = what the path has collected so far)
 *   Molotov (25)  patch stage.             Bow (22)    two-pass: pass 1 finds the deadly monsters exactly five
 *   Sword (23)    swordKills = Dragons the path walked through while armed; they are neutralised.
 *   Boss weapons  activation.weapons holds Bazooka/Tweezers/Excalibur picked up on the path.
 *   cells away, pass 2 re-evaluates with those monsters neutralised (they stop counting for group rules, but
 *   remain drawn creatures for the Number rule).
 *
 * SAFE-OVERRIDE LEVELS (documented assumption, see docs/dungeon/ENGINE.md)
 *   1 neutralise  cancels the occupant's own danger only   (Giant crush, Bow, Sword, Mage vs Wraith, melee loser, Mirror, Boss slain)
 *   2 cleared     also cancels creature-made area danger   (Molotov blast on creatures/items)
 *   3 protected   cancels every deadly source              (Oracle ring, Chuck page)
 *   Walls and Titan bands are structural and are never cancelled, only the "deadly" part of a band is.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./registry'), require('./rules/index'));
  else (root.DD = root.DD || {}).evaluator = factory(root.DD.registry, root.DD.rules);
})(typeof self !== 'undefined' ? self : globalThis, function (registry, rulesMod) {
  'use strict';
  const { TYPE, TYPE_LIST, IS_CREATURE, IS_BLASTABLE } = registry;
  const { RULES, ALL_RULE_IDS, RULE_BY_ID } = rulesMod;

  const { ST, FLAG, INACTIVE } = rulesMod.consts;
  const ST_NAME = ['SAFE', 'DEADLY', 'IMPASSABLE'];
  const WEAPONS = ['bazooka', 'tweezers', 'excalibur'];
  const MAX_SOURCES = 12;

  // ── Activation ─────────────────────────────────────────────────
  function uniqSorted(a) { return Array.from(new Set(a || [])).sort((x, y) => x - y); }
  function uniqOrdered(a) { return Array.from(new Set(a || [])); }
  function makeActivation(a) {
    a = a || {};
    return {
      // Molotovs are applied in the order the path reached them
      bows: uniqSorted(a.bows), molotovs: uniqOrdered(a.molotovs), swordKills: uniqSorted(a.swordKills),
      weapons: Array.from(new Set(a.weapons || [])).sort(),
    };
  }
  const EMPTY_ACTIVATION = makeActivation();
  function activationKey(a) { return a.bows.join(',') + '|' + a.molotovs.join(',') + '|' + a.swordKills.join(',') + '|' + a.weapons.join(','); }

  // ── Context handed to rule modules ─────────────────────────────
  class Context {
    constructor(book, rulesSet, act, neutral) {
      this.book = book;
      this.topo = book.topo;
      this.n = book.n;
      this.nb4 = this.topo.nb4;
      this.nb8 = this.topo.nb8;
      this.T = TYPE;
      this.rulesSet = rulesSet;
      this.act = act;
      this.neutral = neutral;            // Map idx -> {rule, sources}
      this.local = book.local;
      this.phys = book.types.slice();
      this.val = book.vals.slice();
      this.eff = new Uint8Array(this.n);
      this.mimicSrc = new Int32Array(this.n).fill(-1);
      this.inactive = new Uint8Array(this.n);
      this.flags = new Uint8Array(this.n);
      this.fx = new Array(this.n);
      this.tunnels = new Map();
      this.blasts = [];                  // {molotov, zombie, cells[]}
      this.notes = [];
    }
    on(rule) { return this.rulesSet.has(rule); }
    effIs(i, t) { return this.eff[i] === t && this.inactive[i] === 0; }
    isCreatureCell(i) { return IS_CREATURE[this.phys[i]] === 1; }
    /** The Boss is a local rule: it only exists on the designated Boss page (any page when none is designated). */
    bossActive(i) { const bp = this.local.bossPage; return bp == null || this.topo.pageOfIdx(i) === bp; }
    pageOf(i) { return this.topo.pageOfIdx(i); }
    spreadOf(i) { return this.topo.spreadIndexOfIdx(i); }
    blocked(i) { return (this.flags[i] & (FLAG.WALL | FLAG.BAND)) !== 0; }

    _push(i, rec) { (this.fx[i] || (this.fx[i] = [])).push(rec); }
    src(sources) { return sources ? (sources.length > MAX_SOURCES ? sources.slice(0, MAX_SOURCES) : sources.slice()) : []; }
    /** opts: {area:boolean, origin:'creature'|'terrain'|'structural'|'item'} */
    deadly(i, rule, why, sources, opts) {
      this._push(i, { rule, kind: 'deadly', area: !!(opts && opts.area), origin: (opts && opts.origin) || 'creature', sources: this.src(sources), why });
    }
    safe(i, level, rule, why, sources) { this._push(i, { rule, kind: 'safe', level, sources: this.src(sources), why }); }
    flag(i, bit, rule, why, sources) {
      this.flags[i] |= bit;
      this._push(i, { rule, kind: 'flag', bit, sources: this.src(sources), why });
    }
    note(i, rule, kind, why, sources) { this._push(i, { rule, kind, sources: this.src(sources), why }); }
    setInactive(i, reason, rule, why, sources) {
      if (this.inactive[i] === 0) this.inactive[i] = reason;
      this._push(i, { rule, kind: 'inactive', reason, sources: this.src(sources), why });
    }
    /** Connected components (orthogonal, shared topology) of cells where match(i) is true. */
    components(match) {
      const id = new Int32Array(this.n).fill(-1);
      const groups = [];
      for (let s = 0; s < this.n; s++) {
        if (id[s] !== -1 || !match(s)) continue;
        const g = []; const gi = groups.length;
        id[s] = gi; g.push(s);
        for (let h = 0; h < g.length; h++) {
          const c = g[h];
          for (let d = 0; d < 4; d++) {
            const j = this.nb4[c * 4 + d];
            if (j >= 0 && id[j] === -1 && match(j)) { id[j] = gi; g.push(j); }
          }
        }
        groups.push(g);
      }
      return { id, groups };
    }
    /** Intrinsic danger that is still standing (ignores level-3 overrides so Oracle thresholds are order independent). */
    hasIntrinsicDanger(i) {
      const fx = this.fx[i];
      if (!fx) return false;
      let danger = false, cancel = false;
      for (const r of fx) {
        if (r.kind === 'deadly' && !r.area) danger = true;
        else if (r.kind === 'safe' && r.level < 3) cancel = true;
      }
      return danger && !cancel;
    }
    isDeadlyMonster(i) { return IS_CREATURE[this.phys[i]] === 1 && this.hasIntrinsicDanger(i); }
  }

  // ── Mimic resolution (stage 1) ─────────────────────────────────
  function resolveMimics(ctx, record) {
    const { phys, eff, nb4, topo } = ctx;
    eff.set(phys);
    ctx.mimicSrc.fill(-1);
    if (!ctx.on(5)) return;
    for (let i = 0; i < ctx.n; i++) {
      if (phys[i] !== TYPE.mimic) continue;
      let cur = i, src = -1;
      const chain = [i];
      const seen = new Set([i]);
      for (;;) {
        const side = topo.getPageSide(topo.pageOfIdx(cur));
        const nx = nb4[cur * 4 + (side === 'left' ? 1 : 3)];   // always toward the inside of the book
        if (nx < 0) break;
        if (phys[nx] === TYPE.mimic) {
          if (seen.has(nx)) break;                                // two Mimics facing each other: no copy
          seen.add(nx); chain.push(nx); cur = nx; continue;
        }
        if (registry.IS_COPYABLE[phys[nx]]) src = nx;
        break;
      }
      if (src >= 0) {
        // every Mimic of the chain becomes a copy of the first non-Mimic cell
        for (const m of chain) {
          eff[m] = phys[src]; ctx.mimicSrc[m] = src;
          if (record) ctx.note(m, 5, 'identity', 'copies ' + TYPE_LIST[phys[src]].name, [src]);
        }
      } else if (record) {
        ctx.note(i, 5, 'identity', 'copies nothing (no creature toward the inside of the book)', []);
      }
    }
  }

  // ── Molotov patch (stage 0) ────────────────────────────────────
  function applyMolotovs(ctx) {
    if (!ctx.on(25) || ctx.act.molotovs.length === 0) return;
    // each Molotov resolves in the order the path reached it, against what the earlier blasts left standing
    for (const m of ctx.act.molotovs) {
      resolveMimics(ctx, false);
      const targets = [];
      for (let d = 0; d < 4; d++) {
        let cur = m;
        for (let step = 1; step <= 2; step++) {
          cur = ctx.nb4[cur * 4 + d];
          if (cur < 0) break;
          if (ctx.eff[cur] === TYPE.zombie) targets.push(cur);
        }
      }
      const blasts = targets.map(z => {
        const cells = [z];
        for (let k = 0; k < 8; k++) { const j = ctx.nb8[z * 8 + k]; if (j >= 0) cells.push(j); }
        return { molotov: m, zombie: z, cells };
      });
      for (const b of blasts) {
        ctx.blasts.push(b);
        for (const j of b.cells) {
          if (IS_BLASTABLE[ctx.phys[j]] === 1) {
            ctx.phys[j] = TYPE.empty;
            ctx.flags[j] |= FLAG.CLEARED;
            ctx.safe(j, 2, 25, 'burnt away by the Molotov blast around the Zombie', [b.zombie, b.molotov]);
          }
        }
      }
    }
  }

  // ── Resolution (stage 8) ───────────────────────────────────────
  function resolve(ctx) {
    const state = new Uint8Array(ctx.n);
    const { flags, fx } = ctx;
    for (let i = 0; i < ctx.n; i++) {
      const f = flags[i];
      const recs = fx[i];
      let maxSafe = 0;
      if (recs) for (const r of recs) if (r.kind === 'safe' && r.level > maxSafe) maxSafe = r.level;
      if (f & FLAG.WALL) { state[i] = ST.IMPASSABLE; continue; }
      if (f & FLAG.BAND) { state[i] = ctx.eff[i] === TYPE.oracle ? ST.SAFE : (maxSafe >= 3 ? ST.IMPASSABLE : ST.DEADLY); continue; }
      if (ctx.phys[i] === TYPE.boss && ctx.rulesSet.has('L2') && ctx.bossActive(i)) {
        // the Boss obeys only its weapons: no other rule, protection or item may open it
        state[i] = WEAPONS.every(w => ctx.act.weapons.includes(w)) ? ST.SAFE : ST.DEADLY;
        continue;
      }
      if ((f & FLAG.PETRIFIED) && !(f & FLAG.IMMUNE)) { state[i] = ST.IMPASSABLE; continue; }
      let dead = false;
      if (recs) {
        for (const r of recs) {
          if (r.kind !== 'deadly') continue;
          if (!r.area) { if (maxSafe < 1) { dead = true; break; } }
          else if (maxSafe >= 3) continue;
          else if (maxSafe >= 2 && r.origin === 'creature') continue;
          else { dead = true; break; }
        }
      }
      state[i] = dead ? ST.DEADLY : ST.SAFE;
    }
    return state;
  }

  // ── One full pass ──────────────────────────────────────────────
  function runCore(book, rulesSet, act, neutral) {
    const ctx = new Context(book, rulesSet, act, neutral);
    if (rulesSet.has(18)) ctx.tunnels = book.tunnelLinks().links;
    applyMolotovs(ctx);                          // stage 0
    resolveMimics(ctx, true);                    // stage 1 (rule 5)
    for (const [idx, info] of neutral) {         // path-neutralised monsters (Bow, Sword)
      ctx.setInactive(idx, info.rule === 23 ? INACTIVE.SWORD : INACTIVE.NEUTRALIZED, info.rule,
        info.rule === 23 ? 'slain by the Sword carried on the path' : 'shot by a Bow five cells away', info.sources);
      ctx.safe(idx, 1, info.rule, info.rule === 23 ? 'the Dragon was slain by the Sword' : 'neutralised by the Bow', info.sources);
    }
    const byStage = [];
    for (const r of RULES) {
      if (!rulesSet.has(r.id) || !r.apply) continue;
      (byStage[r.stage] || (byStage[r.stage] = [])).push(r);
    }
    for (let s = 2; s <= 7; s++) {
      const list = byStage[s];
      if (!list) continue;
      for (const r of list) r.apply(ctx);
    }
    ctx.state = resolve(ctx);
    return ctx;
  }

  // ── Public Evaluation object ───────────────────────────────────
  class Evaluation {
    constructor(ctx, rulesSet, act) {
      this.ctx = ctx;
      this.book = ctx.book;
      this.topo = ctx.topo;
      this.n = ctx.n;
      this.rules = rulesSet;
      this.activation = act;
      this.state = ctx.state;
      this.flags = ctx.flags;
      this.phys = ctx.phys;
      this.eff = ctx.eff;
      this.val = ctx.val;
      this.inactive = ctx.inactive;
      this.fx = ctx.fx;
      this.tunnels = ctx.tunnels;
      this.neutral = ctx.neutral;
      this.blasts = ctx.blasts;
    }
    isSafe(i) { return this.state[i] === ST.SAFE; }
    isDeadly(i) { return this.state[i] === ST.DEADLY; }
    isImpassable(i) { return this.state[i] === ST.IMPASSABLE; }
    /** Wall or Titan band: blocks movement, light, arrows and gaze, and cannot be jumped. */
    isStructural(i) { return (this.flags[i] & (FLAG.WALL | FLAG.BAND)) !== 0; }
    stateName(i) { return ST_NAME[this.state[i]]; }
    /** A deadly creature standing on the cell (its own danger, not merely a dangerous cell), as far as Mask traversal goes. */
    isDeadlyCreature(i) {
      return this.state[i] === ST.DEADLY && IS_CREATURE[this.phys[i]] === 1 && this.phys[i] !== TYPE.boss && !this.isStructural(i) && this.ctx.hasIntrinsicDanger(i);
    }

    /** Rich per-cell report (what rules touched it, what protected it, which cells caused it). */
    info(i) {
      const topo = this.topo;
      const recs = this.fx[i] || [];
      const affecting = [], protecting = [], causes = new Set();
      for (const r of recs) {
        if (r.kind === 'deadly' || (r.kind === 'flag' && (r.bit & (FLAG.WALL | FLAG.BAND | FLAG.PETRIFIED)))) {
          if (!affecting.includes(r.rule)) affecting.push(r.rule);
        } else if (r.kind === 'safe' || (r.kind === 'flag' && (r.bit & FLAG.IMMUNE))) {
          if (!protecting.includes(r.rule)) protecting.push(r.rule);
        }
        for (const s of r.sources || []) causes.add(s);
      }
      const st = this.state[i];
      const t = this.book.types[i];
      const base = TYPE_LIST[t];
      return {
        idx: i,
        cell: topo.cell(i),
        content: { type: t, id: base.id, name: registry.typeName(t, this.book.vals[i]), value: this.book.vals[i] },
        physical: { type: this.phys[i], id: TYPE_LIST[this.phys[i]].id },
        effective: { type: this.eff[i], id: TYPE_LIST[this.eff[i]].id, name: TYPE_LIST[this.eff[i]].name },
        baseState: base.base === 'deadly' ? 'DEADLY' : base.base === 'impassable' ? 'IMPASSABLE' : base.base === 'safe' ? 'SAFE' : 'CONDITIONAL',
        finalState: ST_NAME[st],
        deadly: st === ST.DEADLY,
        passable: st === ST.SAFE,
        impassable: st === ST.IMPASSABLE || (this.isStructural(i) && st !== ST.SAFE),
        flags: this.flags[i],
        rulesAffecting: affecting,
        rulesProtecting: protecting,
        causes: Array.from(causes).filter(c => c !== i),
        effects: recs,
        traversal: {
          bridgeJumpable: st === ST.DEADLY && !this.isStructural(i),
          maskTraversable: this.isDeadlyCreature(i),
          tunnelPartner: this.tunnels.has(i) ? this.tunnels.get(i) : null,
        },
        inactive: this.inactive[i],
      };
    }
  }

  function normalizeRules(rules) {
    if (!rules) return new Set(ALL_RULE_IDS);
    if (rules instanceof Set) return rules;
    return new Set(rules);
  }

  /**
   * @param {Book} book
   * @param {{rules?:Array|Set, activation?:object}} opts
   */
  function evaluate(book, opts) {
    opts = opts || {};
    const rulesSet = normalizeRules(opts.rules);
    const act = makeActivation(opts.activation);
    const neutral = new Map();
    if (rulesSet.has(23)) for (const k of act.swordKills) neutral.set(k, { rule: 23, sources: [] });
    if (rulesSet.has(22) && act.bows.length) {
      const pass1 = runCore(book, rulesSet, act, neutral);
      for (const b of act.bows) {
        for (let d = 0; d < 4; d++) {
          let cur = b, blocked = false;
          for (let step = 1; step <= 5; step++) {
            cur = pass1.nb4[cur * 4 + d];
            if (cur < 0) { blocked = true; break; }
            if (step < 5 && pass1.blocked(cur)) { blocked = true; break; }   // Walls (and the Titan band) stop arrows
          }
          if (blocked || cur < 0) continue;
          if (pass1.blocked(cur)) continue;
          if (pass1.isDeadlyMonster(cur) && pass1.phys[cur] !== TYPE.boss && !neutral.has(cur)) neutral.set(cur, { rule: 22, sources: [b] });
        }
      }
    }
    const ctx = runCore(book, rulesSet, act, neutral);
    return new Evaluation(ctx, rulesSet, act);
  }

  /** Caches evaluations per activation so path replays and the solver stay fast. */
  class Evaluator {
    constructor(book, opts) {
      this.book = book;
      this.rules = normalizeRules(opts && opts.rules);
      this.cache = new Map();
      this.max = (opts && opts.cacheSize) || 256;
    }
    at(activation) {
      const act = makeActivation(activation);
      const key = activationKey(act);
      let ev = this.cache.get(key);
      if (!ev) {
        if (this.cache.size >= this.max) this.cache.clear();
        ev = evaluate(this.book, { rules: this.rules, activation: act });
        this.cache.set(key, ev);
      }
      return ev;
    }
  }

  return {
    ST, ST_NAME, FLAG, INACTIVE, WEAPONS, EMPTY_ACTIVATION,
    makeActivation, activationKey, evaluate, Evaluator, Evaluation, resolveMimics,
    ALL_RULE_IDS, RULES, RULE_BY_ID,
  };
});
