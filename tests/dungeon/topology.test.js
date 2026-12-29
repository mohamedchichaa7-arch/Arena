'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { DD } = require('./helpers');

const T = cfg => new DD.Topology(cfg);
const C = (page, row, column) => ({ page, row, column });
const keysOf = (t, list) => list.map(n => t.key(n.cell)).sort();
const K = (t, ...cells) => cells.map(c => t.key(c)).sort();
const nbCell = (t, c, dir) => { const n = t.neighbor(c, dir); return n ? n.cell : null; };
const DIRS = ['up', 'right', 'down', 'left'];
const OPP = { up: 'down', down: 'up', left: 'right', right: 'left' };

const six = T({ pages: 6, rows: 4 });       // p1 | p2 p3 | p4 p5 | p6
const full = T({ pages: 90 });              // default 30 rows x 8 columns

describe('topology: page parity, leaves and spreads', () => {
  it('odd pages are right-hand pages, even pages left-hand pages', () => {
    for (let p = 1; p <= 90; p++) assert.equal(full.getPageSide(p), p % 2 ? 'right' : 'left', 'page ' + p);
  });

  it('a leaf holds an odd front page and the following even back page', () => {
    assert.deepEqual(six.getPhysicalLeaf(1), { leaf: 1, front: 1, back: 2, face: 'front', frontExists: true, backExists: true });
    assert.deepEqual(six.getPhysicalLeaf(2), { leaf: 1, front: 1, back: 2, face: 'back', frontExists: true, backExists: true });
    assert.deepEqual(six.getPhysicalLeaf(3), { leaf: 2, front: 3, back: 4, face: 'front', frontExists: true, backExists: true });
    assert.equal(six.getPhysicalLeaf(5).leaf, 3);
    assert.equal(six.getPhysicalLeaf(6).face, 'back');
    assert.deepEqual([full.getPhysicalLeaf(89).leaf, full.getPhysicalLeaf(89).face, full.getPhysicalLeaf(90).leaf, full.getPhysicalLeaf(90).face], [45, 'front', 45, 'back']);
  });

  it('reports leaf faces that are missing at the ends of a book', () => {
    const odd = T({ pages: 5, rows: 3 });              // last page 5 is a lone front face
    assert.equal(odd.getPhysicalLeaf(5).backExists, false);
    assert.equal(odd.getPhysicalLeaf(4).frontExists, true);
    const startsAtTwo = T({ pages: 3, rows: 3, firstPage: 2 });
    assert.equal(startsAtTwo.getPhysicalLeaf(2).frontExists, false);
    assert.equal(startsAtTwo.getPhysicalLeaf(2).backExists, true);
  });

  it('spreads pair (2s, 2s+1); page 1 is a lone right page', () => {
    assert.deepEqual(six.getSpread(1), { index: 0, left: null, right: 1, pages: [1] });
    assert.deepEqual(six.getSpread(2), { index: 1, left: 2, right: 3, pages: [2, 3] });
    assert.deepEqual(six.getSpread(3), { index: 1, left: 2, right: 3, pages: [2, 3] });
    assert.deepEqual(six.getSpread(4).pages, [4, 5]);
    assert.equal(six.getSpread(5).index, 2);
  });

  it('an even last page is a lone left page; an odd last page closes a normal spread', () => {
    assert.deepEqual(six.getSpread(6), { index: 3, left: 6, right: null, pages: [6] });
    const odd = T({ pages: 5, rows: 3 });
    assert.deepEqual(odd.getSpread(5).pages, [4, 5]);
    assert.equal(odd.spreadCount(), 3);
  });

  it('counts spreads for several book sizes and first pages', () => {
    assert.equal(six.spreadCount(), 4);
    assert.equal(T({ pages: 2, rows: 3 }).spreadCount(), 2);              // p1 | p2
    assert.equal(T({ pages: 2, rows: 3, firstPage: 2 }).spreadCount(), 1); // p2 p3
    assert.equal(full.spreadCount(), 46);
    assert.deepEqual([full.firstSpread(), full.lastSpread()], [0, 45]);
    assert.deepEqual(full.spreadPages(45), [90]);
    assert.deepEqual(full.spreadPages(46), []);
  });

  it('spread of a book that starts on a left page', () => {
    const t = T({ pages: 1, rows: 3, firstPage: 2 });
    assert.deepEqual(t.getSpread(2), { index: 1, left: 2, right: null, pages: [2] });
  });

  it('rejects impossible dimensions and applies the documented defaults', () => {
    assert.throws(() => T({ pages: 0 }));
    assert.throws(() => T({ pages: 2, rows: 0 }));
    assert.throws(() => T({ pages: 2, firstPage: 0 }));
    assert.deepEqual([full.rows, full.cols, full.firstPage, full.lastPage, full.cellCount], [30, 8, 1, 90, 90 * 30 * 8]);
  });
});

