'use strict';
/** Seeded mulberry32 (platform pattern) with a few helpers, so contracts are reproducible in tests. */
function createRng(seed) {
  let s = seed | 0;
  const next = () => {
    s = s + 0x6D2B79F5 | 0;
    let t = Math.imul(s ^ s >>> 15, 1 | s);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
  next.chance = p => next() < p;
  next.range = (a, b) => a + next() * (b - a);
  next.int = (a, b) => a + Math.floor(next() * (b - a + 1));
  next.pick = list => list[Math.floor(next() * list.length)];
  /** Exponential waiting time with the given mean (seconds), clamped so nothing is instant or endless. */
  next.wait = mean => Math.max(mean * 0.25, Math.min(mean * 3, -Math.log(1 - next()) * mean));
  next.shuffle = list => {
    const a = list.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  };
  next.weighted = entries => {
    const total = entries.reduce((a, e) => a + e[1], 0);
    let r = next() * total;
    for (const [v, w] of entries) { r -= w; if (r <= 0) return v; }
    return entries.length ? entries[entries.length - 1][0] : undefined;
  };
  return next;
}
module.exports = { createRng };
