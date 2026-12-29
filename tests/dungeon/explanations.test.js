'use strict';
/*
 * explainCell must agree with the evaluation, list the real causes and protectors, and never contradict a verdict.
 */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { DD, ST, NAMES, board, spread, rep, mulberry32 } = require('./helpers');

const FINAL = /^Final state: (SAFE|DEADLY|IMPASSABLE)/;
/** Explains one cell and returns {ev, ex, idx}. */
const explain = (b, pos, o) => {
  const ev = b.ev(o), idx = b.idx(pos);
  return { ev, idx, ex: DD.explainCell(ev, idx) };
};
const finalLine = ex => ex.lines[ex.lines.length - 1];
const text = ex => ex.lines.join('\n');

describe('explanations: verdicts agree with the evaluation', () => {
  it('every cell of a rich hand-made board: final state, final line and info() all agree', () => {
    const b = spread(8, { local: { medusaSpreads: [1] } })
      .grid('p2r1c1', ['troll goblin wolf wolf wolf rubble n3 shadow', 'reaper . . thief gold scroll mage mimic', 'lava spikes bridge oracle troll ogre demon skeleton',
        'giant zombie giant imp wall torch bow molotov', 'orc orc dwarf vampire bandit cultist dragon medusa', 'rat*8',
        'tunnel mirror sword mask . . . .', 'n0 n1 n2 n8 wraith mummy cyclops minotaur'])
      .grid('p3r1c1', ['wolf wolf rat orc dwarf giant giant mimic', 'medusa goblin imp kobold thief gem gold torch', 'mage scroll oracle troll troll troll troll chuck']);
    for (const o of [undefined, { bows: 'p2r4c7', molotovs: 'p2r4c8' }]) {
      const ev = b.ev(o);
      for (let i = 0; i < b.book.n; i++) {
        const ex = DD.explainCell(ev, i), name = NAMES[ev.state[i]];
        assert.equal(ex.idx, i);
        assert.equal(ex.finalState, name, b.pos(i));
        assert.equal(ev.info(i).finalState, name, b.pos(i));
        assert.equal(FINAL.exec(finalLine(ex))[1], name, b.pos(i) + ': ' + finalLine(ex));
        assert.equal(ex.lines.filter(l => FINAL.test(l)).length, 1, 'exactly one verdict line');
        assert.ok(ex.title && ex.lines[0].length > 0);
      }
    }
  });

  it('a verdict never mentions another state, a deadly cell names a rule, a safe one needs no rule', () => {
    const b = spread(6).put('p2r2c2', 'troll').put('p2r4c4', 'rubble').put('p2r3c6', 'wall').put('p3r2c2', 'n4');
    const dead = explain(b, 'p2r2c2'), safe = explain(b, 'p2r4c4'), wall = explain(b, 'p2r3c6'), num = explain(b, 'p3r2c2');
    assert.match(finalLine(dead.ex), /^Final state: DEADLY — caused by Rule 1/);
    assert.match(finalLine(safe.ex), /^Final state: SAFE/);
    assert.match(finalLine(wall.ex), /^Final state: IMPASSABLE/);
    assert.match(text(wall.ex), /Wall/);
    assert.match(finalLine(num.ex), /^Final state: DEADLY — caused by Rule 19/);
    assert.deepEqual(safe.ex.highlight.causes, []);
    assert.equal(safe.ex.rulesAffecting.length, 0);
  });

  it('explanations follow the activation: a Bow shot flips the verdict and the explanation with it', () => {
    const b = spread(6).put('p2r3c1', 'bow').put('p2r3c6', 'troll');
    const before = explain(b, 'p2r3c6'), after = explain(b, 'p2r3c6', { bows: 'p2r3c1' });
    assert.equal(before.ex.finalState, 'DEADLY');
    assert.equal(after.ex.finalState, 'SAFE');
    assert.deepEqual(before.ex.highlight.protectors, []);
    assert.deepEqual(after.ex.highlight.protectors, [b.idx('p2r3c1')]);
    assert.ok(after.ex.rulesProtecting.includes(22));
  });

  it('a disabled rule is not blamed or credited', () => {
    const b = spread(5).strip('p2r2c1', 'wolf wolf');
    const { ex } = explain(b, 'p2r2c1', { rules: DD.ALL_RULE_IDS.filter(r => r !== 4) });
    assert.equal(ex.finalState, 'SAFE');
    assert.doesNotMatch(text(ex), /Rule 4 /);
    assert.equal(explain(b, 'p2r2c1').ex.finalState, 'DEADLY');
  });

  it('describes a Mimic by its copied identity', () => {
    const b = spread(5).strip('p3r2c1', 'troll mimic');
    const { ex } = explain(b, 'p3r2c2');
    assert.equal(ex.finalState, 'DEADLY');
    assert.match(text(ex), /Troll/);
    assert.match(text(ex), /Mimic/);
  });
});

