/* Dead End Codex UI — the rule codex: searchable, filterable encyclopedia with live, engine-evaluated example boards.
 * Examples evaluate locally with DD.evaluate / DD.explainCell (the only place besides the sandbox where states are shown). */
(function () {
  'use strict';
  const DDUI = window.DDUI;
  const U = DDUI.util, store = DDUI.store;
  const el = U.el, $ = U.$;
  const C = window.DDCodex;
  const TYPE_GROUPS = [['Monsters', 'monster'], ['Special creatures', 'special'], ['Weaklings', 'weakling'], ['Terrain', 'terrain'], ['Items', 'item'], ['Boss', 'boss']];

  const F = { q: '', cat: 'all', active: false, recent: false, sel: null };
  let examples = [];

  const activeRules = () => { const s = DDUI.play && DDUI.play.session && DDUI.play.session(); return s && s.p ? s.p.rules : []; };
  const ruleName = id => U.ruleName(id);
  function matches(e) {
    if (F.cat !== 'all' && e.category !== F.cat) return false;
    if (F.active && !activeRules().includes(e.rule)) return false;
    if (F.recent && !store.discoveredList().slice(0, 8).map(x => (isNaN(+x) ? x : +x)).includes(e.rule)) return false;
    const q = F.q.trim().toLowerCase();
    if (!q) return true;
    const names = [];
    for (const b of e.boards) for (const row of b.cells) for (const c of row) names.push(Array.isArray(c) ? 'number ' + c[1] : c);
    const hay = [String(e.id), 'rule ' + e.id, e.title, e.summary, e.scope, e.category, (e.tags || []).join(' '), e.details.join(' '), names.join(' ')].join(' ').toLowerCase();
    return q.split(/\s+/).every(w => hay.includes(w));
  }

  // ── Illustration made from the icon set ─────────────────────────
  function illustration(tokens) {
    const row = el('div', { class: 'dd-illus', 'aria-hidden': 'true' });
    for (const t of tokens) {
      if (window.DD.icons.SVG[t]) row.appendChild(el('span', { class: 'dd-illus-tile', html: U.svg(t) }));
      else row.appendChild(el('span', { class: 'dd-illus-sym', text: t }));
    }
    return row;
  }

  // ── Example board ───────────────────────────────────────────────
  function exampleView(entry, board, bi) {
    const DDe = window.DD;
    const S = {
      book: C.buildBook(board, DDe), tool: 'inspect', brush: 'troll', brushVal: 1, sel: null, swapFrom: null,
      toggles: board.toggles ? new Set(board.toggles.map(t => t.id)) : null, on: !!board.activation, walk: null, hidden: false,
    };
    const rules = board.rules || undefined;
    let ev = null, mb = null, activation = null;
    const wrap = el('div', { class: 'dd-example dd-card' });
    const boardHost = el('div', { class: 'dd-example-board' });
    const panel = el('div', { class: 'dd-example-panel', 'aria-live': 'polite' });
    const msg = el('p', { class: 'dd-path-msg', hidden: true, role: 'status' });
    const controls = el('div', { class: 'dd-example-controls' });

    function curActivation() {
      if (S.walk) return S.walk.session.act;
      if (!S.on && !S.toggles) return C.activationOf(S.book, board, 'none');
      if (S.toggles) return C.activationOf(S.book, board, S.toggles);
      return C.activationOf(S.book, board, 'all');
    }
    function evaluate() { activation = curActivation(); ev = DDe.evaluate(S.book, { rules, activation }); if (S.walk) S.walk.session.ev = ev; }
    function cellState(i) {
      const st = { mark: 0 };
      const w = S.walk;
      if (w) {
        const pos = w.session.cells.indexOf(i);
        st.entrance = i === w.session.entrance; st.exit = i === w.session.exit;
        if (pos >= 0) { st.pos = pos; st.prev = pos > 0 ? w.session.cells[pos - 1] : -1; st.next = pos < w.session.cells.length - 1 ? w.session.cells[pos + 1] : -1; st.head = pos === w.session.cells.length - 1; st.showPos = true; }
      }
      return st;
    }
    function explain(i) {
      S.sel = i;
      mb.setSelected(i);
      const ex = DDe.explainCell(ev, i);
      U.clear(panel);
      const holder = el('div', { class: 'dd-explain' });
      DDUI.explain.render(holder, { i, finalState: ex.finalState, lines: ex.lines, highlight: ex.highlight }, { book: S.book, goTo: j => { mb.setSelected(j); explain(j); }, openRule: id => DDUI.codex.open(id) });
      const links = S.book.tunnelLinks().links;
      if (links.has(i)) {
        const p = links.get(i);
        holder.appendChild(el('p', { class: 'dd-hint-text' }, 'Linked Tunnel: ', el('button', { class: 'dd-chip', type: 'button', on: { click: () => explain(p) } }, el('span', { class: 'dd-ico', html: U.svg('tunnel') }), el('span', { class: 'dd-chip-t', text: S.book.topo.label(S.book.topo.cell(p)) }))));
      }
      panel.appendChild(holder);
      mb.setHighlights(ex.highlight);
    }
    function refresh(keepSel) {
      evaluate();
      mb.refresh();
      if (keepSel !== false && S.sel != null) explain(S.sel);
    }
    function swap(a, b) {
      const t = S.book.types[a], v = S.book.vals[a];
      S.book.types[a] = S.book.types[b]; S.book.vals[a] = S.book.vals[b]; S.book.types[b] = t; S.book.vals[b] = v;
      DDUI.audio.play('click');
    }
    function onClick(i, e, nav) {
      if (S.walk) {
        if (!nav) walkStep(i);
        return explain(i);
      }
      if (nav) return explain(i);
      if (S.tool === 'paint') { S.book.set(i, S.brush, S.brushVal); S.walk = null; refresh(false); return explain(i); }
      if (S.tool === 'swap') {
        if (S.swapFrom == null) { S.swapFrom = i; mb.cellEl(i).classList.add('swap-from'); msg.hidden = false; msg.textContent = 'Now click the cell to swap it with.'; return; }
        const a = S.swapFrom; S.swapFrom = null; mb.cellEl(a).classList.remove('swap-from'); msg.hidden = true;
        if (a !== i) swap(a, i);
        return refresh();
      }
      explain(i);
    }
    function build() {
      if (mb) mb.destroy();
      evaluate();
      mb = DDUI.createMiniBoard(boardHost, { book: S.book, cellState, stateOf: i => (S.hidden ? null : ev.state[i]), onClick, onSwap: (a, b) => { swap(a, b); refresh(); } });
      mb.refresh();
    }

    // ── Walk it (local PathSession demo) ────────────────────────
    const MOVE_TEXT = { step: 'Step.', bridge: 'Bridge hop!', tunnel: 'Tunnel jump!', 'mask-enter': 'Mask: into the creature chain.', 'mask-chain': 'Mask: along the chain.', 'mask-exit': 'Mask: out of the chain.', dragon: 'Sword: the Dragon is slain.' };
    function startWalk() {
      const w = board.walk;
      S.book = C.buildBook(board, DDe);
      S.walk = { session: new DDe.PathSession(S.book, { entrance: C.idxOf(S.book, w.from), exit: C.idxOf(S.book, w.to), rules }), auto: null };
      S.tool = 'inspect'; build(); refresh(false);
      say('You stand on the entrance. Click an adjacent cell — special moves (hop, jump, mask) work when you stand on the right cell.');
      renderControls();
    }
    function stopWalk() { if (S.walk && S.walk.auto) clearInterval(S.walk.auto); S.walk = null; S.book = C.buildBook(board, DDe); build(); refresh(false); msg.hidden = true; renderControls(); }
    function say(t, cls) { msg.hidden = !t; msg.textContent = t || ''; msg.className = 'dd-path-msg' + (cls ? ' ' + cls : ''); }
    function walkStep(i) {
      const s = S.walk.session;
      const r = s.tryStep(i);
      if (r.ok) {
        say((MOVE_TEXT[r.move.type] || 'Step.') + (s.complete ? ' You reached the exit!' : ''), r.move.type !== 'step' ? 'special' : null);
        DDUI.audio.play(r.move.type === 'step' ? 'step' : 'special');
        refresh();
      } else {
        say(r.deadEnd ? '☠ Dead end: ' + r.reason : r.reason, 'dead');
        const c = mb.cellEl(i); if (c) { c.classList.remove('bad'); void c.offsetWidth; c.classList.add('bad'); }
        DDUI.audio.play('deadEnd');
      }
    }
    function playRoute() {
      if (!S.walk) startWalk();
      const path = board.walk.path.map(k => C.idxOf(S.book, k));
      S.walk.session.reset(); refresh(false);
      let k = 1;
      clearInterval(S.walk.auto);
      S.walk.auto = setInterval(() => {
        if (k >= path.length || !S.walk) { if (S.walk) clearInterval(S.walk.auto); return; }
        walkStep(path[k++]);
      }, U.reducedMotion() ? 60 : 650);
    }

    function renderControls() {
      U.clear(controls);
      const row = el('div', { class: 'dd-tgroup' });
      if (board.toggles) {
        for (const t of board.toggles) {
          const cb = el('input', { type: 'checkbox' }); cb.checked = S.toggles.has(t.id); cb.disabled = !!S.walk;
          cb.addEventListener('change', () => { cb.checked ? S.toggles.add(t.id) : S.toggles.delete(t.id); refresh(); });
          row.appendChild(el('label', { class: 'dd-check' }, cb, t.label));
        }
      } else if (board.activation) {
        const cb = el('input', { type: 'checkbox' }); cb.checked = S.on; cb.disabled = !!S.walk;
        cb.addEventListener('change', () => { S.on = cb.checked; refresh(); });
        row.appendChild(el('label', { class: 'dd-check' }, cb, 'The path has reached the item (activation on)'));
      }
      const hide = el('input', { type: 'checkbox' }); hide.checked = S.hidden;
      hide.addEventListener('change', () => { S.hidden = hide.checked; mb.refresh(); });
      row.appendChild(el('label', { class: 'dd-check' }, hide, 'Hide states (quiz yourself)'));
      controls.appendChild(row);

      const tools = el('div', { class: 'dd-tgroup', role: 'group', 'aria-label': 'Experiment tools' });
      const tb = (id, label, title) => tools.appendChild(el('button', { class: 'dd-tbtn', type: 'button', 'aria-pressed': String(S.tool === id), title, disabled: !!S.walk, text: label, on: { click: () => { S.tool = id; S.swapFrom = null; renderControls(); } } }));
      tb('inspect', '🔎 Inspect', 'Click a cell to see why it is safe or deadly');
      tb('paint', '🖌 Place', 'Click a cell to place the chosen piece');
      tb('swap', '⇄ Swap', 'Click two cells to swap them (or drag one onto another)');
      tools.appendChild(el('button', { class: 'dd-tbtn', type: 'button', text: '↺ Reset', title: 'Back to the original example', on: { click: () => { stopWalk(); S.book = C.buildBook(board, DDe); S.sel = null; S.on = !!board.activation; if (board.toggles) S.toggles = new Set(board.toggles.map(t => t.id)); build(); refresh(false); U.clear(panel); renderControls(); } } }));
      if (board.walk) {
        tools.appendChild(el('button', { class: 'dd-tbtn', type: 'button', 'aria-pressed': String(!!S.walk), text: S.walk ? '✕ Stop exploring' : '🧭 Walk it', title: 'Try the path rules yourself on this board', on: { click: () => (S.walk ? stopWalk() : startWalk()) } }));
        if (S.walk) {
          tools.appendChild(el('button', { class: 'dd-tbtn', type: 'button', text: '▶ Show me', on: { click: playRoute } }));
          tools.appendChild(el('button', { class: 'dd-tbtn', type: 'button', text: '↩ Undo', on: { click: () => { S.walk.session.undo(1); refresh(); say(''); } } }));
        }
      }
      controls.appendChild(tools);
      if (S.tool === 'paint' && !S.walk) controls.appendChild(palette());
    }
    function palette() {
      const box = el('div', { class: 'dd-palette dd-palette-inline' });
      const used = new Set();
      for (const row of board.cells) for (const c of row) used.add(Array.isArray(c) ? 'number' : c);
      const ids = new Set(['empty']);
      for (const id of used) ids.add(id);
      for (const t of DDe.registry.TYPE_LIST) if (['monster', 'special', 'weakling'].includes(t.category) && ids.size < 18) ids.add(t.id);
      for (const id of ids) box.appendChild(el('button', { class: 'dd-pal', type: 'button', 'aria-pressed': String(S.brush === id), title: DDe.registry.byId(id).name, on: { click: () => { S.brush = id; renderControls(); } } }, U.icon(id)));
      if (S.brush === 'number') for (let n = 0; n <= 8; n++) box.appendChild(el('button', { class: 'dd-pal num', type: 'button', 'aria-pressed': String(S.brushVal === n), text: String(n), on: { click: () => { S.brushVal = n; renderControls(); } } }));
      return box;
    }

    wrap.append(el('p', { class: 'dd-example-cap', text: board.caption }),
      el('div', { class: 'dd-example-rules dd-hint-text' }, 'Rules active in this example: ', ...(rules ? rules : DDe.ALL_RULE_IDS).map(r => el('span', { class: 'dd-tag dim', title: ruleName(r), text: typeof r === 'number' ? '#' + r : r }))),
      boardHost, msg, controls, panel);
    build();
    renderControls();
    if (board.focus) { const idx = C.idxOf(S.book, board.focus); mb.setSelected(idx); explain(idx); }
    else panel.appendChild(el('p', { class: 'dd-hint-text', text: 'Click any cell to see exactly why it is safe, deadly or impassable.' }));
    return { el: wrap, destroy() { if (S.walk && S.walk.auto) clearInterval(S.walk.auto); if (mb) mb.destroy(); } };
  }

  // ── Entry view ──────────────────────────────────────────────────
  function renderEntry(root, e) {
    U.clear(root);
    for (const x of examples) x.destroy();
    examples = [];
    store.discover(e.rule);
    const act = activeRules().includes(e.rule);
    const mastery = store.masteryOf(e.rule);
    root.appendChild(el('div', { class: 'dd-entry-head' },
      el('div', null, el('span', { class: 'dd-tag', text: (typeof e.rule === 'number' ? 'Rule ' + e.rule : 'Local rule') }), ' ', el('span', { class: 'dd-tag dim', text: C.CATEGORIES[e.category] }), ' ',
        el('span', { class: 'dd-tag dim', text: 'scope: ' + e.scope }), act ? el('span', { class: 'dd-tag ok', text: ' ● in your current dungeon' }) : null, mastery ? el('span', { class: 'dd-tag ' + (store.isMastered(e.rule) ? 'ok' : 'dim'), text: store.isMastered(e.rule) ? '★ mastered' : mastery + '/' + store.MASTERY_SOLVES + ' clean solves' }) : null),
      el('h2', { class: 'dd-entry-title', text: e.title }), illustration(e.illus || [])));
    root.appendChild(el('p', { class: 'dd-entry-summary', text: e.summary }));
    const ul = el('ul', { class: 'dd-entry-details' });
    for (const d of e.details) ul.appendChild(el('li', { text: d }));
    root.appendChild(ul);
    if (e.related && e.related.length) {
      const rel = el('div', { class: 'dd-tray-row', style: { margin: '.6rem 0' } }, el('span', { class: 'dd-tray-title', text: 'Related rules' }));
      for (const r of e.related) rel.appendChild(el('button', { class: 'dd-chip', type: 'button', on: { click: () => open(r) } }, U.ruleIcon(r), el('span', { class: 'dd-chip-t', text: ruleName(r) })));
      root.appendChild(rel);
    }
    root.appendChild(el('h3', { class: 'dd-hint-text', text: 'Live examples — evaluated by the real engine' }));
    e.boards.forEach((b, bi) => { const x = exampleView(e, b, bi); examples.push(x); root.appendChild(x.el); });
    const idx = C.ids().indexOf(e.id);
    const prev = C.ENTRIES[idx - 1], next = C.ENTRIES[idx + 1];
    root.appendChild(el('div', { class: 'dd-row-end', style: { justifyContent: 'space-between' } },
      prev ? el('button', { class: 'btn btn-back btn-sm', type: 'button', text: '← ' + (typeof prev.rule === 'number' ? prev.rule : prev.rule) + ' · ' + prev.title, on: { click: () => open(prev.rule) } }) : el('span'),
      next ? el('button', { class: 'btn btn-back btn-sm', type: 'button', text: (typeof next.rule === 'number' ? next.rule : next.rule) + ' · ' + next.title + ' →', on: { click: () => open(next.rule) } }) : el('span')));
  }

  function render() {
    const root = $('screen-codex');
    U.clear(root);
    const search = el('input', { type: 'search', class: 'dd-search', placeholder: 'Search rules, creatures, terms…', 'aria-label': 'Search the codex', value: F.q });
    const filters = el('div', { class: 'dd-pills', role: 'group', 'aria-label': 'Filter' });
    const pill = (label, on, fn) => filters.appendChild(el('button', { class: 'dd-pill', type: 'button', 'aria-pressed': String(on), text: label, on: { click: fn } }));
    pill('All', F.cat === 'all' && !F.active && !F.recent, () => { F.cat = 'all'; F.active = false; F.recent = false; render(); });
    for (const [k, v] of Object.entries(C.CATEGORIES)) pill(v, F.cat === k, () => { F.cat = k; render(); });
    pill('● Active rules', F.active, () => { if (!activeRules().length) U.toast('Open a dungeon first — its rules then show up here.', 'warn'); F.active = !F.active; render(); });
    pill('★ Recently discovered', F.recent, () => { F.recent = !F.recent; render(); });
    const nav = el('div', { class: 'dd-rulenav', role: 'navigation', 'aria-label': 'Rule numbers' });
    const list = el('div', { class: 'dd-codex-list', role: 'list' });
    const view = el('article', { class: 'dd-codex-view dd-card', 'aria-live': 'polite' });
    const shown = C.ENTRIES.filter(matches);
    const disc = new Set(store.discoveredList());
    for (const e of C.ENTRIES) {
      const ok = shown.includes(e);
      nav.appendChild(el('button', { class: 'dd-rn-btn' + (ok ? '' : ' dim') + (F.sel === e.id ? ' cur' : '') + (disc.has(String(e.id)) ? ' seen' : ''), type: 'button', title: ruleName(e.rule), 'aria-label': ruleName(e.rule) + (ok ? '' : ' (filtered out)'), 'aria-current': F.sel === e.id ? 'true' : 'false', text: String(e.id), on: { click: () => open(e.rule) } }));
    }
    for (const e of shown) {
      list.appendChild(el('button', { class: 'dd-codex-item' + (F.sel === e.id ? ' cur' : ''), type: 'button', role: 'listitem', on: { click: () => open(e.rule) } }, U.ruleIcon(e.rule), el('span', null, el('b', { text: (typeof e.id === 'number' ? e.id : e.id) + ' · ' + e.title }), el('small', { text: C.CATEGORIES[e.category] + ' · ' + e.scope })), disc.has(String(e.id)) ? el('i', { class: 'seen', title: 'discovered' }) : null));
    }
    if (!shown.length) list.appendChild(el('p', { class: 'dd-hint-text', text: 'No rule matches. Try another word or clear the filters.' }));
    const recent = store.discoveredList().slice(0, 6).map(x => (isNaN(+x) ? x : +x)).filter(r => C.byRule(r));
    root.appendChild(el('div', { class: 'dd-codex' },
      el('div', { class: 'dd-screen-head' }, el('h2', { text: 'Rules Codex' }), el('button', { class: 'btn btn-back btn-sm', type: 'button', text: '← Menu', on: { click: () => DDUI.go('menu') } }),
        el('p', { text: 'All 25 rules and both local rules, explained in plain words with boards you can poke at.' })),
      el('div', { class: 'dd-codex-bar' }, search, filters),
      nav,
      recent.length ? el('div', { class: 'dd-tray-row' }, el('span', { class: 'dd-tray-title', text: 'Recently discovered' }), ...recent.map(r => el('button', { class: 'dd-chip', type: 'button', on: { click: () => open(r) } }, U.ruleIcon(r), el('span', { class: 'dd-chip-t', text: ruleName(r) })))) : null,
      el('div', { class: 'dd-codex-main' }, list, view)));
    search.addEventListener('input', U.debounce(() => { F.q = search.value; const pos = search.selectionStart; render(); const s = $('screen-codex').querySelector('.dd-search'); s.focus(); try { s.setSelectionRange(pos, pos); } catch (e) { /* ignore */ } }, 180));
    if (F.sel == null || !C.byRule(F.sel)) F.sel = shown.length ? shown[0].id : C.ENTRIES[0].id;
    const cur = C.byRule(F.sel) || C.ENTRIES[0];
    renderEntry(view, cur);
  }

  function open(rule) {
    const e = C.byRule(rule);
    if (!e) return;
    F.sel = e.id;
    if (DDUI.currentScreen() !== 'codex') { DDUI.go('codex', { rule: e.id }); return; }
    render();
    const v = $('screen-codex').querySelector('.dd-codex-view'); if (v) v.scrollIntoView({ block: 'start', behavior: U.reducedMotion() ? 'auto' : 'smooth' });
  }

  DDUI.screens.codex = {
    show(p) {
      if (p && p.rule != null) { const e = C.byRule(p.rule); if (e) F.sel = e.id; }
      render(); U.status('Rules codex');
    },
    hide() { for (const x of examples) x.destroy(); examples = []; },
  };
  DDUI.codex = { open, applySettings() { if (DDUI.currentScreen() === 'codex') render(); } };
})();
