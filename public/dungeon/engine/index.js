/*
 * Dead End Codex — engine entry point.
 *   Node:    const DD = require('./public/dungeon/engine');
 *   Browser: load the engine scripts in this order, then use window.DD:
 *            topology.js registry.js book.js rules/consts.js rules/base.js rules/creatures.js rules/terrain.js
 *            rules/items.js rules/local.js rules/index.js evaluator.js path.js explanations.js index.js
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./topology'), require('./registry'), require('./book'), require('./rules/index'), require('./evaluator'), require('./path'), require('./explanations'));
  } else {
    const D = root.DD = root.DD || {};
    Object.assign(D, factory(D.topology, D.registry, D.book, D.rules, D.evaluator, D.path, D.explain));
  }
})(typeof self !== 'undefined' ? self : globalThis, function (topology, registry, book, rules, evaluator, path, explain) {
  'use strict';
  const DEFAULT_RULESET = rules.ALL_RULE_IDS.slice();
  return {
    Topology: topology.Topology, createTopology: topology.createTopology,
    registry, Book: book.Book,
    rules, RULES: rules.RULES, RULE_BY_ID: rules.RULE_BY_ID, ALL_RULE_IDS: rules.ALL_RULE_IDS,
    evaluate: evaluator.evaluate, Evaluator: evaluator.Evaluator, ST: evaluator.ST, FLAG: evaluator.FLAG,
    makeActivation: evaluator.makeActivation,
    PathSession: path.PathSession, validatePath: path.validatePath,
    explainCell: explain.explainCell,
    DEFAULT_RULESET,
  };
});
