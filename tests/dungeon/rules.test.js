'use strict';
/*
 * Rules tests, part 1: creature, terrain and Number rules 1-19 (items 20-25, local rules and invariants are in
 * rules.items-local.test.js). Written from the official rules page (mazetery.com, incl. the November 2026 clarifications)
 * and the "documented assumptions" of docs/dungeon/ENGINE.md, never from the evaluator source.
 * Positions: 'p2r3c4' = page 2, row 3, column 4. Page 2 is the left page and page 3 the right page of one spread.
 */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { ST, board, spread, rep, MONSTERS, WEAKLINGS } = require('./helpers');

describe('rule 1 — the deadly monsters', () => {
  it('each of the 14 monsters is deadly and leaves its neighbours alone', () => {
    assert.equal(MONSTERS.length, 14);
    for (const m of MONSTERS) {
      spread(4).put('p2r2c2', m).expect({ deadly: 'p2r2c2', safe: 'p2r1c1-3 p2r2c1 p2r2c3 p2r3c1-3 p3r2c1' });
    }
  });

  it('stays deadly in corners and on page edges, across the gutter included', () => {
    for (const pos of ['p2r1c1', 'p2r4c8', 'p3r1c1', 'p3r4c8', 'p2r2c8', 'p3r2c1']) spread(4).put(pos, 'troll').expect({ deadly: pos });
  });

  it('a book packed with monsters is deadly everywhere', () => {
    const ev = spread(3).fill('ogre').ev();
    assert.ok(Array.from(ev.state).every(s => s === ST.DEADLY));
  });

  it('is overridden by a Chuck page but only on that page', () => {
    spread(4).put('p3r1c1', 'chuck').put('p3r3c3', 'troll').put('p2r3c3', 'troll').expect({ safe: 'p3r3c3', deadly: 'p2r3c3' });
  });
});

describe('rule 2 — the six weaklings', () => {
  it('each weakling is safe, even in the middle of four monsters', () => {
    assert.equal(WEAKLINGS.length, 6);
    for (const w of WEAKLINGS) {
      spread(5).put('p2r3c3', w).put('p2r2c3 p2r4c3 p2r3c2 p2r3c4', 'troll').expect({ safe: 'p2r3c3', deadly: 'p2r2c3 p2r4c3 p2r3c2 p2r3c4' });
    }
  });

  it('weaklings on the gutter and the outer edge are safe', () => {
    board({ pages: 4, rows: 3 }).put('p2r2c8', 'imp').put('p3r2c1', 'goblin').put('p3r1c8', 'kobold').put('p4r1c1', 'cultist')
      .expect({ safe: 'p2r2c8 p3r2c1 p3r1c8 p4r1c1' });
  });

  it('other rules can make them deadly: Reaper zone and Lava neighbour', () => {
    spread(7).put('p2r4c2', 'reaper').put('p2r4c4', 'goblin').put('p2r4c5', 'imp').put('p3r4c1', 'lava').put('p3r5c1', 'thief')
      .expect({ deadly: 'p2r4c4 p3r5c1', safe: 'p2r4c5' });          // c4 is 2 from the Reaper; c5 is 3 away; the cell under Lava is deadly
  });

  it('only Bandit, Thief and Cultist are Vampire prey; Goblin, Imp and Kobold are not', () => {
    for (const w of WEAKLINGS) {
      const prey = ['bandit', 'thief', 'cultist'].includes(w);
      spread(4).put('p2r2c2', 'vampire').put('p2r2c3', w).expect(prey ? { deadly: 'p2r2c3' } : { safe: 'p2r2c3' });
    }
  });
});

describe('rule 3 — the Rat', () => {
  const rats = n => spread(8).strip('p2r1c1', rep('rat', n));
  const ratCells = n => ['p2r1c1-8', 'p3r1c1-' + (n - 8)].join(' ');

  it('a lone Rat is safe', () => { rats(1).expect({ safe: 'p2r1c1' }); });
  it('nine Rats on a spread are all safe', () => { rats(9).expect({ safe: ratCells(9) }); });
  it('ten Rats on a spread are all deadly', () => { rats(10).expect({ deadly: ratCells(10) }); });
  it('eleven Rats stay deadly', () => { rats(11).expect({ deadly: ratCells(11) }); });

  it('Rats on both pages of one spread count together', () => {
    spread(8).put('p2r1c1-5', 'rat').put('p3r1c1-5', 'rat').expect({ deadly: 'p2r1c1-5 p3r1c1-5' });
  });

  it('only Rats count: nine Rats plus another monster stay safe', () => {
    rats(9).put('p3r4c4', 'troll').expect({ safe: ratCells(9), deadly: 'p3r4c4' });
  });

  it('Rats on two different spreads are counted separately (9 + 9 is safe)', () => {
    const b = board({ pages: 5, rows: 4 }).put('p2r1c1-8', 'rat').put('p3r1c1', 'rat').put('p4r1c1-8', 'rat').put('p5r1c1', 'rat');
    b.expect({ safe: 'p2r1c1-8 p3r1c1 p4r1c1-8 p5r1c1' });
    b.put('p5r2c1', 'rat').expect({ deadly: 'p4r1c1-8 p5r1c1 p5r2c1', safe: 'p2r1c1-8 p3r1c1' });  // 10 on the second spread only
  });

  it('page 3 and page 4 touch across an outer edge but belong to different spreads', () => {
    board({ pages: 5, rows: 4 }).put('p3r1c4-8', 'rat').put('p4r1c1-5', 'rat').expect({ safe: 'p3r1c4-8 p4r1c1-5' });
  });

  it('the lone first page is a spread of its own', () => {
    const b = board({ pages: 5, rows: 4 }).put('p1r1c1-8', 'rat').put('p1r2c1', 'rat');
    b.expect({ safe: 'p1r1c1-8 p1r2c1' });
    b.put('p1r2c2', 'rat').expect({ deadly: 'p1r1c1-8 p1r2c1-2' });
  });

  it('a Mimic copying a Rat counts as a Rat (ninth Rat + Mimic = ten)', () => {
    rats(9).put('p3r1c2', 'mimic').expect({ deadly: 'p2r1c1 p3r1c1 p3r1c2' });   // p3 is a right page: the Mimic copies p3r1c1
  });

  it('a Rat shot by the Bow no longer counts: 10 -> 9 makes the rest safe', () => {
    const b = rats(9).put('p2r3c6', 'rat').put('p2r3c1', 'bow');
    b.expect({ deadly: 'p2r1c1 p3r1c1 p2r3c6' });
    b.expect({ safe: 'p2r1c1 p3r1c1 p2r3c6' }, { bows: 'p2r3c1' });
  });

  it('a Rat crushed by two Giants no longer counts (ENGINE assumption 4)', () => {
    spread(8).put('p2r1c1-8', 'rat').put('p3r1c1', 'rat').put('p2r3c1', 'giant').put('p2r3c2', 'rat').put('p2r3c3', 'giant')
      .expect({ safe: 'p2r1c1-8 p3r1c1 p2r3c2', deadly: 'p2r3c1 p2r3c3' });
  });

  it('a Chuck page overrides the Rats on its own page only', () => {
    spread(8).put('p2r1c1-5', 'rat').put('p3r1c1-5', 'rat').put('p3r4c4', 'chuck').expect({ safe: 'p3r1c1-5', deadly: 'p2r1c1-5' });
  });
});

