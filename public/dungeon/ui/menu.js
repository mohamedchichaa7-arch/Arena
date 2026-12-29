/* Dead End Codex UI — main menu. */
(function () {
  'use strict';
  const DDUI = window.DDUI;
  const U = DDUI.util, store = DDUI.store, net = DDUI.net;
  const el = U.el;

  function ago(ts) {
    const m = Math.round((Date.now() - ts) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return m + ' min ago';
    const h = Math.round(m / 60);
    return h < 24 ? h + ' h ago' : Math.round(h / 24) + ' d ago';
  }
  const MODE_ICON = { campaign: '📖', free: '🎲', daily: '📅', race: '🏁', coop: '🤝' };

  function menuButton(icon, title, sub, onClick, o) {
    o = o || {};
    return el('button', { class: 'dd-menu-btn' + (o.primary ? ' primary' : ''), type: 'button', disabled: o.disabled, on: { click: onClick } },
      el('span', { class: 'dd-mi', 'aria-hidden': 'true', text: icon }), el('span', null, el('strong', { text: title }), el('small', { text: sub })));
  }

  function render(root) {
    U.clear(root);
    const S = store.get();
    const levels = DDUI.modes.levels();
    const done = levels.filter((l, k) => store.isLevelDone(k + 1)).length;
    const next = store.nextLevel(levels.length);
    const daily = store.dailyStatus();
    const dailyText = daily.status === 'solved' ? 'Solved today in ' + U.fmtTime(daily.timeMs) : daily.status === 'started' ? 'Attempt in progress (one per day)' : daily.status === 'abandoned' ? 'Attempt used — see the leaderboard' : 'Not played today';
    const players = net.players.size;
    const mastered = store.masteredCount();

    const hero = el('div', { class: 'dd-hero' },
      el('div', null, el('h2', { text: 'The Dead End Codex' }),
        el('p', { text: 'A dungeon bound as a book. Read its rules, deduce which cells are safe, deadly or sealed — then walk from the entrance to the exit without a single guess.' })),
      el('div', { class: 'dd-hero-art', 'aria-hidden': 'true' }, ...['troll', 'bridge', 'torch', 'tunnel', 'oracle'].map((id, k) => { const i = U.icon(id); i.style.setProperty('--r', (k * 5 - 10) + 'deg'); return i; })));

    const grid = el('div', { class: 'dd-menu-grid' });
    if (DDUI.play && DDUI.play.hasActive()) grid.appendChild(menuButton('▶', 'Resume dungeon', 'Return to the dungeon you left open', () => DDUI.go('play'), { primary: true }));
    grid.appendChild(menuButton('📖', next ? 'Continue campaign' : 'Campaign complete', next ? 'Level ' + next + ' · ' + levels[next - 1].title : 'Replay any level from the level list', () => (next ? DDUI.modes.openIntro(next) : DDUI.go('campaign')), { primary: !(DDUI.play && DDUI.play.hasActive()) }));
    grid.appendChild(menuButton('✨', 'New campaign', 'Start again from level 1 (statistics are kept)', async () => {
      if (done && !(await U.confirmDialog('Start a new campaign?', 'Your level progress and rule mastery are reset. Statistics and the codex stay.', 'Reset campaign'))) return;
      store.resetCampaign(); DDUI.modes.openIntro(1);
    }));
    grid.appendChild(menuButton('🎲', 'Free play', 'Choose size, difficulty and rules', () => DDUI.go('free')));
    grid.appendChild(menuButton('📅', 'Daily dungeon', dailyText, () => DDUI.go('daily')));
    grid.appendChild(menuButton('⚔', 'Multiplayer', players > 1 ? 'Race or co-op · ' + players + ' in the room' : 'Race or co-op with friends in this room', () => DDUI.go('multi')));
    grid.appendChild(menuButton('🧪', 'Sandbox', 'A 7×7 board to test every rule', () => DDUI.go('sandbox')));
    grid.appendChild(menuButton('📜', 'Rules codex', 'All 25 rules and the 2 local rules, with live examples', () => DDUI.go('codex', {})));
    grid.appendChild(menuButton('📊', 'Statistics', S.stats.completed + ' dungeons solved', () => DDUI.go('stats')));

    // right column: progress + challenges
    const prog = el('div', { class: 'dd-card' },
      el('h3', { text: 'Your progress' }),
      el('div', { class: 'dd-hint-text', text: 'Campaign: ' + done + ' / ' + levels.length + ' levels' }),
      el('div', { class: 'dd-progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(levels.length), 'aria-valuenow': String(done), 'aria-label': 'Campaign progress' }, el('i', { style: { width: (done / levels.length * 100) + '%' } })),
      el('div', { class: 'dd-hint-text', text: 'Rules mastered: ' + mastered + ' / ' + (window.DD.ALL_RULE_IDS.length) + ' (3 clean solves each)' }));
    const recent = el('div', { class: 'dd-card' }, el('h3', { text: 'Recent' }));
    const list = el('div', { class: 'dd-recent' });
    if (!S.recent.length) list.appendChild(el('p', { class: 'dd-hint-text', text: 'Nothing yet — your finished dungeons appear here.' }));
    for (const r of S.recent.slice(0, 5)) list.appendChild(el('div', { class: 'dd-recent-item' }, el('span', { text: (MODE_ICON[r.mode] || '•') + ' ' + (r.title || r.mode) }), el('span', { class: 'dd-tag dim', text: U.fmtTime(r.timeMs) }), el('time', { text: ago(r.at) })));
    recent.appendChild(list);
    const ch = el('div', { class: 'dd-card' }, el('h3', { text: 'Challenges' }));
    const chl = el('div', { class: 'dd-challenges' });
    const challenge = (icon, title, sub, fn) => chl.appendChild(el('button', { class: 'dd-challenge', type: 'button', on: { click: fn } }, el('span', { class: 'dd-mi', text: icon }), el('span', null, title, el('small', { text: sub }))));
    challenge('📅', 'Daily dungeon', dailyText, () => DDUI.go('daily'));
    if (next) challenge('📖', 'Level ' + next, levels[next - 1].title, () => DDUI.modes.openIntro(next));
    const weak = store.discoveredList().find(r => !store.isMastered(r) && r !== 'L1' && r !== 'L2');
    if (weak != null) challenge('🎓', 'Master ' + U.ruleName(isNaN(+weak) ? weak : +weak), store.masteryOf(weak) + ' / ' + store.MASTERY_SOLVES + ' clean solves', () => DDUI.go('codex', { rule: isNaN(+weak) ? weak : +weak }));
    challenge('🏁', 'Race a friend', players >= 2 ? 'Two explorers in the room — go!' : 'Invite someone to this room first', () => DDUI.go('multi'));
    challenge('🧪', 'Try the sandbox', 'Place creatures and see why cells are safe or deadly', () => DDUI.go('sandbox'));
    ch.appendChild(chl);

    root.appendChild(el('div', { class: 'dd-menu' }, hero, grid, el('div', { class: 'dd-side-col' }, prog, recent, ch)));
  }

  DDUI.screens.menu = {
    show() { render(U.$('screen-menu')); U.status('Room ' + (net.roomId || '') + ' · main menu'); },
  };
})();
