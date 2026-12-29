'use strict';
/*
 * Rules tests, part 2: items (20-25), the local rules (Medusa/Mirror, Boss), rule-set hygiene and invariants.
 * Same sources as rules.test.js: the official rules page and ENGINE.md assumptions, never the evaluator code.
 * `{ bows, molotovs, swordKills }` options model what the path has already reached.
 */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { DD, ST, board, spread, rep, mulberry32 } = require('./helpers');

describe('rule 20 — safe items', () => {
  const ORTH = [[0, -1], [1, 0], [0, 1], [-1, 0]];
  const DIAG = [[-1, -1], [1, -1], [1, 1], [-1, 1]];

  it('Gold and Gems are safe alone and beside any non-Thief', () => {
    spread(5).put('p2r3c3', 'gold').put('p2r3c6', 'gem').put('p2r2c3', 'goblin').put('p2r3c5', 'bandit').put('p2r4c6', 'troll').expect({ safe: 'p2r3c3 p2r3c6', deadly: 'p2r4c6' });
  });

  it('a Thief on any of the four orthogonal cells poisons Gold and Gems, a diagonal Thief does not', () => {
    for (const item of ['gold', 'gem']) {
      for (const [dx, dy] of ORTH) spread(5).put('p2r3c3', item).put('p2r' + (3 + dy) + 'c' + (3 + dx), 'thief').expect({ deadly: 'p2r3c3', safe: 'p2r' + (3 + dy) + 'c' + (3 + dx) });
      for (const [dx, dy] of DIAG) spread(5).put('p2r3c3', item).put('p2r' + (3 + dy) + 'c' + (3 + dx), 'thief').expect({ safe: 'p2r3c3' });
    }
  });

  it('works across the gutter and across an outer edge (mirrored column)', () => {
    spread(5).put('p2r2c8', 'gold').put('p3r2c1', 'thief').expect({ deadly: 'p2r2c8' });
    spread(5).put('p2r2c8', 'gold').put('p3r3c1', 'thief').expect({ safe: 'p2r2c8' });
    board({ pages: 4, rows: 4 }).put('p3r2c8', 'gem').put('p4r2c1', 'thief').expect({ deadly: 'p3r2c8' });
    board({ pages: 4, rows: 4 }).put('p3r2c8', 'gem').put('p4r2c8', 'thief').expect({ safe: 'p3r2c8' });
  });

  it('a Scroll is safe alone; with a Mage among its eight neighbours the Scroll and the Mage are both deadly', () => {
    spread(5).put('p2r2c2', 'scroll').expect({ safe: 'p2r2c2' });
    spread(5).put('p2r1c1', 'scroll').put('p2r2c2', 'mage').expect({ deadly: 'p2r1c1 p2r2c2' });                // diagonal, in the corner
    spread(5).put('p2r3c3', 'mage').put('p2r3c4', 'scroll').put('p2r1c1', 'scroll').expect({ deadly: 'p2r3c3 p2r3c4', safe: 'p2r1c1' });
  });

  it('a Thief and a Mage can poison different items in the same book', () => {
    spread(6).strip('p2r1c1', 'thief gold').strip('p2r4c1', 'mage scroll').expect({ deadly: 'p2r1c2 p2r4c1 p2r4c2', safe: 'p2r1c1' });
  });
});