describe('rule 4 — the Wolf', () => {
  it('a lone Wolf is safe', () => { spread(5).put('p2r3c3', 'wolf').expect({ safe: 'p2r3c3 p2r3c2 p2r3c4 p2r2c3' }); });

  it('two orthogonally adjacent Wolves form a deadly pack without any attack', () => {
    spread(6).strip('p2r3c3', 'wolf wolf').expect({ deadly: 'p2r3c3-4', safe: 'p2r3c2 p2r3c5 p2r2c3-4 p2r4c3-4' });
    spread(6).down('p2r2c3', 'wolf wolf').expect({ deadly: 'p2r2c3 p2r3c3', safe: 'p2r1c3 p2r4c3 p2r2c2 p2r2c4' });
  });

  it('diagonal Wolves are not a pack', () => { spread(6).put('p2r3c3', 'wolf').put('p2r4c4', 'wolf').expect({ safe: 'p2r3c3 p2r4c4' }); });

  it('3 Wolves: each attacks the cell to its right', () => {
    spread(6).strip('p2r3c2', 'wolf*3').expect({ deadly: 'p2r3c2-5', safe: 'p2r3c1 p2r3c6 p2r2c2-5 p2r4c2-5' });
    spread(7).down('p2r3c3', 'wolf*3').expect({ deadly: 'p2r3-5c3 p2r3-5c4', safe: 'p2r3-5c2 p2r2c3 p2r6c3 p2r2c4' });
  });

  it('3 Wolves, official layout: Rubble and Thief are attacked', () => {
    spread(6).grid('p2r2c2', ['wolf rubble .', 'wolf wolf thief']).expect({ deadly: 'p2r2c2 p2r3c2-3 p2r2c3 p2r3c4', safe: 'p2r3c1 p2r4c2-3 p2r2c4 p2r1c2' });
  });

  it('4 Wolves: each attacks the cell to its left', () => {
    spread(6).grid('p2r2c1', ['rubble wolf wolf', 'moss wolf wolf']).expect({ deadly: 'p2r2c1 p2r3c1 p2r2c2-3 p2r3c2-3', safe: 'p2r2c4 p2r3c4 p2r1c2 p2r4c2' });
  });

  it('5 Wolves: each attacks the cell below (Kobold and Goblin die, the Moss does not)', () => {
    spread(6).grid('p2r1c1', ['wolf wolf wolf', 'wolf kobold wolf', 'goblin moss rubble'])
      .expect({ deadly: 'p2r1c1-3 p2r2c1 p2r2c3 p2r2c2 p2r3c1 p2r3c3', safe: 'p2r3c2 p2r4c1-3' });
  });

  it('6 Wolves: each attacks the cell above', () => {
    spread(6).grid('p2r2c2', ['thief rubble .', 'wolf wolf wolf', 'wolf wolf wolf']).put('p2r1c2', 'rubble')
      .expect({ deadly: 'p2r2c2-4 p2r3c2-4 p2r4c2-4', safe: 'p2r1c2 p2r5c2-4 p2r3c1 p2r3c5' });
  });

  it('there is no maximum: 7 Wolves and 10 Wolves still attack upward', () => {
    spread(6).strip('p2r3c1', 'wolf*7').expect({ deadly: 'p2r2c1-7 p2r3c1-7', safe: 'p2r2c8 p2r4c1-7 p2r3c8' });
    spread(6).strip('p2r4c1', 'wolf*10').expect({ deadly: 'p2r3c1-8 p3r3c1-2 p2r4c1-8 p3r4c1-2', safe: 'p2r5c1-8 p3r3c3 p3r4c3 p3r5c1' });
  });

  it('packs are found across the gutter and across an outer edge', () => {
    spread(6).strip('p2r3c8', 'wolf wolf').expect({ deadly: 'p2r3c8 p3r3c1', safe: 'p2r3c7 p3r3c2' });
    board({ pages: 5, rows: 6 }).strip('p3r3c8', 'wolf wolf').expect({ deadly: 'p3r3c8 p4r3c1', safe: 'p3r3c7 p4r3c2' });
  });

  it('the attack crosses the gutter (right) and the outer edge (left)', () => {
    spread(6).strip('p2r3c6', 'wolf*3').expect({ deadly: 'p2r3c6-8 p3r3c1', safe: 'p2r3c5 p3r3c2' });
    spread(6).strip('p3r3c1', 'wolf*4').expect({ deadly: 'p3r3c1-4 p2r3c8', safe: 'p2r3c7 p3r3c5' });
    board({ pages: 5, rows: 6 }).strip('p4r3c1', 'wolf*4').expect({ deadly: 'p4r3c1-4 p3r3c8', safe: 'p3r3c7 p3r2c8 p3r4c8 p4r3c5' });
  });

  it('an attack that would leave the book is harmless', () => {
    spread(4).strip('p2r4c1', 'wolf*5').expect({ deadly: 'p2r4c1-5' });     // downward from the last row
    spread(4).strip('p2r1c1', 'wolf*6').expect({ deadly: 'p2r1c1-6' });     // upward from the first row
  });

  it('two separate packs of two do not attack', () => {
    spread(6).strip('p2r1c1', 'wolf wolf').strip('p2r3c1', 'wolf wolf').expect({ deadly: 'p2r1c1-2 p2r3c1-2', safe: 'p2r1c3 p2r2c1-2 p2r3c3' });
  });

  it('two separate packs of three each attack to the right', () => {
    spread(6).strip('p2r1c1', 'wolf*3').strip('p2r5c1', 'wolf*3').expect({ deadly: 'p2r1c4 p2r5c4', safe: 'p2r3c4 p2r1c5 p2r5c5' });
  });

  it('an attack beats other rules: a matching Number, a Gold item (deadly) and a Wall (impassable)', () => {
    spread(6).strip('p2r3c1', 'wolf*3 n3').put('p2r2c4', 'goblin').put('p2r4c5', 'imp').expect({ deadly: 'p2r3c4' });
    spread(6).strip('p2r3c2', 'wolf*2 n3').put('p2r2c4', 'goblin').put('p2r4c5', 'imp').expect({ safe: 'p2r3c4' });   // control: a pair does not attack
    spread(6).strip('p2r2c1', 'wolf*3 wall').strip('p2r5c1', 'wolf*3 gold').expect({ impassable: 'p2r2c4', deadly: 'p2r5c4' });
  });

  it('a Mimic copying a Wolf joins the pack (on a right page and on a left page)', () => {
    spread(6).strip('p3r3c2', 'wolf mimic').expect({ deadly: 'p3r3c2-3' });
    spread(6).strip('p2r3c5', 'mimic wolf').expect({ deadly: 'p2r3c5-6' });
    spread(6).strip('p3r3c2', '. mimic').expect({ safe: 'p3r3c3' });
  });

  it('a Bow shot at the middle Wolf breaks a pack of three (official example)', () => {
    const b = spread(8).down('p2r2c6', 'wolf wolf wolf').put('p2r3c1', 'bow');
    b.expect({ deadly: 'p2r2-4c6 p2r2-4c7' });
    b.expect({ safe: 'p2r2-4c6 p2r2-4c7' }, { bows: 'p2r3c1' });
  });
});

