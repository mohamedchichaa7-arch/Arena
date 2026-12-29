/* Dead End Codex UI — one printed page: grid of cells + margins with row numbers and physical-connection glyphs.
 * Shared by the full book view and the small boards (sandbox / codex). */
(function () {
  'use strict';
  const DDUI = window.DDUI = window.DDUI || {};
  const U = DDUI.util;

  /**
   * @param {DD.Book} book
   * @param {number} page
   * @param {{slot:'l'|'r', adjPage?:number|null, tag?:string, cellState?:function, rowNums?:boolean, titleText?:string}} o
   *   slot   which side of the open book this page is drawn on (its gutter-side margin is the inner one)
   *   adjPage the page drawn directly next to its inner edge (edge glyphs then become a "touching" connector)
   * @returns {{el:HTMLElement, cells:HTMLElement[], page:number}}
   */
  function buildPage(book, page, o) {
    const topo = book.topo, cols = topo.cols, rows = topo.rows;
    const slot = o.slot === 'r' ? 'r' : 'l';
    const root = U.el('section', { class: 'dd-page dd-page-' + slot, dataset: { page }, role: 'group', 'aria-label': 'Page ' + page + ', ' + topo.getPageSide(page) + '-hand page, ' + topo.getPhysicalLeaf(page).face + ' of leaf ' + topo.getPhysicalLeaf(page).leaf });
    const leaf = topo.getPhysicalLeaf(page);
    root.style.setProperty('--cols', cols);

    // header: leaf tag + column numbers
    const head = U.el('div', { class: 'dd-page-head' });
    head.appendChild(U.el('span', { class: 'dd-pagetag', text: (o.tag || (leaf.face === 'front' ? 'Front' : 'Back')) + ' · leaf ' + leaf.leaf }));
    const colnums = U.el('div', { class: 'dd-colnums', 'aria-hidden': 'true' });
    for (let c = 1; c <= cols; c++) colnums.appendChild(U.el('span', { text: c }));
    head.appendChild(colnums);
    root.appendChild(head);

    // body: [margin][grid][margin]
    const body = U.el('div', { class: 'dd-body' });
    const leftEdge = topo.edgeKind({ page, row: 1, column: 1 }, 'left');
    const rightEdge = topo.edgeKind({ page, row: 1, column: cols }, 'right');
    const marginL = buildMargin(book, page, 'left', leftEdge, slot === 'l', o);
    const marginR = buildMargin(book, page, 'right', rightEdge, slot === 'r', o);
    const grid = U.el('div', { class: 'dd-grid', 'aria-label': 'Cells of page ' + page });
    const cells = new Array(rows * cols);
    const base = (page - topo.firstPage) * topo.pageSize;
    for (let k = 0; k < rows * cols; k++) {
      const i = base + k;
      const b = DDUI.cellView.create(book, i);
      const ec = k % cols;
      if (ec === 0) b.classList.add('edge-l');
      if (ec === cols - 1) b.classList.add('edge-r');
      cells[k] = b;
      grid.appendChild(b);
      if (o.cellState) DDUI.cellView.update(b, book, i, o.cellState(i));
    }
    body.appendChild(marginL.el); body.appendChild(grid); body.appendChild(marginR.el);
    root.appendChild(body);

    root.appendChild(U.el('div', { class: 'dd-page-foot' }, U.el('span', { class: 'dd-pageno', text: page })));
    return { el: root, cells, page, glyphs: marginL.glyphs.concat(marginR.glyphs) };
  }

  function buildMargin(book, page, side, kind, isInner, o) {
    const topo = book.topo, rows = topo.rows;
    const dx = side === 'right' ? 1 : -1;
    const col = side === 'right' ? topo.cols : 1;
    const m = U.el('div', { class: 'dd-margin dd-margin-' + (isInner ? 'in' : 'out') + ' dd-m-' + side });
    const glyphs = [];
    // the neighbour page of this edge (same for every row)
    const probe = topo.stepHorizontal({ page, row: 1, column: col }, dx);
    const targetPage = probe ? probe.cell.page : null;
    const adjacent = !!(isInner && o.adjPage != null && targetPage === o.adjPage);
    for (let r = 1; r <= rows; r++) {
      const row = U.el('div', { class: 'dd-mrow' });
      if (!isInner && o.rowNums !== false) row.appendChild(U.el('span', { class: 'dd-rn', text: r }));
      const g = U.el('span', { class: 'dd-eg eg-' + kind + (adjacent ? ' eg-adj' : '') });
      if (kind !== 'boundary') {
        const s = topo.stepHorizontal({ page, row: r, column: col }, dx);
        if (s) {
          const to = topo.idx(s.cell);
          g.dataset.to = to;
          g.title = (kind === 'outer' ? 'Leaf edge: touches the other face of this leaf at ' : 'Gutter: touches the facing page at ') + topo.label(s.cell);
          if (!adjacent) {
            g.setAttribute('role', 'button'); g.tabIndex = -1;
            g.setAttribute('aria-label', 'Connection to ' + topo.label(s.cell));
            g.innerHTML = kind === 'outer' ? U.svg('leaf-link') : '<span class="eg-chev" aria-hidden="true">' + (dx > 0 ? '›' : '‹') + '</span>';
          }
        }
      }
      row.appendChild(g);
      glyphs.push(g);
      m.appendChild(row);
    }
    return { el: m, glyphs };
  }

  /** Cover / end-sheet block used where a spread has only one page. */
  function buildCover(kind, title, subtitle) {
    return U.el('div', { class: 'dd-cover dd-cover-' + kind, 'aria-hidden': 'true' },
      U.el('div', { class: 'dd-cover-art' },
        U.el('span', { class: 'dd-cover-rune', html: U.svg('exit') }),
        U.el('strong', { text: title || 'Dead End Codex' }),
        U.el('small', { text: subtitle || (kind === 'front' ? 'The cover. Turn the page.' : 'The back cover. No path leads beyond.') })));
  }

  DDUI.pageView = { buildPage, buildCover };
})();
