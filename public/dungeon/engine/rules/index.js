/* Rule catalogue: collects every rule module, orders them by evaluation stage and exposes lookups. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./consts'), require('./base'), require('./creatures'), require('./terrain'), require('./items'), require('./local'));
  } else {
    const D = root.DD = root.DD || {};
    D.rules = factory(D.ruleConsts, D.rulesBase, D.rulesCreatures, D.rulesTerrain, D.rulesItems, D.rulesLocal);
  }
})(typeof self !== 'undefined' ? self : globalThis, function (consts, base, creatures, terrain, items, local) {
  'use strict';
  const all = [].concat(base, creatures, terrain, items, local);
  const order = id => (typeof id === 'number' ? id : 100 + (id === 'L1' ? 1 : 2));
  all.sort((a, b) => order(a.id) - order(b.id));
  const ALL_RULE_IDS = all.map(r => r.id);
  const RULE_BY_ID = {};
  for (const r of all) RULE_BY_ID[r.id] = r;
  // Evaluation order: by stage, then by rule number.
  const RULES = all.slice().sort((a, b) => a.stage - b.stage || order(a.id) - order(b.id));

  function ruleLabel(id) { const r = RULE_BY_ID[id]; return r ? (typeof id === 'number' ? 'Rule ' + id : 'Local rule') + ' — ' + r.title : String(id); }
  /** Rule explanation function: one human-readable sentence for an effect record. */
  function explainRecord(rec, topoLabel) {
    const src = rec.sources && rec.sources.length ? ' (cells: ' + rec.sources.map(topoLabel).join('; ') + ')' : '';
    return ruleLabel(rec.rule) + ': ' + rec.why + src;
  }

  return { RULES, ALL_RULES: all, ALL_RULE_IDS, RULE_BY_ID, ruleLabel, explainRecord, consts };
});