describe('rule 5 — the Mimic', () => {
  it('right page copies its left neighbour; chains follow back to the first non-Mimic (official example)', () => {
    spread(4).strip('p3r1c1', 'dragon mimic mimic').strip('p3r2c1', 'rubble mimic').strip('p3r3c1', 'thief mimic')
      .expect({ deadly: 'p3r1c1-3', safe: 'p3r2c1-2 p3r3c1-2' });
  });

  it('left page copies its right neighbour', () => {
    spread(4).strip('p2r1c1', 'mimic mimic dragon').strip('p2r2c1', 'mimic rubble').expect({ deadly: 'p2r1c1-3', safe: 'p2r2c1-2' });
  });

  it('always copies toward the inside of the book, never the other way', () => {
    spread(4).strip('p3r1c1', 'mimic dragon').expect({ safe: 'p3r1c1', deadly: 'p3r1c2' });   // right page: the Dragon is on its right
    spread(4).strip('p2r1c5', 'dragon mimic').expect({ safe: 'p2r1c6', deadly: 'p2r1c5' });   // left page: the Dragon is on its left
  });

  it('copies across the gutter in both directions', () => {
    spread(4).put('p2r1c8', 'mimic').put('p3r1c1', 'troll').put('p3r2c1', 'mimic').put('p2r2c8', 'troll')
      .expect({ deadly: 'p2r1c8 p3r2c1' });
  });

  it('two Mimics facing each other across the gutter copy nothing and do not recurse forever', () => {
    spread(4).put('p2r1c8', 'mimic').put('p3r1c1', 'mimic').put('p2r1c7', 'troll').put('p3r1c2', 'troll').expect({ safe: 'p2r1c8 p3r1c1', deadly: 'p2r1c7 p3r1c2' });
    spread(4).strip('p2r1c8', 'mimic mimic mimic mimic').put('p2r1c7', 'troll').expect({ safe: 'p2r1c8 p3r1c1-3' });   // cycle p2c8 <-> p3c1, the chain behind it copies nothing
  });

  it('a Mimic next to terrain, an item, a Number or a Wall copies nothing and stays passable', () => {
    spread(6).fill('rubble').down('p3r1c1', 'spikes gold wall n3 torch').down('p3r1c2', 'mimic mimic mimic mimic mimic')
      .expect({ safe: 'p3r1-5c2', deadly: 'p3r1c1', impassable: 'p3r3c1' });
    spread(4).strip('p3r1c1', 'thief mimic').expect({ safe: 'p3r1c1-2' });                // copying a Weakling: still safe
  });

  it('a Mimic copying a Dragon is deadly; a Mimic chain of three all become the Ogre', () => {
    spread(4).strip('p3r1c1', 'ogre mimic mimic mimic').expect({ deadly: 'p3r1c1-4' });
  });

  it('a Mimic still counts as a drawn creature for the Number rule', () => {
    spread(4).strip('p3r1c1', 'rubble mimic').put('p3r2c1', 'n1').expect({ safe: 'p3r2c1' });
  });

  it('a Mimic copying a Vampire converts prey; a Mimic copying a prey next to a Vampire is converted', () => {
    spread(4).strip('p3r1c1', 'vampire mimic thief').expect({ deadly: 'p3r1c1-3' });
    spread(4).strip('p3r2c1', 'bandit mimic vampire').expect({ deadly: 'p3r2c2-3' });
  });

  it('a Mimic copying a Giant crushes the creatures between it and another Giant', () => {
    spread(6).put('p2r2c2', 'giant').put('p2r3c2', 'troll').strip('p2r4c2', 'mimic giant')
      .expect({ safe: 'p2r3c2', deadly: 'p2r2c2 p2r4c2 p2r4c3' });
  });

  it('a Mimic copying Chuck makes its own page passable', () => {
    spread(5).put('p2r1c8', 'chuck').put('p3r1c1', 'mimic').put('p3r3c5', 'troll').put('p2r3c5', 'troll').expect({ safe: 'p3r3c5 p2r3c5 p3r1c1' });
    spread(5).put('p2r1c8', 'goblin').put('p3r1c1', 'mimic').put('p3r3c5', 'troll').expect({ deadly: 'p3r3c5' });   // control
  });

  it('a Mimic copying a Thief poisons adjacent Gold (it copies the powers)', () => {
    spread(4).strip('p3r2c1', 'thief mimic gold').expect({ deadly: 'p3r2c3' });
  });

  it('a Mimic at the inner edge of a book copies nothing and does not crash', () => {
    board({ pages: 1, rows: 3 }).put('p1r2c1', 'mimic').expect({ safe: 'p1r2c1' });            // right page, column 1: nothing to its left
    board({ pages: 1, rows: 3, firstPage: 2 }).put('p2r2c8', 'mimic').expect({ safe: 'p2r2c8' });
  });
});

describe('rule 6 — the Mage', () => {
  it('a lone Mage is safe and a lone Wraith is deadly', () => {
    spread(4).put('p2r1c1', 'mage').put('p3r1c1', 'wraith').expect({ safe: 'p2r1c1', deadly: 'p3r1c1' });
  });

  it('a Mage calms every Wraith on his own page, wherever it stands', () => {
    spread(6).put('p2r1c1', 'mage').put('p2r6c8', 'wraith').put('p2r3c5', 'wraith').put('p2r4c4', 'troll')
      .expect({ safe: 'p2r6c8 p2r3c5', deadly: 'p2r4c4' });
  });

  it('the effect is for the page only, not the spread (both directions, even across the gutter)', () => {
    spread(6).put('p2r3c8', 'mage').put('p3r3c1', 'wraith').put('p2r3c7', 'wraith').expect({ safe: 'p2r3c7', deadly: 'p3r3c1' });
    spread(6).put('p3r2c4', 'mage').put('p2r2c4', 'wraith').put('p3r5c5', 'wraith').expect({ deadly: 'p2r2c4', safe: 'p3r5c5' });
    board({ pages: 5, rows: 4 }).put('p2r1c1', 'mage').put('p4r1c1', 'wraith').expect({ deadly: 'p4r1c1' });
  });

  it('a Scroll in any of the eight neighbouring cells makes the Mage and the Scroll deadly', () => {
    for (const [dx, dy] of [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]) {
      const scroll = 'p2r' + (3 + dy) + 'c' + (3 + dx);
      spread(5).put('p2r3c3', 'mage').put(scroll, 'scroll').expect({ deadly: 'p2r3c3 ' + scroll });
    }
  });

  it('a Scroll two cells away changes nothing; a Scroll alone is safe', () => {
    spread(5).put('p2r3c3', 'mage').put('p2r3c5', 'scroll').put('p2r1c3', 'scroll').expect({ safe: 'p2r3c3 p2r3c5 p2r1c3' });
    spread(5).put('p2r3c3', 'scroll').expect({ safe: 'p2r3c3' });
  });

  it('Scrolls reach across the gutter (orthogonal and diagonal) but not two cells away', () => {
    spread(5).put('p2r3c8', 'mage').put('p3r3c1', 'scroll').expect({ deadly: 'p2r3c8 p3r3c1' });
    spread(5).put('p2r3c8', 'mage').put('p3r4c1', 'scroll').expect({ deadly: 'p2r3c8 p3r4c1' });
    spread(5).put('p2r3c8', 'mage').put('p3r3c2', 'scroll').expect({ safe: 'p2r3c8 p3r3c2' });
  });

  it('Scrolls reach across an outer edge using the mirrored mapping', () => {
    board({ pages: 4, rows: 5 }).put('p3r3c8', 'mage').put('p4r2c1', 'scroll').expect({ deadly: 'p3r3c8 p4r2c1' });
    board({ pages: 4, rows: 5 }).put('p3r3c8', 'mage').put('p4r3c8', 'scroll').expect({ safe: 'p3r3c8 p4r3c8' });   // the far column is not behind the edge
  });

  it('a Mage next to a Scroll is still a Mage: the Scroll stays deadly with two Scrolls around', () => {
    spread(5).put('p2r3c3', 'mage').put('p2r3c2', 'scroll').put('p2r4c4', 'scroll').expect({ deadly: 'p2r3c3 p2r3c2 p2r4c4' });
  });

  it('a Mimic copying a Wraith on the Mage\'s page is harmless (and deadly without a Mage)', () => {
    spread(5).strip('p3r1c1', 'wraith mimic').put('p3r4c4', 'mage').expect({ safe: 'p3r1c1-2' });
    spread(5).strip('p3r1c1', 'wraith mimic').expect({ deadly: 'p3r1c1-2' });
  });

  it('a calmed Wraith inside a Reaper zone is still deadly (the zone kills the cell)', () => {
    spread(6).put('p2r1c1', 'mage').put('p2r4c5', 'reaper').put('p2r4c4', 'wraith').put('p2r1c8', 'wraith').expect({ deadly: 'p2r4c4', safe: 'p2r1c8' });
  });
});

