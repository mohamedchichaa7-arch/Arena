# Dead End Codex — WebSocket protocol & client contract

Room type: `dungeon` (platform route `/dungeon`, page `public/dungeon.html`). Room size 1–4 players.
All messages are flat JSON objects `{ "type": "dd-…", … }` (platform convention — no nested payload).
The client joins with the standard `join-room` flow (see `AGENT_CONTEXT.md` §3–5) and then speaks the `dd-*` messages below.
**The server never sends the solution.** It sends the puzzle (cell contents + entrance + exit + enabled rules) and
authoritative answers to the explorer's actions.

## Modes
| mode | players | who starts | notes |
|---|---|---|---|
| `campaign` | each player solo inside the room | that player | 25 levels, level data in `public/dungeon/campaign-data.js` |
| `free` | solo | that player | `config` = size, difficulty, rules, local rules, optional seed |
| `daily` | solo | that player | one official attempt per UTC day, shared seed, leaderboard |
| `race` | exactly 2 | host | identical dungeon, first valid submission wins, dead end ⇒ 15 s lockout |
| `coop` | 2–4 | host | one shared dungeon, shared path, shared marks/notes/cursors |
| `sandbox` | local only | — | 7×7 board evaluated in the browser with the shared engine; no server messages |

## Client → server
| type | fields | notes |
|---|---|---|
| `dd-start` | `mode`, `level?`, `config?` | `campaign`: `level` 1-25. `free`: `config:{pages:2\|4\|8\|16\|24\|90, rows:6-30, difficulty:'tutorial'\|'easy'\|'normal'\|'hard'\|'expert', rules?:(number\|string)[], medusa?:bool, boss?:bool, seed?:string}`. `race`/`coop`: host only. |
| `dd-step` | `to` (cell index) | extend the path by one cell. Server is authoritative. |
| `dd-undo` | `n?` (default 1) | pop the last `n` path cells (never the entrance) |
| `dd-reset-path` | | back to the entrance; marks are untouched |
| `dd-submit` | | submit the path the **server** holds for you (never a client-sent path). Valid only if it reaches the exit. |
| `dd-check` | | “compass”: asks whether the current path is still on a route to the exit. Never reveals more than `goBack`. Counts as a dead end only when the explorer is really stuck. |
| `dd-hint` | `level` 1\|2\|3 | costs score (see below) |
| `dd-explain` | `i` | explanation of one cell under the path-time rules. Free for cells already stepped on and for `tutorial` levels; otherwise charged as a level-3 hint. |
| `dd-mark` | `i`, `mark` 0\|1\|2 | co-op only (solo/race marks are local). 0 unknown, 1 deadly ✗, 2 safe ✓ |
| `dd-note` | `i`, `text` (≤120) | co-op only |
| `dd-cursor` | `i`, `page` | co-op only, throttle to ~5/s |
| `dd-page` | `page` | co-op: which page the player is looking at |
| `dd-daily-board` | | request daily leaderboard |
| `dd-rematch-request` / `dd-rematch-accept` | | race & co-op after game over |
| `dd-abandon` | | give up the current solo/race attempt |

Cell indices use the engine topology: `idx = ((page - firstPage) * rows + (row - 1)) * cols + (column - 1)`.

## Server → client
| type | fields | meaning |
|---|---|---|
| `dd-generating` | `mode`, `label` | show the loading animation (generation runs in a worker thread, never blocks the room) |
| `dd-puzzle` | see below | the dungeon to play |
| `dd-step-result` | `ok`, `cells` (authoritative full path), `move?`, `deadEnd?`, `blocked?`, `reason?`, `retract?:{to,goBack}`, `locked?`, `remainingMs?`, `deadEnds`, `penaltyUntil?`, `activation:{bows,molotovs,swordKills,weapons}`, `sword:bool`, `mask:bool`, `stuck?`, `complete?` | `ok:true` ⇒ step accepted (`move.type` ∈ step/bridge/tunnel/mask-enter/mask-chain/mask-exit/dragon, `move.over?` for bridge). `deadEnd:true` ⇒ the attempted cell was deadly: play the dead-end animation; `retract.goBack` cells are removed from the path and `cells` is already the corrected path. `blocked:true` ⇒ not allowed (wall, not adjacent, revisit), nothing changes. `locked` ⇒ race penalty lockout. |
| `dd-path-state` | `cells`, `activation`, `sword`, `mask`, `deadEnds`, `hintsUsed`, `penaltyUntil`, `elapsedMs`, `marks?`, `notes?` | full resync (after undo/reset/reconnect) |
| `dd-check-result` | `onTrack`, `goBack`, `stuck` | `goBack` = number of cells to remove to be back on a route to the exit |
| `dd-hint-result` | `level`, `spread?`, `rule?`, `cell?`, `state?`, `lines?`, `highlight?`, `hintsUsed`, `scorePenalty` | level 1 spread number; level 2 rule id + cell; level 3 state + explanation lines |
| `dd-explain-result` | `i`, `finalState`, `baseState`, `lines`, `highlight:{causes,protectors}`, `charged` | |
| `dd-solved` | `timeMs`, `deadEnds`, `hints`, `score`, `rank?` | to the solver only |
| `dd-submit-result` | `valid`, `complete`, `reason?` | after `dd-submit` |
| `dd-opponent-progress` | `id`, `percent` 0-100, `deadEnds`, `penaltyUntil`, `connected` | race: percentages only — never paths |
| `dd-player-status` | `id`, `name`, `connected`, `graceMs?` | 60 s reconnection grace |
| `dd-coop-path` | `cells`, `by`, `deadEnds`, `activation`, `sword`, `mask` | shared path changed |
| `dd-mark-update` | `i`, `mark`, `by`, `rev` | last-writer-wins with a per-cell revision number |
| `dd-note-update` | `i`, `text`, `by`, `rev` | |
| `dd-cursor-update` | `id`, `name`, `i`, `page` | |
| `dd-page-update` | `id`, `page` | |
| `dd-game-over` | `mode`, `winnerId?`, `winnerName?`, `results:[{id,name,timeMs,deadEnds,hints,score,solved}]`, `reason` | race/co-op end (also opponent forfeit after the 60 s grace) |
| `dd-rematch-update` | `requests:[id]` | |
| `dd-rematch-start` | | followed by `dd-generating` + `dd-puzzle` |
| `dd-daily-board` | `date`, `entries:[{rank,name,timeMs,hints,deadEnds,score,status}]`, `mine?` | |
| `dd-error` | `msg` | non-fatal. (Do NOT use the generic `error` type for these.) |

