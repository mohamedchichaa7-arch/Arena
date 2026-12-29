(() => {
  'use strict';
  const $ = s => document.getElementById(s);

  //  DOM refs 
  const authScreen   = $('authScreen');
  const lobbyScreen  = $('lobbyScreen');
  const loginEmail   = $('loginEmail');
  const loginPassword = $('loginPassword');
  const btnEmailLogin = $('btnEmailLogin');
  const btnGoogleLogin = $('btnGoogleLogin');
  const registerName  = $('registerName');
  const registerEmail = $('registerEmail');
  const registerPassword = $('registerPassword');
  const btnRegister   = $('btnRegister');
  const btnGoogleRegister = $('btnGoogleRegister');
  const tabLogin      = $('tabLogin');
  const tabRegister   = $('tabRegister');
  const loginForm     = $('loginForm');
  const registerForm  = $('registerForm');
  const authError     = $('authError');
  const roomNameInput = $('roomNameInput');
  const gameTypeSelect = $('gameTypeSelect');
  const maxPlayersSelect = $('maxPlayersSelect');
  const btnCreate     = $('btnCreate');
  const roomPasswordInput = $('roomPasswordInput');
  const roomGrid      = $('roomGrid');
  const emptyState    = $('emptyState');
  const userBadge     = $('userBadge');
  const btnSignOut    = $('btnSignOut');
  const btnLeaderboard = $('btnLeaderboard');
  const pwModal       = $('pwModal');
  const pwInput       = $('pwInput');
  const pwConfirm     = $('pwConfirm');
  const pwCancel      = $('pwCancel');
  const pwError       = $('pwError');
  const lbModal       = $('lbModal');
  const lbClose       = $('lbClose');
  const lbList        = $('lbList');
  const lbSubtitle    = $('lbSubtitle');
  const onlineList    = $('onlineList');
  const onlineCount   = $('onlineCount');

  let ws = null, myName = '', myToken = null;
  let pendingRoom = null;
  let pendingCreatePassword = null;
  let currentLbGame = 'maze';

  function escapeHtml(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

  //  Firebase Auth 
  fbAuth.onAuthStateChanged(async user => {
    document.getElementById('authLoading').style.display = 'none';
    if (user) {
      myToken = await user.getIdToken();
      sessionStorage.setItem('arena-token', myToken);
      sessionStorage.setItem('arena-uid', user.uid);
      myName = user.displayName || user.email.split('@')[0] || 'Player';
      sessionStorage.setItem('arena-name', myName);
      sessionStorage.setItem('arena-display-name', myName);
      showLobby();
    } else {
      showAuth();
    }
  });

  function showAuth() {
    authScreen.style.display = '';
    lobbyScreen.style.display = 'none';
    if (ws) { ws.close(); ws = null; }
  }

  function showLobby() {
    authScreen.style.display = 'none';
    lobbyScreen.style.display = '';
    userBadge.textContent = myName;
    roomNameInput.value = myName + "'s Room";
    checkTesterAndUnlock();
    connect();
  }

  async function checkTesterAndUnlock() {
    try {
      if (!fbAuth.currentUser) return;
      // Always get a fresh token — avoids 401s from stale sessionStorage tokens
      const token = await fbAuth.currentUser.getIdToken();
      sessionStorage.setItem('arena-token', token);
      const res = await fetch('/api/skins', { headers: { 'Authorization': 'Bearer ' + token } });
      if (!res.ok) return;
      const data = await res.json();
      if (data.isTester) {
        // Add Rami to game type dropdown
        if (!gameTypeSelect.querySelector('[value="rami"]')) {
          const opt = document.createElement('option');
          opt.value = 'rami'; opt.textContent = '🎴 Rami Tunisien';
          gameTypeSelect.appendChild(opt);
        }
        // Add Rami leaderboard tab
        const lbTabs = document.querySelector('.lb-tabs');
        if (lbTabs && !lbTabs.querySelector('[data-game="rami"]')) {
          const btn = document.createElement('button');
          btn.className = 'lb-tab'; btn.dataset.game = 'rami';
          btn.textContent = '🎴 Rami';
          btn.addEventListener('click', () => openLeaderboard('rami'));
          lbTabs.appendChild(btn);
        }
      }
    } catch {}
  }

  function setAuthError(msg) { authError.textContent = msg; }

  //  Auth: Login tab 
  tabLogin.addEventListener('click', () => {
    tabLogin.classList.add('active'); tabRegister.classList.remove('active');
    loginForm.style.display = ''; registerForm.style.display = 'none';
    setAuthError('');
  });
  tabRegister.addEventListener('click', () => {
    tabRegister.classList.add('active'); tabLogin.classList.remove('active');
    registerForm.style.display = ''; loginForm.style.display = 'none';
    setAuthError('');
  });

  function googleSignIn() {
    setAuthError('');
    const provider = new firebase.auth.GoogleAuthProvider();
    fbAuth.signInWithPopup(provider).catch(e => {
      if (e.code === 'auth/configuration-not-found') {
        setAuthError('Google Sign-In is not enabled. Please use email/password login.');
      } else if (e.code === 'auth/popup-blocked') {
        setAuthError('Popup was blocked. Please allow popups for this site and try again.');
      } else {
        setAuthError(e.message);
      }
    });
  }

  btnEmailLogin.addEventListener('click', () => {
    setAuthError('');
    const email = loginEmail.value.trim();
    const pw = loginPassword.value;
    if (!email || !pw) { setAuthError('Please fill in all fields.'); return; }
    fbAuth.signInWithEmailAndPassword(email, pw).catch(e => setAuthError(e.message));
  });

  loginPassword.addEventListener('keydown', e => { if (e.key === 'Enter') btnEmailLogin.click(); });
  btnGoogleLogin.addEventListener('click', googleSignIn);
  btnGoogleRegister.addEventListener('click', googleSignIn);

  btnRegister.addEventListener('click', async () => {
    setAuthError('');
    const name = registerName.value.trim();
    const email = registerEmail.value.trim();
    const pw = registerPassword.value;
    if (!name || !email || !pw) { setAuthError('Please fill in all fields.'); return; }
    if (pw.length < 6) { setAuthError('Password must be at least 6 characters.'); return; }
    try {
      const cred = await fbAuth.createUserWithEmailAndPassword(email, pw);
      await cred.user.updateProfile({ displayName: name });
    } catch (e) { setAuthError(e.message); }
  });

  btnSignOut.addEventListener('click', () => {
    sessionStorage.clear();
    fbAuth.signOut();
  });

  //  WebSocket 
  function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}`);
    ws.onopen = () => ws.send(JSON.stringify({ type: 'lobby', name: myName, token: sessionStorage.getItem('arena-token') || myToken || '' }));
    ws.onmessage = e => { try { handleMsg(JSON.parse(e.data)); } catch {} };
    ws.onclose = () => { setTimeout(() => { if (lobbyScreen.style.display !== 'none') connect(); }, 3000); };
    // Auto-refresh room list and online users every 20 s
    setInterval(() => {
      if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'lobby', name: myName, token: sessionStorage.getItem('arena-token') || myToken || '' }));
    }, 20000);
  }

  function wsSend(msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }

  function handleMsg(msg) {
    switch (msg.type) {
      case 'room-list':
        renderRooms(msg.rooms);
        if (msg.onlineUsers) renderOnlineUsers(msg.onlineUsers);
        break;
      case 'room-created':
        sessionStorage.setItem('arena-name', myName);
        if (pendingCreatePassword) {
          sessionStorage.setItem('arena-room-password', pendingCreatePassword);
          pendingCreatePassword = null;
        }
        window.location.href = '/' + msg.roomType + '?room=' + msg.roomId;
        break;
      case 'error': alert(msg.msg); break;
    }
  }

  function navigateToRoom(room, password) {
    sessionStorage.setItem('arena-name', myName);
    if (password) sessionStorage.setItem('arena-room-password', password);
    else sessionStorage.removeItem('arena-room-password');
    window.location.href = '/' + room.type + '?room=' + room.id;
  }

  //  Password modal 
  function openPwModal(room) {
    pendingRoom = room; pwInput.value = ''; pwError.textContent = '';
    pwModal.style.display = 'flex'; pwInput.focus();
  }
  function closePwModal() { pwModal.style.display = 'none'; pendingRoom = null; }
  function confirmPassword() {
    const pw = pwInput.value.trim();
    if (!pw) { pwError.textContent = 'Please enter a password.'; return; }
    if (!pendingRoom) return;
    navigateToRoom(pendingRoom, pw);
  }
  pwConfirm.addEventListener('click', confirmPassword);
  pwInput.addEventListener('keydown', e => { if (e.key === 'Enter') confirmPassword(); if (e.key === 'Escape') closePwModal(); });
  pwCancel.addEventListener('click', closePwModal);
  pwModal.addEventListener('click', e => { if (e.target === pwModal) closePwModal(); });

  function renderOnlineUsers(users) {
    onlineCount.textContent = users.length;
    onlineList.innerHTML = '';
    for (const name of users) {
      const el = document.createElement('div');
      el.className = 'online-user' + (name === myName ? ' is-me' : '');
      el.innerHTML = `<span class="ou-dot"></span>${escapeHtml(name)}${name === myName ? ' <em style="opacity:.5;font-style:normal">(you)</em>' : ''}`;
      onlineList.appendChild(el);
    }
  }

  //  Room list
  function renderRooms(rooms) {
    roomGrid.querySelectorAll('.room-card').forEach(el => el.remove());
    emptyState.style.display = rooms.length === 0 ? '' : 'none';
    for (const r of rooms) {
      const card = document.createElement('div');
      card.className = 'room-card';
      const icon = r.type === 'tetris' ? '\u{1F3AE}' : r.type === 'tictactoe' ? '\u2B55' : r.type === 'bluffrummy' ? '\u{1F0CF}' : r.type === 'rami' ? '\u{1F3B4}' : r.type === 'pool' ? '\u{1F3B1}' : r.type === 'battleship' ? '\u2693' : r.type === 'egame' ? '\u{1F451}' : r.type === 'snakesladders' ? '\u{1F40D}' : r.type === 'uno' ? '\u{1F3B4}' : r.type === 'tanks' ? '\u{1F3EE}' : r.type === 'bomberman' ? '\u{1F4A3}' : r.type === 'minesweeper' ? '\u{1F4A5}' : r.type === 'barricade' ? '\u{1F6A7}' : r.type === 'td' ? '\u{1F3F0}' : r.type === 'sudoku' ? '\u{1F522}' : r.type === 'geoguessr' ? '\u{1F30D}' : r.type === 'memoryduel' ? '\u{1F0CF}' : r.type === 'cryptogram' ? '\u{1F510}' : r.type === 'domino' ? '\u{1F9F1}' : r.type === 'beatrush' ? '\u26A1' : r.type === 'hangman' ? '\u{1FA80}' : r.type === 'wordle' ? '\u{1F7E9}' : r.type === 'chessstratego' ? '\u265F\uFE0F' : r.type === 'dungeon' ? '\u{1F4D6}' : r.type === 'phasmo' ? '\u{1F47B}' : '\u{1F3C1}';
      const statusCls = r.status === 'playing' ? 'playing' : 'waiting';
      const full = r.players >= r.maxPlayers;
      const lockBadge = r.locked ? '<span class="room-lock">\uD83D\uDD12</span>' : '';
      card.innerHTML = '<div class="room-card-header"><span class="room-type-icon">' + icon + '</span><span class="room-name">' + escapeHtml(r.name) + '</span>' + lockBadge + '<span class="room-status ' + statusCls + '">' + r.status + '</span></div><div class="room-meta"><span class="room-players"><span>' + r.players + '</span> / ' + r.maxPlayers + ' players</span><span class="room-id">' + r.id + '</span></div><div style="margin-top:.8rem;text-align:right"><button class="btn btn-join-room" ' + (full ? 'disabled' : '') + '>' + (full ? 'Full' : r.locked ? '\uD83D\uDD12 Join' : 'Join') + '</button></div>';
      card.querySelector('.btn-join-room').addEventListener('click', () => {
        if (r.locked) openPwModal(r); else navigateToRoom(r, null);
      });
      roomGrid.appendChild(card);
    }
  }

  btnCreate.addEventListener('click', () => {
    const roomName = roomNameInput.value.trim() || myName + "'s Room";
    const gameType = gameTypeSelect.value;
    const maxPlayers = parseInt(maxPlayersSelect.value);
    const password = roomPasswordInput.value.trim() || null;
    pendingCreatePassword = password;
    wsSend({ type: 'create-room', roomName, gameType, maxPlayers, password });
  });

  //  Leaderboard 
  const LB_SUBTITLES = {
    maze: 'Fastest race finish (seconds - lower is better)',
    tetris: 'Highest single-game score',
    tictactoe: 'Total wins',
    bluffrummy: 'Total wins',
    rami: 'Total round wins',
    pool: 'Total wins',
    battleship: 'Total wins',
    egame: 'Total wins',
    snakesladders: 'Total wins',
    uno: 'Total wins',
    tanks: 'Total wins',
    bomberman: 'Total match wins',
    minesweeper: 'Highest score',
    barricade: 'Total wins',
    td: 'Total match wins',
    ballescape: 'Highest level reached',
    sudoku: 'Highest puzzle score',
    geoguessr: 'Total match wins',
    memoryduel: 'Total wins',
    cryptogram: 'PvP wins',
    domino: 'Match wins',
    beatrush: 'Highest score',
    hangman: 'Total wins',
    wordle: 'Total wins',
    chessstratego: 'Total wins',
    dungeon: 'Dungeons conquered (daily, race & co-op wins)',
    phasmo: 'Ghosts identified',
  };

  // ── Game Picker ──
  const gamePicker = document.getElementById('gamePicker');
  if (gamePicker) {
    gamePicker.addEventListener('click', (e) => {
      const card = e.target.closest('.game-pick-card');
      if (!card) return;
      if (card.dataset.solo === 'true') {
        window.location.href = '/' + card.dataset.game;
        return;
      }
      gamePicker.querySelectorAll('.game-pick-card').forEach(c => c.classList.remove('selected'));
      card.classList.add('selected');
      gameTypeSelect.value = card.dataset.game;
    });
  }

  function openLeaderboard(game) {
    game = game || 'maze';
    currentLbGame = game;
    lbModal.style.display = 'flex';
    document.querySelectorAll('.lb-tab').forEach(t => {
      t.classList.toggle('active', t.dataset.game === game);
    });
    lbSubtitle.textContent = LB_SUBTITLES[game] || '';
    loadLeaderboard(game);
  }

  function loadLeaderboard(game) {
    lbList.innerHTML = '<div class="lb-loading">Loading...</div>';
    fetch('/api/leaderboard?game=' + game)
      .then(r => r.json())
      .then(entries => {
        lbList.innerHTML = '';
        if (!entries.length) {
          lbList.innerHTML = '<div class="lb-empty">No scores yet. Be the first!</div>';
          return;
        }
        const myUid = sessionStorage.getItem('arena-uid') || '';
        entries.forEach(e => {
          const rankClass = e.rank === 1 ? 'gold' : e.rank === 2 ? 'silver' : e.rank === 3 ? 'bronze' : 'other';
          const isMe = e.uid === myUid;
          let scoreText = '';
          if (game === 'maze') {
            const s = Math.round(e.score);
            scoreText = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
          } else {
            scoreText = e.score.toLocaleString();
          }
          const row = document.createElement('div');
          row.className = 'lb-row' + (isMe ? ' lb-row-me' : '');
          row.innerHTML = '<span class="lb-rank ' + rankClass + '">' + (e.rank === 1 ? '\uD83E\uDD47' : e.rank === 2 ? '\uD83E\uDD48' : e.rank === 3 ? '\uD83E\uDD49' : '#' + e.rank) + '</span><span class="lb-name' + (isMe ? ' is-me' : '') + '">' + escapeHtml(e.displayName || 'Player') + (isMe ? ' \u2605' : '') + '</span><span class="lb-score">' + scoreText + '</span>';
          lbList.appendChild(row);
        });
      })
      .catch(() => { lbList.innerHTML = '<div class="lb-empty">Could not load scores.</div>'; });
  }

  btnLeaderboard.addEventListener('click', () => openLeaderboard(currentLbGame));
  lbClose.addEventListener('click', () => { lbModal.style.display = 'none'; });
  lbModal.addEventListener('click', e => { if (e.target === lbModal) lbModal.style.display = 'none'; });
  document.querySelectorAll('.lb-tab').forEach(tab => {
    tab.addEventListener('click', () => openLeaderboard(tab.dataset.game));
  });
})();