describe('rule 21 — Torches and Shadows', () => {
  it('an unlit Shadow is deadly; a Torch is safe', () => {
    spread(5).put('p2r3c3', 'shadow').put('p2r1c1', 'torch').expect({ deadly: 'p2r3c3', safe: 'p2r1c1' });
  });

  it('the beam runs through creatures, items and terrain along the row, and does not make monsters safe (official example)', () => {
    spread(4).strip('p2r2c1', 'torch troll rubble gold shadow').expect({ safe: 'p2r2c5', deadly: 'p2r2c2' });
    spread(4).strip('p2r2c1', 'torch spikes goblin moss shadow').expect({ safe: 'p2r2c5' });
  });

  it('lights the whole column of its page, in both directions', () => {
    spread(8).put('p2r4c3', 'torch').put('p2r1c3', 'shadow').put('p2r8c3', 'shadow').expect({ safe: 'p2r1c3 p2r8c3' });
  });

  it('lights nothing diagonally', () => {
    spread(5).put('p2r3c3', 'torch').put('p2r2c4', 'shadow').put('p2r4c2', 'shadow').expect({ deadly: 'p2r2c4 p2r4c2' });
  });

  it('a row spans both pages of the spread (gutter), a column stays on its page', () => {
    spread(8).put('p2r3c2', 'torch').put('p3r3c5', 'shadow').expect({ safe: 'p3r3c5' });
    spread(8).put('p3r3c2', 'torch').put('p2r3c5', 'shadow').expect({ safe: 'p2r3c5' });
    spread(8).put('p2r1c3', 'torch').put('p2r6c3', 'shadow').put('p3r5c3', 'shadow').expect({ safe: 'p2r6c3', deadly: 'p3r5c3' });
  });

  it('never crosses the outer edge into the next spread (nor into the previous one)', () => {
    board({ pages: 5, rows: 5 }).put('p3r3c2', 'torch').put('p3r3c8', 'shadow').put('p4r3c1', 'shadow').expect({ safe: 'p3r3c8', deadly: 'p4r3c1' });
    board({ pages: 5, rows: 5 }).put('p2r3c7', 'torch').put('p2r3c1', 'shadow').put('p1r3c8', 'shadow').put('p3r3c8', 'shadow').expect({ safe: 'p2r3c1 p3r3c8', deadly: 'p1r3c8' });
  });

  it('a Wall stops the beam in the row and in the column but only on its own side', () => {
    spread(8).put('p2r4c3', 'torch').put('p2r2c3', 'wall').put('p2r1c3', 'shadow').put('p2r6c3', 'shadow').expect({ deadly: 'p2r1c3', safe: 'p2r6c3' });
    spread(8).put('p2r4c3', 'torch').put('p2r4c5', 'wall').put('p2r4c7', 'shadow').put('p2r4c1', 'shadow').expect({ deadly: 'p2r4c7', safe: 'p2r4c1' });
  });

  it('works without anybody standing on the Torch, even when the Torch cell itself is deadly', () => {
    spread(6).put('p2r3c3', 'reaper').put('p2r3c4', 'torch').put('p2r3c8', 'shadow').expect({ deadly: 'p2r3c4', safe: 'p2r3c8' });
  });
});

