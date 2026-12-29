(() => {
  'use strict';

  // ── Firebase & Auth ──────────────────────────────────────────────
  const firebaseConfig = {
    apiKey: "AIzaSyDLSP7XemGQPY0xVLNrLi2P3u7lWEv2Ov0",
    authDomain: "arena-61666.firebaseapp.com",
    projectId: "arena-61666",
    storageBucket: "arena-61666.firebasestorage.app",
    messagingSenderId: "257790785948",
    appId: "1:257790785948:web:c1f24ab7fe38a07c3f7cf5"
  };

  if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
  const auth = firebase.auth();

  // ── Session & Connection ─────────────────────────────────────────
  const urlParams = new URLSearchParams(window.location.search);
  const roomId = urlParams.get('room');
  if (!roomId) {
    alert('No room ID provided');
    window.location.href = '/';
  }

  let ws = null;
  let myId = null;
  let myName = sessionStorage.getItem('playerName') || 'Player';
  let token = null;
  let isHost = false;

  // ── Game State ───────────────────────────────────────────────────
  let gameState = {
    phase: 'lobby',
    seed: 0,
    mapId: null,
    difficultyId: null,
    players: new Map(),
    myPlayer: null,
  };

  // ── DOM Elements ─────────────────────────────────────────────────
  const statusEl = document.getElementById('status');
  const lobbyEl = document.getElementById('lobby');
  const startBtn = document.getElementById('startBtn');
  const mapSelect = document.getElementById('mapSelect');
  const difficultySelect = document.getElementById('difficultySelect');
  const playerListEl = document.getElementById('playerList');
  const canvas = document.getElementById('gameCanvas');
  const ctx = canvas.getContext('2d');
  const messageEl = document.getElementById('message');
  const messageTitleEl = document.getElementById('messageTitle');
  const messageTextEl = document.getElementById('messageText');
  const messageBtn = document.getElementById('messageBtn');

  // ── Canvas Setup ─────────────────────────────────────────────────
  function resizeCanvas() {
    canvas.width = canvas.clientWidth;
    canvas.height = canvas.clientHeight;
  }
  window.addEventListener('resize', resizeCanvas);
  resizeCanvas();

  // ── Authentication ───────────────────────────────────────────────
  auth.onAuthStateChanged(async user => {
    if (!user) {
      window.location.href = '/';
      return;
    }
    token = await user.getIdToken();
    myName = user.displayName || myName;
    connect();
  });

  // ── WebSocket Connection ─────────────────────────────────────────
  function connect() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${protocol}//${window.location.host}`);

    ws.addEventListener('open', () => {
      statusEl.textContent = 'Connected';
      ws.send(JSON.stringify({
        type: 'join-room',
        roomId,
        token,
        name: myName,
      }));
    });

    ws.addEventListener('message', evt => {
      const msg = JSON.parse(evt.data);
      handleMessage(msg);
    });

    ws.addEventListener('close', () => {
      statusEl.textContent = 'Disconnected';
      showMessage('Connection Lost', 'You have been disconnected from the server.');
    });

    ws.addEventListener('error', () => {
      statusEl.textContent = 'Connection Error';
    });
  }

  // ── Message Handlers ─────────────────────────────────────────────
  function handleMessage(msg) {
    switch (msg.type) {
      case 'room-state':
        handleRoomState(msg);
        break;

      case 'player-joined':
        handlePlayerJoined(msg);
        break;

      case 'player-left':
        handlePlayerLeft(msg);
        break;

      case 'phasmo-init':
        handlePhasmoInit(msg);
        break;

      case 'phasmo-snapshot':
        handlePhasmoSnapshot(msg);
        break;

      case 'phasmo-phase-change':
        gameState.phase = msg.phase;
        statusEl.textContent = `Phase: ${msg.phase}`;
        break;

      case 'phasmo-player-action':
        // Handle other player actions
        break;

      case 'phasmo-player-ready':
        // Update ready status
        break;

      case 'phasmo-player-guessed':
        // Update journal status
        break;

      case 'phasmo-end':
        handlePhasmoEnd(msg);
        break;

      case 'phasmo-player-left':
        handlePlayerLeft(msg);
        break;

      case 'error':
        showMessage('Error', msg.msg);
        break;
    }
  }

  function handleRoomState(msg) {
    myId = msg.yourId;
    isHost = msg.players && msg.players.length > 0 && msg.players[0].id === myId;

    // Show lobby if waiting
    if (msg.status === 'waiting') {
      lobbyEl.classList.remove('hidden');
      startBtn.disabled = !isHost;
    }

    // Update player list
    if (msg.players) {
      msg.players.forEach(p => {
        gameState.players.set(p.id, {
          id: p.id,
          name: p.name,
          sanity: 100,
          alive: true,
        });
      });
      updatePlayerList();
    }
  }

  function handlePlayerJoined(msg) {
    gameState.players.set(msg.id, {
      id: msg.id,
      name: msg.name,
      sanity: 100,
      alive: true,
    });
    updatePlayerList();
  }

  function handlePlayerLeft(msg) {
    gameState.players.delete(msg.id || msg.playerId);
    updatePlayerList();
  }

  function handlePhasmoInit(msg) {
    gameState.phase = msg.phase;
    gameState.seed = msg.seed;
    gameState.mapId = msg.mapId;
    gameState.difficultyId = msg.difficultyId;

    lobbyEl.classList.add('hidden');
    statusEl.textContent = `Phase: ${msg.phase}`;

    // Load map and start game loop
    loadGameData();
  }

  function handlePhasmoSnapshot(msg) {
    // Server authoritative snapshot
    if (msg.players) {
      msg.players.forEach(p => {
        const player = gameState.players.get(p.id);
        if (player) {
          player.x = p.x;
          player.y = p.y;
          player.floor = p.floor;
          player.sanity = p.sanity;
          player.alive = p.alive;
        }
      });
    }
    updatePlayerList();
  }

  function handlePhasmoEnd(msg) {
    gameState.phase = 'results';
    statusEl.textContent = 'Investigation Complete';
    showMessage('Investigation Complete', `Reason: ${msg.reason}`);
  }

  // ── UI Updates ───────────────────────────────────────────────────
  function updatePlayerList() {
    playerListEl.innerHTML = '';
    gameState.players.forEach(p => {
      const item = document.createElement('div');
      item.className = 'player-item';
      item.innerHTML = `
        <span class="player-name">${p.name}${p.id === myId ? ' (You)' : ''}</span>
        <span class="player-sanity">${Math.floor(p.sanity)}%</span>
      `;
      playerListEl.appendChild(item);
    });
  }

  function showMessage(title, text) {
    messageTitleEl.textContent = title;
    messageTextEl.textContent = text;
    messageEl.style.display = 'block';
  }

  messageBtn.addEventListener('click', () => {
    messageEl.style.display = 'none';
  });

  // ── Game Data Loading ────────────────────────────────────────────
  let mapData = null;
  let ghostsData = null;
  let equipmentData = null;
  let difficultyData = null;

  async function loadGameData() {
    try {
      const [mapRes, ghostsRes, equipmentRes, difficultyRes] = await Promise.all([
        fetch('/phasmo-data/maps.json'),
        fetch('/phasmo-data/ghosts.json'),
        fetch('/phasmo-data/equipment.json'),
        fetch('/phasmo-data/difficulty.json'),
      ]);

      mapData = await mapRes.json();
      ghostsData = await ghostsRes.json();
      equipmentData = await equipmentRes.json();
      difficultyData = await difficultyRes.json();

      startGameLoop();
    } catch (err) {
      console.error('Failed to load game data:', err);
      showMessage('Error', 'Failed to load game data');
    }
  }

  // ── Game Loop ────────────────────────────────────────────────────
  let lastFrameTime = 0;

  function startGameLoop() {
    requestAnimationFrame(gameLoop);
  }

  function gameLoop(timestamp) {
    const dt = lastFrameTime ? (timestamp - lastFrameTime) / 1000 : 0;
    lastFrameTime = timestamp;

    // Update
    updateInput();

    // Render
    render();

    requestAnimationFrame(gameLoop);
  }

  // ── Input Handling ───────────────────────────────────────────────
  const keys = {
    left: false,
    right: false,
    up: false,
    down: false,
    sprint: false,
  };

  let mouseAngle = 0;

  window.addEventListener('keydown', e => {
    if (e.key === 'a' || e.key === 'ArrowLeft') keys.left = true;
    if (e.key === 'd' || e.key === 'ArrowRight') keys.right = true;
    if (e.key === 'w' || e.key === 'ArrowUp') keys.up = true;
    if (e.key === 's' || e.key === 'ArrowDown') keys.down = true;
    if (e.key === 'Shift') keys.sprint = true;
  });

  window.addEventListener('keyup', e => {
    if (e.key === 'a' || e.key === 'ArrowLeft') keys.left = false;
    if (e.key === 'd' || e.key === 'ArrowRight') keys.right = false;
    if (e.key === 'w' || e.key === 'ArrowUp') keys.up = false;
    if (e.key === 's' || e.key === 'ArrowDown') keys.down = false;
    if (e.key === 'Shift') keys.sprint = false;
  });

  canvas.addEventListener('mousemove', e => {
    const rect = canvas.getBoundingClientRect();
    const centerX = rect.width / 2;
    const centerY = rect.height / 2;
    const dx = e.clientX - rect.left - centerX;
    const dy = e.clientY - rect.top - centerY;
    mouseAngle = Math.atan2(dy, dx);
  });

  let lastInputSent = 0;
  const INPUT_SEND_RATE = 1000 / 20; // 20 Hz

  function updateInput() {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (gameState.phase !== 'investigation' && gameState.phase !== 'setup') return;

    const now = Date.now();
    if (now - lastInputSent < INPUT_SEND_RATE) return;
    lastInputSent = now;

    ws.send(JSON.stringify({
      type: 'phasmo-input',
      left: keys.left,
      right: keys.right,
      up: keys.up,
      down: keys.down,
      sprint: keys.sprint,
      angle: mouseAngle,
    }));
  }

  // ── Rendering ────────────────────────────────────────────────────
  function render() {
    ctx.fillStyle = '#0f0f1a';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    if (gameState.phase === 'lobby') {
      renderLobbyScreen();
    } else if (gameState.phase === 'setup' || gameState.phase === 'investigation') {
      renderGame();
    } else if (gameState.phase === 'results') {
      renderResultsScreen();
    }
  }

  function renderLobbyScreen() {
    ctx.fillStyle = '#a78bfa';
    ctx.font = '24px Orbitron';
    ctx.textAlign = 'center';
    ctx.fillText('Waiting for host to start...', canvas.width / 2, canvas.height / 2);
  }

  function renderGame() {
    if (!mapData) return;

    // Basic placeholder rendering
    ctx.fillStyle = '#1a1a2e';
    ctx.fillRect(50, 50, canvas.width - 100, canvas.height - 100);

    // Draw players
    gameState.players.forEach(p => {
      if (!p.alive) return;

      const x = 100 + (p.x || 0) * 10;
      const y = 100 + (p.y || 0) * 10;

      ctx.fillStyle = p.id === myId ? '#06b6d4' : '#a78bfa';
      ctx.beginPath();
      ctx.arc(x, y, 10, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#e0e0ff';
      ctx.font = '12px Inter';
      ctx.textAlign = 'center';
      ctx.fillText(p.name, x, y - 15);
    });

    // Instructions
    ctx.fillStyle = '#94a3b8';
    ctx.font = '14px Inter';
    ctx.textAlign = 'left';
    ctx.fillText('WASD: Move | Shift: Sprint | Mouse: Aim', 20, canvas.height - 20);
  }

  function renderResultsScreen() {
    ctx.fillStyle = '#a78bfa';
    ctx.font = '32px Orbitron';
    ctx.textAlign = 'center';
    ctx.fillText('Investigation Complete', canvas.width / 2, canvas.height / 2);
  }

  // ── Lobby Actions ────────────────────────────────────────────────
  startBtn.addEventListener('click', () => {
    if (!isHost || !ws || ws.readyState !== WebSocket.OPEN) return;

    ws.send(JSON.stringify({
      type: 'phasmo-start',
      mapId: mapSelect.value,
      difficultyId: difficultySelect.value,
    }));

    startBtn.disabled = true;
  });

  // ── Cleanup ──────────────────────────────────────────────────────
  window.addEventListener('beforeunload', () => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'phasmo-leave' }));
    }
  });
})();
