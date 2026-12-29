/* Dead End Codex UI — sandbox: a 7×7 test board. Place any piece, see the engine's verdict live, click a cell for the full
 * explanation, switch rules on and off, choose page parity (it matters for the Mimic) and simulate path-triggered items. */
(function () {
  'use strict';
  const DDUI = window.DDUI;
  const U = DDUI.util;
  const el = U.el, $ = U.$;
  const SAVE = 'dungeon_sandbox';
  const N = 7;
  const LAYOUTS = {
    right: { label: 'Right-hand page (odd)', pages: 1, firstPage: 1, note: 'A lone odd page: the Mimic looks LEFT.' },
    left: { label: 'Left-hand page (even)', pages: 1, firstPage: 2, note: 'A lone even page: the Mimic looks RIGHT.' },
    spread: { label: 'Facing spread (2 pages)', pages: 2, firstPage: 2, note: 'Pages 2 | 3 with a gutter in the middle.' },
    leaf: { label: 'One leaf (front | back)', pages: 2, firstPage: 1, note: 'Page 1 (front) | page 2 (back): the dashed edge is the free edge — Tunnels pair across it.' },
  };
  const GROUPS = [['Monsters', 'monster'], ['Special creatures', 'special'], ['Weaklings', 'weakling'], ['Terrain', 'terrain'], ['Items', 'item'], ['Boss', 'boss']];
  const PATH_ITEMS = { bow: 'bows', molotov: 'molotovs', dragon: 'swordKills' };
  const WEAPON = { bazooka: 'bazooka', tweezers: 'tweezers', excalibur: 'excalibur' };

  const S = { layout: 'right', book: null, tool: 'place', brush: 'troll', val: 1, sel: null, rules: new Set(), reveal: true, act: { bows: new Set(), molotovs: new Set(), swordKills: new Set(), weapons: new Set() } };
  let mb = null, ev = null;

  function newBook(layout) {
    const L = LAYOUTS[layout];
    const book = new DD.Book({ pages: L.pages, rows: N, cols: N, firstPage: L.firstPage, local: {} });
    return book;
  }
  function applyLocal() {
    const t = S.book.topo;
    S.book.local = { medusaSpreads: S.rules.has('L1') ? Array.from(new Set(Array.from({ length: t.pages }, (_, k) => t.spreadIndexOfPage(t.firstPage + k)))) : [], bossPage: S.rules.has('L2') ? t.lastPage : null };
  }
  function save() {
    try { localStorage.setItem(SAVE, JSON.stringify({ layout: S.layout, cells: S.book.encode(), rules: Array.from(S.rules), reveal: S.reveal })); } catch (e) { /* ignore */ }
  }
  function load() {
    S.rules = new Set(DD.ALL_RULE_IDS);
    S.book = newBook(S.layout);
    try {
      const j = JSON.parse(localStorage.getItem(SAVE));
      if (j && LAYOUTS[j.layout]) {
        S.layout = j.layout; S.book = newBook(j.layout);
        if (typeof j.cells === 'string' && j.cells.length === S.book.n) { const b = DD.Book.decode({ pages: S.book.topo.pages, rows: N, cols: N, firstPage: S.book.topo.firstPage }, j.cells); S.book.types.set(b.types); S.book.vals.set(b.vals); }
        if (Array.isArray(j.rules)) S.rules = new Set(j.rules);
        S.reveal = j.reveal !== false;
        return;
      }
    } catch (e) { /* use defaults */ }
    // a friendly starter board
    const at = (r, c) => S.book.topo.idx({ page: S.book.topo.firstPage, row: r, column: c });
    S.book.set(at(2, 2), 'ogre'); S.book.set(at(2, 3), 'mimic'); S.book.set(at(4, 4), 'torch'); S.book.set(at(4, 6), 'shadow'); S.book.set(at(6, 3), 'number', 1); S.book.set(at(6, 4), 'goblin'); S.book.set(at(3, 6), 'lava'); S.book.set(at(3, 5), 'goblin');
  }

  function evaluate() {
    applyLocal();
    // drop activations whose cell no longer holds the matching piece
    for (const [type, key] of Object.entries(PATH_ITEMS)) for (const i of Array.from(S.act[key])) if (S.book.idAt(i) !== type) S.act[key].delete(i);
    const present = new Set(); for (let i = 0; i < S.book.n; i++) present.add(S.book.idAt(i));
    for (const w of Array.from(S.act.weapons)) if (!present.has(w)) S.act.weapons.delete(w);
    ev = DD.evaluate(S.book, { rules: S.rules, activation: { bows: Array.from(S.act.bows), molotovs: Array.from(S.act.molotovs), swordKills: Array.from(S.act.swordKills), weapons: Array.from(S.act.weapons) } });
  }

  function mount() {
    const root = $('screen-sandbox');
    U.clear(root);
    evaluate();
    const boardHost = el('div', { class: 'dd-sandbox-board' });
    const side = el('div', { class: 'dd-sandbox-side' });
    const palette = el('div', { class: 'dd-palette' });
    const explainBox = el('div', { class: 'dd-explain dd-ins-card', 'aria-live': 'polite' });
    const cellBox = el('div', { class: 'dd-ins-card' });

    // layout / parity
    const layoutRow = el('div', { class: 'dd-pills', role: 'group', 'aria-label': 'Board layout and parity' });
    for (const [k, L] of Object.entries(LAYOUTS)) layoutRow.appendChild(el('button', { class: 'dd-pill', type: 'button', 'aria-pressed': String(S.layout === k), text: L.label, title: L.note, on: { click: () => switchLayout(k) } }));
    const tools = el('div', { class: 'dd-tgroup', role: 'group', 'aria-label': 'Sandbox tools' },
      ...[['place', '🖌 Place', 'Click a cell to place the chosen piece'], ['inspect', '🔎 Inspect', 'Click a cell to explain it'], ['erase', '⌫ Erase', 'Click a cell to empty it']].map(([id, label, title]) => el('button', { class: 'dd-tbtn', type: 'button', 'aria-pressed': String(S.tool === id), title, text: label, on: { click: () => { S.tool = id; mount(); } } })),
      el('button', { class: 'dd-tbtn', type: 'button', text: '🎲 Randomise', on: { click: randomise } }),
      el('button', { class: 'dd-tbtn', type: 'button', text: '🧹 Clear', on: { click: () => { S.book.types.fill(0); S.book.vals.fill(0); S.act = { bows: new Set(), molotovs: new Set(), swordKills: new Set(), weapons: new Set() }; S.sel = null; refresh(); } } }),
      el('label', { class: 'dd-check', style: { margin: 0 } }, (() => { const c = el('input', { type: 'checkbox' }); c.checked = S.reveal; c.addEventListener('change', () => { S.reveal = c.checked; mb.refresh(); save(); }); return c; })(), 'Reveal states'));

    // palette
    for (const [label, cat] of GROUPS) {
      const row = el('div', { class: 'dd-pal-row' }, el('span', { class: 'dd-tray-title', text: label }));
      for (const t of DD.registry.TYPE_LIST.filter(x => x.category === cat && (cat !== 'terrain' || x.id !== 'empty'))) {
        const b = el('button', { class: 'dd-pal', type: 'button', 'aria-pressed': String(S.brush === t.id), title: t.name + ' — ' + t.tip, 'aria-label': t.name, on: { click: () => { S.brush = t.id; S.tool = 'place'; mount(); } } }, U.icon(t.id));
        if (t.id === 'number') b.appendChild(el('span', { class: 'dd-num', text: String(S.val) }));
        row.appendChild(b);
      }
      palette.appendChild(row);
    }
    const numRow = el('div', { class: 'dd-pal-row' }, el('span', { class: 'dd-tray-title', text: 'Number value' }));
    for (let n = 0; n <= 8; n++) numRow.appendChild(el('button', { class: 'dd-pal num', type: 'button', 'aria-pressed': String(S.val === n && S.brush === 'number'), text: String(n), on: { click: () => { S.brush = 'number'; S.val = n; S.tool = 'place'; mount(); } } }));
    palette.appendChild(numRow);

    // rules
    const rules = el('div', { class: 'dd-rule-checks' });
    for (const id of DD.ALL_RULE_IDS) {
      const cb = el('input', { type: 'checkbox' }); cb.checked = S.rules.has(id);
      cb.addEventListener('change', () => { cb.checked ? S.rules.add(id) : S.rules.delete(id); refresh(); });
      rules.appendChild(el('label', { class: cb.checked ? 'on' : '' }, cb, U.ruleIcon(id), el('span', { text: id + ' · ' + U.ruleTitle(id) })));
    }
    const rulesBox = el('details', { class: 'dd-ins-card' }, el('summary', { text: 'Rules switched on (' + S.rules.size + ' / ' + DD.ALL_RULE_IDS.length + ')' }),
      el('div', { class: 'dd-ins-actions' }, el('button', { class: 'btn btn-sm', type: 'button', text: 'All on', on: { click: () => { S.rules = new Set(DD.ALL_RULE_IDS); mount(); } } }), el('button', { class: 'btn btn-sm', type: 'button', text: 'All off', on: { click: () => { S.rules = new Set(); mount(); } } }),
        el('button', { class: 'btn btn-sm', type: 'button', text: 'Basics only', on: { click: () => { S.rules = new Set([1, 2, 14, 15, 16]); mount(); } } })), rules);
    rulesBox.open = !!S.rulesOpen;
    rulesBox.addEventListener('toggle', () => { S.rulesOpen = rulesBox.open; });

    side.append(cellBox, explainBox);
    root.appendChild(el('div', { class: 'dd-panel' },
      el('div', { class: 'dd-screen-head' }, el('h2', { text: 'Sandbox' }), el('button', { class: 'btn btn-back btn-sm', type: 'button', text: '← Menu', on: { click: () => DDUI.go('menu') } }),
        el('p', { text: '7×7 test board. The engine judges every cell as you build. Click a cell to read exactly why it is safe, deadly or impassable.' })),
      el('div', { class: 'dd-card' }, layoutRow, el('p', { class: 'dd-hint-text', text: LAYOUTS[S.layout].note }), tools),
      el('div', { class: 'dd-sandbox-main' }, el('div', null, boardHost, el('div', { class: 'dd-state-legend' }, el('span', null, el('i', { class: 'st-safe' }), '✓ safe'), el('span', null, el('i', { class: 'st-deadly' }), '✗ deadly'), el('span', null, el('i', { class: 'st-imp' }), '▣ impassable')), palette), side),
      rulesBox));

    mb = DDUI.createMiniBoard(boardHost, {
      book: S.book, stateOf: i => (S.reveal ? ev.state[i] : null), cellState: () => ({ mark: 0 }), maxCell: 56,
      onClick: (i, e, nav) => {
        if (!nav && S.tool === 'place') place(i, S.brush);
        else if (!nav && S.tool === 'erase') place(i, 'empty');
        select(i);
      },
      onContext: i => { place(i, 'empty'); select(i); },
    });
    mb.refresh();
    if (S.sel != null) select(S.sel);
    renderCell(cellBox); renderExplain(explainBox);
    S.refs = { cellBox, explainBox };
  }

  function place(i, id) {
    S.book.set(i, id, S.val);
    refresh();
    DDUI.audio.play('click');
  }
  function refresh() {
    evaluate(); mb.refresh(); save();
    if (S.sel != null) select(S.sel); else if (S.refs) { renderCell(S.refs.cellBox); renderExplain(S.refs.explainBox); }
    const sum = document.querySelector('#screen-sandbox details summary'); if (sum) sum.textContent = 'Rules switched on (' + S.rules.size + ' / ' + DD.ALL_RULE_IDS.length + ')';
  }
  function select(i) {
    S.sel = i; mb.setSelected(i);
    renderCell(S.refs.cellBox); renderExplain(S.refs.explainBox);
  }
  function switchLayout(k) {
    if (k === S.layout) return;
    const old = S.book, nb = newBook(k), ot = old.topo, nt = nb.topo;
    // keep contents by (page position, row, column)
    for (let p = 0; p < Math.min(ot.pages, nt.pages); p++) for (let r = 1; r <= N; r++) for (let c = 1; c <= N; c++) {
      const a = ot.idx({ page: ot.firstPage + p, row: r, column: c }), b = nt.idx({ page: nt.firstPage + p, row: r, column: c });
      nb.types[b] = old.types[a]; nb.vals[b] = old.vals[a];
    }
    S.layout = k; S.book = nb; S.sel = null; S.act = { bows: new Set(), molotovs: new Set(), swordKills: new Set(), weapons: new Set() };
    mount(); save();
  }
  function randomise() {
    const rnd = U.mulberry32((Date.now() & 0xfffffff) ^ 0x9e3779b);
    const pool = DD.registry.TYPE_LIST.filter(t => t.id !== 'empty' && t.category !== 'boss' && !['bazooka', 'tweezers', 'excalibur'].includes(t.id));
    const weighted = pool.concat(pool.filter(t => ['spikes', 'rubble', 'goblin', 'troll', 'skeleton', 'number', 'moss'].includes(t.id)));
    for (let i = 0; i < S.book.n; i++) {
      if (rnd() < 0.42) { const t = weighted[Math.floor(rnd() * weighted.length)]; S.book.set(i, t.id, Math.floor(rnd() * 5)); } else S.book.set(i, 'empty');
    }
    S.act = { bows: new Set(), molotovs: new Set(), swordKills: new Set(), weapons: new Set() };
    S.sel = null; refresh(); U.live('Board randomised');
  }

  function renderCell(box) {
    U.clear(box);
    box.appendChild(el('h3', null, '🔎 Selected cell'));
    if (S.sel == null) { box.appendChild(el('p', { class: 'dd-hint-text', text: 'Pick a cell on the board.' })); return; }
    const i = S.sel, d = DDUI.cellView.describe(S.book, i), info = ev.info(i);
    box.appendChild(el('div', { class: 'dd-ins-cell' }, U.icon(d.id), el('div', null, el('strong', { text: d.name }), el('code', { text: d.coords }), el('div', null, el('span', { class: 'dd-verdict ' + info.finalState, text: info.finalState })))));
    box.appendChild(el('p', { class: 'dd-ins-tip', text: d.tip }));
    const id = S.book.idAt(i);
    const toggle = (label, on, fn) => { const cb = el('input', { type: 'checkbox' }); cb.checked = on; cb.addEventListener('change', () => { fn(cb.checked); refresh(); }); return el('label', { class: 'dd-check' }, cb, label); };
    if (PATH_ITEMS[id]) {
      const set = S.act[PATH_ITEMS[id]];
      const label = id === 'bow' ? 'The path has reached this Bow (it fires)' : id === 'molotov' ? 'The path has reached this Molotov (it burns)' : 'A Sword on the path slew this Dragon';
      box.appendChild(toggle(label, set.has(i), on => (on ? set.add(i) : set.delete(i))));
    }
    if (WEAPON[id]) box.appendChild(toggle('The path collected the ' + d.name, S.act.weapons.has(id), on => (on ? S.act.weapons.add(id) : S.act.weapons.delete(id))));
    if (id === 'sword' || id === 'mask') box.appendChild(el('p', { class: 'dd-hint-text', text: id === 'sword' ? 'The Sword acts on Dragons the path walks through: select a Dragon to mark it slain.' : 'The Mask is a movement ability; it does not change cell states. See the codex “walk it” demo.' }));
    const tp = S.book.tunnelLinks().links;
    if (tp.has(i)) box.appendChild(el('p', { class: 'dd-hint-text' }, 'Linked Tunnel: ', el('button', { class: 'dd-chip', type: 'button', on: { click: () => select(tp.get(i)) } }, U.icon('tunnel'), el('span', { class: 'dd-chip-t', text: DDUI.cellView.coords(S.book, tp.get(i)) }))));
  }
  function renderExplain(box) {
    U.clear(box);
    box.appendChild(el('h3', null, '📖 Why?'));
    if (S.sel == null) { box.appendChild(el('p', { class: 'dd-hint-text', text: 'Click a cell to read the engine’s explanation.' })); mb && mb.setHighlights(null); return; }
    const ex = DD.explainCell(ev, S.sel);
    const holder = el('div');
    DDUI.explain.render(holder, { i: S.sel, finalState: ex.finalState, lines: ex.lines, highlight: ex.highlight }, { book: S.book, goTo: select, openRule: id => DDUI.codex.open(id) });
    box.appendChild(holder);
    if (mb) mb.setHighlights(ex.highlight);
  }

  DDUI.screens.sandbox = {
    show() { if (!S.book) load(); mount(); U.status('Sandbox'); },
    hide() { if (mb) { mb.destroy(); mb = null; } },
  };
})();