describe('topology: gutter adjacency', () => {
  it('right column of a left page touches the left column of the right page on the same row', () => {
    for (let r = 1; r <= 4; r++) {
      for (const [l, rt] of [[2, 3], [4, 5]]) {
        assert.deepEqual(nbCell(six, C(l, r, 8), 'right'), C(rt, r, 1));
        assert.deepEqual(nbCell(six, C(rt, r, 1), 'left'), C(l, r, 8));
        assert.equal(six.neighbor(C(l, r, 8), 'right').via, 'gutter');
        assert.equal(six.neighbor(C(rt, r, 1), 'left').via, 'gutter');
      }
    }
  });

  it('the left column of a right page does NOT touch the mirrored cell of its own leaf', () => {
    // p3 is the front of leaf 2; its left neighbour is across the gutter (p2 c8), never p4 c8
    assert.deepEqual(nbCell(six, C(3, 2, 1), 'left'), C(2, 2, 8));
    assert.notDeepEqual(nbCell(six, C(3, 2, 1), 'left'), C(4, 2, 8));
  });

  it('works for books that do not start on page 1', () => {
    const t = T({ pages: 4, rows: 3, firstPage: 4 });
    assert.deepEqual(nbCell(t, C(4, 3, 8), 'right'), C(5, 3, 1));
    assert.deepEqual(nbCell(t, C(7, 1, 1), 'left'), C(6, 1, 8));
  });
});

describe('topology: outer-edge adjacency and the mirrored column mapping', () => {
  it('the free edge of a sheet joins the right edge of the front face to the left edge of the back face', () => {
    for (let r = 1; r <= 4; r++) {
      for (const [front, back] of [[1, 2], [3, 4], [5, 6]]) {
        assert.deepEqual(nbCell(six, C(front, r, 8), 'right'), C(back, r, 1), 'front ' + front);
        assert.deepEqual(nbCell(six, C(back, r, 1), 'left'), C(front, r, 8), 'back ' + back);
        assert.equal(six.neighbor(C(front, r, 8), 'right').via, 'outer');
        assert.equal(six.neighbor(C(back, r, 1), 'left').via, 'outer');
      }
    }
  });

  it('getOppositeFaceCell mirrors the column (front c <-> back 9-c) and keeps the row', () => {
    for (let c = 1; c <= 8; c++) {
      assert.deepEqual(six.getOppositeFaceCell(C(3, 2, c)), C(4, 2, 9 - c));
      assert.deepEqual(six.getOppositeFaceCell(C(4, 2, c)), C(3, 2, 9 - c));
    }
    assert.deepEqual(six.getOppositeFaceCell(C(1, 3, 3)), C(2, 3, 6));
    assert.deepEqual(six.getOppositeFaceCell(C(5, 1, 8)), C(6, 1, 1));
  });

  it('getOppositeFaceCell is an involution on every cell of a book and swaps parity', () => {
    for (let i = 0; i < six.cellCount; i++) {
      const c = six.cell(i), o = six.getOppositeFaceCell(c);
      assert.ok(o, 'cell ' + i);
      assert.notEqual(o.page % 2, c.page % 2);
      assert.equal(six.getPhysicalLeaf(o.page).leaf, six.getPhysicalLeaf(c.page).leaf);
      assert.deepEqual(six.getOppositeFaceCell(o), c);
    }
  });

  it('the opposite face is null when the leaf has only one face in the book', () => {
    assert.equal(T({ pages: 5, rows: 3 }).getOppositeFaceCell(C(5, 1, 1)), null);
    assert.equal(T({ pages: 3, rows: 3, firstPage: 2 }).getOppositeFaceCell(C(2, 1, 1)), null);
  });

  it('crossing the outer edge uses the cell directly behind, not the same column number', () => {
    // p3 c8 is the free edge of the front face; the cell behind it is p4 c1
    assert.deepEqual(nbCell(six, C(3, 2, 8), 'right'), C(4, 2, 1));
    assert.notDeepEqual(nbCell(six, C(3, 2, 8), 'right'), C(4, 2, 8));
    assert.deepEqual(six.getOppositeFaceCell(C(3, 2, 7)), C(4, 2, 2));
  });
});

