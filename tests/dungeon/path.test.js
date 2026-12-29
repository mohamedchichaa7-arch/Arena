'use strict';
/*
 * PathSession tests. Moves are judged from the rules page: orthogonal steps onto safe cells only; Bridge hop (rule 15),
 * Tunnel (18), Mask (24), Sword (23), Bow (22), Molotov (25) and the Boss weapons (L2) act through the path itself.
 */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { DD, ST, board, spread, mulberry32 } = require('./helpers');

const types = s => s.legalMoves().map(m => m.type).sort();
const without = id => DD.ALL_RULE_IDS.filter(r => r !== id);
const ids = (b, spec) => b.idxs(spec);

describe('path: normal movement', () => {
  it('walks orthogonally from the entrance to the exit and completes there', () => {
    const b = spread(4), s = b.path('p2r1c1', 'p2r1c4');
    assert.equal(s.length, 1);
    assert.equal(s.current, b.idx('p2r1c1'));
    assert.equal(s.complete, false);
    b.go(s, 'p2r1c2 p2r1c3');
    assert.equal(s.complete, false);
    const r = b.try(s, 'p2r1c4');
    assert.deepEqual([r.ok, r.move.type, s.complete], [true, 'step', true]);
    assert.deepEqual(b.cellsOf(s), ['p2r1c1', 'p2r1c2', 'p2r1c3', 'p2r1c4']);
  });

  it('refuses every step after the exit was reached', () => {
    const b = spread(4), s = b.path('p2r1c1', 'p2r1c2');
    b.go(s, 'p2r1c2');
    assert.equal(b.try(s, 'p2r1c3').ok, false);
    assert.deepEqual(s.legalMoves(), []);
    assert.equal(s.isStuck(), false);
  });

  it('moves down and up as well as sideways', () => {
    const b = spread(5), s = b.path('p2r1c1', 'p2r1c2');
    b.go(s, 'p2r2c1 p2r3c1 p2r3c2 p2r2c2');
    assert.equal(b.try(s, 'p2r1c2').ok, true);
    assert.equal(s.complete, true);
  });

  it('crosses the gutter in both directions', () => {
    const b = spread(3), s = b.path('p2r1c7', 'p2r2c8');
    b.go(s, 'p2r1c8 p3r1c1 p3r1c2 p3r2c2 p3r2c1 p2r2c8');
    assert.equal(s.complete, true);
  });

  it('crosses an outer edge in both directions through the cell behind the edge', () => {
    const b = board({ pages: 4, rows: 3 }), s = b.path('p3r1c7', 'p3r2c8');
    b.go(s, 'p3r1c8 p4r1c1 p4r1c2 p4r2c2 p4r2c1 p3r2c8');
    assert.equal(s.complete, true);
  });

  it('refuses the same-column cell behind an outer edge and diagonals, teleports and cells outside the book', () => {
    const b = board({ pages: 4, rows: 3 });
    let s = b.path('p3r1c8', 'p4r1c1');
    for (const to of ['p4r1c8', 'p4r2c8', 'p2r1c1', 'p3r3c8']) {                       // not adjacent: wrong column behind the edge, far cells
      const r = b.try(s, to);
      assert.deepEqual([r.ok, r.blocked], [false, true], to);
    }
    s = b.path('p3r2c2', 'p3r1c1');
    assert.equal(b.try(s, 'p3r3c3').ok, false);                                           // diagonal
    assert.equal(b.try(s, 'p3r1c1').blocked, true);                                       // diagonal again (exit is diagonal)
    assert.equal(s.tryStep(-1).blocked, true);
    assert.equal(s.tryStep(b.book.n).blocked, true);
    assert.equal(s.length, 1);
  });

  it('does not revisit cells', () => {
    const b = spread(4), s = b.path('p2r1c1', 'p2r4c4');
    b.go(s, 'p2r1c2 p2r2c2');
    const r = b.try(s, 'p2r1c2');
    assert.deepEqual([r.ok, r.blocked], [false, true]);
    assert.equal(b.try(s, 'p2r1c1').ok, false);
    assert.equal(s.length, 3);
  });
});

