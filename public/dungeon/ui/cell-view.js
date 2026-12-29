/* Dead End Codex UI — single cell renderer. Cells show CONTENT only (never evaluated state in puzzle modes):
 * icon, Number digit, entrance/exit tags, and the player's own deductions (marks, notes, path). */
(function () {
  'use strict';
  const DDUI = window.DDUI = window.DDUI || {};
  const U = DDUI.util;

  const REG = () => window.DD.registry;
  const MARK_NAME = ['unknown', 'deadly', 'safe'];

  function typeInfo(book, i) {
    const r = REG(), t = book.types[i], d = r.TYPE_LIST[t];
    return { t, d, val: book.vals[i], isNumber: t === r.TYPE.number };
  }
  function contentName(book, i) { const r = REG(); return r.typeName(book.types[i], book.vals[i]); }
  function coords(book, i) { return book.topo.label(book.topo.cell(i)); }

  /** Short description for tooltips / inspector (from the registry `tip`; Mimic gets its direction, which is a parity fact). */
  function describe(book, i) {
    const { d, val, isNumber, t } = typeInfo(book, i);
    const r = REG();
    let tip = d.tip;
    if (isNumber) tip = 'Number ' + val + ': safe only if exactly ' + val + ' of its 8 neighbours hold creatures.';
    if (t === r.TYPE.mimic) {
      const left = book.topo.getPageSide(book.topo.pageOfIdx(i)) === 'left';
      tip += ' On this ' + (left ? 'left' : 'right') + '-hand page it looks at the cell to its ' + (left ? 'right' : 'left') + '.';
    }
    return { name: contentName(book, i), category: d.category, tip, coords: coords(book, i), id: d.id };
  }

  function baseLabel(book, i) { return REG().ariaLabel(book.types[i], book.vals[i]); }

  function create(book, i) {
    const { t, d, val, isNumber } = typeInfo(book, i);
    const r = REG();
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'dd-cell c-' + d.category + ' k-' + d.id;
    b.dataset.i = i;
    b.tabIndex = -1;
    b.setAttribute('aria-label', baseLabel(book, i) + ', ' + coords(book, i));
    if (t !== r.TYPE.empty) {
      const ico = document.createElement('span');
      ico.className = 'dd-ico dd-content';
      ico.innerHTML = U.svg(d.id);
      b.appendChild(ico);
      if (isNumber) {
        const n = document.createElement('span');
        n.className = 'dd-num'; n.textContent = String(val);
        b.appendChild(n);
      }
      if (t === r.TYPE.tunnel) {
        const bd = document.createElement('span');
        bd.className = 'dd-bd dd-bd-tunnel'; bd.innerHTML = U.svg('tunnel-link');
        b.appendChild(bd);
      }
    } else b.classList.add('is-empty');
    return b;
  }

  function sub(b, cls, html) {
    let n = b.querySelector(':scope > .' + cls);
    if (!n) { n = document.createElement('span'); n.className = cls; if (html) n.innerHTML = html; b.appendChild(n); }
    return n;
  }
  function drop(b, cls) { const n = b.querySelector(':scope > .' + cls); if (n) n.remove(); }

  const ARMS = ['u', 'r', 'd', 'l'];
  /**
   * st: {mark:0|1|2, note:bool, pos:-1|n, prev:idx|-1, next:idx|-1, head:bool, entrance:bool, exit:bool,
   *      hint:'SAFE'|'DEADLY'|null, peers:[{color,initial}]|null, showPos:bool}
   */
  function update(b, book, i, st) {
    const mark = st.mark | 0;
    b.classList.toggle('m-deadly', mark === 1);
    b.classList.toggle('m-safe', mark === 2);
    if (mark) {
      const n = sub(b, 'dd-mk');
      const want = mark === 1 ? 'mark-deadly' : 'mark-safe';
      if (n.dataset.k !== want) { n.dataset.k = want; n.innerHTML = U.svg(want); }
    } else drop(b, 'dd-mk');
    b.classList.toggle('has-note', !!st.note);

    const onPath = st.pos >= 0;
    b.classList.toggle('on-path', onPath);
    b.classList.toggle('path-head', onPath && !!st.head);
    if (onPath) {
      sub(b, 'dd-pl');
      const topo = book.topo;
      for (let d = 0; d < 4; d++) {
        const j = topo.nb4[i * 4 + d];
        b.classList.toggle('pa-' + ARMS[d], j >= 0 && (j === st.prev || j === st.next));
      }
      if (st.showPos !== false) b.dataset.ps = String(st.pos + 1); else delete b.dataset.ps;
    } else {
      drop(b, 'dd-pl');
      for (const a of ARMS) b.classList.remove('pa-' + a);
      delete b.dataset.ps;
    }
    // a path edge that is not a plain orthogonal step is a special move (bridge hop / tunnel jump)
    const jumpTo = st.next >= 0 && onPath && !book.topo.getOrthogonalNeighbors(book.topo.cell(i)).some(n => book.topo.idx(n.cell) === st.next);
    const jumpFrom = st.prev >= 0 && onPath && !book.topo.getOrthogonalNeighbors(book.topo.cell(i)).some(n => book.topo.idx(n.cell) === st.prev);
    if (jumpTo || jumpFrom) {
      const tun = book.types[i] === REG().TYPE.tunnel;
      const n = sub(b, 'dd-hop');
      const want = tun ? 'tunnel-link' : 'bridge-jump';
      if (n.dataset.k !== want) { n.dataset.k = want; n.innerHTML = U.svg(want); }
      n.title = tun ? 'Tunnel jump' : 'Bridge hop';
    } else drop(b, 'dd-hop');

    b.classList.toggle('is-entrance', !!st.entrance);
    b.classList.toggle('is-exit', !!st.exit);
    if (st.entrance || st.exit) {
      const n = sub(b, 'dd-ep');
      const want = st.entrance ? 'entrance' : 'exit';
      if (n.dataset.k !== want) { n.dataset.k = want; n.innerHTML = U.svg(want); }
    } else drop(b, 'dd-ep');

    b.classList.toggle('hint-safe', st.hint === 'SAFE');
    b.classList.toggle('hint-deadly', st.hint === 'DEADLY' || st.hint === 'IMPASSABLE');
    if (st.hint) b.dataset.hint = st.hint === 'SAFE' ? '✓ safe' : st.hint === 'IMPASSABLE' ? 'blocked' : '✗ deadly'; else delete b.dataset.hint;

    if (st.peers && st.peers.length) {
      b.classList.add('has-peer');
      b.style.setProperty('--peer', st.peers[0].color);
      b.dataset.peer = st.peers.map(p => p.initial).join('').slice(0, 2);
    } else if (b.classList.contains('has-peer')) {
      b.classList.remove('has-peer'); b.style.removeProperty('--peer'); delete b.dataset.peer;
    }

    // accessible name: content + coordinates + the player's own deductions only
    let label = baseLabel(book, i) + ', ' + coords(book, i);
    if (mark) label += ', marked ' + MARK_NAME[mark];
    if (st.note) label += ', has a note';
    if (st.entrance) label += ', entrance';
    if (st.exit) label += ', exit';
    if (onPath) label += ', path step ' + (st.pos + 1) + (st.head ? ' (end of path)' : '');
    b.setAttribute('aria-label', label);
  }

  DDUI.cellView = { create, update, describe, contentName, coords, baseLabel, MARK_NAME };
})();
