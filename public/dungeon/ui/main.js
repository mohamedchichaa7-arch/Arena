/* Dead End Codex UI — page bootstrap: platform join flow, screen router, sidebar, settings, reconnect banner. */
(function () {
  'use strict';
  const DDUI = window.DDUI;
  const U = DDUI.util, net = DDUI.net, store = DDUI.store;
  const $ = U.$;

  // ── URL / session (platform convention; ?mock=1 skips the room redirect) ──
  const params = new URLSearchParams(location.search);
  const MOCK = params.get('mock') === '1';
  let roomId = params.get('room');
  const myName = sessionStorage.getItem('arena-name') || (MOCK ? 'You' : 'Player');
  if (!roomId && !MOCK) { location.href = '/'; return; }
  if (!roomId) roomId = 'MOCK1';

  // ── Screen router ───────────────────────────────────────────────
  DDUI.screens = DDUI.screens || {};
  let current = null;
  DDUI.go = function (name, p) {
    const next = DDUI.screens[name];
    if (!next && name !== 'play') { console.warn('[dd] unknown screen', name); return; }
    const prev = current && DDUI.screens[current];
    if (prev && prev.hide && current !== name) prev.hide();
    document.querySelectorAll('.dd-screen').forEach(s => { s.hidden = s.id !== 'screen-' + name; });
    current = name;
    document.body.dataset.screen = name;
    if (next && next.show) next.show(p || {});
    if (name === 'play' && DDUI.play) DDUI.play.onShow();
    $('sidebar').classList.remove('open');
    window.scrollTo(0, 0);
  };
  DDUI.currentScreen = () => current;
  DDUI.screens.play = { show() { U.status('Dungeon'); } };

  // ── Header ──────────────────────────────────────────────────────
  $('roomBadge').textContent = 'Room ' + roomId + (MOCK ? ' · MOCK' : '');
  $('btnBack').addEventListener('click', () => { net.close(); location.href = '/'; });
  $('btnToggleSidebar').addEventListener('click', () => {
    if (window.matchMedia('(max-width: 900px)').matches) $('sidebar').classList.toggle('open');
    else document.querySelector('.layout').classList.toggle('side-closed');
  });
  $('btnSideMenu').addEventListener('click', () => DDUI.go('menu'));
  const openModal = id => { $(id).style.display = 'flex'; const b = $(id).querySelector('button, input, select'); if (b) b.focus(); };
  const closeModal = id => { $(id).style.display = 'none'; };
  $('btnSettings').addEventListener('click', () => { syncSettingsForm(); openModal('settingsModal'); });
  $('btnCloseSettings').addEventListener('click', () => closeModal('settingsModal'));
  $('btnRules').addEventListener('click', () => openModal('rulesModal'));
  $('btnCloseRules').addEventListener('click', () => closeModal('rulesModal'));
  $('btnOpenCodex').addEventListener('click', () => { closeModal('rulesModal'); DDUI.go('codex', {}); });
  for (const id of ['settingsModal', 'rulesModal']) {
    $(id).addEventListener('click', e => { if (e.target === $(id)) closeModal(id); });
  }
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') for (const id of ['settingsModal', 'rulesModal']) if ($(id).style.display !== 'none') closeModal(id);
  });

  // ── Settings ────────────────────────────────────────────────────
  function applySettings() {
    const s = store.settings();
    document.body.classList.toggle('dd-colorblind', !!s.colorblind);
    document.body.classList.toggle('dd-reduce-motion', s.reduceMotion === 'on');
    document.body.classList.toggle('dd-allow-motion', s.reduceMotion === 'off');
    DDUI.audio.setEnabled(!!s.sound);
    if (DDUI.play) DDUI.play.applySettings();
    if (DDUI.codex && DDUI.codex.applySettings) DDUI.codex.applySettings();
  }
  function syncSettingsForm() {
    const s = store.settings();
    $('vSound').checked = !!s.sound; $('vColorBlind').checked = !!s.colorblind;
    $('vReduce').checked = s.reduceMotion === 'on' || (s.reduceMotion === 'auto' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    $('vRowNums').checked = s.rowNums !== false; $('vTooltips').checked = s.tooltips !== false; $('vPathNums').checked = s.pathNumbers !== false;
    $('vLayout').value = s.layout || 'auto';
  }
  const bindSetting = (id, key, read) => $(id).addEventListener('change', () => { store.setSetting(key, read($(id))); if (key === 'sound' && $(id).checked) DDUI.audio.play('click'); applySettings(); });
  bindSetting('vSound', 'sound', e => e.checked);
  bindSetting('vColorBlind', 'colorblind', e => e.checked);
  bindSetting('vReduce', 'reduceMotion', e => e.checked ? 'on' : 'off');
  bindSetting('vRowNums', 'rowNums', e => e.checked);
  bindSetting('vTooltips', 'tooltips', e => e.checked);
  bindSetting('vPathNums', 'pathNumbers', e => e.checked);
  bindSetting('vLayout', 'layout', e => e.value);
  applySettings();

  // ── Players, chat ───────────────────────────────────────────────
  function renderPlayers() {
    const list = $('playerList');
    U.clear(list);
    $('playerCount').textContent = net.players.size;
    for (const [id, p] of net.players) {
      list.appendChild(U.el('div', { class: 'player-item' + (id === net.myId ? ' is-me' : '') + (p.connected === false ? ' off' : '') },
        U.el('span', { class: 'pdot', title: p.connected === false ? 'offline' : 'online' }), U.el('span', { text: p.name + (id === net.leaderId ? ' 👑' : '') + (id === net.myId ? ' (you)' : '') }),
        p.connected === false ? U.el('small', { text: 'reconnecting' }) : null));
    }
    $('chatBox').hidden = net.players.size < 2;
    const side = $('sideMode');
    U.clear(side);
    side.append(U.el('div', null, 'Room ', U.el('b', { text: roomId })), U.el('div', null, net.isHost() ? 'You are the host.' : 'Host: ' + ((net.players.get(net.leaderId) || {}).name || '—')));
  }
  net.on('players', renderPlayers);
  $('chatForm').addEventListener('submit', e => {
    e.preventDefault();
    const t = $('chatInput').value.trim();
    if (!t) return;
    net.send({ type: 'chat', text: t });
    addChat(myName, t, true);
    $('chatInput').value = '';
  });
  $('chatInput').addEventListener('keydown', e => e.stopPropagation());
  function addChat(name, text, mine) {
    const log = $('chatLog');
    log.appendChild(U.el('p', null, U.el('b', { text: (mine ? 'You' : name) + ': ' }), document.createTextNode(text)));
    log.scrollTop = log.scrollHeight;
    while (log.childNodes.length > 60) log.removeChild(log.firstChild);
  }
  net.on('chat', m => { addChat(m.name || 'Player', m.text || ''); if (!m.mine) U.toast((m.name || 'Player') + ': ' + (m.text || ''), null, 2600); });

  // ── Connection lifecycle ────────────────────────────────────────
  const banner = $('reconnectBanner');
  function showBanner(text, kind) { banner.hidden = !text; banner.textContent = text || ''; banner.className = 'dd-banner' + (kind ? ' ' + kind : ''); }
  let firstJoin = true;
  net.on('room-joined', () => {
    U.status('Room ' + roomId + ' · ' + net.players.size + ' player(s)');
    renderPlayers();
    if (firstJoin) { firstJoin = false; DDUI.go('menu'); }
  });
  net.on('fatal', m => {
    if (firstJoin || !net.joined) { U.status('Disconnected. Returning to lobby…'); alert(m.msg || 'Could not join the room.'); location.href = '/'; }
  });
  net.on('disconnected', () => showBanner('Connection lost — Reconnecting… (up to 60 s)', ''));
  net.on('grace', ms => showBanner('Reconnecting… ' + Math.ceil(ms / 1000) + ' s left before returning to the lobby.', ''));
  net.on('reconnected', () => { showBanner('Reconnected — picking up where you left off.', 'good'); setTimeout(() => showBanner(''), 2800); });
  net.on('gave-up', () => { showBanner('Could not reconnect. Returning to the lobby…', 'bad'); setTimeout(() => { location.href = '/'; }, 2200); });

  // ── Puzzle flow ─────────────────────────────────────────────────
  net.on('dd-generating', m => DDUI.go('loading', m));
  net.on('dd-puzzle', m => {
    DDUI.go('play');
    DDUI.play.load(m);
  });
  net.on('dd-error', m => U.toast(m.msg || 'The dungeon complains.', 'warn'));

  // ── Start ───────────────────────────────────────────────────────
  U.status('Connecting…');
  net.init({ roomId, name: myName });
  DDUI.go('menu');   // shown immediately; join completes in the background
  net.connect();
  window.addEventListener('beforeunload', () => net.close());
})();
