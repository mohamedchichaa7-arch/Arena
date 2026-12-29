/*
 * Dead End Codex — 25-level campaign definition (shared by the browser and the server).
 * Level seeds are fixed, so every player gets the same dungeon for a level; the generator is deterministic.
 * `rules` lists every rule that is active in the level (cumulative); `newRules` are introduced by it.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.DD = root.DD || {}).campaign = factory();
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const BASE = [1, 2, 14, 15];
  // [title, intro, newRules, pages, rows, extras]
  const SPEC = [
    ['The First Corridor', 'Monsters, weaklings and nasty terrain. Learn who is safe to stand on and who is not.', [1, 2, 14, 15], 2, 8, { noBridge: true }],
    ['Stone Walls', 'Walls cannot be crossed, and they stop light and arrows. Treat them as the corridor edges.', [16], 2, 9, { noBridge: true }],
    ['Glitter and Thieves', 'Gold and Gems are harmless — until a Thief stands next to them. Scrolls dislike Mages.', [20], 2, 9, { noBridge: true }],
    ['The Rat Spread', 'Rats are timid in small numbers. Count them per spread: ten is a plague.', [3], 2, 10, { noBridge: true }],
    ['Lone Wolves', 'A single Wolf is a sad puppy. Neighbours form packs — and big packs bite the cell next to them.', [4], 2, 10, { noBridge: true }],
    ['Rivers of Lava', 'Lava burns, and so do its four orthogonal neighbours — but creatures still count.', [17], 2, 10, { noBridge: true }],
    ['The Counting House', 'A Number is safe only if it counts the creatures around it correctly. Everything drawn counts.', [19], 2, 10, { noBridge: true }],
    ['Faces in the Margin', 'The Mimic copies the creature on its inside edge. Know which way the book opens.', [5], 2, 10, { noBridge: true }],
    ['The Mage’s Gift', 'Wraiths are harmless on a page with a Mage. Mind the Scrolls.', [6], 2, 11, { noBridge: true }],
    ['War of the Beards', 'Orcs and Dwarves fight when they touch. The smaller army falls.', [7], 2, 11, { noBridge: true }],
    ['Blood Relations', 'Vampires turn nearby Bandits, Thieves and Cultists. The bite spreads in straight lines only.', [8], 4, 10, { noBridge: true }],
    ['The Giants’ Hug', 'Two Giants in line crush everything between them. Rows run across the gutter.', [9], 4, 10, { noBridge: true }],
    ['The Lamplighter', 'Torches light their row and column across the spread. Shadows are deadly in the dark.', [21], 4, 10, { noBridge: true }],
    ['Between the Pages', 'Tunnels link the two faces of one leaf — turn the page to see where they lead.', [18], 4, 11, { noBridge: true }],
    ['The Archer’s Rest', 'Reach the Bow and it shoots every deadly monster exactly five cells away.', [22], 4, 11, { noBridge: true }],
    ['The Bridge of Sighs', 'From a Bridge you may hop over exactly one deadly cell.', [], 4, 11, {}],
    ['The Reaper’s Reach', 'Everything within two cells of the Reaper is deadly — diagonals too.', [11], 4, 12, {}],
    ['The Oracle’s Mercy', 'With four deadly monsters around her, the Oracle calms her whole neighbourhood.', [10], 4, 12, {}],
    ['Chuck’s Page', 'A page with Chuck is passable wall to wall — except the Walls.', [13], 4, 12, {}],
    ['The Titan’s Shadow', 'An invisible band of three rows across six pages. Spot the Titan to find it.', [12], 6, 12, {}],
    ['Sword and Dragon', 'Take the Sword and it slays Dragons on your path within three pages.', [23], 6, 12, {}],
    ['The Mask Parade', 'The Mask lets you walk through a chain of identical deadly creatures.', [24], 6, 12, {}],
    ['Take Cover!', 'The Molotov burns Zombies one or two cells away — and everything around them.', [25], 6, 12, {}],
    ['Gaze of Stone', 'On Medusa spreads, creatures in her row and column turn to stone. A Mirror can stop her.', ['L1'], 6, 13, { medusa: true }],
    ['The Final Guardian', 'Everything you have learned, and a Boss that needs three weapons from your path.', ['L2'], 8, 14, { medusa: true, boss: true }],
  ];

  const levels = [];
  const seen = BASE.slice();
  SPEC.forEach((s, i) => {
    const [title, intro, newRules, pages, rows, extras] = s;
    for (const r of newRules) if (!seen.includes(r)) seen.push(r);
    if (i === 15 && !seen.includes(15)) seen.push(15);
    const rules = seen.slice();
    const n = i + 1;
    levels.push(Object.assign({
      id: n, title, intro, rules, newRules: n === 16 ? [15] : newRules.slice(), pages, rows,
      difficulty: n <= 3 ? 'tutorial' : n <= 8 ? 'easy' : n <= 16 ? 'normal' : n <= 23 ? 'hard' : 'expert',
      tutorial: n <= 6,
      seed: 'campaign-' + n,
    }, extras));
  });

  /** Generator parameters for a level. */
  function paramsFor(level) {
    const l = typeof level === 'number' ? levels[level - 1] : level;
    return { seed: l.seed, pages: l.pages, rows: l.rows, difficulty: l.difficulty, rules: l.rules.slice(), noBridge: !!l.noBridge, medusa: !!l.medusa, boss: !!l.boss };
  }

  return { levels, count: levels.length, paramsFor };
});
