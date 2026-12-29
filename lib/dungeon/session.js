'use strict';
/**
 * Dead End Codex — server-side game host (rooms of type `dungeon`).
 * The server is authoritative: it owns the puzzle, the solution, every explorer's path, penalties, hints, results.
 * Clients only ever receive the puzzle contents and answers to their own actions.
 * See docs/dungeon/PROTOCOL.md for the message list.
 */
const DD = require('../../public/dungeon/engine');
const campaign = require('../../public/dungeon/campaign-data');
const { generateAsync } = require('./genpool');
const { publicPuzzle, PRESETS } = require('./generator');
const { commonPrefix } = require('./solver');
const { computeScore, WEIGHTS } = require('./scoring');

const SIZES = [2, 4, 8, 16, 24, 90];
const DIFFS = ['tutorial', 'easy', 'normal', 'hard', 'expert'];
const DAILY_DIFFS = ['hard', 'easy', 'normal', 'normal', 'hard', 'normal', 'expert'];   // by UTC weekday (Sun..Sat)
const SOLO_MODES = ['campaign', 'free', 'daily'];

const MAX_HINT_LEVEL = 3;
const NOTE_MAX = 120;
// A deployment secret keeps tomorrow's daily dungeon unguessable even though the generator is open source.
const DAILY_SALT = (process.env.DUNGEON_DAILY_SALT || 'arena-dd').replace(/[^\w-]/g, '').slice(0, 24) || 'arena-dd';

function clampInt(v, lo, hi, dflt) { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt; }
function utcDate(now) { return new Date(now).toISOString().slice(0, 10); }

function sanitizeConfig(cfg, fallbackSeed) {
  cfg = cfg && typeof cfg === 'object' ? cfg : {};
  const difficulty = DIFFS.includes(cfg.difficulty) ? cfg.difficulty : 'normal';
  const preset = PRESETS[difficulty];
  const pages = SIZES.includes(parseInt(cfg.pages, 10)) ? parseInt(cfg.pages, 10) : preset.pages;
  const rows = clampInt(cfg.rows, 6, 30, preset.rows);
  let rules;
  if (Array.isArray(cfg.rules) && cfg.rules.length) {
    rules = cfg.rules.slice(0, 40).map(r => (/^\d+$/.test(String(r)) ? Number(r) : String(r))).filter(r => DD.RULE_BY_ID[r] !== undefined);
    if (!rules.length) rules = undefined;
  }
  // `daily-` and `campaign-` seeds are reserved: free play and races cannot be used to rehearse an official dungeon
  const seed = typeof cfg.seed === 'string' && /^[\w-]{1,40}$/.test(cfg.seed) && !/^(daily|campaign)/i.test(cfg.seed) ? cfg.seed : fallbackSeed;
  return { difficulty, pages, rows, rules, seed, medusa: !!cfg.medusa, boss: !!cfg.boss, noBridge: false, bossPage: pages === 90 ? 52 : undefined };
}