describe('rule 22 — the Bow', () => {
  const trolls = (b, cells) => cells.reduce((acc, c) => acc.put(c, 'troll'), b);

  it('neutralises deadly monsters exactly five cells away in the four directions, not 4 and not 6 (across pages too)', () => {
    const b = trolls(board({ pages: 4, rows: 11 }).put('p3r6c4', 'bow'), ['p4r6c1', 'p2r6c7', 'p3r1c4', 'p3r11c4', 'p3r2c4', 'p3r10c4', 'p3r6c8', 'p4r6c2', 'p2r6c8', 'p2r6c6']);
    b.expect({ deadly: 'p4r6c1 p2r6c7 p3r1c4 p3r11c4 p3r2c4 p3r10c4 p3r6c8 p4r6c2 p2r6c8 p2r6c6' });
    b.expect({ safe: 'p4r6c1 p2r6c7 p3r1c4 p3r11c4', deadly: 'p3r2c4 p3r10c4 p3r6c8 p4r6c2 p2r6c8 p2r6c6' }, { bows: 'p3r6c4' });
  });

  it('the five-cell walk crosses the gutter and the outer edge in both directions', () => {
    const cases = [['p2r3c5', 'p3r3c2'], ['p3r3c3', 'p2r3c6'], ['p3r3c6', 'p4r3c3'], ['p4r3c3', 'p3r3c6']];
    for (const [bow, target] of cases) {
      const b = board({ pages: 4, rows: 5 }).put(bow, 'bow').put(target, 'troll');
      b.beforeAfter({ deadly: target }, { safe: target }, { bows: bow });
    }
  });

  it('only deadly monsters are shot: Weaklings, a lone Wolf, terrain and Walls five cells away are unchanged', () => {
    for (const [t, state] of [['goblin', 'safe'], ['wolf', 'safe'], ['spikes', 'deadly'], ['lava', 'deadly'], ['n3', 'deadly'], ['wall', 'impassable']]) {
      spread(5).put('p2r3c1', 'bow').put('p2r3c6', t).expect({ [state]: 'p2r3c6' }, { bows: 'p2r3c1' });
    }
  });

  it('a Wall between the Bow and the target stops the arrow; creatures do not', () => {
    spread(5).put('p2r3c1', 'bow').put('p2r3c3', 'wall').put('p2r3c6', 'troll').expect({ deadly: 'p2r3c6' }, { bows: 'p2r3c1' });
    spread(5).put('p2r3c1', 'bow').put('p2r3c3', 'troll').put('p2r3c6', 'troll').expect({ safe: 'p2r3c6', deadly: 'p2r3c3' }, { bows: 'p2r3c1' });
  });

  it('the effect only exists once the Bow has been reached (activation); several Bows resolve together', () => {
    const b = spread(5).put('p2r1c1', 'bow').put('p2r1c8', 'bow').put('p2r1c6', 'troll').put('p2r1c3', 'troll');
    b.expect({ deadly: 'p2r1c6 p2r1c3' });
    b.expect({ safe: 'p2r1c6', deadly: 'p2r1c3' }, { bows: 'p2r1c1' });
    b.expect({ safe: 'p2r1c6 p2r1c3' }, { bows: 'p2r1c1 p2r1c8' });
  });

  it('a shot monster still counts for the Number rule', () => {
    spread(6).put('p2r3c1', 'bow').put('p2r3c6', 'troll').put('p2r2c7', 'n1').expect({ safe: 'p2r3c6 p2r2c7' }, { bows: 'p2r3c1' });
    spread(6).put('p2r3c1', 'bow').put('p2r3c6', 'troll').put('p2r2c7', 'n0').expect({ deadly: 'p2r2c7' }, { bows: 'p2r3c1' });
  });

  it('a Bow at the edge of the book has no target outside it and does not fail', () => {
    spread(8).put('p2r1c1', 'bow').put('p2r6c1', 'troll').expect({ safe: 'p2r6c1' }, { bows: 'p2r1c1' });
  });

  it('the Reaper is a deadly monster: a Bow five cells away shoots it and its 5x5 zone disappears (ENGINE assumption 9)', () => {
    spread(8).put('p2r3c1', 'bow').put('p2r3c6', 'reaper').put('p2r2c5', 'goblin')
      .beforeAfter({ deadly: 'p2r3c6 p2r2c5 p2r3c4 p2r1c8' }, { safe: 'p2r3c6 p2r2c5 p2r3c4 p2r1c8' }, { bows: 'p2r3c1' });
  });

  it('the Boss can never be shot', () => {
    spread(6, { local: { bossPage: 3 } }).put('p3r3c1', 'bow').put('p3r3c6', 'boss').expect({ deadly: 'p3r3c6' }, { bows: 'p3r3c1' });
  });
});

describe('rule 23 — the Sword (evaluation level; walking is in path.test.js)', () => {
  it('a Dragon is deadly until the path has slain it; only the slain Dragons are affected', () => {
    const b = spread(6).put('p2r2c2', 'dragon').put('p2r4c4', 'dragon');
    b.expect({ deadly: 'p2r2c2 p2r4c4' });
    b.expect({ safe: 'p2r2c2', deadly: 'p2r4c4' }, { swordKills: 'p2r2c2' });
  });

  it('a slain Dragon still counts for Number, but other dangers on its cell remain (Lava, Reaper)', () => {
    spread(6).put('p2r3c3', 'dragon').put('p2r2c4', 'n1').expect({ safe: 'p2r3c3 p2r2c4' }, { swordKills: 'p2r3c3' });
    spread(6).put('p2r3c3', 'dragon').put('p2r3c4', 'lava').expect({ deadly: 'p2r3c3' }, { swordKills: 'p2r3c3' });
    spread(6).put('p2r3c3', 'dragon').put('p2r3c5', 'reaper').expect({ deadly: 'p2r3c3' }, { swordKills: 'p2r3c3' });
  });
});