describe('rule 7 — Orcs and Dwarves', () => {
  it('3 Orcs against 2 Dwarves: the Dwarves are cut down, the Orcs stay deadly', () => {
    spread(5).strip('p2r2c1', 'orc*3').strip('p2r3c2', 'dwarf*2').expect({ deadly: 'p2r2c1-3', safe: 'p2r3c2-3' });
  });

  it('one point of contact is enough: 3 Orcs against 4 connected Dwarves, the Orcs fall', () => {
    spread(5).strip('p2r2c1', 'orc*3').strip('p2r3c3', 'dwarf*4').expect({ safe: 'p2r2c1-3', deadly: 'p2r3c3-6' });
  });

  it('a tie: both sides are wiped out and every cell becomes passable', () => {
    spread(5).strip('p2r2c1', 'orc*2').strip('p2r3c1', 'dwarf*2').expect({ safe: 'p2r2c1-2 p2r3c1-2' });
    spread(5).put('p2r2c2', 'orc').put('p2r2c3', 'dwarf').expect({ safe: 'p2r2c2-3' });
  });

  it('outside a melee, Orcs and Dwarves are deadly (alone, in groups, or only diagonally touching)', () => {
    spread(5).put('p2r1c1', 'orc').put('p2r1c5', 'dwarf').strip('p2r4c1', 'orc*3').expect({ deadly: 'p2r1c1 p2r1c5 p2r4c1-3' });
    spread(5).put('p2r2c2', 'orc').put('p2r3c3', 'dwarf').expect({ deadly: 'p2r2c2 p2r3c3' });       // a diagonal is not a side
  });

  it('groups are found across the gutter: 4 Orcs (through the gutter) beat 3 Dwarves', () => {
    spread(5).strip('p2r2c6', 'orc*4').strip('p3r3c1', 'dwarf*3').expect({ deadly: 'p2r2c6-8 p3r2c1', safe: 'p3r3c1-3' });
  });

  it('groups are found across an outer edge', () => {
    board({ pages: 5, rows: 5 }).strip('p3r2c6', 'orc*4').strip('p4r3c1', 'dwarf*3').expect({ deadly: 'p3r2c6-8 p4r2c1', safe: 'p4r3c1-3' });
  });

  it('melees are simultaneous (ENGINE assumption 5): the group beaten in any melee is wiped out', () => {
    // 3 Orcs touch 2 Dwarves (they win) and 4 Dwarves (they lose): both Orcs and the small Dwarf group die
    spread(6).strip('p2r3c3', 'orc*3').strip('p2r2c3', 'dwarf*2').strip('p2r4c4', 'dwarf*4')
      .expect({ safe: 'p2r3c3-5 p2r2c3-4', deadly: 'p2r4c4-7' });
  });

  it('a Dwarf touching two single Orcs ties with each of them', () => {
    spread(5).put('p2r2c2', 'orc').put('p2r2c3', 'dwarf').put('p2r2c4', 'orc').expect({ safe: 'p2r2c2-4' });
  });

  it('an Orc standing next to Lava still fights (the tie spares the Dwarves)', () => {
    spread(6).strip('p2r3c2', 'orc*3').strip('p2r4c2', 'dwarf*3').put('p2r2c2', 'lava')
      .expect({ deadly: 'p2r2c2 p2r3c2', safe: 'p2r3c3-4 p2r4c2-4' });                   // p2r3c2 is deadly only because of the Lava
  });

  it('a Mimic copying an Orc joins the group', () => {
    spread(5).strip('p3r2c1', 'orc mimic').strip('p3r3c1', 'dwarf*2').expect({ safe: 'p3r2c1-2 p3r3c1-2' });
  });

  it('a Bow shot removes an Orc from the group: 3 v 2 becomes a 2 v 2 tie', () => {
    const b = spread(6).put('p2r1c1', 'bow').strip('p2r1c6', 'orc*3').strip('p2r2c7', 'dwarf*2');
    b.expect({ deadly: 'p2r1c6-8', safe: 'p2r2c7-8' });
    b.expect({ safe: 'p2r1c6-8 p2r2c7-8' }, { bows: 'p2r1c1' });
  });
});

describe('rule 8 — the Vampire', () => {
  it('the Vampire is deadly and converts prey in a chain; terrain halts the spread (official example)', () => {
    spread(4).strip('p2r2c1', 'vampire bandit thief swamp cultist').expect({ deadly: 'p2r2c1-4', safe: 'p2r2c5' });
  });

  it('converts in all four orthogonal directions but never diagonally', () => {
    spread(5).put('p2r3c3', 'vampire').put('p2r2c3', 'bandit').put('p2r4c3', 'thief').put('p2r3c2', 'cultist').put('p2r3c4', 'bandit')
      .put('p2r2c2', 'bandit').expect({ deadly: 'p2r2c3 p2r4c3 p2r3c2 p2r3c4 p2r2c2' });  // p2r2c2 is orthogonal to the converted p2r2c3
    spread(5).put('p2r3c3', 'vampire').put('p2r2c2', 'bandit').put('p2r4c4', 'thief').expect({ safe: 'p2r2c2 p2r4c4' });
  });

  it('anything that is not prey halts the spread: Weakling, monster, Wall, Rubble, empty cell', () => {
    for (const halt of ['goblin', 'imp', 'kobold', 'troll', 'wall', 'rubble', 'empty', 'spikes']) {
      const b = spread(4).put('p2r2c1', 'vampire').put('p2r2c2', halt).put('p2r2c3', 'bandit');
      b.expect({ safe: 'p2r2c3' });
    }
  });

  it('the chain turns corners', () => {
    spread(6).put('p2r2c2', 'vampire').put('p2r2c3', 'bandit').put('p2r3c3', 'thief').put('p2r4c3', 'cultist').expect({ deadly: 'p2r2c3 p2r3c3 p2r4c3' });
  });

  it('the chain crosses the gutter and an outer edge', () => {
    spread(4).strip('p2r2c7', 'vampire bandit thief cultist').expect({ deadly: 'p2r2c7-8 p3r2c1-2' });
    board({ pages: 4, rows: 4 }).strip('p3r2c7', 'vampire bandit thief cultist').put('p4r3c8', 'bandit').expect({ deadly: 'p3r2c7-8 p4r2c1-2', safe: 'p4r3c8' });
  });

  it('crushed prey is not converted and does not carry the chain (ENGINE assumption 3)', () => {
    spread(6).put('p2r4c1', 'giant').put('p2r4c2', 'bandit').put('p2r4c3', 'giant').put('p2r3c2', 'vampire').put('p2r5c2', 'thief')
      .expect({ safe: 'p2r4c2 p2r5c2', deadly: 'p2r3c2' });
  });

  it('a converted Thief is a Vampire and no longer poisons Gold (ENGINE assumption 3)', () => {
    spread(4).strip('p2r2c1', 'vampire thief gold').expect({ deadly: 'p2r2c2', safe: 'p2r2c3' });
  });
});

describe('rule 9 — the Giant', () => {
  it('two aligned Giants crush the creatures between them; terrain and items stay (official example)', () => {
    spread(4).strip('p2r2c1', 'giant mummy swamp zombie gem giant').expect({ deadly: 'p2r2c1 p2r2c6 p2r2c3', safe: 'p2r2c2 p2r2c4 p2r2c5' });
  });

  it('works across the gutter on a row of the spread', () => {
    spread(4).strip('p2r2c6', 'giant empty troll ogre empty giant').expect({ safe: 'p2r2c8 p3r2c1', deadly: 'p2r2c6 p3r2c3' });
  });

  it('works along a column of one page', () => {
    spread(7).down('p3r1c4', 'giant troll spikes gold goblin giant').expect({ safe: 'p3r2c4 p3r4c4 p3r5c4', deadly: 'p3r1c4 p3r6c4 p3r3c4' });
  });

  it('the Giants stay deadly, even adjacent ones; Giants in other lines do nothing', () => {
    spread(4).put('p2r2c2', 'giant').put('p2r2c3', 'giant').put('p2r4c3', 'troll').expect({ deadly: 'p2r2c2-3 p2r4c3' });
  });

  it('same column number on the two pages is not an alignment', () => {
    spread(7).put('p2r2c3', 'giant').put('p3r6c3', 'giant').put('p2r4c3', 'troll').put('p3r4c3', 'troll').expect({ deadly: 'p2r4c3 p3r4c3' });
  });

  it('Giants on the same row but on different spreads are not aligned (outer edge)', () => {
    board({ pages: 5, rows: 4 }).strip('p3r2c6', 'giant empty troll ogre empty giant').expect({ deadly: 'p3r2c8 p4r2c1' });
  });

  it('diagonal Giants do not align', () => {
    spread(5).put('p2r2c2', 'giant').put('p2r4c4', 'giant').put('p2r3c3', 'troll').expect({ deadly: 'p2r3c3' });
  });

  it('three Giants in a row crush both gaps and stay deadly', () => {
    spread(4).strip('p2r2c1', 'giant troll giant ogre giant').expect({ safe: 'p2r2c2 p2r2c4', deadly: 'p2r2c1 p2r2c3 p2r2c5' });
  });

  it('a Wall between the Giants stays impassable (terrain unchanged)', () => {
    spread(4).strip('p2r2c1', 'giant troll wall ogre giant').expect({ impassable: 'p2r2c3', safe: 'p2r2c2 p2r2c4' });
  });

  it('crushed creatures still count for the Number rule', () => {
    spread(5).strip('p2r3c1', 'giant troll giant').put('p2r2c2', 'n3').expect({ safe: 'p2r2c2 p2r3c2' });
  });

  it('a crushed creature next to Lava is still on a deadly cell; its neighbour is safe', () => {
    spread(5).strip('p2r3c1', 'giant troll troll giant').put('p2r2c2', 'lava').expect({ deadly: 'p2r3c2', safe: 'p2r3c3' });
  });

  it('a crushed Wolf leaves the pack (ENGINE assumption 4)', () => {
    spread(5).strip('p2r2c1', 'giant wolf giant').put('p2r3c2', 'wolf').expect({ safe: 'p2r2c2 p2r3c2', deadly: 'p2r2c1 p2r2c3' });
  });
});

