/* Dead End Codex UI — WebSocket layer: platform join-room flow, dd-* dispatch and 60 s auto-reconnect.
 * In the ?mock=1 dev harness the socket is replaced by DDUI.mock.createSocket() (see mock-net.js). */
(function () {
  'use strict';
  const DDUI = window.DDUI = window.DDUI || {};
  const GRACE_MS = 60000;

  const net = {
    roomId: null, myName: 'Player', myId: null, leaderId: null,
    players: new Map(),       // id -> {id, name, connected}
    status: 'idle',           // idle | connecting | online | reconnecting | failed
    joined: false,
    graceLeftMs: 0,
  };
  let ws = null, password = null, closing = false, reconnectStart = 0, attempt = 0, timer = null, tick = null;
  const listeners = new Map();
  const statusListeners = new Set();

  function on(type, fn) {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
    return () => listeners.get(type).delete(fn);
  }
  function emit(type, msg) {
    const set = listeners.get(type);
    if (set) for (const fn of Array.from(set)) { try { fn(msg); } catch (e) { console.error('[dd net] handler for ' + type + ' failed', e); } }
    const any = listeners.get('*');
    if (any) for (const fn of Array.from(any)) { try { fn(msg); } catch (e) { console.error(e); } }
  }
  function setStatus(s) {
    if (net.status === s) return;
    net.status = s;
    for (const fn of Array.from(statusListeners)) { try { fn(s); } catch (e) { console.error(e); } }
  }
  function onStatus(fn) { statusListeners.add(fn); return () => statusListeners.delete(fn); }

  function init(opts) {
    net.roomId = opts.roomId;
    net.myName = opts.name || 'Player';
    // the platform clears the sessionStorage copy after the first join, so keep it in memory for reconnects
    password = sessionStorage.getItem('arena-room-password') || undefined;
  }

  async function freshToken() {
    try {
      if (typeof fbAuth !== 'undefined' && fbAuth.currentUser) return await fbAuth.currentUser.getIdToken();
    } catch (e) { /* fall back to the stored token */ }
    return sessionStorage.getItem('arena-token') || '';
  }

  function makeSocket() {
    if (DDUI.mock && DDUI.mock.enabled) return DDUI.mock.createSocket();
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    return new WebSocket(proto + '://' + location.host);
  }

  function connect() {
    clearTimeout(timer);
    closing = false;
    setStatus(net.joined ? 'reconnecting' : 'connecting');
    let sock;
    try { sock = makeSocket(); } catch (e) { onClosed(); return; }
    ws = sock;
    sock.onopen = async () => {
      const token = await freshToken();
      send({ type: 'join-room', roomId: net.roomId, name: net.myName, password, token });
      sessionStorage.removeItem('arena-room-password');
    };
    sock.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch (err) { return; } handle(m); };
    sock.onclose = () => { if (ws === sock) onClosed(); };
    sock.onerror = () => { /* onclose follows */ };
  }

  function handle(m) {
    switch (m.type) {
      case 'room-joined': {
        const wasReconnect = net.joined && reconnectStart > 0;
        net.myId = m.myId; net.leaderId = m.leaderId;
        net.players.clear();
        net.players.set(net.myId, { id: net.myId, name: net.myName, connected: true });
        for (const p of m.players || []) net.players.set(p.id, { id: p.id, name: p.name, connected: true });
        net.joined = true; reconnectStart = 0; attempt = 0; clearInterval(tick);
        setStatus('online');
        emit('players', null);
        emit('room-joined', m);
        if (wasReconnect) emit('reconnected', m);
        return;
      }
      case 'player-joined':
        net.players.set(m.id, { id: m.id, name: m.name, connected: true });
        if (m.leaderId) net.leaderId = m.leaderId;
        emit('players', m);
        break;
      case 'player-left':
        net.players.delete(m.id);
        if (m.leaderId) net.leaderId = m.leaderId;
        else if (net.leaderId === m.id) net.leaderId = net.players.keys().next().value || net.myId;
        emit('players', m);
        break;
      case 'dd-player-status': {
        const p = net.players.get(m.id);
        if (p) { p.connected = !!m.connected; p.graceMs = m.graceMs; if (m.name) p.name = m.name; }
        emit('players', m);
        break;
      }
      case 'error':
        if (!net.joined) { emit('fatal', m); return; }
        break;
      default: break;
    }
    emit(m.type, m);
  }

  function onClosed() {
    ws = null;
    if (closing) return;
    if (!net.joined) { setStatus('failed'); emit('fatal', { msg: 'Disconnected.' }); return; }
    if (!reconnectStart) {
      reconnectStart = Date.now();
      tick = setInterval(() => {
        net.graceLeftMs = Math.max(0, GRACE_MS - (Date.now() - reconnectStart));
        emit('grace', net.graceLeftMs);
      }, 500);
      emit('disconnected', null);
    }
    const elapsed = Date.now() - reconnectStart;
    if (elapsed >= GRACE_MS) { clearInterval(tick); setStatus('failed'); emit('gave-up', null); return; }
    setStatus('reconnecting');
    const delay = Math.min(4000, 400 * Math.pow(2, attempt++));
    timer = setTimeout(connect, delay);
  }

  function send(msg) {
    if (ws && ws.readyState === 1) { ws.send(JSON.stringify(msg)); return true; }
    return false;
  }
  function isHost() { return net.leaderId != null && net.leaderId === net.myId; }
  function close() { closing = true; clearTimeout(timer); clearInterval(tick); if (ws) try { ws.close(); } catch (e) { /* ignore */ } }
  /** Dev helper: behaves like a network drop. */
  function simulateDrop() { if (ws) { const s = ws; ws = null; try { s.close(); } catch (e) { /* ignore */ } onClosed(); } }

  Object.assign(net, { init, connect, send, on, onStatus, isHost, close, simulateDrop, GRACE_MS });
  DDUI.net = net;
})();
