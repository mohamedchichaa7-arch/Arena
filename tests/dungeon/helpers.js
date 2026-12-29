'use strict';
/*
 * Test helpers for the dungeon engine. Everything here only uses the engine's public API.
 *
 * Position strings:   'p2r3c4'  (page 2, row 3, column 4)   |  'r3c4' (first page of the book)
 *   ranges expand:    'p2r3c1-4' = columns 1..4,  'p2r1-3c5' = rows 1..3.   Lists: separated by spaces or commas.
 * Strip tokens:       a cell type id ('wolf'), 'wolf*3' (repeat), 'n3' (Number 3) or '.' (leave untouched).
 *   `strip` walks along a ROW of the physical book (p1c8 -> p2c1 -> ... p3c8 -> p4c1): every page edge is a
 *   connection, so this arithmetic is independent of the engine's topology code.
 */
const assert = require('node:assert/strict');
const DD = require('../../public/dungeon/engine');

const ST = DD.ST;
const NAMES = ['SAFE', 'DEADLY', 'IMPASSABLE'];
const WANT = { safe: ST.SAFE, deadly: ST.DEADLY, impassable: ST.IMPASSABLE, blocked: ST.IMPASSABLE };

// Written from the official rules page (rule 1 and rule 2), not read from the registry.
const MONSTERS = ['skeleton', 'mummy', 'witch', 'ogre', 'troll', 'demon', 'cyclops', 'minotaur', 'spider', 'snake', 'zombie', 'medusa', 'wraith', 'dragon'];
const WEAKLINGS = ['goblin', 'imp', 'bandit', 'thief', 'cultist', 'kobold'];
const SPECIALS = ['rat', 'wolf', 'mimic', 'mage', 'orc', 'dwarf', 'vampire', 'giant', 'oracle', 'reaper', 'titan', 'chuck'];

const TOKEN = /^(?:p(\d+))?r(\d+)(?:-(\d+))?c(\d+)(?:-(\d+))?$/;

function expandSpec(spec, firstPage) {
  const out = [];
  for (const tok of String(spec).split(/[\s,]+/).filter(Boolean)) {
    const m = TOKEN.exec(tok);
    if (!m) throw new Error('Bad position "' + tok + '"');
    const page = m[1] == null ? firstPage : +m[1];
    const r0 = +m[2], r1 = m[3] == null ? r0 : +m[3];
    const c0 = +m[4], c1 = m[5] == null ? c0 : +m[5];
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) out.push({ page, row: r, column: c });
  }
  return out;
}

function rep(type, n) { return Array(n).fill(type).join(' '); }

