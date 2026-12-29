/* Dead End Codex UI — statistics screen (localStorage + server-confirmed results). */
(function () {
  'use strict';
  const DDUI = window.DDUI;
  const U = DDUI.util, store = DDUI.store;
  const el = U.el;
  const MODE_LABEL = { campaign: 'Campaign', free: 'Free play', daily: 'Daily', race: 'Race', coop: 'Co-op' };

  function stat(value, label) { return el('div', { class: 'dd-stat' }, el('b', { text: String(value) }), el('span', { text: label })); }

  function render() {
    const root = U.$('screen-stats');
    U.clear(root);
    const S = store.get(), st = S.stats;
    const lvls = DDUI.modes.levels();
    const done = lvls.filter((l, k) => store.isLevelDone(k + 1)).length;
    const avg = st.completed ? st.totalMs / st.completed : null;
    const grid = el('div', { class: 'dd-stat-grid' },
      stat(st.completed, 'puzzles solved'), stat(st.attempts, 'attempts'), stat(done + ' / ' + lvls.length, 'campaign'),
      stat(U.fmtTime(st.bestMs), 'best time'), stat(U.fmtTime(avg), 'average time'), stat(st.deadEnds, 'dead ends'), stat(st.hints, 'hints used'),
      stat(store.masteredCount() + ' / ' + window.DD.ALL_RULE_IDS.length, 'rules mastered'), stat(st.dailyCompleted, 'daily solved'),
      stat(st.raceWins, 'race wins'), stat(st.coopCompleted, 'co-op escapes'), stat(st.raceLosses, 'race losses'));
    const modes = el('div', { class: 'dd-stats-modes' });
    for (const [k, label] of Object.entries(MODE_LABEL)) {
      const m = st.byMode[k] || {};
      modes.appendChild(el('div', { class: 'dd-card' }, el('h3', { class: 'dd-hint-text', text: label }),
        el('div', { class: 'dd-hint-text' }, 'Attempts: ', el('b', { text: String(m.attempts || 0) }), ' · Solved: ', el('b', { text: String(m.completed || 0) })),
        el('div', { class: 'dd-hint-text' }, 'Best: ', el('b', { text: U.fmtTime(m.bestMs) }), ' · Avg: ', el('b', { text: m.completed ? U.fmtTime(m.totalMs / m.completed) : '–:––' }))));
    }
    const mastery = el('div', { class: 'dd-mastery' });
    for (const id of window.DD.ALL_RULE_IDS) {
      const c = store.masteryOf(id);
      mastery.appendChild(el('div', { class: 'dd-mastery-item' + (store.isMastered(id) ? ' mastered' : '') },
        el('span', { class: 'dd-row', style: { gap: '.3rem', flexWrap: 'nowrap' } }, U.ruleIcon(id), el('span', { text: U.ruleTitle(id) })),
        el('small', { class: 'dd-hint-text', text: store.isMastered(id) ? '★ mastered' : c + ' / ' + store.MASTERY_SOLVES + ' clean solves' })));
    }
    const hist = S.dailyHistory.slice(-10).reverse();
    root.appendChild(el('div', { class: 'dd-panel' },
      el('div', { class: 'dd-screen-head' }, el('h2', { text: 'Statistics' }), el('button', { class: 'btn btn-back btn-sm', type: 'button', text: '← Menu', on: { click: () => DDUI.go('menu') } }),
        el('p', { text: 'Stored on this device. Official race, daily and co-op results are confirmed by the server; the numbers here only count what the server told us.' })),
      grid, el('h3', { class: 'dd-hint-text', text: 'By mode' }), modes,
      el('h3', { class: 'dd-hint-text', style: { marginTop: '1.2rem' }, text: 'Rule mastery' }), mastery,
      hist.length ? el('div', { class: 'dd-card', style: { marginTop: '1rem' } }, el('h3', { class: 'dd-hint-text', text: 'Recent dailies' }), ...hist.map(h => el('div', { class: 'dd-recent-item' }, el('span', { text: h.date }), el('span', { class: 'dd-tag dim', text: U.fmtTime(h.timeMs) }), el('span', { class: 'dd-tag', text: (h.score != null ? h.score : '–') + ' pts' })))) : null,
      el('div', { class: 'dd-row-end' }, el('button', { class: 'btn btn-danger btn-sm', type: 'button', text: 'Reset all local data', on: { click: async () => { if (await U.confirmDialog('Reset everything?', 'Deletes the campaign progress, statistics, mastery and saved marks stored on this device.', 'Delete')) { store.reset(); render(); U.toast('Local data cleared.'); } } } }))));
  }
  DDUI.screens.stats = { show() { render(); U.status('Statistics'); } };
})();
