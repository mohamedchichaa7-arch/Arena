/* Dead End Codex UI — play-screen HUD (timer, counters, item badges, race / co-op widgets) and the tool bar. */
(function () {
  'use strict';
  const DDUI = window.DDUI = window.DDUI || {};
  const U = DDUI.util;
  const PEER_COLORS = ['#e11d48', '#0ea5e9', '#f59e0b', '#a855f7'];

  const ACT_DEFS = [
    { rule: 22, kind: 'bow', icon: 'bow', on: s => s.act.bows.length > 0, label: 'Bow fired', off: 'Bow not reached yet' },
    { rule: 25, kind: 'molotov', icon: 'molotov', on: s => s.act.molotovs.length > 0, label: 'Molotov thrown', off: 'Molotov not reached yet' },
    { rule: 23, kind: 'sword', icon: 'sword', on: s => !!s.sword, label: 'Sword carried', off: 'No Sword carried' },
    { rule: 24, kind: 'mask', icon: 'mask', on: s => !!s.mask, label: 'Mask in use: crossing a creature chain', off: 'Mask not in use' },
  ];
  const WEAPONS = [['bazooka', 'Bazooka'], ['tweezers', 'Tweezers'], ['excalibur', 'Excalibur']];

  /** api: {state(), now(), setInteract, setTool, undoMark, redoMark, clearAllMarks, clearMark, undoStep, redoStep, resetPath, check, submit, hint, help, leave, followPeer(id), toggleLeaf} */
  function createHud(hudHost, toolHost, api) {
    U.clear(hudHost); U.clear(toolHost);
    const t = (tag, a, ...k) => U.el(tag, a, ...k);
    // ── HUD ─────────────────────────────────────────────────
    const title = t('strong'), sub = t('small');
    const timeB = t('b', { text: '0:00' }), deB = t('b', { text: '0' }), hiB = t('b', { text: '0' }), stB = t('b', { text: '0' });
    const item = (b, label, cls) => t('div', { class: 'dd-hud-item' + (cls ? ' ' + cls : '') }, b, t('span', { text: label }));
    const timeItem = item(timeB, 'time'), deItem = item(deB, 'dead ends'), hiItem = item(hiB, 'hints'), stItem = item(stB, 'steps');
    const actHost = t('div', { class: 'dd-hud-act', role: 'group', 'aria-label': 'Items on your path' });
    const raceHost = t('div', { class: 'dd-hud-race', hidden: true });
    const lockHost = t('div', { class: 'dd-lock', role: 'timer', hidden: true });
    const peerHost = t('div', { class: 'dd-peers', hidden: true, 'aria-label': 'Explorers' });
    const btnLeave = t('button', { class: 'dd-tbtn', type: 'button', title: 'Leave this dungeon', on: { click: () => api.leave() } }, '✕', t('span', { class: 'lbl', text: ' Leave' }));
    hudHost.classList.add('dd-hud');
    hudHost.append(t('div', { class: 'dd-hud-title' }, title, sub), timeItem, deItem, hiItem, stItem, actHost, raceHost, lockHost, peerHost, btnLeave);

    // ── Toolbar ─────────────────────────────────────────────
    toolHost.classList.add('dd-toolbar');
    const b = (cls, label, title, fn, kbd, icon) => t('button', { class: 'dd-tbtn ' + (cls || '') + (icon ? ' ico' : ''), type: 'button', title: title + (kbd ? ' (' + kbd + ')' : ''), 'aria-label': title, on: { click: fn } }, icon ? U.icon(icon) : null, t('span', { class: 'lbl', text: label }));
    const btnMark = t('button', { type: 'button', 'aria-pressed': 'true', title: 'Marking mode (P toggles)', on: { click: () => api.setInteract('mark') } }, '✏️ Mark');
    const btnPath = t('button', { type: 'button', 'aria-pressed': 'false', title: 'Path-drawing mode (P toggles)', on: { click: () => api.setInteract('path') } }, '🧭 Path');
    const modeSwitch = t('div', { class: 'dd-mode-switch', role: 'group', 'aria-label': 'Interaction mode' }, btnMark, btnPath);

    const tools = {};
    const toolBtn = (name, cls, icon, label, title) => {
      const x = t('button', { class: 'dd-tbtn ' + cls + (icon ? ' ico' : ''), type: 'button', 'aria-pressed': 'false', title, 'aria-label': title, on: { click: () => api.setTool(name) } }, icon ? U.icon(icon) : null, t('span', { class: 'lbl', text: label }));
      tools[name] = x; return x;
    };
    const markGroup = t('div', { class: 'dd-tgroup', role: 'group', 'aria-label': 'Marking tools' },
      toolBtn('select', '', 'unknown', 'Select', 'Select cells (no stamping)'),
      toolBtn('deadly', 'tool-deadly', 'mark-deadly', 'Deadly', 'Stamp deadly ✗ on click (X marks the selected cell)'),
      toolBtn('safe', 'tool-safe', 'mark-safe', 'Safe', 'Stamp safe ✓ on click (C marks the selected cell)'),
      toolBtn('erase', '', null, '⌫ Erase', 'Erase marks on click'));
    const mUndo = b('', '↶', 'Undo mark', () => api.undoMark(), 'Ctrl+Z'), mRedo = b('', '↷', 'Redo mark', () => api.redoMark(), 'Ctrl+Y');
    const mClear = b('', 'Clear all marks', 'Clear all marks', () => api.clearAllMarks());
    const markGroup2 = t('div', { class: 'dd-tgroup' }, mUndo, mRedo, mClear);
    const markWrap = t('div', { class: 'dd-tgroup-wrap', style: { display: 'contents' } }, markGroup, markGroup2);

    const pUndo = b('', '↩ Undo step', 'Undo one step', () => api.undoStep(), 'Backspace');
    const pRedo = b('', '↪ Redo', 'Redo a step', () => api.redoStep(), 'Ctrl+Y');
    const pReset = b('', '⟲ Reset', 'Reset the path to the entrance (marks stay)', () => api.resetPath());
    const pCheck = b('', '🧭 Check', 'Compass: is the path still on a route to the exit?', () => api.check(), 'K');
    const pSubmit = b('submit', '⚑ Submit', 'Submit the path', () => api.submit(), 'Shift+Enter');
    const pathGroup = t('div', { class: 'dd-tgroup', role: 'group', 'aria-label': 'Path tools', hidden: true }, pUndo, pRedo, pReset, pCheck, pSubmit);
    const commonGroup = t('div', { class: 'dd-tgroup' },
      b('', '💡 Hints', 'Open the hints panel', () => api.hint(), 'H'),
      b('', '⌨', 'Keyboard shortcuts', () => api.help(), '?'));
    const msg = t('div', { class: 'dd-path-msg', role: 'status', hidden: true });
    toolHost.append(modeSwitch, markWrap, pathGroup, commonGroup, msg);

    let lastKey = '';
    function peerChips(s) {
      U.clear(peerHost);
      let n = 0;
      for (const [id, p] of s.players) {
        const col = PEER_COLORS[n++ % PEER_COLORS.length];
        p.color = col;
        if (id === s.me) { peerHost.appendChild(t('span', { class: 'dd-peer', style: { '--pc': col } }, 'You', t('em', { text: 'p.' + (s.myPage || '-') }))); continue; }
        const pr = s.peers.get(id);
        peerHost.appendChild(t('button', { class: 'dd-peer' + (p.connected === false ? ' off' : ''), type: 'button', style: { '--pc': col }, title: 'Go to ' + p.name + "'s page", on: { click: () => api.followPeer(id) } },
          p.name, t('em', { text: pr && pr.page ? 'p.' + pr.page : '' }), p.connected === false ? t('em', { text: ' (offline)' }) : null));
      }
    }

    function update() {
      const s = api.state();
      if (!s) return;
      const now = api.now();
      const el = Math.max(0, now - s.startedLocal);
      timeB.textContent = U.fmtTime(s.over && s.finalMs != null ? s.finalMs : el);
      deB.textContent = s.deadEnds; hiB.textContent = s.hintsUsed; stB.textContent = Math.max(0, s.path.length - 1);
      deItem.classList.toggle('bad', s.deadEnds > 0);
      // title
      const p = s.p;
      title.textContent = p.title || 'Dungeon';
      sub.textContent = [p.mode, p.difficulty, p.subtitle || (p.size.pages + ' pages × ' + p.size.rows + ' rows')].filter(Boolean).join(' · ');
      // item badges
      const key = p.rules.join(',') + '|' + ACT_DEFS.map(d => d.on(s) ? 1 : 0).join('') + '|' + (s.act.weapons || []).join(',');
      if (key !== lastKey) {
        const was = lastKey; lastKey = key;
        U.clear(actHost);
        for (const d of ACT_DEFS) {
          if (!p.rules.includes(d.rule)) continue;
          const on = d.on(s);
          actHost.appendChild(t('span', { class: 'dd-act kind-' + d.kind + (on ? ' on' : ''), title: on ? d.label : d.off, role: 'img', 'aria-label': on ? d.label : d.off }, U.icon(d.icon)));
        }
        if (p.rules.includes('L2')) for (const [w, name] of WEAPONS) {
          const on = (s.act.weapons || []).includes(w);
          actHost.appendChild(t('span', { class: 'dd-act kind-' + w + (on ? ' on' : ''), title: on ? name + ' collected' : name + ' not collected', role: 'img', 'aria-label': on ? name + ' collected' : name + ' not collected' }, U.icon(w)));
        }
        actHost.hidden = actHost.childNodes.length === 0;
        void was;
      }
      // race box
      const race = s.mode === 'race';
      raceHost.hidden = !race;
      if (race) {
        const rival = Array.from(s.players.values()).find(x => x.id !== s.me) || {};
        const o = Object.assign({ percent: 0, connected: rival.connected !== false, deadEnds: 0, name: rival.name }, s.opp || {});
        if (rival.connected === false) o.connected = false;
        if (!o.name) o.name = rival.name;
        U.clear(raceHost);
        raceHost.append(t('span', null, '⚔ ', t('b', { text: o.name || 'Opponent' }), ' ', t('span', { class: o.connected === false ? 'off' : 'on', text: o.connected === false ? '● offline' : '● online' })),
          t('span', { class: 'bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(o.percent || 0), 'aria-label': 'Opponent progress' }, t('i', { style: { width: (o.percent || 0) + '%' } })),
          t('span', { text: (o.percent || 0) + '%' }), t('span', { text: o.deadEnds + ' dead ends' }),
          t('span', { text: 'penalty +' + s.deadEnds * 15 + 's (you)' }));
      }
      // lockout countdown
      const left = s.penaltyUntil ? s.penaltyUntil - (now + s.clockOffset) : 0;
      const locked = left > 0 && !s.over;
      lockHost.hidden = !locked;
      if (locked) lockHost.textContent = '⏳ Locked out ' + Math.ceil(left / 1000) + 's';
      // peers
      const coop = s.mode === 'coop';
      peerHost.hidden = !coop;
      if (coop) { const k = Array.from(s.players.keys()).join(',') + '|' + Array.from(s.peers.values()).map(x => x.page).join(',') + '|' + Array.from(s.players.values()).map(x => x.connected).join(','); if (k !== peerHost.dataset.k) { peerHost.dataset.k = k; peerChips(s); } }
      // toolbar state
      const pathMode = s.interact === 'path';
      btnMark.setAttribute('aria-pressed', String(!pathMode)); btnPath.setAttribute('aria-pressed', String(pathMode));
      markWrap.style.display = pathMode ? 'none' : 'contents'; pathGroup.hidden = !pathMode;
      for (const [name, x] of Object.entries(tools)) x.setAttribute('aria-pressed', String(s.tool === name));
      mUndo.disabled = s.markUndo.length === 0; mRedo.disabled = s.markRedo.length === 0; mClear.disabled = s.marks.size === 0 && s.notes.size === 0;
      pUndo.disabled = s.path.length <= 1 || s.busy; pReset.disabled = s.path.length <= 1 || s.busy;
      pRedo.disabled = s.redoPath.length === 0 || s.busy || locked;
      pCheck.disabled = s.over; pCheck.hidden = s.mode === 'race'; pSubmit.disabled = s.over;
      pSubmit.classList.toggle('ready', !!s.complete);
    }
    function say(text, kind) {
      msg.hidden = !text; msg.textContent = text || '';
      msg.className = 'dd-path-msg' + (kind ? ' ' + kind : '');
      if (text) U.live(text);
    }
    return { update, say, PEER_COLORS };
  }

  DDUI.createHud = createHud;
  DDUI.PEER_COLORS = PEER_COLORS;
})();