describe('explanations: the real source cells are highlighted', () => {
  const causesOf = (b, pos, o) => explain(b, pos, o).ex;

  it('Reaper zone: the Reaper is the cause', () => {
    const b = spread(8).put('p2r4c4', 'reaper').put('p2r4c6', 'goblin');
    const ex = causesOf(b, 'p2r4c6');
    assert.ok(ex.highlight.causes.includes(b.idx('p2r4c4')));
    assert.ok(ex.rulesAffecting.includes(11));
  });

  it('Lava: the Lava is the cause of a neighbouring cell', () => {
    const b = spread(8).put('p2r4c4', 'lava').put('p2r4c5', 'goblin');
    const ex = causesOf(b, 'p2r4c5');
    assert.ok(ex.highlight.causes.includes(b.idx('p2r4c4')));
    assert.ok(ex.rulesAffecting.includes(17));
  });

  it('Wolves: a pack member names its partner, an attacked cell names the attacking Wolf', () => {
    const b = spread(8).strip('p2r3c2', 'wolf*3 rubble');
    assert.ok(causesOf(b, 'p2r3c2').highlight.causes.includes(b.idx('p2r3c3')));
    const attacked = causesOf(b, 'p2r3c5');
    assert.equal(attacked.finalState, 'DEADLY');
    assert.ok(attacked.highlight.causes.includes(b.idx('p2r3c4')));
    assert.ok(attacked.rulesAffecting.includes(4));
  });

  it('Thief and Gold, Mage and Scroll point at each other', () => {
    const b = spread(8).strip('p2r3c1', 'thief gold').put('p2r6c3', 'mage').put('p2r7c4', 'scroll');
    assert.ok(causesOf(b, 'p2r3c2').highlight.causes.includes(b.idx('p2r3c1')));
    assert.ok(causesOf(b, 'p2r6c3').highlight.causes.includes(b.idx('p2r7c4')));
    assert.ok(causesOf(b, 'p2r7c4').highlight.causes.includes(b.idx('p2r6c3')));
  });

  it('a converted prey names the Vampire; Rats name other Rats', () => {
    const b = spread(8).strip('p2r2c1', 'vampire bandit').strip('p2r5c1', rep('rat', 10));
    assert.ok(causesOf(b, 'p2r2c2').highlight.causes.includes(b.idx('p2r2c1')));
    assert.ok(causesOf(b, 'p2r2c2').rulesAffecting.includes(8));
    const rat = causesOf(b, 'p2r5c1');
    assert.ok(rat.highlight.causes.length > 0);
    assert.ok(rat.highlight.causes.every(c => b.book.idAt(c) === 'rat'));
  });

  it('a Titan band cell and a petrified creature name the Titan / the Medusa', () => {
    const t = board({ pages: 9, rows: 9 }).put('p4r5c3', 'titan').put('p3r4c2', 'goblin');
    const band = causesOf(t, 'p3r4c2');
    assert.equal(band.finalState, 'DEADLY');
    assert.ok(band.highlight.causes.includes(t.idx('p4r5c3')));
    assert.ok(band.rulesAffecting.includes(12));
    const m = spread(8, { local: { medusaSpreads: [1] } }).put('p2r2c4', 'medusa').put('p2r2c1', 'goblin');
    const stone = causesOf(m, 'p2r2c1');
    assert.equal(stone.finalState, 'IMPASSABLE');
    assert.ok(stone.highlight.causes.includes(m.idx('p2r2c4')));
  });
});