describe('path: deadly cells, Walls and other barriers', () => {
  it('a deadly cell is refused as a dead end and the path is unchanged', () => {
    const b = spread(4).put('p2r1c2', 'troll'), s = b.path('p2r1c1', 'p2r1c4');
    const r = b.try(s, 'p2r1c2');
    assert.deepEqual([r.ok, r.deadEnd], [false, true]);
    assert.ok(r.reason);
    assert.deepEqual(b.cellsOf(s), ['p2r1c1']);
  });

  it('every kind of deadly cell is a dead end (monster, deadly terrain, Lava neighbour, unlit Shadow, wrong Number)', () => {
    const b = spread(5).put('p2r1c2', 'troll').put('p2r2c1', 'spikes').put('p2r3c3', 'lava').put('p2r3c2', 'shadow').put('p2r2c3', 'n5');
    for (const [from, to] of [['p2r1c1', 'p2r1c2'], ['p2r1c1', 'p2r2c1'], ['p2r3c4', 'p2r3c3'], ['p2r3c1', 'p2r3c2'], ['p2r2c2', 'p2r2c3']]) {
      const r = b.try(b.path(from, 'p2r5c5'), to);
      assert.deepEqual([r.ok, r.deadEnd], [false, true], from + ' -> ' + to);
    }
  });

  it('a Wall is blocked (impassable), not a dead end', () => {
    const b = spread(4).put('p2r1c2', 'wall'), s = b.path('p2r1c1', 'p2r1c4');
    const r = b.try(s, 'p2r1c2');
    assert.deepEqual([r.ok, r.blocked, r.impassable, !!r.deadEnd], [false, true, true, false]);
  });

  it('a Titan band blocks movement like a Wall', () => {
    const b = board({ pages: 9, rows: 9 }).put('p4r5c3', 'titan'), s = b.path('p3r3c1', 'p3r9c1');
    const r = b.try(b.path('p3r3c1', 'p3r9c1'), 'p3r4c1');
    assert.deepEqual([r.ok, r.blocked], [false, true]);
    assert.equal(s.legalMoves().some(m => m.to === b.idx('p3r4c1')), false);
  });

  it('a petrified creature is impassable even if it was a harmless Weakling', () => {
    const b = spread(4, { local: { medusaSpreads: [1] } }).strip('p2r1c1', 'medusa . goblin').put('p2r3c2', 'goblin');
    const s = b.path('p2r2c3', 'p2r4c4');
    const r = b.try(s, 'p2r1c3');
    assert.deepEqual([r.ok, r.blocked, r.impassable], [false, true, true]);
    assert.equal(b.try(s, 'p2r3c3').ok, true);                                            // an unpetrified cell next to it is fine
    assert.equal(b.try(s, 'p2r3c2').ok, true);                                            // a Goblin outside the Medusa's lines
  });

  it('legalMoves lists exactly the steppable neighbours; isStuck when there are none', () => {
    const b = spread(4).put('p2r1c2', 'troll').put('p2r2c1', 'rubble');
    const s = b.path('p2r1c1', 'p2r4c4');
    assert.deepEqual(s.legalMoves(), [{ type: 'step', to: b.idx('p2r2c1') }]);
    assert.equal(s.isStuck(), false);
    b.put('p2r2c1', 'ogre');
    const t = b.path('p2r1c1', 'p2r4c4');
    assert.deepEqual(t.legalMoves(), []);
    assert.equal(t.isStuck(), true);
  });
});

