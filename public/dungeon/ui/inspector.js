/* Dead End Codex UI — side panel of the play screen: selected cell (marks, notes, explain), explanation, hints, legend. */
(function () {
  'use strict';
  const DDUI = window.DDUI = window.DDUI || {};
  const U = DDUI.util;
  const HINT_COST = 40;   // score per hint level, mirrors lib/dungeon/scoring.js (display only — the server is authoritative)

  const HELP = [
    ['Marking', [['X', 'Mark deadly (toggle)'], ['C / V', 'Mark safe (toggle)'], ['0 / Del', 'Clear the mark'], ['Space', 'Cycle unknown → ✗ → ✓'], ['N', 'Edit the note'], ['Ctrl+Z / Ctrl+Y', 'Undo / redo marks'], ['Right-click', 'Toggle deadly'], ['Shift+click', 'Toggle safe']]],
    ['Path', [['P', 'Path mode on / off'], ['Arrows / WASD', 'Move the path end (never diagonal)'], ['Backspace', 'Undo one step'], ['Ctrl+Z / Ctrl+Y', 'Undo / redo steps (path mode)'], ['K', 'Compass: am I still on track?'], ['Shift+Enter', 'Submit the path'], ['Click an earlier step', 'Rewind to it']]],
    ['Book', [['PageUp / PageDown', 'Previous / next spread'], ['[ and ]', 'Previous / next spread'], ['R', 'Reverse side of the leaf'], ['G', 'Jump to a page'], ['+ / −  /  F', 'Zoom / fit'], ['Swipe', 'Turn pages on touch screens'], ['Hover', 'Highlights all 8 neighbours, even across edges']]],
    ['Other', [['E', 'Explain the selected cell'], ['H', 'Hints panel'], ['Esc', 'Clear highlights / deselect'], ['? or F1', 'This help']]],
  ];
  function showHelp() {
    const ov = U.el('div', { class: 'modal-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Keyboard shortcuts' });
    const close = () => { ov.remove(); document.removeEventListener('keydown', onKey, true); };
    const onKey = e => { if (e.key === 'Escape' || e.key === '?' || e.key === 'F1') { e.preventDefault(); e.stopPropagation(); close(); } };
    const cols = U.el('div', { class: 'dd-help-columns' });
    for (const [title, rows] of HELP) {
      const dl = U.el('dl', { class: 'dd-help' });
      for (const [k, v] of rows) dl.append(U.el('dt', null, U.el('kbd', { class: 'dd-kbd', text: k })), U.el('dd', { text: v }));
      cols.appendChild(U.el('div', null, U.el('h4', { text: title }), dl));
    }
    const legend = U.el('div', { class: 'dd-legend', style: { marginTop: '1rem' } },
      U.el('span', null, U.el('i', { class: 'deadly' }), 'hatched = you marked deadly (✗)'), U.el('span', null, U.el('i', { class: 'safe' }), 'dotted = you marked safe (✓)'),
      U.el('span', null, U.el('i', { class: 'path' }), 'purple trail = your path'), U.el('span', null, U.el('i', { class: 'gut' }), 'gold line = gutter connection'),
      U.el('span', null, U.el('i', { class: 'leaf' }), 'teal dashes = leaf edge connection'));
    ov.appendChild(U.el('div', { class: 'modal-card dd-card wide' }, U.el('h2', { text: '⌨ Controls' }), cols, legend,
      U.el('div', { class: 'dd-row-end' }, U.el('button', { class: 'btn btn-primary btn-sm', type: 'button', text: 'Close', on: { click: close } }))));
    ov.addEventListener('click', e => { if (e.target === ov) close(); });
    document.body.appendChild(ov);
    document.addEventListener('keydown', onKey, true);
    ov.querySelector('button').focus();
  }

  function createInspector(host, api) {
    const book = api.book, topo = book.topo;
    let cur = null, links = null;
    const hintLog = [];
    U.clear(host);
    host.classList.add('dd-inspector');

    const cellCard = U.el('div', { class: 'dd-ins-card', id: 'ddCellCard' });
    const exCard = U.el('div', { class: 'dd-ins-card dd-explain', hidden: true, 'aria-live': 'polite' });
    const hintCard = U.el('div', { class: 'dd-ins-card', id: 'ddHintCard' });
    const legendCard = U.el('div', { class: 'dd-ins-card' });
    host.append(cellCard, exCard, hintCard, legendCard);

    function tunnelPartner(i) {
      if (book.types[i] !== DD.registry.TYPE.tunnel) return null;
      if (!links) links = book.tunnelLinks().links;
      return links.has(i) ? links.get(i) : null;
    }
    function goChip(idx, label) {
      return U.el('button', { class: 'dd-chip', type: 'button', on: { click: () => api.goTo(idx) }, title: 'Go there' },
        U.el('span', { class: 'dd-ico', html: U.svg(book.idAt(idx)) }), U.el('span', { class: 'dd-chip-t', text: label + ' ' + DDUI.cellView.coords(book, idx) }), U.el('em', { text: 'go' }));
    }

    function renderCell() {
      U.clear(cellCard);
      cellCard.appendChild(U.el('h3', null, '🔎 Cell'));
      if (cur == null) {
        cellCard.appendChild(U.el('p', { class: 'dd-ins-tip', text: 'Select a cell to read its description, mark it, add a note or ask for an explanation. Nothing is revealed for you — deductions are yours.' }));
        return;
      }
      const d = DDUI.cellView.describe(book, cur);
      const ico = U.el('span', { class: 'dd-ico', html: U.svg(d.id) });
      if (book.types[cur] === DD.registry.TYPE.number) ico.appendChild(U.el('span', { class: 'dd-num', text: String(book.vals[cur]) }));
      cellCard.appendChild(U.el('div', { class: 'dd-ins-cell' }, ico, U.el('div', null, U.el('strong', { text: d.name }), U.el('code', { text: d.coords }), U.el('div', null, U.el('span', { class: 'dd-tag dim', text: d.category })))));
      cellCard.appendChild(U.el('p', { class: 'dd-ins-tip', text: d.tip }));
      const extra = U.el('div', { class: 'dd-tray-row' });
      const tp = tunnelPartner(cur);
      if (tp != null) extra.appendChild(goChip(tp, 'Tunnel link →'));
      const behind = topo.getOppositeFaceCell(topo.cell(cur));
      if (behind) extra.appendChild(goChip(topo.idx(behind), 'Behind →'));
      if (extra.childNodes.length) cellCard.appendChild(extra);

      const mk = api.getMark(cur);
      const row = U.el('div', { class: 'dd-ins-marks', role: 'group', 'aria-label': 'Mark this cell' });
      [[0, 'unknown', 'Unknown', '0'], [1, 'mark-deadly', 'Deadly ✗', 'X'], [2, 'mark-safe', 'Safe ✓', 'C']].forEach(([v, icon, label, key]) => {
        row.appendChild(U.el('button', { class: 'dd-mbtn m' + v, type: 'button', 'aria-pressed': String(mk === v), title: label + ' (' + key + ')', on: { click: () => api.setMark(cur, v) } },
          U.icon(icon), U.el('span', { text: label })));
      });
      cellCard.appendChild(row);
      const note = U.el('textarea', { class: 'dd-note', maxlength: '120', 'aria-label': 'Note for this cell', placeholder: 'Note (e.g. "needs 2 monsters")…' });
      note.value = api.getNote(cur) || '';
      note.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') note.blur(); });
      note.addEventListener('change', () => api.setNote(cur, note.value));
      note.addEventListener('blur', () => { if ((api.getNote(cur) || '') !== note.value) api.setNote(cur, note.value); });
      cellCard.appendChild(note);
      const free = api.tutorial() || api.inPath(cur);
      cellCard.appendChild(U.el('div', { class: 'dd-ins-actions' },
        U.el('button', { class: 'btn btn-sm btn-accent', type: 'button', id: 'btnExplain', title: free ? 'Free explanation (E)' : 'May be charged like a level-3 hint (E)', on: { click: () => api.explain(cur) } }, '❓ Explain', U.el('kbd', { class: 'dd-kbd', text: 'E' })),
        U.el('span', { class: 'dd-hint-text', text: free ? 'free for this cell' : 'may cost like a level-3 hint' })));
    }

    function renderHints() {
      U.clear(hintCard);
      hintCard.appendChild(U.el('h3', null, '💡 Hints ', U.el('span', { class: 'dd-tag dim', text: api.hintsUsed() + ' used' })));
      const list = U.el('div', { class: 'dd-hints-list' });
      const defs = [
        [1, 'Where to look', 'points at a spread worth investigating'],
        [2, 'Which rule', 'names a rule and the cell it affects'],
        [3, 'What a cell is', 'reveals one cell and explains why'],
      ];
      for (const [lv, title, sub] of defs) {
        list.appendChild(U.el('button', { class: 'dd-hint-btn', type: 'button', id: 'btnHint' + lv, disabled: !api.canHint(), on: { click: () => api.hint(lv) } },
          U.el('b', { text: 'L' + lv }), U.el('span', null, title, U.el('small', { text: sub + ' · −' + HINT_COST * lv + ' score' }))));
      }
      hintCard.appendChild(list);
      if (!api.canHint()) hintCard.appendChild(U.el('p', { class: 'dd-hint-text', text: 'Hints are not available right now.' }));
      for (const h of hintLog.slice(-3).reverse()) hintCard.appendChild(renderHintResult(h));
    }

    function renderHintResult(h) {
      const box = U.el('div', { class: 'dd-hint-result' });
      box.appendChild(U.el('b', { text: 'Hint ' + h.level + (h.scorePenalty ? '  (−' + h.scorePenalty + ' score)' : '') }));
      if (h.level === 1 && h.spread != null) {
        const pages = topo.spreadPages(U.clamp(h.spread, topo.firstSpread(), topo.lastSpread()));
        box.appendChild(U.el('p', { text: 'Take a close look at ' + (pages.length > 1 ? 'pages ' + pages[0] + '–' + pages[pages.length - 1] : 'page ' + pages[0]) + '.' }));
        box.appendChild(U.el('button', { class: 'dd-tbtn', type: 'button', text: 'Open that spread', on: { click: () => api.goToPage(pages[0]) } }));
      }
      if (h.level >= 2 && h.rule != null) {
        const r = window.DD.RULE_BY_ID[h.rule];
        box.appendChild(U.el('p', null, 'The rule to think about: ',
          U.el('button', { class: 'dd-rule-link', type: 'button', text: (typeof h.rule === 'number' ? 'Rule ' + h.rule : 'Local rule') + (r ? ' · ' + r.title : ''), on: { click: () => api.openRule(h.rule) } })));
      }
      if (h.cell != null) {
        box.appendChild(U.el('p', null, 'It concerns ', goChip(h.cell, DDUI.cellView.contentName(book, h.cell))));
      }
      if (h.level === 3 && h.state) {
        box.appendChild(U.el('p', null, 'That cell is ', U.el('span', { class: 'dd-verdict ' + h.state, text: h.state }), '.'));
        if (h.lines && h.lines.length) {
          const wrap = U.el('div', { class: 'dd-explain' });
          DDUI.explain.render(wrap, { i: h.cell, finalState: h.state, lines: h.lines, highlight: h.highlight || { causes: [], protectors: [] } }, { book, goTo: api.goTo, openRule: api.openRule });
          box.appendChild(wrap);
        }
      }
      return box;
    }

    legendCard.appendChild(U.el('h3', null, '🧭 Legend'));
    legendCard.appendChild(U.el('div', { class: 'dd-legend' },
      U.el('span', null, U.el('i', { class: 'deadly' }), 'marked deadly ✗'), U.el('span', null, U.el('i', { class: 'safe' }), 'marked safe ✓'),
      U.el('span', null, U.el('i', { class: 'path' }), 'your path'), U.el('span', null, U.el('i', { class: 'gut' }), 'gutter link'),
      U.el('span', null, U.el('i', { class: 'leaf' }), 'leaf-edge link')));
    legendCard.appendChild(U.el('div', { class: 'dd-ins-actions' }, U.el('button', { class: 'btn btn-sm', type: 'button', text: '⌨ Controls', on: { click: showHelp } })));

    renderCell(); renderHints();
    return {
      showCell(i) { cur = i; renderCell(); },
      refresh() { renderCell(); renderHints(); },
      showExplain(res) {
        exCard.hidden = false;
        DDUI.explain.render(exCard, res, { book, goTo: api.goTo, openRule: api.openRule });
        exCard.insertBefore(U.el('h3', null, '📖 Explanation'), exCard.firstChild);
        U.live('Explanation ready for ' + DDUI.cellView.contentName(book, res.i) + ': ' + res.finalState);
      },
      clearExplain() { exCard.hidden = true; U.clear(exCard); },
      showHint(h) { hintLog.push(h); renderHints(); },
      refreshHints: renderHints,
      focusNote() { const n = cellCard.querySelector('.dd-note'); if (n) n.focus(); },
      focusHints() { const b = hintCard.querySelector('.dd-hint-btn'); if (b) b.focus(); },
      current: () => cur,
    };
  }

  DDUI.createInspector = createInspector;
  DDUI.showHelp = showHelp;
  DDUI.HINT_COST = HINT_COST;
})();
