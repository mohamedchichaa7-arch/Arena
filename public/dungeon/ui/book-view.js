/* Dead End Codex UI — the physical book: facing pages, gutter, page turns (CSS 3D), reverse-side "leaf" view,
 * physical-connection glyphs, neighbour highlighting (incl. off-page chips), zoom and pan.
 * Only the visible spread (the pages being turned to/from) is ever in the DOM. Contains NO rule evaluation. */
(function () {
  'use strict';
  const DDUI = window.DDUI = window.DDUI || {};
  const U = DDUI.util;
  const ARROW = { up: '↑', upRight: '↗', right: '→', downRight: '↘', down: '↓', downLeft: '↙', left: '←', upLeft: '↖' };
  const FLIP_MS = 620;

  /**
   * opts: {book, title, cellState(i), settings(), onCellClick(i,e), onCellContext(i,e), onCellDouble(i,e), onHover(i|null),
   *        onTurn(info), onGoTo(i), entrance, exit}
   */
  function createBookView(host, opts) {
    const book = opts.book, topo = book.topo, cols = topo.cols, rows = topo.rows;
    const S = {
      mode: 'spread', page: topo.firstPage, zoom: 1, hand: false, sel: null, hover: null,
      causes: new Set(), prot: new Set(), visible: [], layoutSingle: false,
      nbEls: [], hlEls: [], anim: null, fitCell: 40, cell: 40, destroyed: false,
    };
    const cellsByPage = new Map();
    const settings = () => (opts.settings ? opts.settings() : {}) || {};

    // ── DOM skeleton ───────────────────────────────────────────
    host.classList.add('dd-bv');
    U.clear(host);
    const viewport = U.el('div', { class: 'dd-viewport', tabindex: '-1', 'aria-label': 'The dungeon book' });
    const stage = U.el('div', { class: 'dd-stage' });
    const bookEl = U.el('div', { class: 'dd-book' });
    const slotL = U.el('div', { class: 'dd-slot dd-slot-l' });
    const slotR = U.el('div', { class: 'dd-slot dd-slot-r' });
    const gutterEl = U.el('div', { class: 'dd-gutter', 'aria-hidden': 'true' }, U.el('span', { class: 'dd-seam-label', text: '⇄ free edge of the leaf' }));
    bookEl.append(U.el('div', { class: 'dd-edge dd-edge-l', 'aria-hidden': 'true' }), slotL, slotR, gutterEl, U.el('div', { class: 'dd-edge dd-edge-r', 'aria-hidden': 'true' }));
    stage.appendChild(bookEl);
    viewport.appendChild(stage);
    const tip = U.el('div', { class: 'dd-tip', role: 'tooltip', hidden: true });
    const tray = U.el('div', { class: 'dd-offpage', 'aria-live': 'polite' });

    // navigation bar
    const btnPrev = U.el('button', { class: 'dd-nbtn dd-prev', type: 'button', 'aria-label': 'Previous spread', title: 'Previous spread (PageUp)', text: '◀' });
    const btnNext = U.el('button', { class: 'dd-nbtn dd-next', type: 'button', 'aria-label': 'Next spread', title: 'Next spread (PageDown)', text: '▶' });
    const ind = U.el('span', { class: 'dd-spread-ind', 'aria-live': 'polite' });
    const scrub = U.el('input', { class: 'dd-scrub', type: 'range', min: '0', max: '0', step: '1', 'aria-label': 'Spread slider' });
    const jump = U.el('input', { class: 'dd-jump', type: 'number', min: String(topo.firstPage), max: String(topo.lastPage), 'aria-label': 'Jump to page', placeholder: 'page' });
    const btnGo = U.el('button', { class: 'dd-nbtn dd-go', type: 'button', text: 'Go', title: 'Jump to page' });
    const btnLeaf = U.el('button', { class: 'dd-nbtn dd-leafbtn', type: 'button', 'aria-pressed': 'false', title: 'View the reverse side of this leaf (R)' }, U.icon('leaf-link'), U.el('span', { text: 'Reverse side' }));
    const btnZoomOut = U.el('button', { class: 'dd-nbtn', type: 'button', 'aria-label': 'Zoom out', title: 'Zoom out (−)', text: '−' });
    const zoomInd = U.el('span', { class: 'dd-zoom-ind', text: '100%' });
    const btnZoomIn = U.el('button', { class: 'dd-nbtn', type: 'button', 'aria-label': 'Zoom in', title: 'Zoom in (+)', text: '+' });
    const btnFit = U.el('button', { class: 'dd-nbtn', type: 'button', title: 'Fit the spread to the window (0)', text: 'Fit' });
    const btnHand = U.el('button', { class: 'dd-nbtn', type: 'button', 'aria-pressed': 'false', title: 'Hand tool: drag to pan', 'aria-label': 'Hand tool', text: '✋' });
    const nav = U.el('div', { class: 'dd-bv-nav' },
      U.el('div', { class: 'dd-nav-turn' }, btnPrev, U.el('div', { class: 'dd-nav-mid' }, ind, scrub), btnNext),
      U.el('div', { class: 'dd-nav-tools' }, U.el('label', { class: 'dd-jump-wrap' }, U.el('span', { text: 'Page' }), jump, btnGo), btnLeaf,
        U.el('div', { class: 'dd-zoom' }, btnZoomOut, zoomInd, btnZoomIn, btnFit, btnHand)));
    host.append(nav, viewport, tray, tip);

    // ── Helpers ─────────────────────────────────────────────────
    const baseOf = page => (page - topo.firstPage) * topo.pageSize;
    function cellEl(i) {
      const cells = cellsByPage.get(topo.pageOfIdx(i));
      return cells ? cells[i - baseOf(topo.pageOfIdx(i))] : null;
    }
    const isVisible = i => cellsByPage.has(topo.pageOfIdx(i));
    const firstLeaf = () => Math.ceil(topo.firstPage / 2), lastLeaf = () => Math.ceil(topo.lastPage / 2);
    function isDouble() {
      if (S.mode === 'leaf') return true;
      const l = settings().layout || 'auto';
      if (l === 'double') return true;
      if (l === 'single') return false;
      return host.clientWidth >= 700;
    }
    const reduced = () => U.reducedMotion();

    function state(i) {
      const st = opts.cellState ? opts.cellState(i) : {};
      st.entrance = i === opts.entrance; st.exit = i === opts.exit;
      return st;
    }
    function updateCell(i) {
      const el = cellEl(i);
      if (el) DDUI.cellView.update(el, book, i, state(i));
    }
    function refreshCells(list) { for (const i of list) updateCell(i); }
    function refresh() {
      for (const [page, cells] of cellsByPage) {
        const base = baseOf(page);
        for (let k = 0; k < cells.length; k++) DDUI.cellView.update(cells[k], book, base + k, state(base + k));
      }
    }

    // ── Page assembly ───────────────────────────────────────────
    function makePage(page, slot, adj, tag) {
      return DDUI.pageView.buildPage(book, page, { slot, adjPage: adj, tag, cellState: state, rowNums: settings().rowNums !== false });
    }
    /** Returns {l, r, pages} elements for the current view. */
    function assemble() {
      const out = { l: null, r: null, pages: [], single: false };
      if (S.mode === 'leaf') {
        const leaf = Math.ceil(S.page / 2), front = 2 * leaf - 1, back = 2 * leaf;
        const hf = topo.hasPage(front), hb = topo.hasPage(back);
        if (hf) out.l = makePage(front, 'l', hb ? back : null, 'Front');
        else out.l = { el: DDUI.pageView.buildCover('front', 'No front face', 'The book starts here.'), cells: null };
        if (hb) out.r = makePage(back, 'r', hf ? front : null, 'Back');
        else out.r = { el: DDUI.pageView.buildCover('back', 'No back face', 'The book ends here.'), cells: null };
        return out;
      }
      if (!isDouble()) {
        const p = S.page, slot = topo.getPageSide(p) === 'left' ? 'l' : 'r';
        const pg = makePage(p, slot, null);
        if (slot === 'l') out.l = pg; else out.r = pg;
        out.single = true;
        return out;
      }
      const sp = topo.getSpread(S.page);
      out.l = sp.left != null ? makePage(sp.left, 'l', sp.right) : { el: DDUI.pageView.buildCover('front', opts.title), cells: null };
      out.r = sp.right != null ? makePage(sp.right, 'r', sp.left) : { el: DDUI.pageView.buildCover('back', opts.title), cells: null };
      return out;
    }
    function register(parts) {
      cellsByPage.clear();
      S.visible = [];
      for (const side of ['l', 'r']) {
        const p = parts[side];
        if (p && p.cells) { cellsByPage.set(p.page, p.cells); S.visible.push(p.page); }
      }
      S.visible.sort((a, b) => a - b);
    }

    function curSpread() { return topo.spreadIndexOfPage(S.page); }
    function render(animateDir) {
      finishAnim();
      const wasDouble = !bookEl.classList.contains('single');
      const parts = assemble();
      S.layoutSingle = parts.single;
      bookEl.classList.toggle('single', parts.single);
      bookEl.dataset.mode = S.mode;
      host.dataset.mode = S.mode;
      layoutMetrics();
      const oldL = slotL.firstChild, oldR = slotR.firstChild;
      register(parts);
      const canAnimate = animateDir && !reduced() && !parts.single && wasDouble && S.mode === 'spread' && oldL && oldR;
      if (canAnimate) startFlip(parts, animateDir, oldL, oldR);
      else {
        slotL.replaceChildren(...(parts.l ? [parts.l.el] : []));
        slotR.replaceChildren(...(parts.r ? [parts.r.el] : []));
        if (animateDir && parts.single && !reduced()) {
          const el = (parts.l || parts.r).el; el.classList.add(animateDir > 0 ? 'dd-enter-fwd' : 'dd-enter-back');
          setTimeout(() => el.classList.remove('dd-enter-fwd', 'dd-enter-back'), 360);
        }
      }
      afterRender();
    }

    function startFlip(parts, dir, oldL, oldR) {
      const fwd = dir > 0;
      const flip = U.el('div', { class: 'dd-flip ' + (fwd ? 'fwd' : 'back'), 'aria-hidden': 'true' });
      const front = U.el('div', { class: 'dd-flip-face dd-flip-front' });
      const back = U.el('div', { class: 'dd-flip-face dd-flip-back' });
      flip.append(front, back);
      const slot = fwd ? slotR : slotL;
      flip.style.width = slot.offsetWidth + 'px';
      flip.style.height = slot.offsetHeight + 'px';
      flip.style.left = slot.offsetLeft + 'px';
      if (fwd) {
        front.appendChild(oldR);
        back.appendChild(parts.l.el);
        slotR.replaceChildren(parts.r.el);
        slotL.classList.add('dd-under');
      } else {
        front.appendChild(oldL);
        back.appendChild(parts.r.el);
        slotL.replaceChildren(parts.l.el);
        slotR.classList.add('dd-under');
      }
      bookEl.appendChild(flip);
      let done = false;
      const finalize = () => {
        if (done) return; done = true;
        if (fwd) slotL.replaceChildren(parts.l.el); else slotR.replaceChildren(parts.r.el);
        flip.remove();
        slotL.classList.remove('dd-under'); slotR.classList.remove('dd-under');
        S.anim = null;
        applyAll();
      };
      S.anim = { finalize };
      void flip.offsetWidth;
      flip.classList.add('go');
      setTimeout(finalize, FLIP_MS + 90);
    }
    function finishAnim() { if (S.anim) S.anim.finalize(); }

    function afterRender() {
      const info = currentInfo();
      // nav
      const isLeaf = S.mode === 'leaf';
      const lo = isLeaf ? firstLeaf() : (S.layoutSingle ? topo.firstPage : topo.firstSpread());
      const hi = isLeaf ? lastLeaf() : (S.layoutSingle ? topo.lastPage : topo.lastSpread());
      const cur = isLeaf ? info.leaf : (S.layoutSingle ? S.page : info.spread);
      scrub.min = String(lo); scrub.max = String(hi); scrub.value = String(cur);
      scrub.setAttribute('aria-label', isLeaf ? 'Leaf slider' : S.layoutSingle ? 'Page slider' : 'Spread slider');
      btnPrev.disabled = cur <= lo; btnNext.disabled = cur >= hi;
      const pg = info.pages;
      ind.textContent = isLeaf ? 'Leaf ' + info.leaf + ' · front p.' + (2 * info.leaf - 1) + ' | back p.' + (2 * info.leaf)
        : (S.layoutSingle ? 'Page ' + S.page : 'Spread ' + (info.spread - topo.firstSpread() + 1) + '/' + topo.spreadCount()) + (pg.length ? ' · ' + (pg.length > 1 ? 'pp. ' + pg[0] + '–' + pg[pg.length - 1] : 'p. ' + pg[0]) : '');
      btnLeaf.setAttribute('aria-pressed', String(isLeaf));
      btnLeaf.querySelector('span:last-child').textContent = isLeaf ? 'Back to spread' : 'Reverse side';
      btnPrev.setAttribute('aria-label', isLeaf ? 'Previous leaf' : S.layoutSingle ? 'Previous page' : 'Previous spread');
      btnNext.setAttribute('aria-label', isLeaf ? 'Next leaf' : S.layoutSingle ? 'Next page' : 'Next spread');
      // page-stack thickness on both sides of the book
      const sBefore = Math.max(0, curSpread() - topo.firstSpread()), sAfter = Math.max(0, topo.lastSpread() - curSpread());
      bookEl.style.setProperty('--tl', Math.min(16, 3 + sBefore * 0.7).toFixed(1) + 'px');
      bookEl.style.setProperty('--tr', Math.min(16, 3 + sAfter * 0.7).toFixed(1) + 'px');
      if (!S.anim) applyAll();
      if (opts.onTurn) opts.onTurn(info);
    }
    function applyAll() {
      ensureRoving();
      applySelection();
      applyFocus();
      applyHighlights();
      updateTouchAction();
    }

    function currentInfo() {
      const sp = topo.getSpread(S.page), lf = topo.getPhysicalLeaf(S.page);
      return { mode: S.mode, page: S.page, spread: sp.index, leaf: lf.leaf, pages: S.visible.slice(), single: S.layoutSingle, spreadPages: sp.pages };
    }

    // ── Metrics (fit + zoom) ────────────────────────────────────
    function layoutMetrics() {
      const vw = viewport.clientWidth || host.clientWidth || 800;
      const across = (S.mode === 'leaf' || !S.layoutSingleWanted()) ? 2 : 1;
      const small = vw < 520;
      const mo = small ? 24 : 34, mi = small ? 11 : 15, frame = small ? 14 : 40, gap = 3;
      const availPage = (vw - 14 - frame) / across - mo - mi;
      const fit = U.clamp(Math.floor((availPage - (cols - 1) * gap) / cols), 22, 64);
      S.fitCell = fit;
      const cell = U.clamp(Math.round(fit * S.zoom), 16, 120);
      S.cell = cell;
      bookEl.style.setProperty('--cols', cols);
      bookEl.style.setProperty('--cell', cell + 'px');
      bookEl.style.setProperty('--gap', (cell >= 36 ? 3 : 2) + 'px');
      bookEl.style.setProperty('--mo', mo + 'px');
      bookEl.style.setProperty('--mi', mi + 'px');
      bookEl.style.setProperty('--cell-font', Math.max(9, Math.round(cell * 0.34)) + 'px');
      zoomInd.textContent = Math.round(S.zoom * 100) + '%';
    }
    S.layoutSingleWanted = () => !isDouble();
    function updateTouchAction() {
      viewport.style.touchAction = viewport.scrollWidth > viewport.clientWidth + 2 ? 'pan-x pan-y' : 'pan-y';
    }

    // ── Navigation ──────────────────────────────────────────────
    function limitPage(p) { return U.clamp(p | 0, topo.firstPage, topo.lastPage); }
    function sameView(a, b) {
      if (S.mode === 'leaf') return Math.ceil(a / 2) === Math.ceil(b / 2);
      if (S.layoutSingleWanted()) return a === b;
      return topo.spreadIndexOfPage(a) === topo.spreadIndexOfPage(b);
    }
    function goToPage(p, o) {
      o = o || {};
      p = limitPage(p);
      const prev = S.page;
      const same = sameView(prev, p);
      let dir = 0;
      if (!same) {
        if (S.mode === 'leaf') dir = 0;
        else if (S.layoutSingleWanted()) dir = p > prev ? 1 : -1;
        else { const d = topo.spreadIndexOfPage(p) - topo.spreadIndexOfPage(prev); dir = d === 1 ? 1 : d === -1 ? -1 : 0; }
      }
      S.page = p;
      if (same) return;
      if (DDUI.audio) DDUI.audio.play('turn');
      render(o.noAnimate ? 0 : dir);
    }
    function step(d) {
      if (S.mode === 'leaf') {
        const leaf = U.clamp(Math.ceil(S.page / 2) + d, firstLeaf(), lastLeaf());
        return goToPage(topo.hasPage(2 * leaf - 1) ? 2 * leaf - 1 : 2 * leaf);
      }
      if (S.layoutSingleWanted()) return goToPage(S.page + d);
      const s = U.clamp(curSpread() + d, topo.firstSpread(), topo.lastSpread());
      if (s !== curSpread()) goToPage(topo.spreadPages(s)[0]);
    }
    const next = () => step(1), prev = () => step(-1);
    function showCell(i, o) {
      o = o || {};
      const page = topo.pageOfIdx(i);
      if (!cellsByPage.has(page)) goToPage(page, o);
      if (o.select && opts.onGoTo) opts.onGoTo(i);
      const el = cellEl(i);
      if (el && !o.noScroll) {
        try { el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reduced() ? 'auto' : 'smooth' }); } catch (e) { el.scrollIntoView(); }
      }
      if (o.pulse && el) { el.classList.remove('pulse'); void el.offsetWidth; el.classList.add('pulse'); setTimeout(() => el.classList.remove('pulse'), 1600); }
      return !!el;
    }
    function toggleLeaf(force) {
      const want = force == null ? S.mode !== 'leaf' : !!force;
      if (want === (S.mode === 'leaf')) return;
      if (want) {
        // prefer the leaf of the selected cell, otherwise the leaf of the page being read
        const basis = S.sel != null && isVisible(S.sel) ? topo.pageOfIdx(S.sel) : (S.visible.length > 1 ? S.visible[1] : S.page);
        S.page = basis; S.mode = 'leaf';
      } else {
        S.mode = 'spread';
        if (S.sel != null) S.page = topo.pageOfIdx(S.sel);
      }
      render(0);
    }
    function setMode(m) { toggleLeaf(m === 'leaf'); }

    // ── Selection / neighbours / highlights ─────────────────────
    function ensureRoving() {
      let target = S.sel != null ? cellEl(S.sel) : null;
      if (!target) { const p = S.visible[0]; const cells = p != null ? cellsByPage.get(p) : null; target = cells ? cells[0] : null; }
      for (const cells of cellsByPage.values()) for (const c of cells) if (c.tabIndex !== -1) c.tabIndex = -1;
      if (target) target.tabIndex = 0;
    }
    function applySelection() {
      for (const cells of cellsByPage.values()) for (const c of cells) c.classList.remove('sel');
      const el = S.sel != null ? cellEl(S.sel) : null;
      if (el) el.classList.add('sel');
    }
    function setSelected(i, o) {
      const old = S.sel; S.sel = i == null ? null : i;
      if (old != null) { const e = cellEl(old); if (e) { e.classList.remove('sel'); e.tabIndex = -1; } }
      if (i != null) { const e = cellEl(i); if (e) { e.classList.add('sel'); e.tabIndex = 0; if (o && o.focus) e.focus({ preventScroll: true }); } }
      applyFocus();
    }
    function clearNb() { for (const e of S.nbEls) e.classList.remove('nb', 'nb-self', 'behind'); S.nbEls = []; }
    function applyFocus() {
      clearNb();
      const f = S.hover != null ? S.hover : S.sel;
      const off = [];
      if (f != null) {
        const cell = topo.cell(f);
        const self = cellEl(f);
        if (self) { self.classList.add('nb-self'); S.nbEls.push(self); }
        for (const n of topo.getEightNeighbors(cell)) {
          const j = topo.idx(n.cell), e = cellEl(j);
          if (e) { e.classList.add('nb'); S.nbEls.push(e); } else off.push({ idx: j, dir: n.dir });
        }
        if (S.mode === 'leaf') {
          const behind = topo.getOppositeFaceCell(cell);
          const e = behind ? cellEl(topo.idx(behind)) : null;
          if (e) { e.classList.add('behind'); S.nbEls.push(e); }
        }
      }
      renderTray(off);
    }
    function applyHighlights() {
      for (const e of S.hlEls) e.classList.remove('cause', 'prot');
      S.hlEls = [];
      for (const i of S.causes) { const e = cellEl(i); if (e) { e.classList.add('cause'); S.hlEls.push(e); } }
      for (const i of S.prot) { const e = cellEl(i); if (e) { e.classList.add('prot'); S.hlEls.push(e); } }
      applyFocusTrayOnly();
    }
    let lastOff = [];
    function applyFocusTrayOnly() { renderTray(lastOff); }
    function setHighlights(h) {
      S.causes = new Set((h && h.causes) || []);
      S.prot = new Set((h && h.protectors) || []);
      applyHighlights();
    }
    function renderTray(off) {
      lastOff = off;
      const groups = [];
      if (off.length) groups.push({ cls: 'nbr', title: 'Neighbours on other pages', items: off.map(o => ({ idx: o.idx, dir: o.dir })) });
      const hl = [];
      for (const i of S.causes) if (!isVisible(i)) hl.push({ idx: i, cls: 'cause', dir: null });
      for (const i of S.prot) if (!isVisible(i)) hl.push({ idx: i, cls: 'prot', dir: null });
      if (hl.length) groups.push({ cls: 'hl', title: 'Highlighted elsewhere', items: hl });
      U.clear(tray);
      tray.classList.toggle('empty', groups.length === 0);
      for (const g of groups) {
        const row = U.el('div', { class: 'dd-tray-row ' + g.cls }, U.el('span', { class: 'dd-tray-title', text: g.title }));
        for (const it of g.items.slice(0, 14)) {
          const name = DDUI.cellView.contentName(book, it.idx);
          row.appendChild(U.el('button', {
            class: 'dd-chip' + (it.cls ? ' ' + it.cls : ''), type: 'button', dataset: { i: it.idx },
            title: 'Go there: ' + name + ' at ' + DDUI.cellView.coords(book, it.idx),
            'aria-label': 'Go to ' + name + ' at ' + DDUI.cellView.coords(book, it.idx),
          }, it.dir ? U.el('b', { text: ARROW[it.dir] }) : null, U.el('span', { class: 'dd-ico', html: U.svg(book.idAt(it.idx)) }), U.el('span', { class: 'dd-chip-t', text: DDUI.cellView.coords(book, it.idx) }), U.el('em', { text: 'go' })));
        }
        tray.appendChild(row);
      }
    }
    function flashCell(i, cls, ms) {
      const e = cellEl(i); if (!e) return;
      e.classList.remove(cls); void e.offsetWidth; e.classList.add(cls);
      setTimeout(() => e.classList.remove(cls), ms || 700);
    }

    // ── Tooltip ─────────────────────────────────────────────────
    function showTip(i, el) {
      if (settings().tooltips === false) { tip.hidden = true; return; }
      const d = DDUI.cellView.describe(book, i);
      U.clear(tip);
      tip.append(U.el('div', { class: 'dd-tip-h' }, U.el('span', { class: 'dd-ico', html: U.svg(d.id) }), U.el('strong', { text: d.name }), U.el('em', { text: d.category })),
        U.el('p', { text: d.tip }), U.el('small', { text: d.coords }));
      tip.hidden = false;
      const hr = host.getBoundingClientRect(), er = el.getBoundingClientRect();
      const tw = tip.offsetWidth, th = tip.offsetHeight;
      let x = er.left - hr.left + er.width / 2 - tw / 2, y = er.top - hr.top - th - 8;
      if (y < 4) y = er.bottom - hr.top + 8;
      x = U.clamp(x, 4, Math.max(4, hr.width - tw - 4));
      tip.style.left = x + 'px'; tip.style.top = y + 'px';
    }
    const hideTip = () => { tip.hidden = true; };

    // ── Events ──────────────────────────────────────────────────
    let suppressClick = false;
    bookEl.addEventListener('pointerover', e => {
      const c = e.target.closest && e.target.closest('.dd-cell');
      if (!c || e.pointerType === 'touch') return;
      const i = +c.dataset.i;
      S.hover = i; applyFocus(); showTip(i, c);
      if (opts.onHover) opts.onHover(i);
    });
    bookEl.addEventListener('pointerout', e => {
      const c = e.target.closest && e.target.closest('.dd-cell');
      if (!c) return;
      if (e.relatedTarget && c.contains(e.relatedTarget)) return;
      S.hover = null; applyFocus(); hideTip();
      if (opts.onHover) opts.onHover(null);
    });
    bookEl.addEventListener('focusin', e => {
      const c = e.target.closest && e.target.closest('.dd-cell');
      if (c && S.hover == null) showTip(+c.dataset.i, c);
    });
    bookEl.addEventListener('focusout', hideTip);
    viewport.addEventListener('scroll', hideTip, { passive: true });
    bookEl.addEventListener('click', e => {
      if (suppressClick) { suppressClick = false; e.preventDefault(); return; }
      const g = e.target.closest('.dd-eg[data-to]');
      if (g && g.getAttribute('role') === 'button') { showCell(+g.dataset.to, { select: true, pulse: true }); return; }
      const c = e.target.closest('.dd-cell');
      if (c && opts.onCellClick) opts.onCellClick(+c.dataset.i, e);
    });
    bookEl.addEventListener('dblclick', e => { const c = e.target.closest('.dd-cell'); if (c && opts.onCellDouble) opts.onCellDouble(+c.dataset.i, e); });
    bookEl.addEventListener('contextmenu', e => { const c = e.target.closest('.dd-cell'); if (c && opts.onCellContext) { e.preventDefault(); opts.onCellContext(+c.dataset.i, e); } });
    tray.addEventListener('click', e => {
      const b = e.target.closest('.dd-chip'); if (!b) return;
      showCell(+b.dataset.i, { select: true, pulse: true });
    });
    btnPrev.addEventListener('click', prev);
    btnNext.addEventListener('click', next);
    btnLeaf.addEventListener('click', () => toggleLeaf());
    scrub.addEventListener('input', () => {
      const v = +scrub.value;
      if (S.mode === 'leaf') goToPage(2 * v - (topo.hasPage(2 * v - 1) ? 1 : 0));
      else if (S.layoutSingleWanted()) goToPage(v);
      else goToPage(topo.spreadPages(v)[0]);
    });
    const doJump = () => {
      const v = parseInt(jump.value, 10);
      if (!isFinite(v) || v < topo.firstPage || v > topo.lastPage) { U.toast('Pages run from ' + topo.firstPage + ' to ' + topo.lastPage + '.', 'warn'); return; }
      goToPage(v);
      if (!S.visible.includes(v)) S.page = v;
      U.live('Page ' + v);
    };
    btnGo.addEventListener('click', doJump);
    jump.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); doJump(); } e.stopPropagation(); });
    btnZoomIn.addEventListener('click', () => zoomBy(1.18));
    btnZoomOut.addEventListener('click', () => zoomBy(1 / 1.18));
    btnFit.addEventListener('click', () => setZoom(1));
    btnHand.addEventListener('click', () => { S.hand = !S.hand; btnHand.setAttribute('aria-pressed', String(S.hand)); host.classList.toggle('hand', S.hand); });
    function setZoom(z) { S.zoom = U.clamp(z, 0.5, 2.6); layoutMetrics(); updateTouchAction(); }
    function zoomBy(f) { setZoom(S.zoom * f); }

    // pan (mouse drag / hand tool) + touch swipe + pinch
    let pan = null; const touches = new Map(); let swipe = null, pinch = null;
    viewport.addEventListener('pointerdown', e => {
      if (e.pointerType === 'touch') {
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (touches.size === 2) { const [a, b] = Array.from(touches.values()); pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), z: S.zoom }; swipe = null; }
        else if (touches.size === 1) swipe = { x: e.clientX, y: e.clientY, t: Date.now() };
        return;
      }
      const onCell = e.target.closest('.dd-cell, .dd-eg[role=button], button, input');
      if (e.button === 1 || (e.button === 0 && (S.hand || !onCell))) {
        pan = { x: e.clientX, y: e.clientY, sl: viewport.scrollLeft, st: viewport.scrollTop, moved: false, id: e.pointerId };
        if (e.button === 1) e.preventDefault();
      }
    });
    viewport.addEventListener('pointermove', e => {
      if (pan && e.pointerId === pan.id) {
        const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
        if (!pan.moved && Math.hypot(dx, dy) > 4) { pan.moved = true; viewport.setPointerCapture(e.pointerId); viewport.classList.add('panning'); hideTip(); }
        if (pan.moved) { viewport.scrollLeft = pan.sl - dx; viewport.scrollTop = pan.st - dy; }
      } else if (e.pointerType === 'touch' && touches.has(e.pointerId)) {
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pinch && touches.size === 2) { const [a, b] = Array.from(touches.values()); setZoom(pinch.z * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d); }
      }
    });
    const endPointer = e => {
      if (pan && e.pointerId === pan.id) { if (pan.moved) suppressClick = true; setTimeout(() => { suppressClick = false; }, 60); pan = null; viewport.classList.remove('panning'); }
      if (e.pointerType === 'touch') {
        touches.delete(e.pointerId);
        if (e.type === 'pointerup' && swipe && !pinch && touches.size === 0 && viewport.scrollWidth <= viewport.clientWidth + 2) {
          const dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
          if (Math.abs(dx) > 70 && Math.abs(dy) < 50 && Date.now() - swipe.t < 700) { if (dx < 0) next(); else prev(); }
        }
        if (touches.size < 2) pinch = null;
        if (touches.size === 0) swipe = null;
      }
    };
    viewport.addEventListener('pointerup', endPointer);
    viewport.addEventListener('pointercancel', endPointer);
    viewport.addEventListener('wheel', e => { if (e.ctrlKey) { e.preventDefault(); zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1); } }, { passive: false });

    let lastW = 0;
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
      const w = viewport.clientWidth;
      if (!w || Math.abs(w - lastW) < 2) return;
      const wasSingle = S.layoutSingle;
      lastW = w;
      if (!S.anim && wasSingle !== !isDouble() && S.mode === 'spread') render(0); else { layoutMetrics(); updateTouchAction(); }
    }) : null;
    if (ro) ro.observe(viewport);

    function setSettings() { if (!S.destroyed) render(0); }
    function destroy() { S.destroyed = true; if (ro) ro.disconnect(); finishAnim(); U.clear(host); host.classList.remove('dd-bv', 'hand'); }

    // initial page: the entrance when known
    if (opts.entrance != null) S.page = topo.pageOfIdx(opts.entrance);
    render(0);

    return {
      el: host, viewport, book, topo, state: S,
      goToPage, next, prev, showCell, toggleLeaf, setMode, isLeafMode: () => S.mode === 'leaf',
      refresh, refreshCells, updateCell, setSelected, setHighlights, flashCell, isVisible, cellEl,
      setZoom, zoomBy, getZoom: () => S.zoom, setSettings, currentInfo, destroy,
      rebuild: () => render(0), hideTip,
      setEndpoints(en, ex) { opts.entrance = en; opts.exit = ex; refresh(); },
      focusSelected() { const e = S.sel != null ? cellEl(S.sel) : null; if (e) e.focus({ preventScroll: false }); },
    };
  }

  DDUI.createBookView = createBookView;
})();