function createHost(env) {
  const send = env.send;
  const log = env.log || (() => {});
  const dailyStore = new Map();   // date -> { loaded, records: Map(uid -> record) }

  // ───────────────────────── helpers ─────────────────────────
  function ensure(room) {
    if (!room.dd) {
      room.dd = {
        active: false, mode: null,
        solo: new Map(), race: null, coop: null,
        generating: new Set(),
        grace: new Map(), rematch: new Set(), rematchCount: 0, lastStart: null,
        keepAlive() { return this.grace.size > 0; },
      };
    }
    return room.dd;
  }
  function playerOf(room, id) { return room.players.get(id); }
  function sendTo(room, playerId, msg) { const p = room.players.get(playerId); if (p) send(p.ws, msg); }
  function broadcast(room, msg, exceptId) { env.broadcastRoom(room.id, msg, exceptId); }
  function nameOf(room, uid) {
    for (const [, p] of room.players) if (p.uid === uid) return p.name;
    return '?';
  }
  function err(conn, msg) { send(conn.ws, { type: 'dd-error', msg }); }

  function newSession(room, owner, puzzle, opts) {
    const evaluator = new DD.Evaluator(puzzle.book, { rules: new Set(puzzle.rules) });
    const path = new DD.PathSession(puzzle.book, { entrance: puzzle.entrance, exit: puzzle.exit, rules: new Set(puzzle.rules), evaluator });
    return Object.assign({
      uid: owner ? owner.uid : null, playerId: owner ? owner.id : null,
      puzzle, path, startedAt: Date.now(), deadEnds: 0, hintLevels: 0, penaltyUntil: 0,
      finished: false, result: null, stepped: new Set(path.cells), lastCursorAt: 0,
    }, opts);
  }

  function pathState(s, extra) {
    const now = Date.now();
    return Object.assign({
      cells: s.path.cells.slice(),
      activation: { bows: s.path.act.bows.slice(), molotovs: s.path.act.molotovs.slice(), swordKills: s.path.act.swordKills.slice(), weapons: s.path.act.weapons.slice() },
      sword: s.path.sword !== null, mask: !!s.path.maskChain,
      deadEnds: s.deadEnds, hintsUsed: s.hintLevels, penaltyUntil: s.penaltyUntil > now ? s.penaltyUntil : 0,
      elapsedMs: now - s.startedAt,
    }, extra || {});
  }
  function puzzlePayload(room, s, conn, extra) {
    const mode = s.mode;
    const players = [];
    for (const [id, p] of room.players) players.push({ id, name: p.name });
    return publicPuzzle(s.puzzle, Object.assign({
      type: 'dd-puzzle', mode, title: s.title, subtitle: s.subtitle, level: s.level,
      tutorial: !!s.tutorial, startedAt: s.startedAt, serverNow: Date.now(),
      path: s.path.cells.slice(), players, me: conn.id, shared: mode === 'coop',
      meta: { band: s.puzzle.meta && s.puzzle.meta.band },
    }, extra || {}));
  }

  function progressPercent(s) {
    const sol = s.puzzle.solution;
    if (s.finished) return 100;
    return Math.min(99, Math.round(100 * (commonPrefix(s.path.cells, sol) - 1) / (sol.length - 1)));
  }

  // ───────────────────────── daily ─────────────────────────
  function dailyOf(date) {
    let d = dailyStore.get(date);
    if (!d) { d = { loading: null, records: new Map() }; dailyStore.set(date, d); }
    return d;
  }
  /** One shared load per date: concurrent callers wait for the same query, so nobody sees a half-loaded table. */
  function loadDaily(date) {
    const d = dailyOf(date);
    if (!d.loading) {
      d.loading = (async () => {
        const db = env.getDb && env.getDb();
        if (!db) return;
        try {
          const snap = await db.collection('dungeon_daily').where('date', '==', date).limit(5000).get();
          snap.forEach(doc => { const r = doc.data(); if (r && r.uid && !d.records.has(r.uid)) d.records.set(r.uid, r); });
        } catch (e) { log('warn', 'dd-daily-load', { err: String(e.message || e).slice(0, 120) }); }
      })();
    }
    return d.loading.then(() => d);
  }
  function saveDaily(rec) {
    const db = env.getDb && env.getDb();
    if (!db) return;
    db.collection('dungeon_daily').doc(rec.date + '_' + rec.uid).set(rec).catch(e => log('warn', 'dd-daily-save', { err: String(e.message || e).slice(0, 120) }));
  }
  function boardFor(date, uid) {
    const d = dailyOf(date);
    const all = Array.from(d.records.values());
    const rank = (r) => (r.status === 'completed' ? 0 : r.status === 'in-progress' ? 1 : 2);
    all.sort((a, b) => rank(a) - rank(b) || (b.score || 0) - (a.score || 0) || (a.timeMs || 1e12) - (b.timeMs || 1e12));
    const entries = all.slice(0, 20).map((r, i) => ({ rank: i + 1, name: r.name, timeMs: r.timeMs || 0, hints: r.hints || 0, deadEnds: r.deadEnds || 0, score: r.score || 0, status: r.status }));
    let mine = null;
    const idx = all.findIndex(r => r.uid === uid);
    if (idx >= 0) { const r = all[idx]; mine = { rank: idx + 1, name: r.name, timeMs: r.timeMs || 0, hints: r.hints || 0, deadEnds: r.deadEnds || 0, score: r.score || 0, status: r.status }; }
    return { type: 'dd-daily-board', date, entries, mine };
  }
  function updateDailyRecord(s, patch) {
    if (s.mode !== 'daily') return;
    const d = dailyOf(s.dailyDate);
    const rec = d.records.get(s.uid);
    if (!rec) return;
    Object.assign(rec, patch, { hints: s.hintLevels, deadEnds: s.deadEnds });
    saveDaily(rec);
  }

  // ───────────────────────── starting games ─────────────────────────
  function paramsFor(room, conn, msg, now) {
    const mode = msg.mode;
    if (mode === 'campaign') {
      const level = parseInt(msg.level, 10);
      if (!Number.isInteger(level) || level < 1 || level > campaign.count) return { error: 'Unknown campaign level' };
      const l = campaign.levels[level - 1];
      return { params: campaign.paramsFor(l), title: 'Level ' + level + ' — ' + l.title, subtitle: l.intro, level, tutorial: !!l.tutorial };
    }
    if (mode === 'daily') {
      const date = utcDate(now);
      const dow = new Date(now).getUTCDay();
      const difficulty = DAILY_DIFFS[dow];
      const preset = PRESETS[difficulty];
      return { params: { seed: 'daily-' + date + '-' + DAILY_SALT, difficulty, pages: preset.pages, rows: preset.rows }, title: 'Daily Dungeon', subtitle: date + ' · ' + difficulty, dailyDate: date };
    }
    const fallbackSeed = 'dd-' + room.id + '-' + now.toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36);
    const cfg = sanitizeConfig(msg.config, fallbackSeed);
    const label = mode === 'race' ? 'Race' : mode === 'coop' ? 'Co-op' : 'Free Play';
    return { params: cfg, title: label + ' · ' + cfg.difficulty, subtitle: cfg.pages + ' pages · ' + cfg.rows + ' rows', tutorial: cfg.difficulty === 'tutorial' };
  }

  async function startGame(room, conn, msg) {
    const dd = ensure(room);
    const mode = msg.mode;
    const now = Date.now();
    if (!['campaign', 'free', 'daily', 'race', 'coop'].includes(mode)) return err(conn, 'Unknown mode');
    if (dd.active) return err(conn, 'A shared game is already running in this room');
    const isHost = room.players.keys().next().value === conn.id;
    if ((mode === 'race' || mode === 'coop') && !isHost) return err(conn, 'Only the host can start this mode');
    if (mode === 'race' && room.players.size !== 2) return err(conn, 'A race needs exactly 2 players in the room');
    if (mode === 'coop' && room.players.size < 2) return err(conn, 'Co-op needs at least 2 players in the room');
    if (dd.generating.has(room.id + ':' + (SOLO_MODES.includes(mode) ? conn.uid : 'shared'))) return err(conn, 'A dungeon is already being generated');
    // a running daily attempt must not be silently replaced (that would burn the player's only official try)
    const liveDaily = dd.solo.get(conn.uid);
    if (liveDaily && liveDaily.mode === 'daily' && !liveDaily.finished && mode !== 'daily') return err(conn, 'Finish or abandon your daily dungeon first.');
    if (!SOLO_MODES.includes(mode)) {
      for (const [, p] of room.players) { const s = dd.solo.get(p.uid); if (s && s.mode === 'daily' && !s.finished) return err(conn, 'Someone in the room is in the middle of the daily dungeon.'); }
    }

    let claimed = null;
    if (mode === 'daily') {
      const date = utcDate(now);
      const d = await loadDaily(date);
      const rec = d.records.get(conn.uid);
      const live = dd.solo.get(conn.uid);
      if (rec && live && live.mode === 'daily' && !live.finished) { resume(room, conn, live); return; }
      if (rec) return err(conn, rec.status === 'completed' ? 'You already completed today’s dungeon.' : 'Your official attempt for today is used up or running elsewhere.');
      // claim the attempt synchronously (before any further await) so two rooms cannot both start it
      claimed = { date, uid: conn.uid, name: conn.name, status: 'in-progress', startedAt: now, timeMs: 0, score: 0, hints: 0, deadEnds: 0 };
      d.records.set(conn.uid, claimed);
    }
    const releaseClaim = () => { if (claimed) { const d = dailyOf(claimed.date); if (d.records.get(conn.uid) === claimed) d.records.delete(conn.uid); } };
    const plan = paramsFor(room, conn, msg, now);
    if (plan.error) { releaseClaim(); return err(conn, plan.error); }

    const lockKey = room.id + ':' + (SOLO_MODES.includes(mode) ? conn.uid : 'shared');
    dd.generating.add(lockKey);
    const targets = SOLO_MODES.includes(mode) ? [conn.id] : Array.from(room.players.keys());
    for (const id of targets) sendTo(room, id, { type: 'dd-generating', mode, label: plan.title });
    const t0 = Date.now();
    const r = await generateAsync(plan.params);
    dd.generating.delete(lockKey);
    if (!rooms_has(room)) { releaseClaim(); return; }
    if (!r.ok) {
      releaseClaim();
      for (const id of targets) sendTo(room, id, { type: 'dd-error', msg: 'Could not build that dungeon (' + r.reason + '). Try another seed or size.' });
      log('warn', 'dd-generate-failed', { roomId: room.id, mode, reason: r.reason });
      return;
    }
    // players may have come or gone while the dungeon was being built
    if (dd.active) { releaseClaim(); return; }
    if ((mode === 'race' && room.players.size !== 2) || (mode === 'coop' && room.players.size < 2) || ((mode === 'race' || mode === 'coop') && !room.players.has(conn.id))) {
      for (const [id] of room.players) sendTo(room, id, { type: 'dd-error', msg: 'The room changed while the dungeon was being built — start again.' });
      return;
    }
    if (SOLO_MODES.includes(mode) && !room.players.has(conn.id)) { releaseClaim(); return; }
    const puzzle = r.puzzle;
    log('info', 'dd-start', { roomId: room.id, mode, by: conn.name, ms: Date.now() - t0, cached: !!r.cached, path: puzzle.solution.length });
    const base = { mode, title: plan.title, subtitle: plan.subtitle, level: plan.level, tutorial: plan.tutorial, dailyDate: plan.dailyDate };

    if (SOLO_MODES.includes(mode)) {
      const s = newSession(room, { uid: conn.uid, id: conn.id }, puzzle, base);
      if (claimed) { claimed.startedAt = s.startedAt; saveDaily(claimed); }
      dd.solo.set(conn.uid, s);
      send(conn.ws, puzzlePayload(room, s, conn));
      send(conn.ws, Object.assign({ type: 'dd-path-state' }, pathState(s)));
      return;
    }
    // shared modes
    dd.active = true; dd.mode = mode; dd.rematch.clear();
    dd.lastStart = { mode, config: msg.config };
    room.status = 'playing';
    env.broadcastLobby();
    const startedAt = Date.now();
    if (mode === 'race') {
      const sessions = new Map();
      for (const [id, p] of room.players) sessions.set(p.uid, newSession(room, { uid: p.uid, id }, puzzle, Object.assign({}, base, { startedAt })));
      dd.race = { puzzle, sessions, over: false, startedAt };
      for (const [id, p] of room.players) {
        const s = sessions.get(p.uid);
        sendTo(room, id, puzzlePayload(room, s, { id }));
        sendTo(room, id, Object.assign({ type: 'dd-path-state' }, pathState(s)));
      }
    } else {
      const s = newSession(room, null, puzzle, Object.assign({}, base, { startedAt }));
      dd.coop = { session: s, marks: new Map(), notes: new Map(), cursors: new Map(), members: new Set(Array.from(room.players.values()).map(p => p.uid)), rev: 0 };
      for (const [id] of room.players) {
        sendTo(room, id, puzzlePayload(room, s, { id }, { marks: [], notes: [] }));
        sendTo(room, id, Object.assign({ type: 'dd-path-state' }, pathState(s), { marks: [], notes: [] }));
      }
    }
  }
  function rooms_has(room) { return env.roomExists(room.id); }

  /** Re-sends everything a (re)connecting client needs. */
  function resume(room, conn, s) {
    const dd = ensure(room);
    const extra = {};
    if (s.mode === 'coop' && dd.coop) {
      extra.marks = Array.from(dd.coop.marks.entries()).filter(([, m]) => m.mark !== 0).map(([i, m]) => [i, m.mark, m.rev]);
      extra.notes = Array.from(dd.coop.notes.entries()).filter(([, m]) => m.text).map(([i, m]) => [i, m.text, m.rev]);
    }
    send(conn.ws, puzzlePayload(room, s, conn, extra));
    send(conn.ws, Object.assign({ type: 'dd-path-state' }, pathState(s), extra));
    if (dd.race) {
      for (const [uid, o] of dd.race.sessions) if (uid !== conn.uid) {
        send(conn.ws, { type: 'dd-opponent-progress', id: o.playerId, percent: progressPercent(o), deadEnds: o.deadEnds, penaltyUntil: o.penaltyUntil, connected: !dd.grace.has(uid) });
      }
    }
  }

  // ───────────────────────── session lookup ─────────────────────────
  function sessionFor(room, conn) {
    const dd = room.dd;
    if (!dd) return null;
    if (dd.active && dd.mode === 'race' && dd.race) return dd.race.sessions.get(conn.uid) || null;
    if (dd.active && dd.mode === 'coop' && dd.coop) return dd.coop.members.has(conn.uid) ? dd.coop.session : null;
    return dd.solo.get(conn.uid) || null;
  }

  // ───────────────────────── path actions ─────────────────────────
  function raceProgress(room, s) {
    const dd = room.dd;
    if (!dd || !dd.race) return;
    for (const [id, p] of room.players) if (p.uid !== s.uid) {
      send(p.ws, { type: 'dd-opponent-progress', id: s.playerId, percent: progressPercent(s), deadEnds: s.deadEnds, penaltyUntil: s.penaltyUntil > Date.now() ? s.penaltyUntil : 0, connected: !dd.grace.has(s.uid) });
    }
  }
  function afterPathChange(room, conn, s, reply) {
    send(conn.ws, reply);
    if (s.mode === 'coop') {
      broadcast(room, Object.assign({ type: 'dd-coop-path', by: conn.id }, pathState(s)), conn.id);
    } else if (s.mode === 'race') raceProgress(room, s);
  }

  function registerDeadEnd(room, conn, s, reason, attempted) {
    const sol = s.puzzle.solution;
    const lcp = commonPrefix(s.path.cells, sol);
    const goBack = s.path.cells.length - lcp;
    s.deadEnds++;
    if (s.mode === 'race') s.penaltyUntil = Date.now() + WEIGHTS.raceLockoutMs;
    if (goBack > 0) s.path.undo(goBack);
    updateDailyRecord(s, {});
    return { deadEnd: true, reason, attempted, retract: { to: s.path.cells.length, goBack } };
  }

  function doStep(room, conn, s, msg) {
    const to = msg.to;
    if (!Number.isInteger(to) || to < 0 || to >= s.puzzle.book.n) return err(conn, 'Bad cell');
    const now = Date.now();
    const common = () => pathState(s);
    if (s.finished) return send(conn.ws, Object.assign({ type: 'dd-step-result', ok: false, blocked: true, reason: 'This dungeon is already solved.' }, common()));
    if (s.penaltyUntil > now) return send(conn.ws, Object.assign({ type: 'dd-step-result', ok: false, locked: true, remainingMs: s.penaltyUntil - now, reason: 'Dead end penalty: wait for the lockout to end.' }, common()));
    const r = s.path.tryStep(to);
    let reply;
    if (r.ok) {
      s.stepped.add(to);
      reply = { type: 'dd-step-result', ok: true, move: r.move };
      if (s.path.complete) reply.complete = true;
      else if (s.path.isStuck()) {
        const de = registerDeadEnd(room, conn, s, 'Nowhere left to go — this branch is a dead end.', null);
        reply = Object.assign({ type: 'dd-step-result', ok: true, move: r.move, stuck: true, attempted: to }, de);
      }
    } else if (r.deadEnd) {
      const de = registerDeadEnd(room, conn, s, r.reason, to);
      reply = Object.assign({ type: 'dd-step-result', ok: false }, de);
    } else {
      reply = { type: 'dd-step-result', ok: false, blocked: true, reason: r.reason };
    }
    afterPathChange(room, conn, s, Object.assign(reply, common()));
  }

  function doUndo(room, conn, s, msg) {
    if (s.finished) return;
    if (s.penaltyUntil > Date.now()) return send(conn.ws, Object.assign({ type: 'dd-path-state' }, pathState(s)));
    const n = clampInt(msg.n, 1, 5000, 1);
    s.path.undo(n);
    afterPathChange(room, conn, s, Object.assign({ type: 'dd-path-state' }, pathState(s)));
  }
  function doReset(room, conn, s) {
    if (s.finished) return;
    if (s.penaltyUntil > Date.now()) return send(conn.ws, Object.assign({ type: 'dd-path-state' }, pathState(s)));
    s.path.undo(s.path.cells.length);
    afterPathChange(room, conn, s, Object.assign({ type: 'dd-path-state' }, pathState(s)));
  }

  function doCheck(room, conn, s) {
    if (s.mode === 'race') return err(conn, 'The compass is disabled in races');
    const lcp = commonPrefix(s.path.cells, s.puzzle.solution);
    const goBack = s.path.cells.length - lcp;
    if (s.mode === 'daily') s.hintLevels += 1;
    send(conn.ws, { type: 'dd-check-result', onTrack: goBack === 0, goBack, stuck: s.path.isStuck(), hintsUsed: s.hintLevels });
    if (s.mode === 'daily') updateDailyRecord(s, {});
  }

  function explainPayload(s, i) {
    const ev = s.path.ev;
    const ex = DD.explainCell(ev, i);
    return { i, finalState: ex.finalState, baseState: ex.baseState, lines: ex.lines, highlight: ex.highlight, rules: ex.rulesAffecting.concat(ex.rulesProtecting) };
  }
  function doExplain(room, conn, s, msg) {
    const i = msg.i;
    if (!Number.isInteger(i) || i < 0 || i >= s.puzzle.book.n) return err(conn, 'Bad cell');
    const free = s.tutorial || s.stepped.has(i);
    if (!free) s.hintLevels += MAX_HINT_LEVEL;
    send(conn.ws, Object.assign({ type: 'dd-explain-result', charged: !free, hintsUsed: s.hintLevels, scorePenalty: free ? 0 : WEIGHTS.hintLevel * MAX_HINT_LEVEL }, explainPayload(s, i)));
    if (!free) updateDailyRecord(s, {});
  }

  function doHint(room, conn, s, msg) {
    const level = msg.level | 0;
    if (level < 1 || level > MAX_HINT_LEVEL) return err(conn, 'Bad hint level');
    if (s.finished) return;
    const sol = s.puzzle.solution, topo = s.puzzle.book.topo;
    const lcp = commonPrefix(s.path.cells, sol);
    const next = sol[Math.min(lcp, sol.length - 1)];
    const ev = s.path.ev;
    s.hintLevels += level;
    const out = { type: 'dd-hint-result', level, hintsUsed: s.hintLevels, scorePenalty: WEIGHTS.hintLevel * level };
    const basic = new Set([1, 2, 14, 15, 16]);
    // candidate cells near the next stretch of the solution, with the interesting rules that decide them
    const near = [];
    for (let k = Math.max(0, lcp - 1); k < Math.min(sol.length, lcp + 12); k++) {
      const c = sol[k];
      near.push(c);
      for (let d = 0; d < 4; d++) { const j = topo.nb4[c * 4 + d]; if (j >= 0 && sol.indexOf(j) < 0) near.push(j); }
    }
    const interesting = (c) => ev.info(c).rulesAffecting.concat(ev.info(c).rulesProtecting).filter(r => !basic.has(r));
    if (level === 1) {
      out.spread = topo.spreadIndexOfIdx(next);
      out.pages = topo.spreadPages(out.spread);
    } else if (level === 2) {
      let pick = near.find(c => interesting(c).length && sol.indexOf(c) < 0) ?? near.find(c => interesting(c).length);
      if (pick === undefined) pick = near.find(c => sol.indexOf(c) < 0 && ev.info(c).rulesAffecting.length) ?? next;
      const rules = interesting(pick);
      out.cell = pick; out.rule = rules.length ? rules[0] : (ev.info(pick).rulesAffecting[0] || 1);
    } else {
      let pick = near.find(c => interesting(c).length && sol.indexOf(c) < 0) ?? near.find(c => sol.indexOf(c) < 0 && ev.state[c] !== DD.ST.SAFE) ?? next;
      const ex = explainPayload(s, pick);
      out.cell = pick; out.state = ex.finalState; out.lines = ex.lines; out.highlight = ex.highlight;
      s.stepped.add(pick);
    }
    send(conn.ws, out);
    updateDailyRecord(s, {});
  }

  // ───────────────────────── completion ─────────────────────────
  function resultFor(s, now) {
    const timeMs = now - s.startedAt;
    return {
      timeMs, deadEnds: s.deadEnds, hints: s.hintLevels,
      score: computeScore({ pages: s.puzzle.book.topo.pages, difficulty: s.puzzle.params.difficulty, timeMs, deadEnds: s.deadEnds, hintLevels: s.hintLevels }),
    };
  }
  function doSubmit(room, conn, s) {
    const dd = ensure(room);
    if (s.finished) return send(conn.ws, { type: 'dd-submit-result', valid: true, complete: true, reason: 'Already solved.' });
    if (s.mode === 'race' && (!dd.race || dd.race.over)) return send(conn.ws, { type: 'dd-submit-result', valid: false, complete: false, reason: 'The race is over.' });
    if (!s.path.complete) return send(conn.ws, { type: 'dd-submit-result', valid: false, complete: false, reason: 'Your path has not reached the exit yet.' });
    // never trust the live session alone: replay the whole path from scratch
    const v = DD.validatePath(s.puzzle.book, { entrance: s.puzzle.entrance, exit: s.puzzle.exit, rules: new Set(s.puzzle.rules) }, s.path.cells);
    if (!v.ok || !v.complete) return send(conn.ws, { type: 'dd-submit-result', valid: false, complete: false, reason: v.reason || 'The path is not valid.' });
    const now = Date.now();
    s.finished = true;
    s.result = resultFor(s, now);
    send(conn.ws, { type: 'dd-submit-result', valid: true, complete: true });
    send(conn.ws, Object.assign({ type: 'dd-solved' }, s.result));
    log('info', 'dd-solved', { roomId: room.id, mode: s.mode, name: conn.name, ms: s.result.timeMs, deadEnds: s.deadEnds, hints: s.hintLevels });
    if (s.mode === 'daily') updateDailyRecord(s, { status: 'completed', timeMs: s.result.timeMs, score: s.result.score, finishedAt: now });
    if (s.mode === 'daily' && env.recordWin) env.recordWin(conn.uid, conn.name);
    if (s.mode === 'race') endRace(room, s.uid, 'solved');
    if (s.mode === 'coop') endCoop(room, 'solved');
  }

  function resultsRace(room) {
    const dd = room.dd, out = [];
    for (const [uid, s] of dd.race.sessions) {
      const r = s.result || resultFor(s, Date.now());
      out.push({ id: s.playerId, name: nameOf(room, uid) || s.name || '?', timeMs: r.timeMs, deadEnds: s.deadEnds, hints: s.hintLevels, score: s.finished ? r.score : 0, solved: s.finished });
    }
    return out;
  }
  function endRace(room, winnerUid, reason) {
    const dd = room.dd;
    if (!dd.race || dd.race.over) return;
    dd.race.over = true;
    const results = resultsRace(room);
    const winner = dd.race.sessions.get(winnerUid);
    broadcast(room, { type: 'dd-game-over', mode: 'race', winnerId: winner ? winner.playerId : null, winnerName: nameOf(room, winnerUid), results, reason });
    if (env.recordWin && winner) env.recordWin(winnerUid, nameOf(room, winnerUid));
    finishShared(room);
  }
  function endCoop(room, reason) {
    const dd = room.dd;
    if (!dd.coop) return;
    const s = dd.coop.session;
    const r = s.result || resultFor(s, Date.now());
    const results = Array.from(room.players.entries()).map(([id, p]) => ({ id, name: p.name, timeMs: r.timeMs, deadEnds: s.deadEnds, hints: s.hintLevels, score: s.finished ? r.score : 0, solved: s.finished }));
    broadcast(room, { type: 'dd-game-over', mode: 'coop', results, reason });
    if (env.recordWin && s.finished) for (const [, p] of room.players) env.recordWin(p.uid, p.name);
    finishShared(room);
  }
  function finishShared(room) {
    const dd = room.dd;
    dd.active = false;
    dd.race = null; dd.coop = null;
    for (const t of dd.grace.values()) clearTimeout(t.timer);
    dd.grace.clear();
    room.status = 'waiting';
    env.broadcastLobby();
  }

  // ───────────────────────── co-op shared data ─────────────────────────
  function doMark(room, conn, s, msg) {
    const co = room.dd && room.dd.coop;
    if (!co || s.mode !== 'coop') return;
    const i = msg.i, mark = msg.mark;
    if (!Number.isInteger(i) || i < 0 || i >= s.puzzle.book.n || ![0, 1, 2].includes(mark)) return;
    const prev = co.marks.get(i);
    const rev = (prev ? prev.rev : 0) + 1;
    co.marks.set(i, { mark, by: conn.id, rev });
    broadcast(room, { type: 'dd-mark-update', i, mark, by: conn.id, rev });
  }
  function doNote(room, conn, s, msg) {
    const co = room.dd && room.dd.coop;
    if (!co || s.mode !== 'coop') return;
    const i = msg.i;
    if (!Number.isInteger(i) || i < 0 || i >= s.puzzle.book.n) return;
    const text = String(msg.text == null ? '' : msg.text).replace(/[\u0000-\u001f]/g, ' ').slice(0, NOTE_MAX);
    const prev = co.notes.get(i);
    const rev = (prev ? prev.rev : 0) + 1;
    co.notes.set(i, { text, by: conn.id, rev });
    broadcast(room, { type: 'dd-note-update', i, text, by: conn.id, rev });
  }

  // ───────────────────────── rematch / abandon ─────────────────────────
  function doRematch(room, conn) {
    const dd = ensure(room);
    if (dd.active || !dd.lastStart) return;
    dd.rematch.add(conn.uid);
    broadcast(room, { type: 'dd-rematch-update', requests: Array.from(room.players.entries()).filter(([, p]) => dd.rematch.has(p.uid)).map(([id]) => id) });
    const all = Array.from(room.players.values()).every(p => dd.rematch.has(p.uid));
    if (!all) return;
    dd.rematchCount++;
    const first = room.players.keys().next().value;
    const hostConn = env.getConn(first);
    if (!hostConn) return;
    const cfg = Object.assign({}, dd.lastStart.config || {}, { seed: undefined });
    broadcast(room, { type: 'dd-rematch-start' });
    dd.rematch.clear();
    startGame(room, hostConn, { mode: dd.lastStart.mode, config: cfg });
  }
  function doAbandon(room, conn, s) {
    const dd = ensure(room);
    if (s.finished) return;
    if (s.mode === 'race' && dd.active) {
      const other = Array.from(dd.race.sessions.keys()).find(u => u !== s.uid);
      endRace(room, other, 'forfeit');
      return;
    }
    if (s.mode === 'coop') return;
    if (s.mode === 'daily') updateDailyRecord(s, { status: 'abandoned' });
    s.finished = true;
    dd.solo.delete(conn.uid);
    send(conn.ws, { type: 'dd-path-state', cells: [], abandoned: true, deadEnds: s.deadEnds, hintsUsed: s.hintLevels, elapsedMs: Date.now() - s.startedAt, activation: { bows: [], molotovs: [], swordKills: [], weapons: [] }, sword: false, mask: false });
  }

  // ───────────────────────── entry points ─────────────────────────
  const COOLDOWN = new WeakMap();
  function rateLimited(conn, type) {
    const now = Date.now();
    let b = COOLDOWN.get(conn);
    if (!b) { b = { t: now, n: 0 }; COOLDOWN.set(conn, b); }
    if (now - b.t > 1000) { b.t = now; b.n = 0; }
    b.n++;
    return b.n > (type === 'dd-cursor' ? 20 : 200);
  }

  function handle(room, conn, msg) {
    if (room.type !== 'dungeon') return;
    const type = msg.type;
    if (rateLimited(conn, type)) return;
    const dd = ensure(room);
    try {
      switch (type) {
        case 'dd-start': return void startGame(room, conn, msg).catch(e => { dd.generating.clear(); log('warn', 'dd-start-error', { err: String(e && e.message || e) }); err(conn, 'Could not start the dungeon.'); });
        case 'dd-daily-board': {
          const date = utcDate(Date.now());
          return void loadDaily(date).then(() => send(conn.ws, boardFor(date, conn.uid)));
        }
        case 'dd-rematch-request': case 'dd-rematch-accept': return doRematch(room, conn);
        case 'dd-page': {
          if (!dd.coop || !Number.isInteger(msg.page)) return;
          return broadcast(room, { type: 'dd-page-update', id: conn.id, page: msg.page }, conn.id);
        }
        case 'dd-cursor': {
          if (!dd.coop || !Number.isInteger(msg.i) || msg.i < 0) return;
          return broadcast(room, { type: 'dd-cursor-update', id: conn.id, name: conn.name, i: msg.i, page: Number.isInteger(msg.page) ? msg.page : null }, conn.id);
        }
        default: break;
      }
      const s = sessionFor(room, conn);
      if (!s) return err(conn, 'No dungeon is running for you — start one first.');
      switch (type) {
        case 'dd-step': return doStep(room, conn, s, msg);
        case 'dd-undo': return doUndo(room, conn, s, msg);
        case 'dd-reset-path': return doReset(room, conn, s);
        case 'dd-submit': return doSubmit(room, conn, s);
        case 'dd-check': return doCheck(room, conn, s);
        case 'dd-hint': return doHint(room, conn, s, msg);
        case 'dd-explain': return doExplain(room, conn, s, msg);
        case 'dd-mark': return doMark(room, conn, s, msg);
        case 'dd-note': return doNote(room, conn, s, msg);
        case 'dd-abandon': return doAbandon(room, conn, s);
        default: break;
      }
    } catch (e) {
      log('warn', 'dd-handler-error', { type, err: String(e && e.stack || e).slice(0, 400) });
      err(conn, 'Something went wrong handling that action.');
    }
  }

  function canJoin(room, conn) {
    const dd = room.dd;
    if (!dd || !dd.active) return true;
    if (dd.mode === 'race' && dd.race) return dd.race.sessions.has(conn.uid);
    if (dd.mode === 'coop' && dd.coop) return dd.coop.members.has(conn.uid);
    return true;
  }

  function onJoin(room, conn) {
    const dd = ensure(room);
    const g = dd.grace.get(conn.uid);
    if (g) { clearTimeout(g.timer); dd.grace.delete(conn.uid); }
    const s = sessionFor(room, conn);
    if (s) {
      if (s.mode !== 'coop') s.playerId = conn.id;
      s.uid = s.mode === 'coop' ? s.uid : conn.uid;
      resume(room, conn, s);
      if (g) broadcast(room, { type: 'dd-player-status', id: conn.id, name: conn.name, connected: true }, conn.id);
    } else {
      send(conn.ws, { type: 'dd-ready', date: utcDate(Date.now()), active: dd.active, mode: dd.mode });
    }
  }

  function onLeave(room, conn) {
    const dd = room.dd;
    if (!dd || !conn.uid) return;
    const s = sessionFor(room, conn);
    if (!s || s.finished) { cleanupCoopPlayer(room, conn); return; }
    if (dd.grace.has(conn.uid)) return;
    broadcast(room, { type: 'dd-player-status', id: conn.id, name: conn.name, connected: false, graceMs: WEIGHTS.graceMs });
    const timer = setTimeout(() => expire(room, conn.uid, conn.id, conn.name), WEIGHTS.graceMs);
    if (timer.unref) timer.unref();
    dd.grace.set(conn.uid, { timer, expires: Date.now() + WEIGHTS.graceMs });
    if (s.mode === 'race') raceProgress(room, s);
  }
  function cleanupCoopPlayer(room, conn) {
    const dd = room.dd;
    if (dd && dd.coop) broadcast(room, { type: 'dd-cursor-update', id: conn.id, name: conn.name, i: -1, page: null });
  }

  function expire(room, uid, playerId, name) {
    const dd = room.dd;
    if (!dd) return;
    dd.grace.delete(uid);
    const stillHere = Array.from(room.players.values()).some(p => p.uid === uid);
    if (stillHere) return;
    if (dd.active && dd.mode === 'race' && dd.race && !dd.race.over && dd.race.sessions.has(uid)) {
      const other = Array.from(dd.race.sessions.keys()).find(u => u !== uid);
      endRace(room, other, 'forfeit');
    } else if (dd.active && dd.mode === 'coop' && dd.coop && dd.coop.members.has(uid)) {
      dd.coop.members.delete(uid);
      broadcast(room, { type: 'dd-player-status', id: playerId, name, connected: false, removed: true });
      if (room.players.size === 0 || dd.coop.members.size === 0) { endCoop(room, 'abandoned'); }
    } else {
      const s = dd.solo.get(uid);
      if (s && !s.finished) { if (s.mode === 'daily') updateDailyRecord(s, { status: 'abandoned' }); s.finished = true; }
      dd.solo.delete(uid);
    }
    if (room.players.size === 0 && !dd.keepAlive()) env.deleteRoom(room.id);
  }

  function keepAlive(room) { return !!(room.dd && room.dd.keepAlive()); }
  function isActive(room) { return !!(room.dd && room.dd.active); }
  function dispose(room) {
    if (!room.dd) return;
    for (const g of room.dd.grace.values()) clearTimeout(g.timer);
    room.dd.grace.clear();
  }

  return { handle, onJoin, onLeave, canJoin, keepAlive, isActive, dispose };
}

module.exports = { createHost, sanitizeConfig, utcDate };