function expandTokens(tokens) {
  const list = [];
  for (const tok of tokens.trim().split(/\s+/)) {
    const m = /^(.+)\*(\d+)$/.exec(tok);
    if (m) for (let k = 0; k < +m[2]; k++) list.push(m[1]); else list.push(tok);
  }
  return list;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Board {
  /** new Board({pages, rows?, cols?, firstPage?, local?, filler?}) or new Board(pages, rows) */
  constructor(opts, rows) {
    const o = typeof opts === 'number' ? { pages: opts, rows } : Object.assign({}, opts);
    if (o.rows == null) o.rows = 8;
    this.book = new DD.Book({ pages: o.pages, rows: o.rows, cols: o.cols, firstPage: o.firstPage, local: o.local });
    this.topo = this.book.topo;
    if (o.filler) this.fill(o.filler);
  }

  cells(spec) { return expandSpec(spec, this.topo.firstPage); }
  idxs(spec) {
    if (typeof spec === 'number') return [spec];
    if (Array.isArray(spec)) return spec.flatMap(s => this.idxs(s));
    return this.cells(spec).map(c => this.topo.idx(c));
  }
  idx(spec) {
    const a = this.idxs(spec);
    if (a.length !== 1) throw new Error('"' + spec + '" is not a single cell');
    return a[0];
  }
  pos(i) { const c = this.topo.cell(i); return 'p' + c.page + 'r' + c.row + 'c' + c.column; }
  typeOf(i) {
    const id = this.book.idAt(i);
    return id === 'number' ? 'n' + this.book.vals[i] : id;
  }

  _place(cell, tok) {
    if (/^n\d$/.test(tok)) this.book.setAt(cell, 'number', +tok[1]); else this.book.setAt(cell, tok);
  }
  put(spec, type, val) {
    for (const c of this.cells(spec)) { if (val === undefined) this._place(c, type); else this.book.setAt(c, type, val); }
    return this;
  }
  num(spec, n) { return this.put(spec, 'number', n); }
  /** Sets every still-empty cell to `type` (so call it before or after the interesting cells, it never overwrites). */
  fill(type) {
    for (let i = 0; i < this.book.n; i++) if (this.book.idAt(i) === 'empty') this.book.set(i, type);
    return this;
  }
  strip(start, tokens) {
    const t = this.topo, first = t.firstPage;
    const s = this.cells(start)[0];
    const k0 = (s.page - first) * t.cols + (s.column - 1);
    expandTokens(tokens).forEach((tok, i) => {
      if (tok === '.') return;
      const k = k0 + i;
      const cell = { page: first + Math.floor(k / t.cols), row: s.row, column: (k % t.cols) + 1 };
      if (!t.has(cell)) throw new Error('strip leaves the book at ' + JSON.stringify(cell));
      this._place(cell, tok);
    });
    return this;
  }
  /** Places text rows below each other (each row is a strip starting at the same column). */
  grid(start, lines) {
    const s = this.cells(start)[0];
    (Array.isArray(lines) ? lines : lines.trim().split('\n')).forEach((line, i) => {
      this.strip('p' + s.page + 'r' + (s.row + i) + 'c' + s.column, line.trim());
    });
    return this;
  }
  /** Places tokens downwards on one page. */
  down(start, tokens) {
    const s = this.cells(start)[0];
    expandTokens(tokens).forEach((tok, i) => {
      if (tok !== '.') this._place({ page: s.page, row: s.row + i, column: s.column }, tok);
    });
    return this;
  }

  // ── evaluation ────────────────────────────────────────────────
  act(a) {
    a = a || {};
    return {
      bows: this.idxs(a.bows || []), molotovs: this.idxs(a.molotovs || []),
      swordKills: this.idxs(a.swordKills || []), weapons: a.weapons || [],
    };
  }
  /** opts: {rules?, activation?} or the shorthand {bows, molotovs, swordKills, weapons} (position specs). */
  evalOpts(o) {
    o = o || {};
    const has = o.bows || o.molotovs || o.swordKills || o.weapons;
    return { rules: o.rules, activation: o.activation || (has ? this.act(o) : undefined) };
  }
  ev(o) { return DD.evaluate(this.book, this.evalOpts(o)); }
  state(spec, o) { return this.ev(o).state[this.idx(spec)]; }
  stateName(ev, spec) { return NAMES[ev.state[this.idx(spec)]]; }
  info(spec, o) { return this.ev(o).info(this.idx(spec)); }

  /** Asserts the state of every listed cell. spec: {safe, deadly, impassable} -> position lists. Returns the evaluation. */
  check(ev, spec) {
    for (const key of Object.keys(spec)) {
      if (!(key in WANT)) throw new Error('Unknown expectation "' + key + '"');
      for (const i of this.idxs(spec[key])) {
        assert.equal(NAMES[ev.state[i]], NAMES[WANT[key]], this.pos(i) + ' [' + this.typeOf(i) + '] should be ' + NAMES[WANT[key]]);
      }
    }
    return ev;
  }
  expect(spec, o) { return this.check(this.ev(o), spec); }
  /** Asserts `before` on the plain book, then `after` once the path has activated the items in `o`. */
  beforeAfter(before, after, o) { this.expect(before); return this.expect(after, o); }

  // ── path sessions ─────────────────────────────────────────────
  path(entrance, exit, o) {
    return new DD.PathSession(this.book, { entrance: this.idx(entrance), exit: this.idx(exit), rules: o && o.rules });
  }
  /** Steps through every listed cell and asserts each step is accepted. */
  go(sess, spec) {
    for (const i of this.idxs(spec)) {
      const r = sess.tryStep(i);
      assert.equal(r.ok, true, 'step onto ' + this.pos(i) + ' [' + this.typeOf(i) + '] was refused: ' + (r.reason || ''));
    }
    return sess;
  }
  /** Tries one step and returns the raw result. */
  try(sess, spec) { return sess.tryStep(this.idx(spec)); }
  cellsOf(sess) { return sess.cells.map(i => this.pos(i)); }
}

const board = (o, rows) => new Board(o, rows);
/** One full spread: page 2 (left) | page 3 (right). */
const spread = (rows, extra) => new Board(Object.assign({ firstPage: 2, pages: 2, rows: rows || 8 }, extra));

module.exports = { DD, ST, NAMES, Board, board, spread, rep, mulberry32, expandSpec, MONSTERS, WEAKLINGS, SPECIALS };