describe('topology: real boundaries', () => {
  it('has nothing left of the first page and nothing right of the last page', () => {
    assert.equal(six.neighbor(C(1, 2, 1), 'left'), null);
    assert.equal(six.neighbor(C(6, 2, 8), 'right'), null);                       // even last page (lone left page)
    assert.equal(T({ pages: 5, rows: 3 }).neighbor(C(5, 2, 8), 'right'), null);  // odd last page (back face missing)
    assert.equal(six.edgeKind(C(1, 2, 1), 'left'), 'boundary');
    assert.equal(six.edgeKind(C(6, 2, 8), 'right'), 'boundary');
  });

  it('has nothing above row 1 or below the last row', () => {
    for (let p = 1; p <= 6; p++) {
      assert.equal(six.neighbor(C(p, 1, 4), 'up'), null);
      assert.equal(six.neighbor(C(p, 4, 4), 'down'), null);
      assert.equal(six.edgeKind(C(p, 1, 4), 'up'), 'boundary');
    }
  });

  it('the first page is joined to the rest only through its free edge (its col 8)', () => {
    assert.deepEqual(nbCell(six, C(1, 2, 8), 'right'), C(2, 2, 1));
    assert.equal(six.getOrthogonalNeighbors(C(1, 2, 1)).some(n => n.dir === 'left'), false);
  });

  it('a book that starts on an even page has a boundary at that page\'s free edge', () => {
    const t = T({ pages: 2, rows: 3, firstPage: 2 });
    assert.equal(t.neighbor(C(2, 2, 1), 'left'), null);                         // would be the outer edge to page 1
    assert.deepEqual(nbCell(t, C(2, 2, 8), 'right'), C(3, 2, 1));
    assert.equal(t.neighbor(C(3, 2, 8), 'right'), null);
  });
});

