# Dead End Codex — engine reference

Shared, pure, deterministic engine in `public/dungeon/engine/` (runs in the browser and in Node, UMD modules).
Server-only code (solver, generator, sessions) lives in `lib/dungeon/`. Tests live in `tests/dungeon/`
(`npm test` → `node --test tests/`).

```
public/dungeon/engine/
  topology.js        book/leaf/spread model — the ONLY place adjacency is computed
  registry.js        normalised cell-type registry (ids, categories, tips, text encoding)
  book.js            Book = topology + cell contents + local-rule config; tunnel pairing; encode/decode
  rules/*.js         one definition per rule: id, title, scope, stage, requires, summary, apply(ctx)
  evaluator.js       staged evaluation → SAFE / DEADLY / IMPASSABLE with a full effect trail
  path.js            PathSession: legal moves, special moves, activation by pickup, undo, replay
  explanations.js    human-readable cell explanations generated from the effect trail
lib/dungeon/
  solver.js          exhaustive solution counter (stops at 2), uses PathSession
  generator.js       seeded generator; gadgets.js per-rule placement; rng.js
  campaign.js, scoring.js, session.js, worker.js   server game logic
```

## 1. Topology (the physical book)

```
        leaf k                           spread s = pages (2s, 2s+1)
 front = page 2k-1 (odd,  right-hand)    ┌────────────┬────────────┐
 back  = page 2k   (even, left-hand)     │  page 2s   │  page 2s+1 │
                                         │ c1 … c8    │ c1 … c8    │
 Columns are numbered 1..8 PER PAGE,     └──────────▲─┴─▲──────────┘
 left→right as you look at that page.               gutter
```

* **Gutter adjacency** — `page 2s, col 8` ⇄ `page 2s+1, col 1` (same row).
* **Outer-edge adjacency** — the free edge of a sheet is the right edge of the front face and the left edge of the back
  face (turning the leaf mirrors it): `page 2k-1, col 8` ⇄ `page 2k, col 1`. Physically the cell behind front(r,c) is
  back(r, 9−c); `getOppositeFaceCell` returns that.
* **Real boundaries** — `firstPage col 1` going left, `lastPage col 8` going right, row 1 going up, row N going down.
* A consequence (tested): every row of the book is one continuous strip, so *effects never stop at a page edge*.
  What stays structured is **scope**: Rats/Giants/Torches/Medusa use the *spread* (a row spans both pages of a spread,
  a column stays on its page), the Mage and Chuck use the *page*, Tunnels use the *leaf*, the Titan uses *three spreads*.
* Page 1 is a lone right-hand page (spread 0); an even last page is a lone left-hand page.
* API: `getOrthogonalNeighbors`, `getDiagonalNeighbors`, `getEightNeighbors`, `getPhysicalLeaf`, `getSpread`,
  `getPageSide`, `getOppositeFaceCell`, `offset`, `edgeKind` + precomputed `nb4`/`nb8` tables *derived from those functions*.
* Cell id: `{page,row,column}` (1-based) ⇄ index `((page−firstPage)·rows + row−1)·cols + column−1` ⇄ key `p12r05c3`.

## 2. Evaluation stages (explicit dependency order)

| stage | what | rules |
|---|---|---|
| 0 | patch: Molotov blasts remove creatures/items (path-activated) | 25 |
| 1 | identity: Mimic copies (chains, cycles ⇒ copy nothing) | 5 |
| 2 | Giants crush the creatures between them | 9 |
| 3 | Vampires convert prey | 8 |
| 4 | groups: Rat spreads, Wolf packs, Mage vs Wraith, Orc/Dwarf melees | 3, 4, 6, 7 |
| 5 | areas/structure: Wall, Reaper zone, Titan band, Lava | 16, 11, 12, 17 |
| 6 | intrinsic: monsters, deadly terrain, Number, items, Torch/Shadow, Medusa/Mirror, Boss | 1, 14, 19, 20, 21, L1, L2 |
| 7 | protection: Oracle (threshold read first), Chuck | 10, 13 |
| 8 | resolve | precedence below |

Path-activated effects: **Bow** is a two-pass evaluation (pass 1 finds deadly monsters exactly five cells from each
reached Bow, pass 2 re-evaluates with them neutralised); **Sword** adds the Dragons the path walked through to the
neutralised set; **Boss** checks the three weapons collected on the path; **Molotov** is stage 0.
Activation is time ordered: a step is judged against the dungeon as changed by everything *already* reached.

