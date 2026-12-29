/* Creature rules 3–13: Rat, Wolf, Mimic, Mage, Orc/Dwarf, Vampire, Giant, Oracle, Reaper, Titan, Chuck. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../registry'), require('./consts'));
  else (root.DD = root.DD || {}).rulesCreatures = factory(root.DD.registry, root.DD.ruleConsts);
})(typeof self !== 'undefined' ? self : globalThis, function (registry, C) {
  'use strict';
  const { TYPE, TYPE_LIST, IS_PREY, IS_CREATURE } = registry;
  const { FLAG, INACTIVE, UP, RIGHT, DOWN, LEFT } = C;
  const DIR_NAME = ['up', 'right', 'down', 'left'];

  return [
    {
      id: 3, title: 'The Rat', scope: 'spread', stage: 4, requires: [5], kind: 'effect',
      summary: 'Nine Rats on a spread are harmless; ten or more turn every Rat of that spread deadly.',
      apply(ctx) {
        const bySpread = new Map();
        for (let i = 0; i < ctx.n; i++) {
          if (!ctx.effIs(i, TYPE.rat)) continue;
          const s = ctx.spreadOf(i);
          if (!bySpread.has(s)) bySpread.set(s, []);
          bySpread.get(s).push(i);
        }
        for (const [, list] of bySpread) {
          if (list.length < 10) continue;
          for (const i of list) ctx.deadly(i, 3, list.length + ' Rats share this spread (10 or more makes every Rat deadly)', list, { origin: 'creature' });
        }
      },
    },
    {
      id: 4, title: 'The Wolf', scope: 'global', stage: 4, requires: [5, 9, 8], kind: 'effect',
      summary: 'A lone Wolf is safe. Orthogonally connected Wolves form a deadly pack; packs of 3+ also poison one neighbouring cell per Wolf (3 right, 4 left, 5 down, 6+ up).',
      apply(ctx) {
        const { id, groups } = ctx.components(i => ctx.effIs(i, TYPE.wolf));
        for (const pack of groups) {
          if (pack.length < 2) continue;
          for (const w of pack) ctx.deadly(w, 4, 'part of a pack of ' + pack.length + ' Wolves', pack, { origin: 'creature' });
          if (pack.length < 3) continue;
          const dir = pack.length === 3 ? RIGHT : pack.length === 4 ? LEFT : pack.length === 5 ? DOWN : UP;
          for (const w of pack) {
            const t = ctx.nb4[w * 4 + dir];
            if (t >= 0) ctx.deadly(t, 4, 'a pack of ' + pack.length + ' Wolves attacks the cell to its ' + DIR_NAME[dir], [w], { area: true, origin: 'creature' });
          }
        }
      },
    },
    {
      id: 5, title: 'The Mimic', scope: 'spread', stage: 1, requires: [], kind: 'effect',
      summary: 'A Mimic copies the creature next to it toward the inside of the book (left-hand pages copy right, right-hand pages copy left). Chains follow back to the first non-Mimic cell. Terrain, items and Walls are not copied.',
      apply: null,   // resolved by the evaluator in stage 1 (other stages depend on the copied identity)
    },
    {
      id: 6, title: 'The Mage', scope: 'page', stage: 4, requires: [5, 9, 8], kind: 'effect',
      summary: 'While a Mage is on a page, every Wraith on that same page is harmless. A Scroll among his eight neighbours makes the Mage (and the Scroll) deadly.',
      apply(ctx) {
        const magesByPage = new Map();
        for (let i = 0; i < ctx.n; i++) {
          if (!ctx.effIs(i, TYPE.mage)) continue;
          const p = ctx.pageOf(i);
          if (!magesByPage.has(p)) magesByPage.set(p, []);
          magesByPage.get(p).push(i);
        }
        if (magesByPage.size === 0) return;
        for (let i = 0; i < ctx.n; i++) {
          if (ctx.eff[i] !== TYPE.wraith) continue;
          const mages = magesByPage.get(ctx.pageOf(i));
          if (mages) ctx.safe(i, 1, 6, 'a Mage on the same page keeps this Wraith harmless', mages);
        }
      },
    },
    {
      id: 7, title: 'Orcs and Dwarves', scope: 'global', stage: 4, requires: [5, 9, 8], kind: 'effect',
      summary: 'Touching Orc and Dwarf groups fight. The smaller group is wiped out (cells become safe); on a tie both are. Outside a melee, Orcs and Dwarves are deadly.',
      apply(ctx) {
        const orc = ctx.components(i => ctx.effIs(i, TYPE.orc));
        const dwarf = ctx.components(i => ctx.effIs(i, TYPE.dwarf));
        const pairs = new Set();
        for (let o = 0; o < orc.groups.length; o++) {
          for (const c of orc.groups[o]) {
            for (let d = 0; d < 4; d++) {
              const j = ctx.nb4[c * 4 + d];
              if (j >= 0 && dwarf.id[j] >= 0) pairs.add(o + ':' + dwarf.id[j]);
            }
          }
        }
        const lostOrc = new Map(), lostDwarf = new Map();   // group -> opposing group
        for (const key of pairs) {
          const [o, w] = key.split(':').map(Number);
          const so = orc.groups[o].length, sw = dwarf.groups[w].length;
          if (so <= sw && !lostOrc.has(o)) lostOrc.set(o, { w, so, sw });
          if (sw <= so && !lostDwarf.has(w)) lostDwarf.set(w, { o, so, sw });
        }
        orc.groups.forEach((g, gi) => {
          const lost = lostOrc.get(gi);
          for (const c of g) {
            ctx.deadly(c, 7, 'an Orc outside any melee is deadly', [], { origin: 'creature' });
            if (lost) ctx.safe(c, 1, 7, lost.so === lost.sw ? 'Orc group of ' + lost.so + ' tied with ' + lost.sw + ' Dwarves and both were wiped out' : 'Orc group of ' + lost.so + ' was beaten by ' + lost.sw + ' Dwarves', dwarf.groups[lost.w]);
          }
        });
        dwarf.groups.forEach((g, gi) => {
          const lost = lostDwarf.get(gi);
          for (const c of g) {
            ctx.deadly(c, 7, 'a Dwarf outside any melee is deadly', [], { origin: 'creature' });
            if (lost) ctx.safe(c, 1, 7, lost.so === lost.sw ? 'Dwarf group of ' + lost.sw + ' tied with ' + lost.so + ' Orcs and both were wiped out' : 'Dwarf group of ' + lost.sw + ' was beaten by ' + lost.so + ' Orcs', orc.groups[lost.o]);
          }
        });
      },
    },
    {
      id: 8, title: 'The Vampire', scope: 'global', stage: 3, requires: [5, 9], kind: 'effect',
      summary: 'Vampires are deadly and turn orthogonally adjacent Bandits, Thieves and Cultists into Vampires, spreading through further prey. Anything else stops the spread.',
      apply(ctx) {
        const queue = [];
        for (let i = 0; i < ctx.n; i++) if (ctx.effIs(i, TYPE.vampire)) queue.push(i);
        const origin = new Map();
        for (const q of queue) origin.set(q, q);
        for (let h = 0; h < queue.length; h++) {
          const c = queue[h];
          for (let d = 0; d < 4; d++) {
            const j = ctx.nb4[c * 4 + d];
            if (j < 0 || ctx.inactive[j] !== 0 || !IS_PREY[ctx.eff[j]]) continue;
            const was = TYPE_LIST[ctx.eff[j]].name;
            ctx.eff[j] = TYPE.vampire;
            origin.set(j, c);
            ctx.note(j, 8, 'identity', 'the ' + was + ' was bitten and became a Vampire', [c]);
            queue.push(j);
          }
        }
        for (let i = 0; i < ctx.n; i++) {
          if (ctx.effIs(i, TYPE.vampire)) {
            const o = origin.get(i);
            ctx.deadly(i, 8, o === i ? 'a Vampire is deadly' : 'converted into a Vampire by the Vampire chain', o === i ? [] : [o], { origin: 'creature' });
          }
        }
      },
    },
    {
      id: 9, title: 'The Giant', scope: 'spread', stage: 2, requires: [5], kind: 'effect',
      summary: 'Two Giants on the same row (across the gutter) or the same page column crush every creature strictly between them. Terrain and items stay; the Giants stay deadly.',
      apply(ctx) {
        const topo = ctx.topo, cols = topo.cols;
        const rowsMap = new Map(), colMap = new Map();
        for (let i = 0; i < ctx.n; i++) {
          if (!ctx.effIs(i, TYPE.giant)) continue;
          ctx.deadly(i, 9, 'a Giant is deadly', [], { origin: 'creature' });
          const page = ctx.pageOf(i), row = topo.rowOfIdx(i), col = topo.colOfIdx(i), s = topo.spreadIndexOfPage(page);
          const x = (page - 2 * s) * cols + (col - 1);
          const rk = s + ':' + row, ck = page + ':' + col;
          if (!rowsMap.has(rk)) rowsMap.set(rk, []);
          rowsMap.get(rk).push({ i, x, s, row });
          if (!colMap.has(ck)) colMap.set(ck, []);
          colMap.get(ck).push({ i, y: row, page, col });
        }
        const crush = (a, b, cells) => {
          for (const c of cells) {
            if (!IS_CREATURE[ctx.phys[c]] || ctx.eff[c] === TYPE.giant) continue;
            ctx.setInactive(c, INACTIVE.CRUSHED, 9, 'crushed between two Giants', [a, b]);
            ctx.safe(c, 1, 9, 'crushed between the Giants at ' + C.posName(ctx, a) + ' and ' + C.posName(ctx, b), [a, b]);
          }
        };
        for (const list of rowsMap.values()) {
          if (list.length < 2) continue;
          list.sort((p, q) => p.x - q.x);
          for (let k = 0; k + 1 < list.length; k++) {
            const a = list[k], b = list[k + 1], cells = [];
            for (let x = a.x + 1; x < b.x; x++) {
              const page = 2 * a.s + Math.floor(x / cols), col = (x % cols) + 1;
              if (topo.hasPage(page)) cells.push(topo.idx({ page, row: a.row, column: col }));
            }
            crush(a.i, b.i, cells);
          }
        }
        for (const list of colMap.values()) {
          if (list.length < 2) continue;
          list.sort((p, q) => p.y - q.y);
          for (let k = 0; k + 1 < list.length; k++) {
            const a = list[k], b = list[k + 1], cells = [];
            for (let y = a.y + 1; y < b.y; y++) cells.push(topo.idx({ page: a.page, row: y, column: a.col }));
            crush(a.i, b.i, cells);
          }
        }
      },
    },
    {
      id: 10, title: 'The Oracle', scope: 'global', stage: 7, requires: [1, 3, 4, 5, 6, 7, 8, 9, 11, 22], kind: 'effect',
      summary: 'The Oracle is always safe and immune. If at least four of her eight neighbours hold deadly monsters, all eight neighbours become safe and immune (Walls stay impassable).',
      apply(ctx) {
        const oracles = [];
        for (let i = 0; i < ctx.n; i++) if (ctx.eff[i] === TYPE.oracle) oracles.push(i);
        const decisions = oracles.map(o => {
          const mons = [];
          for (let k = 0; k < 8; k++) { const j = ctx.nb8[o * 8 + k]; if (j >= 0 && ctx.isDeadlyMonster(j)) mons.push(j); }
          return { o, mons };
        });
        for (const { o, mons } of decisions) {
          ctx.flags[o] |= FLAG.IMMUNE;
          ctx.safe(o, 3, 10, 'the Oracle is always safe and immune to every effect', []);
          if (mons.length < 4) { ctx.note(o, 10, 'info', 'only ' + mons.length + ' deadly monster(s) around her — the threshold is 4', mons); continue; }
          for (let k = 0; k < 8; k++) {
            const j = ctx.nb8[o * 8 + k];
            if (j < 0) continue;
            ctx.flags[j] |= FLAG.IMMUNE;
            ctx.safe(j, 3, 10, 'protected by the Oracle (' + mons.length + ' deadly monsters among her neighbours)', [o].concat(mons));
          }
        }
      },
    },
    {
      id: 11, title: 'The Reaper', scope: 'global', stage: 5, requires: [5, 9, 8], kind: 'effect',
      summary: 'Every cell within two cells of the Reaper (a 5×5 square, diagonals included) is deadly.',
      apply(ctx) {
        for (let i = 0; i < ctx.n; i++) {
          if (!ctx.effIs(i, TYPE.reaper)) continue;
          ctx.deadly(i, 11, 'a Reaper is deadly itself', [], { origin: 'creature' });
          for (let dy = -2; dy <= 2; dy++) {
            for (let dx = -2; dx <= 2; dx++) {
              const j = ctx.topo.offsetIdx(i, dx, dy);
              if (j >= 0) ctx.deadly(j, 11, 'inside the 5×5 zone of a Reaper', [i], { area: true, origin: 'creature' });
            }
          }
        }
      },
    },
    {
      id: 12, title: 'The Titan', scope: 'three spreads', stage: 5, requires: [5, 9, 8], kind: 'effect',
      summary: 'A Titan makes three whole rows (its own, the one above and the one below) deadly across its spread and both neighbouring spreads. The band acts as a Wall and blocks light.',
      apply(ctx) {
        const topo = ctx.topo;
        for (let i = 0; i < ctx.n; i++) {
          if (!ctx.effIs(i, TYPE.titan)) continue;
          ctx.deadly(i, 12, 'a Titan is deadly', [], { origin: 'creature' });
          const s = ctx.spreadOf(i), row = topo.rowOfIdx(i);
          for (let ss = s - 1; ss <= s + 1; ss++) {
            for (const page of topo.spreadPages(ss)) {
              for (let r = Math.max(1, row - 1); r <= Math.min(topo.rows, row + 1); r++) {
                for (let c = 1; c <= topo.cols; c++) {
                  const j = topo.idx({ page, row: r, column: c });
                  ctx.flag(j, FLAG.BAND, 12, 'inside the deadly, wall-like band of the Titan at ' + C.posName(ctx, i), [i]);
                  ctx.deadly(j, 12, 'inside the band of the Titan at ' + C.posName(ctx, i), [i], { area: true, origin: 'structural' });
                }
              }
            }
          }
        }
      },
    },
    {
      id: 13, title: 'Chuck', scope: 'page', stage: 7, requires: [], kind: 'effect',
      summary: 'Every cell on Chuck’s page becomes passable — monsters, deadly terrain and items alike. Walls stay impassable and Titan bands keep their wall behaviour.',
      apply(ctx) {
        for (let i = 0; i < ctx.n; i++) {
          if (ctx.eff[i] !== TYPE.chuck) continue;
          const page = ctx.pageOf(i);
          for (const j of ctx.topo.pageCells(page)) {
            ctx.safe(j, 3, 13, 'Chuck on this page makes every cell passable', [i]);
          }
        }
      },
    },
  ];
});
