/* Entry point: platform room join, message handling, client prediction, input actions and the frame loop. */
(function () {
  'use strict';
  const PH = window.PH;
  const $ = id => document.getElementById(id);
  const STEP = PH.move.STEP;

  const params = new URLSearchParams(location.search);
  const roomId = params.get('room');
  if (!roomId) { location.href = '/'; return; }
  const myName = sessionStorage.getItem('arena-name') || 'Player';
  const password = sessionStorage.getItem('arena-room-password') || undefined;
  sessionStorage.removeItem('arena-room-password');
  $('roomBadge').textContent = 'Room ' + roomId;
  $('btnBack').addEventListener('click', () => { location.href = '/'; });

  let ws = null, S = null, reconnectUntil = 0, joined = false, leaving = false, hosting = false;
  const send = m => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };
  PH.inGame = () => !!S;

  // ───────────────────────── network ─────────────────────────
  async function token() {
    try { if (typeof fbAuth !== 'undefined' && fbAuth.currentUser) return await fbAuth.currentUser.getIdToken(); } catch {}
    return sessionStorage.getItem('arena-token') || '';
  }
  function authReady() {
    return new Promise(resolve => {
      if (typeof fbAuth === 'undefined') return resolve();
      const timer = setTimeout(resolve, 2500);
      const off = fbAuth.onAuthStateChanged(() => { clearTimeout(timer); off && off(); resolve(); });
    });
  }

  function connect() {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);
    ws.onopen = async () => send({ type: 'join-room', roomId, name: myName, password, token: await token() });
    ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch { return; } handle(m); };
    ws.onclose = () => {
      if (leaving) return;
      // Contracts allow a 90 s reconnect; otherwise head back to the lobby.
      if (joined && S) {
        reconnectUntil = reconnectUntil || Date.now() + PH.misc.TUNING.disconnectGrace * 1000;
        if (Date.now() < reconnectUntil) { $('status').textContent = 'Connection lost — reconnecting…'; PH.hud.toast('Connection lost — reconnecting…'); return setTimeout(connect, 2000); }
      }
      $('status').textContent = 'Disconnected. Returning to lobby…';
      setTimeout(() => { location.href = '/'; }, 3000);
    };
  }

  function handle(m) {
    switch (m.type) {
      case 'room-joined': joined = true; reconnectUntil = 0; $('status').textContent = ''; send({ type: 'ph-hello' }); break;
      case 'ph-lobby': onLobby(m); break;
      case 'ph-start': start(m); break;
      case 'ph-snap': if (S) snapshot(m); break;
      case 'ph-ev': if (S) event(m); break;
      case 'ph-results': end(); PH.hud.results(m); break;
      case 'ph-error': PH.hud.toast(m.msg, 'bad'); if (m.abort) end(); break;
      case 'error': leaving = true; ws.close(); alert(m.msg); location.href = '/'; break;
    }
  }

  function onLobby(m) {
    const list = $('playerList');
    list.innerHTML = '';
    $('playerCount').textContent = m.players.length;
    for (const p of m.players) {
      const el = document.createElement('div');
      el.className = 'player-item';
      el.textContent = p.name + (p.uid === m.hostUid ? ' 👑' : '') + (p.uid === m.me ? ' (you)' : '');
      list.appendChild(el);
    }
    PH.lobby.render(m, send);
    hosting = m.me === m.hostUid;
    $('btnAbort').classList.toggle('hidden', !(m.inGame && hosting));
    $('btnAbortGame').classList.toggle('hidden', !hosting);
    if (!m.inGame && S) end();
    lobbyVoice(m);
  }

  let lastCount = 0, greeted = false, lastLobby = null;
  function lobbyVoice(m) {
    lastLobby = m;
    if (S) return;
    if (lastCount && m.players.length > lastCount) PH.audio.play('lobby_found', {});
    else if (lastCount > 1 && m.players.length === 1) PH.audio.play('lobby_alone', {});
    lastCount = m.players.length;
  }
  // Browsers only allow audio after a gesture: greet the hunter and start the lobby theme on the first one.
  addEventListener('pointerdown', () => {
    PH.audio.init();
    if (greeted || S) return;
    greeted = true;
    const contracts = lastLobby && lastLobby.profile ? lastLobby.profile.stats.contracts : 0;
    PH.audio.play(contracts ? 'welcome' : 'intro', {});
    PH.audio.loop('lobby', 0.2);
  });

  // ───────────────────────── game setup ─────────────────────────
  function start(m) {
    PH.render.resetCaches();
    PH.audio.init();
    const map = PH.mapc.compile(PH.maps.BY_ID[m.mapId], { section: m.section });
    const sp = map.spawns[0];
    S = {
      myId: m.you, map, section: m.section, weather: m.weather, mapMemory: m.mapMemory, settings: m.settings, training: m.training, originals: m.originals,
      multiplier: m.multiplier, difficultyId: m.difficultyId,
      rosterIndex: new Map(m.roster.map((p, i) => [p.id, i])), color: (m.roster.find(p => p.id === m.you) || {}).color || '#22d3ee',
      objectiveText: Object.fromEntries(m.objectives.map(o => [o.id, o.text])),
      me: { alive: true, sanity: 100, stamina: 100, inv: [null, null, null], head: null, slot: 0 },
      pred: { x: sp.x, y: sp.y, floor: sp.floor, stamina: 100, exhausted: false, stairLock: false }, smooth: { x: 0, y: 0 },
      cam: { x: sp.x, y: sp.y }, viewFloor: sp.floor, aim: 0, crouch: false, seq: 0, pending: [], acc: 0,
      doors: {}, doorsRev: 0, lights: new Set(), switches: new Set(), fuse: null, lockdown: false, sinks: [], blocked: new Set(),
      items: [], salt: [], bodies: [], cursed: [], bone: null, prints: [], team: new Map(), teamInfo: new Map(),
      ghost: null, dots: null, effects: [], hallucinations: [], flash: 0, fade: 0, shake: 0, thunder: 0, time: 0, serverT: 0,
      phase: 'setup', setupLeft: 0, journalLeft: 0, hunting: false, huntsSeen: 0,
      journal: { evidence: {}, crossed: {}, guess: null, room: null }, media: { photos: [], recordings: [], videos: 0 },
      objectives: m.objectives.map(o => ({ id: o.id, text: o.text, done: false })), truck: null, feed: null, watch: null,
      held: null, highlight: null, placing: null, tutorialStep: 0, turned: 0, saidPhrase: false,
      stepDist: 0, nextHallucination: 8, nextThunder: 10, hudAt: 0,
    };
    PH.hud.close('results');
    PH.hud.closeAll();
    $('lobbyRoot').classList.add('hidden');
    $('gameView').classList.remove('hidden');
    $('chatLog').innerHTML = '';
    PH.hud.bind(S, send);
    resize();
    PH.audio.loop('lobby', 0);
    if (m.startedT < 5) briefing(m);
    if (m.training) PH.hud.toast('Welcome to training. Follow the steps at the top.');
    else if (map.floors.length > 1) PH.hud.toast(`This building has ${map.floors.length} floors. Stairs are marked ▲ ▼ — press E next to them, or walk onto them.`);
  }

  /** Arrival: the truck door, then a radio hint chosen from the contract's difficulty (never from the ghost). */
  function briefing(m) {
    PH.audio.play('truck_exit', {});
    if (m.training) return;
    const level = m.settings.friendlyGhost === 'on' ? 'friendly'
      : ['nightmare', 'insanity', 'apoc1', 'apoc2', 'apoc3'].includes(m.difficultyId) ? 'aggressive'
        : m.difficultyId === 'professional' ? 'wary' : 'none';
    const current = S;
    setTimeout(() => { if (S === current) PH.audio.play('hint_' + level, {}); }, 2500);
  }

  function end() {
    if (!S) return;
    S = null;
    PH.audio.stopAll();
    PH.audio.loop('lobby', 0.2);
    PH.hud.closeAll();
    $('gameView').classList.add('hidden');
    $('lobbyRoot').classList.remove('hidden');
  }

  // ───────────────────────── snapshots & events ─────────────────────────
  function ctxFor(floor) {
    const geo = PH.render.geometry(S, floor);
    return { solid: geo.solid, rects: geo.rects, speedPct: Number(S.settings.playerSpeed), sprinting: S.settings.sprinting };
  }

  function predict(input) {
    const p = S.pred;
    if (!S.me.alive || S.me.hidden) return;
    PH.move.step(p, input, ctxFor(p.floor), STEP);
    if (PH.move.stairs(p, S.map)) S.viewFloor = p.floor;
  }

  function snapshot(m) {
    const wasAlive = S.me.alive;
    S.serverT = m.t; S.phase = m.phase; S.setupLeft = m.setupLeft; S.journalLeft = m.journalLeft; S.hunting = m.hunting;
    if (m.world) {
      const w = m.world;
      S.doors = w.doors; S.doorsRev++;
      S.lights = new Set(w.lights); S.switches = new Set(w.switches); S.fuse = w.fuse; S.lockdown = w.lockdown;
      S.blocked = new Set(w.blocked); S.sinks = w.sinks;
    }
    if (m.items) { S.items = m.items; S.salt = m.salt; S.bodies = m.bodies; S.cursed = m.cursed; S.bone = m.bone; }
    S.prints = m.prints;
    S.me = m.me;
    S.media = m.media; S.journal = m.journal;
    S.objectives = m.objectives.map(o => ({ id: o.id, done: o.done, text: S.objectiveText[o.id] }));
    S.truck = m.truck || null;
    if (m.feed !== undefined) S.feed = m.feed;
    S.dots = m.dots || null;

    // Reconcile prediction: rewind to the server state and replay unacknowledged inputs.
    const before = { x: S.pred.x + S.smooth.x, y: S.pred.y + S.smooth.y, floor: S.pred.floor };
    const me = m.me;
    S.pred = { x: me.x, y: me.y, floor: me.floor, stamina: me.stamina, exhausted: me.exhausted, boost: me.boost, stairLock: me.lock };
    S.pending = S.pending.filter(i => i.seq > m.ack);
    for (const i of S.pending) predict(i);
    if (me.alive) {
      const ex = before.x - S.pred.x, ey = before.y - S.pred.y;
      S.smooth = before.floor === S.pred.floor && Math.hypot(ex, ey) < 1.2 ? { x: ex, y: ey } : { x: 0, y: 0 };
      S.viewFloor = S.pred.floor;
    } else if (wasAlive) S.smooth = { x: 0, y: 0 };

    // Interpolate others.
    const now = performance.now();
    const seen = new Set();
    for (const t of m.team) {
      S.teamInfo.set(t.id, t);
      if (t.x === undefined) continue;
      seen.add(t.id);
      const cur = S.team.get(t.id);
      const from = cur && cur.floor === t.floor ? { x: cur.x, y: cur.y, a: cur.a } : { x: t.x, y: t.y, a: t.a };
      S.team.set(t.id, Object.assign({}, t, { x: from.x, y: from.y, a: from.a, from, to: { x: t.x, y: t.y, a: t.a }, at: now }));
    }
    for (const id of [...S.team.keys()]) if (!seen.has(id)) S.team.delete(id);
    for (const id of [...S.teamInfo.keys()]) if (!m.team.some(t => t.id === id)) S.teamInfo.delete(id);
    if (m.ghost) {
      const g = S.ghost;
      const from = g && g.floor === m.ghost.floor ? { x: g.x, y: g.y } : { x: m.ghost.x, y: m.ghost.y };
      if (m.ghost.breath && Math.random() < 0.12) S.effects.push({ kind: 'breath', floor: m.ghost.floor, x: m.ghost.x + Math.cos(m.ghost.a) * 0.35, y: m.ghost.y + Math.sin(m.ghost.a) * 0.35, life: 1 });
      S.ghost = Object.assign({}, m.ghost, { x: from.x, y: from.y, from, to: { x: m.ghost.x, y: m.ghost.y }, at: now });
    } else S.ghost = null;

    const slotItem = me.slot === 3 ? me.head : me.inv[me.slot];
    S.held = slotItem || null;
    // A held, switched-on video camera shows its own night-vision preview.
    const heldCam = S.held && S.held.type === 'camera' && S.held.on && me.alive ? 'held:' + S.myId : null;
    if (heldCam && S.watch !== heldCam && !PH.hud.isOpen('truck')) { S.watch = heldCam; send({ type: 'ph-watch', feed: heldCam }); }
    else if (!heldCam && String(S.watch).startsWith('held:')) { S.watch = null; S.feed = null; send({ type: 'ph-watch', feed: null }); }
  }

  const listener = () => ({ x: S.cam.x, y: S.cam.y });

  function surface(floor, x, y) {
    const room = S.map.roomAt(floor, x, y);
    if (!room) return 'wood';
    if (room.truck) return 'asphalt';
    if (room.outdoor) return 'gravel';
    return /(bed|living|lounge|parlor|nursery|den|study|master|guest|drawing|hearth|library)/i.test(room.name) ? 'carpet' : 'wood';
  }

  /** Which recording a server sound maps to on this map. */
  function soundFor(m) {
    if (m.kind === 'footstep') {
      const above = m.muffled && S.map.floors[m.floor].level > S.map.floors[S.viewFloor].level;
      return above ? 'step_under' : 'step_' + surface(m.floor, m.x, m.y);
    }
    if (m.kind === 'sing') return m.text === 'Male' ? 'sing_m' : 'sing_f';
    if (m.kind === 'door_close' || m.kind === 'slam') {
      const door = S.map.doors.find(d => d.floor === m.floor && Math.abs(d.x - m.x) < 0.1 && Math.abs(d.y - m.y) < 0.1);
      if (door && door.rooms.some(i => S.map.rooms[i].id.startsWith('cell_'))) return 'cell_door';
    }
    return m.kind;
  }

  function event(m) {
    const l = listener();
    switch (m.ev) {
      case 'sound': {
        const kind = soundFor(m);
        if (m.kind === 'tv_on') S.tv = { floor: m.floor, x: m.x, y: m.y, until: S.time + 30 };
        if (m.kind === 'tv_off') S.tv = null;
        PH.audio.at(kind, m.x, m.y, l, { muffled: m.muffled, amplified: m.amplified, gain: m.kind === 'footstep' ? 0.8 : 1 });
        if (m.kind === 'door_open' && /hollowmere|blackmere|ravenhill/.test(S.map.id) && Math.random() < 0.5) PH.audio.at('squeak', m.x, m.y, l, { muffled: m.muffled });
        if (Math.hypot(m.x - l.x, m.y - l.y) > 0.6) PH.hud.subtitle(m.kind === 'footstep' ? 'footstep' : m.kind, m.x - l.x, m.y - l.y, m.muffled);
        if (m.kind === 'ghost_step' && !m.muffled && Math.hypot(m.x - l.x, m.y - l.y) < 4) S.shake = Math.max(S.shake, 0.2);
        if (m.kind === 'slam' && !m.muffled) S.shake = Math.max(S.shake, 0.35);
        break;
      }
      case 'chat':
        PH.hud.chat(m);
        if (m.channel === 'radio' && m.fromId !== S.myId) { PH.audio.play(m.fromId ? 'radio' : 'phone', { gain: 0.7 }); PH.audio.play('radio_hiss', {}); }
        break;
      case 'spirit': {
        S.spiritText = m.text; S.spiritAt = S.time;
        PH.audio.at('static', m.x, m.y, l, { gain: 0.6 });
        const word = 'word_' + m.text;
        if (PH.audio.hasWord(m.text)) PH.audio.at(word, m.x, m.y, l, { gain: 1.3 });
        else PH.audio.at('breath', m.x, m.y, l, {});
        PH.hud.chat({ from: 'Spirit Box', text: m.text, channel: 'near', color: '#86efac' });
        break;
      }
      case 'flicker': S.effects.push({ kind: 'flicker', floor: m.floor, x: m.x, y: m.y, radius: m.radius, life: 1.6 }); break;
      case 'smoke': S.effects.push({ kind: 'smoke', floor: m.floor, x: m.x, y: m.y, r: m.r, life: 3 }); break;
      case 'flash': if (m.floor === S.viewFloor && Math.hypot(m.x - l.x, m.y - l.y) < 9) S.flash = 0.5; break;
      case 'crucifix': PH.hud.toast('A crucifix flares!'); S.effects.push({ kind: 'smoke', floor: m.floor, x: m.x, y: m.y, r: 1.5, life: 1.5 }); break;
      case 'scare': S.shake = Math.max(S.shake, m.strength / 30); if (!PH.input.prefs.noJumpscare) PH.audio.play('scare', { gain: 0.5 }); break;
      case 'hunt': if (m.on) { S.huntsSeen++; S.shake = 0.3; } else PH.hud.toast('…the air settles.'); break;
      case 'death':
        PH.hud.toast(m.id === S.myId ? 'You died. You can watch, and talk to the other dead.' : `${m.name} is dead`, 'bad');
        if (m.id === S.myId) { S.shake = 1; if (!PH.input.prefs.noJumpscare) PH.audio.play('death_riser', {}); }
        break;
      case 'revive': PH.hud.toast(`${m.name} is back`); break;
      case 'phase':
        if (m.phase === 'investigation') PH.hud.toast('Setup is over. Be careful.');
        if (m.phase === 'journal') { PH.hud.toast(m.reason); PH.hud.openJournal('evidence'); PH.audio.play('truck_leave', {}); }
        break;
      case 'objective': PH.hud.toast(`Objective complete: ${S.objectiveText[m.id] || m.id}`, 'good'); PH.audio.play('notify', {}); break;
      case 'note': PH.hud.toast(m.text); break;
      case 'cursed': PH.hud.toast(m.text, 'cursed'); break;
      case 'mirror': PH.hud.toast(`The mirror shows the ${m.room} (${S.map.floors[m.floor].name})`, 'cursed'); break;
      case 'stairs': S.fade = 0.4; PH.audio.play('stairs', {}); break;
    }
  }

  // ───────────────────────── interaction ─────────────────────────
  function mouseWorld() {
    if (PH.input.pad.active) return { x: S.pred.x + Math.cos(S.aim) * 1.3, y: S.pred.y + Math.sin(S.aim) * 1.3 };
    const [ox, oy] = S.offset || [0, 0];
    return { x: (PH.input.mouse.x - ox) / (S.scale || 40), y: (PH.input.mouse.y - oy) / (S.scale || 40) };
  }

  function candidates() {
    const out = [];
    const f = S.pred.floor, m = S.map, R = PH.misc.TUNING.reach;
    const sight = PH.render.geometry(S, f).sight;
    const add = (kind, id, x, y, label, extra, needSight) => {
      const d = Math.hypot(x - S.pred.x, y - S.pred.y);
      if (d > R + (extra || 0.2)) return;
      if (needSight !== false && !PH.geom.lineClear(sight, S.pred.x, S.pred.y, x, y)) return;
      out.push({ kind, id, x, y, floor: f, label, d });
    };
    for (const d of m.doors) if (d.floor === f) add('door', d.id, d.x, d.y, d.locked || (S.lockdown && d.exterior) ? 'Locked' : S.doors[d.id] ? 'Close door' : 'Open door', 0.3, false);
    for (const s of m.switches) if (s.floor === f) add('switch', s.id, s.x, s.y, S.switches.has(s.id) ? 'Light off' : 'Light on');
    if (S.fuse && S.fuse.floor === f) add('fuse', 'fuse', S.fuse.x, S.fuse.y, S.fuse.state === 'broken' ? 'Fuse box (broken)' : S.fuse.state === 'on' ? 'Cut the power' : 'Restore power');
    for (const it of S.items) {
      if (it.floor !== f || it.type === 'glowstick') continue;
      const name = PH.equipment.BY_ID[it.type]?.name || it.type;
      add('item', it.id, it.x, it.y, it.type === 'firelight' && it.on ? 'Snuff flame' : `Pick up ${name}${it.written ? ` — reads ${it.written}` : ''}`);
    }
    for (const h of m.floors[f].hiding) if (!S.blocked.has(h.id)) add('hide', h.id, h.x, h.y, `Hide in ${h.type}`, 0.3);
    for (const c of S.cursed) if (c.floor === f && !c.broken) add('cursed', c.id, c.x, c.y, PH.misc.CURSED[c.type].name, 0.5);
    for (const s of m.stairs) {
      for (const [a, b] of [[s.a, s.b], [s.b, s.a]]) {
        if (a.floor !== f) continue;
        const up = m.floors[b.floor].level > m.floors[f].level;
        add('stairs', s.id, a.x, a.y, `Go ${up ? 'upstairs' : 'downstairs'} (${m.floors[b.floor].name})`, 0.5);
      }
    }
    const tr = m.truck;
    if (tr.floor === f) add('console', 'console', tr.x + 1.5, tr.y + 0.5, 'Truck console', 0.1);
    return out;
  }

  function updateHighlight() {
    if (!S.me.alive || S.me.hidden) { S.highlight = null; return; }
    const w = mouseWorld();
    let best = null, bs = Infinity;
    for (const c of candidates()) {
      const score = Math.hypot(c.x - w.x, c.y - w.y) + c.d * 0.35;
      if (score < bs) { best = c; bs = score; }
    }
    S.highlight = best;
  }

  function interact() {
    if (S.me.hidden) return send({ type: 'ph-act', act: 'interact', kind: 'unhide' });
    updateHighlight();
    const h = S.highlight;
    if (!h) return;
    if (h.kind === 'console') return PH.hud.openTruck();
    if (h.kind === 'stairs') {
      // Predict the floor change so it feels instant; the server snapshot confirms it.
      if (PH.move.takeStairs(S.pred, S.map, h.id, PH.misc.TUNING.reach + 0.5)) { S.viewFloor = S.pred.floor; S.fade = 0.4; }
    }
    if (h.kind === 'cursed') {
      const c = S.cursed.find(x => x.id === h.id);
      if (c.type === 'ouija' || c.type === 'paw') return PH.hud.cursedMenu(c);
      return send({ type: 'ph-act', act: 'cursed', id: c.id });
    }
    send({ type: 'ph-act', act: 'interact', kind: h.kind, id: h.id });
  }

  function selectSlot(s) {
    S.me.slot = s; S.held = s === 3 ? S.me.head : S.me.inv[s];
    send({ type: 'ph-act', act: 'select', slot: s });
  }

  function placeable() {
    const it = S.held;
    const def = it && PH.equipment.BY_ID[it.type];
    return def && def.placeable && !(it.type === 'dots' && it.tier === 1);
  }

  PH.input.on('press', a => {
    if (!S) return;
    PH.audio.init();
    if (a === 'journal') return PH.hud.isOpen('journal') ? PH.hud.close('journal') : PH.hud.openJournal();
    if (a === 'chat') return openChat();
    if (a === 'map') return PH.hud.isOpen('truck') ? PH.hud.closeAll() : PH.hud.openTruck();
    if (PH.hud.anyOpen()) return;
    if (a === 'wheel') { S.wheelFrom = { x: PH.input.mouse.x, y: PH.input.mouse.y }; return PH.hud.openWheel(); }
    if (!S.me.alive) {
      if (a === 'slot1' || a === 'slot2' || a === 'slot3' || a === 'slot4') S.viewFloor = Math.min(S.map.floors.length - 1, +a.slice(4) - 1);
      return;
    }
    if (a === 'interact') return interact();
    if (a === 'flashlight') return send({ type: 'ph-act', act: 'flashlight' });
    if (a === 'drop') return send({ type: 'ph-act', act: 'drop' });
    if (/^slot[1-4]$/.test(a)) return selectSlot(+a.slice(4) - 1);
    if (a === 'slotNext') return selectSlot((S.me.slot + 1) % 4);
    if (a === 'slotPrev') return selectSlot((S.me.slot + 3) % 4);
    if (a === 'rotate') { if (S.placing) S.placing.rot += Math.PI / 4; return; }
    if (a === 'use') { if (!S.placing) send({ type: 'ph-act', act: 'use' }); return; }
    if (a === 'place' && placeable()) S.placing = { rot: S.aim, x: S.pred.x, y: S.pred.y, ok: true };
  });

  PH.input.on('release', a => {
    if (!S) return;
    if (a === 'wheel' && PH.hud.isOpen('wheel')) { S.saidPhrase = true; return PH.hud.closeWheel(); }
    if (a === 'place' && S.placing) {
      send({ type: 'ph-act', act: 'place', x: S.placing.x, y: S.placing.y, rot: S.placing.rot });
      S.placing = null;
    }
  });

  PH.input.on('scroll', d => { if (S && S.me.alive && !PH.hud.anyOpen()) selectSlot((S.me.slot + (d > 0 ? 1 : 3)) % 4); else if (S && !S.me.alive) S.viewFloor = Math.max(0, Math.min(S.map.floors.length - 1, S.viewFloor + d)); });
  PH.input.on('escape', () => {
    if (PH.hud.isOpen('wheel')) return PH.hud.close('wheel');
    if (S && S.placing) { S.placing = null; return; }
    PH.hud.closeAll();
  });

  function openChat() {
    const box = $('chatInput');
    box.classList.remove('hidden');
    box.placeholder = S && !S.me.alive ? 'Message the dead…' : 'Say nearby… (/r for radio)';
    box.focus();
  }
  $('chatInput').addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== 'Escape') return;
    e.stopPropagation();
    const box = e.target;
    if (e.key === 'Enter') {
      let text = box.value.trim();
      const radio = /^\/r\s+/i.test(text);
      text = text.replace(/^\/r\s+/i, '');
      if (text) send({ type: 'ph-act', act: 'chat', text, channel: radio ? 'radio' : 'near' });
    }
    box.value = ''; box.blur(); box.classList.add('hidden');
  });

  // ───────────────────────── frame loop ─────────────────────────
  const view = $('view');
  function resize() {
    const r = view.getBoundingClientRect();
    view.width = Math.max(320, Math.round(r.width)); view.height = Math.max(240, Math.round(r.height));
  }
  addEventListener('resize', () => S && resize());

  function fixedStep() {
    const mv = PH.input.movement();
    const blocked = PH.hud.anyOpen() || document.activeElement === $('chatInput');
    const input = { seq: ++S.seq, mx: blocked ? 0 : mv.mx, my: blocked ? 0 : mv.my, aim: Math.round(S.aim * 1000) / 1000, sprint: mv.sprint, crouch: mv.crouch };
    S.crouch = mv.crouch;
    if (S.me.alive) {
      const x = S.pred.x, y = S.pred.y;
      S.pending.push(input);
      if (S.pending.length > 90) S.pending.shift();
      predict(input);
      const moved = Math.hypot(S.pred.x - x, S.pred.y - y);
      S.stepDist += moved;
      if (S.stepDist > (mv.sprint ? 1.0 : 0.75)) {
        S.stepDist = 0;
        if (!mv.crouch) PH.audio.play('step_' + surface(S.pred.floor, S.pred.x, S.pred.y), { gain: mv.sprint ? 0.55 : 0.3 });
      }
    } else {
      S.cam.x += input.mx * 7 * STEP; S.cam.y += input.my * 7 * STEP;
    }
    send({ type: 'ph-input', inputs: [input] });
  }

  function aimUpdate(dt) {
    let target = S.aim;
    if (PH.input.pad.active) { if (PH.input.pad.ax || PH.input.pad.ay) target = Math.atan2(PH.input.pad.ay, PH.input.pad.ax); }
    else if (S.offset) { const w = mouseWorld(); target = Math.atan2(w.y - S.pred.y, w.x - S.pred.x); }
    const diff = PH.geom.wrapAngle(target - S.aim);
    const step = diff * Math.min(1, dt * 22);
    if (!PH.hud.anyOpen() && !PH.hud.isOpen('wheel')) { S.aim = PH.geom.wrapAngle(S.aim + step); S.turned += Math.abs(step); }
  }

  /** Looping beds: room tone or outdoor night, rain, hunt, heartbeat, EMF, Spirit Box, humming lights and fridges. */
  function loops(weather, outdoors) {
    const loop = PH.audio.loop;
    const windy = weather.wind || weather.snow;
    loop('room', outdoors ? 0 : 0.18);
    loop('night', outdoors && !windy ? 0.22 : 0);
    loop('wind', windy ? (outdoors ? 0.35 : 0.08) : 0);
    loop('rain', weather.rain && outdoors ? 0.4 * weather.rain : 0);
    loop('window_rain', weather.rain && !outdoors ? 0.22 * weather.rain : 0);
    loop('hunt', S.hunting ? 0.35 : 0);
    const sanity = S.me.sanity;
    loop('heart', S.me.alive && (sanity < 40 || S.hunting) ? Math.max(S.hunting ? 0.45 : 0, (40 - sanity) / 40 * 0.8) : 0, 1 + Math.max(0, 40 - sanity) / 100);
    const r = S.me.readings || {};
    loop('emf', r.type === 'emf' && r.level > 1 ? 0.12 + r.level * 0.07 : 0, r.type === 'emf' ? 0.75 + r.level * 0.12 : 1);
    const held = S.held;
    loop('spiritbox', S.me.alive && held && held.type === 'spiritbox' && held.on ? 0.12 : 0);
    const near = (list, test) => list.reduce((best, o) => (test(o) ? Math.min(best, Math.hypot(o.x + (o.w || 0) / 2 - S.cam.x, o.y + (o.h || 0) / 2 - S.cam.y)) : best), 99);
    const lamp = near(S.map.lights, l => l.floor === S.viewFloor && S.lights.has(l.room));
    loop('lights', lamp < 6 ? 0.18 * (1 - lamp / 6) : 0);
    const fridge = S.fuse && S.fuse.state === 'on' ? near(S.map.floors[S.viewFloor].furniture, f => f.type === 'fridge') : 99;
    loop('fridge', fridge < 5 ? 0.35 * (1 - fridge / 5) : 0);
    const tv = S.tv && S.tv.floor === S.viewFloor && S.time < S.tv.until ? Math.hypot(S.tv.x - S.cam.x, S.tv.y - S.cam.y) : 99;
    loop('tv', tv < 10 ? 0.3 * (1 - tv / 10) : 0);
  }

  function ambience(dt) {
    const weather = PH.misc.WEATHER[S.weather];
    const room = S.map.roomAt(S.viewFloor, S.cam.x, S.cam.y);
    const outdoors = !!(room && (room.outdoor || room.truck));
    loops(weather, outdoors);
    if (weather.rain === 1 && S.time > S.nextThunder) { S.nextThunder = S.time + 15 + Math.random() * 40; S.thunder = 1; setTimeout(() => PH.audio.play('thunder', { gain: outdoors ? 0.8 : 0.4, lowpass: outdoors ? 0 : 500 }), 600); }
    // Low sanity: hallucinations exist only on this client; the server never counts them.
    if (S.me.alive && S.me.sanity < 25 && S.time > S.nextHallucination) {
      S.nextHallucination = S.time + 6 + Math.random() * 12;
      const a = S.aim + (Math.random() - 0.5) * 1.2, d = 3 + Math.random() * 4;
      const x = S.pred.x + Math.cos(a) * d, y = S.pred.y + Math.sin(a) * d;
      if (Math.random() < 0.55 && !PH.input.prefs.noJumpscare) S.hallucinations.push({ floor: S.viewFloor, x, y, a: a + Math.PI, alpha: 0.6, form: Math.random() < 0.5 ? 'shadow' : 'figure', life: 1.2, fake: true });
      else PH.audio.at(['whisper', 'ghost_step', 'knock', 'breath'][Math.floor(Math.random() * 4)], x, y, listener(), {});
    }
    for (const e of S.effects) e.life -= dt;
    S.effects = S.effects.filter(e => e.life > 0);
    for (const h of S.hallucinations) h.life -= dt;
    S.hallucinations = S.hallucinations.filter(h => h.life > 0);
    S.flash = Math.max(0, S.flash - dt * 2);
    S.fade = Math.max(0, S.fade - dt);
    S.shake = Math.max(0, S.shake - dt);
    S.thunder = Math.max(0, S.thunder - dt * 2.5);
  }

  let lastTime = performance.now();
  function loop(now) {
    requestAnimationFrame(loop);
    const dt = Math.min(0.1, (now - lastTime) / 1000);
    lastTime = now;
    PH.input.pollPad();
    if (!S) return;
    S.time += dt;
    if (PH.hud.isOpen('wheel') && S.wheelFrom) {
      const pad = PH.input.pad;
      PH.hud.aimWheel(pad.active ? pad.ax * 100 : PH.input.mouse.x - view.width / 2, pad.active ? pad.ay * 100 : PH.input.mouse.y - view.height / 2);
    }
    aimUpdate(dt);
    S.acc = Math.min(0.2, S.acc + dt);
    while (S.acc >= STEP) { S.acc -= STEP; fixedStep(); }

    const decay = Math.exp(-dt * 12);
    S.smooth.x *= decay; S.smooth.y *= decay;
    const t = performance.now();
    for (const p of S.team.values()) {
      const k = Math.min(1, (t - p.at) / 70);
      p.x = p.from.x + (p.to.x - p.from.x) * k; p.y = p.from.y + (p.to.y - p.from.y) * k;
      p.a = p.from.a + PH.geom.wrapAngle(p.to.a - p.from.a) * k;
    }
    if (S.ghost) { const g = S.ghost, k = Math.min(1, (t - g.at) / 70); g.x = g.from.x + (g.to.x - g.from.x) * k; g.y = g.from.y + (g.to.y - g.from.y) * k; }
    if (S.me.alive) {
      // Render the smoothed position; prediction itself stays exact.
      const px = S.pred.x, py = S.pred.y;
      S.pred.x += S.smooth.x; S.pred.y += S.smooth.y;
      S.cam.x = S.pred.x; S.cam.y = S.pred.y;
      updateHighlight();
      if (S.placing) {
        const w = mouseWorld();
        const dx = w.x - px, dy = w.y - py, d = Math.hypot(dx, dy);
        const k = d > 1.8 ? 1.8 / d : 1;
        S.placing.x = px + dx * k; S.placing.y = py + dy * k;
        S.placing.ok = PH.geom.lineClear(PH.render.geometry(S, S.pred.floor).solid, px, py, S.placing.x, S.placing.y);
      }
      ambience(dt);
      PH.render.frame(view, S, dt);
      S.pred.x = px; S.pred.y = py;
    } else {
      ambience(dt);
      PH.render.frame(view, S, dt);
    }
    if (t - S.hudAt > 100) { S.hudAt = t; PH.hud.update(); PH.hud.tutorial(); }
  }

  addEventListener('beforeunload', e => { if (S && S.me.alive && S.phase !== 'journal') { e.preventDefault(); e.returnValue = ''; } });
  const abort = () => { if (confirm('Cancel the running contract for everyone?')) send({ type: 'ph-abort' }); };
  $('btnAbort').addEventListener('click', abort);
  $('btnAbortGame').addEventListener('click', abort);

  PH.lobby.bind();
  PH.hud.bindDom();
  PH.input.attachCanvas(view);
  requestAnimationFrame(loop);
  authReady().then(connect);
  window.PHDebug = { state: () => S };
})();