describe('rule 24 — the Mask (evaluation level; walking is in path.test.js)', () => {
  it('only deadly creatures are traversable under the Mask', () => {
    const b = spread(5).put('p2r2c2', 'troll').put('p2r2c3', 'spikes').put('p2r2c4', 'wall').put('p2r2c5', 'goblin').strip('p2r4c2', 'wolf wolf').put('p2r4c6', 'wolf')
      .put('p2r5c1', 'goblin').put('p2r5c2', 'lava');
    const ev = b.ev();
    const m = p => ev.info(b.idx(p)).traversal.maskTraversable;
    assert.deepEqual(['p2r2c2', 'p2r4c2', 'p2r4c3'].map(m), [true, true, true]);
    assert.deepEqual(['p2r2c3', 'p2r2c4', 'p2r2c5', 'p2r4c6'].map(m), [false, false, false, false]);
    assert.equal(ev.state[b.idx('p2r5c1')], ST.DEADLY);
    assert.equal(m('p2r5c1'), false);                                              // a harmless Goblin on a Lava-adjacent cell is deadly ground, not a deadly creature (ENGINE assumption 10)
  });
});

describe('rule 25 — the Molotov Cocktail', () => {
  const official = () => spread(8).grid('p2r3c2', ['troll ogre mummy', 'skeleton zombie .', 'swamp demon witch spider']).put('p2r4c1', 'molotov').put('p2r5c1', 'troll');

  it('destroys a Zombie two cells away together with its eight neighbours; terrain stays (official example)', () => {
    // the Swamp stays deadly; the Spider and the Troll beside the Molotov are outside the blast
    official().beforeAfter({ deadly: 'p2r3c2-4 p2r4c2-3 p2r5c2-5 p2r5c1' }, { safe: 'p2r3c2-4 p2r4c2-3 p2r5c3-4', deadly: 'p2r5c2 p2r5c5 p2r5c1' }, { molotovs: 'p2r4c1' });
  });

  it('hits Zombies one or two cells away in all four directions', () => {
    for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0], [0, -2], [2, 0], [0, 2], [-2, 0]]) {
      const z = 'p2r' + (4 + dy) + 'c' + (4 + dx);
      spread(8).put('p2r4c4', 'molotov').put(z, 'zombie').beforeAfter({ deadly: z }, { safe: z }, { molotovs: 'p2r4c4' });
    }
  });

  it('misses Zombies three cells away and diagonal ones', () => {
    spread(8).put('p2r4c1', 'molotov').put('p2r4c4', 'zombie').put('p2r5c2', 'zombie').expect({ deadly: 'p2r4c4 p2r5c2' }, { molotovs: 'p2r4c1' });
  });

  it('monsters and items disappear: poisoned Gold in the blast becomes safe, a Torch in the blast stops lighting', () => {
    spread(8).put('p2r4c1', 'molotov').put('p2r4c3', 'zombie').put('p2r5c4', 'gold').put('p2r5c5', 'thief')
      .beforeAfter({ deadly: 'p2r5c4' }, { safe: 'p2r5c4 p2r5c5' }, { molotovs: 'p2r4c1' });
    spread(8).put('p2r4c1', 'molotov').strip('p2r4c2', 'torch zombie').put('p2r4c7', 'shadow')
      .beforeAfter({ safe: 'p2r4c7' }, { deadly: 'p2r4c7' }, { molotovs: 'p2r4c1' });
  });

  it('terrain survives: Spikes, Lava and Walls inside the blast keep their effect (a Wall does not stop the throw, ENGINE assumption 8)', () => {
    spread(8).put('p2r4c1', 'molotov').strip('p2r4c2', 'wall zombie').put('p2r3c3', 'spikes').put('p2r5c4', 'lava').put('p2r3c4', 'troll')
      .expect({ safe: 'p2r4c3 p2r3c4', deadly: 'p2r3c3 p2r5c4', impassable: 'p2r4c2' }, { molotovs: 'p2r4c1' });
  });

  it('works across the gutter', () => {
    spread(7).put('p2r4c7', 'molotov').put('p3r4c1', 'zombie').put('p2r3c8', 'troll').put('p2r4c8', 'troll').put('p3r3c2', 'troll').put('p3r5c2', 'troll')
      .put('p2r5c7', 'troll').put('p3r4c3', 'troll')
      .expect({ safe: 'p2r3c8 p2r4c8 p3r3c2 p3r5c2 p3r4c1', deadly: 'p2r5c7 p3r4c3' }, { molotovs: 'p2r4c7' });
  });

  it('works across an outer edge (mirrored column)', () => {
    board({ pages: 4, rows: 7 }).put('p3r4c7', 'molotov').put('p4r4c1', 'zombie').put('p3r3c8', 'troll').put('p4r5c2', 'troll').put('p4r4c8', 'troll').put('p3r5c7', 'troll')
      .expect({ safe: 'p3r3c8 p4r5c2 p4r4c1', deadly: 'p4r4c8 p3r5c7' }, { molotovs: 'p3r4c7' });
  });

  it('changes Number counts: a 2 that was right becomes wrong, a 0 that was wrong becomes right', () => {
    const b = digit => spread(8).put('p2r4c1', 'molotov').put('p2r4c3', 'zombie').put('p2r3c4', 'troll').put('p2r5c4', 'ogre').num('p2r4c5', digit);
    b(2).beforeAfter({ safe: 'p2r4c5' }, { deadly: 'p2r4c5' }, { molotovs: 'p2r4c1' });
    b(0).beforeAfter({ deadly: 'p2r4c5' }, { safe: 'p2r4c5' }, { molotovs: 'p2r4c1' });
  });

  it('a Mimic copying a Zombie is struck as a Zombie (ENGINE assumption 8)', () => {
    spread(8).put('p3r4c5', 'molotov').strip('p3r4c2', 'zombie mimic').put('p3r3c4', 'troll').beforeAfter({ deadly: 'p3r3c4' }, { safe: 'p3r3c4' }, { molotovs: 'p3r4c5' });
  });

  it('Molotovs resolve in the order they were reached; a Zombie destroyed by the first blast is no target of the second (ENGINE assumption 8)', () => {
    // Z1 (c3) is two cells from the first Molotov; Z2 (c4) is two cells from the second and inside Z1's blast; the Troll (c5) is only inside Z2's blast
    const b = spread(8).put('p2r4c1', 'molotov').put('p2r4c6', 'molotov').put('p2r4c3', 'zombie').put('p2r4c4', 'zombie').put('p2r3c5', 'troll');
    b.expect({ deadly: 'p2r3c5' }, { molotovs: 'p2r4c1 p2r4c6' });
    b.expect({ safe: 'p2r3c5' }, { molotovs: 'p2r4c6 p2r4c1' });
  });
});

