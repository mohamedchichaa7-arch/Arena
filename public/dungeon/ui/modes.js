/* Dead End Codex UI — game-mode screens: campaign (25 levels), free play, daily dungeon, multiplayer lobby, loading. */
(function () {
  'use strict';
  const DDUI = window.DDUI;
  const U = DDUI.util, store = DDUI.store, net = DDUI.net;
  const el = U.el, $ = U.$;

  // ── Presets (free play / race / co-op) ──────────────────────────
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, k) => a + k);
  const PRESETS = {
    tutorial: { label: 'Tutorial', rules: [1, 2, 14, 15], note: 'Rules 1, 2, 14, 15 — explanations are free.' },
    easy: { label: 'Easy', rules: [1, 2, 3, 14, 15, 16, 20], note: 'Adds Rats, Walls and treasure.' },
    normal: { label: 'Normal', rules: [1, 2, 3, 14, 15, 16, 20].concat(range(4, 9), [17, 18, 19, 21]), note: 'Adds packs, Mimics, Mages, melees, Vampires, Giants, Lava, Tunnels, Numbers, Torches.' },
    hard: { label: 'Hard', rules: range(1, 25).filter(r => ![].includes(r)), note: 'Adds Oracle, Reaper, Titan, Chuck and the path items.' },
    expert: { label: 'Expert', rules: range(1, 25), note: 'All 25 rules, Medusa & Mirror spreads and the Boss page.' },
  };
  PRESETS.hard.rules = PRESETS.normal.rules.concat(range(10, 13), range(22, 25)).sort((a, b) => a - b);
  const SIZES = [2, 4, 8, 16, 24, 90];
  const sameSet = (a, b) => a.length === b.length && a.every(x => b.includes(x));

  // ── Campaign data ───────────────────────────────────────────────
  const NEW_BY_LEVEL = [[1, 2], [14, 15], [16], [3], [17], [19], [18], [20], [4], [21], [5], [6], [7], [8], [9], [10], [11], [22], [25], [24], [12], [13], [23], ['L1'], ['L2']];
  function fallbackLevels() {
    const out = []; let acc = [];
    NEW_BY_LEVEL.forEach((nr, k) => {
      acc = acc.concat(nr);
      const n = k + 1;
      out.push({
        n, id: n, newRules: nr, rules: acc.slice(), tutorial: n <= 3,
        title: nr.map(r => U.ruleTitle(r)).join(' & '),
        intro: 'Learn: ' + nr.map(r => ((window.DD.RULE_BY_ID[r] || {}).summary || '')).join(' '),
        pages: n <= 3 ? 2 : n <= 8 ? 4 : n <= 16 ? 8 : 16, rows: n <= 3 ? 8 : n <= 8 ? 10 : 12,
        difficulty: n <= 3 ? 'tutorial' : n <= 8 ? 'easy' : n <= 16 ? 'normal' : n <= 22 ? 'hard' : 'expert',
      });
    });
    return out;
  }
  let levelCache = null;
  function levels() {
    if (levelCache) return levelCache;
    const c = window.DD && window.DD.campaign && Array.isArray(window.DD.campaign.levels) && window.DD.campaign.levels.length ? window.DD.campaign.levels : null;
    levelCache = c ? c.map((l, k) => ({
      n: k + 1, id: l.id != null ? l.id : k + 1, title: l.title || 'Level ' + (k + 1), intro: l.intro || '', rules: l.rules || [], newRules: l.newRules || [],
      pages: l.pages, rows: l.rows, difficulty: l.difficulty || 'normal', tutorial: !!l.tutorial,
    })) : fallbackLevels();
    return levelCache;
  }

  // ── Sending ─────────────────────────────────────────────────────
  function start(msg, label) {
    if (!net.send(msg)) { U.toast('Not connected to the room yet — try again in a moment.', 'warn'); return false; }
    DDUI.go('loading', { label: label || 'Binding your dungeon…', mode: msg.mode });
    return true;
  }
  function startCampaign(n) { return start({ type: 'dd-start', mode: 'campaign', level: n }, 'Opening level ' + n + '…'); }
  function startFree(cfg) { store.update(d => { d.freeConfig = cfg; }); return start({ type: 'dd-start', mode: 'free', config: cfg }, 'Binding a ' + cfg.pages + '-page dungeon…'); }
  function startDaily() { return start({ type: 'dd-start', mode: 'daily' }, 'Opening the dungeon of the day…'); }

  // ── Loading ─────────────────────────────────────────────────────
  let loadingTimer = null;
  DDUI.screens.loading = {
    show(p) {
      const root = $('screen-loading');
      U.clear(root);
      root.appendChild(el('div', { class: 'dd-loading dd-card' },
        el('h2', { text: p.label || 'Generating your dungeon…' }),
        el('div', { class: 'dd-pages', 'aria-hidden': 'true' }, el('div', { class: 'dd-leafspin' }), el('div', { class: 'dd-leafspin' }), el('div', { class: 'dd-leafspin' })),
        el('p', { class: 'dd-hint-text', role: 'status', text: 'Every dungeon is built to have exactly one way out. Larger books take longer.' }),
        el('button', { class: 'btn btn-back btn-sm', type: 'button', text: 'Back to menu', on: { click: () => DDUI.go('menu') } })));
      clearTimeout(loadingTimer);
      loadingTimer = setTimeout(() => { if (DDUI.currentScreen() === 'loading') U.toast('Still working… large dungeons can take a little while.', 'warn', 4500); }, 15000);
      U.status('Generating…');
    },
    hide() { clearTimeout(loadingTimer); },
  };

  // ── Campaign ────────────────────────────────────────────────────
  function difficultyTag(d) { return el('span', { class: 'dd-tag', text: d }); }
  function ruleBadges(list, cls) {
    return el('div', { class: 'dd-rules-row' }, ...list.map(r => { const i = U.ruleIcon(r); i.title = U.ruleName(r); return i; }));
  }
  function openIntro(n) {
    const lv = levels()[n - 1];
    if (!lv) return;
    if (!store.isLevelUnlocked(n)) { U.toast('Finish level ' + (n - 1) + ' first.', 'warn'); return; }
    const rec = store.levelRec(n);
    const ov = el('div', { class: 'modal-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Level ' + n });
    const close = () => { ov.remove(); document.removeEventListener('keydown', onKey, true); };
    const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    const newBox = el('div', { class: 'dd-newrules' });
    for (const r of lv.newRules) {
      const sum = (window.DDCodex && window.DDCodex.byRule(r)) || null;
      newBox.appendChild(el('div', { class: 'dd-newrule' }, U.ruleIcon(r), el('div', null, el('b', { text: U.ruleName(r) }), el('small', { text: sum ? sum.summary : ((window.DD.RULE_BY_ID[r] || {}).summary || '') })),
        el('button', { class: 'btn btn-back btn-sm', type: 'button', style: { marginLeft: 'auto' }, text: 'Codex', on: { click: () => { close(); DDUI.go('codex', { rule: r }); } } })));
    }
    const card = el('div', { class: 'modal-card dd-card dd-intro wide' },
      el('div', { class: 'dd-row' }, el('span', { class: 'dd-tag', text: 'Level ' + n + ' / ' + levels().length }), difficultyTag(lv.difficulty),
        el('span', { class: 'dd-tag dim', text: (lv.pages ? lv.pages + ' pages' : '') + (lv.rows ? ' × ' + lv.rows + ' rows' : '') }), lv.tutorial ? el('span', { class: 'dd-tag ok', text: 'free explanations' }) : null),
      el('h2', { text: lv.title }), lv.intro ? el('p', { text: lv.intro }) : null,
      lv.newRules.length ? el('div', null, el('h3', { class: 'dd-hint-text', text: 'New in this level' }), newBox) : null,
      el('div', null, el('span', { class: 'dd-hint-text', text: 'Rules in play: ' }), ruleBadges(lv.rules)),
      rec ? el('p', { class: 'dd-hint-text', text: 'Best: ' + U.fmtTime(rec.bestMs) + ' · ' + (rec.bestHints || 0) + ' hints · ' + (rec.bestDeadEnds || 0) + ' dead ends' + (rec.bestScore != null ? ' · ' + rec.bestScore + ' pts' : '') }) : null,
      el('div', { class: 'dd-row-end' }, el('button', { class: 'btn btn-back btn-sm', type: 'button', text: 'Close', on: { click: close } }),
        el('button', { class: 'btn btn-primary', type: 'button', text: rec && rec.done ? 'Play again' : 'Start level', on: { click: () => { close(); startCampaign(n); } } })));
    ov.appendChild(card);
    ov.addEventListener('click', e => { if (e.target === ov) close(); });
    document.body.appendChild(ov);
    document.addEventListener('keydown', onKey, true);
    card.querySelector('.btn-primary').focus();
  }

  function renderCampaign() {
    const root = $('screen-campaign');
    U.clear(root);
    const lvs = levels();
    const done = lvs.filter((l, k) => store.isLevelDone(k + 1)).length;
    const head = el('div', { class: 'dd-screen-head' }, el('h2', { text: 'Campaign' }),
      el('span', { class: 'dd-tag', text: done + ' / ' + lvs.length + ' solved' }),
      el('button', { class: 'btn btn-back btn-sm', type: 'button', text: '← Menu', on: { click: () => DDUI.go('menu') } }),
      el('p', { text: 'Twenty-five dungeons, each teaching a new rule. A rule is mastered after ' + store.MASTERY_SOLVES + ' clean solves (no hints, no dead ends) of levels that feature it.' }));
    const mastery = el('div', { class: 'dd-mastery', 'aria-label': 'Rule mastery' });
    for (const id of window.DD.ALL_RULE_IDS) {
      const c = store.masteryOf(id), m = store.isMastered(id);
      mastery.appendChild(el('div', { class: 'dd-mastery-item' + (m ? ' mastered' : '') },
        el('span', { class: 'dd-row', style: { gap: '.3rem', flexWrap: 'nowrap' } }, U.ruleIcon(id), el('span', { text: U.ruleTitle(id) })),
        el('div', { class: 'dd-progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(store.MASTERY_SOLVES), 'aria-valuenow': String(Math.min(c, store.MASTERY_SOLVES)), 'aria-label': U.ruleName(id) + ' mastery' }, el('i', { style: { width: Math.min(100, c / store.MASTERY_SOLVES * 100) + '%' } })),
        el('small', { class: 'dd-hint-text', text: m ? '★ mastered' : c + ' / ' + store.MASTERY_SOLVES + ' clean' })));
    }
    const grid = el('div', { class: 'dd-levels', role: 'list' });
    lvs.forEach((lv, k) => {
      const n = k + 1, unlocked = store.isLevelUnlocked(n), rec = store.levelRec(n), d = rec && rec.done;
      grid.appendChild(el('button', { class: 'dd-level' + (d ? ' done' : '') + (unlocked ? '' : ' locked'), type: 'button', role: 'listitem', 'aria-disabled': String(!unlocked), 'aria-label': 'Level ' + n + ', ' + lv.title + (d ? ', completed' : unlocked ? '' : ', locked'), on: { click: () => openIntro(n) } },
        el('span', { class: 'num', text: String(n) }), el('h4', { text: lv.title }),
        el('div', { class: 'dd-row', style: { gap: '.3rem' } }, difficultyTag(lv.difficulty), lv.tutorial ? el('span', { class: 'dd-tag ok', text: 'tutorial' }) : null),
        ruleBadges(lv.newRules),
        el('small', { text: d ? 'Best ' + U.fmtTime(rec.bestMs) + ' · ' + (rec.bestHints || 0) + ' hints' : unlocked ? 'Not solved yet' : 'Locked' })));
    });
    root.appendChild(el('div', { class: 'dd-panel' }, head, el('h3', { class: 'dd-hint-text', text: 'Rule mastery' }), mastery, grid));
  }
  DDUI.screens.campaign = { show() { renderCampaign(); U.status('Campaign'); } };

  // ── Config form (free play, race, co-op) ────────────────────────
  function configForm(o) {
    const saved = Object.assign({ pages: 4, rows: 12, difficulty: 'normal', rules: null, medusa: false, boss: false, seed: '' }, o.initial || {});
    const st = { pages: saved.pages, rows: saved.rows, difficulty: saved.difficulty, custom: saved.rules ? saved.rules.slice() : null, medusa: !!saved.medusa, boss: !!saved.boss, seed: saved.seed || '' };
    const root = el('div');
    const note = el('p', { class: 'dd-hint-text' });
    const rulesBox = el('div', { class: 'dd-rule-checks' });
    const preset = () => PRESETS[st.difficulty].rules;
    const active = () => st.custom || preset();
    function pillGroup(items, isOn, onPick, label) {
      const g = el('div', { class: 'dd-pills', role: 'group', 'aria-label': label });
      for (const [val, text] of items) g.appendChild(el('button', { class: 'dd-pill', type: 'button', 'aria-pressed': String(isOn(val)), text, on: { click: () => { onPick(val); redraw(); } } }));
      return g;
    }
    const sizeWrap = el('div'), diffWrap = el('div'), rowsOut = el('output');
    const rows = el('input', { type: 'range', min: '6', max: '30', value: String(st.rows), 'aria-label': 'Rows per page' });
    rows.addEventListener('input', () => { st.rows = +rows.value; rowsOut.textContent = st.rows + ' rows per page'; });
    rowsOut.textContent = st.rows + ' rows per page';
    const seed = el('input', { type: 'text', maxlength: '40', placeholder: 'optional seed (same seed → same dungeon)', value: st.seed, 'aria-label': 'Seed' });
    const seedNote = el('small', { class: 'dd-hint-text', hidden: true, text: 'Seeds starting with “daily” or “campaign” are reserved for official dungeons and are ignored by the server.' });
    const reserved = s => /^(daily|campaign)/i.test(s);
    seed.addEventListener('input', () => { st.seed = seed.value.trim(); seedNote.hidden = !reserved(st.seed); });
    const medusa = el('input', { type: 'checkbox' }), boss = el('input', { type: 'checkbox' });
    medusa.addEventListener('change', () => { st.medusa = medusa.checked; });
    boss.addEventListener('change', () => { st.boss = boss.checked; });
    function redraw() {
      U.clear(sizeWrap); U.clear(diffWrap); U.clear(rulesBox);
      sizeWrap.appendChild(pillGroup(SIZES.map(s => [s, s + ' pages']), v => st.pages === v, v => { st.pages = v; }, 'Dungeon size'));
      diffWrap.appendChild(pillGroup(Object.keys(PRESETS).map(k => [k, PRESETS[k].label]), v => st.difficulty === v, v => { st.difficulty = v; st.custom = null; if (v === 'expert') { st.medusa = true; st.boss = true; } }, 'Difficulty'));
      medusa.checked = st.medusa; boss.checked = st.boss;
      const act = active();
      note.textContent = (st.custom ? 'Custom rule list (' + st.custom.length + ' rules). ' : PRESETS[st.difficulty].note + ' ') + (st.pages === 90 ? 'A 90-page book can take a while to generate.' : '');
      for (const id of range(1, 25)) {
        const on = act.includes(id);
        const cb = el('input', { type: 'checkbox' }); cb.checked = on;
        cb.addEventListener('change', () => {
          const cur = new Set(active()); cb.checked ? cur.add(id) : cur.delete(id);
          const arr = Array.from(cur).sort((a, b) => a - b);
          st.custom = sameSet(arr, preset()) ? null : arr; redraw();
        });
        rulesBox.appendChild(el('label', { class: on ? 'on' : '' }, cb, U.ruleIcon(id), el('span', { text: id + ' · ' + U.ruleTitle(id) })));
      }
    }
    redraw();
    root.append(
      el('div', { class: 'dd-form-grid' },
        el('div', null, el('div', { class: 'dd-field' }, 'Size'), sizeWrap, el('div', { class: 'dd-field' }, 'Rows per page'), rows, rowsOut),
        el('div', null, el('div', { class: 'dd-field' }, 'Difficulty'), diffWrap, note, el('label', { class: 'dd-field' }, 'Seed', seed), seedNote)),
      el('details', { class: 'dd-field', style: { marginTop: '.8rem' } }, el('summary', { text: 'Custom rules and local rules' }),
        el('p', { class: 'dd-hint-text', text: 'Tick exactly the rules that should appear. The generator makes each chosen rule matter.' }), rulesBox,
        el('label', { class: 'dd-check' }, medusa, 'Local rule: Medusa & Mirror spreads'), el('label', { class: 'dd-check' }, boss, 'Local rule: Boss page (needs Bazooka, Tweezers, Excalibur on the path)')));
    return {
      el: root,
      getConfig() {
        const cfg = { pages: st.pages, rows: st.rows, difficulty: st.difficulty };
        if (st.custom) cfg.rules = st.custom.slice();
        if (st.medusa) cfg.medusa = true;
        if (st.boss) cfg.boss = true;
        if (st.seed && !reserved(st.seed)) cfg.seed = st.seed;
        return cfg;
      },
    };
  }

  function renderFree() {
    const root = $('screen-free');
    U.clear(root);
    const form = configForm({ initial: store.get().freeConfig });
    root.appendChild(el('div', { class: 'dd-panel' },
      el('div', { class: 'dd-screen-head' }, el('h2', { text: 'Free play' }), el('button', { class: 'btn btn-back btn-sm', type: 'button', text: '← Menu', on: { click: () => DDUI.go('menu') } }),
        el('p', { text: 'Pick a size and a difficulty preset (or choose your own rules). Every dungeon has exactly one valid route.' })),
      el('div', { class: 'dd-card' }, form.el, el('div', { class: 'dd-row-end' }, el('button', { class: 'btn btn-primary btn-lg', type: 'button', text: 'Generate dungeon', on: { click: () => startFree(form.getConfig()) } })))));
  }
  DDUI.screens.free = { show() { renderFree(); U.status('Free play'); } };

  // ── Daily ───────────────────────────────────────────────────────
  let board = null;
  function renderDaily() {
    const root = $('screen-daily');
    U.clear(root);
    const d = store.dailyStatus();
    const msg = d.status === 'solved' ? 'You solved today’s dungeon in ' + U.fmtTime(d.timeMs) + ' (' + d.deadEnds + ' dead ends, ' + d.hints + ' hints, ' + (d.score != null ? d.score + ' pts' : 'no score') + ').'
      : d.status === 'started' ? 'You started today’s dungeon. The official attempt counts once — you can try to resume it.'
        : d.status === 'abandoned' ? 'Today’s official attempt was used. Check the leaderboard.' : 'One shared dungeon per day for everyone, one official attempt each. Time, hints and dead ends are ranked.';
    const head = el('div', { class: 'dd-screen-head' }, el('h2', { text: 'Daily dungeon' }), el('span', { class: 'dd-tag', text: d.date + ' (UTC)' }),
      el('button', { class: 'btn btn-back btn-sm', type: 'button', text: '← Menu', on: { click: () => DDUI.go('menu') } }));
    const status = el('div', { class: 'dd-card' }, el('p', { text: msg }),
      el('div', { class: 'dd-row-end' },
        el('button', { class: 'btn btn-accent btn-sm', type: 'button', text: '↻ Leaderboard', on: { click: () => net.send({ type: 'dd-daily-board' }) } }),
        el('button', { class: 'btn btn-primary', type: 'button', disabled: d.status === 'solved', text: d.status === 'none' ? 'Start today’s dungeon' : d.status === 'solved' ? 'Solved ✓' : 'Resume / open', on: { click: async () => { if (d.status !== 'none' || await U.confirmDialog('Start the official attempt?', 'You get one official attempt per day. It counts as soon as the dungeon opens.', 'Start')) startDaily(); } } })));
    const table = el('div', { class: 'dd-card', style: { marginTop: '1rem' } }, el('h3', { text: 'Leaderboard' }), boardTable());
    root.appendChild(el('div', { class: 'dd-panel-narrow' }, head, status, table));
  }
  function boardTable() {
    if (!board) return el('p', { class: 'dd-hint-text', text: 'Loading the leaderboard…' });
    if (!board.entries || !board.entries.length) return el('p', { class: 'dd-hint-text', text: 'Nobody has finished today’s dungeon yet.' });
    const t = el('table', { class: 'dd-board-table' }, el('thead', null, el('tr', null, ...['#', 'Explorer', 'Time', 'Hints', 'Dead ends', 'Score', 'Status'].map(h => el('th', { text: h })))));
    const tb = el('tbody');
    for (const e of board.entries) tb.appendChild(el('tr', { class: board.mine && board.mine.rank === e.rank ? 'me' : '' }, el('td', { text: e.rank }), el('td', { text: e.name }), el('td', { text: U.fmtTime(e.timeMs) }), el('td', { text: e.hints }), el('td', { text: e.deadEnds }), el('td', { text: e.score }), el('td', { text: e.status || '' })));
    t.appendChild(tb);
    if (board.mine && !board.entries.some(e => e.rank === board.mine.rank)) tb.appendChild(el('tr', { class: 'me' }, el('td', { text: board.mine.rank }), el('td', { text: 'You' }), el('td', { text: U.fmtTime(board.mine.timeMs) }), el('td', { text: board.mine.hints }), el('td', { text: board.mine.deadEnds }), el('td', { text: board.mine.score }), el('td', { text: board.mine.status || '' })));
    return t;
  }
  DDUI.screens.daily = { show() { renderDaily(); U.status('Daily dungeon'); net.send({ type: 'dd-daily-board' }); } };
  net.on('dd-daily-board', m => { board = m; if (DDUI.currentScreen() === 'daily') renderDaily(); });

  // ── Multiplayer lobby ───────────────────────────────────────────
  let multiMode = 'race', multiForm = null;
  const COLORS = ['#e11d48', '#0ea5e9', '#f59e0b', '#a855f7'];
  function renderMulti() {
    const root = $('screen-multi');
    U.clear(root);
    const n = net.players.size, host = net.isHost();
    const ok = multiMode === 'race' ? n === 2 : n >= 2 && n <= 4;
    const players = el('div', { class: 'dd-lobby-players', 'aria-label': 'Players in the room' });
    let k = 0;
    for (const [id, p] of net.players) players.appendChild(el('div', { class: 'dd-lobby-player', style: { '--pc': COLORS[k++ % 4] } }, el('span', { class: 'av', text: (p.name || '?').charAt(0).toUpperCase() }), el('div', null, p.name + (id === net.myId ? ' (you)' : ''), el('small', { text: (id === net.leaderId ? '👑 host' : 'explorer') + (p.connected === false ? ' · offline' : '') }))));
    if (!multiForm) multiForm = configForm({ initial: { pages: 4, rows: 12, difficulty: 'normal' } });
    const modePills = el('div', { class: 'dd-pills', role: 'group', 'aria-label': 'Multiplayer mode' },
      ...[['race', '🏁 Race (2 players)'], ['coop', '🤝 Co-op (2–4 players)']].map(([v, t]) => el('button', { class: 'dd-pill', type: 'button', 'aria-pressed': String(multiMode === v), text: t, on: { click: () => { multiMode = v; renderMulti(); } } })));
    const blurb = multiMode === 'race'
      ? 'Both explorers get the identical dungeon and solve it separately. First valid exit wins. Each dead end locks you out for 15 s. You only ever see your rival’s progress in percent — never their path.'
      : 'Up to four explorers share one dungeon: one path, shared marks and notes, live cursors and pages. Everyone may read a different spread at the same time.';
    root.appendChild(el('div', { class: 'dd-panel-narrow' },
      el('div', { class: 'dd-screen-head' }, el('h2', { text: 'Multiplayer' }), el('button', { class: 'btn btn-back btn-sm', type: 'button', text: '← Menu', on: { click: () => DDUI.go('menu') } })),
      el('div', { class: 'dd-card' }, el('h3', { class: 'dd-hint-text', text: 'In this room — ' + n + ' / 4' }), players,
        el('p', { class: 'dd-hint-text', text: 'Share the room code ' + net.roomId + ' so friends can join, then pick a mode.' }),
        modePills, el('p', { class: 'dd-hint-text', text: blurb }),
        host ? multiForm.el : el('p', { class: 'dd-hint-text', text: 'Waiting for the host to configure and start the dungeon…' }),
        host && !ok ? el('p', { class: 'dd-tag bad', text: multiMode === 'race' ? 'A race needs exactly 2 players.' : 'Co-op needs 2 to 4 players.' }) : null,
        el('div', { class: 'dd-row-end' }, el('button', { class: 'btn btn-primary btn-lg', type: 'button', disabled: !host || !ok, text: host ? 'Start ' + (multiMode === 'race' ? 'race' : 'co-op') : 'Host starts the game', on: { click: () => start({ type: 'dd-start', mode: multiMode, config: multiForm.getConfig() }, 'Binding a shared dungeon…') } })))));
  }
  DDUI.screens.multi = { show() { renderMulti(); U.status('Multiplayer'); } };
  net.on('players', () => { if (DDUI.currentScreen() === 'multi') renderMulti(); });
  net.on('dd-rematch-start', () => DDUI.go('loading', { label: 'Rematch — binding a new dungeon…' }));

  DDUI.modes = { levels, openIntro, startCampaign, startFree, startDaily, PRESETS, configForm };
})();