describe('topology: orthogonal, diagonal and eight-neighbours', () => {
  it('an interior cell has 4 orthogonal, 4 diagonal and 8 total neighbours on its page', () => {
    const c = C(3, 2, 4);
    assert.deepEqual(keysOf(six, six.getOrthogonalNeighbors(c)), K(six, C(3, 1, 4), C(3, 3, 4), C(3, 2, 3), C(3, 2, 5)));
    assert.deepEqual(keysOf(six, six.getDiagonalNeighbors(c)), K(six, C(3, 1, 3), C(3, 1, 5), C(3, 3, 3), C(3, 3, 5)));
    assert.equal(six.getEightNeighbors(c).length, 8);
  });

  it('eight neighbours across the gutter', () => {
    assert.deepEqual(keysOf(six, six.getEightNeighbors(C(2, 2, 8))), K(six,
      C(2, 1, 7), C(2, 2, 7), C(2, 3, 7), C(2, 1, 8), C(2, 3, 8), C(3, 1, 1), C(3, 2, 1), C(3, 3, 1)));
    assert.deepEqual(keysOf(six, six.getEightNeighbors(C(3, 2, 1))), K(six,
      C(3, 1, 2), C(3, 2, 2), C(3, 3, 2), C(3, 1, 1), C(3, 3, 1), C(2, 1, 8), C(2, 2, 8), C(2, 3, 8)));
  });

  it('diagonals cross the gutter onto the adjacent row of the facing page', () => {
    const d = Object.fromEntries(six.getDiagonalNeighbors(C(2, 2, 8)).map(n => [n.dir, n.cell]));
    assert.deepEqual(d.upRight, C(3, 1, 1));
    assert.deepEqual(d.downRight, C(3, 3, 1));
    assert.deepEqual(d.upLeft, C(2, 1, 7));
    assert.deepEqual(d.downLeft, C(2, 3, 7));
  });

  it('eight neighbours across an outer edge (front side and back side)', () => {
    assert.deepEqual(keysOf(six, six.getEightNeighbors(C(3, 2, 8))), K(six,
      C(3, 1, 7), C(3, 2, 7), C(3, 3, 7), C(3, 1, 8), C(3, 3, 8), C(4, 1, 1), C(4, 2, 1), C(4, 3, 1)));
    assert.deepEqual(keysOf(six, six.getEightNeighbors(C(4, 2, 1))), K(six,
      C(4, 1, 2), C(4, 2, 2), C(4, 3, 2), C(4, 1, 1), C(4, 3, 1), C(3, 1, 8), C(3, 2, 8), C(3, 3, 8)));
  });

  it('corner cells at the real boundaries have fewer neighbours', () => {
    assert.equal(six.getOrthogonalNeighbors(C(1, 1, 1)).length, 2);
    assert.equal(six.getEightNeighbors(C(1, 1, 1)).length, 3);
    assert.equal(six.getOrthogonalNeighbors(C(6, 4, 8)).length, 2);
    assert.equal(six.getEightNeighbors(C(6, 4, 8)).length, 3);
    assert.deepEqual(keysOf(six, six.getEightNeighbors(C(6, 4, 8))), K(six, C(6, 3, 8), C(6, 4, 7), C(6, 3, 7)));
  });

  it('corner cells that touch an outer edge keep the neighbours behind the edge', () => {
    // p1 c8 row 1 is a top corner of the first page but continues onto p2
    assert.deepEqual(keysOf(six, six.getOrthogonalNeighbors(C(1, 1, 8))), K(six, C(1, 1, 7), C(1, 2, 8), C(2, 1, 1)));
    assert.deepEqual(keysOf(six, six.getDiagonalNeighbors(C(1, 1, 8))), K(six, C(1, 2, 7), C(2, 2, 1)));
    assert.deepEqual(keysOf(six, six.getEightNeighbors(C(3, 4, 8))), K(six,
      C(3, 3, 7), C(3, 4, 7), C(3, 3, 8), C(4, 3, 1), C(4, 4, 1)));
    // gutter corner on the top row
    assert.deepEqual(keysOf(six, six.getEightNeighbors(C(2, 1, 8))), K(six, C(2, 1, 7), C(2, 2, 7), C(2, 2, 8), C(3, 1, 1), C(3, 2, 1)));
  });

  it('orthogonal neighbours report the kind of edge crossed', () => {
    const byDir = c => Object.fromEntries(six.getOrthogonalNeighbors(c).map(n => [n.dir, n.via]));
    assert.deepEqual(byDir(C(2, 2, 8)), { up: 'page', down: 'page', left: 'page', right: 'gutter' });
    assert.deepEqual(byDir(C(3, 2, 8)), { up: 'page', down: 'page', left: 'page', right: 'outer' });
    assert.deepEqual(byDir(C(4, 2, 1)), { up: 'page', down: 'page', left: 'outer', right: 'page' });
    assert.deepEqual(byDir(C(5, 2, 1)), { up: 'page', down: 'page', left: 'gutter', right: 'page' });
  });
});

describe('topology: symmetry and strip continuity', () => {
  it('verify() reports no asymmetric adjacency', () => {
    assert.deepEqual(six.verify(), []);
    assert.deepEqual(full.verify(), []);
    assert.deepEqual(T({ pages: 5, rows: 3, firstPage: 2 }).verify(), []);
    assert.deepEqual(T({ pages: 2, rows: 7, cols: 7 }).verify(), []);
  });

  it('neighbor(neighbor(c, d), opposite(d)) === c for every cell and direction of a 6-page book', () => {
    for (let i = 0; i < six.cellCount; i++) {
      const c = six.cell(i);
      for (const d of DIRS) {
        const n = six.neighbor(c, d);
        if (!n) continue;
        const back = six.neighbor(n.cell, OPP[d]);
        assert.ok(back, six.key(c) + ' ' + d);
        assert.deepEqual(back.cell, c, six.key(c) + ' ' + d);
      }
    }
  });

  it('the precomputed nb4 / nb8 tables agree with the neighbour functions', () => {
    for (let i = 0; i < six.cellCount; i++) {
      const c = six.cell(i);
      const o = six.getOrthogonalNeighbors(c).map(n => six.idx(n.cell)).sort((a, b) => a - b);
      const tab = Array.from(six.nb4.slice(i * 4, i * 4 + 4)).filter(j => j >= 0).sort((a, b) => a - b);
      assert.deepEqual(tab, o, 'nb4 of ' + six.key(c));
      const e = six.getEightNeighbors(c).map(n => six.idx(n.cell)).sort((a, b) => a - b);
      assert.deepEqual(Array.from(six.nb8.slice(i * 8, i * 8 + 8)).filter(j => j >= 0).sort((a, b) => a - b), e, 'nb8 of ' + six.key(c));
    }
  });

  it('eight-neighbourhood is symmetric', () => {
    for (let i = 0; i < six.cellCount; i++) {
      for (const n of six.getEightNeighbors(six.cell(i))) {
        const back = six.getEightNeighbors(n.cell).map(m => six.idx(m.cell));
        assert.ok(back.includes(i), six.key(six.cell(i)) + ' vs ' + six.key(n.cell));
      }
    }
  });

  it('every row is one continuous strip: p1c1..p1c8, p2c1..p2c8, ... p6c8', () => {
    for (let r = 1; r <= 4; r++) {
      let cur = C(1, r, 1);
      for (let k = 1; k < 48; k++) {
        const n = six.neighbor(cur, 'right');
        assert.ok(n, 'strip ends early at step ' + k);
        assert.deepEqual(n.cell, C(1 + Math.floor(k / 8), r, (k % 8) + 1), 'row ' + r + ' step ' + k);
        cur = n.cell;
      }
      assert.equal(six.neighbor(cur, 'right'), null);
    }
  });

  it('walking left from the last cell retraces the strip', () => {
    let cur = C(6, 3, 8);
    for (let k = 47; k > 0; k--) cur = nbCell(six, cur, 'left');
    assert.deepEqual(cur, C(1, 3, 1));
    assert.equal(six.neighbor(cur, 'left'), null);
  });

  it('every adjacent pair of pages is connected on all rows by exactly one kind of edge', () => {
    for (let p = 1; p < 6; p++) {
      const kind = p % 2 === 0 ? 'gutter' : 'outer';
      for (let r = 1; r <= 4; r++) assert.equal(six.edgeKind(C(p, r, 8), 'right'), kind, 'p' + p + '->p' + (p + 1));
    }
  });
});

