'use strict';
/**
 * Phasmo room host: lobby configuration, loadouts and shop, the 30 Hz loop, 15 Hz snapshots, reconnects and
 * results. server.js delegates every `ph-*` message here (rooms of type `phasmo`).
 */
const MAPS = require('../../public/phasmo/data/maps');
const DIFF = require('../../public/phasmo/data/difficulty');
const MISC = require('../../public/phasmo/data/misc');
const EQ = require('../../public/phasmo/data/equipment');
const GH = require('../../public/phasmo/data/ghosts');
const { computePayMultiplier } = require('../../public/phasmo/shared/pay');
const { Game, DT } = require('./game');
const { snapshot } = require('./snapshot');
const prof = require('./profile');
const { randomInt } = require('crypto');

const SNAPSHOT_EVERY = 2; // ticks → 15 Hz
const MEMORY = ['off', 'walls', 'full'];

function sanitizeSettings(raw) {
  const base = Object.assign({}, DIFF.BY_ID.amateur.settings);
  const src = raw && typeof raw === 'object' ? raw : {};
  for (const [key, def] of Object.entries(DIFF.CUSTOM_OPTIONS)) {
    const v = src[key];
    if (v === undefined) continue;
    if (key === 'forcedGhost') base.forcedGhost = v === 'random' || GH.BY_ID[v] ? v : 'random';
    else if (def.values.includes(v)) base[key] = v;
  }
  base.cursedChoices = Array.isArray(src.cursedChoices) ? src.cursedChoices.filter(c => Object.hasOwn(MISC.CURSED, c)).slice(0, 7) : [];
  return base;
}

function defaultConfig() {
  return { mapId: 'willow_court', difficultyId: 'amateur', custom: Object.assign({}, DIFF.BY_ID.amateur.settings), weather: 'default', originals: true, mapMemory: 'walls', sandbox: false, sandboxTier: 3, loadoutRule: 'bring' };
}

function settingsFor(config) {
  const mapIsTraining = config.mapId === 'training';
  const id = mapIsTraining ? 'training' : config.difficultyId;
  const settings = id === 'custom' ? Object.assign({}, config.custom) : Object.assign({}, DIFF.BY_ID[id].settings);
  if (config.weather !== 'default') settings.weather = config.weather;
  return { id, settings };
}

