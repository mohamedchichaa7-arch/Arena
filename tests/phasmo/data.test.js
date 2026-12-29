'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const GH = require('../../public/phasmo/data/ghosts');
const EQ = require('../../public/phasmo/data/equipment');
const DIFF = require('../../public/phasmo/data/difficulty');
const MAPS = require('../../public/phasmo/data/maps');
const { compile } = require('../../public/phasmo/shared/mapc');
const { computePayMultiplier, penalisedMultiplier } = require('../../public/phasmo/shared/pay');
const { visibleEvidence } = require('../../lib/phasmo/ghost');
const { createRng } = require('../../lib/phasmo/rng');

test('35 ghosts use all 35 evidence triples exactly once, with five originals', () => {
  assert.equal(GH.LIST.length, 35);
  const triples = new Set(GH.LIST.map(g => g.evidence.slice().sort().join()));
  assert.equal(triples.size, 35);
  assert.equal(GH.LIST.filter(g => g.original).length, 5);
});

test('every ghost has its own journal tells', () => {
  const seen = new Set();
  for (const g of GH.LIST) {
    assert.ok(g.tells.length, g.id);
    const key = g.tells.join('|');
    assert.ok(!seen.has(key), 'duplicate tells: ' + g.id);
    seen.add(key);
  }
});

test('hidden evidence keeps guaranteed evidence and matches the difficulty', () => {
  for (const given of [3, 2, 1, 0]) {
    for (const g of GH.LIST) {
      for (let seed = 1; seed < 20; seed++) {
        const shown = visibleEvidence(g, given, createRng(seed));
        for (const e of g.guaranteed || []) assert.ok(shown.has(e), `${g.id} hides guaranteed ${e}`);
        assert.equal(shown.size, Math.max(given, (g.guaranteed || []).length), g.id);
        for (const e of shown) assert.ok(g.evidence.includes(e));
      }
    }
  }
});

test('all 21 equipment items have three tiers with non-decreasing unlock levels', () => {
  assert.equal(EQ.LIST.length, 21);
  for (const e of EQ.LIST) {
    assert.equal(e.tiers.length, 3, e.id);
    assert.ok(e.tiers[0].level <= e.tiers[1].level && e.tiers[1].level <= e.tiers[2].level, e.id);
  }
});

test('every map (and every restricted section) compiles without errors', () => {
  const full = MAPS.LIST.filter(m => !m.restrictedOf && m.id !== 'training');
  assert.ok(full.length >= 12);
  assert.ok(full.filter(m => m.floors.length >= 2).length >= 8);
  for (const spec of MAPS.LIST) {
    for (let s = 0; s < (spec.sections ? spec.sections.length : 1); s++) {
      assert.deepEqual(compile(spec, { section: s }).errors, [], `${spec.id} #${s}`);
    }
  }
});

test('the nine presets reproduce their official pay multipliers', () => {
  assert.deepEqual(DIFF.PRESETS.map(p => computePayMultiplier(p.settings).multiplier), [0, 1, 2, 3, 4, 6, 6, 10, 15]);
});

test('zero-reward settings, harder-is-never-cheaper and the wrong-guess penalty', () => {
  const base = DIFF.BY_ID.professional.settings;
  for (const [k, v] of [['friendlyGhost', 'on'], ['loseItems', 'off'], ['forcedGhost', 'spirit'], ['sprinting', 'infinite'], ['sanityDrain', 0]]) {
    const r = computePayMultiplier(Object.assign({}, base, { [k]: v }));
    assert.equal(r.multiplier, 0, k);
    assert.ok(r.zeroReasons.length, k);
  }
  const before = computePayMultiplier(base).multiplier;
  assert.ok(computePayMultiplier(Object.assign({}, base, { evidenceGiven: 1 })).multiplier > before);
  assert.ok(computePayMultiplier(Object.assign({}, base, { flashlights: 'off' })).multiplier > before);
  assert.ok(computePayMultiplier(Object.assign({}, base, { ghostSpeed: 50 })).multiplier < before);
  assert.equal(penalisedMultiplier(4.6), 4);
  assert.equal(penalisedMultiplier(2), 1);
  assert.equal(penalisedMultiplier(0.8), 0.8);
});

test('every recording the audio engine references exists', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../public/phasmo/client/audio.js'), 'utf8');
  global.window = { PH: { input: { prefs: {} } } };
  new Function('window', src)(global.window);
  const A = global.window.PH.audio;
  const dir = path.join(__dirname, '../../public/assets/phasmo_audio');
  if (!fs.existsSync(dir)) return; // audio is optional: missing files fall back to synthesis
  const names = new Set(fs.readdirSync(dir));
  const used = [...Object.values(A.SAMPLES).flatMap(s => s.f), ...Object.values(A.LOOPS).map(l => l.f)];
  assert.deepEqual(used.filter(f => !names.has(f)), []);
});
