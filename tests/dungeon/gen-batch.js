'use strict';
/** Shared body for the per-difficulty generator suites (one file per difficulty so they run in parallel). */
const test = require('node:test');
const assert = require('node:assert/strict');
const DD = require('../../public/dungeon/engine');
const { generate, publicPuzzle } = require('../../lib/dungeon/generator');
const { verifyUnique, solve } = require('../../lib/dungeon/solver');
const { TYPE } = DD.registry;

const COUNT = parseInt(process.env.DD_GEN_COUNT || '500', 10);
const SIZES = { tutorial: [2, 8], easy: [2, 10], normal: [4, 12], hard: [4, 12], expert: [6, 12] };
const PRESENCE = { 2: ['goblin', 'imp', 'bandit', 'thief', 'cultist', 'kobold'], 15: ['rubble', 'moss', 'planks', 'bridge'] };
const PATH_ITEMS = { 22: 'bow', 23: 'sword', 24: 'mask', 25: 'molotov' };

/** Test-side relevance: removing the rule changes a cell state under the solution's activation, or breaks the solution. */
function relevant(puzzle, rule, act) {
  if (PRESENCE[rule]) {
    const ids = PRESENCE[rule].map(i => TYPE[i]);
    return puzzle.book.types.some(t => ids.includes(t));
  }
  const rules = new Set(puzzle.rules), without = new Set(puzzle.rules); without.delete(rule);
  const e1 = DD.evaluate(puzzle.book, { rules, activation: act });
  const e2 = DD.evaluate(puzzle.book, { rules: without, activation: act });
  for (let i = 0; i < e1.n; i++) if (e1.state[i] !== e2.state[i]) return true;
  const partName = { 22: 'bows', 25: 'molotovs', 23: 'swordKills', L2: 'weapons' }[rule];
  if (partName) {
    const e3 = DD.evaluate(puzzle.book, { rules, activation: Object.assign({}, act, { [partName]: [] }) });
    for (let i = 0; i < e1.n; i++) if (e1.state[i] !== e3.state[i]) return true;
  }
  return !DD.validatePath(puzzle.book, { entrance: puzzle.entrance, exit: puzzle.exit, rules: without }, puzzle.solution).complete;
}

function checkPuzzle(puzzle) {
  const { book } = puzzle;
  const rules = new Set(puzzle.rules);
  // entrance and exit
  assert.ok(Number.isInteger(puzzle.entrance) && Number.isInteger(puzzle.exit) && puzzle.entrance !== puzzle.exit);
  assert.equal(puzzle.solution[0], puzzle.entrance);
  assert.equal(puzzle.solution[puzzle.solution.length - 1], puzzle.exit);
  // the solution is continuous and every move is legal under the rules (replayed by a fresh session)
  const session = new DD.PathSession(book, { entrance: puzzle.entrance, exit: puzzle.exit, rules });
  assert.equal(session.ev.state[puzzle.entrance], DD.ST.SAFE, 'entrance is safe');
  for (let k = 1; k < puzzle.solution.length; k++) {
    const to = puzzle.solution[k];
    const legal = session.legalMoves().find(m => m.to === to);
    assert.ok(legal, 'step ' + k + ' is legal');
    if (legal.type === 'step') assert.ok([0, 1, 2, 3].some(d => book.topo.nb4[session.current * 4 + d] === to), 'ordinary steps are orthogonal');
    session.applyMove(legal);
  }
  assert.ok(session.complete, 'solution reaches the exit');
  assert.equal(session.ev.state[puzzle.exit], DD.ST.SAFE, 'exit is safe');
  // no revisits
  assert.equal(new Set(puzzle.solution).size, puzzle.solution.length);
  // tunnels are properly paired, local rules coherent
  assert.deepEqual(book.validate(), []);
  // special items are on the solution path whenever their rule is active
  for (const [rule, id] of Object.entries(PATH_ITEMS)) {
    const cells = [];
    for (let i = 0; i < book.n; i++) if (book.types[i] === TYPE[id]) cells.push(i);
    if (rules.has(Number(rule))) { assert.ok(cells.length > 0, id + ' exists'); for (const c of cells) assert.ok(puzzle.solution.includes(c), id + ' is reachable on the solution'); }
  }
  if (rules.has('L2')) {
    const boss = puzzle.solution.findIndex(c => book.types[c] === TYPE.boss);
    assert.ok(boss > 0, 'boss on the path');
    for (const w of ['bazooka', 'tweezers', 'excalibur']) {
      const at = puzzle.solution.findIndex(c => book.types[c] === TYPE[w]);
      assert.ok(at >= 0 && at < boss, w + ' collected before the boss');
    }
    assert.equal(book.local.bossPage, book.topo.pageOfIdx(puzzle.solution[boss]));
  }
  // every active rule is relevant
  const act = session.act;
  for (const r of puzzle.rules) assert.ok(relevant(puzzle, r, act), 'rule ' + r + ' is relevant');
  // exactly one solution, confirmed by two independent solver runs
  const uni = verifyUnique({ book, rules, entrance: puzzle.entrance, exit: puzzle.exit });
  assert.ok(uni.unique, 'unique: ' + (uni.reason || ''));
  assert.deepEqual(uni.solution, puzzle.solution);
}

function runSuite(difficulty) {
  const [pages, rows] = SIZES[difficulty];
  test(difficulty + ': ' + COUNT + ' generated dungeons are valid, unique and fully relevant', { timeout: 20 * 60 * 1000 }, () => {
    let failures = 0;
    for (let i = 0; i < COUNT; i++) {
      const r = generate({ seed: 'suite-' + difficulty + '-' + i, difficulty, pages, rows, maxAttempts: 60, timeoutMs: 30000 });
      assert.ok(r.ok, 'seed ' + i + ' generated: ' + r.reason);
      try { checkPuzzle(r.puzzle); } catch (e) { failures++; e.message = '[' + difficulty + ' seed ' + i + '] ' + e.message; throw e; }
    }
    assert.equal(failures, 0);
  });

  test(difficulty + ': generation is deterministic from the seed and the public payload hides the solution', () => {
    const a = generate({ seed: 'determinism-' + difficulty, difficulty, pages, rows });
    const b = generate({ seed: 'determinism-' + difficulty, difficulty, pages, rows });
    assert.ok(a.ok && b.ok);
    assert.equal(a.puzzle.book.encode(), b.puzzle.book.encode());
    assert.deepEqual(a.puzzle.solution, b.puzzle.solution);
    assert.equal(a.puzzle.entrance, b.puzzle.entrance);
    const c = generate({ seed: 'determinism-other-' + difficulty, difficulty, pages, rows });
    assert.notEqual(c.puzzle.book.encode(), a.puzzle.book.encode());
    const pub = JSON.stringify(publicPuzzle(a.puzzle));
    assert.ok(!pub.includes('solution') && !pub.includes('activation'));
    // the public payload decodes back to the same dungeon
    const decoded = DD.Book.decode(publicPuzzle(a.puzzle).size, publicPuzzle(a.puzzle).cells);
    assert.equal(decoded.encode(), a.puzzle.book.encode());
  });
}

module.exports = { runSuite, checkPuzzle, solve };