describe('path: Bridge hop (rule 15)', () => {
  it('hops over exactly one deadly cell onto a safe cell, in all four directions', () => {
    for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
      const over = 'p2r' + (4 + dy) + 'c' + (4 + dx), land = 'p2r' + (4 + 2 * dy) + 'c' + (4 + 2 * dx);
      const b = spread(9).put('p2r4c4', 'bridge').put(over, 'spikes'), s = b.path('p2r4c4', land);
      assert.deepEqual(s.legalMoves().filter(m => m.type === 'bridge'), [{ type: 'bridge', to: b.idx(land), over: b.idx(over) }]);
      const r = b.try(s, land);
      assert.deepEqual([r.ok, r.move.type, s.complete], [true, 'bridge', true]);
      assert.deepEqual(b.cellsOf(s), ['p2r4c4', land]);                                   // the hopped cell is not part of the path
    }
  });

  it('can hop over a deadly monster too', () => {
    const b = spread(4).strip('p2r2c1', 'bridge troll goblin'), s = b.path('p2r2c1', 'p2r2c3');
    assert.equal(b.try(s, 'p2r2c3').move.type, 'bridge');
  });

  it('the landing cell must be safe', () => {
    const b = spread(4).strip('p2r2c1', 'bridge spikes troll'), s = b.path('p2r2c1', 'p2r2c4');
    assert.equal(b.try(s, 'p2r2c3').ok, false);
    assert.equal(types(s).includes('bridge'), false);
  });

  it('cannot hop two deadly cells, a Wall, or when the landing would be outside the book', () => {
    let b = spread(4).strip('p2r2c1', 'bridge spikes swamp rubble'), s = b.path('p2r2c1', 'p2r2c4');
    assert.equal(b.try(s, 'p2r2c3').ok, false);
    assert.equal(b.try(s, 'p2r2c4').ok, false);
    b = spread(4).strip('p2r2c1', 'bridge wall rubble'); s = b.path('p2r2c1', 'p2r2c3');
    assert.equal(b.try(s, 'p2r2c3').ok, false);
    b = spread(4).put('p2r2c1', 'bridge').put('p2r1c1', 'spikes'); s = b.path('p2r2c1', 'p2r4c4');
    assert.equal(types(s).includes('bridge'), false);                                     // up from row 2 would land above the book
  });

  it('only a Bridge hops: from any other cell the far side of a deadly cell is out of reach', () => {
    const b = spread(4).strip('p2r2c1', 'rubble spikes goblin'), s = b.path('p2r2c1', 'p2r2c3');
    assert.deepEqual([b.try(s, 'p2r2c3').ok, b.try(s, 'p2r2c3').blocked], [false, true]);
  });

  it('next to a safe cell the Bridge simply steps', () => {
    const b = spread(4).strip('p2r2c1', 'bridge rubble'), s = b.path('p2r2c1', 'p2r2c2');
    assert.deepEqual(s.legalMoves().map(m => m.type).filter(t => t === 'bridge'), []);
    assert.equal(b.try(s, 'p2r2c2').move.type, 'step');
  });

  it('hops across the gutter and across an outer edge (both directions)', () => {
    let b = spread(4).put('p2r3c8', 'bridge').put('p3r3c1', 'spikes');
    assert.equal(b.try(b.path('p2r3c8', 'p3r3c2'), 'p3r3c2').move.type, 'bridge');
    b = spread(4).put('p3r3c2', 'bridge').put('p3r3c1', 'spikes');
    assert.equal(b.try(b.path('p3r3c2', 'p2r3c8'), 'p2r3c8').move.type, 'bridge');
    b = board({ pages: 4, rows: 5 }).put('p3r3c8', 'bridge').put('p4r3c1', 'pit');
    assert.equal(b.try(b.path('p3r3c8', 'p4r3c2'), 'p4r3c2').move.type, 'bridge');
    b = board({ pages: 4, rows: 5 }).put('p4r3c2', 'bridge').put('p4r3c1', 'pit');
    assert.equal(b.try(b.path('p4r3c2', 'p3r3c8'), 'p3r3c8').move.type, 'bridge');       // behind the edge is p3 c8, not p3 c1
  });

  it('is disabled with rule 15', () => {
    const b = spread(4).strip('p2r2c1', 'bridge spikes goblin'), s = b.path('p2r2c1', 'p2r2c3', { rules: without(15) });
    assert.equal(b.try(s, 'p2r2c3').ok, false);
  });
});

describe('path: Tunnel transitions (rule 18)', () => {
  const tb = () => board({ pages: 4, rows: 6 }).put('p1r2c3', 'tunnel').put('p2r5c6', 'tunnel');

  it('steps from one Tunnel straight to its partner on the other face of the leaf', () => {
    const b = tb(), s = b.path('p1r2c2', 'p2r5c7');
    b.go(s, 'p1r2c3');
    assert.deepEqual(s.legalMoves().filter(m => m.type === 'tunnel'), [{ type: 'tunnel', to: b.idx('p2r5c6') }]);
    const r = b.try(s, 'p2r5c6');
    assert.deepEqual([r.ok, r.move.type], [true, 'tunnel']);
    b.go(s, 'p2r5c7');
    assert.equal(s.complete, true);
  });

  it('works from either side and only between the paired Tunnels', () => {
    const b = tb(), s = b.path('p2r5c5', 'p1r2c4');
    b.go(s, 'p2r5c6');
    assert.equal(b.try(s, 'p1r2c3').move.type, 'tunnel');
    const u = board({ pages: 4, rows: 6 }).put('p2r5c2', 'tunnel').put('p3r2c6', 'tunnel');   // different leaves: not partners
    assert.equal(u.try(u.path('p2r5c2', 'p3r2c7'), 'p3r2c6').blocked, true);
  });

  it('is refused when the partner is deadly, and cannot be reused', () => {
    const b = tb().put('p2r3c6', 'reaper');
    const s = b.path('p1r2c3', 'p2r5c7');
    assert.equal(b.try(s, 'p2r5c6').ok, false);
    assert.equal(types(s).includes('tunnel'), false);
    const c = tb(), t = c.path('p1r2c3', 'p2r5c7');
    c.go(t, 'p2r5c6');
    assert.equal(c.try(t, 'p1r2c3').ok, false);
  });

  it('a Bridge hop onto a deadly landing cell is reported as a dead end', () => {
    const h = spread(4).strip('p2r2c1', 'bridge spikes troll');
    const r = h.try(h.path('p2r2c1', 'p2r2c4'), 'p2r2c3');
    assert.deepEqual([r.ok, r.deadEnd], [false, true]);
  });

  it('a Tunnel step into a partner that another rule made deadly is reported as a dead end, not as "not adjacent"', () => {
    const b = tb().put('p2r3c6', 'reaper');
    assert.equal(b.try(b.path('p1r2c3', 'p2r5c7'), 'p2r5c6').deadEnd, true);
  });

  it('a path may combine a Tunnel, the gutter and an outer edge', () => {
    const b = tb(), cells = ['p1r2c2', 'p1r2c3', 'p2r5c6', 'p2r5c7', 'p2r5c8', 'p3r5c1', 'p3r5c2', 'p3r5c3', 'p3r5c4', 'p3r5c5', 'p3r5c6', 'p3r5c7', 'p3r5c8', 'p4r5c1'];
    const s = b.path(cells[0], cells[cells.length - 1]);
    assert.deepEqual(s.replay(b.idxs(cells)), { ok: true, complete: true });
    const v = DD.validatePath(b.book, { entrance: b.idx(cells[0]), exit: b.idx(cells[13]) }, b.idxs(cells));
    assert.deepEqual([v.ok, v.complete, v.length], [true, true, 14]);
  });
});