### `dd-puzzle` payload
```json
{
  "type": "dd-puzzle",
  "mode": "campaign|free|daily|race|coop",
  "id": "stable puzzle id (seed + params hash)",
  "seed": "string",
  "title": "…", "subtitle": "…",
  "level": 7,
  "difficulty": "normal",
  "tutorial": false,
  "size": { "pages": 4, "rows": 12, "cols": 8, "firstPage": 1 },
  "local": { "medusaSpreads": [1], "bossPage": null },
  "rules": [1,2,3,14,15,16,"L1"],
  "cells": "one character per cell, see registry.encodeCell",
  "entrance": 12, "exit": 345,
  "startedAt": 1700000000000, "serverNow": 1700000001000,
  "path": [12],
  "players": [{"id":"7","name":"Ana"}],
  "me": "7",
  "shared": false,
  "marks": [[0,1,1]], "notes": [[0,"text",1]]
}
```
`level` is campaign only; `tutorial` makes explanations free; `path` is the authoritative current path (resume/reconnect); `marks`/`notes` are co-op resume data as `[idx, value, rev]`.
Decode with `DD.Book.decode({pages,rows,cols,firstPage,local}, cells)`.

## Scoring (server-side, `lib/dungeon/scoring.js`)
`score = max(0, base − 40·hintLevelsUsed − 60·deadEnds − floor(timeSeconds/6))`, `base = 800 + 120·pages·difficultyMultiplier`. The client only displays the server's number.
Leaderboard wins for the platform game `dungeon` (daily completions, race wins, co-op completions) are recorded **by the server**; the browser must NOT call `reportScore('dungeon', …)` — `POST /api/score` answers 403 for this game.

## Reconnection
When a socket drops mid-game the server keeps that player's session for **60 s** (`dd-player-status connected:false graceMs:60000` to others).
A new socket that sends `join-room` with the same Firebase uid rebinds to the session and receives `dd-puzzle` (with `path`) + `dd-path-state`.
After 60 s: race ⇒ the other player wins (`dd-game-over reason:'forfeit'`), co-op ⇒ player removed, solo ⇒ attempt abandoned (a Daily attempt stays burned).
The game page must auto-reconnect (backoff, show a “Reconnecting…” banner for up to 60 s, keep the room password in memory).

## Shared engine in the browser
Script order (all under `/dungeon/engine/`): `topology.js registry.js book.js rules/consts.js rules/base.js rules/creatures.js rules/terrain.js rules/items.js rules/local.js rules/index.js evaluator.js path.js explanations.js index.js`, plus `/dungeon/icons.js`. Everything lands on `window.DD`.
Useful API (see source headers): `new DD.Book(cfg)`, `book.set(idx, 'troll')`, `DD.evaluate(book,{rules,activation})` → `ev.state[idx]` (0 SAFE, 1 DEADLY, 2 IMPASSABLE), `ev.info(idx)`, `DD.explainCell(ev, idx)`, `book.topo.getOrthogonalNeighbors(cell)`, `book.topo.getSpread(page)`, `book.topo.getPhysicalLeaf(page)`, `book.topo.getOppositeFaceCell(cell)`, `book.topo.edgeKind(cell,dir)`; `DD.icons.get('troll')` → SVG string.
In puzzle modes the browser must **not** evaluate cells to reveal states; it renders contents only and asks the server (`dd-explain`, `dd-hint`). Sandbox and the codex examples evaluate locally.
