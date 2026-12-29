/*
 * Dead End Codex — path validator.
 *
 * A PathSession tracks one explorer walking through a Book. It understands every kind of move:
 *   step         ordinary orthogonal move onto a SAFE cell
 *   bridge       (rule 15) from a Bridge, hop over exactly one deadly non-structural neighbour onto a safe cell
 *   tunnel       (rule 18) from a Tunnel to its partner on the other face of the leaf
 *   mask-enter   (rule 24) standing on the Mask, step onto an adjacent deadly creature
 *   mask-chain   (rule 24) continue onto an orthogonally adjacent deadly creature of the SAME type
 *   mask-exit    (rule 24) leave the creature chain onto an adjacent safe cell
 *   dragon       (rule 23) walk through a Dragon while holding the Sword within three pages
 * and the path-activated pickups: Bow (22), Molotov (25), Sword (23), the Boss weapons (L2).
 *
 * Activation is time-ordered: a step is judged against the dungeon as changed by everything the path has
 * already reached, never by what it will reach later.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./registry'), require('./evaluator'));
  else (root.DD = root.DD || {}).path = factory(root.DD.registry, root.DD.evaluator);
})(typeof self !== 'undefined' ? self : globalThis, function (registry, E) {
  'use strict';
  const { TYPE } = registry;
  const { ST } = E;
  const WEAPON_TYPES = { [TYPE.bazooka]: 'bazooka', [TYPE.tweezers]: 'tweezers', [TYPE.excalibur]: 'excalibur' };

  class PathSession {
    /**
     * @param {Book} book
     * @param {{entrance:number, exit:number, rules?:Array|Set, evaluator?:Evaluator}} opts
     */
    constructor(book, opts) {
      this.book = book;
      this.topo = book.topo;
      this.entrance = opts.entrance;
      this.exit = opts.exit;
      this.evaluator = opts.evaluator || new E.Evaluator(book, { rules: opts.rules });
      this.rules = this.evaluator.rules;
      this.nb4 = this.topo.nb4;
      this.reset();
    }

    reset() {
      this.cells = [];
      this.moves = [];
      this.undos = [];
      this.visited = new Uint8Array(this.book.n);
      this.act = { bows: [], molotovs: [], swordKills: [], weapons: [] };
      this.sword = null;       // page of the Sword while carried
      this.maskChain = null;   // {type, origin} while standing on a creature chain
      this.ev = this.evaluator.at(this.act);
      const e = this.entrance;
      this.entranceSafe = this.ev.state[e] === ST.SAFE;
      this.cells.push(e);
      this.visited[e] = 1;
      this.moves.push({ type: 'start', to: e });
      this.undos.push({ pushes: [], sword: null, maskChain: null });
      this._arrive(e, { type: 'start' }, this.undos[0]);
      return this;
    }

    get current() { return this.cells[this.cells.length - 1]; }
    get complete() { return this.current === this.exit && !this.maskChain; }
    get length() { return this.cells.length; }

    _refreshEval() { this.ev = this.evaluator.at(this.act); }

    /** Applies pickups and zone bookkeeping for the cell just entered. */
    _arrive(to, move, undo) {
      const ev = this.ev;                       // evaluation as it was when the step was taken
      const t = ev.phys[to];
      let changed = false;
      const push = (arr, v) => { this.act[arr].push(v); undo.pushes.push(arr); changed = true; };
      if (move.type === 'dragon') push('swordKills', to);
      if (this.rules.has(22) && t === TYPE.bow) push('bows', to);
      if (this.rules.has(25) && t === TYPE.molotov) push('molotovs', to);
      if (this.rules.has('L2') && WEAPON_TYPES[t] && !this.act.weapons.includes(WEAPON_TYPES[t])) push('weapons', WEAPON_TYPES[t]);
      if (this.rules.has(23) && t === TYPE.sword) this.sword = this.topo.pageOfIdx(to);
      if (this.sword !== null && Math.abs(this.topo.pageOfIdx(to) - this.sword) > 1) this.sword = null;   // left the three-page zone
      if (move.type === 'mask-enter') this.maskChain = { type: ev.eff[to], origin: this.cells[this.cells.length - 2] };
      if (move.type === 'mask-exit' || (move.type !== 'mask-enter' && move.type !== 'mask-chain')) this.maskChain = null;
      if (changed) this._refreshEval();
    }

    /** All moves available right now (does not include cells the explorer may merely attempt). */
    legalMoves() {
      const ev = this.ev, cur = this.current, nb4 = this.nb4, vis = this.visited;
      const out = [];
      if (this.complete) return out;
      if (this.maskChain) {
        for (let d = 0; d < 4; d++) {
          const j = nb4[cur * 4 + d];
          if (j < 0 || vis[j]) continue;
          if (ev.state[j] === ST.SAFE) out.push({ type: 'mask-exit', to: j });
          else if (ev.isDeadlyCreature(j) && ev.eff[j] === this.maskChain.type) out.push({ type: 'mask-chain', to: j });
        }
        return out;
      }
      const onMask = this.rules.has(24) && ev.phys[cur] === TYPE.mask;
      for (let d = 0; d < 4; d++) {
        const j = nb4[cur * 4 + d];
        if (j < 0 || vis[j]) continue;
        if (ev.state[j] === ST.SAFE) out.push({ type: 'step', to: j });
        else if (onMask && ev.isDeadlyCreature(j)) out.push({ type: 'mask-enter', to: j });
        else if (this._dragonOk(j)) out.push({ type: 'dragon', to: j });
      }
      if (this.rules.has(15) && ev.phys[cur] === TYPE.bridge) {
        for (let d = 0; d < 4; d++) {
          const over = nb4[cur * 4 + d];
          if (over < 0 || ev.state[over] !== ST.DEADLY || ev.isStructural(over)) continue;
          const land = nb4[over * 4 + d];
          if (land >= 0 && !vis[land] && ev.state[land] === ST.SAFE) out.push({ type: 'bridge', to: land, over });
        }
      }
      if (this.rules.has(18) && ev.tunnels.has(cur)) {
        const p = ev.tunnels.get(cur);
        if (!vis[p] && ev.state[p] === ST.SAFE) out.push({ type: 'tunnel', to: p });
      }
      return out;
    }

    _dragonOk(j) {
      if (this.sword === null || !this.rules.has(23)) return false;
      const ev = this.ev;
      if (ev.eff[j] !== TYPE.dragon || ev.state[j] !== ST.DEADLY || ev.isStructural(j)) return false;
      if (Math.abs(this.topo.pageOfIdx(j) - this.sword) > 1) return false;
      // the cell must be safe once the Dragon is gone (other dangers on the cell still apply)
      const act = { bows: this.act.bows, molotovs: this.act.molotovs, swordKills: this.act.swordKills.concat([j]), weapons: this.act.weapons };
      return this.evaluator.at(act).state[j] === ST.SAFE;
    }

    /**
     * Try to extend the path by one cell.
     * @returns {{ok:boolean, move?:object, deadEnd?:boolean, blocked?:boolean, reason?:string}}
     */
    tryStep(to) {
      if (this.complete) return { ok: false, reason: 'The path already reached the exit.' };
      const legal = this.legalMoves().find(m => m.to === to);
      if (!legal) return this.explainRefusal(to);
      this.applyMove(legal);
      return { ok: true, move: legal };
    }

    /** Applies a move previously returned by legalMoves() (used by the solver to avoid recomputing moves). */
    applyMove(legal) {
      const to = legal.to;
      const undo = { pushes: [], sword: this.sword, maskChain: this.maskChain };
      this.cells.push(to);
      this.visited[to] = 1;
      this.moves.push(legal);
      this.undos.push(undo);
      this._arrive(to, legal, undo);
    }

    explainRefusal(to) {
      if (to < 0 || to >= this.book.n) return { ok: false, blocked: true, reason: 'Outside the book.' };
      const cur = this.current;
      const ev0 = this.ev;
      // a Bridge hop whose landing cell is deadly is an attempted (and fatal) move, not a mistake in adjacency
      if (this.rules.has(15) && ev0.phys[cur] === TYPE.bridge && !this.maskChain) {
        for (let d = 0; d < 4; d++) {
          const over = this.nb4[cur * 4 + d];
          if (over >= 0 && this.nb4[over * 4 + d] === to && ev0.state[over] === ST.DEADLY && !ev0.isStructural(over) && !this.visited[to] && ev0.state[to] === ST.DEADLY && !ev0.isStructural(to)) {
            return { ok: false, deadEnd: true, reason: 'The landing cell of that hop is deadly.' };
          }
        }
      }
      const adjacent = [0, 1, 2, 3].some(d => this.nb4[cur * 4 + d] === to);
      if (this.rules.has(18) && ev0.tunnels.get(cur) === to && !this.visited[to] && ev0.state[to] === ST.DEADLY && !this.maskChain) {
        return { ok: false, deadEnd: true, reason: 'The other end of the Tunnel is deadly.' };
      }
      if (!adjacent) return { ok: false, blocked: true, reason: 'That cell is not next to the end of your path.' };
      if (this.visited[to]) return { ok: false, blocked: true, reason: 'The path may not cross itself.' };
      const ev = this.ev;
      if (ev.state[to] === ST.IMPASSABLE || ev.isStructural(to)) {
        return { ok: false, blocked: true, impassable: true, reason: ev.isStructural(to) ? 'A solid barrier blocks the way.' : 'The way is blocked.' };
      }
      if (this.maskChain) return { ok: false, deadEnd: true, reason: 'Under the Mask you can only cross identical creatures — this cell is deadly.' };
      return { ok: false, deadEnd: true, reason: 'That cell is deadly.' };
    }

    /** Removes the last `n` cells (never the entrance). Returns the cells removed. */
    undo(n) {
      n = Math.min(n == null ? 1 : n, this.cells.length - 1);
      const removed = [];
      let changed = false;
      for (let k = 0; k < n; k++) {
        const cell = this.cells.pop();
        const undo = this.undos.pop();
        this.moves.pop();
        this.visited[cell] = 0;
        removed.push(cell);
        for (const arr of undo.pushes.reverse()) { this.act[arr].pop(); changed = true; }
        this.sword = undo.sword;
        this.maskChain = undo.maskChain;
      }
      if (changed) this._refreshEval();
      return removed.reverse();
    }

    /** Replays a whole path from the entrance. Returns {ok, failedAt, reason, deadEnd}. */
    replay(cells) {
      this.reset();
      if (!cells.length || cells[0] !== this.entrance) return { ok: false, failedAt: 0, reason: 'The path must begin at the entrance.' };
      if (!this.entranceSafe) return { ok: false, failedAt: 0, reason: 'The entrance cell is not safe.' };
      for (let k = 1; k < cells.length; k++) {
        const r = this.tryStep(cells[k]);
        if (!r.ok) return { ok: false, failedAt: k, reason: r.reason, deadEnd: !!r.deadEnd };
      }
      return { ok: true, complete: this.complete };
    }

    /** True when the explorer cannot move anywhere (and has not finished). */
    isStuck() { return !this.complete && this.legalMoves().length === 0; }

    snapshot() { return { cells: this.cells.slice(), act: JSON.parse(JSON.stringify(this.act)), sword: this.sword, maskChain: this.maskChain }; }
  }

  /** One-shot validation of a full path. */
  function validatePath(book, opts, cells) {
    const s = new PathSession(book, opts);
    const r = s.replay(cells);
    return Object.assign(r, { complete: !!(r.ok && s.complete), length: cells.length, session: s });
  }

  return { PathSession, validatePath };
});