function createHost(env) {
  const send = env.send;
  const log = env.log || (() => {});
  const profiles = env.profiles || prof.createProfiles(env);

  function ensure(room) {
    if (!room.ph) room.ph = { config: defaultConfig(), loadouts: new Map(), votes: new Map(), game: null, timer: null, emptyTimer: null, results: null };
    return room.ph;
  }
  const connsOf = room => [...room.players.entries()].map(([id, p]) => ({ id, p }));
  const byUid = (room, uid) => connsOf(room).find(c => c.p.uid === uid);
  const sendUid = (room, uid, msg) => { const c = byUid(room, uid); if (c) send(c.p.ws, msg); };
  const hostUid = room => { const first = room.players.values().next().value; return first ? first.uid : null; };
  const inGame = st => !!st.game && st.game.phase !== 'ended';

  function lobbyMessage(room, uid) {
    const st = ensure(room);
    const { id, settings } = settingsFor(st.config);
    const pay = computePayMultiplier(settings);
    const players = connsOf(room).map(({ p }) => {
      const pr = profiles.peek(p.uid);
      return {
        uid: p.uid, name: p.name, level: pr ? prof.levelFor(pr.xp).level : 0, color: pr && pr.color,
        loadout: st.loadouts.get(p.uid) || null, vote: st.votes.get(p.uid) || null,
      };
    });
    const mine = profiles.peek(uid);
    // Only the host (who chose it) may see a forced ghost type before the results.
    const isHost = hostUid(room) === uid;
    const redact = s => (!isHost && s.forcedGhost && s.forcedGhost !== 'random' ? Object.assign({}, s, { forcedGhost: 'hidden' }) : s);
    return {
      type: 'ph-lobby', me: uid, hostUid: hostUid(room), config: Object.assign({}, st.config, { custom: redact(st.config.custom) }), difficultyId: id, settings: redact(settings),
      multiplier: id === 'training' ? 0 : pay.multiplier, breakdown: pay.breakdown, zeroReasons: pay.zeroReasons,
      players, profile: mine ? prof.publicProfile(mine) : null, inGame: inGame(st), results: st.results ? resultsFor(st.results, uid) : null,
    };
  }

  function sendLobby(room) {
    for (const { p } of connsOf(room)) send(p.ws, lobbyMessage(room, p.uid));
  }

  function resultsFor(results, uid) { return Object.assign({ type: 'ph-results' }, results, { you: uid }); }

  function startMessage(game, uid) {
    const settings = Object.assign({}, game.settings, { forcedGhost: undefined, cursedChoices: undefined });
    return {
      type: 'ph-start', you: uid, mapId: game.map.id, section: game.section, weather: game.weather, mapMemory: game.mapMemory,
      training: game.training, difficultyId: game.difficultyId, settings, multiplier: game.training ? 0 : computePayMultiplier(game.settings).multiplier,
      roster: [...game.players.values()].map(p => ({ id: p.id, name: p.name, color: p.color })),
      objectives: game.objectives.map(o => ({ id: o.id, text: MISC.OBJECTIVES[o.id] })),
      originals: game.originals, startedT: game.t,
    };
  }

  function startGame(room, conn) {
    const st = ensure(room);
    const cfg = st.config;
    if (inGame(st)) return;
    const hostProfile = profiles.peek(conn.uid);
    const hostLevel = hostProfile ? prof.levelFor(hostProfile.xp).level : 0;
    let mapId = cfg.mapId;
    if (mapId === 'vote') {
      const tally = {};
      for (const v of st.votes.values()) tally[v] = (tally[v] || 0) + 1;
      const best = Math.max(0, ...Object.values(tally));
      const top = Object.keys(tally).filter(k => tally[k] === best);
      mapId = top.length ? top[randomInt(top.length)] : 'willow_court';
    }
    const spec = MAPS.BY_ID[mapId] || MAPS.BY_ID.willow_court;
    const { id, settings } = settingsFor(Object.assign({}, cfg, { mapId: spec.id }));
    if (!cfg.sandbox) {
      if (spec.level > hostLevel) return send(conn.ws, { type: 'ph-error', msg: `${spec.name} unlocks at level ${spec.level}` });
      const preset = DIFF.BY_ID[id];
      if (preset && preset.unlockLevel > hostLevel) return send(conn.ws, { type: 'ph-error', msg: `${preset.name} unlocks at level ${preset.unlockLevel}` });
    }
    const players = connsOf(room).map(({ p }, i) => {
      const pr = profiles.peek(p.uid) || prof.fresh(p.uid, p.name);
      const chosen = cfg.loadoutRule === 'starter' ? null : st.loadouts.get(p.uid);
      let loadout = chosen ? prof.cleanLoadout(pr, chosen, cfg.sandbox) : prof.starterLoadout();
      if (!Object.keys(loadout).length) loadout = prof.starterLoadout();
      // The tutorial needs every basic tool.
      if (spec.id === 'training') for (const t of EQ.STARTER) loadout[t] = Math.max(1, loadout[t] || 0);
      const tiers = cfg.sandbox ? Object.fromEntries(EQ.LIST.map(e => [e.id, cfg.sandboxTier])) : pr.tiers;
      return { id: p.uid, name: p.name, color: pr.color || MISC.PROGRESSION.colors[i % 4], level: prof.levelFor(pr.xp).level, loadout, tiers };
    });
    st.results = null;
    st.game = new Game({
      seed: randomInt(1, 2 ** 31), mapId: spec.id, settings, difficultyId: id, training: spec.id === 'training',
      originals: cfg.originals, mapMemory: cfg.mapMemory, sandbox: cfg.sandbox, players,
    });
    st.tick = 0;
    st.last = Date.now();
    st.acc = 0;
    room.status = 'playing';
    env.broadcastLobby();
    for (const { p } of connsOf(room)) send(p.ws, startMessage(st.game, p.uid));
    st.timer = setInterval(() => loop(room), 1000 / 30);
    log('info', 'ph-start', { roomId: room.id, map: spec.id, difficulty: id, players: players.length });
  }

  function flush(room) {
    const game = ensure(room).game;
    if (!game) return;
    for (const { to, msg } of game.drain()) {
      if (to === null) env.broadcastRoom(room.id, msg);
      else sendUid(room, to, msg);
    }
  }

  function loop(room) {
    const st = ensure(room);
    const game = st.game;
    if (!game) return stop(st);
    const now = Date.now();
    st.acc += Math.min(0.25, (now - st.last) / 1000);
    st.last = now;
    try {
      while (st.acc >= DT) {
        st.acc -= DT;
        game.step(DT);
        st.tick++;
        flush(room);
        if (st.tick % SNAPSHOT_EVERY === 0) sendSnapshots(room);
        if (game.phase === 'ended') break;
      }
    } catch (e) {
      log('error', 'ph-tick', { roomId: room.id, err: String(e.stack || e).slice(0, 400) });
      return abort(room, 'The contract crashed — sorry!');
    }
    if (game.phase === 'ended') finishGame(room);
  }

  function sendSnapshots(room) {
    const game = room.ph.game;
    for (const { p } of connsOf(room)) {
      const snap = snapshot(game, p.uid);
      if (snap) send(p.ws, snap);
    }
  }

  function stop(st) {
    if (st.timer) clearInterval(st.timer);
    st.timer = null;
  }

  function finishGame(room) {
    const st = ensure(room);
    const game = st.game;
    stop(st);
    flush(room);
    st.results = game.results;
    st.game = null;
    room.status = 'waiting';
    const counts = !game.sandbox;
    for (const uid of Object.keys(game.results.perPlayer)) {
      const pr = profiles.peek(uid);
      if (pr && counts) { prof.applyResults(pr, game.results, uid); profiles.save(pr); }
      if (counts && game.results.correct && !game.training && env.recordWin) env.recordWin(uid, game.results.perPlayer[uid].name);
      // Forget loadouts that may now exceed what the player owns.
      st.loadouts.delete(uid);
    }
    for (const { p } of connsOf(room)) send(p.ws, resultsFor(game.results, p.uid));
    sendLobby(room);
    env.broadcastLobby();
    if (!room.players.size) { clearTimeout(st.emptyTimer); env.deleteRoom(room.id); }
    log('info', 'ph-end', { roomId: room.id, correct: game.results.correct, multiplier: game.results.multiplier });
  }

  function abort(room, reason) {
    const st = ensure(room);
    stop(st);
    st.game = null;
    room.status = 'waiting';
    env.broadcastRoom(room.id, { type: 'ph-error', msg: reason, abort: true });
    sendLobby(room);
    env.broadcastLobby();
  }

  function onJoin(room, conn) {
    const st = ensure(room);
    clearTimeout(st.emptyTimer);
    profiles.load(conn.uid, conn.name).then(() => {
      if (!byUid(room, conn.uid)) return;
      const game = st.game;
      if (inGame(st)) {
        if (game.players.has(conn.uid)) game.setConnected(conn.uid, true);
        else {
          const pr = profiles.peek(conn.uid);
          game.addPlayer({ id: conn.uid, name: conn.name, spectator: true, color: pr && pr.color }, game.players.size);
        }
        const p = game.players.get(conn.uid);
        p.sentWorld = p.sentItems = null;
        sendUid(room, conn.uid, startMessage(game, conn.uid));
      }
      sendLobby(room);
    });
  }

  function onLeave(room, conn) {
    const st = ensure(room);
    const stillHere = connsOf(room).some(c => c.p.uid === conn.uid);
    if (st.game && !stillHere) st.game.setConnected(conn.uid, false);
    if (!room.players.size && inGame(st)) {
      // Keep the contract alive for the reconnection grace period.
      clearTimeout(st.emptyTimer);
      st.emptyTimer = setTimeout(() => {
        if (room.players.size) return;
        stop(st); st.game = null;
        env.deleteRoom(room.id);
      }, (MISC.TUNING.disconnectGrace + 5) * 1000);
      if (st.emptyTimer.unref) st.emptyTimer.unref();
    }
    if (room.players.size) sendLobby(room);
  }

  function isActive(room) { return !!(room.ph && inGame(room.ph)); }

  /** Seats of participants who dropped are reserved for them during the reconnect grace period. */
  function canJoin(room, conn) {
    const st = room.ph;
    if (!st || !inGame(st)) return true;
    const game = st.game;
    const me = game.players.get(conn.uid);
    if (me && !me.spectator) return true;
    const reserved = [...game.players.values()].filter(p => !p.spectator && !p.connected && game.t - p.disconnectedAt <= MISC.TUNING.disconnectGrace).length;
    return room.players.size + reserved < room.maxPlayers;
  }
  function keepAlive(room) { return isActive(room); }
  function dispose(room) {
    if (!room.ph) return;
    stop(room.ph);
    clearTimeout(room.ph.emptyTimer);
    room.ph.game = null;
  }

  function handle(room, conn, msg) {
    const st = ensure(room);
    const uid = conn.uid;
    const isHost = hostUid(room) === uid;
    const game = st.game;
    switch (msg.type) {
      case 'ph-input':
        if (game) game.input(uid, msg.inputs);
        return;
      case 'ph-act':
        if (game) { game.act(uid, msg); flush(room); }
        return;
      case 'ph-watch': {
        const p = game && game.players.get(uid);
        if (p) p.watch = msg.feed ? String(msg.feed).slice(0, 80) : null;
        return;
      }
      case 'ph-hello':
        profiles.load(uid, conn.name).then(() => { if (byUid(room, uid)) send(conn.ws, lobbyMessage(room, uid)); });
        return;
      case 'ph-start':
        if (!isHost) return;
        try { startGame(room, conn); } catch (e) {
          log('error', 'ph-start-failed', { roomId: room.id, err: String(e.stack || e).slice(0, 400) });
          send(conn.ws, { type: 'ph-error', msg: 'Could not start that contract' });
        }
        return;
      case 'ph-abort':
        if (isHost && game) abort(room, 'The host cancelled the contract');
        return;
    }
    if (inGame(st)) return;
    const profile = profiles.peek(uid);
    if (msg.type === 'ph-config' && isHost) {
      const patch = msg.patch && typeof msg.patch === 'object' ? msg.patch : {};
      const c = st.config;
      if (patch.mapId === 'vote' || MAPS.BY_ID[patch.mapId]) c.mapId = patch.mapId;
      if (patch.difficultyId === 'custom' || DIFF.BY_ID[patch.difficultyId]) {
        if (patch.difficultyId === 'custom' && c.difficultyId !== 'custom' && DIFF.BY_ID[c.difficultyId]) c.custom = sanitizeSettings(DIFF.BY_ID[c.difficultyId].settings);
        c.difficultyId = patch.difficultyId;
      }
      if (patch.custom) c.custom = sanitizeSettings(Object.assign({}, c.custom, patch.custom));
      if (patch.weather === 'default' || DIFF.CUSTOM_OPTIONS.weather.values.includes(patch.weather)) c.weather = patch.weather;
      if (typeof patch.originals === 'boolean') c.originals = patch.originals;
      if (MEMORY.includes(patch.mapMemory)) c.mapMemory = patch.mapMemory;
      if (typeof patch.sandbox === 'boolean') c.sandbox = patch.sandbox;
      if ([1, 2, 3].includes(patch.sandboxTier)) c.sandboxTier = patch.sandboxTier;
      if (patch.loadoutRule === 'bring' || patch.loadoutRule === 'starter') c.loadoutRule = patch.loadoutRule;
    } else if (msg.type === 'ph-vote') {
      if (MAPS.BY_ID[msg.mapId]) st.votes.set(uid, msg.mapId);
    } else if (msg.type === 'ph-loadout' && profile) {
      st.loadouts.set(uid, prof.cleanLoadout(profile, msg.items, st.config.sandbox));
    } else if (msg.type === 'ph-shop' && profile) {
      const error = prof.shop(profile, msg.op, msg.item, msg.n);
      if (error) return send(conn.ws, { type: 'ph-error', msg: error });
      profiles.save(profile);
    } else if (msg.type === 'ph-color' && profile) {
      if (MISC.PROGRESSION.colors.includes(msg.color)) { profile.color = msg.color; profiles.save(profile); }
    } else if (msg.type === 'ph-preset' && profile) {
      const slot = Number(msg.slot);
      if (![0, 1, 2].includes(slot)) return;
      if (msg.op === 'save') { profile.presets[slot] = sanitizeSettings(st.config.custom); profiles.save(profile); }
      else if (msg.op === 'load' && isHost && profile.presets[slot]) {
        st.config.custom = sanitizeSettings(profile.presets[slot]);
        st.config.difficultyId = 'custom';
      }
    } else return;
    sendLobby(room);
  }

  return { handle, onJoin, onLeave, keepAlive, isActive, canJoin, dispose, ensure, profiles };
}

module.exports = { createHost, sanitizeSettings, settingsFor, defaultConfig };
