/* Dead End Codex UI — compact book for the sandbox and the codex examples (1–2 pages, no paging).
 * Unlike the puzzle view these boards DO show evaluated states, because the player is experimenting with the rules. */
(function () {
  'use strict';
  const DDUI = window.DDUI = window.DDUI || {};
  const U = DDUI.util;

  /**
   * opts: {book, stateOf(i)->0|1|2|null, cellState(i)->{mark,..}, onClick(i,e), onHover(i|null), onSwap(from,to), maxCell, minCell, rowNums, hideCols}
   * The pages of the book are drawn side by side (book.topo.firstPage even + 2 pages = a real spread).
   */
  function createMiniBoard(host, opts) {
    const book = opts.book, topo = book.topo, cols = topo.cols, rows = topo.rows;
    const pages = [];
    for (let p = topo.firstPage; p <= topo.lastPage; p++) pages.push(p);
    const S = { sel: null, hover: null, causes: new Set(), prot: new Set(), nb: [], hl: [], cellPx: 40 };
    const built = new Map();
    host.classList.add('dd-mini');
    U.clear(host);
    const bookEl = U.el('div', { class: 'dd-book dd-mini-book' + (pages.length === 1 ? ' single' : '') });
    const slotA = U.el('div', { class: 'dd-slot' }), slotB = U.el('div', { class: 'dd-slot' });
    bookEl.append(slotA);
    if (pages.length > 1) bookEl.append(slotB);
    host.appendChild(bookEl);
    const STATE_CLASS = ['st-safe', 'st-deadly', 'st-imp'];

    function cellState(i) { return opts.cellState ? opts.cellState(i) : {}; }
    function applyEval(el, i) {
      const s = opts.stateOf ? opts.stateOf(i) : null;
      el.classList.remove(...STATE_CLASS);
      if (s != null) el.classList.add(STATE_CLASS[s]);
      el.dataset.st = s == null ? '' : ['safe', 'deadly', 'impassable'][s];
    }
    function build() {
      built.clear(); U.clear(slotA); U.clear(slotB);
      pages.forEach((p, k) => {
        const slot = pages.length === 1 ? (topo.getPageSide(p) === 'left' ? 'l' : 'r') : (k === 0 ? 'l' : 'r');
        const adj = pages.length > 1 ? pages[1 - k] : null;
        const pg = DDUI.pageView.buildPage(book, p, { slot, adjPage: adj, cellState, rowNums: opts.rowNums !== false, tag: opts.pageTag ? opts.pageTag(p) : undefined });
        built.set(p, pg);
        (k === 0 ? slotA : slotB).appendChild(pg.el);
      });
      for (const pg of built.values()) {
        const base = (pg.page - topo.firstPage) * topo.pageSize;
        pg.cells.forEach((c, k) => {
          applyEval(c, base + k);
          if (opts.onSwap) c.draggable = true;
        });
      }
      fit();
      ensureRoving();
    }
    const cellEl = i => { const pg = built.get(topo.pageOfIdx(i)); return pg ? pg.cells[i - (pg.page - topo.firstPage) * topo.pageSize] : null; };
    function fit() {
      const w = host.clientWidth || 560;
      const small = w < 420;
      const mo = small ? 20 : 26, mi = 12, frame = small ? 16 : 36, gap = 3;
      const across = pages.length;
      const avail = (w - frame) / across - mo - mi;
      const cell = U.clamp(Math.floor((avail - (cols - 1) * gap) / cols), opts.minCell || 26, opts.maxCell || 52);
      S.cellPx = cell;
      bookEl.style.setProperty('--cols', cols);
      bookEl.style.setProperty('--cell', cell + 'px');
      bookEl.style.setProperty('--gap', gap + 'px');
      bookEl.style.setProperty('--mo', mo + 'px');
      bookEl.style.setProperty('--mi', mi + 'px');
    }
    function ensureRoving() {
      for (const pg of built.values()) for (const c of pg.cells) c.tabIndex = -1;
      const t = S.sel != null ? cellEl(S.sel) : (built.values().next().value || { cells: [] }).cells[0];
      if (t) t.tabIndex = 0;
    }
    function refresh() {
      for (const pg of built.values()) {
        const base = (pg.page - topo.firstPage) * topo.pageSize;
        pg.cells.forEach((c, k) => { DDUI.cellView.update(c, book, base + k, cellState(base + k)); applyEval(c, base + k); });
      }
    }
    function refreshCell(i) { const c = cellEl(i); if (c) { DDUI.cellView.update(c, book, i, cellState(i)); applyEval(c, i); } }

    function clearNb() { for (const e of S.nb) e.classList.remove('nb', 'nb-self'); S.nb = []; }
    function applyFocus() {
      clearNb();
      const f = S.hover != null ? S.hover : S.sel;
      if (f == null) return;
      const self = cellEl(f);
      if (self) { self.classList.add('nb-self'); S.nb.push(self); }
      for (const n of topo.getEightNeighbors(topo.cell(f))) { const e = cellEl(topo.idx(n.cell)); if (e) { e.classList.add('nb'); S.nb.push(e); } }
    }
    function setSelected(i) {
      if (S.sel != null) { const e = cellEl(S.sel); if (e) e.classList.remove('sel'); }
      S.sel = i == null ? null : i;
      if (i != null) { const e = cellEl(i); if (e) e.classList.add('sel'); }
      ensureRoving(); applyFocus();
    }
    function setHighlights(h) {
      for (const e of S.hl) e.classList.remove('cause', 'prot');
      S.hl = [];
      for (const i of (h && h.causes) || []) { const e = cellEl(i); if (e) { e.classList.add('cause'); S.hl.push(e); } }
      for (const i of (h && h.protectors) || []) { const e = cellEl(i); if (e) { e.classList.add('prot'); S.hl.push(e); } }
    }

    bookEl.addEventListener('click', e => { const c = e.target.closest('.dd-cell'); if (c && opts.onClick) opts.onClick(+c.dataset.i, e); });
    bookEl.addEventListener('pointerover', e => { const c = e.target.closest('.dd-cell'); if (c) { S.hover = +c.dataset.i; applyFocus(); if (opts.onHover) opts.onHover(S.hover); } });
    bookEl.addEventListener('pointerout', e => { const c = e.target.closest('.dd-cell'); if (c && !(e.relatedTarget && c.contains(e.relatedTarget))) { S.hover = null; applyFocus(); if (opts.onHover) opts.onHover(null); } });
    bookEl.addEventListener('contextmenu', e => { const c = e.target.closest('.dd-cell'); if (c && opts.onContext) { e.preventDefault(); opts.onContext(+c.dataset.i, e); } });
    bookEl.addEventListener('keydown', e => {
      const c = e.target.closest && e.target.closest('.dd-cell');
      if (!c) return;
      const i = +c.dataset.i;
      const dirs = { ArrowUp: 0, ArrowRight: 1, ArrowDown: 2, ArrowLeft: 3 };
      if (e.key in dirs) {
        const n = topo.neighbor(topo.cell(i), dirs[e.key]);
        if (n && cellEl(topo.idx(n.cell))) { e.preventDefault(); const j = topo.idx(n.cell); setSelected(j); cellEl(j).focus(); if (opts.onClick) opts.onClick(j, e, true); }
      }
    });
    if (opts.onSwap) {
      let from = null;
      bookEl.addEventListener('dragstart', e => { const c = e.target.closest('.dd-cell'); if (!c) return; from = +c.dataset.i; c.classList.add('dragging'); try { e.dataTransfer.setData('text/plain', String(from)); e.dataTransfer.effectAllowed = 'move'; } catch (err) { /* ignore */ } });
      bookEl.addEventListener('dragend', e => { const c = e.target.closest('.dd-cell'); if (c) c.classList.remove('dragging'); for (const x of bookEl.querySelectorAll('.drop')) x.classList.remove('drop'); });
      bookEl.addEventListener('dragover', e => { const c = e.target.closest('.dd-cell'); if (c && from != null) { e.preventDefault(); c.classList.add('drop'); } });
      bookEl.addEventListener('dragleave', e => { const c = e.target.closest('.dd-cell'); if (c) c.classList.remove('drop'); });
      bookEl.addEventListener('drop', e => { const c = e.target.closest('.dd-cell'); if (!c || from == null) return; e.preventDefault(); const to = +c.dataset.i; const f = from; from = null; if (f !== to) opts.onSwap(f, to); });
    }
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(U.debounce(() => { if (host.clientWidth) fit(); }, 60)) : null;
    if (ro) ro.observe(host);
    build();
    return {
      el: host, book, rebuild: build, refresh, refreshCell, setSelected, setHighlights, cellEl, fit,
      getSelected: () => S.sel, destroy() { if (ro) ro.disconnect(); U.clear(host); },
    };
  }

  DDUI.createMiniBoard = createMiniBoard;
})();