describe('rule 10 — the Oracle', () => {
  it('four deadly monsters among the eight neighbours: all become safe except the Wall (official example)', () => {
    spread(7).grid('p2r2c2', ['ogre rubble troll', 'wall oracle demon', 'moss skeleton rubble'])
      .expect({ safe: 'p2r2c2 p2r2c3 p2r2c4 p2r3c3 p2r3c4 p2r4c2-4', impassable: 'p2r3c2' });
  });

  it('three monsters are not enough: the neighbours keep their nature (official example)', () => {
    spread(7).grid('p2r2c2', ['ogre rubble troll', 'moss oracle rubble', 'planks demon moss'])
      .expect({ deadly: 'p2r2c2 p2r2c4 p2r4c3', safe: 'p2r3c3 p2r2c3 p2r3c2 p2r3c4' });
  });

  it('diagonal monsters count as well as orthogonal ones', () => {
    spread(7).grid('p2r2c2', ['troll . troll', '. oracle .', 'troll . troll']).expect({ safe: 'p2r2c2 p2r2c4 p2r4c2 p2r4c4' });
    spread(7).grid('p2r2c2', ['. troll .', 'troll oracle troll', '. troll .']).expect({ safe: 'p2r2c3 p2r3c2 p2r3c4 p2r4c3' });
  });

  it('eight monsters around her are all calmed', () => {
    spread(7).grid('p2r2c2', ['troll troll troll', 'troll oracle troll', 'troll troll troll']).expect({ safe: 'p2r2c2-4 p2r3c2 p2r3c4 p2r4c2-4' });
  });

  it('Weaklings, deadly terrain and Gold are not deadly monsters', () => {
    spread(7).grid('p2r2c2', ['troll goblin troll', 'spikes oracle thief', 'gold troll kobold'])
      .expect({ deadly: 'p2r2c2 p2r2c4 p2r4c3 p2r3c2', safe: 'p2r3c3' });
  });

  it('only monsters whose danger still stands count: a Wraith calmed by a Mage or a lone Wolf do not', () => {
    const trio = () => spread(7).put('p2r3c3', 'oracle').put('p2r2c2', 'troll').put('p2r2c4', 'troll').put('p2r4c3', 'troll');
    trio().put('p2r2c3', 'wraith').put('p2r1c8', 'mage').expect({ deadly: 'p2r2c2 p2r2c4 p2r4c3', safe: 'p2r2c3' });
    trio().put('p2r2c3', 'wolf').expect({ deadly: 'p2r2c2 p2r2c4 p2r4c3', safe: 'p2r2c3' });
    trio().put('p2r2c3', 'wraith').expect({ safe: 'p2r2c2 p2r2c3 p2r2c4 p2r4c3' });                    // the same Wraith uncalmed is the 4th monster
  });

  it('a deadly Wolf pack member counts, even if its partner stands outside the ring', () => {
    spread(7).put('p2r3c3', 'oracle').strip('p2r2c2', 'troll*3').strip('p2r3c1', 'wolf wolf')
      .expect({ safe: 'p2r2c2-4 p2r3c2', deadly: 'p2r3c1' });
  });

  it('every kind of danger in the ring is cancelled: Spikes, unlit Shadow, wrong Number, poisoned Gold', () => {
    spread(7).put('p2r3c3', 'oracle').strip('p2r2c2', 'troll*3').put('p2r3c2', 'ogre').put('p2r3c4', 'spikes').put('p2r4c2', 'shadow')
      .put('p2r4c3', 'n5').put('p2r4c4', 'gold').put('p2r5c4', 'thief').expect({ safe: 'p2r2c2-4 p2r3c2 p2r3c4 p2r4c2 p2r4c3 p2r4c4 p2r5c4' });
  });

  it('the Oracle herself is immune: Reaper zone, Lava, Wolf attack, Giant crush', () => {
    spread(8).put('p2r3c3', 'reaper').put('p2r3c4', 'oracle').expect({ safe: 'p2r3c4', deadly: 'p2r3c5 p2r3c2' });
    spread(8).put('p2r3c4', 'oracle').put('p2r3c5', 'lava').expect({ safe: 'p2r3c4', deadly: 'p2r3c5' });
    spread(8).strip('p2r3c1', 'wolf*3 oracle').expect({ safe: 'p2r3c4', deadly: 'p2r3c1-3' });
    spread(8).strip('p2r3c1', 'giant oracle giant').expect({ safe: 'p2r3c2', deadly: 'p2r3c1 p2r3c3' });
  });

  it('the ring beats a Reaper zone', () => {
    spread(8).put('p2r4c4', 'oracle').put('p2r3c3', 'troll').put('p2r3c4', 'troll').put('p2r3c5', 'troll').put('p2r4c3', 'troll').put('p2r4c7', 'reaper')
      .expect({ safe: 'p2r3c3-5 p2r4c3 p2r4c5 p2r5c3-5', deadly: 'p2r4c6 p2r2c6 p2r6c6 p2r4c7' });
  });

  it('the ring beats Lava: the Lava neighbour inside the ring is safe, the other neighbours are deadly', () => {
    spread(8).put('p2r4c4', 'oracle').put('p2r3c3', 'troll').put('p2r3c4', 'troll').put('p2r3c5', 'troll').put('p2r4c3', 'troll').put('p2r4c6', 'lava')
      .expect({ safe: 'p2r4c5 p2r3c5', deadly: 'p2r4c6 p2r3c6 p2r5c6 p2r4c7' });
  });

  it('the ring reaches across the gutter', () => {
    spread(6).put('p2r3c8', 'oracle').put('p2r2c7', 'troll').put('p3r2c1', 'troll').put('p3r4c1', 'troll').put('p2r4c8', 'troll').put('p3r3c2', 'troll')
      .expect({ safe: 'p2r2c7 p3r2c1 p3r4c1 p2r4c8', deadly: 'p3r3c2' });
  });

  it('the ring reaches across an outer edge through the mirrored column', () => {
    board({ pages: 4, rows: 6 }).put('p3r3c8', 'oracle').put('p4r2c1', 'troll').put('p4r3c1', 'troll').put('p4r4c1', 'troll').put('p3r2c8', 'troll').put('p4r3c8', 'troll')
      .expect({ safe: 'p4r2c1 p4r3c1 p4r4c1 p3r2c8', deadly: 'p4r3c8' });
  });

  it('a corner Oracle has too few neighbours to reach four monsters', () => {
    spread(5).put('p2r1c1', 'oracle').put('p2r1c2', 'troll').put('p2r2c1', 'troll').put('p2r2c2', 'troll').expect({ deadly: 'p2r1c2 p2r2c1 p2r2c2', safe: 'p2r1c1' });
  });

  it('the Reaper is a deadly monster itself: it counts towards the threshold of four (ENGINE assumption 9)', () => {
    const ring = third => spread(7).put('p2r3c3', 'oracle').strip('p2r2c2', 'troll*3').put('p2r3c4', third);
    ring('reaper').expect({ safe: 'p2r2c2-4 p2r3c4' });                          // 3 Trolls + the Reaper: the ring holds, even against the Reaper's own zone
    ring('goblin').expect({ deadly: 'p2r2c2-4' });                               // control: 3 Trolls only
  });

  it('the Oracle is a creature for the Number rule', () => {
    spread(5).put('p2r2c2', 'oracle').put('p2r3c3', 'n1').expect({ safe: 'p2r3c3' });
  });
});