describe('topology: offset, ids, keys and edge kinds', () => {
  it('offset walks columns across page edges, then rows', () => {
    assert.deepEqual(six.offset(C(2, 2, 7), 2, 1), C(3, 3, 1));       // gutter
    assert.deepEqual(six.offset(C(3, 2, 7), 3, 0), C(4, 2, 2));       // outer edge
    assert.deepEqual(six.offset(C(4, 3, 2), -3, -2), C(3, 1, 7));
    assert.deepEqual(six.offset(C(3, 2, 1), -2, 0), C(2, 2, 7));
    assert.deepEqual(six.offset(C(2, 2, 2), 0, 0), C(2, 2, 2));
    assert.deepEqual(six.offset(C(1, 1, 1), 16, 3), C(3, 4, 1));
  });

  it('offset returns null when it leaves the book', () => {
    assert.equal(six.offset(C(1, 2, 2), -2, 0), null);
    assert.equal(six.offset(C(6, 2, 7), 2, 0), null);
    assert.equal(six.offset(C(3, 3, 3), 0, 2), null);
    assert.equal(six.offset(C(3, 2, 3), 0, -2), null);
  });

  it('index <-> cell <-> key round trips for every cell', () => {
    for (let i = 0; i < six.cellCount; i++) {
      const c = six.cell(i);
      assert.equal(six.idx(c), i);
      assert.deepEqual(six.parseKey(six.key(c)), c);
      assert.equal(six.pageOfIdx(i), c.page);
      assert.equal(six.rowOfIdx(i), c.row);
      assert.equal(six.colOfIdx(i), c.column);
    }
  });

  it('uses the documented index formula and key format', () => {
    const t = T({ pages: 3, rows: 5, firstPage: 2 });
    assert.equal(t.idx(C(2, 1, 1)), 0);
    assert.equal(t.idx(C(2, 3, 4)), 2 * 8 + 3);
    assert.equal(t.idx(C(3, 2, 5)), (1 * 5 + 1) * 8 + 4);
    assert.equal(t.idx(C(4, 5, 8)), t.cellCount - 1);
    assert.equal(t.key(C(12, 5, 3)), 'p12r05c3');
    assert.equal(t.key(C(3, 14, 1)), 'p3r14c1');
    assert.deepEqual(t.parseKey('p12r05c3'), C(12, 5, 3));
    assert.equal(t.parseKey('nonsense'), null);
  });

  it('rejects cells outside the book', () => {
    const t = T({ pages: 2, rows: 5, firstPage: 2 });
    assert.throws(() => t.idx(C(1, 1, 1)), RangeError);
    assert.throws(() => t.idx(C(2, 6, 1)), RangeError);
    assert.throws(() => t.idx(C(2, 1, 9)), RangeError);
    assert.equal(t.has(C(3, 5, 8)), true);
    assert.equal(t.has(C(4, 1, 1)), false);
    assert.equal(t.has(C(2, 0, 1)), false);
  });

  it('edgeKind classifies page, gutter, outer and boundary edges', () => {
    assert.equal(six.edgeKind(C(3, 2, 4), 'right'), 'page');
    assert.equal(six.edgeKind(C(2, 2, 8), 'right'), 'gutter');
    assert.equal(six.edgeKind(C(3, 2, 1), 'left'), 'gutter');
    assert.equal(six.edgeKind(C(3, 2, 8), 'right'), 'outer');
    assert.equal(six.edgeKind(C(4, 2, 1), 'left'), 'outer');
    assert.equal(six.edgeKind(C(1, 2, 1), 'left'), 'boundary');
    assert.equal(six.edgeKind(C(3, 1, 3), 'up'), 'boundary');
    assert.equal(six.edgeKind(C(3, 2, 3), 'down'), 'page');
  });

  it('row, column and page helpers list cells in reading order', () => {
    const row = six.spreadRowCells(1, 2).map(i => six.key(six.cell(i)));
    assert.deepEqual(row.slice(0, 2), ['p2r02c1', 'p2r02c2']);
    assert.deepEqual(row.slice(7, 9), ['p2r02c8', 'p3r02c1']);
    assert.equal(row.length, 16);
    assert.equal(six.spreadRowCells(0, 1).length, 8);                 // lone first page
    assert.equal(six.spreadRowCells(3, 1).length, 8);                 // lone last page
    assert.deepEqual(six.pageColumnCells(3, 5).map(i => six.cell(i).row), [1, 2, 3, 4]);
    assert.equal(six.pageCells(4).length, 32);
    assert.ok(six.pageCells(4).every(i => six.pageOfIdx(i) === 4));
  });
});

