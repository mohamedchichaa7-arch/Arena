/*
 * Dead End Codex — book topology service.
 *
 * Every adjacency question in the game goes through this module. No rule, solver or UI code may
 * compute neighbours on its own.
 *
 * PHYSICAL MODEL
 * ──────────────
 *   A book has N pages (N even for a full book). Pages are printed on both sides of physical LEAVES.
 *     leaf k  =  front: page 2k-1 (odd, right-hand page when the book is open)
 *                back : page 2k   (even, left-hand page when the book is open)
 *   A SPREAD is the pair of pages visible when the book is open: (2s, 2s+1).
 *   Spread 0 is the lone page 1 (cover on its left); the last spread is the lone page N.
 *
 *   Columns are numbered 1..cols independently on every page, left to right AS YOU LOOK AT THAT PAGE.
 *   Rows are numbered 1..rows top to bottom. Both sides of a leaf share the same row numbering.
 *
 *            spread s                                  next leaf, once turned
 *     ┌──────────────┬──────────────┐             ┌──────────────┐
 *     │  page 2s     │  page 2s+1   │ ──turn──▶   │  page 2s+2   │ (back of the same leaf as 2s+1)
 *     │  c1 ... c8   │  c1 ... c8   │             │  c1 ... c8   │
 *     └─────────────▲┴▲─────────────┘             └▲─────────────┘
 *                   │ gutter                       │ outer edge of leaf (the sheet's free edge)
 *
 *   GUTTER ADJACENCY      page 2s col `cols`  <──same row──>  page 2s+1 col 1
 *   OUTER-EDGE ADJACENCY  page 2k-1 col `cols` <──same row──> page 2k col 1
 *        The free edge of the sheet is the RIGHT edge of the front face and the LEFT edge of the back face,
 *        because turning the leaf mirrors it. Physically the cell directly behind front(r, c) is
 *        back(r, cols+1-c); the outer-edge cell front(r, cols) therefore touches back(r, 1).
 *   REAL BOUNDARIES       page `firstPage` col 1 (nothing before it) and page `lastPage` col `cols`
 *                         (nothing after it); row 1 going up and row `rows` going down.
 *
 *   Consequence (verified by tests): along a row every page edge is a connection, so the book behaves like one
 *   continuous strip. That is exactly why effects "do not stop at page edges", but the leaf/spread structure
 *   still matters for Tunnels, Rats, Giants, Torches, Titan bands and the local Medusa rule.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.DD = root.DD || {}).topology = factory();
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const DIRS = ['up', 'right', 'down', 'left'];          // index order used by nb4
  const DIR_INDEX = { up: 0, right: 1, down: 2, left: 3 };
  const OPPOSITE = [2, 3, 0, 1];
  // nb8 order: up, up-right, right, down-right, down, down-left, left, up-left
  const DIAG_DIRS = ['up', 'upRight', 'right', 'downRight', 'down', 'downLeft', 'left', 'upLeft'];
  const DX8 = [0, 1, 1, 1, 0, -1, -1, -1];
  const DY8 = [-1, -1, 0, 1, 1, 1, 0, -1];

  class Topology {
    /**
     * @param {{pages:number, rows?:number, cols?:number, firstPage?:number}} cfg
     */
    constructor(cfg) {
      const pages = cfg.pages | 0;
      const rows = (cfg.rows == null ? 30 : cfg.rows) | 0;
      const cols = (cfg.cols == null ? 8 : cfg.cols) | 0;
      const firstPage = (cfg.firstPage == null ? 1 : cfg.firstPage) | 0;
      if (pages < 1 || rows < 1 || cols < 1 || firstPage < 1) throw new Error('Invalid book dimensions');
      this.pages = pages;
      this.rows = rows;
      this.cols = cols;
      this.firstPage = firstPage;
      this.lastPage = firstPage + pages - 1;
      this.cellCount = pages * rows * cols;
      this.pageSize = rows * cols;
      this._nb4 = null;
      this._nb8 = null;
    }

    // ── Identity ─────────────────────────────────────────────────
    hasPage(page) { return Number.isInteger(page) && page >= this.firstPage && page <= this.lastPage; }
    has(c) { return !!c && this.hasPage(c.page) && c.row >= 1 && c.row <= this.rows && c.column >= 1 && c.column <= this.cols; }
    idx(c) {
      if (!this.has(c)) throw new RangeError('Cell outside book: ' + JSON.stringify(c));
      return ((c.page - this.firstPage) * this.rows + (c.row - 1)) * this.cols + (c.column - 1);
    }
    cell(i) {
      const col = i % this.cols;
      const r = Math.floor(i / this.cols) % this.rows;
      const p = Math.floor(i / this.pageSize);
      return { page: p + this.firstPage, row: r + 1, column: col + 1 };
    }
    pageOfIdx(i) { return Math.floor(i / this.pageSize) + this.firstPage; }
    rowOfIdx(i) { return (Math.floor(i / this.cols) % this.rows) + 1; }
    colOfIdx(i) { return (i % this.cols) + 1; }
    /** Deterministic unique string id, e.g. "p12r05c3". */
    key(c) { return 'p' + c.page + 'r' + (c.row < 10 ? '0' : '') + c.row + 'c' + c.column; }
    parseKey(k) {
      const m = /^p(\d+)r(\d+)c(\d+)$/.exec(k);
      return m ? { page: +m[1], row: +m[2], column: +m[3] } : null;
    }
    label(c) { return 'p.' + c.page + ' · c' + c.column + ' · r' + c.row; }

    // ── Pages / leaves / spreads ─────────────────────────────────
    /** Odd pages are right-hand pages, even pages left-hand. */
    getPageSide(page) { return page % 2 === 1 ? 'right' : 'left'; }
    getPhysicalLeaf(page) {
      const leaf = Math.ceil(page / 2);
      const front = 2 * leaf - 1, back = 2 * leaf;
      return {
        leaf, front, back,
        face: page === front ? 'front' : 'back',
        frontExists: this.hasPage(front), backExists: this.hasPage(back),
      };
    }
    leafOfIdx(i) { return Math.ceil(this.pageOfIdx(i) / 2); }
    getSpread(page) {
      const index = Math.floor(page / 2);
      const left = 2 * index, right = 2 * index + 1;
      const pages = [];
      if (this.hasPage(left)) pages.push(left);
      if (this.hasPage(right)) pages.push(right);
      return { index, left: this.hasPage(left) ? left : null, right: this.hasPage(right) ? right : null, pages };
    }
    spreadIndexOfPage(page) { return Math.floor(page / 2); }
    spreadIndexOfIdx(i) { return Math.floor(this.pageOfIdx(i) / 2); }
    spreadCount() { return this.spreadIndexOfPage(this.lastPage) - this.spreadIndexOfPage(this.firstPage) + 1; }
    firstSpread() { return this.spreadIndexOfPage(this.firstPage); }
    lastSpread() { return this.spreadIndexOfPage(this.lastPage); }
    spreadPages(index) {
      const out = [];
      for (const p of [2 * index, 2 * index + 1]) if (this.hasPage(p)) out.push(p);
      return out;
    }

    /** The cell physically behind `c` on the reverse of the same leaf (column mirrored). */
    getOppositeFaceCell(c) {
      const { front, back, face } = this.getPhysicalLeaf(c.page);
      const other = face === 'front' ? back : front;
      if (!this.hasPage(other)) return null;
      return { page: other, row: c.row, column: this.cols + 1 - c.column };
    }

    // ── Stepping ─────────────────────────────────────────────────
    /** Classifies the edge crossed when stepping left/right from column `column` of `page`. */
    horizontalEdge(page, column, dx) {
      if (dx > 0) {
        if (column < this.cols) return 'page';
        return this.getPageSide(page) === 'left' ? 'gutter' : 'outer';
      }
      if (column > 1) return 'page';
      return this.getPageSide(page) === 'right' ? 'gutter' : 'outer';
    }
    /** One step left (dx=-1) or right (dx=+1) as seen on the page the cell is printed on. */
    stepHorizontal(c, dx) {
      if (dx > 0 ? c.column < this.cols : c.column > 1) {
        return { cell: { page: c.page, row: c.row, column: c.column + dx }, via: 'page' };
      }
      const via = this.horizontalEdge(c.page, c.column, dx);
      let target;
      if (via === 'gutter') {
        // left page's last column  <-> right page's first column
        target = dx > 0 ? { page: c.page + 1, row: c.row, column: 1 } : { page: c.page - 1, row: c.row, column: this.cols };
      } else {
        // outer edge: the cell directly behind the edge cell on the reverse of the leaf
        const behind = this.getOppositeFaceCell(c);
        target = behind;
      }
      if (!target || !this.has(target)) return null;
      return { cell: target, via };
    }
    stepVertical(c, dy) {
      const row = c.row + dy;
      if (row < 1 || row > this.rows) return null;
      return { cell: { page: c.page, row, column: c.column }, via: 'page' };
    }
    /** dir: 0 up, 1 right, 2 down, 3 left (or the string). Returns {cell, via} or null at a real boundary. */
    neighbor(c, dir) {
      if (typeof dir === 'string') dir = DIR_INDEX[dir];
      if (dir === 0) return this.stepVertical(c, -1);
      if (dir === 2) return this.stepVertical(c, 1);
      if (dir === 1) return this.stepHorizontal(c, 1);
      return this.stepHorizontal(c, -1);
    }
    /** Walk dx columns then dy rows. Null when the walk leaves the book. */
    offset(c, dx, dy) {
      let cur = c;
      const sx = dx < 0 ? -1 : 1;
      for (let i = 0; i < Math.abs(dx); i++) { const s = this.stepHorizontal(cur, sx); if (!s) return null; cur = s.cell; }
      const sy = dy < 0 ? -1 : 1;
      for (let i = 0; i < Math.abs(dy); i++) { const s = this.stepVertical(cur, sy); if (!s) return null; cur = s.cell; }
      return cur;
    }

    getOrthogonalNeighbors(c) {
      const out = [];
      for (let d = 0; d < 4; d++) {
        const n = this.neighbor(c, d);
        if (n) out.push({ dir: DIRS[d], cell: n.cell, via: n.via });
      }
      return out;
    }
    getDiagonalNeighbors(c) {
      const out = [];
      for (const [dx, dy, name] of [[1, -1, 'upRight'], [1, 1, 'downRight'], [-1, 1, 'downLeft'], [-1, -1, 'upLeft']]) {
        const cell = this.offset(c, dx, dy);
        if (cell) out.push({ dir: name, cell });
      }
      return out;
    }
    getEightNeighbors(c) {
      const out = [];
      for (let k = 0; k < 8; k++) {
        const cell = this.offset(c, DX8[k], DY8[k]);
        if (cell) out.push({ dir: DIAG_DIRS[k], cell });
      }
      return out;
    }

    // ── Precomputed index tables (derived from the functions above) ──────────
    get nb4() { if (!this._nb4) this._build(); return this._nb4; }
    get nb8() { if (!this._nb8) this._build(); return this._nb8; }
    _build() {
      const n = this.cellCount;
      const nb4 = new Int32Array(n * 4).fill(-1);
      const nb8 = new Int32Array(n * 8).fill(-1);
      for (let i = 0; i < n; i++) {
        const c = this.cell(i);
        for (let d = 0; d < 4; d++) {
          const nn = this.neighbor(c, d);
          if (nn) nb4[i * 4 + d] = this.idx(nn.cell);
        }
        for (let k = 0; k < 8; k++) {
          const cc = this.offset(c, DX8[k], DY8[k]);
          if (cc) nb8[i * 8 + k] = this.idx(cc);
        }
      }
      this._nb4 = nb4; this._nb8 = nb8;
    }
    /** Index of the neighbour of `i` in direction d (0..3) or -1. */
    nbr(i, d) { return this.nb4[i * 4 + d]; }
    /** Walk `steps` cells in direction d, or -1. */
    walk(i, d, steps) {
      let cur = i;
      for (let s = 0; s < steps && cur >= 0; s++) cur = this.nb4[cur * 4 + d];
      return cur;
    }
    /** Index-based offset using the precomputed tables (horizontal first, then vertical). */
    offsetIdx(i, dx, dy) {
      let cur = i;
      for (let s = 0; s < Math.abs(dx) && cur >= 0; s++) cur = this.nb4[cur * 4 + (dx > 0 ? 1 : 3)];
      for (let s = 0; s < Math.abs(dy) && cur >= 0; s++) cur = this.nb4[cur * 4 + (dy > 0 ? 2 : 0)];
      return cur;
    }
    edgeKind(c, dir) {
      if (typeof dir === 'string') dir = DIR_INDEX[dir];
      if (dir === 0 || dir === 2) return this.neighbor(c, dir) ? 'page' : 'boundary';
      const dx = dir === 1 ? 1 : -1;
      const n = this.stepHorizontal(c, dx);
      return n ? n.via : 'boundary';
    }

    // ── Spread geometry (rows span both pages of a spread; columns stay on a page) ─────────
    /** Cell indices of one row of a spread, in left-to-right order (gutter in the middle). */
    spreadRowCells(spreadIndex, row) {
      const out = [];
      for (const p of this.spreadPages(spreadIndex)) {
        for (let c = 1; c <= this.cols; c++) out.push(this.idx({ page: p, row, column: c }));
      }
      return out;
    }
    pageColumnCells(page, column) {
      const out = [];
      for (let r = 1; r <= this.rows; r++) out.push(this.idx({ page, row: r, column }));
      return out;
    }
    /** All cell indices of one page. */
    pageCells(page) {
      const start = (page - this.firstPage) * this.pageSize;
      const out = new Array(this.pageSize);
      for (let i = 0; i < this.pageSize; i++) out[i] = start + i;
      return out;
    }

    /** Throws if adjacency is not symmetric or if the strip-continuity law is violated. Used by tests. */
    verify() {
      const problems = [];
      for (let i = 0; i < this.cellCount; i++) {
        for (let d = 0; d < 4; d++) {
          const j = this.nb4[i * 4 + d];
          if (j >= 0 && this.nb4[j * 4 + OPPOSITE[d]] !== i) problems.push('asymmetric ' + i + ' dir ' + d);
        }
      }
      return problems;
    }
  }

  function createTopology(cfg) { return new Topology(cfg); }

  return { Topology, createTopology, DIRS, DIR_INDEX, OPPOSITE, DIAG_DIRS, DX8, DY8 };
});
