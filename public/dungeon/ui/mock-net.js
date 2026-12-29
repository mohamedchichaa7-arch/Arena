/* ──────────────────────────────────────────────────────────────────────────────
 * DEV HARNESS — NOT A GAME MODE. Loaded only with ?mock=1 (see dungeon.html).
 * An in-page fake of the dungeon WebSocket server so the whole UI can be exercised without the real backend.
 * It builds one small hand-made puzzle with the shared engine and answers dd-* messages with DD.PathSession /
 * DD.explainCell exactly the way PROTOCOL.md says the real server will. It knows the intended route, so it can
 * fake dead-end retraction, the compass and hints — the real server derives those from its solver.
 * ──────────────────────────────────────────────────────────────────────────── */
(function () {
  'use strict';
  const DDUI = window.DDUI = window.DDUI || {};
  const DDe = window.DD;
  const T = DDe.registry.TYPE;
  const ME = '7', MATE = '8';
  const RULES = [1, 2, 4, 10, 14, 15, 16, 18, 19, 21, 22, 24];
  const SIZE = { pages: 4, rows: 10, cols: 8, firstPage: 1 };

  // ── The hand-made dungeon ───────────────────────────────────────
  // Coordinates are written in "strip" form: X = 1..32 runs across the four pages of a row (gutters and leaf edges
  // join seamlessly, exactly like the real topology), row = 1..10.
  function buildMockPuzzle() {
    const book = new DDe.Book({ pages: SIZE.pages, rows: SIZE.rows, cols: SIZE.cols, firstPage: 1 });
    const topo = book.topo;
    const idx = (x, r) => topo.idx({ page: 1 + Math.floor((x - 1) / 8), row: r, column: ((x - 1) % 8) + 1 });
    let seed = 7;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const bad = ['spikes', 'spikes', 'pit', 'pit', 'swamp', 'skeleton', 'skeleton', 'troll', 'ogre', 'spider', 'snake', 'mummy', 'witch', 'demon', 'wall', 'wall', 'spikes', 'swamp'];
    for (let r = 1; r <= SIZE.rows; r++) for (let x = 1; x <= 32; x++) book.set(idx(x, r), bad[Math.floor(rnd() * bad.length)]);
    const put = (x, r, t, v) => book.set(idx(x, r), t, v);

    // decoys: a wolf pack (3 wolves attack the cell to their right) and a dead-end corridor
    put(9, 6, 'wolf'); put(10, 6, 'wolf'); put(10, 5, 'wolf'); put(11, 6, 'rubble');
    put(15, 6, 'rubble'); put(15, 5, 'moss'); put(15, 4, 'goblin'); put(15, 3, 'pit');
    // an Oracle beside the route: five deadly monsters around her make all her neighbours safe
    put(18, 8, 'oracle'); put(17, 8, 'troll'); put(19, 8, 'skeleton'); put(17, 9, 'spider'); put(18, 9, 'snake'); put(19, 9, 'mummy');
    // a Bridge hop and a Mask chain of Trolls
    put(13, 7, 'spikes');
    put(7, 7, 'troll'); put(8, 7, 'troll'); put(9, 7, 'troll');

    const route = [
      [1, 2, 'rubble'], [2, 2, 'goblin'], [3, 2, 'number'], [4, 2, 'bow'], [5, 2, 'wolf'], [6, 2, 'planks'],
      [6, 3, 'rubble'], [6, 4, 'number'], [6, 5, 'moss'], [6, 6, 'goblin'], [6, 7, 'mask'],
      [7, 7], [8, 7], [9, 7],                                   // Mask chain through the Trolls (kept as Trolls)
      [10, 7, 'rubble'], [11, 7, 'moss'], [12, 7, 'bridge'],
      [14, 7, 'rubble'], [15, 7, 'planks'], [16, 7, 'rubble'], [17, 7, 'number'], [18, 7, 'ogre'], [19, 7, 'rubble'], [20, 7, 'planks'],
      [20, 6, 'moss'], [20, 5, 'number'], [20, 4, 'torch'], [21, 4, 'shadow'], [22, 4, 'rubble'], [22, 5, 'tunnel'],
      [29, 8, 'tunnel'], [30, 8, 'rubble'], [31, 8, 'goblin'], [31, 9, 'number'], [32, 9, 'rubble'],
    ];
    const solution = [];
    for (const [x, r, t] of route) {
      if (t) put(x, r, t);
      solution.push(idx(x, r));
    }
    // Number cells say exactly how many neighbouring cells hold creatures
    for (let i = 0; i < book.n; i++) {
      if (book.types[i] !== T.number) continue;
      let n = 0;
      for (const nb of topo.getEightNeighbors(topo.cell(i))) if (DDe.registry.IS_CREATURE[book.types[topo.idx(nb.cell)]]) n++;
      book.vals[i] = n;
    }
    // loose Numbers elsewhere are decoration; they may be deadly
    return { book, entrance: solution[0], exit: solution[solution.length - 1], solution, rules: RULES };
  }

  // ── Fake server ─────────────────────────────────────────────────
  const world = { game: null, lastBoard: null, sockets: new Set(), mates: Math.max(0, parseInt(new URLSearchParams(location.search).get('players') || '2', 10) - 1) };
  const LATENCY = 12;

  function send(sock, msg) { setTimeout(() => { if (sock.readyState === 1 && sock.onmessage) sock.onmessage({ data: JSON.stringify(msg) }); }, LATENCY); }
  function toAll(msg) { for (const s of world.sockets) send(s, msg); }

  function playersList() {
    const list = [];
    for (let k = 0; k < world.mates; k++) list.push({ id: String(8 + k), name: ['Mira', 'Tomas', 'Ysolde'][k] || 'Guest' + k, state: null });
    return list;
  }
  const commonPrefix = (a, b) => { let k = 0; while (k < a.length && k < b.length && a[k] === b[k]) k++; return k; };

  function newGame(mode, req) {
    const pz = buildMockPuzzle();
    const level = req.level || null;
    const seedName = (mode === 'daily' ? new Date().toISOString().slice(0, 10) : 'mock') + '-' + (level || (req.config && req.config.seed) || Math.floor(Math.random() * 1e4));
    const g = {
      mode, level, pz, id: 'mock-' + mode + '-' + seedName, seed: seedName,
      session: new DDe.PathSession(pz.book, { entrance: pz.entrance, exit: pz.exit, rules: pz.rules }),
      deadEnds: 0, hints: 0, penaltyUntil: 0, startedAt: Date.now(), marks: new Map(), notes: new Map(), rev: 0, over: false, tutorial: mode === 'campaign' && level && level <= 3,
      timers: [], oppPercent: 0, oppDead: 0,
    };
    return g;
  }
  function puzzleMsg(g, resumed) {
    const p = g.pz;
    return {
      type: 'dd-puzzle', mode: g.mode, id: g.id, seed: g.seed,
      title: g.mode === 'campaign' ? 'Level ' + g.level + ' — Mock catacombs' : g.mode === 'daily' ? 'Daily dungeon — ' + g.seed.slice(0, 10) : g.mode === 'race' ? 'Race: the Mock catacombs' : g.mode === 'coop' ? 'Co-op: the Mock catacombs' : 'Free dungeon (mock)',
      subtitle: 'dev harness', level: g.level || undefined, difficulty: g.tutorial ? 'tutorial' : 'normal', tutorial: !!g.tutorial,
      size: SIZE, local: { medusaSpreads: [], bossPage: null }, rules: p.rules, cells: p.book.encode(), entrance: p.entrance, exit: p.exit,
      startedAt: g.startedAt, serverNow: Date.now(), path: g.session.cells.slice(),
      players: [{ id: ME, name: 'You' }].concat(playersList().map(x => ({ id: x.id, name: x.name }))), me: ME, shared: g.mode === 'coop',
      marks: Array.from(g.marks, ([i, v]) => [i, v.m, v.rev]), notes: Array.from(g.notes, ([i, v]) => [i, v.t, v.rev]),
    };
  }
  function stateFields(g) {
    const s = g.session;
    return {
      activation: JSON.parse(JSON.stringify(s.act)), sword: s.sword !== null,
      mask: s.cells.some(c => s.book.types[c] === T.mask),
    };
  }
  function pathState(g) {
    return Object.assign({ type: 'dd-path-state', cells: g.session.cells.slice(), deadEnds: g.deadEnds, hintsUsed: g.hints, penaltyUntil: g.penaltyUntil, elapsedMs: Date.now() - g.startedAt, complete: g.session.complete }, stateFields(g));
  }

  function startRaceCoopSims(sock, g) {
    if (g.mode === 'race') {
      send(sock, { type: 'dd-opponent-progress', id: MATE, percent: 0, deadEnds: 0, penaltyUntil: 0, connected: true });
      g.timers.push(setInterval(() => {
        if (g.over) return;
        g.oppPercent = Math.min(97, g.oppPercent + 2 + Math.floor(Math.random() * 4));
        if (Math.random() < 0.15) g.oppDead++;
        toAll({ type: 'dd-opponent-progress', id: MATE, percent: g.oppPercent, deadEnds: g.oppDead, penaltyUntil: 0, connected: true });
      }, 2500));
    }
    if (g.mode === 'coop') {
      let k = 0;
      g.timers.push(setInterval(() => {
        if (g.over) return;
        const i = g.pz.solution[Math.min(g.pz.solution.length - 1, (k++ * 3) % g.pz.solution.length)] + (Math.random() < .5 ? 1 : 0);
        const page = g.pz.book.topo.pageOfIdx(Math.min(i, g.pz.book.n - 1));
        toAll({ type: 'dd-cursor-update', id: MATE, name: 'Mira', i: Math.min(i, g.pz.book.n - 1), page });
        toAll({ type: 'dd-page-update', id: MATE, page });
        if (k % 4 === 0) {
          const cell = g.pz.solution[(k * 5) % g.pz.solution.length] + 8;
          const c = Math.min(cell, g.pz.book.n - 1), rev = ++g.rev;
          g.marks.set(c, { m: 1, rev });
          toAll({ type: 'dd-mark-update', i: c, mark: 1, by: MATE, rev });
        }
      }, 1600));
    }
  }

  function handle(sock, m) {
    const g = world.game;
    switch (m.type) {
      case 'join-room':
        send(sock, { type: 'room-joined', roomId: m.roomId, roomType: 'dungeon', roomName: 'Mock room', myId: ME, players: playersList(), leaderId: ME });
        if (g && !g.over) { setTimeout(() => { send(sock, puzzleMsg(g, true)); send(sock, pathState(g)); }, 60); }
        break;
      case 'dd-start': {
        if (g) g.timers.forEach(clearInterval);
        const mode = m.mode;
        send(sock, { type: 'dd-generating', mode, label: 'Binding the ' + mode + ' dungeon…' });
        setTimeout(() => {
          world.game = newGame(mode, m);
          send(sock, puzzleMsg(world.game, false));
          startRaceCoopSims(sock, world.game);
        }, 900);
        break;
      }
      case 'dd-step': stepMsg(sock, g, m); break;
      case 'dd-undo': if (g) { g.session.undo(m.n || 1); send(sock, pathState(g)); } break;
      case 'dd-reset-path': if (g) { g.session.reset(); send(sock, pathState(g)); } break;
      case 'dd-check': if (g) {
        const keep = commonPrefix(g.session.cells, g.pz.solution);
        send(sock, { type: 'dd-check-result', onTrack: keep === g.session.cells.length, goBack: g.session.cells.length - keep, stuck: g.session.isStuck() });
      } break;
      case 'dd-submit': if (g) {
        const ok = g.session.complete;
        send(sock, { type: 'dd-submit-result', valid: ok, complete: ok, reason: ok ? undefined : 'The path has not reached the exit.' });
        if (ok) finish(sock, g);
      } break;
      case 'dd-hint': if (g) hint(sock, g, m.level | 0); break;
      case 'dd-explain': if (g) {
        const ev = g.session.ev, ex = DDe.explainCell(ev, m.i);
        const charged = !g.tutorial && !g.session.cells.includes(m.i);
        if (charged) g.hints++;
        send(sock, { type: 'dd-explain-result', i: m.i, finalState: ex.finalState, baseState: ex.baseState, lines: ex.lines, highlight: ex.highlight, charged });
      } break;
      case 'dd-mark': if (g) { const rev = ++g.rev; if (m.mark) g.marks.set(m.i, { m: m.mark, rev }); else g.marks.delete(m.i); send(sock, { type: 'dd-mark-update', i: m.i, mark: m.mark, by: ME, rev }); } break;
      case 'dd-note': if (g) { const rev = ++g.rev; g.notes.set(m.i, { t: m.text, rev }); send(sock, { type: 'dd-note-update', i: m.i, text: m.text, by: ME, rev }); } break;
      case 'dd-daily-board':
        send(sock, { type: 'dd-daily-board', date: new Date().toISOString().slice(0, 10), entries: [
          { rank: 1, name: 'Mira', timeMs: 312000, hints: 0, deadEnds: 1, score: 1360, status: 'solved' },
          { rank: 2, name: 'Tomas', timeMs: 401000, hints: 1, deadEnds: 0, score: 1290, status: 'solved' },
          { rank: 3, name: 'Ysolde', timeMs: 655000, hints: 0, deadEnds: 4, score: 1120, status: 'solved' }], mine: null });
        break;
      case 'dd-abandon': if (g) { g.over = true; g.timers.forEach(clearInterval); } break;
      case 'dd-rematch-request':
        send(sock, { type: 'dd-rematch-update', requests: [ME] });
        setTimeout(() => { send(sock, { type: 'dd-rematch-start' }); handle(sock, { type: 'dd-start', mode: g ? g.mode : 'race', config: {} }); }, 900);
        break;
      default: break;
    }
  }

  function stepMsg(sock, g, m) {
    if (!g || g.over) return;
    const now = Date.now();
    if (g.mode === 'race' && g.penaltyUntil > now) {
      send(sock, { type: 'dd-step-result', ok: false, locked: true, remainingMs: g.penaltyUntil - now, penaltyUntil: g.penaltyUntil, deadEnds: g.deadEnds, cells: g.session.cells.slice() });
      return;
    }
    const s = g.session, r = s.tryStep(m.to);
    const base = { deadEnds: g.deadEnds, penaltyUntil: g.penaltyUntil };
    if (r.ok) {
      if (s.complete) send(sock, Object.assign({ type: 'dd-step-result', ok: true, move: r.move, cells: s.cells.slice(), complete: true }, base, stateFields(g)));
      else if (s.isStuck()) {
        // same shape as the real host: legal step, then nowhere to go → retract
        const keep = commonPrefix(s.cells, g.pz.solution);
        const goBack = s.cells.length - keep;
        g.deadEnds++;
        if (goBack) s.undo(goBack);
        if (g.mode === 'race') g.penaltyUntil = Date.now() + 15000;
        send(sock, Object.assign({ type: 'dd-step-result', ok: true, move: r.move, stuck: true, attempted: m.to, deadEnd: true, reason: 'Nowhere left to go — this branch is a dead end.', cells: s.cells.slice(), retract: { to: s.cells.length, goBack }, deadEnds: g.deadEnds, penaltyUntil: g.penaltyUntil }, stateFields(g)));
      } else send(sock, Object.assign({ type: 'dd-step-result', ok: true, move: r.move, cells: s.cells.slice() }, base, stateFields(g)));
      if (g.mode === 'coop') toAll(Object.assign({ type: 'dd-coop-path', cells: s.cells.slice(), by: ME, deadEnds: g.deadEnds }, stateFields(g)));
    } else if (r.deadEnd) {
      g.deadEnds++;
      const keep = commonPrefix(s.cells, g.pz.solution);
      const goBack = Math.max(0, s.cells.length - Math.max(1, keep));
      if (goBack) s.undo(goBack);
      if (g.mode === 'race') g.penaltyUntil = Date.now() + 15000;
      send(sock, Object.assign({ type: 'dd-step-result', ok: false, deadEnd: true, attempted: m.to, reason: r.reason, cells: s.cells.slice(), retract: { to: s.cells.length, goBack }, deadEnds: g.deadEnds, penaltyUntil: g.penaltyUntil }, stateFields(g)));
    } else {
      send(sock, Object.assign({ type: 'dd-step-result', ok: false, blocked: true, reason: r.reason, cells: s.cells.slice() }, base, stateFields(g)));
    }
  }

  function hint(sock, g, level) {
    const keep = commonPrefix(g.session.cells, g.pz.solution);
    const next = g.pz.solution[Math.min(keep, g.pz.solution.length - 1)];
    const topo = g.pz.book.topo;
    g.hints += level;
    const out = { type: 'dd-hint-result', level, hintsUsed: g.hints, scorePenalty: 40 * level };
    if (level === 1) out.spread = topo.spreadIndexOfIdx(next);
    else {
      // aim at a cell whose state is decided by a rule (a deadly neighbour of the route)
      const ev = g.session.ev;
      const around = topo.getOrthogonalNeighbors(topo.cell(next)).map(n => topo.idx(n.cell)).filter(i => !g.pz.solution.includes(i));
      const target = around.find(i => ev.state[i] !== 0) != null ? around.find(i => ev.state[i] !== 0) : next;
      const info = ev.info(target);
      out.cell = target;
      out.rule = info.rulesAffecting[0] != null ? info.rulesAffecting[0] : 1;
      if (level === 3) { const ex = DDe.explainCell(ev, target); out.state = ex.finalState; out.lines = ex.lines; out.highlight = ex.highlight; }
    }
    send(sock, out);
  }

  function finish(sock, g) {
    g.over = true; g.timers.forEach(clearInterval);
    const timeMs = Date.now() - g.startedAt;
    const score = Math.max(0, 800 + 120 * 4 - 40 * g.hints - 60 * g.deadEnds - Math.floor(timeMs / 6000));
    send(sock, { type: 'dd-solved', timeMs, deadEnds: g.deadEnds, hints: g.hints, score, rank: g.mode === 'daily' ? 2 : undefined });
    if (g.mode === 'race' || g.mode === 'coop') {
      send(sock, { type: 'dd-game-over', mode: g.mode, winnerId: g.mode === 'race' ? ME : undefined, winnerName: 'You', reason: 'solved',
        results: [{ id: ME, name: 'You', timeMs, deadEnds: g.deadEnds, hints: g.hints, score, solved: true }].concat(g.mode === 'race' ? [{ id: MATE, name: 'Mira', timeMs: null, deadEnds: g.oppDead, hints: 0, score: 0, solved: false }] : []) });
    }
  }

  // ── Socket facade ───────────────────────────────────────────────
  class MockSocket {
    constructor() {
      this.readyState = 0; this.onopen = this.onmessage = this.onclose = this.onerror = null;
      setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; world.sockets.add(this); if (this.onopen) this.onopen(); } }, 30);
    }
    send(text) { let m; try { m = JSON.parse(text); } catch (e) { return; } setTimeout(() => handle(this, m), 5); }
    close() { if (this.readyState === 3) return; this.readyState = 3; world.sockets.delete(this); if (this.onclose) setTimeout(() => this.onclose({}), 0); }
  }

  DDUI.mock = {
    enabled: true, createSocket: () => new MockSocket(), buildMockPuzzle, world,
    /** console helper: window.__ddMock.drop() simulates a network drop (the UI should reconnect and resume) */
    drop() { for (const s of Array.from(world.sockets)) s.close(); },
  };
  window.__ddMock = DDUI.mock;
})();
