'use strict';
/** Scoring weights are configuration, not magic numbers scattered through the game. */
const WEIGHTS = {
  base: 800,
  perPage: 120,
  difficulty: { tutorial: 0.6, easy: 0.8, normal: 1, hard: 1.3, expert: 1.6 },
  hintLevel: 40,        // per hint level spent (a level-3 hint or a charged explanation = 3 levels)
  deadEnd: 60,
  secondsPerPoint: 6,   // one point lost per 6 s
  raceLockoutMs: 15000,
  graceMs: 60000,
};

/** score = max(0, base − hint penalties − dead-end penalties − time penalty) */
function computeScore({ pages, difficulty, timeMs, deadEnds, hintLevels }) {
  const mult = WEIGHTS.difficulty[difficulty] || 1;
  const base = Math.round(WEIGHTS.base + WEIGHTS.perPage * pages * mult);
  const score = base - WEIGHTS.hintLevel * (hintLevels || 0) - WEIGHTS.deadEnd * (deadEnds || 0) - Math.floor((timeMs || 0) / 1000 / WEIGHTS.secondsPerPoint);
  return Math.max(0, score);
}

module.exports = { WEIGHTS, computeScore };