describe('local rule — Medusa and Mirror', () => {
  const med = (rows, spreads) => spread(rows, { local: { medusaSpreads: spreads || [1] } });

  it('petrifies every creature in her row up to the first Wall, even Weaklings; the Thief behind the Wall is untouched (official example)', () => {
    med(5).strip('p2r2c1', 'bandit goblin imp medusa wall thief kobold').expect({ impassable: 'p2r2c1-3 p2r2c5', deadly: 'p2r2c4', safe: 'p2r2c6-7' });
  });

  it('petrifies in her column too, again up to the first Wall', () => {
    med(8).put('p2r4c4', 'medusa').put('p2r2c4', 'goblin').put('p2r6c4', 'imp').put('p2r5c4', 'wall').put('p2r7c4', 'thief')
      .expect({ impassable: 'p2r2c4 p2r5c4', safe: 'p2r6c4 p2r7c4' });
  });

  it('terrain and items in her line are not creatures and stay as they are', () => {
    med(5).strip('p2r4c1', 'spikes gold rubble medusa').expect({ deadly: 'p2r4c1 p2r4c4', safe: 'p2r4c2 p2r4c3' });
  });

  it('other Medusas are excluded, the creature between two of them is petrified', () => {
    med(5).strip('p2r3c1', 'medusa . goblin . . medusa').expect({ deadly: 'p2r3c1 p2r3c6', impassable: 'p2r3c3' });
  });

  it('is limited to the designated spread', () => {
    med(5, []).strip('p2r2c1', 'medusa goblin').expect({ safe: 'p2r2c2', deadly: 'p2r2c1' });
    board({ pages: 5, rows: 5, local: { medusaSpreads: [1] } }).strip('p4r2c2', 'medusa . . goblin').expect({ safe: 'p4r2c5', deadly: 'p4r2c2' });
    board({ pages: 5, rows: 5, local: { medusaSpreads: [2] } }).strip('p4r2c2', 'medusa . . goblin').expect({ impassable: 'p4r2c5' });
  });

  it('her row spans the gutter but not the outer edge of her spread', () => {
    med(5).put('p2r2c6', 'medusa').put('p3r2c3', 'goblin').expect({ impassable: 'p3r2c3' });
    board({ pages: 5, rows: 5, local: { medusaSpreads: [1] } }).put('p3r2c5', 'medusa').put('p3r2c8', 'goblin').put('p4r2c1', 'goblin')
      .expect({ impassable: 'p3r2c8', safe: 'p4r2c1' });
  });

  it('a Mirror in her row or column (no Wall between) turns her to stone: her cell is safe and nothing is petrified', () => {
    med(8).put('p2r4c4', 'medusa').put('p2r1c4', 'mirror').put('p2r2c4', 'goblin').put('p2r4c1', 'imp').expect({ safe: 'p2r4c4 p2r2c4 p2r4c1' });
    med(8).put('p2r4c4', 'medusa').put('p2r4c1', 'mirror').put('p2r4c2', 'goblin').put('p2r6c4', 'imp').expect({ safe: 'p2r4c4 p2r4c2 p2r6c4' });
    med(8).put('p2r4c6', 'medusa').put('p3r4c3', 'mirror').put('p2r4c8', 'goblin').expect({ safe: 'p2r4c6 p2r4c8' });         // Mirror across the gutter
  });

  it('a Wall between the Mirror and the Medusa, or a merely diagonal Mirror, does not cancel her', () => {
    med(8).strip('p2r4c1', 'mirror wall . medusa . goblin').expect({ deadly: 'p2r4c4', impassable: 'p2r4c6' });
    med(8).put('p2r4c4', 'medusa').put('p2r2c2', 'mirror').put('p2r4c6', 'goblin').expect({ deadly: 'p2r4c4', impassable: 'p2r4c6' });
  });

  it('a Mirror only cancels the Medusa it is lined up with', () => {
    med(8).put('p2r2c2', 'medusa').put('p2r2c5', 'mirror').put('p2r2c3', 'goblin').put('p2r6c6', 'medusa').put('p2r6c3', 'goblin')
      .expect({ safe: 'p2r2c2 p2r2c3', deadly: 'p2r6c6', impassable: 'p2r6c3' });
  });

  it('a petrified creature is still a creature for the Number rule', () => {
    med(6).put('p2r2c2', 'medusa').put('p2r2c5', 'goblin').put('p2r3c6', 'n1').expect({ impassable: 'p2r2c5', safe: 'p2r3c6' });
  });

  it('the Oracle is immune to petrification', () => {
    med(5).put('p2r2c2', 'medusa').put('p2r2c5', 'oracle').expect({ safe: 'p2r2c5' });
  });

  it('Chuck does not clear petrification (ENGINE assumption 7)', () => {
    med(6).put('p2r2c2', 'medusa').put('p2r2c5', 'goblin').put('p2r6c8', 'chuck').expect({ impassable: 'p2r2c5', safe: 'p2r2c2' });
  });

  it('a petrified creature acts as a barrier in the info report', () => {
    const b = med(5).strip('p2r2c1', 'medusa goblin');
    assert.equal(b.ev().info(b.idx('p2r2c2')).impassable, true);
  });

  it('the rule can be left out of the rule set, and invalid spreads are reported', () => {
    med(5).strip('p2r2c1', 'medusa goblin').expect({ safe: 'p2r2c2' }, { rules: DD.ALL_RULE_IDS.filter(r => r !== 'L1') });
    assert.deepEqual(med(3).book.validate(), []);
    assert.equal(med(3, [9]).book.validate().length, 1);
  });
});

