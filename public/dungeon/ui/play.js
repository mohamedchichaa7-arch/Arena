/* Dead End Codex UI — play session controller.
 * Owns the puzzle state of one dungeon (contents, the player's own marks/notes, the server-authoritative path),
 * wires the book view, HUD and inspector together and speaks the dd-* protocol.
 * It never evaluates cells: states come only from the server (explain / hint / step results). */
(function () {
  'use strict';
  const DDUI = window.DDUI = window.DDUI || {};
  const U = DDUI.util, net = DDUI.net, store = DDUI.store, audio = DDUI.audio;
  const $ = U.$;
  const DIRS = { ArrowUp: 0, ArrowRight: 1, ArrowDown: 2, ArrowLeft: 3, w: 0, d: 1, s: 2, a: 3, W: 0, D: 1, S: 2, A: 3 };
  const DIR_NAME = ['up', 'right', 'down', 'left'];
  const SPECIAL_TEXT = {
    bridge: 'Special move: Bridge hop over a deadly cell.', tunnel: 'Special move: Tunnel jump to the other face of the leaf.',
    'mask-enter': 'Special move: you slip into a creature chain wearing the Mask.', 'mask-chain': 'Special move: Mask — moving through the creature chain.',
    'mask-exit': 'Special move: you leave the creature chain.', dragon: 'Special move: the Sword clears the Dragon.',
  };

  let S = null, bv = null, hud = null, ins = null;
  let clock = null, saveTimer = null, busyTimer = null, cursorSend = null;
  let keysBound = false, listenersBound = false;

  // ── Helpers ───────────────────────────────────────────────────
  const topo = () => S.book.topo;
  const head = () => S.path[S.path.length - 1];
  const lockedNow = () => !!(S.penaltyUntil && S.penaltyUntil > Date.now() + S.clockOffset);
  const where = i => DDUI.cellView.coords(S.book, i);
  const nameOf = i => DDUI.cellView.contentName(S.book, i);
  function modalOpen() {
    return Array.from(document.querySelectorAll('.modal-overlay')).some(m => m.style.display !== 'none' && getComputedStyle(m).display !== 'none');
  }
  function playerColor(id) {
    const ids = Array.from(S.players.keys()), k = Math.max(0, ids.indexOf(id));
    return DDUI.PEER_COLORS[k % DDUI.PEER_COLORS.length];
  }
  function peersAt(i) {
    if (!S.shared || !S.peers.size) return null;
    let out = null;
    for (const [id, p] of S.peers) {
      if (id === S.me || p.i !== i) continue;
      (out || (out = [])).push({ color: playerColor(id), initial: (p.name || '?').charAt(0).toUpperCase() });
    }
    return out;
  }
  function cellState(i) {
    const pos = S.pathPos.has(i) ? S.pathPos.get(i) : -1;
    return {
      mark: S.marks.get(i) | 0, note: S.notes.has(i),
      pos, prev: pos > 0 ? S.path[pos - 1] : -1, next: pos >= 0 && pos < S.path.length - 1 ? S.path[pos + 1] : -1, head: pos === S.path.length - 1,
      hint: S.hintReveals.get(i) || null, peers: peersAt(i), showPos: store.settings().pathNumbers !== false,
    };
  }
  function tunnelPartner(i) {
    if (S.book.types[i] !== DD.registry.TYPE.tunnel) return null;
    if (!S.tunnels) S.tunnels = S.book.tunnelLinks().links;
    return S.tunnels.has(i) ? S.tunnels.get(i) : null;
  }
  function settingsForBook() { const s = store.settings(); return { layout: s.layout, rowNums: s.rowNums, tooltips: s.tooltips }; }

  // ── Loading a puzzle ──────────────────────────────────────────
  function load(p) {
    const same = S && S.id === p.id && S.p.startedAt === p.startedAt && !S.over;
    if (same) { resume(p); return; }
    teardown();
    const size = p.size;
    const book = DD.Book.decode({ pages: size.pages, rows: size.rows, cols: size.cols || 8, firstPage: size.firstPage || 1, local: p.local || {} }, p.cells);
    const now = Date.now();
    S = {
      p, id: p.id, mode: p.mode, book, shared: !!p.shared || p.mode === 'coop',
      entrance: p.entrance, exit: p.exit,
      path: (p.path && p.path.length ? p.path : [p.entrance]).slice(), pathPos: new Map(),
      act: { bows: [], molotovs: [], swordKills: [], weapons: [] }, sword: false, mask: false,
      deadEnds: 0, hintsUsed: 0, penaltyUntil: 0, clockOffset: (p.serverNow || now) - now,
      startedLocal: now - Math.max(0, (p.serverNow || now) - (p.startedAt || now)),
      marks: new Map(), notes: new Map(), revs: new Map(), markUndo: [], markRedo: [], redoPath: [],
      interact: 'mark', tool: 'select', sel: null, hintReveals: new Map(), busy: false, animating: false, queue: [],
      players: net.players, me: p.me || net.myId, peers: new Map(), opp: null, myPage: null,
      over: false, complete: false, solved: null, recorded: false, pending: null, redoAuto: false, tunnels: null, finalMs: null, stepped: new Set(),
    };
    p.rules = p.rules || [];
    for (const c of S.path) S.stepped.add(c);
    store.recordAttempt(p);
    for (const r of p.rules) store.discover(r);
    if (S.shared) {
      for (const [i, m, rev] of p.marks || []) { if (m) S.marks.set(i, m); S.revs.set(i, rev | 0); }
      for (const [i, text, rev] of p.notes || []) { if (text) S.notes.set(i, text); S.revs.set(i, Math.max(S.revs.get(i) | 0, rev | 0)); }
    } else {
      const saved = store.loadMarks(p.id);
      S.marks = saved.marks; S.notes = saved.notes;
    }
    for (const pl of p.players || []) if (!S.players.has(pl.id)) S.players.set(pl.id, { id: pl.id, name: pl.name, connected: true });
    rebuildPathPos();
    S.complete = head() === S.exit && S.path.length > 1;
    buildScreen();
    audio.play('click');
    U.status(p.title + ' · ' + p.mode);
    hud.say(S.shared ? 'Shared dungeon: marks, notes and the path are shared with your team.' : (p.tutorial ? 'Tutorial: explanations are free here.' : 'Find the way from the entrance to the exit. Mark what you deduce — then draw the path.'));
  }

  function resume(p) {
    // reconnect: the server re-sent the puzzle with the authoritative path
    const now = Date.now();
    S.clockOffset = (p.serverNow || now) - now;
    S.startedLocal = now - Math.max(0, (p.serverNow || now) - (p.startedAt || now));
    S.busy = false; S.animating = false; S.queue = [];
    setPath((p.path && p.path.length ? p.path : S.path).slice(), {});
    if (S.shared) mergeRemote(p.marks, p.notes);
    hud.say('Reconnected. Your view and deductions are intact.');
    refreshAll();
  }

  function refreshAll() { if (bv) bv.refresh(); if (ins) ins.refresh(); if (hud) hud.update(); }

  function buildScreen() {
    const host = $('screen-play');
    U.clear(host);
    const hudEl = U.el('div', { id: 'ddHud' });
    const toolEl = U.el('div', { id: 'ddTool' });
    const bookHost = U.el('div', { id: 'ddBook' });
    const insHost = U.el('aside', { id: 'ddInspector', 'aria-label': 'Cell inspector' });
    host.append(hudEl, toolEl, U.el('div', { class: 'dd-play-main' }, U.el('div', { class: 'dd-bookcol' }, bookHost), insHost));
    hud = DDUI.createHud(hudEl, toolEl, hudApi);
    bv = DDUI.createBookView(bookHost, {
      book: S.book, title: S.p.title, entrance: S.entrance, exit: S.exit,
      cellState, settings: settingsForBook,
      onCellClick, onCellContext: onCellContext, onHover: onHover, onGoTo: i => select(i, {}), onTurn,
    });
    ins = DDUI.createInspector(insHost, inspectorApi);
    bv.showCell(head(), { noScroll: false });
    select(head(), {});
    clearInterval(clock);
    clock = setInterval(() => { if (S) hud.update(); }, 400);
    bindKeys();
    hud.update();
  }

  function teardown() {
    clearInterval(clock); clearTimeout(saveTimer); clearTimeout(busyTimer);
    if (bv) { try { bv.destroy(); } catch (e) { /* ignore */ } }
    bv = null; hud = null; ins = null; S = null;
  }

  // ── Marks & notes ─────────────────────────────────────────────
  function persistMarks() {
    if (S.shared) return;
    clearTimeout(saveTimer);
    const id = S.id, marks = S.marks, notes = S.notes;
    saveTimer = setTimeout(() => store.saveMarks(id, marks, notes), 350);
  }
  function applyMark(i, mark, o) {
    o = o || {};
    const old = S.marks.get(i) | 0;
    if (old === mark) return false;
    if (mark) S.marks.set(i, mark); else S.marks.delete(i);
    if (o.record !== false) { S.markUndo.push({ i, kind: 'mark', from: old, to: mark }); if (S.markUndo.length > 300) S.markUndo.shift(); S.markRedo.length = 0; }
    bv.refreshCells([i]); persistMarks();
    if (S.shared && o.send !== false) net.send({ type: 'dd-mark', i, mark });
    return true;
  }
  function applyNote(i, text, o) {
    o = o || {};
    text = String(text || '').trim().slice(0, 120);
    const old = S.notes.get(i) || '';
    if (old === text) return false;
    if (text) S.notes.set(i, text); else S.notes.delete(i);
    if (o.record !== false) { S.markUndo.push({ i, kind: 'note', from: old, to: text }); S.markRedo.length = 0; }
    bv.refreshCells([i]); persistMarks();
    if (S.shared && o.send !== false) net.send({ type: 'dd-note', i, text });
    return true;
  }
  function setMark(i, m) {
    if (applyMark(i, m)) { audio.play(m === 1 ? 'markDeadly' : m === 2 ? 'markSafe' : 'erase'); ins.refresh(); hud.update(); U.live(nameOf(i) + ' marked ' + DDUI.cellView.MARK_NAME[m]); }
  }
  const toggleMark = (i, m) => setMark(i, (S.marks.get(i) | 0) === m ? 0 : m);
  function undoMark() {
    const e = S.markUndo.pop(); if (!e) return;
    const ops = e.batch || [e];
    for (const o of ops.slice().reverse()) o.kind === 'note' ? applyNote(o.i, o.from, { record: false }) : applyMark(o.i, o.from, { record: false });
    S.markRedo.push(e); audio.play('erase'); ins.refresh(); hud.update();
  }
  function redoMark() {
    const e = S.markRedo.pop(); if (!e) return;
    const ops = e.batch || [e];
    for (const o of ops) o.kind === 'note' ? applyNote(o.i, o.to, { record: false }) : applyMark(o.i, o.to, { record: false });
    S.markUndo.push(e); audio.play('markSafe'); ins.refresh(); hud.update();
  }
  async function clearAllMarks() {
    if (!S.marks.size && !S.notes.size) return;
    if (!(await U.confirmDialog('Clear all marks?', 'This removes every ✗ / ✓ mark and note you made in this dungeon' + (S.shared ? ' for the whole team' : '') + '. You can undo it right after.', 'Clear everything'))) return;
    const batch = [];
    for (const [i, m] of Array.from(S.marks)) batch.push({ i, kind: 'mark', from: m, to: 0 });
    for (const [i, t] of Array.from(S.notes)) batch.push({ i, kind: 'note', from: t, to: '' });
    for (const o of batch) o.kind === 'note' ? applyNote(o.i, '', { record: false }) : applyMark(o.i, 0, { record: false });
    S.markUndo.push({ batch }); S.markRedo.length = 0;
    ins.refresh(); hud.update(); audio.play('erase');
  }

  // ── Selection & cell events ───────────────────────────────────
  function select(i, o) {
    o = o || {};
    S.sel = i;
    if (bv) bv.setSelected(i, { focus: !!o.focus });
    if (ins) ins.showCell(i);
    if (S.explain && S.explain.i !== i) { S.explain = null; bv.setHighlights(null); ins.clearExplain(); }
    sendCursor(i);
  }
  function onHover(i) { if (i != null) sendCursor(i); }
  function onCellClick(i, e) {
    if (S.over && S.interact !== 'mark') { select(i, {}); return; }
    audio.play('select');
    select(i, {});
    if (S.interact === 'path') {
      if (e && (e.shiftKey || e.altKey)) return;
      pathClick(i);
      return;
    }
    if (e && e.shiftKey) { toggleMark(i, 2); return; }
    if (S.tool === 'deadly') toggleMark(i, 1);
    else if (S.tool === 'safe') toggleMark(i, 2);
    else if (S.tool === 'erase') setMark(i, 0);
  }
  function onCellContext(i) {
    select(i, {});
    if (S.interact === 'mark') toggleMark(i, 1);
  }
  function onTurn(info) {
    if (!S) return;
    S.myPage = info.pages[0];
    if (S.shared) net.send({ type: 'dd-page', page: info.pages[0] });
    if (hud) hud.update();
  }
  function sendCursor(i) {
    if (!S || !S.shared) return;
    if (!cursorSend) cursorSend = U.throttle(idx => { if (S && S.shared) net.send({ type: 'dd-cursor', i: idx, page: S.book.topo.pageOfIdx(idx) }); }, 200);
    cursorSend(i);
  }

  // ── Path drawing ──────────────────────────────────────────────
  function rebuildPathPos() { S.pathPos = new Map(); S.path.forEach((c, k) => S.pathPos.set(c, k)); }
  function setPath(cells, o) {
    o = o || {};
    const old = S.path;
    S.path = cells.slice();
    rebuildPathPos();
    S.complete = o.complete != null ? !!o.complete : (head() === S.exit && S.path.length > 1);
    if (bv) {
      bv.refreshCells(new Set(old.concat(S.path)));
      if (o.follow !== false) {
        const h = head();
        if (!bv.isVisible(h)) bv.showCell(h, {});
        else { const el = bv.cellEl(h); if (el && !o.silent) scrollIntoViewport(el); }
      }
      if (o.fresh) { const el = bv.cellEl(head()); if (el) { el.classList.add('path-new'); setTimeout(() => el.classList.remove('path-new'), 400); } }
    }
    if (hud) hud.update();
  }
  function scrollIntoViewport(el) {
    const vp = bv.viewport, r = el.getBoundingClientRect(), v = vp.getBoundingClientRect();
    if (r.top < v.top + 8 || r.bottom > v.bottom - 8 || r.left < v.left + 8 || r.right > v.right - 8) el.scrollIntoView({ block: 'center', inline: 'center', behavior: U.reducedMotion() ? 'auto' : 'smooth' });
  }
  function canAttempt(h, i) {
    const t = topo();
    for (let d = 0; d < 4; d++) {
      if (t.nbr(h, d) === i) return true;
      if (S.book.types[h] === DD.registry.TYPE.bridge && t.walk(h, d, 2) === i) return true;
    }
    return tunnelPartner(h) === i;
  }
  function pathClick(i) {
    if (S.busy || S.animating || S.over) return;
    if (lockedNow()) { hud.say('You are locked out — wait for the countdown.', 'dead'); audio.play('blocked'); return; }
    const pos = S.pathPos.get(i);
    if (pos != null) { if (pos < S.path.length - 1) rewindTo(pos); return; }
    if (!canAttempt(head(), i)) { hud.say('That cell is not next to the end of your path.'); bv.flashCell(i, 'bad'); audio.play('blocked'); return; }
    sendStep(i);
  }
  function sendStep(i, o) {
    o = o || {};
    if (!o.redo) { S.redoPath = []; S.redoAuto = false; }
    S.pending = { to: i, prev: S.path.slice() };
    setBusy(true);
    if (!net.send({ type: 'dd-step', to: i })) { setBusy(false); hud.say('Not connected — reconnecting…', 'dead'); }
  }
  function setBusy(v) {
    S.busy = v; clearTimeout(busyTimer);
    if (v) busyTimer = setTimeout(() => { if (S) { S.busy = false; hud.update(); } }, 2500);
    if (hud) hud.update();
  }
  function rewindTo(pos) {
    const n = S.path.length - 1 - pos;
    undoStep(n);
    U.toast('Rewound ' + n + ' step' + (n === 1 ? '' : 's') + ' — Redo brings them back.', null, 2200);
  }
  function undoStep(n) {
    n = n || 1;
    if (S.busy || S.animating || S.path.length <= 1 || S.over) return;
    n = Math.min(n, S.path.length - 1);
    const popped = S.path.slice(-n);
    for (let k = popped.length - 1; k >= 0; k--) S.redoPath.push(popped[k]);   // newest first, so the oldest step ends on top of the stack
    net.send({ type: 'dd-undo', n });
    audio.play('retract');
  }
  function redoStep(all) {
    if (S.busy || S.animating || !S.redoPath.length || S.over) return;
    S.redoAuto = !!all;
    sendStep(S.redoPath.pop(), { redo: true });
  }
  async function resetPath() {
    if (S.busy || S.animating || S.path.length <= 1 || S.over) return;
    if (S.path.length > 10 && !(await U.confirmDialog('Reset the path?', 'The path returns to the entrance. Your marks and notes stay. You can redo the steps afterwards.', 'Reset path'))) return;
    S.redoPath = S.path.slice(1).reverse();
    net.send({ type: 'dd-reset-path' });
    audio.play('retract');
  }
  async function check() {
    if (S.mode === 'race') { hud.say('The compass is disabled in races.'); return; }
    if (S.mode === 'daily' && !(await U.confirmDialog('Use the compass?', 'In the Daily dungeon the compass counts as a hint level and lowers your score.', 'Use compass'))) return;
    net.send({ type: 'dd-check' });
  }
  function submit() {
    if (S.over) return;
    if (!S.complete) { hud.say('The path has not reached the exit yet.'); return; }
    net.send({ type: 'dd-submit' });
  }
  function stepDirection(dir, hop) {
    if (S.interact !== 'path' || S.busy || S.animating || S.over) return;
    const t = topo(), h = head();
    let to = hop ? t.walk(h, dir, 2) : t.nbr(h, dir);
    if (to < 0) { hud.say('The book ends there — a real boundary.'); audio.play('blocked'); return; }
    select(to, {});
    if (S.path.length > 1 && to === S.path[S.path.length - 2]) { undoStep(1); return; }
    pathClick(to);
  }
  function stepTunnel() {
    if (S.interact !== 'path' || S.busy || S.over) return;
    const p = tunnelPartner(head());
    if (p == null) { hud.say('The end of your path is not on a Tunnel.'); return; }
    pathClick(p);
  }

  function applyActivation(m) {
    if (!m.activation && m.sword == null && m.mask == null) return;
    const a = m.activation || S.act;
    const before = { b: S.act.bows.length, m: S.act.molotovs.length, w: (S.act.weapons || []).length, s: S.sword, k: S.mask };
    S.act = { bows: a.bows || [], molotovs: a.molotovs || [], swordKills: a.swordKills || [], weapons: a.weapons || [] };
    if (m.sword != null) S.sword = !!m.sword;
    if (m.mask != null) S.mask = !!m.mask;
    const news = [];
    if (S.act.bows.length > before.b) news.push('🏹 Bow reached — it fires along its row and column.');
    if (S.act.molotovs.length > before.m) news.push('🔥 Molotov reached — it flares up.');
    if (S.sword && !before.s) news.push('⚔ You carry the Sword.');
    if (!S.sword && before.s) news.push('The Sword is gone — you left its three pages.');
    if (S.mask && !before.k) news.push('🎭 The Mask carries you into a creature chain.');
    if (S.act.weapons.length > before.w) news.push('You picked up a boss weapon.');
    if (news.length) { audio.play('activate'); U.toast(news.join(' '), 'good', 3600); if (bv) bv.flashCell(head(), 'gotcha', 800); }
  }

  function onStepResult(m) {
    if (S.animating) { S.queue.push(['dd-step-result', m]); return; }
    setBusy(false);
    if (m.deadEnds != null) S.deadEnds = m.deadEnds;
    if (m.hintsUsed != null) S.hintsUsed = m.hintsUsed;
    if (m.penaltyUntil != null) S.penaltyUntil = m.penaltyUntil;
    const pend = S.pending; S.pending = null;
    if (m.locked) {
      if (m.remainingMs != null && !m.penaltyUntil) S.penaltyUntil = Date.now() + S.clockOffset + m.remainingMs;
      hud.say('Locked out: ' + Math.ceil((m.remainingMs || 0) / 1000) + ' s until you may move again.', 'dead'); audio.play('blocked'); S.redoAuto = false; hud.update(); return;
    }
    if (m.blocked) {
      if (pend) bv.flashCell(pend.to, 'bad');
      hud.say(m.reason || 'That move is not allowed.', 'dead'); audio.play('blocked'); S.redoAuto = false;
      if (m.cells) setPath(m.cells, { follow: false });
      return;
    }
    if (m.deadEnd) { handleDeadEnd(m, pend); return; }
    if (m.ok === false) { hud.say(m.reason || 'The step was refused.', 'dead'); S.redoAuto = false; return; }
    applyActivation(m);
    if (m.cells) { for (const c of m.cells) S.stepped.add(c); setPath(m.cells, { fresh: true, complete: m.complete }); }
    audio.play(m.move && m.move.type !== 'step' ? 'special' : 'step');
    if (m.move && SPECIAL_TEXT[m.move.type]) hud.say(SPECIAL_TEXT[m.move.type] + (m.move.over != null ? ' (over ' + nameOf(m.move.over) + ')' : ''), 'special');
    else hud.say(m.complete ? 'You stand at the exit — press Submit to finish!' : m.stuck ? 'No legal move from here. Undo a step or reset the path.' : '', m.stuck ? 'dead' : null);
    if (m.complete) { audio.play('activate'); U.toast('Exit reached — submit your path!', 'good'); }
    if (S.redoAuto && S.redoPath.length && !m.complete) setTimeout(() => { if (S && S.redoAuto && !S.busy) redoStep(true); }, 60);
  }

  function handleDeadEnd(m, pend) {
    const prev = pend ? pend.prev : S.path.slice();
    const attempted = m.attempted != null ? m.attempted : (pend ? pend.to : null);
    const finalCells = m.cells || prev;
    // "stuck" dead end: the step was legal, the explorer then had nowhere left to go, so the attempted cell was on the path
    const stuck = m.ok === true && m.stuck === true && attempted != null && prev[prev.length - 1] !== attempted;
    const start = stuck ? prev.concat([attempted]) : prev;
    const removed = Math.max(0, start.length - finalCells.length);
    const goBack = m.retract && m.retract.goBack != null ? m.retract.goBack : removed;
    store.bump('deadEnds');
    if (attempted != null && stuck) S.stepped.add(attempted);
    syncActivation(m);
    S.redoAuto = false; S.redoPath = [];
    audio.play('deadEnd');
    const label = attempted != null ? nameOf(attempted) + ' at ' + where(attempted) : null;
    const why = stuck ? (label ? 'Nowhere left to go beyond ' + label + '. ' : 'Nowhere left to go. ') : (label ? label + ' is deadly. ' : 'That cell is deadly. ');
    hud.say('☠ Dead end! ' + why + (goBack ? 'Go back ' + goBack + ' cell' + (goBack === 1 ? '' : 's') + '…' : 'No cells to retract.') + ' Your marks and notes are kept.', 'dead');
    U.live('Dead end. Go back ' + goBack + ' cells.');
    if (attempted != null) { if (!bv.isVisible(attempted)) bv.showCell(attempted, {}); bv.flashCell(attempted, 'dead', 900); }
    if (U.reducedMotion() || removed === 0) { finishDeadEnd(finalCells, goBack); return; }
    S.animating = true; S.busy = true;
    // show the path as the explorer walked it (including the attempted cell when it was legal), then retract newest first
    const visual = start.slice();
    if (stuck) { S.path = visual.slice(); rebuildPathPos(); bv.refreshCells(new Set(visual)); if (!bv.isVisible(attempted)) bv.showCell(attempted, {}); }
    const popOne = () => {
      if (!S || !bv) return;
      if (visual.length > finalCells.length) {
        const gone = visual.pop();
        const el = bv.cellEl(gone); if (el) { el.classList.add('retract'); setTimeout(() => el && el.classList.remove('retract'), 260); }
        S.path = visual.slice(); rebuildPathPos(); bv.refreshCells(new Set(start)); audio.play('retract');
        if (!bv.isVisible(visual[visual.length - 1])) bv.showCell(visual[visual.length - 1], {});
        setTimeout(popOne, 140);
      } else finishDeadEnd(finalCells, goBack);
    };
    setTimeout(popOne, 650);
  }
  function finishDeadEnd(finalCells, goBack) {
    if (!S) return;
    S.animating = false; S.busy = false;
    setPath(finalCells, { complete: false });
    hud.say(goBack ? '☠ Dead end — you went back ' + goBack + ' cell' + (goBack === 1 ? '' : 's') + '. Marks and notes untouched; think again.' : '☠ Dead end — that cell was deadly. Your path stays where it is (it is still on a route to the exit); marks and notes untouched.', 'dead');
    hud.update(); ins.refresh();
    const q = S.queue; S.queue = [];
    for (const [t, msg] of q) dispatch(t, msg);
  }
  /** Adopts the activation flags of a server message without announcing anything. */
  function syncActivation(m) {
    if (m.activation) { const a = m.activation; S.act = { bows: a.bows || [], molotovs: a.molotovs || [], swordKills: a.swordKills || [], weapons: a.weapons || [] }; }
    if (m.sword != null) S.sword = !!m.sword;
    if (m.mask != null) S.mask = !!m.mask;
  }

  function onPathState(m) {
    if (S.animating) { S.queue.push(['dd-path-state', m]); return; }
    setBusy(false);
    if (m.abandoned) { S.over = true; hud.update(); return; }
    if (m.deadEnds != null) S.deadEnds = m.deadEnds;
    if (m.hintsUsed != null) S.hintsUsed = m.hintsUsed;
    if (m.penaltyUntil != null) S.penaltyUntil = m.penaltyUntil;
    if (m.elapsedMs != null) S.startedLocal = Date.now() - m.elapsedMs;
    applyActivation(m);
    if (m.cells && m.cells.length) { for (const c of m.cells) S.stepped.add(c); setPath(m.cells, { complete: m.complete }); }
    if (m.marks || m.notes) mergeRemote(m.marks, m.notes);
    ins.refreshHints(); hud.update();
  }
  function mergeRemote(marks, notes) {
    const changed = [];
    for (const [i, v, rev] of marks || []) {
      if ((rev | 0) >= (S.revs.get(i) | 0)) { S.revs.set(i, rev | 0); if (v) S.marks.set(i, v); else S.marks.delete(i); changed.push(i); }
    }
    for (const [i, t, rev] of notes || []) {
      if ((rev | 0) >= (S.revs.get(i) | 0)) { S.revs.set(i, rev | 0); if (t) S.notes.set(i, t); else S.notes.delete(i); changed.push(i); }
    }
    if (changed.length && bv) bv.refreshCells(changed);
  }

  // ── Explain & hints ───────────────────────────────────────────
  async function requestExplain(i) {
    if (!(S.p.tutorial || S.stepped.has(i))) {
      const ok = await U.confirmDialog('Explain this cell?', 'You have not stepped on this cell. The server charges an explanation like a level-3 hint (it lowers your score).', 'Explain it');
      if (!ok) return;
    }
    net.send({ type: 'dd-explain', i });
  }
  function onExplain(m) {
    S.explain = m;
    if (m.hintsUsed != null) S.hintsUsed = m.hintsUsed; else if (m.charged) S.hintsUsed++;
    if (m.charged) { store.bump('hints'); S.stepped.add(m.i); }
    ins.showExplain(m); ins.refreshHints();
    bv.setHighlights(m.highlight || null);
    const first = ((m.highlight && m.highlight.causes) || []).concat((m.highlight && m.highlight.protectors) || []);
    if (first.length && !first.some(c => bv.isVisible(c))) U.toast('Some causes lie on other spreads — use the chips to jump there.', null, 3200);
    hud.update(); audio.play('hint');
  }
  async function requestHint(level) {
    const ok = await U.confirmDialog('Spend a hint?', 'Hint level ' + level + ' costs score (about −' + DDUI.HINT_COST * level + ') and is recorded in your result. It never reveals the whole solution.', 'Take hint ' + level);
    if (!ok) return;
    net.send({ type: 'dd-hint', level });
  }
  function onHint(m) {
    S.hintsUsed = m.hintsUsed != null ? m.hintsUsed : S.hintsUsed + 1;
    store.bump('hints');
    ins.showHint(m); audio.play('hint');
    if (m.level === 1 && m.spread != null) {
      const pages = (m.pages && m.pages.length ? m.pages : topo().spreadPages(U.clamp(m.spread, topo().firstSpread(), topo().lastSpread())));
      if (pages.length) bv.goToPage(pages[0]);
    }
    if (m.cell != null) {
      bv.showCell(m.cell, { pulse: true });
      if (m.level === 3 && m.state) { S.hintReveals.set(m.cell, m.state); S.stepped.add(m.cell); bv.refreshCells([m.cell]); }
      if (m.highlight) bv.setHighlights(m.highlight);
      select(m.cell, {});
    }
    hud.update();
  }

  // ── Results ───────────────────────────────────────────────────
  function onSolved(m) {
    if (S.recorded) return;
    S.recorded = true; S.over = true; S.finalMs = m.timeMs; S.solved = m;
    const out = store.recordSolved(S.p, { timeMs: m.timeMs, deadEnds: m.deadEnds != null ? m.deadEnds : S.deadEnds, hints: m.hints != null ? m.hints : S.hintsUsed, score: m.score });
    S.mastered = out.newlyMastered;
    if (!S.shared) store.clearMarks(S.id);     // a solved puzzle must not resurrect old deductions when replayed
    audio.play('solve');
    hud.say('🎉 Dungeon solved!', 'special'); hud.update();
    if (S.mode === 'race' || S.mode === 'coop') setTimeout(() => { if (S && !S.resultShown) showResult(null); }, 2500);
    else showResult(null);
  }
  function onGameOver(m) {
    if (!S) return;
    S.over = true;
    const mine = (m.results || []).find(r => r.id === S.me);
    const won = m.winnerId != null && m.winnerId === S.me;
    if (S.mode === 'race') store.recordRaceResult(won);   // the leaderboard win itself is recorded server-side
    if (mine && mine.solved && !S.recorded) {
      S.recorded = true;
      const out = store.recordSolved(S.p, { timeMs: mine.timeMs, deadEnds: mine.deadEnds, hints: mine.hints, score: mine.score });
      S.mastered = out.newlyMastered; S.finalMs = mine.timeMs;
    }
    audio.play(won || (mine && mine.solved) ? 'solve' : 'lose');
    hud.update();
    showResult(m);
  }

  function showResult(over) {
    if (!S || S.resultShown) return;
    S.resultShown = true;
    const s = S, sol = s.solved, mine = over && (over.results || []).find(r => r.id === s.me);
    const won = over ? (over.winnerId != null ? over.winnerId === s.me : !!(mine && mine.solved)) : true;
    const ov = U.el('div', { class: 'modal-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Result' });
    const card = U.el('div', { class: 'modal-card dd-card dd-result' });
    const close = () => { ov.remove(); s.resultShown = false; };
    let headline = won ? '🎉 Dungeon solved!' : '🏁 Dungeon over';
    if (over && s.mode === 'race') headline = won ? '🏆 You won the race!' : (over.reason === 'forfeit' ? 'Race over' : '🏁 Your rival was faster');
    if (over && s.mode === 'coop') headline = mine && mine.solved ? '🤝 You escaped together!' : '🏁 Dungeon over';
    card.appendChild(U.el('h2', { text: headline }));
    if (over && over.reason) card.appendChild(U.el('p', { class: 'dd-hint-text', text: over.reason === 'forfeit' ? 'The other explorer left the dungeon.' : 'Reason: ' + over.reason }));
    const t = sol || mine || {};
    card.appendChild(U.el('div', { class: 'dd-result-stats' },
      U.el('div', null, U.el('b', { text: U.fmtTime(t.timeMs != null ? t.timeMs : s.finalMs) }), 'time'),
      U.el('div', null, U.el('b', { text: String(t.deadEnds != null ? t.deadEnds : s.deadEnds) }), 'dead ends'),
      U.el('div', null, U.el('b', { text: String(t.hints != null ? t.hints : s.hintsUsed) }), 'hints'),
      U.el('div', null, U.el('b', { text: t.score != null ? String(t.score) : '–' }), 'score' + (sol && sol.rank != null ? ' · rank #' + sol.rank : ''))));
    if (s.mastered && s.mastered.length) card.appendChild(U.el('p', { class: 'dd-tag ok', text: '★ Rule mastered: ' + s.mastered.map(r => 'Rule ' + r).join(', ') }));
    if (over && over.results && over.results.length) {
      const list = U.el('div', { class: 'dd-result-list' });
      for (const r of over.results) list.appendChild(U.el('div', null, U.el('span', { text: (r.id === over.winnerId ? '👑 ' : '') + r.name + (r.id === s.me ? ' (you)' : '') }), U.el('span', { text: r.solved ? U.fmtTime(r.timeMs) + ' · ' + r.score + ' pts' : 'did not finish' })));
      card.appendChild(list);
    }
    const actions = U.el('div', { class: 'dd-row-end' });
    if (s.mode === 'campaign') {
      const total = (DDUI.modes && DDUI.modes.levels().length) || 25, lv = s.p.level || 0;
      if (lv && lv < total) actions.appendChild(U.el('button', { class: 'btn btn-primary btn-sm', type: 'button', text: 'Next level →', on: { click: () => { close(); DDUI.modes.startCampaign(lv + 1); } } }));
      actions.appendChild(U.el('button', { class: 'btn btn-accent btn-sm', type: 'button', text: 'Level select', on: { click: () => { close(); DDUI.go('campaign'); } } }));
    } else if (s.mode === 'free') {
      actions.appendChild(U.el('button', { class: 'btn btn-primary btn-sm', type: 'button', text: 'Another dungeon', on: { click: () => { close(); DDUI.go('free'); } } }));
    } else if (s.mode === 'daily') {
      actions.appendChild(U.el('button', { class: 'btn btn-primary btn-sm', type: 'button', text: 'Leaderboard', on: { click: () => { close(); DDUI.go('daily'); net.send({ type: 'dd-daily-board' }); } } }));
    } else if (s.mode === 'race' || s.mode === 'coop') {
      actions.appendChild(U.el('button', { class: 'btn btn-primary btn-sm', type: 'button', id: 'btnRematch', text: 'Rematch', on: { click: e => { net.send({ type: 'dd-rematch-request' }); e.target.disabled = true; e.target.textContent = 'Waiting for the others…'; } } }));
    }
    actions.appendChild(U.el('button', { class: 'btn btn-back btn-sm', type: 'button', text: 'Review the book', on: { click: close } }));
    actions.appendChild(U.el('button', { class: 'btn btn-back btn-sm', type: 'button', text: 'Main menu', on: { click: () => { close(); DDUI.go('menu'); } } }));
    card.appendChild(actions);
    ov.appendChild(card);
    document.body.appendChild(ov);
    if (!U.reducedMotion() && won) confetti();
    const first = ov.querySelector('button'); if (first) first.focus();
  }

  function confetti() {
    const cv = U.el('canvas', { class: 'dd-confetti', 'aria-hidden': 'true' });
    document.body.appendChild(cv);
    const ctx = cv.getContext('2d');
    const W = cv.width = window.innerWidth, H = cv.height = window.innerHeight;
    const cols = ['#f3d38a', '#a78bfa', '#06b6d4', '#ef4444', '#34d399', '#fff'];
    const parts = Array.from({ length: 140 }, () => ({ x: Math.random() * W, y: -20 - Math.random() * H * .4, vx: (Math.random() - .5) * 3, vy: 2 + Math.random() * 4, r: 3 + Math.random() * 5, c: cols[Math.floor(Math.random() * cols.length)], a: Math.random() * 6, va: (Math.random() - .5) * .3, ink: Math.random() < .3 }));
    let t0 = performance.now();
    (function frame(t) {
      ctx.clearRect(0, 0, W, H);
      for (const p of parts) {
        p.x += p.vx; p.y += p.vy; p.vy += .04; p.a += p.va;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.a); ctx.fillStyle = p.c;
        if (p.ink) { ctx.beginPath(); ctx.arc(0, 0, p.r, 0, 6.3); ctx.fill(); } else ctx.fillRect(-p.r, -p.r / 2, p.r * 2, p.r);
        ctx.restore();
      }
      if (t - t0 < 3200) requestAnimationFrame(frame); else cv.remove();
    })(t0);
  }

  // ── Co-op / race messages ─────────────────────────────────────
  function onMarkUpdate(m) {
    const rev = m.rev | 0;
    if (rev < (S.revs.get(m.i) | 0)) return;
    S.revs.set(m.i, rev);
    if (m.mark) S.marks.set(m.i, m.mark); else S.marks.delete(m.i);
    bv.refreshCells([m.i]);
    if (m.by !== S.me) { bv.flashCell(m.i, 'gotcha', 600); }
    if (S.sel === m.i) ins.refresh();
    hud.update();
  }
  function onNoteUpdate(m) {
    const rev = m.rev | 0;
    if (rev < (S.revs.get(m.i) | 0)) return;
    S.revs.set(m.i, rev);
    if (m.text) S.notes.set(m.i, m.text); else S.notes.delete(m.i);
    bv.refreshCells([m.i]);
    if (S.sel === m.i) ins.refresh();
  }
  function onCursor(m) {
    if (m.id === S.me) return;
    const old = S.peers.get(m.id);
    if (m.i == null || m.i < 0) S.peers.delete(m.id);     // the player left the dungeon view
    else S.peers.set(m.id, { i: m.i, page: m.page, name: m.name || (S.players.get(m.id) || {}).name });
    const upd = []; if (m.i >= 0) upd.push(m.i); if (old && old.i != null && old.i >= 0) upd.push(old.i);
    bv.refreshCells(upd);
  }
  function onPageUpdate(m) {
    const p = S.peers.get(m.id) || { i: null, name: (S.players.get(m.id) || {}).name };
    p.page = m.page; S.peers.set(m.id, p); hud.update();
  }
  function onCoopPath(m) {
    applyActivation(m);
    if (m.deadEnds != null) S.deadEnds = m.deadEnds;
    const who = S.players.get(m.by);
    setPath(m.cells, { follow: false });
    if (m.by && m.by !== S.me) hud.say((who ? who.name : 'A teammate') + ' changed the shared path.', 'special');
  }

  // ── Dispatcher (queued while the dead-end animation runs) ─────
  function dispatch(type, m) {
    if (!S) return;
    switch (type) {
      case 'dd-step-result': onStepResult(m); break;
      case 'dd-path-state': onPathState(m); break;
      default: break;
    }
  }
  function bindNet() {
    if (listenersBound) return;
    listenersBound = true;
    const on = (t, fn) => net.on(t, m => { if (S) fn(m); });
    on('dd-step-result', onStepResult);
    on('dd-path-state', onPathState);
    on('dd-check-result', m => {
      if (m.hintsUsed != null && m.hintsUsed !== S.hintsUsed) { S.hintsUsed = m.hintsUsed; ins.refreshHints(); hud.update(); }
      hud.say(m.stuck ? 'You are stuck — no legal move. Undo steps or reset.' : m.onTrack ? '🧭 The compass glows: your path is still on a route to the exit.' : '🧭 The compass spins — go back ' + m.goBack + ' cell' + (m.goBack === 1 ? '' : 's') + ' to return to a route to the exit.', m.onTrack ? null : 'dead'); audio.play(m.onTrack ? 'activate' : 'blocked');
    });
    on('dd-hint-result', onHint);
    on('dd-explain-result', onExplain);
    on('dd-solved', onSolved);
    on('dd-submit-result', m => { if (!m.valid) { hud.say(m.reason || 'That path is not a valid solution.', 'dead'); audio.play('error'); } });
    on('dd-opponent-progress', m => { if (m.id !== S.me) { S.opp = Object.assign({}, S.opp, { id: m.id, percent: m.percent, deadEnds: m.deadEnds, connected: m.connected, name: (S.players.get(m.id) || {}).name }); hud.update(); } });
    on('dd-coop-path', onCoopPath);
    on('dd-mark-update', onMarkUpdate);
    on('dd-note-update', onNoteUpdate);
    on('dd-cursor-update', onCursor);
    on('dd-page-update', onPageUpdate);
    on('dd-game-over', onGameOver);
    on('dd-rematch-update', m => { const b = $('btnRematch'); if (b && m.requests) { b.title = m.requests.length + ' rematch request(s)'; } U.toast('Rematch requested by ' + (m.requests || []).length + ' player(s).', null, 2000); });
    on('players', () => hud && hud.update());
    net.on('dd-error', m => U.toast(m.msg || 'The dungeon complains.', 'warn'));
  }

  // ── Keyboard ──────────────────────────────────────────────────
  function bindKeys() {
    if (keysBound) return;
    keysBound = true;
    document.addEventListener('keydown', onKey);
  }
  function active() { return S && !$('screen-play').hidden; }
  function moveSel(dir) {
    const from = S.sel != null ? S.sel : head();
    const n = topo().neighbor(topo().cell(from), dir);
    if (!n) { audio.play('blocked'); return; }
    const j = topo().idx(n.cell);
    bv.showCell(j, {});
    select(j, { focus: true });
  }
  function onKey(e) {
    if (!active() || modalOpen() || U.typingTarget(e) || e.metaKey) return;
    const k = e.key;
    const ctrl = e.ctrlKey;
    if (ctrl && (k === 'z' || k === 'Z')) { e.preventDefault(); S.interact === 'path' ? undoStep(1) : undoMark(); return; }
    if (ctrl && (k === 'y' || k === 'Y')) { e.preventDefault(); S.interact === 'path' ? redoStep(e.shiftKey) : redoMark(); return; }
    if (ctrl || e.altKey) return;
    if (k in DIRS) {
      e.preventDefault();
      if (S.interact === 'path') stepDirection(DIRS[k], e.shiftKey); else moveSel(DIRS[k]);
      return;
    }
    switch (k) {
      case 'PageDown': case ']': e.preventDefault(); bv.next(); break;
      case 'PageUp': case '[': e.preventDefault(); bv.prev(); break;
      case 'x': case 'X': if (S.sel != null && S.interact === 'mark') toggleMark(S.sel, 1); break;
      case 'c': case 'C': case 'v': case 'V': if (S.sel != null && S.interact === 'mark') toggleMark(S.sel, 2); break;
      case '0': case 'Delete': if (S.sel != null && S.interact === 'mark') setMark(S.sel, 0); break;
      case 'Backspace': e.preventDefault(); if (S.interact === 'path') undoStep(1); else if (S.sel != null) setMark(S.sel, 0); break;
      case ' ': if (S.sel != null && S.interact === 'mark' && document.activeElement && document.activeElement.classList.contains('dd-cell')) { e.preventDefault(); setMark(S.sel, ((S.marks.get(S.sel) | 0) + 1) % 3); } break;
      case 'n': case 'N': e.preventDefault(); ins.focusNote(); break;
      case 'e': case 'E': if (S.sel != null) requestExplain(S.sel); break;
      case 'p': case 'P': setInteract(S.interact === 'path' ? 'mark' : 'path'); break;
      case 'k': case 'K': check(); break;
      case 't': case 'T': stepTunnel(); break;
      case 'h': case 'H': ins.focusHints(); break;
      case 'r': case 'R': bv.toggleLeaf(); break;
      case 'g': case 'G': e.preventDefault(); { const j = bv.el.querySelector('.dd-jump'); if (j) j.focus(); } break;
      case '+': case '=': bv.zoomBy(1.18); break;
      case '-': case '_': bv.zoomBy(1 / 1.18); break;
      case 'f': case 'F': bv.setZoom(1); break;
      case '?': case 'F1': e.preventDefault(); DDUI.showHelp(); break;
      case 'Enter': if (e.shiftKey) { e.preventDefault(); submit(); } break;
      case 'Escape': if (S.explain) { S.explain = null; bv.setHighlights(null); ins.clearExplain(); } else if (S.sel != null) { S.sel = null; bv.setSelected(null); ins.showCell(null); } break;
      default: break;
    }
  }

  function setInteract(m) {
    S.interact = m;
    hud.say(m === 'path' ? 'Path mode: click an adjacent cell or use arrows / WASD. Shift+arrow hops two cells (Bridge), T jumps through a Tunnel.' : 'Marking mode.');
    hud.update();
    document.body.classList.toggle('dd-path-mode', m === 'path');
  }

  // ── Wiring objects ────────────────────────────────────────────
  const hudApi = {
    state: () => S, now: () => Date.now(),
    setInteract: m => setInteract(m), setTool: t => { S.tool = t; hud.update(); },
    undoMark, redoMark, clearAllMarks, undoStep: () => undoStep(1), redoStep: () => redoStep(false), resetPath, check, submit,
    hint: () => ins.focusHints(), help: () => DDUI.showHelp(), toggleLeaf: () => bv.toggleLeaf(),
    leave: () => leave(),
    followPeer(id) { const p = S.peers.get(id); if (p && p.page) bv.goToPage(p.page); },
  };
  const inspectorApi = {
    get book() { return S.book; },
    tutorial: () => !!S.p.tutorial, inPath: i => S.stepped.has(i), canHint: () => !S.over,
    getMark: i => S.marks.get(i) | 0, getNote: i => S.notes.get(i) || '',
    setMark, setNote: (i, t) => { if (applyNote(i, t)) ins.refresh(); },
    explain: requestExplain, hint: requestHint, hintsUsed: () => S.hintsUsed,
    goTo: i => { bv.showCell(i, { pulse: true }); select(i, {}); },
    goToPage: p => bv.goToPage(p),
    openRule: id => DDUI.go('codex', { rule: id }),
  };

  async function leave() {
    if (!S) { DDUI.go('menu'); return; }
    if (!S.over) {
      const extra = S.mode === 'daily' ? ' Your official Daily attempt stays burned.' : S.mode === 'race' ? ' Leaving a race forfeits it.' : '';
      const ok = await U.confirmDialog('Leave this dungeon?', 'Your marks and notes for this puzzle are kept.' + extra, 'Leave');
      if (!ok) return;
      if (S.mode !== 'coop') net.send({ type: 'dd-abandon' });
      if (S.mode === 'daily') store.markDailyAbandoned();
    }
    teardown();
    DDUI.go('menu');
  }

  function bindOnce() { bindNet(); }
  bindOnce();

  DDUI.play = {
    load, teardown, leave,
    hasActive: () => !!(S && !S.over),
    isOpen: () => !!S,
    applySettings() { if (bv) { bv.setSettings(); bv.refresh(); } },
    onShow() { if (bv) { bv.rebuild(); } },
    view: () => bv,
    session: () => S,
  };
})();
