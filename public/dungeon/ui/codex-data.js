/* Dead End Codex UI — rule codex content (UMD: loads in the browser AND in Node for tests/dungeon/codex.test.js).
 *
 * Every example board is PLAIN DATA whose expectations are verified against the real engine by the test-suite:
 *   { caption, cols, rows, pages?:1|2, firstPage?:1|2, cells:[[...]], rules?, local?:{medusa?,boss?}, activation?, toggles?, expect, expectInactive?, focus?, walk? }
 *
 *  - cells: one array per row. Single-page boards have `cols` entries per row. Two-page boards (`pages:2`) list the
 *    left page first and then the right page, so a row has `cols*2` entries. Entries are registry type ids, or
 *    ['number', n]. (Short aliases are accepted, see ALIAS; they are expanded at load time.)
 *  - firstPage: page number of the first page. 1 → a right-hand page (a lone page 1) / 1+2 = the two faces of leaf 1;
 *    2 → a left-hand page (so a 2-page board is a real spread: page 2 | page 3). It decides the Mimic direction.
 *  - activation: what the PATH has reached ("Bow fired", …) with cell positions as 'row,col' (col counts across pages).
 *    `expect` describes the board WITH that activation, `expectInactive` (optional) without it.
 *  - toggles: optional list of {id,label,activation} — individually switchable path events (Boss weapons).
 *  - expect: { 'row,col': 'SAFE'|'DEADLY'|'IMPASSABLE' }.
 *  - walk: optional {from,to,path:['r,c',…]} — the explorer demo uses the local PathSession; `path` is a valid route.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DDCodex = factory();
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const ALIAS = {
    '.': 'empty', sk: 'skeleton', mu: 'mummy', wi: 'witch', og: 'ogre', tr: 'troll', de: 'demon', cy: 'cyclops', mi: 'minotaur', sp: 'spider', sn: 'snake',
    zo: 'zombie', me: 'medusa', wr: 'wraith', dr: 'dragon', ra: 'rat', wo: 'wolf', mm: 'mimic', mg: 'mage', oc: 'orc', dw: 'dwarf', va: 'vampire', gi: 'giant',
    or: 'oracle', re: 'reaper', ti: 'titan', ch: 'chuck', go: 'goblin', im: 'imp', ba: 'bandit', th: 'thief', cu: 'cultist', ko: 'kobold',
    spk: 'spikes', swa: 'swamp', pit: 'pit', rub: 'rubble', mos: 'moss', pla: 'planks', bri: 'bridge', wal: 'wall', lav: 'lava', tun: 'tunnel', sha: 'shadow',
    gol: 'gold', gem: 'gem', scr: 'scroll', tor: 'torch', bow: 'bow', swo: 'sword', mas: 'mask', mol: 'molotov', mir: 'mirror',
    boss: 'boss', baz: 'bazooka', twe: 'tweezers', exc: 'excalibur',
  };
  const ST = { S: 'SAFE', D: 'DEADLY', I: 'IMPASSABLE' };

  /** 'tr . n3 gi' → ['troll','empty',['number',3],'giant'] */
  function R(s) {
    return s.trim().split(/\s+/).filter(t => t !== '|').map(t => {
      const m = /^n([0-8])$/.exec(t);
      if (m) return ['number', +m[1]];
      return ALIAS[t] || t;
    });
  }
  /** '1,1=S 2,1-4=D' → {'1,1':'SAFE','2,1':'DEADLY',...} (a-b spans columns) */
  function X(s) {
    const out = {};
    for (const tok of s.trim().split(/\s+/)) {
      const m = /^(\d+),(\d+)(?:-(\d+))?=([SDI])$/.exec(tok);
      if (!m) throw new Error('bad expectation token ' + tok);
      const hi = m[3] ? +m[3] : +m[2];
      for (let c = +m[2]; c <= hi; c++) out[m[1] + ',' + c] = ST[m[4]];
    }
    return out;
  }
  const B = (caption, cols, rows, lines, extra) => Object.assign({ caption, cols, rows, cells: lines.map(R) }, extra || {});

  const ENTRIES = [
    // ───────────────────────── 1 ─────────────────────────
    {
      id: 1, rule: 1, title: 'Monsters Bite', scope: 'one cell', category: 'creatures', related: [2, 6, 22, 23],
      tags: ['skeleton', 'mummy', 'witch', 'ogre', 'troll', 'demon', 'cyclops', 'minotaur', 'spider', 'snake', 'zombie', 'medusa', 'wraith', 'dragon', 'deadly monsters'],
      illus: ['skeleton', 'troll', 'spider', '→', 'mark-deadly'],
      summary: 'Fourteen kinds of nasty creatures are deadly on their own. A monster cell kills you, no matter where it stands.',
      details: [
        'The deadly kinds: Skeleton, Mummy, Witch, Ogre, Troll, Demon, Cyclops, Minotaur, Spider, Snake, Zombie, Medusa, Wraith and Dragon.',
        'Other rules can neutralise a monster (a Mage calms Wraiths, a Giant crushes, the Bow shoots, the Sword slays Dragons) — the cell then becomes safe.',
        'A Mimic that copies one of these monsters counts as that monster.',
      ],
      boards: [
        B('Every monster cell is deadly; only the empty cell is safe.', 5, 3, ['sk mu wi og tr', 'de cy mi sp sn', 'zo me wr dr .'], { rules: [1], expect: X('1,1-5=D 2,1-5=D 3,1-4=D 3,5=S'), focus: '1,3' }),
      ],
    },
    // ───────────────────────── 2 ─────────────────────────
    {
      id: 2, rule: 2, title: 'Harmless Rabble', scope: 'one cell', category: 'creatures', related: [1, 8, 17, 20],
      tags: ['goblin', 'imp', 'bandit', 'thief', 'cultist', 'kobold', 'weakling'],
      illus: ['goblin', 'imp', 'kobold', '→', 'mark-safe'],
      summary: 'Goblins, Imps, Bandits, Thieves, Cultists and Kobolds are weaklings: safe to walk over — unless some other rule says otherwise.',
      details: [
        'A weakling is still a creature. It is drawn, it counts for Numbers, and a Vampire can bite a Bandit, Thief or Cultist.',
        'Lava, a Reaper, a Wolf pack and several other effects can turn the cell of a weakling deadly.',
      ],
      boards: [
        B('The top row is safe. Beside the Lava the Bandit above it and the Goblin next to it are deadly — and so is the empty cell on its left.', 6, 2, ['go im ba th cu ko', '. . lav go . .'], { rules: [1, 2, 17], expect: X('1,1-2=S 1,3=D 1,4-6=S 2,1=S 2,2=D 2,3=D 2,4=D 2,5-6=S'), focus: '2,4' }),
      ],
    },
    // ───────────────────────── 3 ─────────────────────────
    {
      id: 3, rule: 3, title: 'Rat Plague', scope: 'a spread', category: 'creatures', related: [5, 19],
      tags: ['rat', 'ten', 'count', 'spread'],
      illus: ['rat', 'rat', 'rat', '+', 'rat', '→', 'mark-deadly'],
      summary: 'Rats are harmless in small numbers. When ten or more share one spread, every Rat on that spread turns deadly.',
      details: [
        'Count the Rats on both pages of the facing spread together. The leaf edge and the pages of other spreads do not matter.',
        'Nine Rats are fine. The tenth changes all of them at once.',
        'A Mimic that copies a Rat counts as a Rat for this rule.',
      ],
      boards: [
        B('Nine Rats on this spread: all safe.', 4, 3, ['ra ra ra ra ra ra ra ra', 'ra . . . . . . .', '. . . . . . . .'], { pages: 2, firstPage: 2, rules: [3], expect: X('1,1-8=S 2,1=S'), focus: '1,1' }),
        B('A tenth Rat arrives: every Rat on the spread is now deadly.', 4, 3, ['ra ra ra ra ra ra ra ra', 'ra ra . . . . . .', '. . . . . . . .'], { pages: 2, firstPage: 2, rules: [3], expect: X('1,1-8=D 2,1-2=D 3,1=S'), focus: '1,1' }),
      ],
    },
    // ───────────────────────── 4 ─────────────────────────
    {
      id: 4, rule: 4, title: 'Wolf Packs', scope: 'the whole book', category: 'creatures', related: [5, 9, 8],
      tags: ['wolf', 'pack', 'group', 'attack', 'direction'],
      illus: ['wolf', 'wolf', 'wolf', '→', 'spikes'],
      summary: 'A lone Wolf is safe. Wolves that touch orthogonally form a pack and every wolf in it is deadly. A pack of three or more also poisons one neighbouring cell per wolf.',
      details: [
        'Which neighbour? The direction depends on the pack size: 3 wolves strike the cell to the right of each wolf, 4 to the left, 5 below, and 6 or more above.',
        'There is NO maximum pack size: seven wolves still attack upward, just like six.',
        'Packs are found by following orthogonal contact, so page edges, the gutter and the leaf edge never split a pack.',
      ],
      boards: [
        B('A lone Wolf is safe; two touching Wolves are both deadly.', 6, 3, ['. wo . . wo wo', '. . . . . .', '. . . . . .'], { rules: [4], expect: X('1,2=S 1,5=D 1,6=D'), focus: '1,5' }),
        B('Three wolves: each also poisons the cell on its right.', 6, 4, ['. . . . . .', '. . wo wo . .', '. . wo . . .', '. . . . . .'], { rules: [4], expect: X('2,3=D 2,4=D 3,3=D 2,5=D 3,4=D 1,3=S 4,3=S 2,2=S 3,2=S'), focus: '2,3' }),
        B('Four wolves: each poisons the cell on its left.', 7, 3, ['. . . . . . .', '. . wo wo wo wo .', '. . . . . . .'], { rules: [4], expect: X('2,2=D 2,3-6=D 2,7=S 1,3=S 3,3=S'), focus: '2,4' }),
        B('Six wolves (or more!): each attacks upward. Row 1 is poisoned above the pack.', 6, 4, ['. . . . . .', '. wo wo wo . .', '. wo wo wo . .', '. . . . . .'], { rules: [4], expect: X('1,2-4=D 2,2-4=D 3,2-4=D 4,2-4=S 2,1=S 2,5=S 1,1=S'), focus: '1,3' }),
      ],
    },
    // ───────────────────────── 5 ─────────────────────────
    {
      id: 5, rule: 5, title: 'Mimic Mirror', scope: 'the neighbouring cell', category: 'creatures', related: [1, 3, 4],
      tags: ['mimic', 'copy', 'parity', 'left page', 'right page'],
      illus: ['ogre', 'mimic', '→', 'ogre', 'ogre'],
      summary: 'A Mimic takes on the identity of the creature beside it, always looking toward the inside of the book. It copies creatures only.',
      details: [
        'On a left-hand (even) page a Mimic copies the cell to its RIGHT. On a right-hand (odd) page it copies the cell to its LEFT.',
        'A chain of Mimics follows on until the first cell that is not a Mimic. Terrain, items, Walls and empty cells are not copied: the Mimic then stays harmless.',
        'A copied creature acts fully as that creature: it is deadly like an Ogre, counts as a Wolf in a pack, and so on.',
      ],
      boards: [
        B('Right-hand page: the Mimic looks LEFT. Row 1 copies the Ogre. In row 2 it looks off the edge and copies nothing.', 6, 2, ['og mm . . . .', 'mm og . . . .'], { firstPage: 1, rules: [1, 2, 5], expect: X('1,1=D 1,2=D 2,1=S 2,2=D'), focus: '1,2' }),
        B('Left-hand page: the same Mimic now looks RIGHT. Row 1 copies the Ogre; in row 2 it faces an empty cell.', 6, 2, ['mm og . . . .', 'og mm . . . .'], { firstPage: 2, rules: [1, 2, 5], expect: X('1,1=D 1,2=D 2,1=D 2,2=S'), focus: '1,1' }),
        B('A chain of Mimics resolves back to the first real creature. A Mimic beside terrain copies nothing.', 6, 2, ['og mm mm mm . .', 'spk mm . . . .'], { firstPage: 1, rules: [1, 2, 5, 14], expect: X('1,1-4=D 2,1=D 2,2=S'), focus: '1,3' }),
      ],
    },
    // ───────────────────────── 6 ─────────────────────────
    {
      id: 6, rule: 6, title: "The Mage's Calm", scope: 'a page', category: 'creatures', related: [1, 20],
      tags: ['mage', 'wraith', 'scroll', 'page'],
      illus: ['mage', 'wraith', '→', 'mark-safe'],
      summary: 'While a Mage is on a page, every Wraith on that same page is harmless. But a Scroll near the Mage makes both deadly.',
      details: [
        'The calming works per PAGE, not per spread: a Mage on the facing page does nothing for a Wraith.',
        'A Scroll anywhere among the Mage’s eight neighbours (diagonals included) turns the Mage and the Scroll deadly.',
      ],
      boards: [
        B('Same page: the Wraith is calmed. Next to it a Wraith without any Mage stays deadly.', 6, 3, ['mg . wr . . .', '. . . . . .', '. . . . . .'], { rules: [1, 6], expect: X('1,1=S 1,3=S'), focus: '1,3' }),
        B('Different pages of the same spread: the Wraith on page 2 gets no calm from the Mage on page 3.', 4, 2, ['wr . . . mg . . .', '. . . . . . . .'], { pages: 2, firstPage: 2, rules: [1, 6], expect: X('1,1=D 1,5=S'), focus: '1,1' }),
        B('A Scroll diagonally beside the Mage: both become deadly.', 5, 3, ['. . . . .', '. mg . . .', '. . scr . .'], { rules: [1, 6, 20], expect: X('2,2=D 3,3=D'), focus: '2,2' }),
      ],
    },
    // ───────────────────────── 7 ─────────────────────────
    {
      id: 7, rule: 7, title: 'Orcs against Dwarves', scope: 'the whole book', category: 'creatures', related: [4, 5],
      tags: ['orc', 'dwarf', 'battle', 'group'],
      illus: ['orc', 'orc', '↔', 'dwarf', 'dwarf', 'dwarf'],
      summary: 'Touching Orcs form a group; touching Dwarves form a group. If an Orc group and a Dwarf group touch, they fight and the smaller group is wiped out.',
      details: [
        'One point of contact starts the fight. The group with fewer members becomes safe; the bigger group stays deadly. On a tie, both groups become safe.',
        'Orcs and Dwarves that touch nobody from the other side are deadly.',
        'Groups are measured through page edges as well.',
      ],
      boards: [
        B('Two Orcs against three Dwarves: the Orcs lose and become safe.', 7, 2, ['oc oc dw dw dw . .', '. . . . . . .'], { rules: [1, 7], expect: X('1,1-2=S 1,3-5=D 1,6=S') }),
        B('Two against two: a draw — both groups are wiped out.', 7, 2, ['oc oc dw dw . . .', '. . . . . . .'], { rules: [1, 7], expect: X('1,1-4=S') }),
        B('No fight: lonely Orcs and Dwarves are deadly.', 7, 2, ['. oc . . dw . .', '. . . . . . .'], { rules: [1, 7], expect: X('1,2=D 1,5=D') }),
      ],
    },
    // ───────────────────────── 8 ─────────────────────────
    {
      id: 8, rule: 8, title: "The Vampire's Bite", scope: 'the whole book', category: 'creatures', related: [2, 5],
      tags: ['vampire', 'bandit', 'thief', 'cultist', 'convert', 'prey'],
      illus: ['vampire', 'bandit', 'thief', '→', 'vampire', 'vampire'],
      summary: 'Vampires are deadly and turn neighbouring Bandits, Thieves and Cultists into Vampires, spreading as far as unbroken prey reaches.',
      details: [
        'Only orthogonal neighbours are bitten, never diagonal ones. Anything that is not a Bandit, Thief or Cultist stops the spread.',
        'A converted creature is a real Vampire: it is deadly and bites further.',
      ],
      boards: [
        B('The chain Bandit–Thief–Cultist is converted; the Goblin stops it.', 5, 3, ['va ba th cu go', '. . . . .', '. . . . .'], { rules: [1, 2, 8], expect: X('1,1-4=D 1,5=S'), focus: '1,3' }),
        B('A diagonal Bandit is not bitten.', 5, 3, ['va . . . .', '. ba . . .', '. . . . .'], { rules: [1, 2, 8], expect: X('1,1=D 2,2=S') }),
      ],
    },
    // ───────────────────────── 9 ─────────────────────────
    {
      id: 9, rule: 9, title: 'Giants Crush', scope: 'a spread', category: 'creatures', related: [1, 14, 19],
      tags: ['giant', 'crush', 'row', 'column', 'between'],
      illus: ['giant', 'troll', 'goblin', 'giant', '→', 'mark-safe'],
      summary: 'Two Giants on one row of a spread, or in one column of a page, crush every creature strictly between them. Those creatures become safe.',
      details: [
        'Only creatures are crushed. Terrain and items between the Giants stay exactly as they were.',
        'The Giants themselves stay deadly. A crushed creature is still drawn, so Numbers still count it.',
        'On a spread the row continues across the gutter, so two Giants on facing pages can crush the cells between them.',
      ],
      boards: [
        B('Row crush: Troll and Goblin are crushed; the Spikes are terrain and stay deadly.', 5, 2, ['gi tr go spk gi', '. . . . .'], { rules: [1, 2, 9, 14], expect: X('1,1=D 1,2=S 1,3=S 1,4=D 1,5=D'), focus: '1,2' }),
        B('Column crush on one page.', 5, 5, ['. . gi . .', '. . tr . .', '. . og . .', '. . gi . .', '. . . . .'], { rules: [1, 9], expect: X('1,3=D 2,3=S 3,3=S 4,3=D') }),
        B('Across the gutter of a spread: the two Trolls between the Giants are crushed.', 4, 2, ['. gi . tr tr . gi .', '. . . . . . . .'], { pages: 2, firstPage: 2, rules: [1, 9], expect: X('1,2=D 1,4=S 1,5=S 1,7=D'), focus: '1,5' }),
      ],
    },
    // ───────────────────────── 10 ─────────────────────────
    {
      id: 10, rule: 10, title: "The Oracle's Sanctuary", scope: 'her eight neighbours', category: 'creatures', related: [1, 11, 13, 14],
      tags: ['oracle', 'immune', 'four', 'protect'],
      illus: ['oracle', '+', 'skeleton', 'troll', 'ogre', 'snake', '→', 'mark-safe'],
      summary: 'The Oracle is always safe. If at least four of her eight neighbours hold deadly monsters, every neighbour becomes safe.',
      details: [
        'Only deadly monsters count — three are not enough, and weaklings or terrain do not count.',
        'The cells she protects are immune: nothing else can make them deadly. Walls next to her stay impassable.',
        'The count uses the real state of the monsters after the other creature rules have run.',
      ],
      boards: [
        B('Five deadly monsters around the Oracle: all eight neighbours are safe (even the Spikes and the Pit).', 3, 3, ['sk tr spk', 'og or sn', '. pit mu'], { rules: [1, 10, 14], expect: X('1,1-3=S 2,1=S 2,2=S 2,3=S 3,1-3=S'), focus: '2,2' }),
        B('Only three monsters: the threshold is four, so nothing is protected.', 3, 3, ['sk tr spk', '. or .', 'og . pit'], { rules: [1, 10, 14], expect: X('1,1=D 1,2=D 1,3=D 2,2=S 3,1=D 3,3=D 2,1=S 2,3=S'), focus: '2,2' }),
      ],
    },
    // ───────────────────────── 11 ─────────────────────────
    {
      id: 11, rule: 11, title: "The Reaper's Reach", scope: 'a 5×5 square', category: 'creatures', related: [10],
      tags: ['reaper', 'five by five', 'diagonal'],
      illus: ['reaper', '→', 'mark-deadly'],
      summary: 'Everything within two cells of a Reaper — a 5×5 square centred on it, diagonals included — is deadly.',
      details: [
        'The square ignores page edges, so it can reach over the gutter or the leaf edge.',
        'Only the Oracle is immune to it.',
      ],
      boards: [
        B('The whole 5×5 square around the Reaper is deadly; the outer ring of the 7×7 area stays safe.', 7, 7, ['. . . . . . .', '. . . . . . .', '. . . . . . .', '. . . re . . .', '. . . . . . .', '. . . . . . .', '. . . . . . .'], { rules: [11], expect: X('1,1-7=S 2,1=S 2,2-6=D 2,7=S 3,2-6=D 4,1=S 4,2-6=D 5,2-6=D 6,2-6=D 7,1-7=S 4,7=S'), focus: '4,4' }),
        B('The Oracle ignores the Reaper’s zone.', 6, 5, ['. . . . . .', '. . . . . .', '. . re or . .', '. . . . . .', '. . . . . .'], { rules: [10, 11], expect: X('3,4=S 3,5=D 3,2=D'), focus: '3,4' }),
      ],
    },
    // ───────────────────────── 12 ─────────────────────────
    {
      id: 12, rule: 12, title: "The Titan's Wall", scope: 'three spreads', category: 'creatures', related: [16, 21, 13],
      tags: ['titan', 'band', 'rows', 'six pages'],
      illus: ['titan', '→', 'wall', 'wall', 'wall'],
      summary: 'A Titan fills three whole rows — its own and the rows above and below — across its spread and the spreads on either side. That band kills and also acts like a Wall.',
      details: [
        'The band covers six pages in total: the Titan’s spread plus the previous and the next one (only one spread is shown here).',
        'Inside the band you cannot walk, and light from a Torch cannot cross it.',
        'Chuck can cancel the deadly part, but the band keeps blocking movement and light.',
      ],
      boards: [
        B('Titan in row 3: rows 2–4 are a deadly band on both pages. A Torch cannot light the Shadows behind it.', 4, 5, ['. tor . . . sha . .', '. . . . . . . .', '. . ti . . . . .', '. . . . . . . .', '. sha . . . sha . .'], { pages: 2, firstPage: 2, rules: [1, 12, 16, 21], expect: X('1,1=S 1,2=S 1,6=S 2,1-8=D 3,1-8=D 4,1-8=D 5,2=D 5,6=D'), focus: '3,3' }),
      ],
    },
    // ───────────────────────── 13 ─────────────────────────
    {
      id: 13, rule: 13, title: "Chuck's Page", scope: 'a page', category: 'creatures', related: [10, 12, 16],
      tags: ['chuck', 'safe page', 'override'],
      illus: ['chuck', '→', 'mark-safe'],
      summary: 'Every cell on the page where Chuck stands becomes passable — monsters, terrain, items, everything — except Walls.',
      details: [
        'Chuck overrides every deadly effect on his own page. It only works for that page: the facing page keeps its dangers.',
        'Walls stay impassable and a Titan band keeps its wall behaviour.',
      ],
      boards: [
        B('Everything on Chuck’s page is safe — only the Wall still blocks.', 5, 3, ['tr sk spk ch pit', 'wal ra gol . lav', '. . . . .'], { rules: [1, 13, 14, 16, 17], expect: X('1,1-5=S 2,1=I 2,2-5=S 3,1-5=S'), focus: '1,1' }),
        B('Two pages: Chuck is on page 3. The Troll on page 2 is still deadly; the Troll and Spikes on page 3 are safe.', 3, 2, ['tr spk . | ch tr spk', '. . . . . .'], { pages: 2, firstPage: 2, rules: [1, 13, 14], expect: X('1,1=D 1,2=D 1,5=S 1,6=S') }),
      ],
    },
    // ───────────────────────── 14 ─────────────────────────
    {
      id: 14, rule: 14, title: 'Lethal Ground', scope: 'one cell', category: 'terrain', related: [15, 17],
      tags: ['spikes', 'swamp', 'pit'],
      illus: ['spikes', 'swamp', 'pit', '→', 'mark-deadly'],
      summary: 'Spikes, Swamp and Pit are deadly terrain.',
      details: ['They are plain terrain: crushing, shooting or calming does nothing to them. Only an overriding effect such as Chuck or the Oracle makes them passable.'],
      boards: [B('The three deadly kinds of terrain.', 4, 2, ['spk swa pit .', '. . . .'], { rules: [14], expect: X('1,1-3=D 1,4=S') })],
    },
    // ───────────────────────── 15 ─────────────────────────
    {
      id: 15, rule: 15, title: 'Solid Ground and Bridges', scope: 'one cell', category: 'terrain', related: [14, 16],
      tags: ['rubble', 'moss', 'planks', 'bridge', 'hop', 'jump'],
      illus: ['rubble', 'moss', 'planks', 'bridge', '→', 'bridge-jump'],
      summary: 'Rubble, Moss, Planks and Bridges are safe. From a Bridge you may hop over exactly one deadly cell to the safe cell behind it.',
      details: [
        'The hop goes in a straight line over one adjacent deadly cell and must land on a safe cell. You cannot hop over Walls or over two cells.',
        'Page edges do not interrupt the hop.',
        'Try the explorer below: walk onto the Bridge, then click the cell beyond the Spikes.',
      ],
      boards: [
        B('Safe terrain, and a Bridge that can jump the Spikes.', 5, 3, ['rub mos pla . .', 'rub bri spk rub rub', '. . . . .'], {
          rules: [14, 15], expect: X('1,1-3=S 2,1=S 2,2=S 2,3=D 2,4-5=S'), walk: { from: '2,1', to: '2,5', path: ['2,1', '2,2', '2,4', '2,5'] }, focus: '2,3',
        }),
      ],
    },
    // ───────────────────────── 16 ─────────────────────────
    {
      id: 16, rule: 16, title: 'Walls', scope: 'one cell', category: 'terrain', related: [21, 22, 12],
      tags: ['wall', 'block', 'opaque'],
      illus: ['wall', '→', 'lit', 'petrified'],
      summary: 'A Wall is impassable and opaque: it blocks walking, Torch light, Bow arrows and the Medusa’s gaze.',
      details: ['A Wall is not “just deadly”: nothing can make it passable. Chuck and the Oracle cannot, and a Bridge cannot hop over it.'],
      boards: [B('The Torch’s light stops at the Wall, so the Shadow behind it stays dark and deadly.', 6, 2, ['tor . wal . sha .', '. . . . . .'], { rules: [16, 21], expect: X('1,1=S 1,3=I 1,5=D') })],
    },
    // ───────────────────────── 17 ─────────────────────────
    {
      id: 17, rule: 17, title: 'Lava Heat', scope: 'five cells', category: 'terrain', related: [19, 2],
      tags: ['lava', 'neighbours', 'orthogonal'],
      illus: ['lava', '→', 'mark-deadly'],
      summary: 'Lava is deadly, and so are the four cells directly above, below, left and right of it — whatever they hold. Diagonal cells are fine.',
      details: ['A creature standing next to Lava still exists: it is drawn and counts for Numbers even though its cell is deadly.'],
      boards: [
        B('The cross around the Lava is deadly; the diagonal Goblin is safe.', 5, 5, ['. . . . .', '. go go . .', '. go lav go .', '. . go go .', '. . . . .'], { rules: [1, 2, 17], expect: X('2,2=S 2,3=D 3,2=D 3,3=D 3,4=D 4,3=D 4,4=S 4,2=S'), focus: '3,3' }),
        B('The Goblin beside the Lava is deadly, yet the Number still counts it.', 5, 3, ['n1 go lav . .', '. . . . .', '. . . . .'], { rules: [1, 2, 17, 19], expect: X('1,1=S 1,2=D 1,3=D'), focus: '1,1' }),
      ],
    },
    // ───────────────────────── 18 ─────────────────────────
    {
      id: 18, rule: 18, title: 'Tunnel Pairs', scope: 'one leaf', category: 'terrain', related: [15],
      tags: ['tunnel', 'leaf', 'front', 'back', 'portal'],
      illus: ['tunnel', 'tunnel-link', 'tunnel'],
      summary: 'Tunnels come in pairs: one on each face of the same leaf, at any coordinates. Both are safe, and you can continue from the other end.',
      details: [
        'A leaf is one sheet of paper: page 1 is the front of leaf 1, page 2 its back, page 3 the front of leaf 2, and so on.',
        'A Tunnel belongs to its own leaf — it never links to a Tunnel on some other leaf.',
        'The board below shows one whole leaf unfolded: the free edge of the sheet is the dashed line in the middle.',
      ],
      boards: [
        B('Front face (left) and back face (right) of leaf 1 with its Tunnel pair. Walk in at one end and step out of the other.', 4, 3, ['rub tun spk spk spk spk spk spk', 'spk spk spk spk spk spk spk spk', 'spk spk spk spk spk spk tun rub'], {
          pages: 2, firstPage: 1, rules: [14, 18], expect: X('1,1=S 1,2=S 3,7=S 3,8=S 2,1=D'), walk: { from: '1,1', to: '3,8', path: ['1,1', '1,2', '3,7', '3,8'] }, focus: '1,2',
        }),
      ],
    },
    // ───────────────────────── 19 ─────────────────────────
    {
      id: 19, rule: 19, title: 'Numbered Tablets', scope: 'eight neighbours', category: 'terrain', related: [9, 17, 22],
      tags: ['number', 'count', 'tablet'],
      illus: ['number', '→', 'goblin', 'troll'],
      summary: 'A Number from 0 to 8 is safe only if exactly that many of its eight neighbouring cells hold creatures. Otherwise it is deadly.',
      details: [
        'Count DRAWN creatures: weaklings, monsters, Mimics, crushed, shot, petrified or burned-looking ones — everything with a creature picture counts. Terrain and items never do.',
        'Page edges do not interrupt the count: neighbours across the gutter or the leaf edge are counted too.',
      ],
      boards: [
        B('The 2 sees exactly two creatures (Goblin, Troll) and is safe. The 3 on the right sees none, so it is deadly.', 6, 3, ['go . tr . . .', '. n2 . . . n3', '. . . . . .'], { rules: [1, 2, 19], expect: X('2,2=S 2,6=D 1,3=D'), focus: '2,2' }),
        B('The Giants crushed the Troll, but it is still drawn: the 3 counts it and stays safe.', 3, 2, ['gi tr gi', '. n3 .'], { rules: [1, 9, 19], expect: X('1,2=S 2,2=S 1,1=D'), focus: '2,2' }),
      ],
    },
    // ───────────────────────── 20 ─────────────────────────
    {
      id: 20, rule: 20, title: 'Treasure and Scrolls', scope: 'neighbours', category: 'items', related: [2, 6],
      tags: ['gold', 'gem', 'scroll', 'thief', 'mage'],
      illus: ['gold', 'gem', 'scroll', '→', 'mark-safe'],
      summary: 'Gold, Gems and Scrolls are safe — but a Thief right beside Gold or a Gem spoils it, and a Mage near a Scroll spoils both.',
      details: [
        'The Thief must stand orthogonally beside the treasure; a diagonal Thief is harmless.',
        'A Scroll turns deadly (together with the Mage) when a Mage is among its eight neighbours.',
      ],
      boards: [
        B('The Gold next to the Thief is deadly; the Gem only has a diagonal Thief and stays safe.', 6, 2, ['gol th . gem . .', '. . . . th .'], { rules: [1, 2, 20], expect: X('1,1=D 1,2=S 1,4=S 2,5=S'), focus: '1,1' }),
      ],
    },
    // ───────────────────────── 21 ─────────────────────────
    {
      id: 21, rule: 21, title: 'Torchlight', scope: 'a spread', category: 'terrain', related: [16, 12],
      tags: ['torch', 'shadow', 'light'],
      illus: ['torch', 'lit', 'shadow', '→', 'mark-safe'],
      summary: 'A Torch lights its whole row and column inside its spread. A Shadow is deadly unless it is lit.',
      details: [
        'Light passes over creatures and terrain, but is stopped by Walls and by Titan bands. It never leaves the spread.',
        'Light only affects Shadows. A lit monster is just as deadly as before.',
      ],
      boards: [
        B('The Torch lights its row and its column. The Shadow behind the Wall and the one off the lines stay dark.', 7, 5, ['sha . . sha . . .', '. . . . . . .', 'sha . tr tor . wal sha', '. . . . . . .', '. . . sha . . .'], { rules: [1, 16, 21], expect: X('1,1=D 1,4=S 3,1=S 3,3=D 3,4=S 3,6=I 3,7=D 5,4=S'), focus: '3,4' }),
      ],
    },
    // ───────────────────────── 22 ─────────────────────────
    {
      id: 22, rule: 22, title: 'Bow Volley', scope: 'path item', category: 'items', related: [1, 16, 19],
      tags: ['bow', 'arrow', 'five', 'path'],
      illus: ['bow', '→', 'troll', 'mark-safe'],
      summary: 'When your path reaches the Bow, it shoots every deadly monster exactly five cells away in the four straight directions; those monsters become safe.',
      details: [
        'Only the PATH triggers it: having a Bow on the board does nothing until you stand on it.',
        'Walls stop the arrows. A shot monster no longer counts for group rules (Wolves, Orcs…), but it is still drawn, so Numbers still count it.',
        'Toggle the switch under the board to see the board before and after the path reaches the Bow.',
      ],
      boards: [
        B('Bow at row 1, column 2. Five cells to the right and five below stand a Troll and a Skeleton: shot. The Ogre at distance four is not.', 7, 7, ['. bow . . . og tr', '. . . . . . n2', '. . . . . . .', '. sp . . . . .', '. . . . . . .', '. sk . . . . .', '. . . . . . .'], {
          rules: [1, 19, 22], activation: { bows: ['1,2'] }, expect: X('1,6=D 1,7=S 6,2=S 4,2=D 2,7=S'), expectInactive: X('1,7=D 6,2=D 4,2=D 2,7=S'), focus: '1,7',
        }),
        B('Walk it: step onto the Bow and the Troll five cells ahead becomes a safe exit.', 7, 3, ['spk spk spk spk spk spk spk', 'rub bow rub rub rub rub tr', 'spk spk spk spk spk spk spk'], {
          rules: [1, 14, 22], activation: { bows: ['2,2'] }, expect: X('2,7=S'), expectInactive: X('2,7=D'), walk: { from: '2,1', to: '2,7', path: ['2,1', '2,2', '2,3', '2,4', '2,5', '2,6', '2,7'] },
        }),
      ],
    },
    // ───────────────────────── 23 ─────────────────────────
    {
      id: 23, rule: 23, title: 'Dragonslayer Sword', scope: 'three pages', category: 'items', related: [1],
      tags: ['sword', 'dragon', 'path', 'three pages'],
      illus: ['sword', '→', 'dragon', 'mark-safe'],
      summary: 'Once your path picks up the Sword, Dragons on your path are slain as long as you stay on the Sword’s page or the page before or after it.',
      details: [
        'Walk off that three-page zone and the Sword is gone. Dragons are deadly again from then on.',
        'The effect depends on your actual path, never on the Sword merely being on the board.',
      ],
      boards: [
        B('Take the Sword, then walk straight through the Dragon.', 7, 3, ['spk spk spk spk spk spk spk', 'rub swo rub dr rub rub rub', 'spk spk spk spk spk spk spk'], {
          rules: [1, 14, 23], activation: { swordKills: ['2,4'] }, expect: X('2,4=S'), expectInactive: X('2,4=D'), walk: { from: '2,1', to: '2,7', path: ['2,1', '2,2', '2,3', '2,4', '2,5', '2,6', '2,7'] },
        }),
      ],
    },
    // ───────────────────────── 24 ─────────────────────────
    {
      id: 24, rule: 24, title: 'Mask of Many', scope: 'path item', category: 'items', related: [1],
      tags: ['mask', 'chain', 'same creature'],
      illus: ['mask', '→', 'troll', 'troll', 'troll'],
      summary: 'With the Mask you can wade through a connected chain of identical deadly creatures and step off as soon as a safe cell touches the one you stand on.',
      details: [
        'Enter a deadly creature next to you, continue only through orthogonally touching creatures of the same kind, and leave onto a safe neighbour.',
        'The creatures do not become safe. This is a movement ability, not a change of the cell states.',
        'Try the explorer: walk to the Mask, then click through the Trolls.',
      ],
      boards: [
        B('Three Trolls in a row block the corridor. Wearing the Mask you can pass through them.', 7, 3, ['spk spk spk spk spk spk spk', 'rub mas tr tr tr rub rub', 'spk spk spk spk spk spk spk'], {
          rules: [1, 14, 24], expect: X('2,2=S 2,3=D 2,4=D 2,5=D 2,6=S'), walk: { from: '2,1', to: '2,7', path: ['2,1', '2,2', '2,3', '2,4', '2,5', '2,6', '2,7'] }, focus: '2,4',
        }),
      ],
    },
    // ───────────────────────── 25 ─────────────────────────
    {
      id: 25, rule: 25, title: 'Molotov Blaze', scope: 'path item', category: 'items', related: [1, 14],
      tags: ['molotov', 'zombie', 'fire', 'clear'],
      illus: ['molotov', '→', 'zombie', 'lit'],
      summary: 'When your path reaches the Molotov, every Zombie one or two cells away in a straight line burns, and everything in its eight neighbouring cells is cleared away.',
      details: [
        'Cleared cells lose their monsters and items and become safe. Terrain survives: Spikes stay Spikes.',
        'It works across page edges. Only the cells around burned Zombies are affected.',
      ],
      boards: [
        B('The Zombie two cells from the Molotov burns: the Ogre, Troll and Gold around it vanish, the Spikes remain. The far Zombie is out of reach.', 6, 5, ['. . . . . .', '. . og . . .', 'mol . zo tr zo .', '. . spk gol . .', '. . . . . .'], {
          rules: [1, 14, 20, 25], activation: { molotovs: ['3,1'] }, expect: X('3,3=S 2,3=S 3,4=S 4,3=D 4,4=S 3,5=D'), expectInactive: X('3,3=D 2,3=D 3,4=D 3,5=D 4,4=S'), focus: '3,3',
        }),
        B('Walk it: the Zombie next to the Molotov is cleared, so the corridor opens.', 5, 3, ['spk spk spk spk spk', 'rub mol zo rub rub', 'spk spk spk spk spk'], {
          rules: [1, 14, 25], activation: { molotovs: ['2,2'] }, expect: X('2,3=S'), expectInactive: X('2,3=D'), walk: { from: '2,1', to: '2,5', path: ['2,1', '2,2', '2,3', '2,4', '2,5'] },
        }),
      ],
    },
    // ───────────────────────── L1 ─────────────────────────
    {
      id: 'L1', rule: 'L1', title: "Medusa's Gaze and the Mirror", scope: 'designated spreads', category: 'local', related: [1, 16],
      tags: ['medusa', 'mirror', 'petrified', 'stone', 'local rule'],
      illus: ['medusa', '→', 'petrified', '·', 'mirror'],
      summary: 'On designated spreads a Medusa turns creatures in her row and column to stone, making them impassable. A Mirror in her line turns her to stone instead.',
      details: [
        'The gaze runs along the row and column up to the first Wall. Other Medusas are immune to it. Stone is impassable even if the creature was harmless before — or deadly.',
        'A Mirror in the same row or column with no Wall between turns the Medusa herself to stone: her cell becomes safe and the gaze is cancelled.',
        'This is a local rule: it only applies on spreads that the puzzle marks (the examples mark their spread).',
      ],
      boards: [
        B('The Medusa petrifies the Goblin above, the Kobold below and the Imp to her left. The Wall stops her gaze from reaching the Troll.', 6, 3, ['. . go . . .', 'im . me . wal tr', '. . ko . . .'], {
          local: { medusa: true }, rules: [1, 2, 16, 'L1'], expect: X('1,3=I 3,3=I 2,1=I 2,3=D 2,5=I 2,6=D'), focus: '2,3',
        }),
        B('With a Mirror in her row the Medusa turns to stone herself: she is safe and the Goblin is no longer petrified.', 5, 2, ['. go . . .', '. me . mir .'], {
          local: { medusa: true }, rules: [1, 2, 16, 'L1'], expect: X('2,2=S 1,2=S 2,4=S'), focus: '2,2',
        }),
      ],
    },
    // ───────────────────────── L2 ─────────────────────────
    {
      id: 'L2', rule: 'L2', title: 'The Boss Gauntlet', scope: 'the boss page', category: 'local', related: [1],
      tags: ['boss', 'bazooka', 'tweezers', 'excalibur', 'weapons', 'local rule'],
      illus: ['bazooka', 'tweezers', 'excalibur', '→', 'boss'],
      summary: 'The Boss can only be defeated by a path that has already collected the Bazooka, the Tweezers and Excalibur — all three, picked up on the path itself.',
      details: [
        'You cannot mark the weapons or carry them in from elsewhere: only cells your path really reached count.',
        'Until all three are collected the Boss stays deadly. Use the switches to see the Boss fall.',
      ],
      boards: [
        B('Collect all three weapons, then walk through the Boss.', 8, 3, ['spk spk spk spk spk spk spk spk', 'rub baz twe exc boss rub rub rub', 'spk spk spk spk spk spk spk spk'], {
          local: { boss: true }, rules: [1, 14, 'L2'], activation: { weapons: ['bazooka', 'tweezers', 'excalibur'] },
          toggles: [{ id: 'baz', label: 'Bazooka collected', activation: { weapons: ['bazooka'] } }, { id: 'twe', label: 'Tweezers collected', activation: { weapons: ['tweezers'] } }, { id: 'exc', label: 'Excalibur collected', activation: { weapons: ['excalibur'] } }],
          expect: X('2,5=S'), expectInactive: X('2,5=D'), walk: { from: '2,1', to: '2,8', path: ['2,1', '2,2', '2,3', '2,4', '2,5', '2,6', '2,7', '2,8'] }, focus: '2,5',
        }),
      ],
    },
  ];

  const CATEGORIES = { creatures: 'Creatures', terrain: 'Terrain', items: 'Items', local: 'Local rules' };
  const byId = new Map(ENTRIES.map(e => [String(e.id), e]));
  const ids = () => ENTRIES.map(e => e.id);
  const byRule = id => byId.get(String(id)) || null;
  const titleOf = id => { const e = byRule(id); return e ? e.title : String(id); };

  // ── Board helpers (shared by the UI and the tests) ───────────────
  const coord = s => { const [r, c] = s.split(',').map(Number); return { r, c }; };
  /** Builds a DD.Book from a board description. `DD` is the engine namespace. */
  function buildBook(board, DD) {
    const pages = board.pages || 1, firstPage = board.firstPage || 1, cols = board.cols, rows = board.rows;
    const cfg = { pages, rows, cols, firstPage, local: {} };
    if (board.local && board.local.medusa) {
      const sp = new Set();
      for (let p = firstPage; p < firstPage + pages; p++) sp.add(Math.floor(p / 2));
      cfg.local.medusaSpreads = Array.from(sp);
    }
    if (board.local && board.local.boss) cfg.local.bossPage = firstPage + pages - 1;
    const book = new DD.Book(cfg);
    for (let r = 0; r < rows; r++) {
      const row = board.cells[r];
      if (!row || row.length !== cols * pages) throw new Error('board "' + board.caption + '" row ' + (r + 1) + ' has ' + (row && row.length) + ' cells, expected ' + cols * pages);
      for (let x = 0; x < cols * pages; x++) {
        const spec = row[x];
        const page = firstPage + Math.floor(x / cols), column = (x % cols) + 1;
        const cell = { page, row: r + 1, column };
        if (Array.isArray(spec)) book.setAt(cell, spec[0], spec[1]); else book.setAt(cell, spec || 'empty');
      }
    }
    return book;
  }
  /** 'r,c' → cell index (c counts across the pages of the board). */
  function idxOf(book, key, board) {
    const { r, c } = coord(key);
    const cols = book.topo.cols;
    const page = book.topo.firstPage + Math.floor((c - 1) / cols);
    return book.topo.idx({ page, row: r, column: ((c - 1) % cols) + 1 });
  }
  function keyOf(book, idx) {
    const t = book.topo, cell = t.cell(idx);
    return cell.row + ',' + ((cell.page - t.firstPage) * t.cols + cell.column);
  }
  /** Activation object with indexes. `which`: 'all' (declared activation + every toggle), 'none', or a Set of toggle ids. */
  function activationOf(book, board, which) {
    const out = { bows: [], molotovs: [], swordKills: [], weapons: [] };
    if (which === 'none') return out;
    const add = a => {
      if (!a) return;
      for (const k of ['bows', 'molotovs', 'swordKills']) for (const key of a[k] || []) out[k].push(idxOf(book, key));
      for (const w of a.weapons || []) out.weapons.push(w);
    };
    if (which === 'all') { add(board.activation); return out; }
    for (const t of board.toggles || []) if (which.has(t.id)) add(t.activation);
    return out;
  }
  /** Evaluates one example board. `mode` as for activationOf. */
  function evaluateBoard(DD, board, mode, overrides) {
    const book = (overrides && overrides.book) || buildBook(board, DD);
    const rules = (overrides && overrides.rules) || board.rules || undefined;
    const activation = activationOf(book, board, mode == null ? 'all' : mode);
    return { book, ev: DD.evaluate(book, { rules, activation }), activation };
  }
  /** Every declared expectation → [{entry, board, key, want, got}] for failures. */
  function verify(DD) {
    const failures = [];
    for (const entry of ENTRIES) {
      entry.boards.forEach((board, bi) => {
        const check = (mode, expect, label) => {
          if (!expect) return;
          const { book, ev } = evaluateBoard(DD, board, mode);
          for (const [key, want] of Object.entries(expect)) {
            const got = ev.stateName(idxOf(book, key));
            if (got !== want) failures.push({ entry: entry.id, board: bi, label, key, want, got });
          }
        };
        check('all', board.expect, 'expect');
        check('none', board.expectInactive, 'expectInactive');
      });
    }
    return failures;
  }

  return { ENTRIES, CATEGORIES, ALIAS, byRule, titleOf, ids, buildBook, idxOf, keyOf, coord, activationOf, evaluateBoard, verify, R, X };
});