describe('explanations: protectors are listed', () => {
  const protectorsOf = (b, pos, o) => explain(b, pos, o).ex;

  it('Oracle: every calmed neighbour names her', () => {
    const b = spread(7).put('p2r3c3', 'oracle').strip('p2r2c2', 'troll*3').put('p2r3c2', 'ogre');
    for (const pos of ['p2r2c2', 'p2r2c3', 'p2r3c2']) {
      const ex = protectorsOf(b, pos);
      assert.equal(ex.finalState, 'SAFE', pos);
      assert.ok(ex.highlight.protectors.includes(b.idx('p2r3c3')), pos);
      assert.ok(ex.rulesProtecting.includes(10), pos);
      assert.match(text(ex), /Rule 10/);
    }
  });

  it('Chuck: every cell of his page names him, cells of the other page do not', () => {
    const b = spread(6).put('p3r1c1', 'chuck').put('p3r3c3', 'troll').put('p2r3c3', 'troll');
    const on = protectorsOf(b, 'p3r3c3'), off = protectorsOf(b, 'p2r3c3');
    assert.ok(on.highlight.protectors.includes(b.idx('p3r1c1')));
    assert.ok(on.rulesProtecting.includes(13));
    assert.equal(off.finalState, 'DEADLY');
    assert.deepEqual(off.highlight.protectors, []);
  });

  it('Giants: a crushed creature names both Giants', () => {
    const b = spread(5).strip('p2r2c1', 'giant troll giant');
    const ex = protectorsOf(b, 'p2r2c2');
    assert.equal(ex.finalState, 'SAFE');
    assert.deepEqual(ex.highlight.protectors.slice().sort((x, y) => x - y), [b.idx('p2r2c1'), b.idx('p2r2c3')]);
    assert.ok(ex.rulesProtecting.includes(9));
  });

  it('Molotov: a cleared cell names the Molotov (and the struck Zombie)', () => {
    const b = spread(7).put('p2r4c1', 'molotov').put('p2r4c3', 'zombie').put('p2r3c2', 'troll');
    const ex = protectorsOf(b, 'p2r3c2', { molotovs: 'p2r4c1' });
    assert.equal(ex.finalState, 'SAFE');
    assert.ok(ex.highlight.protectors.includes(b.idx('p2r4c1')));
    assert.ok(ex.rulesProtecting.includes(25));
  });

  it('Mage: a calmed Wraith names the Mage; a melee loser mentions the melee rule', () => {
    const b = spread(7).put('p2r1c1', 'mage').put('p2r3c3', 'wraith');
    const ex = protectorsOf(b, 'p2r3c3');
    assert.equal(ex.finalState, 'SAFE');
    assert.ok(ex.highlight.protectors.includes(b.idx('p2r1c1')));
    assert.ok(ex.rulesProtecting.includes(6));
    const o = spread(5).strip('p2r2c1', 'orc*3').strip('p2r3c2', 'dwarf*2');
    const loser = protectorsOf(o, 'p2r3c2');
    assert.equal(loser.finalState, 'SAFE');
    assert.match(text(loser), /Rule 7/);
    assert.equal(protectorsOf(o, 'p2r2c1').finalState, 'DEADLY');
  });
});

describe('explanations: pseudo-random books never contradict the evaluation', () => {
  const POOL = ['empty', 'empty', 'empty', 'rubble', 'spikes', 'wall', 'lava', 'goblin', 'thief', 'bandit', 'troll', 'wolf', 'wolf', 'rat', 'orc', 'dwarf', 'vampire', 'mimic', 'mage',
    'wraith', 'scroll', 'gold', 'torch', 'shadow', 'giant', 'oracle', 'reaper', 'chuck', 'zombie', 'medusa', 'mirror', 'bridge', 'bow', 'molotov', 'dragon', 'pit', 'n0', 'n1', 'n2', 'n3'];

  it('agrees on every cell of 40 boards, with and without the Bows and Molotovs reached', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const rnd = mulberry32(seed * 31);
      const b = board({ pages: 4, rows: 6, local: { medusaSpreads: [1] } });
      for (let i = 0; i < b.book.n; i++) b._place(b.topo.cell(i), rnd() < 0.004 ? 'titan' : POOL[Math.floor(rnd() * POOL.length)]);
      const of = id => [...Array(b.book.n).keys()].filter(i => b.book.idAt(i) === id);
      for (const ev of [b.ev(), b.ev({ bows: of('bow'), molotovs: of('molotov') })]) {
        for (let i = 0; i < b.book.n; i++) {
          const ex = DD.explainCell(ev, i), name = NAMES[ev.state[i]];
          assert.equal(ex.finalState, name, 'seed ' + seed + ' ' + b.pos(i));
          assert.equal(FINAL.exec(finalLine(ex))[1], name, 'seed ' + seed + ' ' + b.pos(i));
          assert.ok(ex.highlight.causes.every(c => Number.isInteger(c) && c >= 0 && c < b.book.n && c !== i));
          assert.ok(ex.rulesAffecting.every(r => DD.ALL_RULE_IDS.includes(r)) && ex.rulesProtecting.every(r => DD.ALL_RULE_IDS.includes(r)));
          if (ev.state[i] === ST.DEADLY && !ev.isStructural(i)) assert.ok(ex.rulesAffecting.length > 0, 'a deadly cell names the rule(s) that make it deadly: ' + b.pos(i));
          if (ev.state[i] === ST.SAFE) assert.doesNotMatch(finalLine(ex), /DEADLY|IMPASSABLE/);
        }
      }
    }
  });
});
