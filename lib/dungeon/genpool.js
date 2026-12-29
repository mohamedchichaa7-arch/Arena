'use strict';
/** Runs puzzle generation in worker threads so a slow dungeon never blocks the game server. */
const path = require('path');
const { Worker } = require('worker_threads');
const DD = require('../../public/dungeon/engine');
const { normalizeParams } = require('./generator');

const MAX_PARALLEL = 2;
const CACHE_LIMIT = 64;
const cache = new Map();      // key -> puzzle
const inflight = new Map();   // key -> Promise
const queue = [];
let running = 0;

function keyFor(rawParams) {
  const p = normalizeParams(rawParams);
  return [p.seed, p.pages, p.rows, p.difficulty, p.rules.join(','), p.noBridge ? 'nb' : '', p.bossPage || ''].join('|');
}

function runWorker(params, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const w = new Worker(path.join(__dirname, 'gen-worker.js'), { workerData: { params } });
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); w.terminate().catch(() => {}); resolve(r); };
    const timer = setTimeout(() => finish({ ok: false, reason: 'generation timed out' }), timeoutMs + 3000);
    w.once('message', (m) => finish(m));
    w.once('error', (e) => finish({ ok: false, reason: 'worker error: ' + e.message }));
    w.once('exit', (code) => finish({ ok: false, reason: 'worker exited with code ' + code }));
  });
}

function pump() {
  while (running < MAX_PARALLEL && queue.length) {
    const job = queue.shift();
    running++;
    runWorker(job.params, job.timeoutMs).then((r) => { running--; job.resolve(r); pump(); });
  }
}

function revive(message) {
  if (!message.ok) return message;
  const p = message.puzzle;
  return Object.assign({}, message, { puzzle: Object.assign({}, p, { book: DD.Book.fromJSON(p.book), rules: p.rules.slice() }) });
}

/**
 * @param {object} rawParams generator parameters (see generator.normalizeParams)
 * @returns {Promise<{ok:boolean, puzzle?:object, reason?:string, attempts?:number}>}
 */
function generateAsync(rawParams) {
  const params = normalizeParams(rawParams);
  const big = params.pages >= 24;
  params.timeoutMs = params.pages >= 48 ? 300000 : big ? 120000 : 25000;
  params.maxAttempts = big ? 60 : 40;
  const key = keyFor(rawParams);
  if (cache.has(key)) { const v = cache.get(key); cache.delete(key); cache.set(key, v); return Promise.resolve({ ok: true, puzzle: v, cached: true }); }
  if (inflight.has(key)) return inflight.get(key);
  const serial = Object.assign({}, rawParams, { rules: params.rules, timeoutMs: params.timeoutMs, maxAttempts: params.maxAttempts });
  const pr = new Promise((resolve) => { queue.push({ params: serial, timeoutMs: params.timeoutMs, resolve }); pump(); })
    .then((m) => {
      inflight.delete(key);
      const r = revive(m);
      if (r.ok) { cache.set(key, r.puzzle); if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value); }
      return r;
    });
  inflight.set(key, pr);
  return pr;
}

module.exports = { generateAsync, keyFor };