describe('local rule — the Boss', () => {
  const boss = () => spread(6, { local: { bossPage: 3 } }).put('p3r3c4', 'boss');
  const W = ['bazooka', 'tweezers', 'excalibur'];

  it('is deadly until all three weapons were collected on the path', () => {
    const b = boss();
    b.expect({ deadly: 'p3r3c4' });
    for (const some of [[], ['bazooka'], ['tweezers', 'excalibur'], ['bazooka', 'bazooka', 'tweezers']]) b.expect({ deadly: 'p3r3c4' }, { activation: b.act({ weapons: some }) });
    b.expect({ safe: 'p3r3c4' }, { activation: b.act({ weapons: W }) });
    b.expect({ safe: 'p3r3c4' }, { activation: b.act({ weapons: ['excalibur', 'bazooka', 'tweezers'] }) });
  });

  it('weapons lying on the board are not an inventory: they must be collected', () => {
    boss().put('p3r1c1', 'bazooka').put('p3r1c2', 'tweezers').put('p3r1c3', 'excalibur').expect({ deadly: 'p3r3c4', safe: 'p3r1c1 p3r1c2 p3r1c3' });
  });

  it('the Boss cannot be copied by a Mimic', () => {
    boss().put('p3r3c5', 'mimic').expect({ safe: 'p3r3c5', deadly: 'p3r3c4' });
  });

  it('a Boss page outside the book is reported by validate()', () => {
    assert.deepEqual(boss().book.validate(), []);
    assert.equal(spread(6, { local: { bossPage: 52 } }).book.validate().length, 1);
  });

  it('only the weapons open it: Chuck, an Oracle ring, Giants, a Molotov blast and a Bow do not (ENGINE assumptions 9 and 15)', () => {
    boss().put('p3r1c1', 'chuck').expect({ deadly: 'p3r3c4' });
    boss().put('p3r3c3', 'oracle').put('p3r2c2', 'troll').put('p3r2c3', 'troll').put('p3r2c4', 'troll').put('p3r3c2', 'troll').expect({ safe: 'p3r2c2-4 p3r3c2', deadly: 'p3r3c4' });
    boss().put('p3r3c1', 'giant').put('p3r3c7', 'giant').put('p3r3c5', 'troll').expect({ safe: 'p3r3c5', deadly: 'p3r3c4' });
    boss().put('p3r3c7', 'molotov').put('p3r3c5', 'zombie').expect({ safe: 'p3r3c5', deadly: 'p3r3c4' }, { molotovs: 'p3r3c7' });   // the blast around the Zombie covers the Boss
  });
});

