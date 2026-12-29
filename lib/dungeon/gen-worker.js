'use strict';
const { parentPort, workerData } = require('worker_threads');
const { generate } = require('./generator');

const r = generate(workerData.params);
if (!r.ok) {
  parentPort.postMessage({ ok: false, reason: r.reason, attempts: r.attempts, ms: r.ms });
} else {
  const p = r.puzzle;
  parentPort.postMessage({
    ok: true, attempts: r.attempts, ms: r.ms,
    puzzle: {
      id: p.id, seed: p.seed, params: p.params, rules: p.rules, entrance: p.entrance, exit: p.exit,
      solution: p.solution, meta: p.meta, activation: p.activation, book: p.book.toJSON(),
    },
  });
}