describe('path: Mask traversal (rule 24)', () => {
  it('from the Mask, enter a deadly creature, follow identical creatures (turning), leave onto a safe cell', () => {
    const b = spread(6).put('p2r3c1', 'mask').strip('p2r3c2', 'troll troll rubble'), s = b.path('p2r3c1', 'p2r3c5');
    assert.equal(b.try(s, 'p2r3c2').move.type, 'mask-enter');
    assert.equal(b.try(s, 'p2r3c3').move.type, 'mask-chain');
    assert.equal(s.complete, false);
    assert.equal(b.try(s, 'p2r3c4').move.type, 'mask-exit');
    b.go(s, 'p2r3c5');
    assert.equal(s.complete, true);
  });

  it('the chain may turn corners', () => {
    const b = spread(6).put('p2r3c1', 'mask').put('p2r3c2', 'troll').put('p2r4c2', 'troll').put('p2r4c3', 'troll'), s = b.path('p2r3c1', 'p2r4c4');
    assert.equal(b.try(s, 'p2r3c2').move.type, 'mask-enter');
    assert.equal(b.try(s, 'p2r4c2').move.type, 'mask-chain');
    assert.equal(b.try(s, 'p2r4c3').move.type, 'mask-chain');
    assert.equal(b.try(s, 'p2r4c4').move.type, 'mask-exit');
    assert.equal(s.complete, true);
  });

  it('a different creature in the chain is a dead end (a Troll cannot pass a Mummy)', () => {
    const b = spread(6).put('p2r3c1', 'mask').strip('p2r3c2', 'troll mummy'), s = b.path('p2r3c1', 'p2r3c5');
    b.go(s, 'p2r3c2');
    const r = b.try(s, 'p2r3c3');
    assert.deepEqual([r.ok, r.deadEnd], [false, true]);
  });

  it('only works at the Mask cell: a plain safe cell next to a monster does not allow entering it', () => {
    const b = spread(5).put('p2r3c1', 'mask').put('p2r2c1', 'rubble').put('p2r2c2', 'troll'), s = b.path('p2r3c1', 'p2r5c5');
    assert.equal(b.try(s, 'p2r2c1').move.type, 'step');
    assert.equal(b.try(s, 'p2r2c2').deadEnd, true);
  });

  it('the Mask only helps with deadly creatures: Spikes are refused, a Wall is blocked, a safe cell is a normal step', () => {
    const b = spread(5).put('p2r3c1', 'mask').put('p2r3c2', 'spikes').put('p2r2c1', 'wall').put('p2r4c1', 'rubble'), s = b.path('p2r3c1', 'p2r5c5');
    assert.equal(b.try(s, 'p2r3c2').deadEnd, true);
    assert.equal(b.try(s, 'p2r2c1').blocked, true);
    assert.equal(b.try(s, 'p2r4c1').move.type, 'step');
  });

  it('inside a chain only chain/exit moves exist, and deadly terrain stays forbidden', () => {
    const b = spread(5).put('p2r3c1', 'mask').strip('p2r3c2', 'troll spikes').put('p2r4c2', 'troll').put('p2r2c2', 'rubble'), s = b.path('p2r3c1', 'p2r5c5');
    b.go(s, 'p2r3c2');
    assert.deepEqual(types(s), ['mask-chain', 'mask-exit']);
    assert.equal(b.try(s, 'p2r3c3').deadEnd, true);
  });

  it('only enters creatures that are dangerous themselves: a harmless Goblin on a Lava-adjacent cell is refused, a Troll there is entered (ENGINE assumption 10)', () => {
    const goblin = spread(5).put('p2r3c1', 'mask').put('p2r3c2', 'goblin').put('p2r3c3', 'lava');
    const r = goblin.try(goblin.path('p2r3c1', 'p2r5c5'), 'p2r3c2');
    assert.deepEqual([r.ok, r.deadEnd], [false, true]);
    const troll = spread(5).put('p2r3c1', 'mask').put('p2r3c2', 'troll').put('p2r3c3', 'lava');
    assert.equal(troll.try(troll.path('p2r3c1', 'p2r5c5'), 'p2r3c2').move.type, 'mask-enter');
  });

  it('the Mask cannot cross the Boss', () => {
    const b = spread(6, { local: { bossPage: 3 } }).put('p3r3c1', 'mask').put('p3r3c2', 'boss');
    const r = b.try(b.path('p3r3c1', 'p3r5c5'), 'p3r3c2');
    assert.deepEqual([r.ok, r.deadEnd], [false, true]);
  });

  it('crosses the gutter, and a Mimic copying a Troll belongs to the Troll chain', () => {
    let b = spread(5).put('p2r3c7', 'mask').put('p2r3c8', 'troll').put('p3r3c1', 'troll'), s = b.path('p2r3c7', 'p3r3c2');
    b.go(s, 'p2r3c8 p3r3c1 p3r3c2');
    assert.equal(s.complete, true);
    b = spread(5).put('p2r3c8', 'mask').strip('p3r3c1', 'troll mimic rubble'); s = b.path('p2r3c8', 'p3r3c3');
    b.go(s, 'p3r3c1 p3r3c2 p3r3c3');
    assert.equal(s.complete, true);
  });

  it('undo leaves the chain and returns to the Mask', () => {
    const b = spread(5).put('p2r3c1', 'mask').strip('p2r3c2', 'troll troll rubble'), s = b.path('p2r3c1', 'p2r3c5');
    b.go(s, 'p2r3c2 p2r3c3');
    s.undo(2);
    assert.equal(s.current, b.idx('p2r3c1'));
    assert.equal(s.snapshot().maskChain, null);
    assert.equal(types(s).includes('mask-enter'), true);
  });
});