describe('rule sets and evaluation hygiene', () => {
  it('the catalogue holds rules 1..25 plus the two local rules', () => {
    for (let i = 1; i <= 25; i++) assert.ok(DD.ALL_RULE_IDS.includes(i), 'rule ' + i);
    assert.ok(DD.ALL_RULE_IDS.includes('L1') && DD.ALL_RULE_IDS.includes('L2'));
    assert.equal(DD.ALL_RULE_IDS.length, 27);
  });

  it('disabled rules have no effect (Wolf pack, Mimic, Rats)', () => {
    const without = id => ({ rules: DD.ALL_RULE_IDS.filter(r => r !== id) });
    spread(5).strip('p2r2c1', 'wolf wolf').expect({ safe: 'p2r2c1-2' }, without(4));
    spread(5).strip('p3r2c1', 'troll mimic').expect({ safe: 'p3r2c2' }, without(5));
    spread(8).strip('p2r1c1', rep('rat', 10)).expect({ safe: 'p2r1c1 p3r1c2' }, without(3));
    spread(5).strip('p2r2c1', 'troll').expect({ deadly: 'p2r2c1' }, { rules: new Set(DD.ALL_RULE_IDS) });
  });

  it('evaluate never mutates the book and is deterministic, with and without activation', () => {
    const b = spread(8).put('p2r3c1', 'bow').put('p2r3c6', 'troll').put('p2r4c1', 'molotov').put('p2r4c3', 'zombie').strip('p2r6c1', 'wolf*4');
    const before = b.book.encode();
    const a = b.ev(), c = b.ev({ bows: 'p2r3c1', molotovs: 'p2r4c1' }), d = b.ev({ bows: 'p2r3c1', molotovs: 'p2r4c1' });
    assert.equal(b.book.encode(), before);
    assert.deepEqual(Array.from(c.state), Array.from(d.state));
    assert.notDeepEqual(Array.from(a.state), Array.from(c.state));
  });
});