Resolution precedence: Wall ▸ Titan band (deadly, wall-like; impassable if its deadly part is overridden) ▸ petrified
(impassable unless Oracle-protected) ▸ deadly sources after cancellations ▸ SAFE. Safe-override levels:
1 *neutralise* (cancels the occupant's own danger: Giant crush, Bow, Sword, Mage vs Wraith, melee loser, Mirror, Boss slain),
2 *cleared* (Molotov; also cancels creature-made area danger such as Reaper/Wolf attack, not terrain-made Lava),
3 *protected* (Oracle ring, Chuck page; cancels everything deadly).

## 3. Documented assumptions (where the reference is silent)

1. **Chuck, Oracle, Reaper, Titan, Rat, Mimic, Mage… are creatures** and are therefore counted by the Number rule.
2. **Mimic copies the physical identity** of the first non-Mimic cell toward the inside of the book (all powers, including
   Vampire/Giant/Titan/Chuck). Two Mimics facing each other (gutter) copy nothing. The Boss cannot be copied.
3. **Vampire conversion** is applied after Mimic copying and after Giant crushing; crushed/neutralised prey is not converted.
   A converted Thief stops being a Thief for rule 20.
4. **Crushed, shot and Sword-slain creatures are inactive** for group rules (Rat count, Wolf packs, Orc/Dwarf groups,
   Vampire spread, Reaper/Titan/Mage/Giant effects) but still count for Number. (Official text states this for the Bow
   and for Lava; we apply it uniformly to neutralisation.)
5. **Orc/Dwarf melees are simultaneous**: a group is wiped out if it is not strictly larger in at least one melee it takes part in.
6. **Oracle** counts *deadly monsters* = creature cells whose own danger is still standing after rules 1–9/20/22/23 and
   Molotov, *before* Chuck/Oracle overrides. Her ring is immune to petrification. (A Titan band over *her own cell* does not stop her — see 16.)
7. **Chuck** does not clear Medusa petrification (it overrides deadliness, not impassability).
8. **Molotov** is not stopped by Walls; it targets Zombies (including Mimic-copied Zombies) one or two cells away in a straight line.
   Several Molotovs resolve in the order the path reached them, each against what earlier blasts left standing. Terrain (and its own
   effects) survives; cleared cells are safe unless terrain-made danger (Lava adjacency) still applies. Creatures *destroyed* by a blast
   disappear: they are no longer drawn, so they stop counting for Number (crushed, shot, petrified or Sword-slain creatures stay drawn).
9. **Bow arrows** are stopped by Walls and Titan bands anywhere before the target; targets are decided from the evaluation
   without the Bow (no iteration). Several Bows resolve simultaneously. The Reaper is a deadly monster (its own cell is deadly), so a
   Bow can shoot it and it counts towards the Oracle threshold. The Boss can never be shot.
10. **Mask** works only at the Mask cell, onto creatures that are dangerous *themselves* (a harmless Goblin standing next to Lava is not
    one), and chain cells must have the same effective creature type. The Boss cannot be crossed with the Mask.
11. **Sword** is gained when stepping on it and lost when the path first stands on a page more than one page away.
12. **Tunnels**: exactly one per face of a leaf; unpaired Tunnels behave as plain safe cells (and `Book.validate()` reports them).
13. **Wolf packs have no maximum** (official clarification): 3 right, 4 left, 5 down, 6 or more up.
14. **Rule relevance**: effect rules must change at least one cell state (or break/alter the solution) when removed; presence
    rules (2, 15) must have content in the book; path rules are measured against the activation the solution collects.
15. **Boss**: its safety depends only on the three weapons collected on the path; Oracle, Chuck, Giants, Molotov, Bow and Mask cannot open it.
    It is a local rule: a Boss only exists on `book.local.bossPage` (page 52 in the full-size book; any page when none is designated).
16. **Oracle** inside a Titan band stays safe and passable (immunity wins); her *neighbours* in the band remain wall-like.

## 4. Generator guarantees

Every published puzzle: deterministic from `seed`+parameters; entrance/exit exist; the stored solution replays under the same
`PathSession` players use; two independent solver runs (forward+pruned, reverse+unpruned) find exactly one solution; every
enabled rule is relevant; tunnels are properly paired; Boss weapons are on the path before the Boss. The solution never leaves
the server (`publicPuzzle()` strips it).
