/* computePayMultiplier: a data-driven score from the weights table, mapped onto the presets' official multipliers. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../data/difficulty'));
  else (root.PH = root.PH || {}).pay = factory(root.PH.difficulty);
})(this, function (D) {
  'use strict';

  function scoreOf(settings) {
    let total = 0;
    const parts = [];
    for (const key of Object.keys(D.WEIGHTS)) {
      const table = D.WEIGHTS[key];
      const value = settings[key];
      const w = table[value] === undefined ? 0 : table[value];
      total += w;
      if (w) parts.push({ key, label: (D.CUSTOM_OPTIONS[key] || {}).label || key, value, weight: w });
    }
    return { total, parts };
  }

  // Anchor points (score, multiplier) come straight from the presets (Training is a fixed ×0 tutorial preset).
  const ANCHORS = D.PRESETS.filter(p => p.id !== 'training')
    .map(p => [scoreOf(p.settings).total, p.multiplier])
    .sort((a, b) => a[0] - b[0]);

  function mapScore(score) {
    const first = ANCHORS[0], last = ANCHORS[ANCHORS.length - 1];
    if (score <= first[0]) return Math.max(0.5, first[1] + (score - first[0]) * 0.06);
    if (score >= last[0]) return last[1];
    for (let i = 1; i < ANCHORS.length; i++) {
      const [s0, m0] = ANCHORS[i - 1], [s1, m1] = ANCHORS[i];
      if (score <= s1) return s1 === s0 ? m1 : m0 + (m1 - m0) * (score - s0) / (s1 - s0);
    }
    return last[1];
  }

  function zeroReasons(s) {
    const why = [];
    if (s.friendlyGhost === 'on') why.push('Friendly ghost');
    if (s.loseItems === 'off') why.push('Equipment is never lost');
    if (s.forcedGhost && s.forcedGhost !== 'random') why.push('Ghost type chosen');
    if (s.sprinting === 'infinite') why.push('Infinite sprint');
    if (Number(s.sanityDrain) === 0) why.push('0% sanity drain');
    return why;
  }

  function sameAsPreset(s) {
    return D.PRESETS.find(p => Object.keys(D.WEIGHTS).every(k => p.settings[k] === s[k]) && (s.forcedGhost || 'random') === 'random');
  }

  function computePayMultiplier(settings) {
    const zero = zeroReasons(settings);
    const { total, parts } = scoreOf(settings);
    const preset = sameAsPreset(settings);
    let multiplier = zero.length ? 0 : preset ? preset.multiplier : Math.round(mapScore(total) * 10) / 10;
    return { multiplier, score: total, breakdown: parts, zeroReasons: zero, preset: preset ? preset.id : null };
  }

  /** A wrong guess on a custom contract above ×1 drops to the next lower default multiplier. */
  function penalisedMultiplier(multiplier) {
    if (multiplier <= 1) return multiplier;
    const defaults = D.PRESETS.map(p => p.multiplier).filter(m => m > 0 && m < multiplier);
    return defaults.length ? Math.max(...defaults) : 1;
  }

  return { computePayMultiplier, penalisedMultiplier, scoreOf, ANCHORS };
});
