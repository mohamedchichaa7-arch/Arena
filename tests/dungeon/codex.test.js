'use strict';
/*
 * Rule codex examples: every example board declared in public/dungeon/ui/codex-data.js must produce, in the real
 * engine, exactly the cell states the codex promises to the player. Also checks the codex covers every rule and that
 * every "walk it" route is a legal complete path for DD.PathSession.
 *
 *   node --test tests/dungeon/codex.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const DD = require('../../public/dungeon/engine');
const Codex = require('../../public/dungeon/ui/codex-data.js');

const EXPECTED_RULES = [].concat(Array.from({ length: 25 }, (_, k) => k + 1), ['L1', 'L2']);

test('the codex has an entry for every rule (25 + 2 local rules), in the right category', () => {
  assert.deepEqual(Codex.ENTRIES.map(e => e.rule), EXPECTED_RULES);
  for (const e of Codex.ENTRIES) {
    assert.ok(e.title && e.summary && e.scope, 'entry ' + e.id + ' needs title, scope and summary');
    assert.ok(Array.isArray(e.details) && e.details.length > 0, 'entry ' + e.id + ' needs details');
    assert.ok(Codex.CATEGORIES[e.category], 'entry ' + e.id + ' has a known category');
    assert.ok(e.boards.length >= 1, 'entry ' + e.id + ' needs an example board');
    for (const r of e.related) assert.ok(EXPECTED_RULES.includes(r), 'entry ' + e.id + ' relates to unknown rule ' + r);
    assert.ok(DD.RULE_BY_ID[e.rule], 'engine knows rule ' + e.rule);
  }
  assert.deepEqual(Codex.ENTRIES.filter(e => e.category === 'local').map(e => e.rule), ['L1', 'L2']);
});

test('every example board builds and every declared expectation is produced by DD.evaluate', () => {
  let checked = 0;
  for (const entry of Codex.ENTRIES) {
    entry.boards.forEach((board, bi) => {
      const where = 'rule ' + entry.id + ', board ' + (bi + 1) + ' (' + board.caption + ')';
      assert.ok(board.expect && Object.keys(board.expect).length > 0, where + ' has expectations');
      const { book, ev } = Codex.evaluateBoard(DD, board, 'all');
      assert.deepEqual(book.validate(), [], where + ' is a structurally valid book');
      for (const [key, want] of Object.entries(board.expect)) {
        const idx = Codex.idxOf(book, key);
        assert.equal(ev.stateName(idx), want, where + ' cell ' + key + ' (' + book.idAt(idx) + ')');
        checked++;
      }
      if (board.expectInactive) {
        const off = Codex.evaluateBoard(DD, board, 'none');
        for (const [key, want] of Object.entries(board.expectInactive)) {
          const idx = Codex.idxOf(book, key);
          assert.equal(off.ev.stateName(idx), want, where + ' (path has not reached the item) cell ' + key);
          checked++;
        }
      }
      if (board.focus) assert.ok(board.focus in Object.assign({}, board.expect, { [board.focus]: 1 }), where + ' focus cell exists');
    });
  }
  assert.ok(checked > 150, 'a meaningful number of expectations was checked (' + checked + ')');
  assert.deepEqual(Codex.verify(DD), []);
});

test('boards with a path-activated item really change state when the path reaches it', () => {
  for (const entry of Codex.ENTRIES) for (const board of entry.boards) {
    if (!board.activation) continue;
    const on = Codex.evaluateBoard(DD, board, 'all'), off = Codex.evaluateBoard(DD, board, 'none');
    const changed = Object.keys(board.expectInactive || {}).filter(k => board.expectInactive[k] !== board.expect[k]);
    assert.ok(changed.length > 0, 'rule ' + entry.id + ': activation must change at least one declared cell');
    assert.notDeepEqual(Array.from(on.ev.state), Array.from(off.ev.state), 'rule ' + entry.id + ': evaluation differs');
  }
});

test('every "walk it" route is a legal complete path in DD.PathSession', () => {
  let walks = 0;
  for (const entry of Codex.ENTRIES) for (const board of entry.boards) {
    if (!board.walk) continue;
    walks++;
    const book = Codex.buildBook(board, DD);
    const rules = board.rules || undefined;
    const session = new DD.PathSession(book, { entrance: Codex.idxOf(book, board.walk.from), exit: Codex.idxOf(book, board.walk.to), rules });
    const path = board.walk.path.map(k => Codex.idxOf(book, k));
    assert.equal(path[0], session.entrance);
    for (let i = 1; i < path.length; i++) {
      const r = session.tryStep(path[i]);
      assert.ok(r.ok, 'rule ' + entry.id + ': step ' + i + ' to ' + board.walk.path[i] + ' must be accepted (' + (r.reason || '') + ')');
    }
    assert.ok(session.complete, 'rule ' + entry.id + ': the route reaches the exit');
  }
  assert.ok(walks >= 6, 'bridge, tunnel, bow, sword, mask, molotov and boss all have a walkable demo');
});

test('the Mimic examples respect page parity (left page copies right, right page copies left)', () => {
  const mimic = Codex.byRule(5).boards;
  const [rightPage, leftPage] = mimic;
  assert.equal(rightPage.firstPage, 1);
  assert.equal(leftPage.firstPage, 2);
  const r = Codex.evaluateBoard(DD, rightPage, 'all'), l = Codex.evaluateBoard(DD, leftPage, 'all');
  assert.equal(r.ev.eff[Codex.idxOf(r.book, '1,2')], DD.registry.TYPE.ogre);
  assert.equal(l.ev.eff[Codex.idxOf(l.book, '1,1')], DD.registry.TYPE.ogre);
});

test('a Wolf pack has no maximum size (7 wolves still attack upward)', () => {
  const book = new DD.Book({ pages: 1, rows: 4, cols: 8, firstPage: 1 });
  const at = (r, c) => book.topo.idx({ page: 1, row: r, column: c });
  for (const [r, c] of [[3, 2], [3, 3], [3, 4], [3, 5], [4, 2], [4, 3], [4, 4]]) book.set(at(r, c), 'wolf');
  const ev = DD.evaluate(book, { rules: [4] });
  for (const c of [2, 3, 4, 5]) assert.equal(ev.stateName(at(2, c)), 'DEADLY', 'cell above wolf column ' + c);
  assert.equal(ev.stateName(at(4, 6)), 'SAFE');
});

test('Walls also stop Bow arrows', () => {
  const book = new DD.Book({ pages: 1, rows: 1, cols: 8, firstPage: 1 });
  const at = c => book.topo.idx({ page: 1, row: 1, column: c });
  book.set(at(1), 'bow'); book.set(at(3), 'wall'); book.set(at(6), 'troll');
  const shot = DD.evaluate(book, { rules: [1, 16, 22], activation: { bows: [at(1)] } });
  assert.equal(shot.stateName(at(6)), 'DEADLY', 'the Wall between Bow and Troll blocks the arrow');
  book.set(at(3), 'empty');
  assert.equal(DD.evaluate(book, { rules: [1, 16, 22], activation: { bows: [at(1)] } }).stateName(at(6)), 'SAFE');
});