describe('rule 11 — the Reaper', () => {
  const zone = (page, row, col, maxRow, maxCol) => {
    const dead = [], ok = [];
    for (let r = 1; r <= maxRow; r++) for (let c = 1; c <= maxCol; c++) (Math.max(Math.abs(r - row), Math.abs(c - col)) <= 2 ? dead : ok).push('p' + page + 'r' + r + 'c' + c);
    return { deadly: dead.join(' '), safe: ok.join(' ') };
  };

  it('every cell within two cells is deadly (5x5, diagonals included), the Reaper too; three cells away is safe', () => {
    spread(7).put('p2r4c4', 'reaper').expect(zone(2, 4, 4, 7, 8));
  });

  it('the zone is clipped by the real edges of the book without errors', () => {
    spread(7).put('p2r1c1', 'reaper').expect({ deadly: 'p2r1-3c1-3', safe: 'p2r4c1 p2r1c4 p2r4c4' });
  });

  it('the zone crosses the gutter', () => {
    spread(7).put('p2r4c7', 'reaper').expect({ deadly: 'p2r2-6c5-8 p3r2-6c1', safe: 'p3r2-6c2 p3r1c1 p3r7c1 p2r1c5' });
    spread(7).put('p2r4c8', 'reaper').expect({ deadly: 'p3r2-6c1-2 p2r2-6c6-8', safe: 'p3r2-6c3 p2r2-6c5 p3r1c1-2' });
  });

  it('the zone crosses an outer edge using the mirrored column (never the same column number)', () => {
    board({ pages: 4, rows: 7 }).put('p3r4c7', 'reaper').expect({ deadly: 'p3r2-6c5-8 p4r2-6c1', safe: 'p4r2-6c2 p4r4c8 p3r1c5' });
    board({ pages: 4, rows: 7 }).put('p3r4c8', 'reaper').expect({ deadly: 'p4r2-6c1-2 p3r2-6c6-8', safe: 'p4r2-6c3 p4r4c8' });
    board({ pages: 4, rows: 7 }).put('p4r4c1', 'reaper').expect({ deadly: 'p3r2-6c7-8 p4r2-6c1-3', safe: 'p3r2-6c6 p3r4c1' });
  });

  it('makes Weaklings, items, safe terrain and matching Numbers deadly, but Walls stay impassable', () => {
    spread(8).put('p2r4c4', 'reaper').put('p2r4c5', 'goblin').put('p2r3c3', 'gold').put('p2r5c5', 'torch').put('p2r2c4', 'n0')
      .put('p2r6c4', 'rubble').put('p2r4c6', 'bridge').put('p2r4c3', 'wall')
      .expect({ deadly: 'p2r4c5 p2r3c3 p2r5c5 p2r2c4 p2r6c4 p2r4c6', impassable: 'p2r4c3' });
  });

  it('the Oracle is immune to the zone', () => {
    spread(8).put('p2r4c4', 'reaper').put('p2r4c5', 'oracle').expect({ safe: 'p2r4c5', deadly: 'p2r4c6 p2r4c3' });
  });

  it('a Chuck page is safe from a Reaper on it, but the zone still reaches the other page', () => {
    spread(8).put('p3r4c2', 'reaper').put('p3r1c8', 'chuck').expect({ deadly: 'p2r2-6c8', safe: 'p3r2-6c1-4 p2r4c7' });
  });

  it('a Mimic copying a Reaper projects the zone from its own cell', () => {
    spread(8).strip('p3r4c1', 'reaper mimic').expect({ deadly: 'p3r4c4 p3r4c2', safe: 'p3r4c5' });
  });
});

describe('rule 12 — the Titan', () => {
  const tb = () => board({ pages: 9, rows: 9 });
  const band = (pages, rows) => pages.map(p => 'p' + p + 'r' + rows + 'c1-8').join(' ');

  it('makes a band of 3 rows across 3 spreads (6 pages) deadly: own row, the row above, the row below', () => {
    tb().put('p4r5c3', 'titan').expect({
      deadly: band([2, 3, 4, 5, 6, 7], '4-6'),
      safe: [band([2, 3, 4, 5, 6, 7], '3'), band([2, 3, 4, 5, 6, 7], '7'), band([1, 8, 9], '4-6'), band([2, 7], '1-2'), band([4, 5], '8-9')].join(' '),
    });
  });

  it('a Titan on the right page of its spread gives the same band', () => {
    tb().put('p5r5c3', 'titan').expect({ deadly: band([2, 3, 4, 5, 6, 7], '4-6'), safe: band([1, 8, 9], '4-6') });
  });

  it('on the lone first page the band covers only the available spreads', () => {
    tb().put('p1r3c3', 'titan').expect({ deadly: band([1, 2, 3], '2-4'), safe: band([4], '2-4') + ' p1r5c1 p1r1c1' });
  });

  it('at the end of the book the band stops at the last page', () => {
    tb().put('p9r5c3', 'titan').expect({ deadly: band([6, 7, 8, 9], '4-6'), safe: band([5], '4-6') });
    tb().put('p8r5c3', 'titan').expect({ deadly: band([6, 7, 8, 9], '4-6'), safe: band([5], '4-6') });
  });

  it('is clipped by the first and last row', () => {
    tb().put('p4r1c3', 'titan').expect({ deadly: band([2, 7], '1-2'), safe: band([2, 7], '3-9') });
    tb().put('p4r9c3', 'titan').expect({ deadly: band([2, 7], '8-9'), safe: band([2, 7], '1-7') });
  });

  it('two Titans produce two bands', () => {
    tb().put('p2r3c3', 'titan').put('p8r7c3', 'titan').expect({ deadly: band([1, 2, 3, 4, 5], '2-4') + ' ' + band([6, 7, 8, 9], '6-8'), safe: band([6, 7], '2-4') + ' ' + band([1, 2, 3, 4, 5], '6-8') });
  });

  it('everything inside the band is deadly and wall-like, the Titan too', () => {
    const b = tb().put('p4r5c3', 'titan').put('p2r5c1', 'goblin').put('p3r4c2', 'gold').put('p5r6c8', 'rubble').put('p6r5c5', 'torch');
    const ev = b.expect({ deadly: 'p2r5c1 p3r4c2 p5r6c8 p6r5c5 p4r5c3' });
    for (const p of ['p2r5c1', 'p3r4c2', 'p5r6c8', 'p6r5c5', 'p4r5c3']) assert.equal(ev.info(b.idx(p)).impassable, true, p + ' acts as a Wall');
    assert.equal(ev.info(b.idx('p1r5c1')).impassable, false);
  });

  it('an Oracle inside the band stays safe and passable (immunity wins, ENGINE assumption 16); her band neighbours stay wall-like', () => {
    const b = tb().put('p4r5c3', 'titan').put('p7r5c4', 'oracle');
    const ev = b.expect({ safe: 'p7r5c4', deadly: 'p7r5c5 p7r4c4' });
    assert.equal(ev.info(b.idx('p7r5c4')).passable, true);
    assert.equal(ev.info(b.idx('p7r5c5')).impassable, true);
  });

  it('info() of an Oracle inside the band is not both passable and impassable', () => {
    const b = tb().put('p4r5c3', 'titan').put('p7r5c4', 'oracle');
    const i = b.info('p7r5c4');
    assert.equal(i.passable && i.impassable, false);
  });

  it('blocks torchlight: a Shadow behind the band stays dark', () => {
    tb().put('p4r5c3', 'titan').put('p4r1c5', 'torch').put('p4r8c5', 'shadow').expect({ deadly: 'p4r8c5' });
    tb().put('p4r1c5', 'torch').put('p4r8c5', 'shadow').expect({ safe: 'p4r8c5' });          // control: no Titan
  });

  it('blocks Bow arrows', () => {
    tb().put('p4r4c3', 'titan').put('p4r1c5', 'bow').put('p4r6c5', 'troll').expect({ deadly: 'p4r6c5' }, { bows: 'p4r1c5' });
    tb().put('p4r1c5', 'bow').put('p4r6c5', 'troll').expect({ safe: 'p4r6c5' }, { bows: 'p4r1c5' });  // control: no Titan
  });

  it('stays a wall under Chuck: impassable, not safe; outside the band Chuck\'s page is passable', () => {
    tb().put('p4r5c3', 'titan').put('p4r8c8', 'chuck').put('p4r9c1', 'troll')
      .expect({ impassable: 'p4r4-6c1-8', safe: 'p4r9c1 p4r8c8', deadly: 'p5r4-6c1-8 p3r4-6c1-8' });
  });
});

