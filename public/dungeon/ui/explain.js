/* Dead End Codex UI — renders an explanation ({lines, highlight, finalState, ...}) as a readable cause list.
 * The text always comes from the server (puzzle modes) or DD.explainCell (sandbox / codex); this module only formats it. */
(function () {
  'use strict';
  const DDUI = window.DDUI = window.DDUI || {};
  const U = DDUI.util;

  const TAG_RE = /^(Rule (\d+)|Local rule) · ([^:]+): ([\s\S]*)$/;
  function ruleIdOf(m) {
    if (m[2]) return +m[2];
    const by = window.DD && window.DD.RULE_BY_ID;
    if (by) for (const id of ['L1', 'L2']) if (by[id] && by[id].title === m[3]) return id;
    return null;
  }
  function classify(line) {
    if (/^Final state:/.test(line)) return 'final st-' + ((/Final state: (SAFE|DEADLY|IMPASSABLE)/.exec(line) || [])[1] || 'SAFE');
    if (/\(cancelled below\)\.?$/.test(line)) return 'cancelled';
    if (/→ deadly\.?$/.test(line)) return 'deadly';
    if (/\((neutralised the occupant|cleared the cell|protected the cell[^)]*)\)\.?$/.test(line)) return 'safe';
    if (/impassable|wall-like band|petrified|stone/i.test(line) && TAG_RE.test(line)) return 'block';
    return '';
  }

  function chip(book, idx, kind, ctx) {
    const name = DDUI.cellView.contentName(book, idx), where = DDUI.cellView.coords(book, idx);
    return U.el('button', {
      class: 'dd-chip ' + kind, type: 'button', title: 'Go to ' + name + ' at ' + where,
      'aria-label': (kind === 'cause' ? 'Cause: ' : 'Protects: ') + name + ' at ' + where + '. Go there.',
      on: { click: () => ctx.goTo && ctx.goTo(idx) },
    }, U.el('span', { class: 'dd-ico', html: U.svg(book.idAt(idx)) }), U.el('span', { class: 'dd-chip-t', text: where }), U.el('em', { text: 'go' }));
  }

  /**
   * res: {i, finalState, baseState, lines:string[], highlight:{causes:number[], protectors:number[]}, charged?:boolean}
   * ctx: {book, goTo(i), openRule(id)}
   */
  function render(container, res, ctx) {
    U.clear(container);
    const book = ctx.book;
    const head = U.el('h4', null, U.el('span', { text: DDUI.cellView.contentName(book, res.i) + ' · ' + DDUI.cellView.coords(book, res.i) + ' ' }),
      U.el('span', { class: 'dd-verdict ' + res.finalState, text: res.finalState }));
    container.appendChild(head);
    if (res.charged) container.appendChild(U.el('p', { class: 'dd-hint-text', text: 'This explanation was charged like a level-3 hint.' }));
    const ul = U.el('ul', { class: 'dd-ex-list', 'aria-label': 'Why this cell is ' + String(res.finalState || '').toLowerCase() });
    for (const line of res.lines || []) {
      const li = U.el('li', { class: classify(line) });
      const m = TAG_RE.exec(line);
      if (m) {
        const id = ruleIdOf(m);
        li.appendChild(U.el('button', { class: 'dd-rule-link', type: 'button', title: 'Open "' + m[3] + '" in the codex', text: m[1] === 'Local rule' ? 'Local' : 'Rule ' + m[2], on: { click: () => ctx.openRule && id != null && ctx.openRule(id) } }));
        li.appendChild(document.createTextNode(' ' + m[3] + ': ' + m[4]));
      } else li.textContent = line;
      ul.appendChild(li);
    }
    container.appendChild(ul);
    const h = res.highlight || { causes: [], protectors: [] };
    if ((h.causes && h.causes.length) || (h.protectors && h.protectors.length)) {
      container.appendChild(U.el('div', { class: 'dd-ex-legend' },
        U.el('span', null, U.el('i', { class: 'c' }), 'solid red ring: cell that causes it'),
        U.el('span', null, U.el('i', { class: 'p' }), 'dashed green ring: cell that protects')));
      const row = U.el('div', { class: 'dd-tray-row', style: { marginTop: '.5rem' } });
      for (const c of h.causes || []) row.appendChild(chip(book, c, 'cause', ctx));
      for (const p of h.protectors || []) row.appendChild(chip(book, p, 'prot', ctx));
      container.appendChild(row);
    }
  }

  DDUI.explain = { render, classify };
})();
