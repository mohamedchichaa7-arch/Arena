/*
 * Dead End Codex — normalized cell-type registry.
 * Every piece of content a cell can hold is declared here once. Rules, solver, generator and UI never
 * compare strings of display names; they use the numeric type index (TYPE.id) or these descriptors.
 *
 * category: monster | special | weakling | terrain | item | boss | empty
 * creature: true for everything that is "drawn as a creature" (counted by the Number rule)
 * base:     what the cell is by itself, before any interaction rule runs
 *           deadly | safe | impassable | conditional
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.DD = root.DD || {}).registry = factory();
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const D = (id, name, category, rule, base, tip, extra) => Object.assign(
    { id, name, category, rule, base, creature: category === 'monster' || category === 'special' || category === 'weakling' || category === 'boss', tip }, extra || {});

  const TYPE_LIST = [
    D('empty', 'Empty', 'empty', null, 'safe', 'Nothing here. Safe to stand on.'),
    // Deadly monsters (rule 1)
    D('skeleton', 'Skeleton', 'monster', 1, 'deadly', 'A bone collector. Deadly.'),
    D('mummy', 'Mummy', 'monster', 1, 'deadly', 'Wrapped, patient and deadly.'),
    D('witch', 'Witch', 'monster', 1, 'deadly', 'Hex-slinging and deadly.'),
    D('ogre', 'Ogre', 'monster', 1, 'deadly', 'Big, hungry, deadly.'),
    D('troll', 'Troll', 'monster', 1, 'deadly', 'Regenerating bruiser. Deadly.'),
    D('demon', 'Demon', 'monster', 1, 'deadly', 'Horned and deadly.'),
    D('cyclops', 'Cyclops', 'monster', 1, 'deadly', 'One eye, one grudge. Deadly.'),
    D('minotaur', 'Minotaur', 'monster', 1, 'deadly', 'Bull-headed and deadly.'),
    D('spider', 'Spider', 'monster', 1, 'deadly', 'Eight legs of trouble. Deadly.'),
    D('snake', 'Snake', 'monster', 1, 'deadly', 'Coiled and deadly.'),
    D('zombie', 'Zombie', 'monster', 1, 'deadly', 'Shambling and deadly. Fears fire (Molotov).'),
    D('medusa', 'Medusa', 'monster', 1, 'deadly', 'Deadly. On Medusa spreads her gaze turns creatures to stone.', { local: 'L1' }),
    D('wraith', 'Wraith', 'monster', 1, 'deadly', 'Deadly, unless a Mage is on the same page.'),
    D('dragon', 'Dragon', 'monster', 1, 'deadly', 'Deadly. A Sword carried on your path can slay it.'),
    // Special creatures
    D('rat', 'Rat', 'special', 3, 'conditional', 'Safe alone. Ten on one spread and all of them turn deadly.'),
    D('wolf', 'Wolf', 'special', 4, 'conditional', 'Safe alone. Connected wolves form a deadly pack.'),
    D('mimic', 'Mimic', 'special', 5, 'conditional', 'Copies the creature beside it, toward the inside of the book.'),
    D('mage', 'Mage', 'special', 6, 'conditional', 'Safe. Calms the Wraiths on his page. Deadly beside a Scroll.'),
    D('orc', 'Orc', 'special', 7, 'conditional', 'Deadly unless outnumbered by a touching Dwarf group.'),
    D('dwarf', 'Dwarf', 'special', 7, 'conditional', 'Deadly unless outnumbered by a touching Orc group.'),
    D('vampire', 'Vampire', 'special', 8, 'deadly', 'Deadly. Converts adjacent Bandits, Thieves and Cultists.'),
    D('giant', 'Giant', 'special', 9, 'deadly', 'Deadly. Two aligned Giants crush every creature between them.'),
    D('oracle', 'Oracle', 'special', 10, 'safe', 'Always safe. With four deadly monsters around her, she calms all eight neighbours.'),
    D('reaper', 'Reaper', 'special', 11, 'conditional', 'Everything within two cells of the Reaper is deadly.'),
    D('titan', 'Titan', 'special', 12, 'deadly', 'Deadly, and an invisible three-row wall across six pages.'),
    D('chuck', 'Chuck', 'special', 13, 'safe', 'Makes his whole page passable, except Walls.'),
    // Weaklings (rule 2)
    D('goblin', 'Goblin', 'weakling', 2, 'safe', 'A weakling. Safe by default.'),
    D('imp', 'Imp', 'weakling', 2, 'safe', 'A weakling. Safe by default.'),
    D('bandit', 'Bandit', 'weakling', 2, 'safe', 'A weakling. Safe, but Vampire prey.'),
    D('thief', 'Thief', 'weakling', 2, 'safe', 'A weakling. Safe, but poisons nearby Gold and Gems. Vampire prey.'),
    D('cultist', 'Cultist', 'weakling', 2, 'safe', 'A weakling. Safe, but Vampire prey.'),
    D('kobold', 'Kobold', 'weakling', 2, 'safe', 'A weakling. Safe by default.'),
    // Terrain
    D('spikes', 'Spikes', 'terrain', 14, 'deadly', 'Deadly terrain.'),
    D('swamp', 'Swamp', 'terrain', 14, 'deadly', 'Deadly terrain.'),
    D('pit', 'Pit', 'terrain', 14, 'deadly', 'Deadly terrain.'),
    D('rubble', 'Rubble', 'terrain', 15, 'safe', 'Safe terrain.'),
    D('moss', 'Moss', 'terrain', 15, 'safe', 'Safe terrain.'),
    D('planks', 'Planks', 'terrain', 15, 'safe', 'Safe terrain.'),
    D('bridge', 'Bridge', 'terrain', 15, 'safe', 'Safe. From here you may hop over one deadly neighbour.'),
    D('wall', 'Wall', 'terrain', 16, 'impassable', 'Impassable and opaque. Blocks light, arrows and gaze.'),
    D('lava', 'Lava', 'terrain', 17, 'deadly', 'Deadly, and so are its four orthogonal neighbours.'),
    D('tunnel', 'Tunnel', 'terrain', 18, 'safe', 'Safe. Leads to the matching Tunnel on the other side of the leaf.'),
    D('number', 'Number', 'terrain', 19, 'conditional', 'Safe only if exactly this many of its 8 neighbours hold creatures.'),
    D('shadow', 'Shadow', 'terrain', 21, 'conditional', 'Deadly, unless lit by a Torch.'),
    // Items
    D('gold', 'Gold', 'item', 20, 'safe', 'Safe, unless a Thief stands orthogonally beside it.'),
    D('gem', 'Gem', 'item', 20, 'safe', 'Safe, unless a Thief stands orthogonally beside it.'),
    D('scroll', 'Scroll', 'item', 20, 'safe', 'Safe, unless a Mage is among its 8 neighbours.'),
    D('torch', 'Torch', 'item', 21, 'safe', 'Safe. Lights its row and column within the spread.'),
    D('bow', 'Bow', 'item', 22, 'safe', 'Reach it to shoot the deadly monsters exactly five cells away.'),
    D('sword', 'Sword', 'item', 23, 'safe', 'Take it to slay Dragons on your path within three pages.'),
    D('mask', 'Mask', 'item', 24, 'safe', 'Reach it to slip through a chain of identical deadly creatures.'),
    D('molotov', 'Molotov Cocktail', 'item', 25, 'safe', 'Reach it to burn Zombies one or two cells away.'),
    D('mirror', 'Mirror', 'item', 'L1', 'safe', 'Safe. Turns a Medusa in line with it to stone.'),
    // Boss
    D('boss', 'Boss', 'boss', 'L2', 'deadly', 'The final guardian. Needs Bazooka, Tweezers and Excalibur.'),
    D('bazooka', 'Bazooka', 'item', 'L2', 'safe', 'Boss weapon. Must be collected on your path.'),
    D('tweezers', 'Tweezers', 'item', 'L2', 'safe', 'Boss weapon. Must be collected on your path.'),
    D('excalibur', 'Excalibur', 'item', 'L2', 'safe', 'Boss weapon. Must be collected on your path.'),
  ];

  const TYPE = {};
  TYPE_LIST.forEach((t, i) => { TYPE[t.id] = i; t.index = i; });
  const N_TYPES = TYPE_LIST.length;

  function lookup(fn) {
    const a = new Uint8Array(N_TYPES);
    for (let i = 0; i < N_TYPES; i++) a[i] = fn(TYPE_LIST[i]) ? 1 : 0;
    return a;
  }
  const IS_CREATURE = lookup(t => t.creature);
  const IS_MONSTER = lookup(t => t.category === 'monster');
  const IS_WEAKLING = lookup(t => t.category === 'weakling');
  const IS_TERRAIN = lookup(t => t.category === 'terrain');
  const IS_ITEM = lookup(t => t.category === 'item');
  const IS_PREY = lookup(t => t.id === 'bandit' || t.id === 'thief' || t.id === 'cultist');
  const IS_DEADLY_TERRAIN = lookup(t => t.id === 'spikes' || t.id === 'swamp' || t.id === 'pit');
  const IS_SAFE_TERRAIN = lookup(t => t.id === 'rubble' || t.id === 'moss' || t.id === 'planks' || t.id === 'bridge');
  // a Mimic can copy any living creature except another Mimic (chains are followed) and the Boss
  const IS_COPYABLE = lookup(t => t.creature && t.id !== 'mimic' && t.id !== 'boss');
  // content a Molotov blast removes (terrain survives)
  const IS_BLASTABLE = lookup(t => (t.creature && t.id !== 'boss') || t.category === 'item');

  const MONSTER_IDS = TYPE_LIST.filter(t => t.category === 'monster').map(t => t.id);
  const WEAKLING_IDS = TYPE_LIST.filter(t => t.category === 'weakling').map(t => t.id);
  const SPECIAL_IDS = TYPE_LIST.filter(t => t.category === 'special').map(t => t.id);

  // Compact text encoding: one character per cell. Digits 0-8 are Number cells with that value.
  const CODE_CHARS = '.abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ!#$%&*+';
  const CODE_OF_TYPE = [];
  const TYPE_OF_CODE = {};
  (function () {
    let k = 0;
    for (let i = 0; i < N_TYPES; i++) {
      if (TYPE_LIST[i].id === 'number') { CODE_OF_TYPE[i] = null; continue; }
      CODE_OF_TYPE[i] = CODE_CHARS[k];
      TYPE_OF_CODE[CODE_CHARS[k]] = i;
      k++;
    }
    if (k > CODE_CHARS.length) throw new Error('registry: not enough code characters');
  })();

  function encodeCell(type, val) { return type === TYPE.number ? String(val | 0) : CODE_OF_TYPE[type]; }
  function decodeCell(ch) {
    if (ch >= '0' && ch <= '8') return { type: TYPE.number, val: ch.charCodeAt(0) - 48 };
    const t = TYPE_OF_CODE[ch];
    if (t === undefined) return null;
    return { type: t, val: 0 };
  }

  function typeName(t, val) { return t === TYPE.number ? 'Number ' + (val | 0) : TYPE_LIST[t].name; }
  function ariaLabel(t, val) {
    const d = TYPE_LIST[t];
    if (t === TYPE.number) return 'Number ' + (val | 0) + ', terrain';
    return d.name + ', ' + d.category;
  }

  return {
    TYPE_LIST, TYPE, N_TYPES, byId: id => TYPE_LIST[TYPE[id]],
    IS_CREATURE, IS_MONSTER, IS_WEAKLING, IS_TERRAIN, IS_ITEM, IS_PREY, IS_DEADLY_TERRAIN, IS_SAFE_TERRAIN, IS_COPYABLE, IS_BLASTABLE,
    MONSTER_IDS, WEAKLING_IDS, SPECIAL_IDS,
    encodeCell, decodeCell, typeName, ariaLabel,
  };
});
