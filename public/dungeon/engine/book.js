/*
 * Dead End Codex — Book: topology + cell content + local-rule configuration.
 * A Book is plain data. It is never mutated by the evaluator; evaluation works on derived copies.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./topology'), require('./registry'));
  else (root.DD = root.DD || {}).book = factory(root.DD.topology, root.DD.registry);
})(typeof self !== 'undefined' ? self : globalThis, function (topology, registry) {
  'use strict';
  const { Topology } = topology;
  const { TYPE, encodeCell, decodeCell } = registry;

  class Book {
    /**
     * @param {{pages:number, rows?:number, cols?:number, firstPage?:number, local?:{medusaSpreads?:number[], bossPage?:number|null}}} cfg
     */
    constructor(cfg) {
      this.topo = new Topology(cfg);
      this.types = new Uint8Array(this.topo.cellCount);
      this.vals = new Uint8Array(this.topo.cellCount);
      const l = cfg.local || {};
      this.local = { medusaSpreads: (l.medusaSpreads || []).slice(), bossPage: l.bossPage == null ? null : l.bossPage };
    }
    get n() { return this.topo.cellCount; }

    set(i, typeId, val) {
      const t = typeof typeId === 'number' ? typeId : TYPE[typeId];
      if (t === undefined) throw new Error('Unknown cell type ' + typeId);
      this.types[i] = t;
      this.vals[i] = t === TYPE.number ? (val | 0) : 0;
      return this;
    }
    setAt(cell, typeId, val) { return this.set(this.topo.idx(cell), typeId, val); }
    typeAt(i) { return this.types[i]; }
    idAt(i) { return registry.TYPE_LIST[this.types[i]].id; }
    at(cell) { return this.topo.idx(cell); }

    clone() {
      const b = new Book({ pages: this.topo.pages, rows: this.topo.rows, cols: this.topo.cols, firstPage: this.topo.firstPage, local: this.local });
      b.types.set(this.types); b.vals.set(this.vals);
      return b;
    }

    encode() {
      const out = new Array(this.n);
      for (let i = 0; i < this.n; i++) out[i] = encodeCell(this.types[i], this.vals[i]);
      return out.join('');
    }
    static decode(cfg, text) {
      const b = new Book(cfg);
      if (text.length !== b.n) throw new Error('Encoded book has ' + text.length + ' cells, expected ' + b.n);
      for (let i = 0; i < b.n; i++) {
        const d = decodeCell(text[i]);
        if (!d) throw new Error('Bad cell code "' + text[i] + '" at ' + i);
        b.types[i] = d.type; b.vals[i] = d.val;
      }
      return b;
    }
    toJSON() {
      const t = this.topo;
      return { pages: t.pages, rows: t.rows, cols: t.cols, firstPage: t.firstPage, local: this.local, cells: this.encode() };
    }
    static fromJSON(j) { return Book.decode(j, j.cells); }

    /**
     * Tunnels always come in pairs: one on each face of the same physical leaf. They may sit at different
     * coordinates. Returns a Map idx -> partner idx plus a list of structural problems.
     */
    tunnelLinks() {
      const t = this.topo;
      const links = new Map();
      const problems = [];
      const byLeaf = new Map();
      for (let i = 0; i < this.n; i++) {
        if (this.types[i] !== TYPE.tunnel) continue;
        const page = t.pageOfIdx(i);
        const leaf = t.getPhysicalLeaf(page);
        let rec = byLeaf.get(leaf.leaf);
        if (!rec) { rec = { front: [], back: [] }; byLeaf.set(leaf.leaf, rec); }
        rec[leaf.face].push(i);
      }
      for (const [leaf, rec] of byLeaf) {
        if (rec.front.length === 1 && rec.back.length === 1) {
          links.set(rec.front[0], rec.back[0]);
          links.set(rec.back[0], rec.front[0]);
        } else {
          problems.push('Leaf ' + leaf + ' has ' + rec.front.length + ' front and ' + rec.back.length + ' back Tunnel cells (need exactly one of each)');
        }
      }
      return { links, problems };
    }

    /** Structural validation of a book; returns an array of problems (empty when valid). */
    validate() {
      const problems = [];
      problems.push(...this.tunnelLinks().problems);
      for (let i = 0; i < this.n; i++) {
        if (this.types[i] === TYPE.number && this.vals[i] > 8) problems.push('Number cell ' + i + ' above 8');
      }
      if (this.local.bossPage != null && !this.topo.hasPage(this.local.bossPage)) problems.push('Boss page outside the book');
      for (const s of this.local.medusaSpreads) {
        if (this.topo.spreadPages(s).length === 0) problems.push('Medusa spread ' + s + ' outside the book');
      }
      return problems;
    }
  }

  return { Book };
});