describe('rule 13 — Chuck', () => {
  it('his whole page becomes passable: monsters, deadly terrain, packs, Reaper, Lava, wrong Numbers, Shadows, items', () => {
    const b = spread(6).put('p3r6c4', 'chuck').put('p3r1c1-8', 'ogre').strip('p3r2c1', 'spikes swamp pit lava reaper wolf wolf n5')
      .strip('p3r3c1', 'orc dwarf vampire bandit giant shadow gold thief').strip('p3r4c1', 'zombie wraith medusa rat')
      .put('p2r1c1', 'ogre').put('p2r2c1', 'spikes');
    const ev = b.ev();
    for (const i of b.idxs('p3r1-6c1-8')) assert.equal(ev.state[i], ST.SAFE, b.pos(i) + ' should be passable on Chuck\'s page');
    b.check(ev, { deadly: 'p2r1c1 p2r2c1' });
  });

  it('Walls remain impassable on his page', () => {
    spread(5).put('p3r1c1', 'chuck').put('p3r3c3', 'wall').put('p3r2c2', 'troll').expect({ impassable: 'p3r3c3', safe: 'p3r2c2' });
  });

  it('only his own page: the facing page keeps its dangers; Lava on the other page still reaches over the gutter', () => {
    spread(5).put('p3r1c1', 'chuck').put('p2r3c3', 'troll').put('p3r3c3', 'troll').expect({ deadly: 'p2r3c3', safe: 'p3r3c3' });
    spread(5).put('p3r1c4', 'chuck').put('p2r3c8', 'lava').expect({ safe: 'p3r3c1', deadly: 'p2r3c7 p2r3c8' });
  });

  it('a Reaper on his page cannot hurt his page but still reaches the neighbouring page', () => {
    spread(8).put('p3r1c8', 'chuck').put('p3r3c1', 'reaper').expect({ safe: 'p3r1-5c1-3', deadly: 'p2r1-5c7-8' });
  });

  it('works on the lone first page and with two Chucks on facing pages', () => {
    board({ pages: 3, rows: 4 }).put('p1r1c1', 'chuck').put('p1r3c3', 'troll').put('p2r3c3', 'troll').expect({ safe: 'p1r3c3 p1r1c1', deadly: 'p2r3c3' });
    spread(5).put('p2r1c1', 'chuck').put('p3r1c1', 'chuck').put('p2r3c3', 'troll').put('p3r3c3', 'spikes').expect({ safe: 'p2r3c3 p3r3c3' });
  });
});

describe('rule 14 — deadly terrain', () => {
  it('Spikes, Swamps and Pits are deadly and do nothing to their neighbours', () => {
    spread(4).put('p2r2c2', 'spikes').put('p2r2c4', 'swamp').put('p3r2c1', 'pit')
      .expect({ deadly: 'p2r2c2 p2r2c4 p3r2c1', safe: 'p2r2c3 p2r1c2 p2r3c2 p2r2c8 p3r2c2' });
  });

  it('deadly terrain is not a creature: a Number 0 beside it is safe', () => {
    spread(4).put('p2r2c2', 'spikes').put('p2r3c3', 'n0').put('p2r3c2', 'swamp').expect({ safe: 'p2r3c3' });
  });

  it('is deadly on the gutter and the outer edge of the book', () => {
    board({ pages: 4, rows: 3 }).put('p2r1c8', 'pit').put('p3r1c8', 'spikes').put('p4r1c1', 'swamp').expect({ deadly: 'p2r1c8 p3r1c8 p4r1c1', safe: 'p3r1c1 p4r1c2' });
  });
});

describe('rule 15 — safe terrain and the Bridge', () => {
  it('Rubble, Moss, Planks and the Bridge are safe even when surrounded by monsters', () => {
    for (const t of ['rubble', 'moss', 'planks', 'bridge']) {
      spread(5).put('p2r3c3', t).put('p2r2c3 p2r4c3 p2r3c2 p2r3c4', 'troll').expect({ safe: 'p2r3c3' });
    }
  });

  it('a Bridge does not neutralise the deadly cells around it', () => {
    spread(4).strip('p2r2c1', 'bridge spikes goblin').expect({ safe: 'p2r2c1 p2r2c3', deadly: 'p2r2c2' });
  });

  it('safe terrain in a corner and across page edges stays safe', () => {
    board({ pages: 4, rows: 3 }).put('p1r1c1', 'moss').put('p2r3c8', 'planks').put('p3r1c1', 'bridge').put('p4r3c8', 'rubble').expect({ safe: 'p1r1c1 p2r3c8 p3r1c1 p4r3c8' });
  });
});

describe('rule 16 — the Wall', () => {
  it('is impassable and not deadly', () => {
    const b = spread(5).put('p2r3c3', 'wall');
    const ev = b.expect({ impassable: 'p2r3c3' });
    const info = ev.info(b.idx('p2r3c3'));
    assert.deepEqual([info.finalState, info.impassable, info.deadly, info.passable], ['IMPASSABLE', true, false, false]);
  });

  it('nothing makes it passable or deadly: Reaper, Lava, Wolf attack, Chuck, Oracle ring', () => {
    spread(8).put('p2r1c1', 'reaper').put('p2r2c2', 'wall').put('p2r5c5', 'lava').put('p2r5c6', 'wall').strip('p2r7c1', 'wolf*3 wall')
      .put('p3r1c1', 'chuck').put('p3r3c3', 'wall').put('p3r7c5', 'oracle').strip('p3r6c4', 'troll troll troll').put('p3r7c4', 'troll').put('p3r7c6', 'wall')
      .expect({ impassable: 'p2r2c2 p2r5c6 p2r7c4 p3r3c3 p3r7c6' });
  });

  it('is not a creature: Number 0 beside a Wall is safe, Number 1 is deadly', () => {
    spread(5).put('p2r2c2', 'wall').put('p2r3c3', 'n0').expect({ safe: 'p2r3c3' });
    spread(5).put('p2r2c2', 'wall').put('p2r3c3', 'n1').expect({ deadly: 'p2r3c3' });
  });

  it('blocks torchlight (official example) while light passes through creatures and items without a Wall', () => {
    spread(4).strip('p2r2c1', 'torch troll wall rubble shadow').expect({ deadly: 'p2r2c5 p2r2c2', impassable: 'p2r2c3' });
    spread(4).strip('p2r2c1', 'torch troll rubble gold shadow').expect({ safe: 'p2r2c5', deadly: 'p2r2c2' });
  });
});

describe('rule 17 — Lava', () => {
  it('Lava and its four orthogonal neighbours are deadly, the diagonals are not', () => {
    spread(7).put('p2r4c4', 'lava').expect({ deadly: 'p2r4c4 p2r3c4 p2r5c4 p2r4c3 p2r4c5', safe: 'p2r3c3 p2r3c5 p2r5c3 p2r5c5 p2r2c4 p2r6c4 p2r4c2 p2r4c6' });
  });

  it('whatever the neighbour holds (official example): Gold and Thief die, Goblin and Rubble beyond are safe', () => {
    spread(4).strip('p2r2c1', 'goblin gold lava thief rubble').expect({ deadly: 'p2r2c2 p2r2c3 p2r2c4', safe: 'p2r2c1 p2r2c5' });
  });

  it('reaches over the gutter in the same row only', () => {
    spread(5).put('p2r3c8', 'lava').expect({ deadly: 'p2r3c8 p3r3c1 p2r3c7', safe: 'p3r2c1 p3r4c1 p3r3c2' });
  });

  it('reaches over an outer edge through the mirrored column only', () => {
    board({ pages: 4, rows: 5 }).put('p3r3c8', 'lava').expect({ deadly: 'p4r3c1 p3r3c7', safe: 'p4r2c1 p4r4c1 p4r3c2 p4r3c8' });
    board({ pages: 4, rows: 5 }).put('p4r3c1', 'lava').expect({ deadly: 'p3r3c8', safe: 'p3r2c8 p3r4c8 p3r3c1' });
  });

  it('in a corner it only reaches the cells that exist', () => {
    spread(4).put('p2r1c1', 'lava').expect({ deadly: 'p2r1c2 p2r2c1', safe: 'p2r2c2' });
  });

  it('a creature beside Lava is not removed from any count (Number, Wolf pack, Rats)', () => {
    spread(6).put('p2r4c3', 'lava').put('p2r3c3', 'goblin').put('p2r2c4', 'n1').expect({ deadly: 'p2r3c3', safe: 'p2r2c4' });
    spread(6).put('p2r4c3', 'lava').strip('p2r3c3', 'wolf wolf').expect({ deadly: 'p2r3c3 p2r3c4' });                 // p2r3c4 is deadly only through the pack
    spread(8).strip('p2r1c1', rep('rat', 10)).put('p2r2c1', 'lava').expect({ deadly: 'p2r1c1 p2r1c8 p3r1c2' });
  });

  it('a matching Number or a lit Shadow beside Lava is still deadly', () => {
    spread(6).put('p2r4c4', 'lava').put('p2r3c4', 'n0').expect({ deadly: 'p2r3c4' });
    spread(6).put('p2r4c4', 'lava').put('p2r4c5', 'shadow').put('p2r4c8', 'torch').expect({ deadly: 'p2r4c5' });
  });
});