describe('path: Bow and Molotov activation timing (rules 22, 25)', () => {
  const bowBoard = () => spread(5).put('p2r1c1', 'bow').put('p2r1c6', 'troll');

  it('a monster five cells from the Bow is a dead end until the path has reached the Bow, then it can be crossed', () => {
    const b = bowBoard(), s = b.path('p2r2c6', 'p2r1c7');
    assert.equal(b.try(s, 'p2r1c6').deadEnd, true);
    b.go(s, 'p2r2c5 p2r2c4 p2r2c3 p2r2c2 p2r2c1 p2r1c1');                                  // reach the Bow
    b.go(s, 'p2r1c2 p2r1c3 p2r1c4 p2r1c5');
    assert.equal(s.legalMoves().some(m => m.to === b.idx('p2r1c6')), true);
    b.go(s, 'p2r1c6 p2r1c7');
    assert.equal(s.complete, true);
  });

  it('undoing the step onto the Bow takes the effect away again', () => {
    const b = bowBoard(), s = b.path('p2r2c1', 'p2r1c7');
    b.go(s, 'p2r1c1 p2r1c2 p2r1c3 p2r1c4 p2r1c5');
    assert.equal(s.legalMoves().some(m => m.to === b.idx('p2r1c6')), true);
    s.undo(4);                                                                              // back on the Bow cell: still reached
    assert.equal(s.current, b.idx('p2r1c1'));
    s.undo(1);                                                                              // the Bow step itself is undone
    assert.equal(s.current, b.idx('p2r2c1'));
    assert.deepEqual(s.snapshot().act.bows, []);
    b.go(s, 'p2r2c2 p2r2c3 p2r2c4 p2r2c5');
    assert.equal(b.try(s, 'p2r2c6').ok, true);                                              // empty cell
    assert.equal(b.try(s, 'p2r1c6').deadEnd, true);                                         // the Troll is deadly again
  });

  it('a Bow that is adjacent but never stepped on does nothing', () => {
    const b = spread(5).put('p2r1c1', 'bow').put('p2r1c6', 'troll'), s = b.path('p2r2c1', 'p2r5c5');
    b.go(s, 'p2r2c2 p2r2c3 p2r2c4 p2r2c5 p2r2c6');
    assert.equal(b.try(s, 'p2r1c6').deadEnd, true);
  });

  it('a Molotov clears the blast only once the path has stepped on it; undo restores the monsters', () => {
    const b = spread(5).put('p2r4c1', 'molotov').put('p2r4c3', 'zombie').put('p2r3c2', 'troll'), s = b.path('p2r5c2', 'p2r3c3');
    b.go(s, 'p2r4c2');
    assert.equal(s.legalMoves().some(m => [b.idx('p2r3c2'), b.idx('p2r4c3')].includes(m.to)), false);
    b.go(s, 'p2r4c1 p2r3c1');                                                               // Molotov reached
    assert.equal(s.legalMoves().some(m => m.to === b.idx('p2r3c2')), true);
    s.undo(2);                                                                              // back on p2r4c2 before the Molotov
    assert.equal(s.current, b.idx('p2r4c2'));
    assert.equal(b.try(s, 'p2r3c2').deadEnd, true);
    b.go(s, 'p2r4c1 p2r3c1 p2r3c2 p2r3c3');
    assert.equal(s.complete, true);
  });
});