describe('topology: sandbox books (single page, custom size)', () => {
  for (const firstPage of [1, 2]) {
    it('1 page, 7x7, first page ' + firstPage + ': every page edge is a real boundary', () => {
      const t = T({ pages: 1, rows: 7, cols: 7, firstPage });
      assert.equal(t.cellCount, 49);
      for (let r = 1; r <= 7; r++) {
        assert.equal(t.neighbor(C(firstPage, r, 1), 'left'), null, 'left edge row ' + r);
        assert.equal(t.neighbor(C(firstPage, r, 7), 'right'), null, 'right edge row ' + r);
      }
      assert.equal(t.edgeKind(C(firstPage, 3, 1), 'left'), 'boundary');
      assert.equal(t.getOppositeFaceCell(C(firstPage, 3, 2)), null);
      assert.equal(t.getEightNeighbors(C(firstPage, 1, 1)).length, 3);
      assert.equal(t.getEightNeighbors(C(firstPage, 4, 4)).length, 8);
      assert.deepEqual(t.verify(), []);
    });
  }

  it('page parity follows firstPage: page 1 is a right page, page 2 a left page', () => {
    assert.equal(T({ pages: 1, rows: 7, cols: 7, firstPage: 1 }).getPageSide(1), 'right');
    assert.equal(T({ pages: 1, rows: 7, cols: 7, firstPage: 2 }).getPageSide(2), 'left');
  });

  it('with 7 columns the mirror maps column c to 8-c and the edge cells still touch', () => {
    const t = T({ pages: 4, rows: 7, cols: 7 });
    assert.deepEqual(t.getOppositeFaceCell(C(3, 2, 2)), C(4, 2, 6));
    assert.deepEqual(nbCell(t, C(3, 5, 7), 'right'), C(4, 5, 1));
    assert.deepEqual(nbCell(t, C(2, 5, 7), 'right'), C(3, 5, 1));
    assert.deepEqual(nbCell(t, C(4, 1, 1), 'left'), C(3, 1, 7));
    assert.deepEqual(t.verify(), []);
  });

  it('a one-page book that starts on page 2 is a lone left page with no cell behind it', () => {
    const t = T({ pages: 1, rows: 3, firstPage: 2 });
    assert.deepEqual(t.getSpread(2).pages, [2]);
    assert.equal(t.getOrthogonalNeighbors(C(2, 2, 1)).length, 3);     // up, down, right
    assert.equal(t.getOrthogonalNeighbors(C(2, 2, 8)).length, 3);     // up, down, left
  });
});