describe('rule 18 — the Tunnel', () => {
  const pairs = () => board({ pages: 4, rows: 6 }).put('p1r2c3', 'tunnel').put('p2r5c6', 'tunnel').put('p3r1c1', 'tunnel').put('p4r6c8', 'tunnel');

  it('pairs one Tunnel on the front with one on the back of the same leaf, at different coordinates', () => {
    const b = pairs();
    const { links, problems } = b.book.tunnelLinks();
    assert.deepEqual(problems, []);
    assert.equal(links.get(b.idx('p1r2c3')), b.idx('p2r5c6'));
    assert.equal(links.get(b.idx('p2r5c6')), b.idx('p1r2c3'));
    assert.equal(links.get(b.idx('p3r1c1')), b.idx('p4r6c8'));       // leaf 2 pairs with leaf 2 only, never with leaf 1
    assert.equal(links.get(b.idx('p4r6c8')), b.idx('p3r1c1'));
    assert.deepEqual(b.book.validate(), []);
  });

  it('every Tunnel cell is safe and reports its partner', () => {
    const b = pairs();
    const ev = b.expect({ safe: 'p1r2c3 p2r5c6 p3r1c1 p4r6c8' });
    assert.equal(ev.info(b.idx('p1r2c3')).traversal.tunnelPartner, b.idx('p2r5c6'));
    assert.equal(ev.info(b.idx('p4r6c8')).traversal.tunnelPartner, b.idx('p3r1c1'));
  });

  it('invalid pairings are reported by validate(): single, two on one face, pages of two different leaves', () => {
    const one = board({ pages: 4, rows: 3 }).put('p1r1c1', 'tunnel');
    assert.equal(one.book.validate().length, 1);
    assert.match(one.book.validate()[0], /leaf 1/i);
    const twoFront = board({ pages: 4, rows: 3 }).put('p1r1c1', 'tunnel').put('p1r2c2', 'tunnel').put('p2r1c1', 'tunnel');
    assert.equal(twoFront.book.validate().length, 1);
    const crossLeaf = board({ pages: 4, rows: 3 }).put('p2r1c1', 'tunnel').put('p3r1c1', 'tunnel');    // p2 and p3 touch at the gutter but are on different leaves
    assert.equal(crossLeaf.book.validate().length, 2);
    assert.equal(crossLeaf.book.tunnelLinks().links.size, 0);
    assert.equal(board({ pages: 3, rows: 3 }).put('p3r1c1', 'tunnel').book.validate().length, 1);     // last page has no back face
  });

  it('an unpaired Tunnel behaves as a plain safe cell (ENGINE assumption 12)', () => {
    const b = board({ pages: 4, rows: 3 }).put('p1r1c1', 'tunnel');
    const ev = b.expect({ safe: 'p1r1c1' });
    assert.equal(ev.info(b.idx('p1r1c1')).traversal.tunnelPartner, null);
  });

  it('a Tunnel cell can still be made deadly by other rules (Reaper zone, Lava)', () => {
    const b = pairs().put('p1r4c3', 'reaper').put('p4r5c8', 'lava');
    b.expect({ deadly: 'p1r2c3 p4r6c8', safe: 'p2r5c6 p3r1c1' });
  });
});

describe('rule 19 — Number', () => {
  const around = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];

  it('is safe exactly when the digit equals the number of creatures among the eight neighbours (all 81 pairs)', () => {
    for (let k = 0; k <= 8; k++) {
      for (let v = 0; v <= 8; v++) {
        const b = spread(5).num('p2r3c4', v);
        around.slice(0, k).forEach(([dx, dy]) => b.put('p2r' + (3 + dy) + 'c' + (4 + dx), 'goblin'));
        b.expect(v === k ? { safe: 'p2r3c4' } : { deadly: 'p2r3c4' });
      }
    }
  });

  it('official example: three creatures match a 3, two or four do not', () => {
    spread(5).num('p2r2c2', 3).put('p2r1c1', 'ogre').put('p2r1c3', 'troll').put('p2r3c2', 'demon').expect({ safe: 'p2r2c2' });
    spread(5).num('p2r2c2', 3).put('p2r1c1', 'ogre').put('p2r3c2', 'troll').expect({ deadly: 'p2r2c2' });
    spread(5).num('p2r2c2', 3).put('p2r1c1', 'ogre').put('p2r1c3', 'troll').put('p2r3c2', 'demon').put('p2r3c3', 'imp').expect({ deadly: 'p2r2c2' });
  });

  it('every kind of creature counts as one (monsters, weaklings, specials)', () => {
    const kinds = [...MONSTERS, ...WEAKLINGS, 'rat', 'wolf', 'mimic', 'mage', 'orc', 'dwarf', 'vampire', 'giant', 'oracle'];
    for (const k of kinds) spread(5).num('p2r3c4', 1).put('p2r2c3', k).expect({ safe: 'p2r3c4' });
  });

  it('terrain, items and other Numbers are not creatures', () => {
    spread(5).num('p2r3c4', 0).strip('p2r2c3', 'rubble spikes wall').strip('p2r3c3', 'gold . torch').strip('p2r4c3', 'bow mask n5').expect({ safe: 'p2r3c4' });
    spread(5).num('p2r3c4', 0).strip('p2r2c3', 'sword mirror scroll').strip('p2r3c3', 'molotov . gem').strip('p2r4c3', 'planks pit swamp').expect({ safe: 'p2r3c4' });
  });

  it('creatures two cells away are not counted', () => {
    spread(5).num('p2r3c4', 0).put('p2r3c6', 'goblin').put('p2r1c4', 'goblin').expect({ safe: 'p2r3c4' });
  });

  it('a corner Number only has three neighbours: 3 can match, 4 never can', () => {
    const corner = v => board({ pages: 3, rows: 4 }).num('p1r1c1', v).put('p1r1c2', 'goblin').put('p1r2c1', 'goblin').put('p1r2c2', 'goblin');
    corner(3).expect({ safe: 'p1r1c1' });
    corner(4).expect({ deadly: 'p1r1c1' });
  });

  it('counts across the gutter', () => {
    spread(5).num('p2r3c8', 3).put('p3r2c1', 'goblin').put('p3r3c1', 'goblin').put('p3r4c1', 'goblin').expect({ safe: 'p2r3c8' });
    spread(5).num('p3r3c1', 3).put('p2r2c8', 'goblin').put('p2r3c8', 'goblin').put('p2r4c8', 'goblin').expect({ safe: 'p3r3c1' });
    spread(5).num('p2r3c8', 2).put('p3r2c1', 'goblin').put('p3r3c1', 'goblin').put('p3r4c1', 'goblin').expect({ deadly: 'p2r3c8' });
  });

  it('counts across an outer edge through the mirrored column', () => {
    const b = () => board({ pages: 4, rows: 5 });
    b().num('p3r3c8', 3).put('p4r2c1', 'goblin').put('p4r3c1', 'goblin').put('p4r4c1', 'goblin').expect({ safe: 'p3r3c8' });
    b().num('p4r3c1', 3).put('p3r2c8', 'goblin').put('p3r3c8', 'goblin').put('p3r4c8', 'goblin').expect({ safe: 'p4r3c1' });
    b().num('p3r3c8', 1).put('p4r3c8', 'goblin').expect({ deadly: 'p3r3c8' });          // the same column number on the back is NOT adjacent
    b().num('p3r3c8', 1).put('p4r3c1', 'goblin').expect({ safe: 'p3r3c8' });
  });

  it('a digit above 8 is invalid: reported by validate() and never safe', () => {
    const b = spread(5).put('p2r3c3', 'number', 9);
    assert.equal(b.book.validate().length, 1);
    b.expect({ deadly: 'p2r3c3' });
    spread(5).num('p2r3c4', 8).strip('p2r2c3', 'goblin*3').put('p2r3c3', 'goblin').put('p2r3c5', 'goblin').strip('p2r4c3', 'goblin*3').expect({ safe: 'p2r3c4' });
  });

  it('other rules still apply to the Number cell: Lava beside it, and a Chuck page only protects its own page', () => {
    spread(6).num('p2r3c3', 0).put('p2r3c4', 'lava').expect({ deadly: 'p2r3c3' });
    spread(6).num('p2r3c3', 5).put('p3r1c1', 'chuck').expect({ deadly: 'p2r3c3' });                   // wrong digit, other page
    spread(6).num('p3r3c3', 5).put('p3r1c1', 'chuck').expect({ safe: 'p3r3c3' });
  });
});