describe('path: Sword (rule 23)', () => {
  const sb = () => board({ pages: 6, rows: 3 }).put('p3r1c6', 'sword');

  it('Dragons can be walked through only while the Sword is held', () => {
    const b = sb().put('p3r2c6', 'dragon'), s = b.path('p3r2c5', 'p3r3c6');
    assert.equal(b.try(s, 'p3r2c6').deadEnd, true);
    b.go(s, 'p3r1c5 p3r1c6');
    const r = b.try(s, 'p3r2c6');
    assert.deepEqual([r.ok, r.move.type], [true, 'dragon']);
    b.go(s, 'p3r3c6');
    assert.equal(s.complete, true);
  });

  it('several Dragons in a row are walked through one after another', () => {
    const b = board({ pages: 6, rows: 3 }).put('p3r1c1', 'sword').strip('p3r1c2', 'dragon dragon'), s = b.path('p3r2c1', 'p3r1c4');
    b.go(s, 'p3r1c1 p3r1c2 p3r1c3 p3r1c4');
    assert.deepEqual(s.moves.slice(-3).map(m => m.type), ['dragon', 'dragon', 'step']);
  });

  it('the zone is the Sword\'s page, the previous page and the next page', () => {
    let b = sb().put('p4r1c2', 'dragon'), s = b.path('p3r1c5', 'p4r1c3');                  // next page, across the outer edge
    b.go(s, 'p3r1c6 p3r1c7 p3r1c8 p4r1c1');
    assert.equal(b.try(s, 'p4r1c2').move.type, 'dragon');
    b = board({ pages: 6, rows: 3 }).put('p3r1c2', 'sword').put('p2r1c8', 'dragon'); s = b.path('p3r1c3', 'p2r1c7');   // previous page, across the gutter
    b.go(s, 'p3r1c2 p3r1c1');
    assert.equal(b.try(s, 'p2r1c8').move.type, 'dragon');
  });

  it('a Dragon two pages away is out of range (next side and previous side)', () => {
    let b = sb().put('p5r1c1', 'dragon'), s = b.path('p3r1c5', 'p5r2c1');
    b.go(s, 'p3r1c6 p3r1c7 p3r1c8 p4r1c1 p4r1c2 p4r1c3 p4r1c4 p4r1c5 p4r1c6 p4r1c7 p4r1c8');
    assert.equal(b.try(s, 'p5r1c1').deadEnd, true);
    b = board({ pages: 6, rows: 3 }).put('p3r1c2', 'sword').put('p1r1c8', 'dragon'); s = b.path('p3r1c3', 'p1r1c7');
    b.go(s, 'p3r1c2 p3r1c1 p2r1c8 p2r1c7 p2r1c6 p2r1c5 p2r1c4 p2r1c3 p2r1c2 p2r1c1');
    assert.equal(b.try(s, 'p1r1c8').deadEnd, true);
  });

  it('leaving the zone loses the Sword for good, even when the path comes back', () => {
    const run = detour => {
      const b = sb().put('p4r2c7', 'dragon'), s = b.path('p3r1c5', 'p4r3c1');
      b.go(s, 'p3r1c6 p3r1c7 p3r1c8 p4r1c1 p4r1c2 p4r1c3 p4r1c4 p4r1c5 p4r1c6 p4r1c7 p4r1c8');
      if (detour) b.go(s, 'p5r1c1 p5r2c1');                                                // page 5 is two pages away: the Sword vanishes
      b.go(s, 'p4r2c8');
      return b.try(s, 'p4r2c7');
    };
    assert.equal(run(false).ok, true);
    assert.deepEqual([run(true).ok, run(true).deadEnd], [false, true]);
  });

  it('a Dragon on a cell that stays deadly (Lava beside it) is still a dead end', () => {
    const b = sb().put('p3r2c6', 'dragon').put('p3r3c6', 'lava'), s = b.path('p3r1c5', 'p3r1c7');
    b.go(s, 'p3r1c6');
    assert.equal(b.try(s, 'p3r2c6').deadEnd, true);
  });

  it('undo gives the Sword back or takes it away, and un-slays the Dragon', () => {
    const b = sb().put('p3r2c6', 'dragon'), s = b.path('p3r1c5', 'p3r3c6');
    b.go(s, 'p3r1c6');
    s.undo(1);
    assert.equal(s.snapshot().sword, null);
    assert.equal(b.try(s, 'p3r1c6').ok, true);
    assert.equal(b.try(s, 'p3r2c6').ok, true);
    s.undo(1);                                                                              // dragon step undone, Sword still held
    assert.equal(b.try(s, 'p3r2c6').ok, true);
    s.undo(2);
    assert.equal(s.current, b.idx('p3r1c5'));
    assert.equal(s.snapshot().sword, null);
    b.go(s, 'p3r2c5');
    assert.equal(b.try(s, 'p3r2c6').deadEnd, true);
  });

  it('is disabled with rule 23', () => {
    const b = sb().put('p3r2c6', 'dragon'), s = b.path('p3r1c5', 'p3r3c6', { rules: without(23) });
    b.go(s, 'p3r1c6');
    assert.equal(b.try(s, 'p3r2c6').deadEnd, true);
  });
});