describe('invariants on pseudo-random books', () => {
  const POOL = ['empty', 'empty', 'empty', 'empty', 'rubble', 'spikes', 'wall', 'lava', 'goblin', 'thief', 'bandit', 'troll', 'wolf', 'wolf', 'rat', 'orc', 'dwarf', 'vampire',
    'mimic', 'mage', 'wraith', 'scroll', 'gold', 'gem', 'torch', 'shadow', 'giant', 'oracle', 'reaper', 'chuck', 'zombie', 'medusa', 'mirror', 'bridge', 'bow', 'molotov',
    'sword', 'mask', 'dragon', 'swamp', 'pit', 'n0', 'n1', 'n2', 'n3', 'n4', 'n8'];
  const randomBoard = seed => {
    const rnd = mulberry32(seed);
    const b = board({ pages: 4, rows: 6, local: { medusaSpreads: [1] } });
    for (let i = 0; i < b.book.n; i++) b._place(b.topo.cell(i), rnd() < 0.003 ? 'titan' : POOL[Math.floor(rnd() * POOL.length)]);
    return b;
  };
  const idsOf = (b, id) => [...Array(b.book.n).keys()].filter(i => b.book.idAt(i) === id);

  it('Walls are always impassable, the Oracle is never deadly, a Chuck page has no deadly cell', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const b = randomBoard(seed);
      const act = b.act({ bows: idsOf(b, 'bow'), molotovs: idsOf(b, 'molotov') });
      for (const ev of [b.ev(), b.ev({ activation: act })]) {
        for (const i of idsOf(b, 'wall')) assert.equal(ev.state[i], ST.IMPASSABLE, 'seed ' + seed + ' wall ' + b.pos(i));
        // a Molotov blast may remove an Oracle or a Chuck from the evaluated board; the invariants hold for those still standing
        for (const i of idsOf(b, 'oracle')) if (ev.phys[i] === DD.registry.TYPE.oracle) assert.notEqual(ev.state[i], ST.DEADLY, 'seed ' + seed + ' oracle ' + b.pos(i));
        for (const c of idsOf(b, 'chuck')) {
          if (ev.phys[c] !== DD.registry.TYPE.chuck) continue;
          for (const i of b.topo.pageCells(b.topo.pageOfIdx(c))) assert.notEqual(ev.state[i], ST.DEADLY, 'seed ' + seed + ' Chuck page ' + b.pos(i));
        }
      }
    }
  });

  it('evaluation is deterministic, leaves the book untouched and info() agrees with state', () => {
    for (let seed = 100; seed < 120; seed++) {
      const b = randomBoard(seed);
      const before = b.book.encode();
      const e1 = b.ev(), e2 = b.ev();
      assert.equal(b.book.encode(), before);
      assert.deepEqual(Array.from(e1.state), Array.from(e2.state));
      for (let i = 0; i < b.book.n; i += 7) assert.equal(e1.info(i).finalState, ['SAFE', 'DEADLY', 'IMPASSABLE'][e1.state[i]]);
    }
  });
});