describe('path: Boss weapons (local rule L2)', () => {
  const bb = () => spread(8, { local: { bossPage: 3 } }).put('p3r1c2', 'bazooka').put('p3r1c4', 'tweezers').put('p3r1c6', 'excalibur').put('p3r4c4', 'boss');

  it('the Boss can only be entered after the path has stepped on all three weapons', () => {
    const b = bb(), s = b.path('p3r1c1', 'p3r5c4');
    b.go(s, 'p3r1c2 p3r1c3 p3r1c4 p3r1c5 p3r1c6 p3r2c6 p3r3c6 p3r3c5 p3r3c4');
    const r = b.try(s, 'p3r4c4');
    assert.deepEqual([r.ok, r.move.type], [true, 'step']);
    b.go(s, 'p3r5c4');
    assert.equal(s.complete, true);
  });

  it('a path that skips one weapon (or passes next to it) cannot enter the Boss', () => {
    const b = bb(), s = b.path('p3r1c1', 'p3r5c4');
    b.go(s, 'p3r1c2 p3r1c3 p3r1c4 p3r1c5 p3r2c5 p3r3c5 p3r3c4');                          // Excalibur at p3r1c6 was never stepped on
    assert.equal(b.try(s, 'p3r4c4').deadEnd, true);
    const c = bb(), t = c.path('p3r2c1', 'p3r5c4');
    c.go(t, 'p3r2c2 p3r2c3 p3r2c4 p3r3c4');                                                 // weapons lie one row above the path
    assert.equal(c.try(t, 'p3r4c4').deadEnd, true);
  });

  it('undoing a weapon pickup locks the Boss again', () => {
    const b = bb(), s = b.path('p3r1c1', 'p3r5c4');
    b.go(s, 'p3r1c2 p3r1c3 p3r1c4 p3r1c5 p3r1c6');
    s.undo(1);                                                                              // Excalibur is no longer collected
    b.go(s, 'p3r2c5 p3r3c5 p3r3c4');
    assert.equal(b.try(s, 'p3r4c4').deadEnd, true);
  });

  it('weapon order does not matter', () => {
    const b = spread(8, { local: { bossPage: 3 } }).put('p3r1c2', 'excalibur').put('p3r1c3', 'bazooka').put('p3r1c4', 'tweezers').put('p3r2c4', 'boss');
    const s = b.path('p3r1c1', 'p3r3c4');
    b.go(s, 'p3r1c2 p3r1c3 p3r1c4');
    assert.equal(b.try(s, 'p3r2c4').ok, true);
  });
});

describe('path: undo, reset, replay and validatePath', () => {
  it('undo removes the last cells but never the entrance and returns what it removed', () => {
    const b = spread(4), s = b.path('p2r1c1', 'p2r1c4');
    b.go(s, 'p2r1c2 p2r1c3');
    assert.deepEqual(s.undo(), [b.idx('p2r1c3')]);
    assert.deepEqual(s.undo(5), [b.idx('p2r1c2')]);
    assert.deepEqual(b.cellsOf(s), ['p2r1c1']);
    assert.deepEqual(s.undo(1), []);
  });

  it('cells freed by undo can be walked again', () => {
    const b = spread(4), s = b.path('p2r1c1', 'p2r1c4');
    b.go(s, 'p2r1c2 p2r1c3');
    s.undo(2);
    assert.equal(b.try(s, 'p2r1c2').ok, true);
  });

  it('replay validates a whole path and reports where it fails', () => {
    const b = spread(4).put('p2r1c3', 'troll'), s = b.path('p2r1c1', 'p2r1c4');
    assert.deepEqual(s.replay(b.idxs('p2r1c1 p2r1c2 p2r2c2 p2r2c3 p2r2c4 p2r1c4')), { ok: true, complete: true });
    const bad = s.replay(b.idxs('p2r1c1 p2r1c2 p2r1c3'));
    assert.deepEqual([bad.ok, bad.failedAt, bad.deadEnd], [false, 2, true]);
    assert.equal(s.replay(b.idxs('p2r2c1 p2r2c2')).failedAt, 0);                           // must start at the entrance
    assert.deepEqual(s.replay(b.idxs('p2r1c1 p2r1c2')), { ok: true, complete: false });
  });

  it('reset starts over; snapshot is a copy', () => {
    const b = spread(4), s = b.path('p2r1c1', 'p2r1c4');
    b.go(s, 'p2r1c2');
    const snap = s.snapshot();
    snap.cells.push(999);
    assert.equal(s.length, 2);
    s.reset();
    assert.deepEqual(b.cellsOf(s), ['p2r1c1']);
  });

  it('validatePath returns the session, completeness and length', () => {
    const b = spread(4), cells = b.idxs('p2r1c1 p2r1c2 p2r1c3');
    const v = DD.validatePath(b.book, { entrance: cells[0], exit: cells[2] }, cells);
    assert.deepEqual([v.ok, v.complete, v.length], [true, true, 3]);
    const w = DD.validatePath(b.book, { entrance: cells[0], exit: b.idx('p2r1c8') }, cells);
    assert.deepEqual([w.ok, w.complete], [true, false]);
  });
});

describe('path: random walks stay consistent with the evaluation', () => {
  const POOL = ['empty', 'empty', 'empty', 'empty', 'empty', 'rubble', 'rubble', 'spikes', 'wall', 'lava', 'goblin', 'thief', 'troll', 'wolf', 'orc', 'dwarf', 'mimic', 'mage', 'wraith', 'gold',
    'torch', 'shadow', 'giant', 'oracle', 'zombie', 'medusa', 'mirror', 'bridge', 'bow', 'molotov', 'sword', 'mask', 'dragon', 'pit', 'n1', 'n2', 'n3', 'vampire', 'bandit'];

  const make = seed => {
    const rnd = mulberry32(seed);
    const b = board({ pages: 4, rows: 5, local: { medusaSpreads: [1] } });
    for (let i = 0; i < b.book.n; i++) b._place(b.topo.cell(i), POOL[Math.floor(rnd() * POOL.length)]);
    for (const page of [1, 2, 3, 4]) b.put('p' + page + 'r' + (1 + Math.floor(rnd() * 5)) + 'c' + (1 + Math.floor(rnd() * 8)), 'tunnel');
    return { b, rnd };
  };

  it('every move the session offers is accepted, lands on a legitimately safe cell, and the whole walk replays and undoes cleanly', () => {
    let walks = 0, special = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const { b, rnd } = make(seed);
      const safe = [...Array(b.book.n).keys()].filter(i => b.ev().state[i] === ST.SAFE);
      if (safe.length < 2) continue;
      const entrance = safe[Math.floor(rnd() * safe.length)];
      const exit = safe[Math.floor(rnd() * safe.length)];
      const s = b.path(entrance, exit);
      const links = b.book.tunnelLinks().links;
      for (let step = 0; step < 80 && !s.complete; step++) {
        const moves = s.legalMoves();
        assert.equal(s.isStuck(), moves.length === 0);
        if (!moves.length) break;
        const m = moves[Math.floor(rnd() * moves.length)];
        const prev = s.current;
        const ev = DD.evaluate(b.book, { activation: JSON.parse(JSON.stringify(s.snapshot().act)) });
        assert.equal(s.cells.includes(m.to), false, 'a legal move never revisits a cell');
        assert.notEqual(ev.state[m.to], ST.IMPASSABLE, 'a legal move never enters an impassable cell');
        if (['step', 'bridge', 'tunnel', 'mask-exit'].includes(m.type)) assert.equal(ev.state[m.to], ST.SAFE, m.type + ' lands on a safe cell');
        if (m.type === 'tunnel') assert.equal(links.get(prev), m.to);
        else if (m.type === 'bridge') {
          assert.ok(b.topo.getOrthogonalNeighbors(b.topo.cell(prev)).some(n => b.topo.idx(n.cell) === m.over));
          assert.ok(b.topo.getOrthogonalNeighbors(b.topo.cell(m.over)).some(n => b.topo.idx(n.cell) === m.to));
        } else assert.ok(b.topo.getOrthogonalNeighbors(b.topo.cell(prev)).some(n => b.topo.idx(n.cell) === m.to), m.type + ' moves to an orthogonal neighbour');
        const r = s.tryStep(m.to);
        assert.deepEqual([r.ok, r.move.type], [true, m.type]);
        if (m.type !== 'step') special++;
      }
      const cells = s.cells.slice(), snap = s.snapshot();
      const again = b.path(entrance, exit);
      assert.equal(again.replay(cells).ok, true, 'seed ' + seed);
      assert.deepEqual(again.snapshot(), snap);
      const keep = 1 + Math.floor(rnd() * cells.length);
      s.undo(cells.length - keep);
      const prefix = b.path(entrance, exit);
      prefix.replay(cells.slice(0, keep));
      assert.deepEqual(s.snapshot(), prefix.snapshot(), 'undo equals replaying the prefix, seed ' + seed);
      walks++;
    }
    assert.ok(walks >= 40);
    assert.ok(special > 0, 'the random boards exercise at least one special move');
  });
});
