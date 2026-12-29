const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { createHmac, randomInt } = require('crypto');
const admin = require('firebase-admin');
const beatgame = require('./beatgame-audio');

// ── Firebase Admin SDK ──────────────────────────────────────────
let serviceAccount;
if (process.env.FIREBASE_SERVICE_ACCOUNT) {
  serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
} else {
  serviceAccount = require('./service-account.json');
}

const appCredential = admin.credential.cert(serviceAccount);
admin.initializeApp({
  credential: appCredential,
});
const db = admin.firestore();

// ── Firestore auto-provisioning ─────────────────────────────────
let firestoreReady = false;

async function tryCreateFirestoreDatabase() {
  try {
    const tokenObj = await appCredential.getAccessToken();
    const projectId = serviceAccount.project_id;
    const createUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases?databaseId=(default)`;
    const createRes = await fetch(createUrl, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${tokenObj.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'FIRESTORE_NATIVE', locationId: 'eur3' }),
    });
    if (createRes.ok || createRes.status === 409) {
      log('info', 'firestore-created', { status: createRes.status });
      await new Promise(r => setTimeout(r, 4000));
      return true;
    }
    const body = await createRes.text();
    log('error', 'firestore-create-failed', { status: createRes.status, body });
    return false;
  } catch (createErr) {
    log('warn', 'firestore-create-skipped', { err: createErr.message.split('\n')[0] });
    return false;
  }
}

async function ensureFirestoreDatabase() {
  try {
    await db.listCollections();
    firestoreReady = true;
    log('info', 'firestore-ready', {});
    return true;
  } catch (err) {
    const notFound = err.code === 5 || (err.message && (err.message.includes('NOT_FOUND') || err.message.includes('does not exist')));
    if (!notFound) {
      log('warn', 'firestore-warn', { err: err.message.split('\n')[0] });
      // Still mark ready — may succeed on actual requests
      firestoreReady = true;
      return true;
    }
    log('warn', 'firestore-creating', { msg: 'Firestore database not found — attempting auto-create…' });
    const created = await tryCreateFirestoreDatabase();
    if (created) {
      try { await db.listCollections(); firestoreReady = true; return true; } catch {}
    }
    // Auto-create failed (e.g. local SSL proxy). Retry silently in background every 30s.
    log('warn', 'firestore-manual-setup', {
      msg: 'Auto-create failed. Go to https://console.firebase.google.com/project/' +
           serviceAccount.project_id + '/firestore → click "Create database" → choose Native mode → nam5 region. Server will detect it automatically.',
    });
    const retryInterval = setInterval(async () => {
      try {
        await db.listCollections();
        firestoreReady = true;
        clearInterval(retryInterval);
        log('info', 'firestore-ready', { msg: 'Firestore is now ready!' });
      } catch {}
    }, 30_000);
    return false;
  }
}

async function ensureFirestoreIndexes() {
  try {
    const tokenObj = await appCredential.getAccessToken();
    const projectId = serviceAccount.project_id;
    const base = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/collectionGroups/leaderboard/indexes`;
    const headers = { 'Authorization': `Bearer ${tokenObj.access_token}`, 'Content-Type': 'application/json' };

    const needed = [
      // maze: game ASC + score ASC
      { queryScope: 'COLLECTION', fields: [{ fieldPath: 'game', order: 'ASCENDING' }, { fieldPath: 'score', order: 'ASCENDING' }, { fieldPath: '__name__', order: 'ASCENDING' }] },
      // tetris/tictactoe/bluffrummy: game ASC + score DESC
      { queryScope: 'COLLECTION', fields: [{ fieldPath: 'game', order: 'ASCENDING' }, { fieldPath: 'score', order: 'DESCENDING' }, { fieldPath: '__name__', order: 'DESCENDING' }] },
    ];

    for (const index of needed) {
      const r = await fetch(base, { method: 'POST', headers, body: JSON.stringify(index) });
      if (r.ok) {
        log('info', 'firestore-index-creating', { fields: index.fields.map(f => f.fieldPath + ':' + f.order).join(',') });
      } else if (r.status === 409 || r.status === 403) {
        // 409 = already exists, 403 = service account lacks index-create IAM role (indexes exist or must be created manually) — both are fine
      } else {
        const body = await r.text();
        log('warn', 'firestore-index-warn', { status: r.status, body });
      }
    }
  } catch (err) {
    log('warn', 'firestore-index-skip', { err: err.message.split('\n')[0] });
  }
}


// For maze: lower score (time) is better. For all others: higher is better.
const VALID_GAMES = new Set(['maze', 'tetris', 'tictactoe', 'bluffrummy', 'rami', 'pool', 'battleship', 'egame', 'snakesladders', 'uno', 'tanks', 'bomberman', 'minesweeper', 'barricade', 'td', 'ballescape', 'sudoku', 'geoguessr', 'memoryduel', 'cryptogram', 'cryptogram_easy', 'cryptogram_normal', 'cryptogram_hard', 'cryptogram_expert', 'domino', 'beatrush', 'hangman', 'wordle', 'chessstratego', 'dungeon', 'phasmo']);
const LOWER_IS_BETTER = new Set(['maze']);
const WIN_INCREMENT_GAMES = new Set(['tictactoe', 'bluffrummy', 'rami', 'pool', 'battleship', 'egame', 'snakesladders', 'uno', 'tanks', 'bomberman', 'barricade', 'td', 'sudoku', 'geoguessr', 'memoryduel', 'cryptogram', 'domino', 'hangman', 'wordle', 'chessstratego', 'dungeon', 'phasmo']);

const ROOM_PW_SECRET = process.env.ROOM_PW_SECRET || 'arena-room-secret-default';
function hashRoomPw(pw) { return createHmac('sha256', ROOM_PW_SECRET).update(pw).digest('hex'); }

const PORT = process.env.PORT || 3009;

// ── Logging ─────────────────────────────────────────────────────
const startTime = Date.now();
let totalConnections = 0;

function log(level, event, data = {}) {
  const ts = new Date().toISOString();
  const uptime = Math.floor((Date.now() - startTime) / 1000);
  const parts = [`[${ts}]`, `[${level.toUpperCase()}]`, `[${event}]`];
  const extras = Object.entries(data).map(([k, v]) => `${k}=${v}`).join(' ');
  if (extras) parts.push(extras);
  parts.push(`| uptime=${uptime}s conns=${conns.size} rooms=${rooms.size}`);
  console.log(parts.join(' '));
}

// ── Static file server ──────────────────────────────────────────
const MIME = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript',
  '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon',
};
const PUBLIC = path.join(__dirname, 'public');

// Route /maze and /tetris to their HTML files
const ROUTES = { '/': '/lobby.html', '/maze': '/maze.html', '/tetris': '/tetris.html', '/tictactoe': '/tictactoe.html', '/bluffrummy': '/bluffrummy.html', '/rami': '/rami.html', '/pool': '/pool.html', '/battleship': '/battleship.html', '/egame': '/egame.html', '/snakesladders': '/snakesladders.html', '/uno': '/uno.html', '/tanks': '/tanks.html', '/bomberman': '/bomberman.html', '/minesweeper': '/minesweeper.html', '/barricade': '/barricade.html', '/td': '/td.html', '/ballescape': '/ballescape.html', '/darkweb': '/darkweb.html', '/sudoku': '/sudoku.html', '/geoguessr': '/geoguessr.html', '/memoryduel': '/memoryduel.html', '/cryptogram': '/cryptogram.html', '/domino': '/domino.html', '/beatrush': '/beatrush.html', '/hangman': '/hangman.html', '/wordle': '/wordle.html', '/chessstratego': '/chessstratego.html', '/dungeon': '/dungeon.html', '/phasmo': '/phasmo.html' };

const httpServer = http.createServer((req, res) => {
  const urlPath = req.url.split('?')[0];

  // ── API: GET /api/leaderboard?game=X ────────────────────────
  if (req.method === 'GET' && urlPath === '/api/leaderboard') {
    if (!firestoreReady) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Database not ready yet', entries: [] }));
    }
    const params = new URLSearchParams(req.url.split('?')[1] || '');
    const game = params.get('game') || 'maze';
    if (!VALID_GAMES.has(game)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Invalid game' }));
    }
    const order = LOWER_IS_BETTER.has(game) ? 'asc' : 'desc';
    db.collection('leaderboard')
      .where('game', '==', game)
      .orderBy('score', order)
      .limit(20)
      .get()
      .then(snap => {
        const entries = snap.docs.map((doc, i) => ({
          rank: i + 1,
          uid: doc.data().uid,
          displayName: doc.data().displayName,
          score: doc.data().score,
        }));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(entries));
      })
      .catch(err => {
        log('error', 'leaderboard-fetch', { game, err: err.message });
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Internal server error' }));
      });
    return;
  }

  // ── API: POST /api/score ─────────────────────────────────────
  if (req.method === 'POST' && urlPath === '/api/score') {
    if (!firestoreReady) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Database not ready yet' }));
    }
    let body = '';
    req.on('data', chunk => { if (body.length < 4096) body += chunk; });
    req.on('end', async () => {
      try {
        const { game, score } = JSON.parse(body);
        const authHeader = req.headers['authorization'] || '';
        const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
        if (!token) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Unauthorized' }));
        }
        if (!VALID_GAMES.has(game) || typeof score !== 'number' || !isFinite(score) || score < 0) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Invalid payload' }));
        }
        if (game === 'dungeon') {
          // Dead End Codex results are authoritative on the server (lib/dungeon/session.js), never client-reported
          res.writeHead(403, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Dungeon wins are recorded by the server' }));
        }
        if (game === 'phasmo') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Ghost hunt results are recorded by the server' }));
        }
        const decoded = await admin.auth().verifyIdToken(token);
        const uid = decoded.uid;
        const displayName = decoded.name || decoded.email?.split('@')[0] || 'Player';
        const docRef = db.collection('leaderboard').doc(`${uid}_${game}`);
        if (WIN_INCREMENT_GAMES.has(game)) {
          // Increment wins counter
          await docRef.set({
            uid, displayName, game,
            score: admin.firestore.FieldValue.increment(1),
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          }, { merge: true });
        } else {
          // Keep personal best only
          const doc = await docRef.get();
          if (!doc.exists) {
            await docRef.set({ uid, displayName, game, score, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
          } else {
            const current = doc.data().score;
            const isBetter = LOWER_IS_BETTER.has(game) ? score < current : score > current;
            if (isBetter) {
              await docRef.update({ score, displayName, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
            }
          }
        }
        log('info', 'score-saved', { uid, game, score });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        const status = err.code === 'auth/argument-error' || err.code === 'auth/id-token-expired' ? 401 : 500;
        log('warn', 'score-error', { err: err.message });
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // ── API: POST /api/beatgame/prepare ─────────────────────────────────────────
  if (req.method === 'POST' && urlPath === '/api/beatgame/prepare') {
    const MAX_BODY = 28 * 1024 * 1024; // ~28MB caps base64-encoded 20MB uploads
    let body = '';
    let tooLarge = false;
    req.on('data', chunk => {
      if (tooLarge) return;
      body += chunk;
      if (body.length > MAX_BODY) {
        tooLarge = true;
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Payload too large' }));
        req.destroy();
      }
    });
    req.on('end', async () => {
      if (tooLarge) return;
      let payload;
      try { payload = JSON.parse(body); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'Invalid request body' })); }
      try {
        const result = await beatgame.prepareSong(payload);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      } catch (err) {
        log('warn', 'beatgame-prepare-error', { err: String(err.message || err).slice(0, 200) });
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message || 'Failed to prepare song' }));
      }
    });
    return;
  }

  // ── API: GET /api/beatgame/audio/:sessionId ─────────────────────────────────
  if (req.method === 'GET' && urlPath.startsWith('/api/beatgame/audio/')) {
    const sessionId = urlPath.slice('/api/beatgame/audio/'.length);
    const session = beatgame.consumeSessionAudio(sessionId);
    if (!session || !fs.existsSync(session.filePath)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Audio not found or expired' }));
    }
    const ext = path.extname(session.filePath).toLowerCase();
    const contentType = ext === '.mp3' ? 'audio/mpeg' : ext === '.ogg' ? 'audio/ogg' : 'audio/wav';
    res.writeHead(200, { 'Content-Type': contentType });
    // Don't delete on stream close: in PvP both players fetch the same session
    // independently — cleanup relies solely on the 5-minute TTL in registerSession.
    fs.createReadStream(session.filePath).pipe(res);
    return;
  }

  // ── API: POST /api/cryptogram/score ────────────────────────────────────────
  if (req.method === 'POST' && urlPath === '/api/cryptogram/score') {
    if (!firestoreReady) { res.writeHead(503, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'Database not ready' })); }
    let body = '';
    req.on('data', chunk => { if (body.length < 4096) body += chunk; });
    req.on('end', async () => {
      try {
        const { difficulty, elapsed, mistakes, hints, score, isDaily, date } = JSON.parse(body);
        const authHeader = req.headers['authorization'] || '';
        const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
        if (!token) { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'Unauthorized' })); }
        const validDiffs = ['e','n','h','x'];
        if (!validDiffs.includes(difficulty) || typeof elapsed !== 'number' || typeof mistakes !== 'number' || typeof hints !== 'number' || typeof score !== 'number') {
          res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'Invalid payload' }));
        }
        // Validate score formula
        const MULT = {e:1, n:1.8, h:3, x:5}, PAR = {e:180, n:300, h:480, x:900};
        const expectedScore = Math.max(100, Math.floor((5000 - elapsed * 3) * MULT[difficulty] - 150 * mistakes - 400 * hints + (elapsed < PAR[difficulty] / 2 ? 500 : 0)));
        const tolerance = Math.max(200, expectedScore * 0.15);
        if (Math.abs(score - expectedScore) > tolerance) {
          res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'Score mismatch' }));
        }
        const decoded = await admin.auth().verifyIdToken(token);
        const uid = decoded.uid;
        const displayName = decoded.name || decoded.email?.split('@')[0] || 'Player';
        const gameKey = `cryptogram_${{e:'easy',n:'normal',h:'hard',x:'expert'}[difficulty]}`;
        const docRef = db.collection('leaderboard').doc(`${uid}_${gameKey}`);
        const doc = await docRef.get();
        if (!doc.exists || score > (doc.data().score || 0)) {
          await docRef.set({ uid, displayName, game: gameKey, score, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
        }
        if (isDaily && date && typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
          await db.collection('cg_daily').doc(`${uid}_${date}`).set({ uid, displayName, date, score, elapsed, mistakes, hints, savedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
        }
        log('info', 'cg-score-saved', { uid, difficulty, score, elapsed });
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        const status = err.code?.startsWith('auth/') ? 401 : 500;
        res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // ── API: GET /api/cryptogram/daily?date=YYYY-MM-DD ─────────────────────────
  if (req.method === 'GET' && urlPath === '/api/cryptogram/daily') {
    if (!firestoreReady) { res.writeHead(503, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ entries: [] })); }
    const qp = new URLSearchParams(req.url.split('?')[1] || '');
    const date = qp.get('date') || new Date().toISOString().slice(0,10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'Invalid date' })); }
    db.collection('cg_daily').where('date','==',date).orderBy('score','desc').limit(20).get()
      .then(snap => {
        const entries = snap.docs.map((doc, i) => ({ rank: i+1, uid: doc.data().uid, displayName: doc.data().displayName, score: doc.data().score, elapsed: doc.data().elapsed, mistakes: doc.data().mistakes }));
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(entries));
      })
      .catch(err => { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: err.message })); });
    return;
  }

  // ── API: GET /api/skins ────────────────────────────────────────────────────
  if (req.method === 'GET' && urlPath === '/api/skins') {
    if (!firestoreReady) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ equippedSkin: 'sprites', bestScore: 0, unlockedSkins: ['sprites', 'classic', 'pixel'] }));
    }
    const authHeader = req.headers['authorization'] || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Unauthorized' }));
    }
    (async () => {
      try {
        const SKIN_UNLOCK_SCORES = {
          sprites: 0, classic: 0, pixel: 500, neon: 2000, candy: 3500, glass: 6000,
          pastel: 8000, metal: 12000, retro: 18000, wireframe: 25000, galaxy: 38000,
          diamond: 55000, fire: 80000, hologram: 110000, lava: 140000, ice: 175000, matrix: 250000,
        };
        const decoded = await admin.auth().verifyIdToken(token);
        const uid = decoded.uid;
        const [scoreDoc, prefsDoc] = await Promise.all([
          db.collection('leaderboard').doc(`${uid}_tetris`).get(),
          db.collection('user_prefs').doc(uid).get(),
        ]);
        const bestScore = scoreDoc.exists ? (scoreDoc.data().score || 0) : 0;
        const isTester  = !!(prefsDoc.exists && prefsDoc.data().tester);
        const equippedSkin = (prefsDoc.exists && prefsDoc.data().equippedSkin) || 'sprites';
        const unlockedSkins = isTester
          ? Object.keys(SKIN_UNLOCK_SCORES)
          : Object.entries(SKIN_UNLOCK_SCORES).filter(([, s]) => bestScore >= s).map(([id]) => id);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ equippedSkin, bestScore, unlockedSkins, isTester }));
      } catch (err) {
        log('warn', 'skins-get-error', { err: err.message });
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid token' }));
      }
    })();
    return;
  }

  // ── API: POST /api/skins/equip ─────────────────────────────────────────────
  if (req.method === 'POST' && urlPath === '/api/skins/equip') {
    if (!firestoreReady) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Database not ready yet' }));
    }
    let body = '';
    req.on('data', chunk => { if (body.length < 1024) body += chunk; });
    req.on('end', async () => {
      try {
        const SKIN_UNLOCK_SCORES = {
          sprites: 0, classic: 0, pixel: 500, neon: 2000, candy: 3500, glass: 6000,
          pastel: 8000, metal: 12000, retro: 18000, wireframe: 25000, galaxy: 38000,
          diamond: 55000, fire: 80000, hologram: 110000, lava: 140000, ice: 175000, matrix: 250000,
        };
        const { skin } = JSON.parse(body);
        const authHeader = req.headers['authorization'] || '';
        const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
        if (!token) { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'Unauthorized' })); }
        if (!Object.prototype.hasOwnProperty.call(SKIN_UNLOCK_SCORES, skin)) {
          res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'Invalid skin' }));
        }
        const decoded = await admin.auth().verifyIdToken(token);
        const uid = decoded.uid;
        const [scoreDoc, prefsDoc] = await Promise.all([
          db.collection('leaderboard').doc(`${uid}_tetris`).get(),
          db.collection('user_prefs').doc(uid).get(),
        ]);
        const isTester  = !!(prefsDoc.exists && prefsDoc.data().tester);
        const bestScore = scoreDoc.exists ? (scoreDoc.data().score || 0) : 0;
        if (!isTester && bestScore < SKIN_UNLOCK_SCORES[skin]) {
          res.writeHead(403, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'Skin not unlocked' }));
        }
        await db.collection('user_prefs').doc(uid).set({ equippedSkin: skin }, { merge: true });
        log('info', 'skin-equipped', { uid, skin, tester: isTester });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        log('warn', 'skins-equip-error', { err: err.message });
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // Ghost Hunt audio: the file names contain spaces, so decode the (basename-only) name here
  if (req.method === 'GET' && urlPath.startsWith('/assets/phasmo_audio/')) {
    let name = '';
    try { name = decodeURIComponent(urlPath.slice('/assets/phasmo_audio/'.length)); } catch {}
    const file = path.join(PUBLIC, 'assets', 'phasmo_audio', name);
    if (name !== path.basename(name) || !name.endsWith('.wav')) { res.writeHead(404); return res.end('Not found'); }
    fs.stat(file, (err, stat) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': stat.size, 'Cache-Control': 'public, max-age=604800' });
      fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
    });
    return;
  }

  // ── Static files ─────────────────────────────────────────────
  const safePath = path.normalize(ROUTES[urlPath] || urlPath).replace(/^(\.\.[/\\])+/, '');
  const isRoot = safePath === '/' || safePath === '\\' || safePath === '.';
  const filePath = path.join(PUBLIC, isRoot ? 'lobby.html' : safePath);
  // Block any attempt to reach files outside the public directory
  if (!filePath.startsWith(PUBLIC)) {
    const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
    log('warn', 'path-traversal', { ip, url: req.url });
    res.writeHead(403); return res.end('Forbidden');
  }
  // Explicitly block sensitive file types even if somehow inside public
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.json' && !filePath.endsWith('manifest.json')) {
    res.writeHead(403); return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(data);
  });
});

// ── Rooms & Players ─────────────────────────────────────────────
// conn: { id, ws, name, mode: 'lobby'|'room', roomId }
const conns = new Map();    // id → conn
const rooms = new Map();    // roomId → room
let nextId = 1;

function genRoomId() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let id = '';
  for (let i = 0; i < 5; i++) id += chars[Math.floor(Math.random() * chars.length)];
  return rooms.has(id) ? genRoomId() : id;
}

function send(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }

function broadcastLobby() {
  const list = serializeRooms();
  const seen = new Set();
  const onlineUsers = [];
  for (const [, c] of conns) { if (c.name && !seen.has(c.name)) { seen.add(c.name); onlineUsers.push(c.name); } }
  const raw = JSON.stringify({ type: 'room-list', rooms: list, onlineUsers });
  for (const [, c] of conns) {
    if (c.mode === 'lobby' && c.ws.readyState === 1) c.ws.send(raw);
  }
}

function broadcastRoom(roomId, msg, excludeId) {
  const room = rooms.get(roomId);
  if (!room) return;
  const raw = JSON.stringify(msg);
  for (const [pid, p] of room.players) {
    if (pid !== excludeId && p.ws.readyState === 1) p.ws.send(raw);
  }
}

function serializeRooms() {
  const list = [];
  for (const [id, r] of rooms) {
    list.push({
      id, name: r.name, type: r.type,
      players: r.players.size, maxPlayers: r.maxPlayers,
      status: r.status, locked: !!r.passwordHash,
    });
  }
  return list;
}

function roomPlayerList(room, excludeId) {
  const list = [];
  for (const [pid, p] of room.players) {
    if (pid !== excludeId) list.push({ id: pid, name: p.name, state: p.gameState });
  }
  return list;
}

function removeFromRoom(conn) {
  if (conn.mode !== 'room' || !conn.roomId) return;
  const room = rooms.get(conn.roomId);
  if (!room) { conn.mode = 'lobby'; conn.roomId = null; return; }
  room.players.delete(conn.id);
  broadcastRoom(conn.roomId, { type: 'player-left', id: conn.id });

  // Clean up race/battle state
  if (room.race) {
    room.race.finished.delete(conn.id);
    if (room.players.size === 0) {
      room.race = null;
      if (room.countdown) { clearInterval(room.countdown); room.countdown = null; }
    } else checkRaceComplete(room);
  }
  if (room.battle) {
    room.battle.eliminated.delete(conn.id);
    if (room.players.size === 0) {
      room.battle = null;
      if (room.countdown) { clearInterval(room.countdown); room.countdown = null; }
    } else checkBattleEnd(room);
  }
  if (room.br && room.br.active) {
    const brHand = room.br.hands.get(conn.id);
    room.br.turnOrder = room.br.turnOrder.filter(pid => pid !== conn.id);
    room.br.hands.delete(conn.id);
    if (room.br.turnIdx >= room.br.turnOrder.length) room.br.turnIdx = 0;
    if (room.players.size === 0) {
      room.br = null;
    } else if (room.br.turnOrder.length < 1) {
      endBluffRummy(room);
    } else {
      // Store hand for reconnect window and pause the game
      if (!room.br.disconnects) room.br.disconnects = new Map();
      if (brHand) room.br.disconnects.set(conn.name, { hand: [...brHand], at: Date.now() });
      room.br.paused = true;
      const disconnectedName = conn.name;
      const roomId = room.id;
      broadcastRoom(roomId, {
        type: 'br-player-disconnect', name: disconnectedName,
        voteTimeoutMs: 15000, playerCount: room.players.size,
      });
      room.br.pauseVotes = { redistribute: 0, wait: 0, voters: new Set() };
      if (room.br.voteTimer) clearTimeout(room.br.voteTimer);
      room.br.voteTimer = setTimeout(() => {
        const r = rooms.get(roomId);
        if (r?.br?.paused) applyBrVoteResult(r, 'redistribute');
      }, 15000);
      broadcastBrPlayerUpdate(room);
    }
  }
  if (room.rami && room.rami.active) {
    // Remove from human turn order only; AI stays
    room.rami.turnOrder = room.rami.turnOrder.filter(pid => pid !== conn.id);
    room.rami.hands.delete(conn.id);
    if (room.rami.turnIdx >= room.rami.turnOrder.length) room.rami.turnIdx = 0;
    if (room.rami.turnOrder.length === 0 || room.players.size === 0) {
      room.rami.active = false;
    }
  }
  if (room.eg && room.eg.active) {
    room.eg.active = false;
    room.eg = null;
  }
  if (room.sl && room.sl.active) {
    if (room.sl.pendingTimer) { clearTimeout(room.sl.pendingTimer); room.sl.pendingTimer = null; room.sl.pendingTwist = null; }
    const wasTurn = room.sl.playerOrder[room.sl.turnIdx] === conn.id;
    room.sl.playerOrder = room.sl.playerOrder.filter(pid => pid !== conn.id);
    delete room.sl.positions[conn.id];
    delete room.sl.shields[conn.id];
    if (room.sl.playerOrder.length < 2) {
      room.sl.active = false;
      room.status = 'waiting';
      broadcastRoom(room.id, { type: 'sl-aborted', reason: 'Not enough players' });
    } else {
      if (room.sl.turnIdx >= room.sl.playerOrder.length) room.sl.turnIdx = 0;
      broadcastRoom(room.id, { type: 'sl-player-left', id: conn.id, nextTurnId: room.sl.playerOrder[room.sl.turnIdx] });
    }
  }
  if (room.uno && room.uno.active) {
    const unoHand = room.uno.hands.get(conn.id);
    room.uno.turnOrder = room.uno.turnOrder.filter(pid => pid !== conn.id);
    room.uno.hands.delete(conn.id);
    if (room.uno.turnIdx >= room.uno.turnOrder.length) room.uno.turnIdx = 0;
    if (room.players.size === 0) {
      if (room.uno.roundTimer) clearTimeout(room.uno.roundTimer);
      room.uno = null;
    } else if (room.uno.turnOrder.length < 2) {
      room.uno.active = false;
      room.status = 'waiting';
      broadcastRoom(room.id, { type: 'uno-aborted', reason: 'Not enough players' });
    } else {
      if (!room.uno.disconnects) room.uno.disconnects = new Map();
      if (unoHand) room.uno.disconnects.set(conn.name, { hand: [...unoHand], at: Date.now() });
      // If it was this player's turn, advance
      if (room.uno.turnOrder.length > 0) {
        if (room.uno.turnIdx >= room.uno.turnOrder.length) room.uno.turnIdx = 0;
        sendUnoTurn(room);
      }
      broadcastUnoPlayerUpdate(room);
    }
  }
  if (room.tanks && room.tanks.active) {
    // Remove tank
    delete room.tanks.tankState[conn.id];
    room.tanks.turnOrder = room.tanks.turnOrder.filter(pid => pid !== conn.id);
    if (room.tanks.turnTimer) { clearTimeout(room.tanks.turnTimer); room.tanks.turnTimer = null; }
    if (room.players.size === 0) {
      room.tanks = null;
    } else if (room.tanks.turnOrder.length < 2) {
      // Only one left — they win
      tanksCheckGameOver(room);
    } else {
      // If it was this player's turn, skip to next
      if (room.tanks.turnIdx >= room.tanks.turnOrder.length) room.tanks.turnIdx = 0;
      broadcastRoom(room.id, { type: 'player-left', id: conn.id });
      tanksStartTurn(room);
    }
  }
  if (room.bomberman && room.bomberman.active) {
    const bm = room.bomberman;
    const ps = bm.players[conn.id];
    if (ps) { ps.alive = false; ps.disconnected = true; }
    if (room.players.size === 0) {
      if (bm.tickInterval) clearInterval(bm.tickInterval);
      room.bomberman = null;
    } else {
      // If fewer than 2 non-disconnected players remain, end the match immediately
      const remaining = Object.values(bm.players).filter(p => !p.disconnected);
      if (remaining.length < 2) {
        if (bm.tickInterval) { clearInterval(bm.tickInterval); bm.tickInterval = null; }
        bm.active = false;
        bm.roundActive = false;
        room.status = 'waiting';
        broadcastRoom(room.id, { type: 'bm-match-over', winnerId: null, winnerName: null, roundWins: bm.roundWins });
        broadcastLobby();
      } else {
        bmCheckRoundEnd(room);
      }
    }
  }
  if (room.minesweeper && room.minesweeper.active) {
    const ms = room.minesweeper;
    delete ms.players[conn.id];
    if (room.players.size === 0) {
      if (ms.timer) clearTimeout(ms.timer);
      room.minesweeper = null;
    } else {
      broadcastRoom(room.id, { type: 'ms-player-left', id: conn.id });
    }
  }
  if (room.barricade && room.barricade.active) {
    const bar = room.barricade;
    const roomId = room.id;
    // In the 2-player Quoridor game, disconnection = the other player wins
    bar.active = false;
    room.status = 'waiting';
    broadcastRoom(roomId, { type: 'bar2-gameover', winnerIdx: bar.turnIdx === 0 ? 1 : 0, reason: 'opponent_disconnect' });
    broadcastLobby();
    log('info', 'bar2-disconnect-forfeit', { roomId, name: conn.name });
  }
  if (room.td && room.td.active) {
    tdEliminatePlayer(room, conn.id, true);
    if (room.players.size === 0) {
      if (room.td.tickInterval) clearInterval(room.td.tickInterval);
      room.td = null;
    }
  }
  if (room.sudoku && room.sudoku.active) {
    if (room.players.size === 0) {
      room.sudoku = null;
    } else if (!room.sudoku.winner) {
      if (room.players.size === 1) {
        const [[winId, winP]] = [...room.players.entries()];
        room.sudoku.winner = winId;
        room.sudoku.active = false;
        room.status = 'waiting';
        broadcastRoom(room.id, { type: 'sudoku-winner', winnerId: winId, winnerName: winP.name, time: 0 });
        broadcastLobby();
      } else {
        broadcastRoom(room.id, { type: 'sudoku-player-left', id: conn.id });
      }
    }
  }
  if (room.geo && room.geo.active) {
    if (room.geo.phaseTimer) { clearTimeout(room.geo.phaseTimer); room.geo.phaseTimer = null; }
    if (room.players.size === 0) {
      room.geo = null;
    } else {
      const [[winId, winP]] = [...room.players.entries()];
      room.geo.active = false;
      room.status = 'waiting';
      broadcastRoom(room.id, { type: 'geo-opponent-left', winnerId: winId, winnerName: winP.name });
      broadcastLobby();
    }
  }
  if (room.md && room.md.active) {
    if (room.md.stealWindow?.stealTimer) { clearTimeout(room.md.stealWindow.stealTimer); room.md.stealWindow.stealTimer = null; }
    if (room.players.size === 0) {
      room.md = null;
    } else {
      const [[winId, winP]] = [...room.players.entries()];
      room.md.active = false;
      room.status = 'waiting';
      broadcastRoom(room.id, { type: 'md-opponent-left', winnerId: winId, winnerName: winP.name });
      broadcastLobby();
    }
  }
  if (room.cg && room.cg.active) {
    if (room.cg.progressTimer) { clearInterval(room.cg.progressTimer); room.cg.progressTimer = null; }
    if (room.players.size === 0) {
      room.cg = null;
    } else {
      const [[winId, winP]] = [...room.players.entries()];
      room.cg.active = false;
      room.status = 'waiting';
      broadcastRoom(room.id, { type: 'cg-opponent-left', winnerId: winId, winnerName: winP.name });
      broadcastLobby();
    }
  }
  if (room.domino && room.domino.active) {
    if (room.players.size === 0) {
      room.domino = null;
    } else {
      room.domino.active = false;
      room.domino.roundActive = false;
      room.status = 'waiting';
      broadcastRoom(room.id, { type: 'domino-opponent-left', leftId: id });
      broadcastLobby();
    }
  }
  if (room.beatrush && room.beatrush.active) {
    if (room.players.size === 0) {
      room.beatrush = null;
    } else {
      room.beatrush.active = false;
      room.status = 'waiting';
      broadcastRoom(room.id, { type: 'beat-opponent-left' });
      broadcastLobby();
    }
  }
  if (room.hangman && room.hangman.active) {
    if (room.hangman.roundTimer) { clearTimeout(room.hangman.roundTimer); room.hangman.roundTimer = null; }
    if (room.hangman.taunt?.timer) { clearTimeout(room.hangman.taunt.timer); }
    if (room.players.size === 0) {
      room.hangman = null;
    } else {
      room.hangman.active = false;
      room.status = 'waiting';
      broadcastRoom(room.id, { type: 'hm-opponent-left' });
      broadcastLobby();
    }
  }
  if (room.wordle && room.wordle.active) {
    if (room.wordle.roundTimer) { clearTimeout(room.wordle.roundTimer); room.wordle.roundTimer = null; }
    if (room.players.size === 0) {
      room.wordle = null;
    } else {
      room.wordle.active = false;
      room.status = 'waiting';
      broadcastRoom(room.id, { type: 'wd-opponent-left' });
      broadcastLobby();
    }
  }
  if (room.cs) csOnLeave(room, conn);
  if (room.dd) dungeonHost.onLeave(room, conn);
  if (room.ph) phasmoHost.onLeave(room, conn);

  // Remove empty rooms (dungeon and ghost-hunt rooms survive their reconnection grace period)
  if (room.players.size === 0 && !(room.dd && dungeonHost.keepAlive(room)) && !(room.ph && phasmoHost.keepAlive(room))) {
    if (room.countdown) clearInterval(room.countdown);
    if (room.dd) dungeonHost.dispose(room);
    if (room.ph) phasmoHost.dispose(room);
    rooms.delete(conn.roomId);
  } else {
    // Don't reset status if an active game is still running
    const hasActiveGame = (room.uno?.active) || (room.br?.active) || (room.sl?.active) || (room.rami?.roundActive) || (room.tanks?.active) || (room.bomberman?.active) || (room.minesweeper?.active) || (room.barricade?.active) || (room.td?.active) || (room.sudoku?.active) || (room.geo?.active) || (room.md?.active) || (room.cg?.active) || (room.domino?.active) || (room.beatrush?.active) || (room.hangman?.active) || (room.wordle?.active) || (room.cs?.active) || dungeonHost.isActive(room) || phasmoHost.isActive(room);
    if (!hasActiveGame) room.status = 'waiting';
  }
  conn.mode = 'lobby';
  conn.roomId = null;
  broadcastLobby();
}

// ── Race helpers (Maze) ─────────────────────────────────────────
function checkRaceComplete(room) {
  if (!room.race || !room.race.started) return;
  const active = [...room.players.keys()];
  if (active.every(id => room.race.finished.has(id)) && active.length > 0) {
    const rankings = [...room.race.finished.values()].sort((a, b) => a.rank - b.rank);
    broadcastRoom(room.id, { type: 'race-results', rankings });
    room.race = null;
    room.status = 'waiting';
    broadcastLobby();
  }
}

// ── Battle helpers (Tetris) ─────────────────────────────────────
function checkBattleEnd(room) {
  if (!room.battle || !room.battle.started) return;
  const alive = [];
  for (const [id, p] of room.players) {
    if (!room.battle.eliminated.has(id)) alive.push({ id, name: p.name });
  }
  if (alive.length <= 1) {
    broadcastRoom(room.id, { type: 'battle-end', winner: alive[0] || null });
    room.battle = null;
    room.status = 'waiting';
    broadcastLobby();
  }
}

// ── Dead End Codex (dungeon) host ───────────────────────────────
const dungeonHost = require('./lib/dungeon/session').createHost({
  send,
  broadcastRoom,
  broadcastLobby,
  log,
  getConn: (id) => conns.get(id),
  getDb: () => (firestoreReady ? db : null),
  recordWin: async (uid, displayName) => {
    if (!firestoreReady || !uid) return;
    try {
      await db.collection('leaderboard').doc(`${uid}_dungeon`).set({
        uid, displayName: String(displayName || 'Player').slice(0, 20), game: 'dungeon',
        score: admin.firestore.FieldValue.increment(1),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
    } catch (e) { log('warn', 'dungeon-win-save', { err: String(e.message || e).slice(0, 120) }); }
  },
  deleteRoom: (roomId) => { const r = rooms.get(roomId); if (r && r.players.size === 0) { rooms.delete(roomId); broadcastLobby(); } },
});

// ── Ghost Hunt (phasmo) host ────────────────────────────────────
const phasmoHost = require('./lib/phasmo/session').createHost({
  send,
  broadcastRoom,
  broadcastLobby,
  log,
  getDb: () => (firestoreReady ? db : null),
  recordWin: async (uid, displayName) => {
    if (!firestoreReady || !uid) return;
    try {
      await db.collection('leaderboard').doc(`${uid}_phasmo`).set({
        uid, displayName: String(displayName || 'Player').slice(0, 20), game: 'phasmo',
        score: admin.firestore.FieldValue.increment(1),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
    } catch (e) { log('warn', 'phasmo-win-save', { err: String(e.message || e).slice(0, 120) }); }
  },
  deleteRoom: (roomId) => { const r = rooms.get(roomId); if (r && r.players.size === 0) { rooms.delete(roomId); broadcastLobby(); } },
});

// ── WebSocket ───────────────────────────────────────────────────
const wss = new WebSocketServer({ server: httpServer });

wss.on('connection', (ws, req) => {
  const id = String(nextId++);
  const ip = (req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress || 'unknown').replace('::ffff:', '');
  const userAgent = (req.headers['user-agent'] || 'unknown').slice(0, 80);
  totalConnections++;
  const conn = { id, ws, name: '', mode: 'lobby', roomId: null, ip, connectedAt: Date.now() };
  conns.set(id, conn);
  log('info', 'connect', { id, ip, ua: `"${userAgent}"`, total: totalConnections });

  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    // ── Require verified auth for every message except the first auth ──
    // lobby and join-room are the two entry-points; they carry the Firebase token.
    // All other messages are only processed after the connection is verified.
    if (!conn.verified && msg.type !== 'lobby' && msg.type !== 'join-room') {
      send(ws, { type: 'error', msg: 'Not authenticated' });
      ws.close();
      return;
    }

    // Dead End Codex messages are handled by lib/dungeon/session.js (flat `dd-*` types)
    if (typeof msg.type === 'string' && msg.type.startsWith('dd-')) {
      const ddRoom = conn.roomId ? rooms.get(conn.roomId) : null;
      if (ddRoom && ddRoom.type === 'dungeon') dungeonHost.handle(ddRoom, conn, msg);
      return;
    }
    // Ghost Hunt messages are handled by lib/phasmo/session.js (flat `ph-*` types)
    if (typeof msg.type === 'string' && msg.type.startsWith('ph-')) {
      const phRoom = conn.roomId ? rooms.get(conn.roomId) : null;
      if (phRoom && phRoom.type === 'phasmo') phasmoHost.handle(phRoom, conn, msg);
      return;
    }

    switch (msg.type) {

      // ── Lobby ─────────────────────────────────────────────
      case 'lobby': {
        const sendRoomList = () => {
          conn.mode = 'lobby';
          if (msg.name) conn.name = String(msg.name).slice(0, 20);
          const seenNow = new Set();
          const onlineUsersNow = [];
          for (const [, c] of conns) { if (c.name && !seenNow.has(c.name)) { seenNow.add(c.name); onlineUsersNow.push(c.name); } }
          send(ws, { type: 'room-list', rooms: serializeRooms(), onlineUsers: onlineUsersNow });
        };
        // If already authenticated, just refresh the room list
        if (conn.verified) { sendRoomList(); break; }
        // First-time auth: require token
        const rawToken = msg.token ? String(msg.token) : null;
        if (!rawToken) {
          send(ws, { type: 'error', msg: 'Auth required' });
          ws.close();
          return;
        }
        admin.auth().verifyIdToken(rawToken).then(decoded => {
          conn.uid      = decoded.uid;
          conn.verified = true;
          conn.name     = String(msg.name || decoded.name || 'Player').slice(0, 20);
          sendRoomList();
          log('info', 'lobby-join', { id, name: conn.name, ip: conn.ip });
        }).catch(() => {
          send(ws, { type: 'error', msg: 'Invalid or expired token — please log in again' });
          ws.close();
        });
        break;
      }

      case 'create-room': {
        const type = msg.gameType === 'tetris' ? 'tetris' : msg.gameType === 'tictactoe' ? 'tictactoe' : msg.gameType === 'bluffrummy' ? 'bluffrummy' : msg.gameType === 'rami' ? 'rami' : msg.gameType === 'pool' ? 'pool' : msg.gameType === 'battleship' ? 'battleship' : msg.gameType === 'egame' ? 'egame' : msg.gameType === 'snakesladders' ? 'snakesladders' : msg.gameType === 'uno' ? 'uno' : msg.gameType === 'tanks' ? 'tanks' : msg.gameType === 'bomberman' ? 'bomberman' : msg.gameType === 'minesweeper' ? 'minesweeper' : msg.gameType === 'barricade' ? 'barricade' : msg.gameType === 'td' ? 'td' : msg.gameType === 'sudoku' ? 'sudoku' : msg.gameType === 'geoguessr' ? 'geoguessr' : msg.gameType === 'memoryduel' ? 'memoryduel' : msg.gameType === 'cryptogram' ? 'cryptogram' : msg.gameType === 'domino' ? 'domino' : msg.gameType === 'beatrush' ? 'beatrush' : msg.gameType === 'hangman' ? 'hangman' : msg.gameType === 'wordle' ? 'wordle' : msg.gameType === 'chessstratego' ? 'chessstratego' : msg.gameType === 'dungeon' ? 'dungeon' : msg.gameType === 'phasmo' ? 'phasmo' : 'maze';
        const name = String(msg.roomName || conn.name + "'s Room").slice(0, 30);
        const max = type === 'dungeon' ? Math.min(4, Math.max(1, parseInt(msg.maxPlayers) || 2)) : type === 'phasmo' ? Math.min(4, Math.max(1, parseInt(msg.maxPlayers) || 4)) : type === 'tictactoe' || type === 'pool' || type === 'battleship' || type === 'egame' || type === 'geoguessr' || type === 'memoryduel' || type === 'cryptogram' || type === 'beatrush' || type === 'hangman' || type === 'wordle' || type === 'chessstratego' ? 2 : type === 'domino' ? Math.min(4, Math.max(2, parseInt(msg.maxPlayers) || 4)) : type === 'bluffrummy' || type === 'snakesladders' || type === 'barricade' ? Math.min(4, Math.max(2, parseInt(msg.maxPlayers) || 4)) : type === 'rami' ? Math.min(4, Math.max(1, parseInt(msg.maxPlayers) || 4)) : type === 'uno' ? Math.min(6, Math.max(2, parseInt(msg.maxPlayers) || 6)) : type === 'tanks' || type === 'bomberman' || type === 'minesweeper' || type === 'td' ? Math.min(4, Math.max(2, parseInt(msg.maxPlayers) || 4)) : type === 'sudoku' ? Math.min(6, Math.max(2, parseInt(msg.maxPlayers) || 4)) : Math.min(8, Math.max(2, parseInt(msg.maxPlayers) || 6));
        const rawPw = msg.password ? String(msg.password).trim().slice(0, 30) : null;
        const passwordHash = rawPw ? hashRoomPw(rawPw) : null;
        const roomId = genRoomId();
        const room = {
          id: roomId, type, name, maxPlayers: max,
          players: new Map(), status: 'waiting',
          race: null, battle: null, countdown: null,
          passwordHash,
        };
        rooms.set(roomId, room);
        // Don't auto-join — the game page will join via its own WS
        send(ws, { type: 'room-created', roomId, roomType: type, roomName: name });
        broadcastLobby();
        log('info', 'room-created', { id, name: conn.name, ip: conn.ip, roomId, type, maxPlayers: max, roomName: name, locked: !!passwordHash });
        break;
      }

      case 'join-room': {
        // Game pages open a fresh WS and immediately send join-room with their token.
        // Verify now if not yet verified (lobby message was on a different WS connection).
        const joinToken = msg.token ? String(msg.token) : null;
        if (!conn.verified) {
          if (!joinToken) {
            send(ws, { type: 'error', msg: 'Auth required' });
            ws.close();
            return;
          }
          try {
            const decoded = await admin.auth().verifyIdToken(joinToken);
            conn.uid      = decoded.uid;
            conn.verified = true;
          } catch {
            send(ws, { type: 'error', msg: 'Invalid or expired token — please log in again' });
            ws.close();
            return;
          }
        }

        const room = rooms.get(msg.roomId);
        if (!room) { send(ws, { type: 'error', msg: 'Room not found' }); break; }
        if (room.players.size >= room.maxPlayers) { send(ws, { type: 'error', msg: 'Room full' }); break; }
        if (room.passwordHash) {
          const supplied = msg.password ? String(msg.password).trim().slice(0, 30) : '';
          if (!supplied || hashRoomPw(supplied) !== room.passwordHash) {
            send(ws, { type: 'error', msg: 'Wrong password' }); break;
          }
        }
        // Accept name from game page (new WS connection)
        if (msg.name) conn.name = String(msg.name).slice(0, 20);

        // Dungeon rooms: authorise before touching anyone else's seat (a stranger must not evict a participant)
        if (room.type === 'dungeon' && !dungeonHost.canJoin(room, conn)) {
          send(ws, { type: 'error', msg: 'Game in progress — this room is locked' }); break;
        }
        // Ghost Hunt: a disconnected investigator's seat is held for them during the grace period
        if (room.type === 'phasmo' && !phasmoHost.canJoin(room, conn)) {
          send(ws, { type: 'error', msg: 'Room full' }); break;
        }

        // Remove any duplicate in this room with the same name (page-refresh cleanup)
        for (const [existingId, existingP] of room.players) {
          if (existingP.name === conn.name && existingId !== id && ((room.type !== 'dungeon' && room.type !== 'phasmo') || existingP.uid === conn.uid)) {
            const oldConn = conns.get(existingId);
            if (oldConn) { oldConn.mode = 'lobby'; oldConn.roomId = null; }
            room.players.delete(existingId);
            if (room.br?.active) {
              room.br.turnOrder = room.br.turnOrder.filter(p => p !== existingId);
              if (room.br.turnIdx >= room.br.turnOrder.length) room.br.turnIdx = 0;
            }
            if (room.uno?.active) {
              room.uno.turnOrder = room.uno.turnOrder.filter(p => p !== existingId);
              if (room.uno.turnIdx >= room.uno.turnOrder.length) room.uno.turnIdx = 0;
            }
            break;
          }
        }

        // Check for BluffRummy reconnect (disconnected player rejoining)
        let isBrReconnect = false;
        if (room.br?.active && room.br.disconnects?.has(conn.name)) isBrReconnect = true;

        // Barricade (Quoridor) has no reconnect — disconnect = forfeit

        // Lock snakesladders rooms while game is running
        if (room.status === 'playing' && room.type === 'snakesladders') {
          send(ws, { type: 'error', msg: 'Game in progress — this room is locked' }); break;
        }
        // Lock game-in-progress rooms to new players (allow BR reconnects)
        if (room.status === 'playing' && room.type === 'bluffrummy' && !isBrReconnect) {
          send(ws, { type: 'error', msg: 'Game in progress — this room is locked' }); break;
        }
        // Lock UNO rooms while game is running (allow reconnect by same name)
        if (room.status === 'playing' && room.type === 'uno') {
          const isUnoReconnect = room.uno?.active && room.uno.disconnects?.has(conn.name);
          if (!isUnoReconnect) {
            send(ws, { type: 'error', msg: 'Game in progress — this room is locked' }); break;
          }
        }
        // Lock tanks rooms while game is running
        if (room.status === 'playing' && room.type === 'tanks') {
          send(ws, { type: 'error', msg: 'Game in progress — this room is locked' }); break;
        }
        // Lock bomberman rooms while game is running
        if (room.status === 'playing' && room.type === 'bomberman') {
          send(ws, { type: 'error', msg: 'Game in progress — this room is locked' }); break;
        }
        // Lock minesweeper rooms while game is running
        if (room.status === 'playing' && room.type === 'minesweeper') {
          send(ws, { type: 'error', msg: 'Game in progress — this room is locked' }); break;
        }
        // Lock barricade rooms while game is running
        if (room.status === 'playing' && room.type === 'barricade') {
          send(ws, { type: 'error', msg: 'Game in progress — this room is locked' }); break;
        }
        // Lock tower-defense rooms while game is running
        if (room.status === 'playing' && room.type === 'td') {
          send(ws, { type: 'error', msg: 'Game in progress — this room is locked' }); break;
        }
        // Lock sudoku rooms while game is running
        if (room.status === 'playing' && room.type === 'sudoku') {
          send(ws, { type: 'error', msg: 'Game in progress — this room is locked' }); break;
        }
        // Lock geoguessr rooms while game is running
        if (room.status === 'playing' && room.type === 'geoguessr') {
          send(ws, { type: 'error', msg: 'Game in progress — this room is locked' }); break;
        }
        // Lock memoryduel rooms while game is running
        if (room.status === 'playing' && room.type === 'memoryduel') {
          send(ws, { type: 'error', msg: 'Game in progress — this room is locked' }); break;
        }
        // Lock cryptogram rooms while game is running
        if (room.status === 'playing' && room.type === 'cryptogram') {
          send(ws, { type: 'error', msg: 'Game in progress — this room is locked' }); break;
        }
        // Lock domino rooms while game is running
        if (room.status === 'playing' && room.type === 'domino') {
          send(ws, { type: 'error', msg: 'Game in progress — this room is locked' }); break;
        }
        // Lock beatrush rooms while game is running
        if (room.status === 'playing' && room.type === 'beatrush') {
          send(ws, { type: 'error', msg: 'Game in progress — this room is locked' }); break;
        }
        // Lock hangman rooms while game is running (except solo re-entry)
        if (room.status === 'playing' && room.type === 'hangman' && room.players.size >= 2) {
          send(ws, { type: 'error', msg: 'Game in progress — this room is locked' }); break;
        }
        // Lock wordle rooms while game is running (except solo re-entry)
        if (room.status === 'playing' && room.type === 'wordle' && room.players.size >= 2) {
          send(ws, { type: 'error', msg: 'Game in progress — this room is locked' }); break;
        }
        // Lock Chess Stratego rooms mid-game, except for the disconnected player returning
        if (room.type === 'chessstratego' && room.cs?.active && csFindRejoinSeat(room, conn) < 0) {
          send(ws, { type: 'error', msg: 'Game in progress — this room is locked' }); break;
        }
        // Lock dungeon race/co-op rooms mid-game, except for players returning within the grace period
        // (checked earlier, before the duplicate-name cleanup)

        removeFromRoom(conn); // leave any existing room
        conn.mode = 'room';
        conn.roomId = room.id;
        room.players.set(id, { ws, name: conn.name, gameState: null, uid: conn.uid });
        send(ws, {
          type: 'room-joined', roomId: room.id, roomType: room.type,
          roomName: room.name, myId: id, players: roomPlayerList(room, id),
          leaderId: room.players.keys().next().value,
        });
        broadcastRoom(room.id, {
          type: 'player-joined', id, name: conn.name,
          leaderId: room.players.keys().next().value,
        }, id);

        // Send current TD lobby config to the joiner so they see the host's mode/map pick
        if (room.type === 'td' && room.tdConfig) {
          send(ws, { type: 'td-config', mode: room.tdConfig.mode, map: room.tdConfig.map });
        }
        // Send current GeoGuessr lobby config to the joiner
        if (room.type === 'geoguessr' && room.geoConfig) {
          send(ws, { type: 'geo-config', difficulty: room.geoConfig.difficulty, totalRounds: room.geoConfig.totalRounds });
        }
        // Send current Memory Duel lobby config to the joiner
        if (room.type === 'memoryduel' && room.mdConfig) {
          send(ws, { type: 'md-lobby-config', gridSize: room.mdConfig.gridSize, stealWindowMs: room.mdConfig.stealWindowMs, ghostMode: room.mdConfig.ghostMode, cardTheme: room.mdConfig.cardTheme });
        }
        // Send current Domino lobby config to the joiner
        if (room.type === 'domino' && room.dominoConfig) {
          send(ws, { type: 'domino-config', target: room.dominoConfig.target });
        }
        // Catch up a Beat Rush joiner who arrived after the host already prepared a song
        if (room.type === 'beatrush' && room.beatrush?.song) {
          const s = room.beatrush.song;
          send(ws, { type: 'beat-song-ready', title: s.title, artist: s.artist, thumbnail: s.thumbnail, bpm: s.bpm, duration: s.duration, sessionId: s.sessionId, noteMaps: s.noteMaps });
          send(ws, { type: 'beat-difficulty', difficulty: room.beatrush.difficulty });
        }
        // Send current Hangman lobby config to the joiner
        if (room.type === 'hangman' && room.hangmanConfig) {
          send(ws, { type: 'hm-lobby-config', ...room.hangmanConfig });
        }
        // Send current Wordle lobby config to the joiner
        if (room.type === 'wordle' && room.wordleConfig) {
          send(ws, { type: 'wd-lobby-config', ...room.wordleConfig });
        }
        // Chess Stratego: lobby config sync + seat rebind on reconnect
        if (room.type === 'chessstratego') csOnJoin(room, conn, id);
        // Dead End Codex: resume a dungeon after a reconnect (60 s grace) or announce readiness
        if (room.type === 'dungeon') dungeonHost.onJoin(room, conn);
        // Ghost Hunt: load the hunter profile; rejoin a running contract or spectate it
        if (room.type === 'phasmo') phasmoHost.onJoin(room, conn);

        // Restore BR hand on reconnect
        if (isBrReconnect) {
          const disc = room.br.disconnects.get(conn.name);
          room.br.disconnects.delete(conn.name);
          room.br.hands.set(id, disc.hand);
          if (!room.br.turnOrder.includes(id)) {
            const insertAt = Math.min(room.br.turnIdx, room.br.turnOrder.length);
            room.br.turnOrder.splice(insertAt, 0, id);
          }
          if (room.br.voteTimer) { clearTimeout(room.br.voteTimer); room.br.voteTimer = null; }
          room.br.paused = false;
          room.br.pauseVotes = null;
          broadcastRoom(room.id, { type: 'br-reconnected', name: conn.name }, id);
          send(ws, { type: 'br-hand-update', hand: disc.hand });
          sendBrFullState(room);
          sendBrTurn(room);
        }

        // Restore UNO hand on reconnect
        if (room.uno?.active && room.uno.disconnects?.has(conn.name)) {
          const disc = room.uno.disconnects.get(conn.name);
          room.uno.disconnects.delete(conn.name);
          room.uno.hands.set(id, disc.hand);
          if (!room.uno.turnOrder.includes(id)) {
            const insertAt = Math.min(room.uno.turnIdx, room.uno.turnOrder.length);
            room.uno.turnOrder.splice(insertAt, 0, id);
          }
          broadcastRoom(room.id, { type: 'player-joined', id, name: conn.name, leaderId: room.players.keys().next().value }, id);
          sendUnoFullState(room, id);
          sendUnoTurn(room);
        }

        broadcastLobby();
        log('info', 'room-joined', { id, name: conn.name, ip: conn.ip, roomId: room.id, roomType: room.type, players: room.players.size, reconnect: isBrReconnect });
        break;
      }

      case 'leave-room': {
        const leftRoomId = conn.roomId;
        removeFromRoom(conn);
        send(ws, { type: 'room-list', rooms: serializeRooms() });
        log('info', 'room-left', { id, name: conn.name, ip: conn.ip, roomId: leftRoomId });
        break;
      }

      // ── In-Room: Shared ───────────────────────────────────
      case 'state': {
        if (conn.mode !== 'room') return;
        const room = rooms.get(conn.roomId);
        if (!room) return;
        const p = room.players.get(id);
        if (p) p.gameState = msg.data;
        broadcastRoom(conn.roomId, { type: 'player-state', id, data: msg.data }, id);
        break;
      }

      // ── Maze: Race ────────────────────────────────────────
      case 'start-race': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'maze' || room.race) return;
        const mode = msg.mode === 'same' ? 'same' : 'individual';
        const size = Math.min(40, Math.max(10, parseInt(msg.size) || 15));
        const speed = Math.min(100, Math.max(1, parseInt(msg.speed) || 50));
        const algo = String(msg.algo || 'kruskal').slice(0, 30);
        const seed = Math.floor(Math.random() * 2147483647);
        room.race = { mode, size, speed, seed, algo, started: false, finished: new Map(), startedAt: Date.now() };
        room.status = 'playing';
        broadcastLobby();
        log('info', 'race-start', { startedBy: conn.name, ip: conn.ip, roomId: room.id, roomName: room.name, mode, size, speed, algo, players: room.players.size });
        let count = 3;
        broadcastRoom(room.id, { type: 'race-countdown', count, mode, size, algo });
        room.countdown = setInterval(() => {
          count--;
          if (count > 0) {
            broadcastRoom(room.id, { type: 'race-countdown', count, mode, size, algo });
          } else {
            clearInterval(room.countdown); room.countdown = null;
            room.race.started = true;
            broadcastRoom(room.id, { type: 'race-go', mode, size, speed, seed, algo });
          }
        }, 1000);
        break;
      }
      case 'race-finish': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.race || !room.race.started) return;
        if (room.race.finished.has(id)) return;
        const p = room.players.get(id);
        const rank = room.race.finished.size + 1;
        const entry = { id, name: p?.name || '?', time: msg.time, moves: msg.moves, rank };
        room.race.finished.set(id, entry);
        broadcastRoom(room.id, { type: 'race-player-finish', ...entry });
        log('info', 'race-finish', { id, name: entry.name, ip: conn.ip, roomId: room.id, rank, time: msg.time, moves: msg.moves });
        checkRaceComplete(room);
        break;
      }

      // ── Tetris: Battle & Garbage ──────────────────────────
      case 'start-battle': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'tetris' || room.battle) return;
        room.battle = { started: false, eliminated: new Set(), startedAt: Date.now() };
        room.status = 'playing';
        broadcastLobby();
        log('info', 'battle-start', { startedBy: conn.name, ip: conn.ip, roomId: room.id, roomName: room.name, players: room.players.size });
        let count = 3;
        broadcastRoom(room.id, { type: 'battle-countdown', count });
        room.countdown = setInterval(() => {
          count--;
          if (count > 0) {
            broadcastRoom(room.id, { type: 'battle-countdown', count });
          } else {
            clearInterval(room.countdown); room.countdown = null;
            room.battle.started = true;
            broadcastRoom(room.id, { type: 'battle-go' });
          }
        }, 1000);
        break;
      }
      case 'garbage': {
        if (conn.mode !== 'room') return;
        const room = rooms.get(conn.roomId);
        if (!room) return;
        const lines = Math.min(20, Math.max(0, parseInt(msg.lines) || 0));
        // In an active battle, target one random alive opponent instead of everyone
        if (room.battle && room.battle.started) {
          const targets = [];
          for (const [pid] of room.players) {
            if (pid !== id && !room.battle.eliminated.has(pid)) targets.push(pid);
          }
          if (targets.length > 0) {
            const target = targets[Math.floor(Math.random() * targets.length)];
            const tp = room.players.get(target);
            if (tp) send(tp.ws, { type: 'garbage', from: id, lines });
          }
        } else {
          broadcastRoom(conn.roomId, { type: 'garbage', from: id, lines }, id);
        }
        break;
      }
      case 'chat': {
        if (conn.mode !== 'room') return;
        const text = String(msg.text || '').trim().slice(0, 200);
        if (!text) return;
        broadcastRoom(conn.roomId, { type: 'chat', id, name: conn.name, text, ts: Date.now() }, id);
        log('info', 'chat', { id, name: conn.name, roomId: conn.roomId });
        break;
      }

      // ── Sudoku ────────────────────────────────────────────
      case 'sudoku-start': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'sudoku') break;
        if (room.players.keys().next().value !== id) break; // host only
        if (room.sudoku?.active) break;
        if (room.countdown) { clearInterval(room.countdown); room.countdown = null; }
        const difficulty = ['easy','medium','hard','expert'].includes(msg.difficulty) ? msg.difficulty : 'medium';
        const seed = Math.floor(Math.random() * 2147483647) + 1;
        room.sudoku = { seed, difficulty, started: false, active: false, winner: null, startedAt: Date.now() };
        room.status = 'playing';
        broadcastLobby();
        log('info', 'sudoku-start', { startedBy: conn.name, ip: conn.ip, roomId: room.id, difficulty, players: room.players.size });
        let sudokuCount = 3;
        broadcastRoom(room.id, { type: 'sudoku-countdown', count: sudokuCount, difficulty });
        room.countdown = setInterval(() => {
          sudokuCount--;
          if (sudokuCount > 0) {
            broadcastRoom(room.id, { type: 'sudoku-countdown', count: sudokuCount });
          } else {
            clearInterval(room.countdown); room.countdown = null;
            room.sudoku.started = true;
            room.sudoku.active = true;
            broadcastRoom(room.id, { type: 'sudoku-go', seed, difficulty });
          }
        }, 1000);
        break;
      }
      case 'sudoku-progress': {
        if (conn.mode !== 'room') break;
        const room = rooms.get(conn.roomId);
        if (!room || !room.sudoku?.active) break;
        const p = room.players.get(id);
        const filled = Math.min(81, Math.max(0, parseInt(msg.filled) || 0));
        broadcastRoom(room.id, { type: 'sudoku-player-progress', id, name: p?.name || '?', filled }, id);
        break;
      }
      case 'sudoku-complete': {
        if (conn.mode !== 'room') break;
        const room = rooms.get(conn.roomId);
        if (!room || !room.sudoku?.active) break;
        if (room.sudoku.winner) break;
        const p = room.players.get(id);
        const time = Math.max(0, parseInt(msg.time) || 0);
        room.sudoku.winner = id;
        room.sudoku.active = false;
        room.status = 'waiting';
        broadcastRoom(room.id, { type: 'sudoku-winner', winnerId: id, winnerName: p?.name || '?', time });
        broadcastLobby();
        log('info', 'sudoku-complete', { id, name: p?.name || '?', ip: conn.ip, roomId: room.id, time });
        break;
      }

      // ── Tic Tac Toe ───────────────────────────────────────
      case 'ttt-new': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'tictactoe') return;
        if (room.players.size < 2) { send(ws, { type: 'error', msg: 'Need 2 players' }); return; }
        const playerIds = [...room.players.keys()];
        // Alternate who goes first
        if (room.tttRound == null) room.tttRound = 0;
        room.tttRound++;
        const xIdx = room.tttRound % 2 === 1 ? 0 : 1;
        const xId = playerIds[xIdx], oId = playerIds[1 - xIdx];
        room.ttt = {
          board: Array(9).fill(null),
          xHistory: [], oHistory: [],
          currentTurn: 'X',
          xPlayer: xId, oPlayer: oId,
          active: true
        };
        room.status = 'playing';
        broadcastLobby();
        // Send each player their perspective (self = 'self')
        for (const [pid, p] of room.players) {
          send(p.ws, {
            type: 'ttt-start',
            xPlayer: pid === xId ? 'self' : xId,
            oPlayer: pid === oId ? 'self' : oId,
          });
        }
        log('info', 'ttt-new', { roomId: room.id, xPlayer: room.players.get(xId)?.name, oPlayer: room.players.get(oId)?.name });
        break;
      }
      case 'ttt-move': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.ttt || !room.ttt.active) return;
        const ttt = room.ttt;
        const symbol = id === ttt.xPlayer ? 'X' : id === ttt.oPlayer ? 'O' : null;
        if (!symbol || symbol !== ttt.currentTurn) return;
        const cell = parseInt(msg.cell);
        if (cell < 0 || cell > 8 || ttt.board[cell] !== null) return;
        const history = symbol === 'X' ? ttt.xHistory : ttt.oHistory;
        // Remove oldest piece if at max
        if (history.length >= 3) {
          const oldIdx = history.shift();
          ttt.board[oldIdx] = null;
        }
        ttt.board[cell] = symbol;
        history.push(cell);
        ttt.currentTurn = symbol === 'X' ? 'O' : 'X';
        broadcastRoom(room.id, { type: 'ttt-move', cell, symbol });
        // Check win
        const WIN = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
        for (const combo of WIN) {
          if (combo.every(i => ttt.board[i] === symbol)) {
            ttt.active = false;
            room.status = 'waiting';
            broadcastRoom(room.id, { type: 'ttt-win', winner: symbol, combo });
            broadcastLobby();
            log('info', 'ttt-win', { roomId: room.id, winner: symbol });
            return;
          }
        }
        break;
      }

      // ── Bluff Rummy ─────────────────────────────────────────
      case 'br-start': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'bluffrummy') return;
        if (room.br?.active) { send(ws, { type: 'error', msg: 'A game is already in progress' }); return; }
        if (room.players.size < 2) { send(ws, { type: 'error', msg: 'Need 2-4 players' }); return; }
        startBluffRummy(room);
        break;
      }
      case 'br-play': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.br || !room.br.active) return;
        const br = room.br;
        if (br.paused) return; // game paused
        if (br.turnOrder[br.turnIdx] !== id) return; // not your turn
        // Eliminate any player who played their last card previously (not challenged)
        if (br.lastPlayerId && br.lastPlayerId !== id) {
          const lastHand = br.hands.get(br.lastPlayerId);
          if (lastHand && lastHand.length === 0 && !br.finishOrder.includes(br.lastPlayerId)) {
            br.finishOrder.push(br.lastPlayerId);
            const elimRank = br.finishOrder.length;
            broadcastRoom(room.id, { type: 'br-eliminate', playerId: br.lastPlayerId, rank: elimRank });
            log('info', 'br-eliminate', { roomId: room.id, playerId: br.lastPlayerId, rank: elimRank });
            br.turnOrder = br.turnOrder.filter(pid => pid !== br.lastPlayerId);
            if (br.turnOrder.length <= 1) { endBluffRummy(room); return; }
            br.turnIdx = br.turnOrder.indexOf(id);
            if (br.turnIdx === -1) return;
          }
        }
        const sentCards = msg.cards;
        const annNum = parseInt(msg.announceNum);
        if (!Array.isArray(sentCards) || sentCards.length < 1 || sentCards.length > 3) return;
        if (annNum < 1 || annNum > 13) return;
        // If meld exists, announced number must match
        if (br.meldNum !== null && annNum !== br.meldNum) return;
        const playerHand = br.hands.get(id);
        if (!playerHand) return;
        // Find each sent card in the server hand by identity (num+suit)
        const playedCards = [];
        const workingHand = [...playerHand];
        for (const c of sentCards) {
          const num = parseInt(c.num), suit = String(c.suit);
          const idx = workingHand.findIndex(h => h.num === num && h.suit === suit);
          if (idx === -1) return; // card not in hand — reject
          playedCards.push(workingHand[idx]);
          workingHand.splice(idx, 1);
        }
        // Remove played cards from the actual hand
        for (const c of playedCards) {
          const idx = playerHand.findIndex(h => h.num === c.num && h.suit === c.suit);
          if (idx !== -1) playerHand.splice(idx, 1);
        }
        // Add to meld
        br.meldCards.push(...playedCards.map(c => ({ ...c, playedBy: id })));
        if (br.meldNum === null) br.meldNum = annNum;
        br.lastPlayerId = id;
        br.lastPlayerCards = playedCards;
        br.lastAnnouncedNum = annNum;
        // Broadcast play
        broadcastRoom(room.id, {
          type: 'br-play', playerId: id, count: playedCards.length,
          announcedNum: annNum, meldSize: br.meldCards.length, meldNum: br.meldNum,
          cardCount: playerHand.length,
        });
        // Send updated hand to the player
        send(ws, { type: 'br-hand-update', hand: playerHand });
        // If player has 0 cards, don't eliminate yet — next player gets a chance to challenge.
        // Elimination happens when the next player plays (no challenge) or after challenge resolution.
        advanceBrTurn(room);
        sendBrTurn(room);
        break;
      }
      case 'br-challenge': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.br || !room.br.active) return;
        const br = room.br;
        if (!br.lastPlayerId || br.lastPlayerId === id) return; // no play to challenge, or own play
        if (!br.hands.has(id)) return; // must be active player
        const challengerName = conn.name;
        const targetConn = conns.get(br.lastPlayerId);
        const targetName = targetConn ? targetConn.name : 'Player';
        broadcastRoom(room.id, { type: 'br-challenge', challengerName, targetName });
        // Reveal only the last-played cards (the ones being challenged) — never expose full meld to prevent sniffing
        const revealCards = br.lastPlayerCards.map(c => ({ num: c.num, suit: c.suit }));
        const totalMeldCards = br.meldCards.length; // full meld goes to taker
        const wasBluff = br.lastPlayerCards.some(c => c.num !== br.lastAnnouncedNum);
        let takerId;
        if (wasBluff) {
          takerId = br.lastPlayerId; // bluffer takes cards
        } else {
          takerId = id; // challenger takes cards
        }
        const takerConn = conns.get(takerId);
        const takerHand = br.hands.get(takerId);
        if (takerHand) {
          for (const c of br.meldCards) takerHand.push({ num: c.num, suit: c.suit });
          // Auto-discard any 4-of-a-kind gained from taking the meld
          autoDiscardFours(room, takerId, br);
        }
        broadcastRoom(room.id, {
          type: 'br-reveal', cards: revealCards, totalCards: totalMeldCards,
          announcedNum: br.lastAnnouncedNum,
          wasBluff, challengerName, targetName,
          takerName: takerConn ? takerConn.name : 'Player',
          takerId,
        });
        // Send updated hand to the taker (after any auto-discards)
        if (takerHand) send(conns.get(takerId)?.ws, { type: 'br-hand-update', hand: br.hands.get(takerId) });
        log('info', 'br-challenge', { roomId: room.id, challenger: challengerName, target: targetName, wasBluff, cardsRevealed: totalMeldCards });
        // Save before clearing
        const prevLastPlayerId = br.lastPlayerId;
        // Reset meld
        br.meldCards = [];
        br.meldNum = null;
        br.lastPlayerId = null;
        br.lastPlayerCards = null;
        br.lastAnnouncedNum = null;
        // Winner of challenge starts new meld: if bluff, challenger was right → challenger starts. If honest, target was right → target starts.
        const newStarterId = wasBluff ? id : prevLastPlayerId;
        // Find them in turnOrder
        // If the starter got eliminated, advance
        let starterIdx = br.turnOrder.indexOf(newStarterId !== undefined ? newStarterId : id);
        if (starterIdx === -1) starterIdx = br.turnIdx % br.turnOrder.length;
        br.turnIdx = starterIdx;
        // Broadcast new meld
        const starterConn = conns.get(br.turnOrder[br.turnIdx]);
        broadcastRoom(room.id, { type: 'br-new-meld', starterName: starterConn?.name || 'Player' });
        // Check if anyone got eliminated in the process or game ended
        brCheckEliminations(room);
        if (br.turnOrder.length <= 1) { endBluffRummy(room); return; }
        sendBrTurn(room);
        // Broadcast player updates
        broadcastBrPlayerUpdate(room);
        break;
      }

      case 'br-vote': {
        const room = rooms.get(conn.roomId);
        if (!room?.br?.pauseVotes) break;
        const votes = room.br.pauseVotes;
        if (votes.voters.has(id)) break; // already voted
        votes.voters.add(id);
        const choice = msg.choice === 'wait' ? 'wait' : 'redistribute';
        votes[choice]++;
        const total = room.players.size;
        broadcastRoom(room.id, { type: 'br-vote-update', redistribute: votes.redistribute, wait: votes.wait, total });
        if (votes.voters.size >= total) applyBrVoteResult(room, votes.redistribute >= votes.wait ? 'redistribute' : 'wait');
        break;
      }

      // ── Rami Tunisien ──────────────────────────────────────
      case 'rami-start': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'rami') break;
        if (room.players.size < 1) { send(ws, {type:'error', msg:'Need at least 1 player'}); break; }
        if (room.rami?.roundActive) break;

        // Build turn order: real players first, then AI to fill up to 4
        const humanIds = [...room.players.keys()];
        const loseThreshold = Math.max(50, Math.min(500, parseInt(msg.loseThreshold) || 200));
        const totalSeats = Math.min(4, Math.max(2, humanIds.length + (parseInt(msg.aiCount) ?? (4 - humanIds.length))));
        const aiNeeded = Math.max(0, totalSeats - humanIds.length);

        const aiIds = new Set();
        const aiNames = new Map();
        const aiHands = new Map();
        const allIds = [...humanIds];
        for (let i = 0; i < aiNeeded; i++) {
          const aiId = `ai-rami-${++ramiAiSeq}`;
          aiIds.add(aiId);
          aiNames.set(aiId, RAMI_AI_NAMES[i % RAMI_AI_NAMES.length] + (aiNeeded > 3 ? ' '+(i+1) : ''));
          aiHands.set(aiId, []);
          allIds.push(aiId);
        }

        const scoreMap = new Map();
        if (room.rami?.scores) {
          for (const [pid, s] of room.rami.scores) scoreMap.set(pid, s);
        }
        for (const pid of allIds) if (!scoreMap.has(pid)) scoreMap.set(pid, 0);

        room.rami = {
          deck: [], discardPile: [], melds: [], meldCounter: 0,
          hands: new Map([...humanIds.map(id => [id,[]]), ...aiHands]),
          hasOpened: new Map(),
          scores: scoreMap,
          roundNum: room.rami?.roundNum || 0,
          loseThreshold,
          turnOrder: allIds,
          turnIdx: 0,
          aiIds, aiNames,
          active: true,
          roundActive: false,
          drawnThisTurn: false,
          turnPendingMelds: [],
          turnOpenPts: 0,
        };
        room.status = 'playing';
        broadcastLobby();
        startRamiRound(room);
        log('info', 'rami-start', {roomId:room.id, players:allIds.length, ai:aiNeeded});
        break;
      }

      case 'rami-draw': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.rami?.roundActive) break;
        const r = room.rami;
        if (r.turnOrder[r.turnIdx] !== id || r.drawnThisTurn) break;
        if (r.deck.length === 0) ramiReshuffleDeck(r);
        if (r.deck.length === 0) break;
        const card = r.deck.pop();
        r.hands.get(id).push(card);
        r.drawnThisTurn = true;
        send(ws, {type:'rami-drew', card, deckCount: r.deck.length, source:'deck'});
        broadcastRoom(room.id, {type:'rami-drew-public', playerId:id, deckCount:r.deck.length}, id);
        sendRamiStateAll(room);
        break;
      }

      case 'rami-pick-discard': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.rami?.roundActive) break;
        const r = room.rami;
        if (r.turnOrder[r.turnIdx] !== id || r.drawnThisTurn) break;
        if (r.discardPile.length === 0) break;
        const card = r.discardPile.pop();
        r.hands.get(id).push(card);
        r.drawnThisTurn = true;
        send(ws, {type:'rami-drew', card, source:'discard'});
        broadcastRoom(room.id, {
          type:'rami-log',
          text: (room.players.get(id)?.name||'?')+' picked up '+ramiCardStr(card)+' from discard.',
          cls:'info',
        }, id);
        sendRamiStateAll(room);
        break;
      }

      case 'rami-meld': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.rami?.roundActive) break;
        const r = room.rami;
        if (r.turnOrder[r.turnIdx] !== id || !r.drawnThisTurn) break;
        const h = r.hands.get(id);
        const cids = Array.isArray(msg.cids) ? msg.cids.map(Number) : [];
        const cards = cids.map(cid => h.find(c => c.cid === cid)).filter(Boolean);
        if (cards.length !== cids.length || cards.length < 3) break;
        const result = validateRamiMeld(cards.map(c => ({...c})));
        if (!result.valid) { send(ws, {type:'rami-error', msg: result.reason}); break; }
        const removeByCids = (cidList) => {
          const removed = [];
          for (const cid of cidList) {
            const idx = h.findIndex(c => c.cid === cid);
            if (idx !== -1) removed.push(h.splice(idx, 1)[0]);
          }
          return removed;
        };
        // Check opening
        if (!r.hasOpened.get(id)) {
          const newTotal = r.turnOpenPts + result.pts;
          const meldCards = removeByCids(cids);
          validateRamiMeld(meldCards); // tag jokers
          const meldId = ++r.meldCounter;
          r.melds.push({id: meldId, cards: meldCards});
          r.turnPendingMelds.push(meldId);
          r.turnOpenPts = newTotal;
          if (newTotal >= 71) {
            r.hasOpened.set(id, true);
            r.turnPendingMelds = [];
            r.turnOpenPts = 0;
            broadcastRoom(room.id, {type:'rami-log', text:(room.players.get(id)?.name||'?')+' opened with '+newTotal+' pts!', cls:'meld'});
          } else {
            broadcastRoom(room.id, {type:'rami-log', text:(room.players.get(id)?.name||'?')+' melded '+result.pts+' pts ('+newTotal+'/71 toward opening).', cls:'meld'});
          }
        } else {
          const meldCards = removeByCids(cids);
          validateRamiMeld(meldCards);
          r.melds.push({id: ++r.meldCounter, cards: meldCards});
          broadcastRoom(room.id, {type:'rami-log', text:(room.players.get(id)?.name||'?')+' melded a '+result.type+'.', cls:'meld'});
        }
        sendRamiStateAll(room);
        if (h.length === 0) { ramiEndRound(room, id); }
        break;
      }

      case 'rami-add-to-meld': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.rami?.roundActive) break;
        const r = room.rami;
        if (r.turnOrder[r.turnIdx] !== id || !r.drawnThisTurn) break;
        if (!r.hasOpened.get(id)) { send(ws, {type:'rami-error', msg:'Open first (need 71+ pts total)!'}); break; }
        const h = r.hands.get(id);
        const cardCid = parseInt(msg.cardCid);
        const meldId = parseInt(msg.meldId);
        const cardIdx = h.findIndex(c => c.cid === cardCid);
        if (isNaN(cardCid) || cardIdx === -1) break;
        const meld = r.melds.find(m => m.id === meldId);
        if (!meld) { send(ws, {type:'rami-error', msg:'Meld not found'}); break; }
        const newCards = ramiAddCardToMeld(meld.cards, h[cardIdx]);
        if (!newCards) { send(ws, {type:'rami-error', msg:'Card doesn\'t fit this meld'}); break; }
        meld.cards = newCards;
        const card = h.splice(cardIdx, 1)[0];
        broadcastRoom(room.id, {type:'rami-log', text:(room.players.get(id)?.name||'?')+' added '+ramiCardStr(card)+' to a meld.', cls:'meld'});
        sendRamiStateAll(room);
        if (h.length === 0) { ramiEndRound(room, id); }
        break;
      }

      case 'rami-swap-joker': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.rami?.roundActive) break;
        const r = room.rami;
        if (r.turnOrder[r.turnIdx] !== id || !r.drawnThisTurn) break;
        if (!r.hasOpened.get(id)) { send(ws, {type:'rami-error', msg:'Open first!'}); break; }
        const h = r.hands.get(id);
        const cardCid = parseInt(msg.cardCid);
        const meldId = parseInt(msg.meldId);
        const cardIdx = h.findIndex(c => c.cid === cardCid);
        if (isNaN(cardCid) || cardIdx === -1) break;
        const meld = r.melds.find(m => m.id === meldId);
        if (!meld) { send(ws, {type:'rami-error', msg:'Meld not found'}); break; }
        const jokerPos = meld.cards.findIndex(c => c.isJoker);
        if (jokerPos === -1) { send(ws, {type:'rami-error', msg:'No Joker in this meld!'}); break; }
        const testCards = [...meld.cards];
        testCards[jokerPos] = h[cardIdx];
        if (!validateRamiMeld(testCards).valid) { send(ws, {type:'rami-error', msg:'Card doesn\'t replace the Joker\'s position here'}); break; }
        const joker = meld.cards[jokerPos];
        joker.substituteNum = undefined; joker.substituteSuit = undefined;
        meld.cards[jokerPos] = h[cardIdx];
        h.splice(cardIdx, 1);
        h.push(joker);
        broadcastRoom(room.id, {type:'rami-log', text:(room.players.get(id)?.name||'?')+' swapped a Joker from a meld!', cls:'meld'});
        sendRamiStateAll(room);
        break;
      }

      case 'rami-discard': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.rami?.roundActive) break;
        const r = room.rami;
        if (r.turnOrder[r.turnIdx] !== id || !r.drawnThisTurn) break;
        const h = r.hands.get(id);
        const cardCid = parseInt(msg.cardCid);
        const cardIdx = h.findIndex(c => c.cid === cardCid);
        if (isNaN(cardCid) || cardIdx === -1) break;

        // If not opened and has pending melds, undo them
        if (!r.hasOpened.get(id) && r.turnPendingMelds.length > 0) {
          for (let i = r.turnPendingMelds.length - 1; i >= 0; i--) {
            const meldId = r.turnPendingMelds[i];
            const idx = r.melds.findIndex(m => m.id === meldId);
            if (idx !== -1) {
              const meldCards = r.melds.splice(idx, 1)[0].cards;
              h.push(...meldCards);
            }
          }
          r.turnPendingMelds = [];
          r.turnOpenPts = 0;
          sendRamiStateAll(room);
          send(ws, {type:'rami-error', msg:'Opening not reached (need 71 pts) — melds returned to your hand.'});
          break;
        }

        const card = h.splice(cardIdx, 1)[0];
        r.discardPile.push(card);
        r.turnPendingMelds = [];
        r.turnOpenPts = 0;
        broadcastRoom(room.id, {type:'rami-log', text:(room.players.get(id)?.name||'?')+' discarded '+ramiCardStr(card)+'.', cls:'info'});
        sendRamiStateAll(room);
        if (h.length === 0) { ramiEndRound(room, id); return; }
        ramiAdvanceTurn(room);
        break;
      }

      case 'rami-next-round': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.rami?.active || room.rami?.roundActive) break;
        startRamiRound(room);
        break;
      }

      // ── Pool: match start ─────────────────────────────────
      case 'pool-match-start': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'pool') break;
        if (room.players.size < 2) { send(ws, { type: 'error', msg: 'Need 2 players to start' }); break; }
        const mode   = (msg.mode === '9ball') ? '9ball' : '8ball';
        const seats  = Array.isArray(msg.seats) ? msg.seats.slice(0, 2) : [];
        const pNames = Array.isArray(msg.players) ? msg.players.slice(0, 2) : [];
        room.status = 'playing';
        broadcastLobby();
        broadcastRoom(room.id, { type: 'pool-match-start', mode, seats, players: pNames });
        log('info', 'pool-match-start', { startedBy: conn.name, ip: conn.ip, roomId: room.id, mode, players: room.players.size });
        break;
      }

      // ── Pool: relay shot to opponent ──────────────────────
      case 'pool-shot': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'pool') break;
        // Relay to all OTHER players in the room (not back to sender)
        broadcastRoom(room.id, { type: 'pool-shot', vx: msg.vx, vy: msg.vy, balls: msg.balls }, id);
        break;
      }

      // ── Pool: relay authoritative end-of-turn state ───────
      case 'pool-state': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'pool') break;
        broadcastRoom(room.id, { type: 'pool-state', state: msg.state }, id);
        break;
      }

      // ── Pool: relay mouse position ────────────────────────
      case 'pool-mouse': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'pool') break;
        broadcastRoom(room.id, { type: 'pool-mouse', x: msg.x, y: msg.y }, id);
        break;
      }

      // ── Pool: game over ───────────────────────────────────
      case 'pool-gameover': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'pool') break;
        broadcastRoom(room.id, { type: 'pool-gameover', winner: msg.winner, reason: msg.reason }, id);
        room.status = 'waiting';
        broadcastLobby();
        log('info', 'pool-gameover', { id, name: conn.name, ip: conn.ip, roomId: room.id, winner: msg.winner });
        break;
      }

      // ── Battleship ─────────────────────────────────────────
      case 'bs-ready': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'battleship') break;
        if (!room.bs) room.bs = { layouts: new Map(), ready: new Set(), shots: new Map() };
        const layout = Array.isArray(msg.layout) ? msg.layout : [];
        const SHIP_SIZES = { Carrier: 5, Battleship: 4, Cruiser: 3, Submarine: 3, Destroyer: 2 };
        const board = Array.from({ length: 10 }, () => new Array(10).fill(0));
        let valid = layout.length === 5;
        if (valid) {
          for (const ship of layout) {
            const expected = SHIP_SIZES[String(ship.name)];
            if (!expected || ship.size !== expected) { valid = false; break; }
            const r = parseInt(ship.row), c = parseInt(ship.col), horiz = !!ship.horiz;
            if (isNaN(r) || isNaN(c) || r < 0 || r >= 10 || c < 0 || c >= 10) { valid = false; break; }
            for (let i = 0; i < expected; i++) {
              const sr = horiz ? r : r + i;
              const sc = horiz ? c + i : c;
              if (sr < 0 || sr >= 10 || sc < 0 || sc >= 10 || board[sr][sc]) { valid = false; break; }
              board[sr][sc] = ship.name;
            }
            if (!valid) break;
          }
        }
        if (!valid) { send(ws, { type: 'error', msg: 'Invalid fleet placement' }); break; }
        room.bs.layouts.set(id, {
          board,
          ships: layout.map(s => ({ name: s.name, size: s.size, row: s.row, col: s.col, horiz: s.horiz, hits: 0 })),
        });
        room.bs.ready.add(id);
        if (room.bs.ready.size >= 2 && room.players.size >= 2) {
          const pids = [...room.players.keys()];
          room.bs.currentTurn = pids[Math.floor(Math.random() * 2)];
          room.status = 'playing';
          broadcastLobby();
          for (const [pid, p] of room.players) {
            const opp = [...room.players.entries()].find(([oid]) => oid !== pid);
            send(p.ws, { type: 'bs-start', firstTurn: room.bs.currentTurn, oppName: opp?.[1].name || 'Opponent' });
          }
          log('info', 'bs-start', { roomId: room.id, firstTurn: room.players.get(room.bs.currentTurn)?.name, ip: conn.ip });
        }
        break;
      }

      case 'bs-fire': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'battleship' || !room.bs) break;
        if (room.bs.currentTurn !== id) break;
        const row = parseInt(msg.row), col = parseInt(msg.col);
        if (isNaN(row) || isNaN(col) || row < 0 || row >= 10 || col < 0 || col >= 10) break;
        const myShots = room.bs.shots.get(id) || new Set();
        const shotKey = `${row},${col}`;
        if (myShots.has(shotKey)) break;
        myShots.add(shotKey);
        room.bs.shots.set(id, myShots);
        const oppId = [...room.players.keys()].find(p => p !== id);
        if (!oppId) break;
        const oppLayout = room.bs.layouts.get(oppId);
        if (!oppLayout) break;
        const cellContent = oppLayout.board[row][col];
        const isHit = !!cellContent;
        let sunk = null, sunkCells = null;
        if (isHit) {
          const ship = oppLayout.ships.find(s => s.name === cellContent);
          if (ship) {
            ship.hits++;
            if (ship.hits >= ship.size) {
              sunk = ship.name;
              sunkCells = [];
              for (let i = 0; i < ship.size; i++) {
                sunkCells.push({ r: ship.horiz ? ship.row : ship.row + i, c: ship.horiz ? ship.col + i : ship.col });
              }
            }
          }
        }
        const allSunk = oppLayout.ships.every(s => s.hits >= s.size);
        const result = isHit ? 'hit' : 'miss';
        send(ws, { type: 'bs-shot-result', row, col, result, sunk, sunkCells, win: allSunk });
        const oppPlayer = room.players.get(oppId);
        if (oppPlayer) send(oppPlayer.ws, { type: 'bs-inbound', row, col, result, sunk, sunkCells, win: allSunk });
        if (allSunk) {
          room.bs = null; room.status = 'waiting'; broadcastLobby();
          log('info', 'bs-win', { roomId: room.id, winner: conn.name, ip: conn.ip });
        } else {
          room.bs.currentTurn = isHit ? id : oppId; // hit = keep turn, miss = switch
        }
        log('info', 'bs-fire', { roomId: room.id, by: conn.name, row, col, result, sunk: sunk || '' });
        break;
      }

      // ── E-Game ───────────────────────────────────────────────
      case 'eg-new': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'egame') return;
        if (room.players.size < 2) { send(ws, { type: 'error', msg: 'Need 2 players' }); return; }
        startEGame(room);
        break;
      }
      case 'eg-pick': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.eg || !room.eg.active) return;
        const eg = room.eg;
        const cardType = String(msg.card);
        if (!['emperor', 'citizen', 'slave'].includes(cardType)) return;
        // Check it's a valid player
        if (!eg.hands.has(id)) return;
        // Check player hasn't already picked
        if (eg.picks.has(id)) return;
        // Check card is in hand
        const hand = eg.hands.get(id);
        const cardIdx = hand.indexOf(cardType);
        if (cardIdx === -1) return;
        // Remove card from hand
        hand.splice(cardIdx, 1);
        eg.picks.set(id, cardType);
        // Notify the picker they are waiting
        send(ws, { type: 'eg-waiting' });
        // Notify opponent they are being waited on
        const oppId = eg.players.find(p => p !== id);
        if (oppId && !eg.picks.has(oppId)) {
          const oppPlayer = room.players.get(oppId);
          if (oppPlayer) send(oppPlayer.ws, { type: 'eg-waiting' });
        }
        // If both picked, resolve
        if (eg.picks.size === 2) {
          resolveEGameTurn(room);
        }
        break;
      }

      // ── Snakes & Ladders ──────────────────────────────────
      case 'sl-start': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'snakesladders') return;
        if (room.sl?.active) { send(ws, { type: 'error', msg: 'A game is already in progress' }); return; }
        if (room.players.size < 2) { send(ws, { type: 'error', msg: 'Need at least 2 players' }); return; }
        // Only the leader (first player) may start
        if (room.players.keys().next().value !== id) return;
        // Per-twist weights: object { swap:0-100, shield:0-100, ... } defaults to 50 each
        const DEFAULT_W = 50;
        const twistWeights = {
          swap:       Math.min(100, Math.max(0, parseInt(msg.twistWeights?.swap)       || DEFAULT_W)),
          shield:     Math.min(100, Math.max(0, parseInt(msg.twistWeights?.shield)     || DEFAULT_W)),
          bomb:       Math.min(100, Math.max(0, parseInt(msg.twistWeights?.bomb)       || DEFAULT_W)),
          doubleroll: Math.min(100, Math.max(0, parseInt(msg.twistWeights?.doubleroll) || DEFAULT_W)),
          chaos:      Math.min(100, Math.max(0, parseInt(msg.twistWeights?.chaos)      || DEFAULT_W)),
          freemove:   Math.min(100, Math.max(0, parseInt(msg.twistWeights?.freemove)   || DEFAULT_W)),
        };
        startSnakesLadders(room, twistWeights);
        break;
      }
      case 'sl-roll': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.sl || !room.sl.active) return;
        const sl = room.sl;
        if (sl.pendingTwist) return;  // already awaiting a twist choice
        if (sl.playerOrder[sl.turnIdx] !== id) return;

        // Roll both dice
        const moveDice = Math.floor(Math.random() * 6) + 1;
        // Weighted twist roll: build a pool where each twist appears proportional to its weight
        const tw = sl.twistWeights || {};
        const TWIST_POOL = [];
        for (const name of SL_TWIST_NAMES) {
          const w = Math.round((tw[name] ?? 50) / 10); // 0-10 slots
          for (let i = 0; i < w; i++) TWIST_POOL.push(name);
        }
        let twist = TWIST_POOL.length > 0
          ? TWIST_POOL[Math.floor(Math.random() * TWIST_POOL.length)]
          : 'blank';
        let moveDice2 = null;
        if (twist === 'doubleroll') moveDice2 = Math.floor(Math.random() * 6) + 1;
        const totalMove = moveDice + (moveDice2 || 0);

        // Apply movement
        const from      = sl.positions[id] || 0;
        const rawTo     = from + totalMove;
        const overshoot = rawTo > 100;
        let landedOn = from, finalPos = from;
        let event = null;

        if (!overshoot) {
          landedOn = finalPos = rawTo;
          if (SL_LADDERS[finalPos] !== undefined) {
            event = 'ladder'; finalPos = SL_LADDERS[finalPos];
          } else if (SL_SNAKES[finalPos] !== undefined) {
            if ((sl.shields[id] || 0) > 0) {
              event = 'shield-block';
            } else {
              event = 'snake'; finalPos = SL_SNAKES[finalPos];
            }
          }
          sl.positions[id] = finalPos;
          // Decay shield (one turn used up regardless of whether snake was blocked)
          if ((sl.shields[id] || 0) > 0) sl.shields[id]--;
        }

        // Instant twists
        let chaosPositions = null;
        if (twist === 'shield') {
          sl.shields[id] = (sl.shields[id] || 0) + 2;
        } else if (twist === 'chaos' && sl.playerOrder.length > 1) {
          const order   = sl.playerOrder;
          const posCopy = { ...sl.positions };
          for (let i = 0; i < order.length; i++)
            // Clamp to 1 so nobody gets sent to the off-board (position 0) slot
            sl.positions[order[i]] = Math.max(1, posCopy[order[(i + 1) % order.length]]);
          chaosPositions = { ...sl.positions };
        }

        // Winner check (movement + chaos)
        const activePos = chaosPositions ? chaosPositions[id] : sl.positions[id];
        const winner    = activePos === 100 ? { id, name: conn.name } : null;
        if (winner) { sl.active = false; room.status = 'waiting'; broadcastLobby(); }

        // Targeting twists need a follow-up choice
        const NEEDS_TARGET = ['swap', 'bomb', 'freemove'];
        let validTargets   = null;
        if (!winner && NEEDS_TARGET.includes(twist)) {
          if (twist === 'freemove') {
            validTargets = [];
            for (let s = Math.max(1, finalPos - 5); s <= Math.min(100, finalPos + 5); s++)
              if (s !== finalPos) validTargets.push(s);
            if (validTargets.length === 0) twist = 'blank';
          } else {
            validTargets = sl.playerOrder.filter(pid => pid !== id && (sl.positions[pid] || 0) > 0);
            if (validTargets.length === 0) twist = 'blank';
          }
        }

        if (!winner && NEEDS_TARGET.includes(twist) && validTargets && validTargets.length > 0) {
          // Park game waiting for choice
          sl.pendingTwist = { twist, playerId: id, finalPos, validTargets };
          sl.pendingTimer = setTimeout(() => {
            const r = rooms.get(room.id);
            if (!r?.sl?.pendingTwist) return;
            r.sl.pendingTwist = null;
            r.sl.pendingTimer = null;
            r.sl.turnIdx = (r.sl.turnIdx + 1) % r.sl.playerOrder.length;
            broadcastRoom(r.id, {
              type: 'sl-twist-resolved',
              playerId: id, playerName: conn.name,
              timedOut: true,
              twistDetail: { twist: 'timeout' },
              positions: { ...r.sl.positions },
              shields: { ...r.sl.shields },
              nextTurnId: r.sl.playerOrder[r.sl.turnIdx],
              winner: null,
            });
          }, 15000);
          broadcastRoom(room.id, {
            type: 'sl-rolled',
            playerId: id, playerName: conn.name,
            moveDice, moveDice2, twist,
            from, landedOn, finalPos, event, overshoot,
            positions: { ...sl.positions },
            shields:   { ...sl.shields },
            validTargets, awaitingTwist: true,
            nextTurnId: null, winner: null, chaosPositions: null,
          });
        } else {
          if (!winner) sl.turnIdx = (sl.turnIdx + 1) % sl.playerOrder.length;
          broadcastRoom(room.id, {
            type: 'sl-rolled',
            playerId: id, playerName: conn.name,
            moveDice, moveDice2, twist,
            from, landedOn, finalPos, event, overshoot,
            positions: chaosPositions || { ...sl.positions },
            shields:   { ...sl.shields },
            awaitingTwist: false,
            nextTurnId:    winner ? null : sl.playerOrder[sl.turnIdx],
            winner, chaosPositions,
          });
        }
        log('info', 'sl-roll', { roomId: room.id, player: conn.name, moveDice, twist, from, finalPos, event: event||'none', overshoot });
        if (winner) log('info', 'sl-win', { roomId: room.id, winner: conn.name });
        break;
      }

      case 'sl-twist-choice': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.sl?.active) return;
        const sl = room.sl;
        if (!sl.pendingTwist || sl.pendingTwist.playerId !== id) return;

        clearTimeout(sl.pendingTimer);
        sl.pendingTimer = null;
        const { twist, finalPos, validTargets } = sl.pendingTwist;
        sl.pendingTwist = null;

        const twistDetail = { twist };
        if (twist === 'swap') {
          const targetId = msg.targetId;
          if (!validTargets.includes(targetId)) return;
          const myPos = sl.positions[id], theirPos = sl.positions[targetId];
          sl.positions[id] = theirPos;
          sl.positions[targetId] = myPos;
          twistDetail.targetId   = targetId;
          twistDetail.targetName = room.players.get(targetId)?.name || '';
          twistDetail.myNewPos   = theirPos;
          twistDetail.theirNewPos = myPos;
        } else if (twist === 'bomb') {
          const targetId = msg.targetId;
          if (!validTargets.includes(targetId)) return;
          const prev = sl.positions[targetId] || 0;
          sl.positions[targetId] = Math.max(1, prev - 10);
          twistDetail.targetId   = targetId;
          twistDetail.targetName = room.players.get(targetId)?.name || '';
          twistDetail.from       = prev;
          twistDetail.to         = sl.positions[targetId];
        } else if (twist === 'freemove') {
          const sq = parseInt(msg.square);
          if (!validTargets.includes(sq)) return;
          // Apply snake or ladder if the chosen square triggers one
          let fmFinalPos = sq, fmEvent = null;
          if (SL_LADDERS[sq] !== undefined) {
            fmEvent = 'ladder'; fmFinalPos = SL_LADDERS[sq];
          } else if (SL_SNAKES[sq] !== undefined) {
            if ((sl.shields[id] || 0) > 0) { fmEvent = 'shield-block'; }
            else { fmEvent = 'snake'; fmFinalPos = SL_SNAKES[sq]; }
          }
          sl.positions[id] = fmFinalPos;
          twistDetail.square    = sq;
          twistDetail.fmFinalPos = fmFinalPos;
          twistDetail.fmEvent   = fmEvent;
        }

        const winner = sl.positions[id] === 100 ? { id, name: conn.name } : null;
        if (winner) { sl.active = false; room.status = 'waiting'; broadcastLobby(); }
        if (!winner) sl.turnIdx = (sl.turnIdx + 1) % sl.playerOrder.length;

        broadcastRoom(room.id, {
          type:       'sl-twist-resolved',
          playerId:   id,
          playerName: conn.name,
          timedOut:   false,
          twistDetail,
          positions:  { ...sl.positions },
          shields:    { ...sl.shields },
          nextTurnId: winner ? null : sl.playerOrder[sl.turnIdx],
          winner,
        });
        log('info', 'sl-twist', { roomId: room.id, player: conn.name, twist, detail: twistDetail });
        break;
      }

      // ── UNO ───────────────────────────────────────────────
      case 'uno-start': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'uno') break;
        if (room.uno?.active) { send(ws, { type: 'error', msg: 'A game is already in progress' }); break; }
        if (room.players.size < 2) { send(ws, { type: 'error', msg: 'Need 2-6 players' }); break; }
        startUno(room);
        break;
      }

      case 'uno-play': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.uno?.active) break;
        const uno = room.uno;
        if (uno.turnOrder[uno.turnIdx] !== id) break; // not your turn
        const cardIndex = parseInt(msg.cardIndex);
        const playerHand = uno.hands.get(id);
        if (!playerHand || cardIndex < 0 || cardIndex >= playerHand.length) break;
        const card = playerHand[cardIndex];
        // Validate play
        if (!unoIsPlayable(card, uno.topCard, uno.currentColor)) break;
        // Wild cards need chosen color
        let chosenColor = null;
        if (card.type === 'wild' || card.type === 'wild_draw_four') {
          chosenColor = msg.chosenColor;
          if (!['red', 'yellow', 'green', 'blue'].includes(chosenColor)) break;
        }
        // Remove card from hand
        playerHand.splice(cardIndex, 1);
        // Update top card and current color
        uno.topCard = card;
        uno.currentColor = chosenColor || card.color;
        // Clear drawn-this-turn state
        uno.drawnThisTurn = false;
        // Handle special cards
        let skipNext = false;
        if (card.type === 'skip') {
          skipNext = true;
        } else if (card.type === 'reverse') {
          if (uno.turnOrder.length === 2) { skipNext = true; } // acts as skip in 2-player
          else { uno.direction *= -1; }
        } else if (card.type === 'draw_two') {
          skipNext = true;
          const nextIdx = unoNextIdx(uno);
          const nextPid = uno.turnOrder[nextIdx];
          const nextHand = uno.hands.get(nextPid);
          if (nextHand) {
            for (let d = 0; d < 2; d++) {
              if (uno.drawPile.length === 0) unoReshuffleDraw(uno);
              if (uno.drawPile.length > 0) nextHand.push(uno.drawPile.pop());
            }
          }
          // Notify penalty
          const nextP = room.players.get(nextPid);
          if (nextP) {
            send(nextP.ws, { type: 'uno-penalty-draw', playerId: nextPid, count: 2, cardCount: nextHand.length, drawPileCount: uno.drawPile.length, handUpdate: nextHand });
          }
          broadcastRoom(room.id, { type: 'uno-penalty-draw', playerId: nextPid, count: 2, cardCount: nextHand.length, drawPileCount: uno.drawPile.length }, nextPid);
        } else if (card.type === 'wild_draw_four') {
          skipNext = true;
          const nextIdx = unoNextIdx(uno);
          const nextPid = uno.turnOrder[nextIdx];
          const nextHand = uno.hands.get(nextPid);
          if (nextHand) {
            for (let d = 0; d < 4; d++) {
              if (uno.drawPile.length === 0) unoReshuffleDraw(uno);
              if (uno.drawPile.length > 0) nextHand.push(uno.drawPile.pop());
            }
          }
          const nextP = room.players.get(nextPid);
          if (nextP) {
            send(nextP.ws, { type: 'uno-penalty-draw', playerId: nextPid, count: 4, cardCount: nextHand.length, drawPileCount: uno.drawPile.length, handUpdate: nextHand });
          }
          broadcastRoom(room.id, { type: 'uno-penalty-draw', playerId: nextPid, count: 4, cardCount: nextHand.length, drawPileCount: uno.drawPile.length }, nextPid);
        }
        // Broadcast play to all
        for (const [pid, p] of room.players) {
          const payload = {
            type: 'uno-played', playerId: id, card, currentColor: uno.currentColor,
            direction: uno.direction, cardCount: playerHand.length,
            drawPileCount: uno.drawPile.length, chosenColor,
          };
          if (pid === id) payload.handUpdate = playerHand;
          send(p.ws, payload);
        }
        // Check if player won the round — hand is empty
        if (playerHand.length === 0) {
          unoEndRound(room, id);
          break;
        }
        // UNO flag: auto-clear if hand > 1
        if (playerHand.length !== 1) uno.unoFlags.delete(id);
        // Advance turn
        unoAdvanceTurn(uno, skipNext);
        sendUnoTurn(room);
        log('info', 'uno-play', { roomId: room.id, player: conn.name, card: cardLabelServer(card) });
        break;
      }

      case 'uno-draw': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.uno?.active) break;
        const uno = room.uno;
        if (uno.turnOrder[uno.turnIdx] !== id) break;
        if (uno.drawnThisTurn) break; // already drew
        // Draw one card
        if (uno.drawPile.length === 0) unoReshuffleDraw(uno);
        if (uno.drawPile.length === 0) break; // no cards
        const drawn = uno.drawPile.pop();
        const playerHand = uno.hands.get(id);
        playerHand.push(drawn);
        uno.drawnThisTurn = true;
        const canPlay = unoIsPlayable(drawn, uno.topCard, uno.currentColor);
        // Send to drawing player (with their new hand)
        send(ws, { type: 'uno-drew', playerId: id, handUpdate: playerHand, drawnCard: drawn, canPlay, cardCount: playerHand.length, drawPileCount: uno.drawPile.length });
        // Broadcast to others (without revealing card)
        broadcastRoom(room.id, { type: 'uno-drew', playerId: id, cardCount: playerHand.length, drawPileCount: uno.drawPile.length, count: 1 }, id);
        if (!canPlay) {
          // Auto-pass: card not playable
          unoAdvanceTurn(uno, false);
          sendUnoTurn(room);
        }
        // If canPlay, player can either play it or pass
        log('info', 'uno-draw', { roomId: room.id, player: conn.name });
        break;
      }

      case 'uno-pass': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.uno?.active) break;
        const uno = room.uno;
        if (uno.turnOrder[uno.turnIdx] !== id) break;
        if (!uno.drawnThisTurn) break; // must draw first
        uno.drawnThisTurn = false;
        broadcastRoom(room.id, { type: 'uno-pass', playerId: id });
        unoAdvanceTurn(uno, false);
        sendUnoTurn(room);
        break;
      }

      case 'uno-call-uno': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.uno?.active) break;
        const uno = room.uno;
        const playerHand = uno.hands.get(id);
        if (!playerHand || playerHand.length > 2) break; // can only call when at 2 or 1 cards
        uno.unoFlags.add(id);
        broadcastRoom(room.id, { type: 'uno-flag', playerId: id, flag: true });
        break;
      }

      // ── Tank Battle ──────────────────────────────────────
      case 'tanks-start': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'tanks') break;
        if (room.tanks?.active) { send(ws, { type: 'error', msg: 'A game is already in progress' }); break; }
        if (room.players.size < 2) { send(ws, { type: 'error', msg: 'Need 2-4 players' }); break; }
        if (room.players.keys().next().value !== id) { send(ws, { type: 'error', msg: 'Only the leader can start' }); break; }
        startTanks(room);
        break;
      }

      case 'tanks-move': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.tanks?.active) break;
        const tk = room.tanks;
        if (tk.turnOrder[tk.turnIdx] !== id) break;
        if (tk.hasFired) break;
        const dir = msg.direction === -1 ? -1 : 1;
        const tank = tk.tankState[id];
        if (!tank || !tank.alive) break;
        const moveAmount = Math.min(5, tank.moveBudget);
        if (moveAmount <= 0) break;
        tank.moveBudget -= moveAmount;
        const newX = Math.max(15, Math.min(tk.terrainW - 15, tank.x + dir * moveAmount));
        tank.x = newX;
        // Settle on terrain
        tank.y = tanksGetGroundY(tk.terrain, tk.terrainW, tk.terrainH, tank.x);
        // Check if fell into void
        if (tank.y >= tk.terrainH - 15) { tank.hp = 0; tank.alive = false; }
        // Check crate pickup
        let pickedCrate = null;
        for (let ci = tk.crates.length - 1; ci >= 0; ci--) {
          const crate = tk.crates[ci];
          if (Math.abs(tank.x - crate.x) < 28) {
            pickedCrate = crate;
            tk.crates.splice(ci, 1);
            if (crate.type === 'health') {
              tank.hp = Math.min(TANKS_MAX_HP, tank.hp + crate.payload.hp);
            } else {
              const w = crate.payload.weapon, cnt = crate.payload.count || 1;
              tank.inventory[w] = (tank.inventory[w] || 0) + cnt;
            }
            break;
          }
        }
        broadcastRoom(room.id, { type: 'tanks-move', playerId: id, x: tank.x, y: tank.y, moveBudget: tank.moveBudget,
          pickedCrate: pickedCrate ? { id: pickedCrate.id, type: pickedCrate.type, icon: pickedCrate.icon, label: pickedCrate.label } : null,
          tankHp: tank.hp });
        break;
      }

      case 'tanks-fire': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.tanks?.active) break;
        const tk = room.tanks;
        if (tk.turnOrder[tk.turnIdx] !== id) break;
        if (tk.hasFired) break;
        tk.hasFired = true;
        if (tk.turnTimer) { clearTimeout(tk.turnTimer); tk.turnTimer = null; }
        const weapon = String(msg.weapon || 'standard');
        const angle = Math.max(0, Math.min(180, parseInt(msg.angle) || 90));
        const power = Math.max(5, Math.min(100, parseInt(msg.power) || 50));
        const tank = tk.tankState[id];
        if (!tank || !tank.alive) break;
        // Validate weapon ammo
        if (weapon !== 'standard') {
          if (!tank.inventory[weapon] || tank.inventory[weapon] <= 0) break;
          tank.inventory[weapon]--;
        }
        // Store angle
        tank.angle = angle;
        const result = tanksResolveShot(tk, id, weapon, angle, power, msg.airstrikeX);
        broadcastRoom(room.id, result);
        // Check game over
        if (!tanksCheckGameOver(room)) {
          // Advance turn
          tanksAdvanceTurn(room);
        }
        log('info', 'tanks-fire', { roomId: room.id, player: conn.name, weapon, angle, power });
        break;
      }

      case 'tanks-shield': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.tanks?.active) break;
        const tk = room.tanks;
        if (tk.turnOrder[tk.turnIdx] !== id) break;
        if (tk.hasFired) break;
        tk.hasFired = true;
        if (tk.turnTimer) { clearTimeout(tk.turnTimer); tk.turnTimer = null; }
        const tank = tk.tankState[id];
        if (!tank || !tank.alive) break;
        if (!tank.inventory.shield || tank.inventory.shield <= 0) break;
        tank.inventory.shield--;
        tank.shielded = true;
        broadcastRoom(room.id, { type: 'tanks-shield', playerId: id });
        tanksAdvanceTurn(room);
        break;
      }

      // ── Bomberman ──────────────────────────────────────────
      case 'bm-start': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'bomberman') break;
        if (room.bomberman?.active) break;
        if (room.players.size + (room.bmBots?.length || 0) < 2) { send(ws, { type: 'error', msg: 'Need at least 2 players (add a bot!)' }); break; }
        bmStartMatch(room);
        break;
      }
      case 'bm-input': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.bomberman?.active) break;
        const bm = room.bomberman;
        const ps = bm.players[id];
        if (!ps || !ps.alive) break;
        // msg.action: 'move-start','move-stop','bomb','ability'
        // msg.dir: 'up','down','left','right'
        if (msg.action === 'move-start' && ['up','down','left','right'].includes(msg.dir)) {
          ps.moveDir = msg.dir;
          ps.moving = true;
          ps.facingDir = msg.dir;
        } else if (msg.action === 'move-stop') {
          ps.moving = false;
          ps.moveDir = null;
        } else if (msg.action === 'pos') {
          // Client reports a cell step — validate and accept
          const nx = Math.round(msg.x), ny = Math.round(msg.y);
          if (nx >= 0 && nx < BM_COLS && ny >= 0 && ny < BM_ROWS) {
            const dist = Math.abs(nx - ps.x) + Math.abs(ny - ps.y);
            const cellOk = bm.grid[ny][nx] === 0;
            // Only accept steps of 0 or 1 cell (no teleporting)
            if (dist <= 1 && cellOk) {
              ps.x = nx; ps.y = ny;
              if (msg.dir && ['up','down','left','right'].includes(msg.dir)) ps.facingDir = msg.dir;
              // Pick up powerup if present
              const key = ny + ',' + nx;
              if (bm.powerupsOnFloor[key]) {
                const ptype = bm.powerupsOnFloor[key];
                delete bm.powerupsOnFloor[key];
                bmApplyPowerup(ps, ptype, Date.now());
              }
            }
          }
        } else if (msg.action === 'bomb') {
          bmPlaceBomb(room, id);
        } else if (msg.action === 'ability') {
          bmUseAbility(room, id);
        }
        break;
      }
      case 'bm-add-bot': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'bomberman' || room.bomberman?.active) break;
        const hostId = [...room.players.keys()][0];
        if (id !== hostId) break;
        if (!room.bmBots) room.bmBots = [];
        const totalPlayers = room.players.size + room.bmBots.length;
        if (totalPlayers >= room.maxPlayers) { send(ws, { type: 'error', msg: 'Room is full' }); break; }
        const botNum = room.bmBots.length + 1;
        const botId = 'bot-' + botNum;
        room.bmBots.push({ id: botId, name: 'Bot ' + botNum });
        broadcastRoom(room.id, { type: 'bm-bot-added', botId, botName: 'Bot ' + botNum });
        break;
      }
      case 'bm-remove-bot': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'bomberman' || room.bomberman?.active) break;
        const hostId = [...room.players.keys()][0];
        if (id !== hostId || !room.bmBots?.length) break;
        const removed = room.bmBots.pop();
        if (removed) broadcastRoom(room.id, { type: 'bm-bot-removed', botId: removed.id });
        break;
      }

      // ── Minesweeper ────────────────────────────────────────
      case 'ms-start': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'minesweeper') break;
        if (room.minesweeper?.active) break;
        if (room.players.size < 2) { send(ws, { type: 'error', msg: 'Need at least 2 players' }); break; }
        const boardSize = [12,20,30].includes(parseInt(msg.boardSize)) ? parseInt(msg.boardSize) : 20;
        const density = [12,18,25].includes(parseInt(msg.density)) ? parseInt(msg.density) : 18;
        const timeLimit = [3,5,10].includes(parseInt(msg.timeLimit)) ? parseInt(msg.timeLimit) : 5;
        msStartGame(room, boardSize, density, timeLimit);
        break;
      }
      case 'ms-reveal': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.minesweeper?.active) break;
        const ms = room.minesweeper;
        const msp = ms.players[id];
        if (!msp || msp.stunUntil > Date.now()) break;
        const r = parseInt(msg.row), c = parseInt(msg.col);
        if (r < 0 || r >= ms.size || c < 0 || c >= ms.size) break;
        // If targeting mode (powerup)
        if (msp.targeting) {
          msUsePowerupTarget(room, id, r, c);
          break;
        }
        msRevealCell(room, id, r, c);
        break;
      }
      case 'ms-flag': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.minesweeper?.active) break;
        const ms = room.minesweeper;
        const msp = ms.players[id];
        if (!msp || msp.stunUntil > Date.now()) break;
        if (msp.flags <= 0) break;
        const r = parseInt(msg.row), c = parseInt(msg.col);
        if (r < 0 || r >= ms.size || c < 0 || c >= ms.size) break;
        const cell = ms.board[r][c];
        if (cell.revealed) break;
        if (cell.flaggedBy) {
          // Unflag if same player
          if (cell.flaggedBy === id) {
            cell.flaggedBy = null;
            msp.flags++;
            broadcastRoom(room.id, { type: 'ms-unflagged', row: r, col: c, playerId: id, flagsLeft: msp.flags });
          }
          break;
        }
        cell.flaggedBy = id;
        msp.flags--;
        broadcastRoom(room.id, { type: 'ms-flagged', row: r, col: c, playerId: id, flagsLeft: msp.flags });
        break;
      }
      case 'ms-powerup': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.minesweeper?.active) break;
        const ms = room.minesweeper;
        const msp = ms.players[id];
        if (!msp || msp.stunUntil > Date.now()) break;
        if (msp.charges <= 0) break;
        const ptype = String(msg.powerup);
        const validPowerups = ['reveal','magnet','shield','scanner','frenzy','trap'];
        if (!validPowerups.includes(ptype)) break;
        if (['reveal','magnet','trap'].includes(ptype)) {
          // Need targeting
          msp.targeting = ptype;
          send(ws, { type: 'ms-targeting', powerup: ptype });
        } else {
          msApplyInstantPowerup(room, id, ptype);
        }
        break;
      }
      case 'ms-cancel-target': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.minesweeper?.active) break;
        const msp = room.minesweeper.players[id];
        if (msp) msp.targeting = null;
        break;
      }

      // ── Barricade (Quoridor-style) ────────────────────────────────
      case 'bar2-start': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'barricade') break;
        if (room.barricade?.active) { send(ws, { type: 'error', msg: 'Game already in progress' }); break; }
        if (room.players.size < 2) { send(ws, { type: 'error', msg: 'Need 2 players' }); break; }
        startBarricade2(room);
        break;
      }
      case 'bar2-move': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.barricade?.active) break;
        const bar = room.barricade;
        if (bar.turnOrder[bar.turnIdx] !== id) break;
        const row = parseInt(msg.row), col = parseInt(msg.col);
        if (isNaN(row) || isNaN(col) || row < 0 || row >= 9 || col < 0 || col >= 9) break;
        // Validate move
        const validMoves = bar2GetValidMoves(bar, bar.turnIdx);
        if (!validMoves.find(m => m.row === row && m.col === col)) break;
        // Execute
        bar.players[bar.turnIdx].row = row;
        bar.players[bar.turnIdx].col = col;
        broadcastRoom(room.id, { type: 'bar2-moved', playerIdx: bar.turnIdx, row, col });
        // Check win
        if (row === bar.players[bar.turnIdx].goalRow) {
          broadcastRoom(room.id, { type: 'bar2-gameover', winnerIdx: bar.turnIdx });
          bar.active = false;
          room.status = 'waiting';
          broadcastLobby();
          log('info', 'bar2-win', { roomId: room.id, winner: conn.name });
          break;
        }
        bar2AdvanceTurn(bar);
        broadcastRoom(room.id, { type: 'bar2-turn', currentPlayer: bar.turnIdx });
        break;
      }
      case 'bar2-wall': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.barricade?.active) break;
        const bar = room.barricade;
        if (bar.turnOrder[bar.turnIdx] !== id) break;
        const wallType = msg.wallType, r = parseInt(msg.r), c = parseInt(msg.c);
        if (!wallType || isNaN(r) || isNaN(c)) break;
        if (bar.players[bar.turnIdx].wallsLeft <= 0) break;
        if (!bar2IsWallValid(bar, wallType, r, c)) break;
        if (bar2WouldBlock(bar, wallType, r, c)) break;
        // Place wall
        bar.walls.push({ type: wallType, r, c, player: bar.turnIdx });
        bar.players[bar.turnIdx].wallsLeft--;
        broadcastRoom(room.id, { type: 'bar2-wall', playerIdx: bar.turnIdx, wallType, r, c, wallsLeft: bar.players[bar.turnIdx].wallsLeft });
        bar2AdvanceTurn(bar);
        broadcastRoom(room.id, { type: 'bar2-turn', currentPlayer: bar.turnIdx });
        log('info', 'bar2-wall', { roomId: room.id, player: conn.name, wallType, r, c });
        break;
      }

      // ── Tower Defense ──────────────────────────────────────
      case 'td-start': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'td') break;
        if (room.td?.active) break;
        const hostId = [...room.players.keys()][0];
        if (id !== hostId) { send(ws, { type: 'error', msg: 'Only the host can start' }); break; }
        const botEnabled = !!msg.bot;
        if (room.players.size < 2 && !botEnabled) { send(ws, { type: 'error', msg: 'Need at least 2 players or enable bot' }); break; }
        const cfg = room.tdConfig || {};
        const mode = TD_MODES[msg.mode] ? msg.mode : (cfg.mode || 'classic');
        const map = (TD_MAPS[msg.map] || msg.map === 'random') ? msg.map : (cfg.map || 'serpent');
        tdStartMatch(room, mode, map, botEnabled || room.players.size < 2);
        break;
      }
      case 'td-config': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'td' || room.td?.active) break;
        const hostId = [...room.players.keys()][0];
        if (id !== hostId) break;
        const mode = TD_MODES[msg.mode] ? msg.mode : 'classic';
        const map = (TD_MAPS[msg.map] || msg.map === 'random') ? msg.map : 'serpent';
        room.tdConfig = { mode, map };
        broadcastRoom(room.id, { type: 'td-config', mode, map });
        break;
      }
      case 'td-place-tower': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.td?.active) break;
        tdPlaceTower(room, id, msg.towerType, parseInt(msg.x), parseInt(msg.y));
        break;
      }
      case 'td-upgrade-tower': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.td?.active) break;
        tdUpgradeTower(room, id, parseInt(msg.towerId));
        break;
      }
      case 'td-buy-perk': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.td?.active) break;
        tdBuyPerk(room, id, parseInt(msg.towerId), String(msg.perkId || ''));
        break;
      }
      case 'td-buy-upgrade': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.td?.active) break;
        const td = room.td; const lane = td.lanes[id];
        if (!lane || !lane.alive) break;
        const upg = TD_LANE_UPGRADES[msg.upgradeId];
        if (!upg || lane.upgrades.has(msg.upgradeId)) { send(ws, { type: 'td-action-error', reason: 'Already owned or invalid' }); break; }
        if (lane.gold < upg.cost) { send(ws, { type: 'td-action-error', reason: 'Not enough gold' }); break; }
        lane.gold -= upg.cost; lane.upgrades.add(msg.upgradeId);
        tdResolveLaneAmps(lane);
        send(ws, { type: 'td-gold', gold: lane.gold });
        break;
      }
      case 'td-buy-ability': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.td?.active) break;
        const td = room.td; const lane = td.lanes[id];
        if (!lane || !lane.alive) break;
        const abi = TD_ABILITIES[msg.abilityId];
        if (!abi || lane.abilityOwned.has(msg.abilityId)) { send(ws, { type: 'td-action-error', reason: 'Already owned or invalid' }); break; }
        if (lane.gold < abi.cost) { send(ws, { type: 'td-action-error', reason: 'Not enough gold' }); break; }
        lane.gold -= abi.cost; lane.abilityOwned.add(msg.abilityId);
        send(ws, { type: 'td-gold', gold: lane.gold });
        break;
      }
      case 'td-use-ability': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.td?.active) break;
        tdUseAbility(room, id, String(msg.abilityId || ''));
        break;
      }
      case 'td-config-autosend': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.td?.active) break;
        const lane = room.td.lanes[id];
        if (!lane || !lane.alive) break;
        if (msg.enabled !== undefined) lane.autoSend.enabled = !!msg.enabled;
        if (msg.packageIdx !== undefined && TD_SEND_PACKAGES[msg.packageIdx]) lane.autoSend.packageIdx = parseInt(msg.packageIdx);
        if (['random','lowest_hp','highest_hp'].includes(msg.targeting)) lane.autoSend.targeting = msg.targeting;
        send(ws, { type: 'td-autosend-cfg', autoSend: lane.autoSend });
        break;
      }
      case 'td-skip-prep': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.td?.active) break;
        tdSkipPrep(room, id);
        break;
      }
      case 'td-sell-tower': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.td?.active) break;
        tdSellTower(room, id, parseInt(msg.towerId));
        break;
      }
      case 'td-send-enemies': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.td?.active) break;
        tdSendEnemies(room, id, parseInt(msg.packageIdx), msg.targetId);
        break;
      }

      // ── Memory Duel ────────────────────────────────────────────
      case 'md-lobby-config': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'memoryduel') break;
        if (room.players.keys().next().value !== id) break;
        if (room.md?.active) break;
        const validSizes = ['4x4', '6x6', '8x6'];
        const validSw = [1000, 2000, 3000];
        const gs = validSizes.includes(msg.gridSize) ? msg.gridSize : '6x6';
        const sw = validSw.includes(Number(msg.stealWindowMs)) ? Number(msg.stealWindowMs) : 2000;
        const gm = !!msg.ghostMode;
        const ct = ['emoji', 'numbers', 'colors'].includes(msg.cardTheme) ? msg.cardTheme : 'emoji';
        room.mdConfig = { gridSize: gs, stealWindowMs: sw, ghostMode: gm, cardTheme: ct };
        broadcastRoom(room.id, { type: 'md-lobby-config', gridSize: gs, stealWindowMs: sw, ghostMode: gm, cardTheme: ct }, id);
        break;
      }
      case 'md-start': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'memoryduel') break;
        if (room.players.keys().next().value !== id) break;
        if (room.md?.active) break;
        if (room.players.size < 2) { send(ws, { type: 'error', msg: 'Need 2 players to start' }); break; }
        const gs = room.mdConfig?.gridSize || '6x6';
        const sw = room.mdConfig?.stealWindowMs || 2000;
        const gm = room.mdConfig?.ghostMode || false;
        const ct = room.mdConfig?.cardTheme || 'emoji';
        const [cols, rows] = gs === '4x4' ? [4, 4] : gs === '8x6' ? [8, 6] : [6, 6];
        const totalCards = cols * rows;
        const pairCount = totalCards / 2;
        const deck = [];
        for (let i = 0; i < pairCount; i++) {
          deck.push({ value: i, emoji: MD_EMOJIS[i], color: MD_COLORS[i] });
          deck.push({ value: i, emoji: MD_EMOJIS[i], color: MD_COLORS[i] });
        }
        for (let i = deck.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [deck[i], deck[j]] = [deck[j], deck[i]];
        }
        const grid = deck.map(card => ({ value: card.value, emoji: card.emoji, color: card.color, captured: false, capturedBy: null }));
        const playerIds = [...room.players.keys()];
        const turnId = playerIds[Math.floor(Math.random() * playerIds.length)];
        const scores = {}, streaks = {}, stealStats = {}, longestStreak = {};
        for (const pid of playerIds) { scores[pid] = 0; streaks[pid] = 0; stealStats[pid] = { attempts: 0, successes: 0, failures: 0 }; longestStreak[pid] = 0; }
        room.md = {
          active: true, grid, gridSize: gs, cols, rows, totalCards, pairCount,
          turnId, scores, streaks, stealStats, longestStreak,
          penalties: new Set(), stealWindow: null, firstFlip: null, turnPhase: 'idle',
          capturedPairs: 0, totalPairs: pairCount, winner: null,
          stealWindowMs: sw, ghostMode: gm, cardTheme: ct,
          startedAt: Date.now(), lastCaptor: null,
        };
        room.status = 'playing';
        broadcastLobby();
        broadcastRoom(room.id, { type: 'md-go', gridSize: gs, cols, rows, totalCards, pairCount, turnId, stealWindowMs: sw, ghostMode: gm, cardTheme: ct, scores: { ...scores } });
        log('info', 'md-start', { roomId: room.id, gridSize: gs, pairCount, turnId });
        break;
      }
      case 'md-flip': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.md?.active) break;
        const md = room.md;
        if (md.turnId !== id) break;
        if (md.turnPhase !== 'idle' && md.turnPhase !== 'second-flip') break;
        const pos = Number(msg.pos);
        if (!Number.isInteger(pos) || pos < 0 || pos >= md.grid.length) break;
        const card = md.grid[pos];
        if (!card || card.captured) break;
        if (md.turnPhase === 'idle') {
          md.firstFlip = { pos, value: card.value, emoji: card.emoji, color: card.color };
          md.turnPhase = 'steal-window';
          broadcastRoom(room.id, { type: 'md-card-revealed', pos, value: card.value, emoji: card.emoji, color: card.color });
          const endsAt = Date.now() + md.stealWindowMs;
          md.stealWindow = {
            active: true, firstPos: pos, firstValue: card.value, endsAt,
            stealTimer: setTimeout(() => {
              if (!room.md?.stealWindow?.active) return;
              room.md.stealWindow.active = false;
              room.md.stealWindow.stealTimer = null;
              room.md.turnPhase = 'second-flip';
              broadcastRoom(room.id, { type: 'md-steal-window-close' });
            }, md.stealWindowMs),
          };
          broadcastRoom(room.id, { type: 'md-steal-window-open', durationMs: md.stealWindowMs, pos, value: card.value, emoji: card.emoji, color: card.color });
        } else if (md.turnPhase === 'second-flip') {
          if (pos === md.firstFlip.pos) break;
          if (card.captured) break;
          md.turnPhase = 'resolving';
          broadcastRoom(room.id, { type: 'md-card-revealed', pos, value: card.value, emoji: card.emoji, color: card.color });
          const first = md.firstFlip;
          const activeId = id;
          setTimeout(() => {
            if (!room.md?.active) return;
            if (first.value === card.value) {
              md.grid[first.pos].captured = true; md.grid[first.pos].capturedBy = activeId;
              md.grid[pos].captured = true; md.grid[pos].capturedBy = activeId;
              md.streaks[activeId] = (md.streaks[activeId] || 0) + 1;
              if (md.streaks[activeId] > (md.longestStreak[activeId] || 0)) md.longestStreak[activeId] = md.streaks[activeId];
              const bonus = md.streaks[activeId] >= 3 ? md.streaks[activeId] - 2 : 0;
              md.scores[activeId] = (md.scores[activeId] || 0) + 1 + bonus;
              md.capturedPairs++;
              md.lastCaptor = activeId;
              const ap = room.players.get(activeId);
              broadcastRoom(room.id, { type: 'md-pair-captured', captorId: activeId, captorName: ap?.name || '?', positions: [first.pos, pos], value: first.value, emoji: first.emoji, color: first.color, newScores: { ...md.scores }, streak: md.streaks[activeId], bonus });
              if (md.capturedPairs >= md.totalPairs) { mdEndGame(room); return; }
              md.firstFlip = null;
              md.stealWindow = null;
              md.turnPhase = 'idle';
              broadcastRoom(room.id, { type: 'md-turn-change', activeId: activeId });
            } else {
              md.streaks[activeId] = 0;
              md.firstFlip = null;
              md.stealWindow = null;
              broadcastRoom(room.id, { type: 'md-no-match', positions: [first.pos, pos] });
              mdAdvanceTurn(room, activeId);
            }
          }, 1500);
        }
        break;
      }
      case 'md-steal-attempt': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.md?.active) break;
        const md = room.md;
        if (md.turnId === id) break;
        if (!md.stealWindow?.active) break;
        if (Date.now() > md.stealWindow.endsAt + 200) break; // 200ms server leniency
        const sPos = Number(msg.pos);
        if (!Number.isInteger(sPos) || sPos < 0 || sPos >= md.grid.length) break;
        const sCard = md.grid[sPos];
        if (!sCard || sCard.captured || sPos === md.stealWindow.firstPos) break;
        if (md.stealWindow.stealTimer) { clearTimeout(md.stealWindow.stealTimer); md.stealWindow.stealTimer = null; }
        md.stealWindow.active = false;
        md.turnPhase = 'resolving';
        const firstPos = md.stealWindow.firstPos;
        const firstValue = md.stealWindow.firstValue;
        md.stealStats[id].attempts++;
        const stealerId = id;
        const originalTurnId = md.turnId;
        if (sCard.value === firstValue) {
          md.stealStats[stealerId].successes++;
          md.grid[firstPos].captured = true; md.grid[firstPos].capturedBy = stealerId;
          md.grid[sPos].captured = true; md.grid[sPos].capturedBy = stealerId;
          md.streaks[stealerId] = (md.streaks[stealerId] || 0) + 1;
          if (md.streaks[stealerId] > (md.longestStreak[stealerId] || 0)) md.longestStreak[stealerId] = md.streaks[stealerId];
          md.streaks[originalTurnId] = 0;
          const isPerfectSteal = md.capturedPairs === 0;
          const bonus = isPerfectSteal ? 3 : 1;
          md.scores[stealerId] = (md.scores[stealerId] || 0) + 1 + bonus;
          md.capturedPairs++;
          md.lastCaptor = stealerId;
          const sp = room.players.get(stealerId);
          broadcastRoom(room.id, { type: 'md-steal-success', stealerId, stealerName: sp?.name || '?', positions: [firstPos, sPos], value: firstValue, emoji: md.grid[firstPos].emoji, color: md.grid[firstPos].color, newScores: { ...md.scores }, streak: md.streaks[stealerId], bonus, isPerfectSteal });
          if (md.capturedPairs >= md.totalPairs) { setTimeout(() => mdEndGame(room), 1400); return; }
          md.firstFlip = null;
          md.stealWindow = null;
          setTimeout(() => {
            if (!room.md?.active) return;
            md.turnPhase = 'idle';
            mdAdvanceTurn(room, stealerId);
          }, 1400);
        } else {
          md.stealStats[stealerId].failures++;
          md.penalties.add(stealerId);
          broadcastRoom(room.id, { type: 'md-steal-failed', attempterId: stealerId, wrongPos: sPos });
          setTimeout(() => {
            if (!room.md?.active) return;
            md.turnPhase = 'second-flip';
            broadcastRoom(room.id, { type: 'md-steal-window-close' });
          }, 800);
        }
        break;
      }

      // ── GeoGuessr ──────────────────────────────────────────────
      case 'geo-start': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'geoguessr') break;
        if (room.players.keys().next().value !== id) break;
        if (room.geo?.active) break;
        if (room.players.size < 2) { send(ws, { type: 'error', msg: 'Need 2 players to start' }); break; }
        const difficulty = ['easy', 'normal', 'hard', 'nohints'].includes(msg.difficulty) ? msg.difficulty : 'normal';
        const totalRounds = [5, 10, 15].includes(parseInt(msg.rounds)) ? parseInt(msg.rounds) : 10;
        const customPhotos = Array.isArray(msg.customPhotos) ? msg.customPhotos.slice(0, 5) : [];
        room.geo = {
          active: true, difficulty, totalRounds, currentRound: 0, rounds: [],
          phase: 'loading', phaseTimer: null, viewStart: null, guessStart: null,
          ready: new Set(), guesses: {},
          scores: Object.fromEntries([...room.players.keys()].map(pid => [pid, 0])),
          roundHistory: [],
        };
        room.status = 'playing';
        broadcastLobby();
        broadcastRoom(room.id, { type: 'geo-preparing', difficulty, totalRounds });
        const geoRoomId = room.id;
        selectGeoRounds(difficulty, totalRounds, customPhotos).then(rounds => {
          const r = rooms.get(geoRoomId);
          if (!r || !r.geo?.active || r.geo.phase !== 'loading') return;
          if (rounds.length === 0) {
            r.geo.active = false; r.status = 'waiting';
            broadcastRoom(geoRoomId, { type: 'error', msg: 'No photos found. Check internet and try again.' });
            broadcastLobby(); return;
          }
          r.geo.rounds = rounds;
          r.geo.totalRounds = Math.min(r.geo.totalRounds, rounds.length);
          broadcastRoom(geoRoomId, { type: 'geo-game-start', difficulty: r.geo.difficulty, totalRounds: r.geo.totalRounds });
          geoStartViewPhase(r);
        }).catch(err => {
          const r = rooms.get(geoRoomId);
          if (!r?.geo) return;
          r.geo.active = false; r.status = 'waiting';
          broadcastRoom(geoRoomId, { type: 'error', msg: 'Failed to load photos. Please try again.' });
          broadcastLobby();
          log('error', 'geo-start-fail', { roomId: geoRoomId, err: String(err) });
        });
        log('info', 'geo-start', { by: conn.name, roomId: room.id, difficulty, totalRounds });
        break;
      }
      case 'geo-ready': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.geo?.active || room.geo.phase !== 'viewing') break;
        room.geo.ready.add(id);
        broadcastRoom(room.id, { type: 'geo-player-ready', id, readyCount: room.geo.ready.size, total: room.players.size });
        if (room.geo.ready.size >= room.players.size) {
          if (room.geo.phaseTimer) { clearTimeout(room.geo.phaseTimer); room.geo.phaseTimer = null; }
          geoStartGuessPhase(room);
        }
        break;
      }
      case 'geo-guess': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.geo?.active || room.geo.phase !== 'guessing') break;
        if (room.geo.guesses[id]) break;
        const gLat = parseFloat(msg.lat), gLng = parseFloat(msg.lng);
        if (!isFinite(gLat) || !isFinite(gLng) || gLat < -90 || gLat > 90 || gLng < -180 || gLng > 180) break;
        room.geo.guesses[id] = { lat: gLat, lng: gLng, confirmedAt: Date.now() };
        broadcastRoom(room.id, { type: 'geo-opponent-guessed', id }, id);
        send(ws, { type: 'geo-guess-confirmed' });
        if (Object.keys(room.geo.guesses).length >= room.players.size) {
          if (room.geo.phaseTimer) { clearTimeout(room.geo.phaseTimer); room.geo.phaseTimer = null; }
          geoResolveRound(room);
        }
        break;
      }
      case 'geo-lobby-config': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'geoguessr') break;
        if (room.players.keys().next().value !== id) break;
        const cfgDiff = ['easy', 'normal', 'hard', 'nohints'].includes(msg.difficulty) ? msg.difficulty : 'normal';
        const cfgRounds = [5, 10, 15].includes(parseInt(msg.rounds)) ? parseInt(msg.rounds) : 10;
        room.geoConfig = { difficulty: cfgDiff, totalRounds: cfgRounds };
        broadcastRoom(room.id, { type: 'geo-config', difficulty: cfgDiff, totalRounds: cfgRounds }, id);
        break;
      }

      // ── Cryptogram ─────────────────────────────────────────────────────────
      case 'cg-config': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'cryptogram') break;
        if (room.players.keys().next().value !== id) break;
        const validDiffs = ['e','n','h','x'];
        const validCats = ['all','movie','history','humor','motivation','philosophy','music','tunisian'];
        const cfgDiff = validDiffs.includes(msg.difficulty) ? msg.difficulty : 'n';
        const cfgCat = validCats.includes(msg.category) ? msg.category : 'all';
        room.cgConfig = { difficulty: cfgDiff, category: cfgCat };
        broadcastRoom(room.id, { type: 'cg-lobby-config', difficulty: cfgDiff, category: cfgCat }, id);
        break;
      }

      case 'cg-start': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'cryptogram') break;
        if (room.players.keys().next().value !== id) break;
        if (room.cg?.active) break;
        if (room.players.size < 2) { send(ws, { type: 'error', msg: 'Need 2 players to start' }); break; }
        const validDiffs = ['e','n','h','x'];
        const validCats = ['all','movie','history','humor','motivation','philosophy','music','tunisian'];
        const diff = validDiffs.includes(msg.difficulty) ? msg.difficulty : (room.cgConfig?.difficulty || 'n');
        const cat  = validCats.includes(msg.category)   ? msg.category  : (room.cgConfig?.category  || 'all');
        const usedQuotes = room.cg?.usedQuotes || new Set();
        const quote = cgPickQuote(diff, cat, usedQuotes);
        if (!quote) { send(ws, { type: 'error', msg: 'No quotes available for those settings' }); break; }
        const quoteIdx = CG_QUOTES.indexOf(quote);
        usedQuotes.add(quoteIdx);
        const cipher = cgGenerateCipher();
        const tokens = cgEncryptQuote(quote[0], cipher.ltn);
        const uniqueNums = [...new Set(tokens.filter(t => t.k === 'l').map(t => t.n))];
        const preRevealed = cgGetPreRevealed(tokens, cipher.ntl, diff);
        const progress = new Map();
        for (const [pid] of room.players) {
          const solvedMap = new Map();
          for (const {n, l} of preRevealed) solvedMap.set(n, l);
          progress.set(pid, { solvedMap, mistakes: 0, hintUsed: false, completedAt: null });
        }
        room.cg = {
          active: true, quote, quoteIdx, cipher, tokens, uniqueNums, preRevealed,
          diff, cat, startedAt: Date.now(), winner: null, progress, usedQuotes,
          firstSolve: new Map(), progressTimer: null,
          rematch: { requested: null },
        };
        room.status = 'playing';
        broadcastLobby();
        // Progress broadcast every 2 seconds
        room.cg.progressTimer = setInterval(() => {
          if (!room.cg?.active) { clearInterval(room.cg.progressTimer); return; }
          for (const [pid, pdata] of room.cg.progress) {
            const pct = Math.round(pdata.solvedMap.size / room.cg.uniqueNums.length * 100);
            const solvedNums = [...pdata.solvedMap.keys()];
            for (const [oid, oPlayer] of room.players) {
              if (oid !== pid) {
                send(oPlayer.ws, { type: 'cg-progress', percent: pct, solved: pdata.solvedMap.size, total: room.cg.uniqueNums.length, solvedNums, hintUsed: pdata.hintUsed });
              }
            }
          }
        }, 2000);
        // Send game-start to all
        for (const [pid, pConn] of room.players) {
          send(pConn.ws, {
            type: 'cg-game-start',
            tokens,
            preRevealed,
            totalUnique: uniqueNums.length,
            difficulty: diff,
            category: quote[2],
            authorHint: String(quote[1]).split(',')[0].trim(),
          });
        }
        log('info', 'cg-start', { roomId: room.id, diff, quoteLen: quote[0].length, players: room.players.size });
        break;
      }

      case 'cg-letter': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.cg?.active) break;
        const cipherNum = Number(msg.cipherNum);
        const letter = String(msg.letter || '').toUpperCase().trim();
        if (!Number.isInteger(cipherNum) || cipherNum < 1 || cipherNum > 26 || !/^[A-Z]$/.test(letter)) break;
        const pdata = room.cg.progress.get(id);
        if (!pdata) break;
        // Don't allow re-solving already correctly solved nums
        if (pdata.solvedMap.has(cipherNum)) break;
        const correct = room.cg.cipher.ntl[cipherNum] === letter;
        if (correct) {
          pdata.solvedMap.set(cipherNum, letter);
          const isFirst = !room.cg.firstSolve.has(cipherNum);
          if (isFirst) {
            room.cg.firstSolve.set(cipherNum, id);
            broadcastRoom(room.id, { type: 'cg-first-solve', cipherNum, winnerId: id });
          }
          send(room.players.get(id)?.ws, { type: 'cg-placement-result', cipherNum, correct: true, mistakesCount: pdata.mistakes });
          // Check win
          if (pdata.solvedMap.size >= room.cg.uniqueNums.length) {
            pdata.completedAt = Date.now();
            const elapsed = Math.floor((pdata.completedAt - room.cg.startedAt) / 1000) + (pdata.hintUsed ? 30 : 0);
            room.cg.winner = id;
            room.cg.active = false;
            if (room.cg.progressTimer) { clearInterval(room.cg.progressTimer); room.cg.progressTimer = null; }
            room.status = 'waiting';
            broadcastLobby();
            const winP = room.players.get(id);
            const loserEntry = [...room.players.entries()].find(([pid]) => pid !== id);
            const loserPdata = loserEntry ? room.cg.progress.get(loserEntry[0]) : null;
            const loserPct = loserPdata ? Math.round(loserPdata.solvedMap.size / room.cg.uniqueNums.length * 100) : 0;
            broadcastRoom(room.id, {
              type: 'cg-game-over',
              winnerId: id,
              winnerName: winP?.name || '?',
              winnerTime: elapsed,
              winnerMistakes: pdata.mistakes,
              loserMistakes: loserPdata?.mistakes || 0,
              loserPercent: loserPct,
              fullText: room.cg.quote[0],
              author: room.cg.quote[1],
              funFact: room.cg.quote[4] || null,
            });
            log('info', 'cg-win', { id, name: winP?.name, roomId: room.id, elapsed });
          }
        } else {
          pdata.mistakes++;
          send(room.players.get(id)?.ws, { type: 'cg-placement-result', cipherNum, correct: false, mistakesCount: pdata.mistakes });
        }
        break;
      }

      case 'cg-hint': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.cg?.active) break;
        const pdata = room.cg.progress.get(id);
        if (!pdata || pdata.hintUsed) break;
        const unsolved = room.cg.uniqueNums.filter(n => !pdata.solvedMap.has(n));
        if (!unsolved.length) break;
        const cipherNum = unsolved[Math.floor(Math.random() * unsolved.length)];
        const letter = room.cg.cipher.ntl[cipherNum];
        pdata.hintUsed = true;
        pdata.solvedMap.set(cipherNum, letter);
        send(room.players.get(id)?.ws, { type: 'cg-hint-reveal', cipherNum, letter });
        broadcastRoom(room.id, { type: 'cg-hint-used', playerId: id }, id);
        break;
      }

      case 'cg-rematch-request': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'cryptogram') break;
        if (!room.cg) room.cg = { usedQuotes: new Set(), active: false };
        if (!room.cg.rematch) room.cg.rematch = { requested: null };
        if (!room.cg.rematch.requested) {
          room.cg.rematch.requested = id;
          broadcastRoom(room.id, { type: 'cg-rematch-requested', requesterId: id }, id);
        } else if (room.cg.rematch.requested !== id) {
          room.cg.rematch = { requested: null };
          broadcastRoom(room.id, { type: 'cg-rematch-start' });
        }
        break;
      }
      // ── End Cryptogram ──────────────────────────────────────────────────────

      // ── Domino ──────────────────────────────────────────────────────────────
      case 'domino-config': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'domino') break;
        if (room.players.keys().next().value !== id) break;
        const target = [100,150,200].includes(parseInt(msg.target)) ? parseInt(msg.target) : 150;
        room.dominoConfig = { target };
        broadcastRoom(room.id, { type: 'domino-config', target }, id);
        break;
      }

      case 'domino-start': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'domino') break;
        if (room.players.keys().next().value !== id) break;
        if (room.domino?.active) break;
        if (room.players.size < 2) break;
        const target = [100,150,200].includes(parseInt(msg.target)) ? parseInt(msg.target) : (room.dominoConfig?.target || 150);
        room.dominoConfig = { target };
        const order = [...room.players.keys()];
        const matchScores = {};
        for (const pid of order) matchScores[pid] = 0;
        room.domino = {
          active: true, roundActive: false,
          config: { target },
          matchScores, turnOrder: order, roundHistory: [],
          hands: new Map(), boneyard: [], chain: [], leftEnd: null, rightEnd: null,
          turnIdx: 0, passCount: 0, lastPlayedBy: null, mustPlayTile: null,
          rematch: null,
        };
        room.status = 'playing';
        broadcastLobby();
        dominoStartRound(room, null, true);
        log('info', 'domino-start', { roomId: room.id, players: room.players.size, target });
        break;
      }

      case 'domino-play': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.domino?.roundActive) break;
        const dm = room.domino;
        const turnId = dm.turnOrder[dm.turnIdx];
        if (turnId !== id) break;

        const tileA = parseInt(msg.tileA), tileB = parseInt(msg.tileB);
        if (!Number.isInteger(tileA) || !Number.isInteger(tileB) || tileA < 0 || tileA > 6 || tileB < 0 || tileB > 6) break;

        // Find tile in player hand (canonical a≤b)
        const hand = dm.hands.get(id);
        const tileIdx = hand.findIndex(t =>
          (t.a === tileA && t.b === tileB) || (t.a === tileB && t.b === tileA)
        );
        if (tileIdx === -1) break;

        const end = msg.end === 'left' ? 'left' : 'right';

        // Validate against open end
        if (dm.chain.length === 0) {
          // First tile of the round — must match mustPlayTile if set
          if (dm.mustPlayTile) {
            const mt = dm.mustPlayTile;
            if (!((tileA === mt.a && tileB === mt.b) || (tileA === mt.b && tileB === mt.a))) break;
          }
        } else {
          const openEnd = end === 'left' ? dm.leftEnd : dm.rightEnd;
          if (tileA !== openEnd && tileB !== openEnd) break;
        }

        // Determine left/right values as placed in chain
        let placedLeft, placedRight;
        if (dm.chain.length === 0) {
          placedLeft = tileA; placedRight = tileB;
        } else if (end === 'right') {
          const re = dm.rightEnd;
          if (tileA === re) { placedLeft = tileA; placedRight = tileB; }
          else              { placedLeft = tileB; placedRight = tileA; }
        } else {
          const le = dm.leftEnd;
          // The connecting side faces right (joins existing chain), other side becomes new leftEnd
          if (tileA === le) { placedLeft = tileB; placedRight = tileA; }
          else              { placedLeft = tileA; placedRight = tileB; }
        }

        // Remove tile from hand
        hand.splice(tileIdx, 1);
        dm.lastPlayedBy = id;
        dm.passCount = 0;
        dm.mustPlayTile = null;

        // Update chain
        if (end === 'left') dm.chain.unshift({ left: placedLeft, right: placedRight });
        else                dm.chain.push({ left: placedLeft, right: placedRight });

        dm.leftEnd  = dm.chain[0].left;
        dm.rightEnd = dm.chain[dm.chain.length-1].right;

        const nextTurn = dominoNextTurn(dm);

        broadcastRoom(room.id, {
          type: 'domino-played',
          playerId: id, tileA, tileB,
          left: placedLeft, right: placedRight, end,
          newLeftEnd: dm.leftEnd, newRightEnd: dm.rightEnd,
          handSize: hand.length, nextTurn,
        });

        // Check if player emptied hand
        if (hand.length === 0) { dominoEndRound(room, id, 'emptied'); break; }

        // Check blocked
        if (dominoIsBlocked(dm)) dominoEndRound(room, null, 'blocked');
        break;
      }

      case 'domino-draw': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.domino?.roundActive) break;
        const dm = room.domino;
        if (dm.turnOrder[dm.turnIdx] !== id) break;
        if (dm.boneyard.length === 0) break;

        const hand = dm.hands.get(id);
        // Only allow draw if player has no playable tile
        if (dominoCanPlay(hand, dm.leftEnd, dm.rightEnd)) break;

        const tile = dm.boneyard.pop();
        hand.push(tile);

        send(room.players.get(id)?.ws, {
          type: 'domino-drawn', tileA: tile.a, tileB: tile.b,
          boneyardCount: dm.boneyard.length,
        });
        broadcastRoom(room.id, {
          type: 'domino-draw-notify', playerId: id,
          boneyardCount: dm.boneyard.length,
        }, id);
        break;
      }

      case 'domino-pass': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.domino?.roundActive) break;
        const dm = room.domino;
        if (dm.turnOrder[dm.turnIdx] !== id) break;
        // Only allow pass if boneyard empty and no playable tile
        if (dm.boneyard.length > 0) break;
        const hand = dm.hands.get(id);
        if (dominoCanPlay(hand, dm.leftEnd, dm.rightEnd)) break;

        dm.passCount++;
        const nextTurn = dominoNextTurn(dm);
        broadcastRoom(room.id, { type: 'domino-passed', playerId: id, nextTurn });

        if (dominoIsBlocked(dm)) dominoEndRound(room, null, 'blocked');
        break;
      }

      case 'domino-next-round': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.domino?.active) break;
        if (room.players.keys().next().value !== id) break;
        if (room.domino.roundActive) break;
        // Start next round with previous round's winner going first
        dominoStartRound(room, room.domino.lastRoundWinner, false);
        break;
      }

      case 'domino-rematch': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'domino') break;
        if (!room.domino) break;
        if (!room.domino.rematch) room.domino.rematch = new Set();
        room.domino.rematch.add(id);
        if (room.domino.rematch.size >= room.players.size) {
          room.domino.rematch = null;
          const order = [...room.players.keys()];
          const matchScores = {};
          for (const pid of order) matchScores[pid] = 0;
          room.domino.matchScores = matchScores;
          room.domino.turnOrder = order;
          room.domino.roundHistory = [];
          room.domino.active = true;
          room.status = 'playing';
          broadcastRoom(room.id, { type: 'domino-rematch-start' });
          broadcastLobby();
          dominoStartRound(room, null, true);
        }
        break;
      }
      // ── End Domino ──────────────────────────────────────────────────────────

      // ── Beat Rush ────────────────────────────────────────────────────────────
      case 'beat-song-ready': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'beatrush') break;
        if (room.players.keys().next().value !== id) break; // host only
        if (room.beatrush?.active) break;
        room.beatrush = {
          active: false, ready: new Set(), difficulty: 'normal', scores: {}, finals: {},
          song: { title: msg.title, artist: msg.artist || null, thumbnail: msg.thumbnail || null, bpm: msg.bpm, duration: msg.duration, sessionId: msg.sessionId, noteMaps: msg.noteMaps },
        };
        broadcastRoom(room.id, { type: 'beat-song-ready', title: msg.title, artist: msg.artist || null, thumbnail: msg.thumbnail || null, bpm: msg.bpm, duration: msg.duration, sessionId: msg.sessionId, noteMaps: msg.noteMaps });
        log('info', 'beat-song-ready', { roomId: room.id, title: msg.title });
        break;
      }

      case 'beat-set-difficulty': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'beatrush' || !room.beatrush || room.beatrush.active) break;
        if (room.players.keys().next().value !== id) break; // host only
        room.beatrush.difficulty = ['easy', 'normal', 'hard'].includes(msg.difficulty) ? msg.difficulty : 'normal';
        room.beatrush.ready.clear();
        broadcastRoom(room.id, { type: 'beat-difficulty', difficulty: room.beatrush.difficulty });
        break;
      }

      case 'beat-ready': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'beatrush' || !room.beatrush || room.beatrush.active) break;
        room.beatrush.ready.add(id);
        broadcastRoom(room.id, { type: 'beat-player-ready', id, readyCount: room.beatrush.ready.size, total: room.players.size });
        const soloStart = room.players.size === 1 && room.beatrush.ready.size === 1;
        const pvpStart = room.players.size >= 2 && room.beatrush.ready.size >= room.players.size;
        if (soloStart || pvpStart) {
          room.beatrush.active = true;
          room.status = 'playing';
          room.beatrush.scores = {};
          room.beatrush.finals = {};
          const startTimestamp = Date.now() + 3000;
          room.beatrush.startTimestamp = startTimestamp;
          broadcastLobby();
          broadcastRoom(room.id, { type: 'beat-go', startTimestamp, difficulty: room.beatrush.difficulty, solo: room.players.size === 1 });
          log('info', 'beat-go', { roomId: room.id, players: room.players.size, difficulty: room.beatrush.difficulty });
        }
        break;
      }

      case 'beat-score-update': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.beatrush?.active) break;
        const p = room.players.get(id);
        room.beatrush.scores[id] = { score: msg.score, health: msg.health, combo: msg.combo, accuracy: msg.accuracy };
        broadcastRoom(room.id, { type: 'beat-opponent-update', id, name: p?.name, score: msg.score, health: msg.health, combo: msg.combo, accuracy: msg.accuracy }, id);
        break;
      }

      case 'beat-final-score': {
        const room = rooms.get(conn.roomId);
        if (!room || !room.beatrush?.active) break;
        const p = room.players.get(id);
        room.beatrush.finals[id] = { name: p?.name || '?', score: msg.score, accuracy: msg.accuracy, maxCombo: msg.maxCombo, rank: msg.rank, breakdown: msg.breakdown || null, failed: !!msg.failed };
        if (Object.keys(room.beatrush.finals).length >= room.players.size) {
          room.beatrush.active = false;
          room.status = 'waiting';
          const finals = room.beatrush.finals;
          let winnerId = null, bestScore = -1;
          for (const [pid, f] of Object.entries(finals)) { if (f.score > bestScore) { bestScore = f.score; winnerId = pid; } }
          const solo = room.players.size === 1;
          broadcastRoom(room.id, { type: 'beat-game-over', results: finals, winnerId, solo });
          if (solo && winnerId) { /* score already posted client-side via reportScore */ }
          room.beatrush.ready.clear();
          broadcastLobby();
          log('info', 'beat-game-over', { roomId: room.id, winnerId, solo });
        }
        break;
      }

      case 'beat-play-again': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'beatrush' || !room.beatrush) break;
        room.beatrush.ready.clear();
        room.beatrush.finals = {};
        room.beatrush.scores = {};
        broadcastRoom(room.id, { type: 'beat-reset' });
        break;
      }
      // ── End Beat Rush ────────────────────────────────────────────────────────

      // ── Hangman ──────────────────────────────────────────────────────────────
      case 'hm-lobby-config': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'hangman') break;
        if (room.players.keys().next().value !== id) break;
        const difficulty = ['easy', 'medium', 'hard', 'expert'].includes(msg.difficulty) ? msg.difficulty : 'medium';
        const category = typeof msg.category === 'string' ? msg.category.slice(0, 20) : 'all';
        const mode = ['solo', 'race', 'host'].includes(msg.mode) ? msg.mode : 'solo';
        const variants = {
          hiddenCategory: !!msg.variants?.hiddenCategory, speedMode: !!msg.variants?.speedMode,
          blindMode: !!msg.variants?.blindMode, arabicMode: !!msg.variants?.arabicMode,
        };
        room.hangmanConfig = { difficulty, category, mode, variants };
        broadcastRoom(room.id, { type: 'hm-lobby-config', ...room.hangmanConfig }, id);
        break;
      }
      case 'hm-start': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'hangman') break;
        if (room.players.keys().next().value !== id) break;
        if (room.hangman?.active) break;
        const mode = ['solo', 'race', 'host'].includes(msg.mode) ? msg.mode : 'solo';
        if (mode !== 'solo' && room.players.size < 2) { send(ws, { type: 'error', msg: 'Need 2 players for this mode' }); break; }
        const difficulty = ['easy', 'medium', 'hard', 'expert'].includes(msg.difficulty) ? msg.difficulty : 'medium';
        const category = typeof msg.category === 'string' ? msg.category.slice(0, 20) : 'all';
        const variants = {
          hiddenCategory: !!msg.variants?.hiddenCategory, speedMode: !!msg.variants?.speedMode,
          blindMode: !!msg.variants?.blindMode, arabicMode: !!msg.variants?.arabicMode,
        };
        room.hangman = {
          active: true, mode, difficulty, category, variants,
          round: 0, totalRounds: mode === 'race' ? 5 : mode === 'host' ? 6 : null,
          usedWords: new Set(), roundWins: {}, scores: {}, players: {},
          roundActive: false, roundTimer: null, word: null, hostId: null, guesserId: null, taunt: null,
        };
        room.status = 'playing';
        broadcastLobby();
        log('info', 'hm-start', { by: conn.name, roomId: room.id, mode, difficulty, category });
        if (mode === 'host') hmBeginHostRound(room); else hmBeginRound(room);
        break;
      }
      case 'hm-host-word': {
        const room = rooms.get(conn.roomId);
        const g = room?.hangman;
        if (!g || !g.active || g.mode !== 'host' || g.hostId !== id || g.roundActive) break;
        const word = String(msg.word || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 20);
        if (word.length < 1) { send(ws, { type: 'error', msg: 'Word must contain only letters' }); break; }
        const { tries, breakdown } = calcHangmanTries(word, g.difficulty);
        g.word = word;
        g.hintText = null;
        g.wordCategory = 'custom';
        g.triesBudget = tries;
        g.breakdown = breakdown;
        g.startedAt = Date.now();
        g.roundActive = true;
        g.taunt = { used: 0, timer: null };
        const gp = hmNewPlayerState();
        gp.revealed = new Array(word.length).fill(false);
        gp.hintsLeft = HM_HINTS_BUDGET[g.difficulty] || 0;
        g.players[g.guesserId] = gp;
        const hostP = room.players.get(g.hostId), guesserP = room.players.get(g.guesserId);
        if (hostP) send(hostP.ws, { type: 'hm-go', mode: 'host', role: 'host', round: g.round, totalRounds: g.totalRounds, word, wordLength: word.length, difficulty: g.difficulty, triesBudget: tries, breakdown, variants: g.variants });
        if (guesserP) send(guesserP.ws, { type: 'hm-go', mode: 'host', role: 'guesser', round: g.round, totalRounds: g.totalRounds, wordLength: word.length, difficulty: g.difficulty, triesBudget: tries, breakdown, variants: g.variants, hintsLeft: gp.hintsLeft });
        break;
      }
      case 'hm-guess': {
        const room = rooms.get(conn.roomId);
        const g = room?.hangman;
        if (!g || !g.active || !g.roundActive) break;
        if (g.mode === 'host' && id !== g.guesserId) break;
        const ps = g.players[id];
        if (!ps || ps.solved || ps.wrong >= g.triesBudget) break;
        const letter = String(msg.letter || '').toUpperCase().slice(0, 1);
        if (!/^[A-Z]$/.test(letter) || ps.guessedLetters.has(letter)) break;
        ps.guessedLetters.add(letter);
        if (g.taunt?.timer) { clearTimeout(g.taunt.timer); g.taunt.timer = null; }
        const positions = [];
        for (let i = 0; i < g.word.length; i++) { if (g.word[i] === letter) { ps.revealed[i] = true; positions.push(i); } }
        const correct = positions.length > 0;
        if (!correct) ps.wrong++;
        const wordComplete = ps.revealed.every(Boolean);
        if (wordComplete) ps.solved = true;
        send(ws, {
          type: 'hm-guess-result', letter, correct, positions, wrongCount: ps.wrong,
          triesLeft: g.triesBudget - ps.wrong, wordComplete, revealedWord: wordComplete ? g.word : null,
        });
        if (g.mode === 'race') {
          broadcastRoom(room.id, { type: 'hm-opponent-update', id, blanksRemaining: hmBlanksRemaining(ps, g.word), wrongGuesses: ps.wrong, wordComplete }, id);
          if (wordComplete) { hmResolveRaceRound(room, id); break; }
          if (ps.wrong >= g.triesBudget) {
            ps.failed = true;
            const others = [...room.players.keys()].filter(pid => pid !== id);
            const allDone = others.every(pid => g.players[pid]?.solved || g.players[pid]?.wrong >= g.triesBudget);
            if (allDone) hmResolveRaceRound(room, null);
          }
        } else if (g.mode === 'host') {
          const hostP = room.players.get(g.hostId);
          if (hostP) send(hostP.ws, { type: 'hm-host-view-update', letter, correct, wrongCount: ps.wrong, wordComplete });
          if (wordComplete) { hmResolveHostRound(room, g.guesserId); }
          else if (ps.wrong >= g.triesBudget) { hmResolveHostRound(room, g.hostId); }
        } else {
          if (wordComplete || ps.wrong >= g.triesBudget) hmResolveSoloRound(room, id, wordComplete);
        }
        break;
      }
      case 'hm-hint': {
        const room = rooms.get(conn.roomId);
        const g = room?.hangman;
        if (!g || !g.active || !g.roundActive) break;
        const ps = g.players[id];
        if (!ps || ps.solved || ps.hintsLeft <= 0) break;
        const hintType = msg.hintType === 'word' ? 'word' : 'letter';
        ps.hintsLeft--; ps.hintsUsed++;
        if (hintType === 'word') {
          if (!g.hintText) { ps.hintsLeft++; ps.hintsUsed--; send(ws, { type: 'error', msg: 'No hint available for this word' }); break; }
          send(ws, { type: 'hm-hint-result', hintType: 'word', hintText: g.hintText, hintsLeft: ps.hintsLeft });
        } else {
          const hidden = [];
          for (let i = 0; i < g.word.length; i++) { if (!ps.revealed[i]) hidden.push(i); }
          if (hidden.length === 0) { ps.hintsLeft++; ps.hintsUsed--; break; }
          const counts = {};
          for (const i of hidden) counts[g.word[i]] = (counts[g.word[i]] || 0) + 1;
          const bestLetter = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
          const positions = [];
          for (let i = 0; i < g.word.length; i++) { if (g.word[i] === bestLetter) { ps.revealed[i] = true; positions.push(i); } }
          ps.guessedLetters.add(bestLetter);
          const wordComplete = ps.revealed.every(Boolean);
          if (wordComplete) ps.solved = true;
          send(ws, { type: 'hm-hint-result', hintType: 'letter', letter: bestLetter, positions, hintsLeft: ps.hintsLeft, wordComplete });
          if (wordComplete) {
            if (g.mode === 'race') hmResolveRaceRound(room, id);
            else if (g.mode === 'host') hmResolveHostRound(room, g.guesserId);
            else hmResolveSoloRound(room, id, true);
          }
        }
        break;
      }
      case 'hm-taunt': {
        const room = rooms.get(conn.roomId);
        const g = room?.hangman;
        if (!g || !g.active || g.mode !== 'host' || g.hostId !== id || !g.roundActive) break;
        if (!g.taunt || g.taunt.used >= 2) break;
        const guesserP = room.players.get(g.guesserId);
        const gp = g.players[g.guesserId];
        if (!gp || !guesserP) break;
        g.taunt.used++;
        if (msg.taunt === 'redherring') {
          const unused = g.word.split('').filter(ch => !gp.guessedLetters.has(ch));
          const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').filter(ch => !g.word.includes(ch) && !gp.guessedLetters.has(ch));
          const fakeLetter = alphabet[Math.floor(Math.random() * alphabet.length)];
          if (fakeLetter) send(guesserP.ws, { type: 'hm-taunt-applied', taunt: 'redherring', letter: fakeLetter });
        } else if (msg.taunt === 'time') {
          send(guesserP.ws, { type: 'hm-taunt-applied', taunt: 'time', durationMs: 30000 });
          g.taunt.timer = setTimeout(() => {
            const r2 = rooms.get(room.id); const g2 = r2?.hangman;
            if (!g2 || !g2.roundActive || g2.mode !== 'host') return;
            const gp2 = g2.players[g2.guesserId];
            if (!gp2 || gp2.solved) return;
            gp2.wrong++;
            const guesserWs = room.players.get(g2.guesserId)?.ws;
            if (guesserWs) send(guesserWs, { type: 'hm-guess-result', letter: null, correct: false, positions: [], wrongCount: gp2.wrong, triesLeft: g2.triesBudget - gp2.wrong, wordComplete: false, timeout: true });
            const hostWs = room.players.get(g2.hostId)?.ws;
            if (hostWs) send(hostWs, { type: 'hm-host-view-update', letter: null, correct: false, wrongCount: gp2.wrong, wordComplete: false });
            if (gp2.wrong >= g2.triesBudget) hmResolveHostRound(r2, g2.hostId);
          }, 30000);
        }
        break;
      }
      case 'hm-cancel-taunt': {
        const room = rooms.get(conn.roomId);
        const g = room?.hangman;
        if (!g || !g.active || g.mode !== 'host' || id !== g.guesserId) break;
        const gp = g.players[id];
        if (!gp || gp.hintsLeft <= 0 || !g.taunt?.timer) break;
        gp.hintsLeft--;
        clearTimeout(g.taunt.timer); g.taunt.timer = null;
        send(ws, { type: 'hm-taunt-cancelled', hintsLeft: gp.hintsLeft });
        break;
      }
      case 'hm-next': {
        const room = rooms.get(conn.roomId);
        const g = room?.hangman;
        if (!g || !g.active || g.mode !== 'solo' || g.roundActive) break;
        hmBeginRound(room);
        break;
      }
      // ── End Hangman ──────────────────────────────────────────────────────────

      // ── Wordle ───────────────────────────────────────────────────────────────
      case 'wd-lobby-config': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'wordle') break;
        if (room.players.keys().next().value !== id) break;
        const difficulty = ['easy', 'normal', 'hard', 'expert'].includes(msg.difficulty) ? msg.difficulty : 'normal';
        const mode = ['solo', 'race'].includes(msg.mode) ? msg.mode : 'solo';
        const hardMode = !!msg.hardMode;
        const totalRounds = [3, 5, 7].includes(parseInt(msg.totalRounds)) ? parseInt(msg.totalRounds) : 5;
        room.wordleConfig = { difficulty, mode, hardMode, totalRounds };
        broadcastRoom(room.id, { type: 'wd-lobby-config', ...room.wordleConfig }, id);
        break;
      }
      case 'wd-start': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'wordle') break;
        if (room.players.keys().next().value !== id) break;
        if (room.wordle?.active) break;
        const mode = ['solo', 'race'].includes(msg.mode) ? msg.mode : 'solo';
        if (mode === 'race' && room.players.size < 2) { send(ws, { type: 'error', msg: 'Need 2 players for PvP Race' }); break; }
        const isDaily = !!msg.isDaily && mode === 'solo';
        const difficulty = isDaily ? 'normal' : (['easy', 'normal', 'hard', 'expert'].includes(msg.difficulty) ? msg.difficulty : 'normal');
        const hardMode = !!msg.hardMode;
        const totalRounds = mode === 'race' ? ([3, 5, 7].includes(parseInt(msg.totalRounds)) ? parseInt(msg.totalRounds) : 5) : null;
        const seenWords = new Set(Array.isArray(msg.seenWords) ? msg.seenWords.slice(0, 200).map(w => String(w).toLowerCase()) : []);
        room.wordle = {
          active: true, mode, difficulty, hardMode, isDaily, totalRounds,
          round: 0, roundWins: {}, usedWords: new Set(), players: {},
          roundActive: false, roundTimer: null, word: null, seenWords, startedAt: 0,
        };
        room.status = 'playing';
        broadcastLobby();
        log('info', 'wd-start', { by: conn.name, roomId: room.id, mode, difficulty, isDaily });
        wdBeginRound(room);
        break;
      }
      case 'wd-guess': {
        const room = rooms.get(conn.roomId);
        const g = room?.wordle;
        if (!g || !g.active || !g.roundActive) break;
        const ps = g.players[id];
        const maxGuesses = g.mode === 'race' ? Infinity : 6;
        if (!ps || ps.solved || ps.guessCount >= maxGuesses) break;
        const guess = String(msg.guess || '').toLowerCase();
        if (!/^[a-z]{5}$/.test(guess)) { send(ws, { type: 'error', msg: 'Must be 5 letters' }); break; }
        if (g.hardMode) {
          const violation = wdCheckHardMode(ps.feedbacks, guess);
          if (violation) { send(ws, { type: 'error', msg: violation, hardModeViolation: true }); break; }
        }
        const feedback = wdFeedback(g.word, guess);
        ps.guesses.push(guess);
        ps.feedbacks.push(feedback);
        ps.guessCount++;
        const solved = guess === g.word;
        if (solved) { ps.solved = true; ps.solveTime = Date.now() - g.startedAt; }
        send(ws, { type: 'wd-guess-result', guess, feedback, guessNumber: ps.guessCount, solved, gameOver: solved || ps.guessCount >= maxGuesses });
        if (g.mode === 'race') {
          const greenPositions = feedback.map(f => f.state === 'correct');
          broadcastRoom(room.id, { type: 'wd-opponent-update', guessNumber: ps.guessCount, greenPositions, solved, failed: false }, id);
          wdMaybeEndRound(room);
        } else {
          if (solved || ps.guessCount >= maxGuesses) wdResolveSoloRound(room, id, solved);
        }
        break;
      }
      case 'wd-next': {
        const room = rooms.get(conn.roomId);
        const g = room?.wordle;
        if (!g || !g.active || g.mode !== 'solo' || g.roundActive || g.isDaily) break;
        wdBeginRound(room);
        break;
      }
      // ── End Wordle ───────────────────────────────────────────────────────────

      // ── Chess Stratego ───────────────────────────────────────────────────────
      case 'cs-config': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'chessstratego') break;
        if (room.players.keys().next().value !== id || room.cs?.active) break;
        room.csConfig = csSanitizeConfig(msg.config);
        broadcastRoom(room.id, { type: 'cs-lobby-config', config: room.csConfig });
        break;
      }
      case 'cs-start': {
        const room = rooms.get(conn.roomId);
        if (!room || room.type !== 'chessstratego') break;
        if (room.players.keys().next().value !== id || room.cs?.active) break;
        if (room.players.size !== 2) { csErr(ws, 'Need 2 players to start'); break; }
        if (!room.csConfig) room.csConfig = csDefaultConfig();
        csStartSetup(room, false);
        break;
      }
      case 'cs-placement-submit': {
        const room = rooms.get(conn.roomId);
        const cs = room?.cs;
        if (!cs || !cs.active || cs.phase !== 'setup' || cs.paused) break;
        const seat = csSeatOf(cs, id);
        if (seat < 0 || cs.ready[seat]) break;
        const list = Array.isArray(msg.placements) ? msg.placements : [];
        if (list.length > 16) { csErr(ws, 'Invalid layout'); break; }
        const grid = new Array(64).fill(null), have = { K: 0, Q: 0, R: 0, B: 0, N: 0, P: 0 };
        let ok = true;
        for (const e of list) {
          const sq = Number(e?.sq), t = e?.t;
          if (!Number.isInteger(sq) || sq < 0 || sq > 63 || !csHome(seat, sq) || !csIsType(t) || grid[sq] || ++have[t] > CS_COUNTS[t]) { ok = false; break; }
          grid[sq] = t;
        }
        if (!ok) { csErr(ws, 'Invalid layout'); break; }
        if (msg.confirm && list.length !== 16) { csErr(ws, 'Place all 16 pieces first'); break; }
        cs.placements[seat] = grid;
        if (msg.confirm) {
          cs.ready[seat] = true;
          broadcastRoom(room.id, { type: 'cs-setup-ready', ready: cs.ready.slice() });
          if (cs.ready[0] && cs.ready[1]) csBeginPlay(room);
        }
        break;
      }
      case 'cs-move-submit': {
        const room = rooms.get(conn.roomId);
        if (!room?.cs?.active) break;
        const seat = csSeatOf(room.cs, id);
        if (seat >= 0) csMove(room, seat, msg, ws);
        break;
      }
      case 'cs-bluff-call': {
        const room = rooms.get(conn.roomId);
        if (!room?.cs?.active) break;
        const seat = csSeatOf(room.cs, id);
        if (seat < 0) break;
        if (!room.cs.pending || room.cs.pending.mover === seat) { csErr(ws, 'Too late: there is no move to call'); break; }
        csCall(room, seat);
        break;
      }
      case 'cs-blind-pick': {
        const room = rooms.get(conn.roomId);
        const cs = room?.cs;
        if (!cs?.active || cs.paused || !cs.blindPick) break;
        const seat = csSeatOf(cs, id);
        if (seat < 0 || cs.blindPick.picker !== seat) break;
        const sq = Number(msg.square);
        if (!csPickable(cs, seat).includes(sq)) { csErr(ws, 'Pick one of the glowing enemy tokens'); break; }
        csDoPick(room, sq, false);
        break;
      }
      case 'cs-accept-capture': {
        const room = rooms.get(conn.roomId);
        const cs = room?.cs;
        if (!cs?.active || !cs.pending?.kingCapture) break;
        if (csSeatOf(cs, id) !== cs.turn) break;
        csGameOver(room, cs.pending.mover, 'king_captured');
        break;
      }
      case 'cs-draw-offer': {
        const room = rooms.get(conn.roomId);
        const cs = room?.cs;
        if (!cs?.active || cs.phase !== 'play' || cs.paused || cs.drawOffer !== null) break;
        const seat = csSeatOf(cs, id);
        if (seat < 0) break;
        cs.drawOffer = seat;
        csEmit(room, 'cs-draw-offer', { from: seat });
        break;
      }
      case 'cs-draw-accept':
      case 'cs-draw-decline': {
        const room = rooms.get(conn.roomId);
        const cs = room?.cs;
        if (!cs?.active || cs.drawOffer === null) break;
        const seat = csSeatOf(cs, id);
        if (seat < 0 || cs.drawOffer !== 1 - seat) break;
        if (msg.type === 'cs-draw-accept') {
          broadcastRoom(room.id, { type: 'cs-draw-accepted' });
          csGameOver(room, null, 'agreement');
        } else {
          cs.drawOffer = null;
          csEmit(room, 'cs-draw-declined', { by: seat });
        }
        break;
      }
      case 'cs-resign': {
        const room = rooms.get(conn.roomId);
        const cs = room?.cs;
        if (!cs?.active) break;
        const seat = csSeatOf(cs, id);
        if (seat >= 0) csGameOver(room, 1 - seat, 'resign');
        break;
      }
      case 'cs-rematch-request': {
        const room = rooms.get(conn.roomId);
        const cs = room?.cs;
        if (!cs || cs.active || cs.phase !== 'over') break;
        const seat = csSeatOf(cs, id);
        if (seat < 0 || !cs.seats.every(s => room.players.has(s.id))) break;
        cs.rematch.add(seat);
        if (cs.rematch.size === 2) {
          broadcastRoom(room.id, { type: 'cs-rematch-accepted' });
          csStartSetup(room, true);
        } else {
          broadcastRoom(room.id, { type: 'cs-rematch-request', from: seat }, id);
        }
        break;
      }
      case 'cs-lens-toggle': {
        const room = rooms.get(conn.roomId);
        const cs = room?.cs;
        if (!cs || !conn.uid || !CS_LENS_UIDS.has(conn.uid)) break;
        const seat = csSeatOf(cs, id);
        if (seat < 0) break;
        if (!room.csLens) room.csLens = new Set();
        if (msg.on) room.csLens.add(conn.uid); else room.csLens.delete(conn.uid);
        send(ws, { type: 'cs-lens-state', on: !!msg.on });
        if (msg.on) csSendLens(room, seat, ws);
        break;
      }
      // ── End Chess Stratego ───────────────────────────────────────────────────

      case 'game-over': {
        const room = rooms.get(conn.roomId);
        if (!room) break;
        broadcastRoom(room.id, { type: 'player-gameover', id, name: conn.name }, id);
        const elapsedGame = room.battle?.startedAt ? Math.floor((Date.now() - room.battle.startedAt) / 1000) : null;
        log('info', 'game-over', { id, name: conn.name, ip: conn.ip, roomId: room.id, elapsedSec: elapsedGame });
        if (room.battle && room.battle.started) {
          room.battle.eliminated.add(id);
          checkBattleEnd(room);
        }
        break;
      }
    }
  });

  ws.on('close', () => {
    const sessionSec = Math.floor((Date.now() - conn.connectedAt) / 1000);
    log('info', 'disconnect', { id, name: conn.name || '(unnamed)', ip: conn.ip, sessionSec });
    removeFromRoom(conn);
    conns.delete(id);
    broadcastLobby();
  });
});

// ── Snakes & Ladders helpers ─────────────────────────────────────
const SL_SNAKES       = { 17:7, 54:34, 62:19, 64:60, 87:24, 93:73, 95:75, 99:78 };
const SL_LADDERS      = { 4:14, 9:31, 20:38, 28:84, 40:59, 51:67, 63:81, 71:91 };
const SL_TWIST_NAMES  = ['swap','shield','bomb','doubleroll','chaos','freemove'];

function startSnakesLadders(room, twistWeights = {}) {
  const playerOrder = [...room.players.keys()];
  const positions = {}, shields = {};
  for (const pid of playerOrder) { positions[pid] = 0; shields[pid] = 0; }
  room.sl = { active: true, positions, playerOrder, turnIdx: 0, shields, pendingTwist: null, pendingTimer: null, twistWeights };
  room.status = 'playing';
  broadcastLobby();
  const playersInfo = playerOrder.map((pid, i) => ({ id: pid, name: room.players.get(pid).name, colorIdx: i }));
  for (const [pid, p] of room.players) {
    send(p.ws, { type: 'sl-start', yourId: pid, players: playersInfo, positions: { ...positions }, shields: { ...shields }, turnId: playerOrder[0], twistWeights });
  }
  log('info', 'sl-start', { roomId: room.id, players: playerOrder.length });
}

// ── E-Game helpers ──────────────────────────────────────────────
function buildEGameHand(side) {
  // Emperor side: 1 emperor + 4 citizens. Slave side: 1 slave + 4 citizens.
  const special = side === 'emperor' ? 'emperor' : 'slave';
  return [special, 'citizen', 'citizen', 'citizen', 'citizen'];
}

function startEGame(room) {
  const playerIds = [...room.players.keys()];
  const shuffle = Math.random() < 0.5;
  const sides = new Map();
  sides.set(playerIds[0], shuffle ? 'emperor' : 'slave');
  sides.set(playerIds[1], shuffle ? 'slave' : 'emperor');

  const hands = new Map();
  for (const pid of playerIds) {
    hands.set(pid, buildEGameHand(sides.get(pid)));
  }

  room.eg = {
    players: playerIds,
    sides,
    hands,
    picks: new Map(),
    round: 1,
    turn: 1,
    scores: new Map(playerIds.map(pid => [pid, 0])),
    cardsPlayed: new Map(playerIds.map(pid => [pid, 0])),
    active: true,
  };
  room.status = 'playing';
  broadcastLobby();

  for (const [pid, p] of room.players) {
    const oppId = playerIds.find(x => x !== pid);
    send(p.ws, {
      type: 'eg-start',
      side: sides.get(pid),
      hand: hands.get(pid),
      round: 1,
      turn: 1,
      scores: { you: 0, opp: 0 },
      oppName: room.players.get(oppId)?.name || 'Opponent',
    });
  }
  log('info', 'eg-start', { roomId: room.id, players: playerIds.length });
}

function resolveEGameTurn(room) {
  const eg = room.eg;
  const [p1, p2] = eg.players;
  const c1 = eg.picks.get(p1);
  const c2 = eg.picks.get(p2);

  // Win/lose triangle
  function getResult(a, b) {
    if (a === b) return 'draw';
    if (a === 'emperor' && b === 'citizen') return 'win';
    if (a === 'citizen'  && b === 'slave')   return 'win';
    if (a === 'slave'    && b === 'emperor') return 'win';
    return 'lose';
  }

  // Points depend on WHICH cards clashed, not just who won
  function getMatchupPoints(winner, loser) {
    if (winner === 'slave'   && loser === 'emperor') return 4; // slave beats king
    if (winner === 'emperor' && loser === 'citizen') return 2; // king beats citizen
    if (winner === 'citizen' && loser === 'slave')   return 1; // citizen beats slave
    return 0;
  }

  const r1 = getResult(c1, c2);
  const r2 = getResult(c2, c1);
  const pts1 = r1 === 'win' ? getMatchupPoints(c1, c2) : 0;
  const pts2 = r2 === 'win' ? getMatchupPoints(c2, c1) : 0;

  eg.scores.set(p1, eg.scores.get(p1) + pts1);
  eg.scores.set(p2, eg.scores.get(p2) + pts2);

  // Track cards played this round (both play simultaneously so counts stay equal)
  eg.cardsPlayed.set(p1, (eg.cardsPlayed.get(p1) || 0) + 1);
  eg.cardsPlayed.set(p2, (eg.cardsPlayed.get(p2) || 0) + 1);
  const played = eg.cardsPlayed.get(p1);
  eg.turn++;

  // Round ends only after ALL 5 cards have been played (last pair always gets matched)
  const isRoundOver = played >= 5;
  // Game = 2 rounds total (each player plays both sides once)
  const isGameOver  = isRoundOver && eg.round >= 2;

  // Send eg-reveal to both players
  for (const pid of eg.players) {
    const oppId    = eg.players.find(x => x !== pid);
    const yourCard = eg.picks.get(pid);
    const oppCard  = eg.picks.get(oppId);
    const result   = pid === p1 ? r1 : r2;
    const pts      = pid === p1 ? pts1 : pts2;
    const pConn    = room.players.get(pid);
    if (pConn) {
      send(pConn.ws, {
        type: 'eg-reveal',
        yourCard, oppCard, result,
        points: pts,
        scores: { you: eg.scores.get(pid), opp: eg.scores.get(oppId) },
        round: eg.round,
        turn: played,
        roundOver: isRoundOver,
        gameOver: isGameOver,
      });
    }
  }

  log('info', 'eg-reveal', { roomId: room.id, round: eg.round, turn: played, c1, c2, r1, r2 });
  eg.picks.clear();

  if (isGameOver) {
    eg.active = false;
    room.status = 'waiting';
    broadcastLobby();
    // Delay so clients can animate the round-end overlay before showing final result
    setTimeout(() => {
      for (const pid of eg.players) {
        const oppId    = eg.players.find(x => x !== pid);
        const myScore  = eg.scores.get(pid);
        const oppScore = eg.scores.get(oppId);
        const winner   = myScore > oppScore ? 'you' : myScore < oppScore ? 'opp' : 'tie';
        const pConn    = room.players.get(pid);
        if (pConn) send(pConn.ws, { type: 'eg-end', scores: { you: myScore, opp: oppScore }, winner });
      }
      log('info', 'eg-end', { roomId: room.id, s1: eg.scores.get(p1), s2: eg.scores.get(p2) });
    }, 4000);
  } else if (isRoundOver) {
    eg.round++;
    // Delay so clients can animate the round-end overlay before side swap
    setTimeout(() => {
      for (const pid of eg.players) {
        eg.sides.set(pid, eg.sides.get(pid) === 'emperor' ? 'slave' : 'emperor');
        eg.hands.set(pid, buildEGameHand(eg.sides.get(pid)));
        eg.cardsPlayed.set(pid, 0);
      }
      eg.turn = 1;
      for (const pid of eg.players) {
        const pConn = room.players.get(pid);
        if (pConn) {
          send(pConn.ws, {
            type: 'eg-round-swap',
            side: eg.sides.get(pid),
            hand: eg.hands.get(pid),
            round: eg.round,
            turn: 1,
          });
        }
      }
      log('info', 'eg-swap', { roomId: room.id, round: eg.round });
    }, 4000);
  }
}

// ── Bluff Rummy helpers ─────────────────────────────────────────
// Remove all 4-of-a-kind sets from a player's hand in-place; broadcast each removal
function autoDiscardFours(room, pid, br) {
  const hand = br.hands.get(pid);
  if (!hand) return;
  let changed = true;
  while (changed) {
    changed = false;
    const counts = {};
    for (const c of hand) counts[c.num] = (counts[c.num] || 0) + 1;
    for (const [numStr, cnt] of Object.entries(counts)) {
      if (cnt >= 4) {
        const num = parseInt(numStr);
        let removed = 0;
        for (let i = hand.length - 1; i >= 0 && removed < 4; i--) {
          if (hand[i].num === num) { hand.splice(i, 1); removed++; }
        }
        if (!br.discards) br.discards = [];
        br.discards.push({ playerName: room.players.get(pid)?.name || 'Player', num });
        broadcastRoom(room.id, { type: 'br-auto-discard', playerId: pid, num });
        log('info', 'br-auto-discard', { roomId: room.id, playerId: pid, num });
        changed = true;
        break;
      }
    }
  }
}

function startBluffRummy(room) {
  // Build deck: 1-13, 4 suits
  const SUITS = ['♠', '♥', '♦', '♣'];
  const deck = [];
  for (let num = 1; num <= 13; num++) {
    for (const suit of SUITS) deck.push({ num, suit });
  }
  // Shuffle (Fisher-Yates)
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  // Distribute cards
  const playerIds = [...room.players.keys()];
  const hands = new Map();
  for (const pid of playerIds) hands.set(pid, []);
  let idx = 0;
  for (const card of deck) {
    hands.get(playerIds[idx % playerIds.length]).push(card);
    idx++;
  }
  // Auto-discard any set of 4 same-number cards
  const initialDiscards = [];
  for (const pid of playerIds) {
    const counts = {};
    for (const c of hands.get(pid)) counts[c.num] = (counts[c.num] || 0) + 1;
    for (const [numStr, cnt] of Object.entries(counts)) {
      if (cnt === 4) {
        const num = parseInt(numStr);
        hands.set(pid, hands.get(pid).filter(c => c.num !== num));
        initialDiscards.push({ playerName: room.players.get(pid)?.name || 'Player', num });
        broadcastRoom(room.id, { type: 'br-auto-discard', playerId: pid, num });
        log('info', 'br-auto-discard', { roomId: room.id, playerId: pid, num });
      }
    }
  }
  // Random starting player
  const startIdx = Math.floor(Math.random() * playerIds.length);
  // Create turn order (only players with cards)
  const turnOrder = [...playerIds];
  const finishOrder = [];

  room.br = {
    hands,
    turnOrder,
    turnIdx: startIdx,
    meldCards: [],
    meldNum: null,
    lastPlayerId: null,
    lastPlayerCards: null,
    lastAnnouncedNum: null,
    finishOrder,
    discards: initialDiscards,
    active: true,
    paused: false,
    disconnects: new Map(),
    pauseVotes: null,
    voteTimer: null,
  };
  room.status = 'playing';
  broadcastLobby();

  // Send initial hands
  for (const [pid, p] of room.players) {
    send(p.ws, { type: 'br-dealt', hand: hands.get(pid), discards: initialDiscards });
  }

  // Send full state to everyone
  sendBrFullState(room);
  sendBrTurn(room);
  log('info', 'br-start', { roomId: room.id, players: playerIds.length });
}

function sendBrFullState(room) {
  const br = room.br;
  for (const [pid, p] of room.players) {
    const playersList = [];
    for (const [otherId,] of room.players) {
      const hand = br.hands.get(otherId);
      const rank = br.finishOrder.indexOf(otherId);
      playersList.push({
        id: otherId,
        name: room.players.get(otherId)?.name || 'Player',
        cardCount: hand ? hand.length : 0,
        eliminated: rank >= 0,
        rank: rank >= 0 ? rank + 1 : null,
      });
    }
    const currentTurnId = br.turnOrder[br.turnIdx];
    send(p.ws, {
      type: 'br-state',
      yourId: pid,
      hand: br.hands.get(pid) || [],
      active: br.active,
      currentTurn: currentTurnId,
      canChallenge: !!(br.lastPlayerId) && br.lastPlayerId !== pid,
      meldNum: br.meldNum,
      meldSize: br.meldCards.length,
      players: playersList,
      discards: br.discards || [],
      rankings: br.active ? [] : br.finishOrder.map((fid, i) => ({
        id: fid, name: room.players.get(fid)?.name || 'Player', rank: i + 1,
      })),
    });
  }
}

function sendBrTurn(room) {
  const br = room.br;
  if (!br || !br.active || br.turnOrder.length === 0 || br.paused) return;
  const currentTurnId = br.turnOrder[br.turnIdx];
  for (const [pid, p] of room.players) {
    send(p.ws, {
      type: 'br-turn',
      currentTurn: currentTurnId,
      canChallenge: br.lastPlayerId != null && br.lastPlayerId !== pid,
      meldNum: br.meldNum,
    });
  }
}

function advanceBrTurn(room) {
  const br = room.br;
  br.turnIdx = (br.turnIdx + 1) % br.turnOrder.length;
  // Skip players with 0 cards (awaiting challenge window to close)
  let safety = br.turnOrder.length;
  while (safety-- > 0) {
    const pid = br.turnOrder[br.turnIdx];
    const hand = br.hands.get(pid);
    if (hand && hand.length === 0 && pid !== br.lastPlayerId) {
      br.turnIdx = (br.turnIdx + 1) % br.turnOrder.length;
    } else {
      break;
    }
  }
}

function brCheckEliminations(room) {
  const br = room.br;
  // Check for any player with 0 cards still in turnOrder
  for (const pid of [...br.turnOrder]) {
    const hand = br.hands.get(pid);
    if (hand && hand.length === 0 && !br.finishOrder.includes(pid)) {
      br.finishOrder.push(pid);
      const rank = br.finishOrder.length;
      broadcastRoom(room.id, { type: 'br-eliminate', playerId: pid, rank });
      br.turnOrder = br.turnOrder.filter(p => p !== pid);
      if (br.turnIdx >= br.turnOrder.length) br.turnIdx = 0;
    }
  }
}

function broadcastBrPlayerUpdate(room) {
  const br = room.br;
  const playersList = [];
  for (const [pid,] of room.players) {
    const hand = br.hands.get(pid);
    const rank = br.finishOrder.indexOf(pid);
    playersList.push({
      id: pid,
      name: room.players.get(pid)?.name || 'Player',
      cardCount: hand ? hand.length : 0,
      eliminated: rank >= 0,
      rank: rank >= 0 ? rank + 1 : null,
    });
  }
  broadcastRoom(room.id, { type: 'br-player-update', players: playersList });
}

// ── Rami Tunisien helpers ────────────────────────────────────────
const RAMI_SUITS = ['♠','♥','♦','♣'];
const RAMI_AI_NAMES = ['Aziz','Fatma','Youssef'];
let ramiAiSeq = 0;

function ramiCardPts(c) {
  if (c.isJoker) return 0;
  if (c.num === 1 || c.num >= 11) return 10;
  return c.num;
}
function ramiHandPts(h) { return h.reduce((s,c) => s + ramiCardPts(c), 0); }
function ramiRankLabel(n) { return n === 1 ? 'A' : n === 11 ? 'J' : n === 12 ? 'Q' : n === 13 ? 'K' : String(n); }

function validateRamiMeld(cards) {
  if (cards.length < 3) return {valid:false, reason:'Need at least 3 cards'};
  const reals = cards.filter(c => !c.isJoker);
  const jokerCount = cards.length - reals.length;

  // ── SET: 3-4 cards same rank, different suits ──
  if (cards.length <= 4) {
    const rankSet = new Set(reals.map(c => c.num));
    const suits = reals.map(c => c.suit);
    const suitSet = new Set(suits);
    if (rankSet.size <= 1 && suitSet.size === suits.length) {
      const rank = reals.length > 0 ? reals[0].num : 1;
      const ptVal = (rank === 1 || rank >= 11) ? 10 : rank;
      const pts = cards.length * ptVal;
      const usedSuits = new Set(suits);
      const availSuits = RAMI_SUITS.filter(s => !usedSuits.has(s));
      let ji = 0;
      cards.forEach(c => { if (c.isJoker) { c.substituteNum = rank; c.substituteSuit = availSuits[ji++] || '♠'; }});
      return {valid:true, type:'set', pts};
    }
    if (rankSet.size === 1 && suitSet.size < suits.length)
      return {valid:false, reason:'Sets need different suits for each card'};
  }

  // ── RUN: 3+ consecutive same suit ──
  const suitSetAll = new Set(reals.map(c => c.suit));
  if (suitSetAll.size <= 1) {
    const suit = suitSetAll.size === 1 ? [...suitSetAll][0] : '♠';
    const tryStart = (start) => {
      const needed = [];
      for (let i = 0; i < cards.length; i++) needed.push(start + i);
      if (needed[needed.length-1] > 14) return null;
      const usedReal = new Set();
      let jUsed = 0;
      for (const n of needed) {
        let found = false;
        for (let ri = 0; ri < reals.length; ri++) {
          if (usedReal.has(ri)) continue;
          if (reals[ri].num === n || (reals[ri].num === 1 && n === 14)) { usedReal.add(ri); found = true; break; }
        }
        if (!found) jUsed++;
      }
      if (jUsed !== jokerCount) return null;
      let pts = 0;
      const jokers = cards.filter(c => c.isJoker);
      let ji = 0;
      const usedReal2 = new Set();
      for (const n of needed) {
        const actualNum = n > 13 ? 1 : n;
        let found = false;
        for (let ri = 0; ri < reals.length; ri++) {
          if (usedReal2.has(ri)) continue;
          if (reals[ri].num === n || (reals[ri].num === 1 && n === 14)) {
            usedReal2.add(ri); pts += ramiCardPts(reals[ri]); found = true; break;
          }
        }
        if (!found && ji < jokers.length) {
          jokers[ji].substituteNum = actualNum;
          jokers[ji].substituteSuit = suit;
          pts += (actualNum === 1 || actualNum >= 11) ? 10 : actualNum;
          ji++;
        }
      }
      return pts;
    };
    for (let s = 1; s <= 14; s++) {
      const pts = tryStart(s);
      if (pts !== null) return {valid:true, type:'run', pts};
    }
    return {valid:false, reason:'Cards are not consecutive (for a run they must follow in order, same suit)'};
  }

  // Mixed ranks and suits
  const rankSet2 = new Set(reals.map(c => c.num));
  if (rankSet2.size === 1) return {valid:false, reason:'Cards must have different suits in a set'};
  return {valid:false, reason:'Cards must be same rank (set) or consecutive same suit (run)'};
}

function ramiAddCardToMeld(meld, card) {
  const test1 = [...meld, card];
  if (validateRamiMeld(test1).valid) return test1;
  const test2 = [card, ...meld];
  if (validateRamiMeld(test2).valid) return test2;
  return null;
}

function buildRamiDeck() {
  let cid = 0;
  const d = [];
  for (let copy = 0; copy < 2; copy++) {
    for (let num = 1; num <= 13; num++) {
      for (const suit of RAMI_SUITS) d.push({num, suit, isJoker:false, cid:++cid});
    }
  }
  d.push({num:0, suit:'🃏', isJoker:true, jokerColor:'black', cid:++cid});
  d.push({num:0, suit:'🃏', isJoker:true, jokerColor:'red',   cid:++cid});
  return d;
}

function ramiShuffle(arr) {
  for (let i = arr.length-1; i > 0; i--) {
    const j = Math.floor(Math.random()*(i+1)); [arr[i],arr[j]] = [arr[j],arr[i]];
  }
}

function startRamiRound(room) {
  const r = room.rami;
  r.roundNum++;
  const deck = buildRamiDeck();
  ramiShuffle(deck);
  r.deck = deck;
  r.discardPile = [];
  r.melds = [];
  r.meldCounter = 0;
  r.turnPendingMelds = [];
  r.turnOpenPts = 0;

  r.hasOpened = new Map();
  for (const pid of r.turnOrder) { r.hasOpened.set(pid, false); r.hands.set(pid, []); }

  // Deal 14 cards each
  for (let i = 0; i < 14; i++) {
    for (const pid of r.turnOrder) r.hands.get(pid).push(r.deck.pop());
  }
  // Flip initial discard
  r.discardPile.push(r.deck.pop());
  r.roundActive = true;
  r.turnIdx = 0;
  r.drawnThisTurn = false;

  sendRamiStateAll(room);
  sendRamiTurn(room);
  broadcastRoom(room.id, {type:'rami-log', text:'Round '+r.roundNum+' begins!', cls:'info'});
}

function sendRamiStateAll(room) {
  const r = room.rami;
  // Send each player their private state (own hand)
  for (const [pid, p] of room.players) {
    const myHand = r.hands.get(pid) || [];
    send(p.ws, {
      type: 'rami-state',
      hand: myHand,
      melds: r.melds,
      discardTop: r.discardPile.length > 0 ? r.discardPile[r.discardPile.length-1] : null,
      discardCount: r.discardPile.length,
      deckCount: r.deck.length,
      roundNum: r.roundNum,
      loseThreshold: r.loseThreshold,
      players: r.turnOrder.map(id => ({
        id,
        name: r.aiNames.has(id) ? r.aiNames.get(id) : room.players.get(id)?.name || 'Player',
        isAI: r.aiIds.has(id),
        cardCount: r.hands.get(id)?.length ?? 0,
        score: r.scores.get(id) || 0,
        hasOpened: r.hasOpened.get(id) || false,
      })),
      turnId: r.turnOrder[r.turnIdx],
      hasOpened: r.hasOpened.get(pid) || false,
      turnOpenPts: r.turnOrder[r.turnIdx] === pid ? r.turnOpenPts : 0,
      myId: pid,
      active: r.roundActive,
      drawnThisTurn: r.turnOrder[r.turnIdx] === pid ? r.drawnThisTurn : false,
    });
  }
}

function sendRamiTurn(room) {
  const r = room.rami;
  const currentId = r.turnOrder[r.turnIdx];
  broadcastRoom(room.id, {
    type: 'rami-turn',
    turnId: currentId,
    isAI: r.aiIds.has(currentId),
    playerName: r.aiNames.has(currentId) ? r.aiNames.get(currentId) : room.players.get(currentId)?.name || 'Player',
  });
}

function ramiReshuffleDeck(r) {
  if (r.discardPile.length <= 1) return;
  const top = r.discardPile.pop();
  r.deck = [...r.discardPile];
  r.discardPile = [top];
  ramiShuffle(r.deck);
}

function ramiAdvanceTurn(room) {
  const r = room.rami;
  r.turnIdx = (r.turnIdx + 1) % r.turnOrder.length;
  r.drawnThisTurn = false;
  r.turnPendingMelds = [];
  r.turnOpenPts = 0;
  sendRamiTurn(room);
  sendRamiStateAll(room);
  // If next is AI, run after short delay
  const nextId = r.turnOrder[r.turnIdx];
  if (r.aiIds.has(nextId)) {
    setTimeout(() => runRamiAI(room, nextId), 900);
  }
}

function ramiEndRound(room, winnerId) {
  const r = room.rami;
  r.roundActive = false;
  const winnerName = r.aiNames.has(winnerId) ? r.aiNames.get(winnerId) : room.players.get(winnerId)?.name || 'Player';

  const results = r.turnOrder.map(pid => {
    const pts = pid === winnerId ? 0 : ramiHandPts(r.hands.get(pid) || []);
    r.scores.set(pid, (r.scores.get(pid) || 0) + pts);
    return {
      id: pid,
      name: r.aiNames.has(pid) ? r.aiNames.get(pid) : room.players.get(pid)?.name || 'Player',
      penalty: pts,
      total: r.scores.get(pid),
      isWinner: pid === winnerId,
    };
  });

  broadcastRoom(room.id, {type:'rami-round-over', winnerName, results});
  broadcastRoom(room.id, {type:'rami-log', text:winnerName+' wins Round '+r.roundNum+'!', cls:'win'});

  // Report score for human winner
  if (!r.aiIds.has(winnerId) && room.players.has(winnerId)) {
    // Score reported by client via /api/score
  }

  // Check game over
  const maxScore = Math.max(...r.turnOrder.map(pid => r.scores.get(pid) || 0));
  if (maxScore >= r.loseThreshold) {
    endRamiGame(room);
  }
}

function endRamiGame(room) {
  const r = room.rami;
  r.active = false;
  room.status = 'waiting';
  const sorted = [...r.turnOrder]
    .map(pid => ({
      id: pid,
      name: r.aiNames.has(pid) ? r.aiNames.get(pid) : room.players.get(pid)?.name || 'Player',
      score: r.scores.get(pid) || 0,
    }))
    .sort((a,b) => a.score - b.score);
  broadcastRoom(room.id, {type:'rami-game-over', rankings: sorted});
  broadcastLobby();
  log('info', 'rami-gameover', {roomId:room.id, winner:sorted[0]?.name});
}

// ── Rami AI ───────────────────────────────────────────────────
function ramiAiCanUseDiscard(hand, card) {
  for (let i = 0; i < hand.length; i++) {
    for (let j = i+1; j < hand.length; j++) {
      if (validateRamiMeld([hand[i], hand[j], {...card}]).valid) return true;
    }
  }
  return false;
}

function ramiCombinations(n, k) {
  if (k > n) return [];
  const result = [];
  const combo = [];
  function gen(start) {
    if (combo.length === k) { result.push([...combo]); return; }
    if (start >= n) return;
    if (result.length > 8000) return;
    combo.push(start);
    gen(start+1);
    combo.pop();
    gen(start+1);
  }
  gen(0);
  return result;
}

function ramiFindAllMelds(h) {
  const used = new Set();
  const result = [];
  for (let size = Math.min(h.length, 13); size >= 3; size--) {
    const combos = ramiCombinations(h.length, size);
    for (const indices of combos) {
      if (indices.some(i => used.has(i))) continue;
      const cards = indices.map(i => ({...h[i]}));
      const v = validateRamiMeld(cards);
      if (v.valid) { result.push({indices, type:v.type, pts:v.pts}); for (const i of indices) used.add(i); }
    }
  }
  return result;
}

function ramiFindBestMeld(h) {
  let best = null;
  for (let size = Math.min(h.length, 13); size >= 3; size--) {
    const combos = ramiCombinations(h.length, size);
    for (const indices of combos) {
      const cards = indices.map(i => ({...h[i]}));
      const v = validateRamiMeld(cards);
      if (v.valid && (!best || v.pts > best.pts)) best = {indices, type:v.type, pts:v.pts};
    }
    if (best) break;
  }
  return best;
}

function ramiBestDiscard(h) {
  let bestIdx = 0, bestScore = Infinity;
  for (let i = 0; i < h.length; i++) {
    const c = h[i];
    if (c.isJoker) continue;
    let score = 0;
    for (let j = 0; j < h.length; j++) {
      if (j === i) continue;
      if (!h[j].isJoker && h[j].num === c.num) score += 3;
      if (!h[j].isJoker && h[j].suit === c.suit && Math.abs(h[j].num - c.num) <= 2) score += 2;
    }
    score -= ramiCardPts(c) * 0.5;
    if (score < bestScore) { bestScore = score; bestIdx = i; }
  }
  return bestIdx;
}

function runRamiAI(room, aiId) {
  const r = room.rami;
  if (!r || !r.roundActive || r.turnOrder[r.turnIdx] !== aiId) return;
  const h = r.hands.get(aiId);

  // 1. Draw
  let drewDiscard = false;
  if (r.discardPile.length > 0 && ramiAiCanUseDiscard(h, r.discardPile[r.discardPile.length-1])) {
    const card = r.discardPile.pop();
    h.push(card);
    drewDiscard = true;
    broadcastRoom(room.id, {
      type:'rami-log',
      text: r.aiNames.get(aiId)+' picked up '+ramiCardStr(card)+' from discard.',
      cls:'ai',
    });
  } else {
    if (r.deck.length === 0) ramiReshuffleDeck(r);
    if (r.deck.length > 0) h.push(r.deck.pop());
    broadcastRoom(room.id, {type:'rami-log', text:r.aiNames.get(aiId)+' drew from the deck.', cls:'ai'});
  }

  // 2. Meld
  if (!r.hasOpened.get(aiId)) {
    const allMelds = ramiFindAllMelds(h);
    const total = allMelds.reduce((s,m) => s+m.pts, 0);
    if (total >= 71) {
      const allIdx = new Set();
      for (const m of allMelds) for (const i of m.indices) allIdx.add(i);
      const removeSorted = [...allIdx].sort((a,b) => b-a);
      const removedMap = new Map();
      for (const i of removeSorted) removedMap.set(i, h.splice(i,1)[0]);
      for (const m of allMelds) {
        const meldCards = m.indices.map(i => removedMap.get(i));
        validateRamiMeld(meldCards); // tag jokers
        r.melds.push({id: ++r.meldCounter, cards: meldCards});
        broadcastRoom(room.id, {
          type:'rami-log',
          text: r.aiNames.get(aiId)+' melded a '+m.type+' ('+m.pts+' pts).',
          cls:'ai',
        });
      }
      r.hasOpened.set(aiId, true);
      broadcastRoom(room.id, {
        type:'rami-log',
        text: r.aiNames.get(aiId)+' opened with '+total+' points!',
        cls:'ai',
      });
    }
  } else {
    // Keep melding while possible
    let found = true;
    while (found) {
      found = false;
      const best = ramiFindBestMeld(h);
      if (best) {
        const sorted = [...best.indices].sort((a,b) => b-a);
        const meldCards = [];
        for (const i of sorted) meldCards.unshift(h.splice(i,1)[0]);
        validateRamiMeld(meldCards);
        r.melds.push({id: ++r.meldCounter, cards: meldCards});
        broadcastRoom(room.id, {type:'rami-log', text:r.aiNames.get(aiId)+' melded a '+best.type+'.', cls:'ai'});
        found = true;
      }
    }
    // Add to existing melds
    let changed = true;
    while (changed) {
      changed = false;
      for (let ci = h.length-1; ci >= 0; ci--) {
        for (const meld of r.melds) {
          const newCards = ramiAddCardToMeld(meld.cards, h[ci]);
          if (newCards) {
            broadcastRoom(room.id, {type:'rami-log', text:r.aiNames.get(aiId)+' added '+ramiCardStr(h[ci])+' to a meld.', cls:'ai'});
            meld.cards = newCards;
            h.splice(ci,1);
            changed = true;
            break;
          }
        }
        if (changed) break;
      }
    }
  }

  // Win check
  if (h.length === 0) {
    sendRamiStateAll(room);
    ramiEndRound(room, aiId);
    return;
  }

  // 3. Discard
  const discIdx = ramiBestDiscard(h);
  const disc = h.splice(discIdx,1)[0];
  r.discardPile.push(disc);
  broadcastRoom(room.id, {type:'rami-log', text:r.aiNames.get(aiId)+' discarded '+ramiCardStr(disc)+'.', cls:'ai'});

  if (h.length === 0) {
    sendRamiStateAll(room);
    ramiEndRound(room, aiId);
    return;
  }

  sendRamiStateAll(room);
  ramiAdvanceTurn(room);
}

function ramiCardStr(c) {
  if (c.isJoker) return '🃏';
  return ramiRankLabel(c.num) + c.suit;
}

function applyBrVoteResult(room, choice) {
  const br = room.br;
  if (!br) return;
  if (br.voteTimer) { clearTimeout(br.voteTimer); br.voteTimer = null; }
  br.pauseVotes = null;
  if (choice === 'redistribute') {
    const allCards = [];
    for (const [, disc] of (br.disconnects || new Map())) allCards.push(...disc.hand);
    br.disconnects = new Map();
    let ci = 0;
    for (const c of allCards) {
      const pid = br.turnOrder[ci % br.turnOrder.length];
      if (pid) br.hands.get(pid)?.push(c);
      ci++;
    }
    br.paused = false;
    broadcastRoom(room.id, { type: 'br-vote-result', choice: 'redistribute' });
    for (const [pid, p] of room.players) {
      send(p.ws, { type: 'br-hand-update', hand: br.hands.get(pid) || [] });
    }
    broadcastBrPlayerUpdate(room);
    if (br.turnOrder.length <= 1) { endBluffRummy(room); return; }
    sendBrTurn(room);
  } else {
    broadcastRoom(room.id, { type: 'br-vote-result', choice: 'wait', waitMs: 45000 });
    br.voteTimer = setTimeout(() => {
      const r = rooms.get(room.id);
      if (r?.br?.paused) applyBrVoteResult(r, 'redistribute');
    }, 45000);
  }
}

function endBluffRummy(room) {
  const br = room.br;
  // Last player standing is the loser
  for (const pid of br.turnOrder) {
    if (!br.finishOrder.includes(pid)) {
      br.finishOrder.push(pid); // loser
    }
  }
  br.active = false;
  room.status = 'waiting';
  const rankings = br.finishOrder.map((pid, i) => ({
    id: pid,
    name: room.players.get(pid)?.name || 'Player',
    rank: i + 1,
  }));
  broadcastRoom(room.id, { type: 'br-gameover', rankings });
  broadcastLobby();
  log('info', 'br-gameover', { roomId: room.id, winner: rankings[0]?.name });
}

// ── UNO helpers ─────────────────────────────────────────────────
function buildUnoDeck() {
  const colors = ['red', 'yellow', 'green', 'blue'];
  const deck = [];
  for (const color of colors) {
    // One zero
    deck.push({ color, type: 'number', value: 0 });
    // Two each of 1-9
    for (let v = 1; v <= 9; v++) {
      deck.push({ color, type: 'number', value: v });
      deck.push({ color, type: 'number', value: v });
    }
    // Two each of Skip, Reverse, Draw Two
    for (let n = 0; n < 2; n++) {
      deck.push({ color, type: 'skip' });
      deck.push({ color, type: 'reverse' });
      deck.push({ color, type: 'draw_two' });
    }
  }
  // 4 Wild, 4 Wild Draw Four
  for (let n = 0; n < 4; n++) {
    deck.push({ color: null, type: 'wild' });
    deck.push({ color: null, type: 'wild_draw_four' });
  }
  return deck; // 108 cards
}

function shuffleDeck(deck) {
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
}

function unoIsPlayable(card, topCard, currentColor) {
  if (card.type === 'wild' || card.type === 'wild_draw_four') return true;
  if (card.color === currentColor) return true;
  if (card.type === 'number' && topCard.type === 'number' && card.value === topCard.value) return true;
  if (card.type !== 'number' && card.type === topCard.type) return true;
  return false;
}

function unoNextIdx(uno) {
  return ((uno.turnIdx + uno.direction) % uno.turnOrder.length + uno.turnOrder.length) % uno.turnOrder.length;
}

function unoAdvanceTurn(uno, skip) {
  uno.turnIdx = unoNextIdx(uno);
  if (skip && uno.turnOrder.length > 1) {
    uno.turnIdx = unoNextIdx(uno);
  }
  uno.drawnThisTurn = false;
}

function unoReshuffleDraw(uno) {
  if (uno.discardPile.length <= 1) return;
  const top = uno.discardPile.pop();
  uno.drawPile = [...uno.discardPile];
  uno.discardPile = [top];
  shuffleDeck(uno.drawPile);
}

function cardLabelServer(card) {
  if (!card) return '?';
  if (card.type === 'wild') return 'Wild';
  if (card.type === 'wild_draw_four') return 'Wild+4';
  const c = card.color || '';
  if (card.type === 'number') return `${c}${card.value}`;
  return `${c}_${card.type}`;
}

function unoCardPoints(card) {
  if (card.type === 'number') return card.value;
  if (card.type === 'skip' || card.type === 'reverse' || card.type === 'draw_two') return 20;
  if (card.type === 'wild' || card.type === 'wild_draw_four') return 50;
  return 0;
}

function startUno(room) {
  const deck = buildUnoDeck();
  shuffleDeck(deck);
  const playerIds = [...room.players.keys()];
  const hands = new Map();
  for (const pid of playerIds) hands.set(pid, []);
  // Deal 7 cards each
  for (let i = 0; i < 7; i++) {
    for (const pid of playerIds) {
      hands.get(pid).push(deck.pop());
    }
  }
  // Flip top card for discard pile — if Wild Draw Four, put back and retry
  let topCard = deck.pop();
  while (topCard.type === 'wild_draw_four') {
    deck.unshift(topCard);
    shuffleDeck(deck);
    topCard = deck.pop();
  }
  // If first card is Wild, set a random color
  let currentColor = topCard.color;
  if (topCard.type === 'wild') {
    currentColor = ['red','yellow','green','blue'][Math.floor(Math.random()*4)];
  }

  // Determine starting player
  const prevWinner = room.uno?.lastWinner;
  let startIdx = 0;
  if (prevWinner) {
    const wi = playerIds.indexOf(prevWinner);
    if (wi >= 0) startIdx = wi;
  }

  // Restore or init scores
  const scores = {};
  for (const pid of playerIds) {
    scores[pid] = room.uno?.scores?.[pid] || 0;
  }

  const roundNum = (room.uno?.roundNum || 0) + 1;

  room.uno = {
    deck: null, // not used — we use drawPile
    drawPile: deck,
    discardPile: [topCard],
    hands,
    topCard,
    currentColor,
    direction: 1,
    turnOrder: playerIds,
    turnIdx: startIdx,
    active: true,
    scores,
    roundNum,
    roundHistory: room.uno?.roundHistory || [],
    lastWinner: prevWinner || null,
    unoFlags: new Set(),
    disconnects: new Map(),
    drawnThisTurn: false,
    roundTimer: null,
  };

  // Handle first-card effects
  let skipFirst = false;
  if (topCard.type === 'skip') {
    skipFirst = true;
  } else if (topCard.type === 'reverse') {
    if (playerIds.length === 2) skipFirst = true;
    else room.uno.direction = -1;
  } else if (topCard.type === 'draw_two') {
    skipFirst = true;
    const firstPid = playerIds[startIdx];
    const firstHand = hands.get(firstPid);
    for (let d = 0; d < 2; d++) {
      if (room.uno.drawPile.length > 0) firstHand.push(room.uno.drawPile.pop());
    }
  }

  if (skipFirst) {
    unoAdvanceTurn(room.uno, false);
  }

  room.status = 'playing';
  broadcastLobby();

  // Build card counts
  const cardCounts = {};
  for (const pid of playerIds) cardCounts[pid] = hands.get(pid).length;

  // Send dealt hands to each player
  for (const [pid, p] of room.players) {
    send(p.ws, {
      type: 'uno-dealt',
      hand: hands.get(pid),
      topCard, currentColor: room.uno.currentColor,
      direction: room.uno.direction,
      drawPileCount: room.uno.drawPile.length,
      turnOrder: playerIds,
      cardCounts,
      scores,
    });
  }

  sendUnoTurn(room);
  log('info', 'uno-start', { roomId: room.id, players: playerIds.length, round: roundNum });
}

function sendUnoTurn(room) {
  const uno = room.uno;
  if (!uno || !uno.active || uno.turnOrder.length === 0) return;
  const currentTurnId = uno.turnOrder[uno.turnIdx];
  broadcastRoom(room.id, { type: 'uno-turn', currentTurn: currentTurnId });
}

function sendUnoFullState(room, toId) {
  const uno = room.uno;
  if (!uno) return;
  const playersList = [];
  for (const [pid,] of room.players) {
    const hand = uno.hands.get(pid);
    playersList.push({
      id: pid,
      name: room.players.get(pid)?.name || 'Player',
      cardCount: hand ? hand.length : 0,
      score: uno.scores[pid] || 0,
      unoFlag: uno.unoFlags.has(pid),
    });
  }
  const targetPlayer = room.players.get(toId);
  if (!targetPlayer) return;
  send(targetPlayer.ws, {
    type: 'uno-state',
    hand: uno.hands.get(toId) || [],
    topCard: uno.topCard,
    currentColor: uno.currentColor,
    direction: uno.direction,
    drawPileCount: uno.drawPile.length,
    turnOrder: uno.turnOrder,
    currentTurn: uno.turnOrder[uno.turnIdx],
    active: uno.active,
    players: playersList,
  });
}

function broadcastUnoPlayerUpdate(room) {
  const uno = room.uno;
  if (!uno) return;
  for (const [pid, p] of room.players) {
    const playersList = [];
    for (const [oid,] of room.players) {
      const hand = uno.hands.get(oid);
      playersList.push({
        id: oid,
        name: room.players.get(oid)?.name || 'Player',
        cardCount: hand ? hand.length : 0,
        score: uno.scores[oid] || 0,
        unoFlag: uno.unoFlags.has(oid),
      });
    }
    send(p.ws, { type: 'uno-state',
      hand: uno.hands.get(pid) || [],
      topCard: uno.topCard,
      currentColor: uno.currentColor,
      direction: uno.direction,
      drawPileCount: uno.drawPile.length,
      turnOrder: uno.turnOrder,
      currentTurn: uno.turnOrder[uno.turnIdx],
      active: uno.active,
      players: playersList,
    });
  }
}

function unoEndRound(room, winnerId) {
  const uno = room.uno;
  uno.active = false;

  // Calculate points from other players' hands
  let roundScore = 0;
  const playerHands = [];
  for (const [pid,] of room.players) {
    const hand = uno.hands.get(pid) || [];
    let pts = 0;
    for (const c of hand) pts += unoCardPoints(c);
    playerHands.push({
      id: pid,
      name: room.players.get(pid)?.name || 'Player',
      cards: hand,
      points: pts,
    });
    if (pid !== winnerId) roundScore += pts;
  }

  // Update scores
  uno.scores[winnerId] = (uno.scores[winnerId] || 0) + roundScore;
  uno.lastWinner = winnerId;

  // Record round history
  uno.roundHistory.push({
    round: uno.roundNum,
    winnerId, winnerName: room.players.get(winnerId)?.name || 'Player',
    points: roundScore,
    scores: { ...uno.scores },
  });

  const winnerName = room.players.get(winnerId)?.name || 'Player';

  // Check if someone hit 500
  let gameWinnerId = null;
  let gameWinnerScore = 0;
  for (const [pid, sc] of Object.entries(uno.scores)) {
    if (sc >= 500 && sc > gameWinnerScore) {
      gameWinnerId = pid;
      gameWinnerScore = sc;
    }
  }

  if (gameWinnerId) {
    // Game over!
    const gwName = room.players.get(gameWinnerId)?.name || 'Player';
    broadcastRoom(room.id, {
      type: 'uno-game-over',
      winnerId: gameWinnerId,
      winnerName: gwName,
      winnerScore: gameWinnerScore,
      finalScores: { ...uno.scores },
      roundHistory: uno.roundHistory,
    });
    room.status = 'waiting';
    uno.roundHistory = [];
    broadcastLobby();
    log('info', 'uno-game-over', { roomId: room.id, winner: gwName, score: gameWinnerScore });
    return;
  }

  // Broadcast round summary
  broadcastRoom(room.id, {
    type: 'uno-round-over',
    winnerId,
    winnerName,
    roundNum: uno.roundNum,
    roundScore,
    playerHands,
    scores: { ...uno.scores },
  });

  log('info', 'uno-round-over', { roomId: room.id, winner: winnerName, roundScore, round: uno.roundNum });

  // Auto-start next round after 10 seconds
  uno.roundTimer = setTimeout(() => {
    const r = rooms.get(room.id);
    if (!r || !r.uno) return;
    if (r.players.size < 2) return;
    startUno(r);
  }, 10000);
}

// ── Tank Battle helpers ──────────────────────────────────────────
const TANKS_WORLD_W = 1200, TANKS_WORLD_H = 600;
const TANKS_MOVE_BUDGET = 50;
const TANKS_TURN_TIME = 30000; // 30 seconds
const TANKS_MAX_HP = 200;

const TANKS_CRATE_TYPES = [
  { type: 'health',         weight: 30, icon: '\u2764\uFE0F',  label: 'Health Pack',      payload: { hp: 80 } },
  { type: 'ammo',           weight: 20, icon: '\uD83D\uDCE6',  label: 'Ammo Crate',       payload: { weapon: 'heavy', count: 3 } },
  { type: 'napalm',         weight: 15, icon: '\uD83D\uDD25',  label: 'Napalm Bomb',      payload: { weapon: 'napalm', count: 1 } },
  { type: 'bouncer',        weight: 15, icon: '\uD83E\uDEA3',  label: 'Bouncer Shell',    payload: { weapon: 'bouncer', count: 2 } },
  { type: 'chainlightning', weight: 12, icon: '\u26A1',         label: 'Chain Lightning',  payload: { weapon: 'chainlightning', count: 1 } },
  { type: 'meganuke',       weight:  8, icon: '\u2622\uFE0F',  label: 'Mega Nuke',        payload: { weapon: 'meganuke', count: 1 } },
];

function tanksRandomCrateType() {
  const total = TANKS_CRATE_TYPES.reduce((s, t) => s + t.weight, 0);
  let r = Math.floor(Math.random() * total);
  for (const ct of TANKS_CRATE_TYPES) { r -= ct.weight; if (r < 0) return ct; }
  return TANKS_CRATE_TYPES[0];
}

function tanksGenerateTerrain(w, h) {
  // Terrain as Uint8Array: 1 = solid, 0 = air
  const terrain = new Uint8Array(w * h);
  // Generate rolling hills using sine combinations
  const seed = Math.random;
  const freqs = [];
  for (let i = 0; i < 5; i++) freqs.push({ amp: 20 + seed() * 40, freq: 0.002 + seed() * 0.006, phase: seed() * Math.PI * 2 });

  for (let x = 0; x < w; x++) {
    let surfaceY = h * 0.5; // base height
    for (const f of freqs) surfaceY += f.amp * Math.sin(x * f.freq + f.phase);
    // Add a few platforms / valleys
    surfaceY += Math.sin(x * 0.015) * 30;
    surfaceY = Math.max(h * 0.25, Math.min(h * 0.85, surfaceY));
    const sy = Math.floor(surfaceY);
    for (let y = sy; y < h - 15; y++) { // Leave bottom 15px as water/void
      terrain[y * w + x] = 1;
    }
  }
  return terrain;
}

function tanksGetGroundY(terrain, w, h, x) {
  const ix = Math.max(0, Math.min(w - 1, Math.round(x)));
  for (let y = 0; y < h; y++) {
    if (terrain[y * w + ix]) return y;
  }
  return h; // fell into void
}

function tanksEncodeTerrain(terrain) {
  // Pack bits: 8 terrain pixels per byte, base64 encode
  const byteLen = Math.ceil(terrain.length / 8);
  const bytes = new Uint8Array(byteLen);
  for (let i = 0; i < terrain.length; i++) {
    if (terrain[i]) bytes[Math.floor(i / 8)] |= (1 << (7 - (i % 8)));
  }
  // Convert to base64
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return Buffer.from(binary, 'binary').toString('base64');
}

function startTanks(room) {
  const terrain = tanksGenerateTerrain(TANKS_WORLD_W, TANKS_WORLD_H);
  const playerIds = [...room.players.keys()];
  const tankState = {};
  const spacing = TANKS_WORLD_W / (playerIds.length + 1);

  for (let i = 0; i < playerIds.length; i++) {
    const pid = playerIds[i];
    const x = Math.floor(spacing * (i + 1));
    const y = tanksGetGroundY(terrain, TANKS_WORLD_W, TANKS_WORLD_H, x);
    tankState[pid] = {
      x, y, hp: TANKS_MAX_HP, alive: true, angle: 90, shielded: false,
      colorIdx: i,
      name: room.players.get(pid)?.name || 'Player',
      moveBudget: TANKS_MOVE_BUDGET,
      inventory: { heavy: 5, cluster: 3, sniper: 4, airstrike: 2, shield: 2, napalm: 0, bouncer: 0, chainlightning: 0, meganuke: 0 },
      damageDealt: 0,
    };
  }

  const wind = tanksRandomWind();
  const startIdx = Math.floor(Math.random() * playerIds.length);

  room.tanks = {
    terrain,
    terrainW: TANKS_WORLD_W,
    terrainH: TANKS_WORLD_H,
    tankState,
    turnOrder: playerIds,
    turnIdx: startIdx,
    wind,
    active: true,
    hasFired: false,
    turnTimer: null,
    crates: [],
    crateSeq: 0,
  };
  room.status = 'playing';
  broadcastLobby();

  const encodedTerrain = tanksEncodeTerrain(terrain);
  const tanksArr = playerIds.map(pid => {
    const t = tankState[pid];
    return { id: pid, x: t.x, y: t.y, hp: t.hp, name: t.name, colorIdx: t.colorIdx };
  });

  broadcastRoom(room.id, { type: 'tanks-start', terrain: encodedTerrain, tanks: tanksArr });
  log('info', 'tanks-start', { roomId: room.id, players: playerIds.length });

  // Start first turn after a brief delay
  setTimeout(() => tanksStartTurn(room), 1000);
}

function tanksRandomWind() {
  return (Math.random() - 0.5) * 20; // -10 to +10
}

function tanksStartTurn(room) {
  const tk = room.tanks;
  if (!tk || !tk.active) return;

  // Skip dead players
  let safety = tk.turnOrder.length;
  while (safety-- > 0) {
    const pid = tk.turnOrder[tk.turnIdx];
    if (tk.tankState[pid]?.alive) break;
    tk.turnIdx = (tk.turnIdx + 1) % tk.turnOrder.length;
  }

  const pid = tk.turnOrder[tk.turnIdx];
  const tank = tk.tankState[pid];
  if (!tank || !tank.alive) return;

  tk.wind = tanksRandomWind();
  tk.hasFired = false;
  tank.moveBudget = TANKS_MOVE_BUDGET;

  // Possibly drop a supply crate
  if (Math.random() < 0.45 && tk.crates.length < 4) {
    const crateX = Math.floor(Math.random() * (tk.terrainW - 120)) + 60;
    const landY = tanksGetGroundY(tk.terrain, tk.terrainW, tk.terrainH, crateX);
    if (landY < tk.terrainH - 15) {
      const crateId = `cr_${++tk.crateSeq}`;
      const ct = tanksRandomCrateType();
      tk.crates.push({ id: crateId, x: crateX, y: landY, type: ct.type, payload: ct.payload, icon: ct.icon, label: ct.label });
      broadcastRoom(room.id, { type: 'tanks-crate-spawn', id: crateId, x: crateX, landY, crateType: ct.type, icon: ct.icon, label: ct.label });
    }
  }

  broadcastRoom(room.id, {
    type: 'tanks-turn',
    playerId: pid,
    wind: tk.wind,
    moveBudget: TANKS_MOVE_BUDGET,
    timeLeft: 30,
  });

  // Turn timer
  if (tk.turnTimer) clearTimeout(tk.turnTimer);
  const roomId = room.id;
  tk.turnTimer = setTimeout(() => {
    const r = rooms.get(roomId);
    if (!r?.tanks?.active) return;
    broadcastRoom(roomId, { type: 'tanks-timeout', playerId: pid });
    tanksAdvanceTurn(r);
  }, TANKS_TURN_TIME);
}

function tanksAdvanceTurn(room) {
  const tk = room.tanks;
  if (!tk || !tk.active) return;
  tk.turnIdx = (tk.turnIdx + 1) % tk.turnOrder.length;
  // Brief delay before next turn
  setTimeout(() => tanksStartTurn(room), 1500);
}

function tanksCheckGameOver(room) {
  const tk = room.tanks;
  if (!tk || !tk.active) return false;
  const alive = tk.turnOrder.filter(pid => tk.tankState[pid]?.alive);
  if (alive.length <= 1) {
    tk.active = false;
    if (tk.turnTimer) { clearTimeout(tk.turnTimer); tk.turnTimer = null; }
    room.status = 'waiting';
    const winner = alive.length === 1 ? { id: alive[0], name: tk.tankState[alive[0]]?.name || 'Player' } : null;
    const summary = tk.turnOrder.map(pid => ({
      id: pid,
      name: tk.tankState[pid]?.name || 'Player',
      damageDealt: tk.tankState[pid]?.damageDealt || 0,
    }));
    broadcastRoom(room.id, { type: 'tanks-gameover', winner, summary });
    broadcastLobby();
    log('info', 'tanks-gameover', { roomId: room.id, winner: winner?.name });
    return true;
  }
  return false;
}

function tanksResolveShot(tk, shooterId, weapon, angle, power, airstrikeX) {
  const tank = tk.tankState[shooterId];
  const angleRad = angle * Math.PI / 180;
  const speed = power * 0.12;
  const vx = Math.cos(Math.PI - angleRad) * speed;
  const vy = -Math.sin(angleRad) * speed;
  const startX = tank.x;
  const startY = tank.y - 18; // barrel tip

  const result = {
    type: 'tanks-fire-result',
    playerId: shooterId,
    weapon,
    projectiles: [],
    impacts: [],
    terrainPatches: [],
    damages: [],
    tankUpdates: [],
    kills: [],
  };

  if (weapon === 'airstrike') {
    // 3 shells raining down at the chosen X with slight spread
    const baseX = typeof airstrikeX === 'number' ? Math.max(0, Math.min(tk.terrainW, airstrikeX)) : tk.terrainW / 2;
    for (let i = 0; i < 3; i++) {
      const dropX = baseX + (i - 1) * 30;
      const impactY = tanksGetGroundY(tk.terrain, tk.terrainW, tk.terrainH, dropX);
      const impX = Math.max(0, Math.min(tk.terrainW - 1, Math.round(dropX)));
      result.projectiles.push({
        startX: impX, startY: 0, vx: 0, vy: 5,
        impactX: impX, impactY: Math.min(impactY, tk.terrainH),
        weapon: 'airstrike', delay: i * 300,
      });
      if (impactY < tk.terrainH - 15) {
        tanksApplyExplosion(tk, result, impX, impactY, 20, 35, shooterId);
      }
    }
  } else if (weapon === 'sniper') {
    // Straight line, ignores wind, hits first tank or goes off-screen
    const dirX = Math.cos(Math.PI - angleRad);
    const dirY = -Math.sin(angleRad);
    let hitTank = null, hitDist = Infinity;
    for (const pid in tk.tankState) {
      if (pid === shooterId) continue;
      const other = tk.tankState[pid];
      if (!other.alive) continue;
      // Ray-box intersection
      const dx = other.x - startX, dy = (other.y - 12) - startY;
      const t_val = (dx * dirX + dy * dirY) / (dirX * dirX + dirY * dirY);
      if (t_val <= 0) continue;
      const closestX = startX + dirX * t_val, closestY = startY + dirY * t_val;
      const dist = Math.sqrt((closestX - other.x) ** 2 + (closestY - (other.y - 12)) ** 2);
      if (dist < 20 && t_val < hitDist) {
        hitTank = pid;
        hitDist = t_val;
      }
    }
    const impactX = hitTank ? tk.tankState[hitTank].x : startX + dirX * 1500;
    const impactY = hitTank ? tk.tankState[hitTank].y - 12 : startY + dirY * 1500;
    result.projectiles.push({
      startX, startY, vx: dirX * 15, vy: dirY * 15,
      impactX, impactY, isSniper: true, weapon: 'sniper',
    });
    if (hitTank) {
      tanksApplyDamage(tk, result, hitTank, 55, impactX, impactY, shooterId);
    }
  } else if (weapon === 'chainlightning') {
    // Instant zap — damages every other living tank; a fake projectile animates to each
    let delay = 0;
    for (const pid in tk.tankState) {
      if (pid === shooterId) continue;
      const other = tk.tankState[pid];
      if (!other.alive) continue;
      result.projectiles.push({
        startX: tank.x, startY: tank.y - 18,
        vx: 0, vy: 0,
        impactX: other.x, impactY: other.y - 12,
        isSniper: true, weapon: 'chainlightning', delay,
      });
      tanksApplyDamage(tk, result, pid, 40, other.x, other.y - 9, shooterId);
      result.impacts.push({ x: other.x, y: other.y - 9, radius: 14 });
      delay += 250;
    }
  } else {
    // Standard, heavy, cluster — parabolic arc
    const windEffect = tk.wind;
    let projX = startX, projY = startY;
    let projVx = vx, projVy = vy;
    const gravity = 0.15;
    let impactX = startX, impactY = startY;
    let maxSteps = 2000;

  while (maxSteps-- > 0) {
    projX += projVx;
    projY += projVy;
    projVy += gravity;
    projVx += windEffect * 0.002;

    // Out of bounds
    if (projX < -50 || projX > tk.terrainW + 50 || projY > tk.terrainH + 50) {
      impactX = projX; impactY = projY;
      break;
    }
    // Check terrain collision
    const ix = Math.round(projX), iy = Math.round(projY);
    if (ix >= 0 && ix < tk.terrainW && iy >= 0 && iy < tk.terrainH && tk.terrain[iy * tk.terrainW + ix]) {
      impactX = projX; impactY = projY;
      break;
    }
    // Check tank collision
    let hitTank = false;
    for (const pid in tk.tankState) {
      if (pid === shooterId) continue;
      const other = tk.tankState[pid];
      if (!other.alive) continue;
      const dx = projX - other.x, dy = projY - (other.y - 9);
      if (Math.sqrt(dx * dx + dy * dy) < 18) {
        impactX = projX; impactY = projY;
        hitTank = true;
        break;
      }
    }
    if (hitTank) break;
  }

  result.projectiles.push({
    startX, startY, vx, vy,
    impactX, impactY, weapon,
  });

  if (weapon === 'cluster') {
    // Explodes mid-flight or at impact, then scatters 5 bomblets
    tanksApplyExplosion(tk, result, impactX, impactY, 10, 10, shooterId);
    for (let i = 0; i < 5; i++) {
      const bAngle = (Math.PI * 2 / 5) * i + (Math.random() - 0.5) * 0.3;
      const bSpeed = 2 + Math.random() * 2;
      let bx = impactX, by = impactY;
      let bvx = Math.cos(bAngle) * bSpeed;
      let bvy = -Math.abs(Math.sin(bAngle)) * bSpeed - 1;
      let steps = 300;
      while (steps-- > 0) {
        bx += bvx; by += bvy; bvy += gravity;
        if (bx < 0 || bx >= tk.terrainW || by > tk.terrainH) break;
        const bix = Math.round(bx), biy = Math.round(by);
        if (bix >= 0 && bix < tk.terrainW && biy >= 0 && biy < tk.terrainH && tk.terrain[biy * tk.terrainW + bix]) break;
      }
      result.projectiles.push({ startX: impactX, startY: impactY, vx: bvx, vy: bvy, impactX: bx, impactY: by, weapon: 'cluster-sub', delay: 200 + i * 100 });
      if (by < tk.terrainH - 15) tanksApplyExplosion(tk, result, bx, by, 12, 20, shooterId);
    }
  } else if (weapon === 'heavy') {
    tanksApplyExplosion(tk, result, impactX, impactY, 38, 70, shooterId);
  } else if (weapon === 'napalm') {
    // Wide central blast + horizontal fire spread
    tanksApplyExplosion(tk, result, impactX, impactY, 48, 60, shooterId);
    for (const ox of [-50, -28, 28, 50]) {
      const sx = impactX + ox, sy = tanksGetGroundY(tk.terrain, tk.terrainW, tk.terrainH, sx);
      if (sy < tk.terrainH - 15) tanksApplyExplosion(tk, result, sx, sy, 22, 30, shooterId);
    }
  } else if (weapon === 'bouncer') {
    // Simulate bouncing trajectory — up to 3 bounces before final explosion
    let bpx = startX, bpy = startY, bvx2 = vx, bvy2 = vy;
    let bounces = 0;
    let bSteps = 3000;
    while (bSteps-- > 0) {
      bpx += bvx2; bpy += bvy2; bvy2 += gravity; bvx2 += windEffect * 0.002;
      if (bpx < 0 || bpx > tk.terrainW || bpy > tk.terrainH + 50) break;
      const bix = Math.round(bpx), biy = Math.round(bpy);
      if (biy >= 0 && bix >= 0 && bix < tk.terrainW && biy < tk.terrainH && tk.terrain[biy * tk.terrainW + bix]) {
        if (bounces >= 3) break;
        bvy2 = -Math.abs(bvy2) * 0.55; bvx2 *= 0.8; bpy -= 3; bounces++;
      }
    }
    // Update impactX/Y to final bounce landing
    impactX = bpx; impactY = bpy;
    result.projectiles[result.projectiles.length - 1].impactX = impactX;
    result.projectiles[result.projectiles.length - 1].impactY = impactY;
    tanksApplyExplosion(tk, result, impactX, impactY, 25, 40, shooterId);
  } else if (weapon === 'meganuke') {
    tanksApplyExplosion(tk, result, impactX, impactY, 70, 95, shooterId);
  } else {
    // standard
    tanksApplyExplosion(tk, result, impactX, impactY, 22, 38, shooterId);
  }
  } // end else (parabolic weapons)

  // Always settle all tanks after any weapon resolves
  for (const pid in tk.tankState) {
    const t = tk.tankState[pid];
    if (t.alive) {
      // Apply gravity — settle onto terrain or fall into void
      const newY = tanksGetGroundY(tk.terrain, tk.terrainW, tk.terrainH, t.x);
      if (newY >= tk.terrainH - 15) {
        t.hp = 0; t.alive = false;
        t.y = tk.terrainH;
        result.kills.push({ id: pid, name: t.name, x: t.x, y: t.y });
      } else {
        t.y = newY;
      }
    }
    // Push every tank (alive or dead) so the client always gets the authoritative HP
    result.tankUpdates.push({ id: pid, x: t.x, y: t.y, hp: t.hp, alive: t.alive, shielded: t.shielded });
  }

  return result;
}

function tanksApplyExplosion(tk, result, cx, cy, radius, damage, shooterId) {
  // Carve terrain
  const r = Math.round(radius);
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dy * dy <= r * r) {
        const px = Math.round(cx) + dx, py = Math.round(cy) + dy;
        if (px >= 0 && px < tk.terrainW && py >= 0 && py < tk.terrainH) {
          tk.terrain[py * tk.terrainW + px] = 0;
        }
      }
    }
  }
  result.impacts.push({ x: Math.round(cx), y: Math.round(cy), radius: r });
  result.terrainPatches.push({ x: Math.round(cx), y: Math.round(cy), radius: r });

  // Damage tanks in blast radius
  for (const pid in tk.tankState) {
    const t = tk.tankState[pid];
    if (!t.alive) continue;
    const dx = t.x - cx, dy = (t.y - 9) - cy;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < radius + 15) {
      const falloff = Math.max(0, 1 - dist / (radius + 15));
      const dmg = Math.round(damage * falloff);
      if (dmg > 0) {
        tanksApplyDamage(tk, result, pid, dmg, t.x, t.y - 9, shooterId);
        // Knockback
        if (dist > 0) {
          const kb = falloff * 8;
          t.x += (dx / dist) * kb;
          t.x = Math.max(5, Math.min(tk.terrainW - 5, t.x));
        }
      }
    }
  }
}

function tanksApplyDamage(tk, result, targetId, damage, hitX, hitY, shooterId) {
  const t = tk.tankState[targetId];
  if (!t || !t.alive) return;

  if (t.shielded) {
    t.shielded = false;
    result.damages.push({ id: targetId, damage: 0, x: hitX, y: hitY, shieldBlocked: true });
    return;
  }

  t.hp -= damage;
  if (shooterId && tk.tankState[shooterId]) {
    tk.tankState[shooterId].damageDealt += damage;
  }
  result.damages.push({ id: targetId, damage, x: hitX, y: hitY });

  if (t.hp <= 0) {
    t.hp = 0;
    t.alive = false;
    result.kills.push({ id: targetId, name: t.name, x: t.x, y: t.y });
  }
}

// ═══════════════════════════════════════════════════════════════════
//  BOMBERMAN HELPERS
// ═══════════════════════════════════════════════════════════════════

const BM_COLS = 15, BM_ROWS = 13;
const BM_TICK_MS = 50; // 20 ticks/sec
const BM_BOMB_FUSE = 3000;
const BM_EXPLOSION_DURATION = 500;
const BM_ROUND_TIME = 120000; // 2 minutes
const BM_SHRINK_INTERVAL = 3000;
const BM_COUNTDOWN = 3000;
const BM_BETWEEN_ROUNDS = 5000;
const BM_WINS_NEEDED = 3;
const BM_CELL_SIZE = 48;
const BM_POWERUP_TYPES = ['extra-bomb','blast-up','speed-up','vest','punch','remote','skull'];
const BM_POWERUP_CHANCE = 0.40;
const BM_CURSE_DURATION = 10000;
const BM_CURSE_TYPES = ['reverse','speed','auto-bomb','slow'];
const BM_SPAWN_CORNERS = [[0,0],[BM_COLS-1,0],[0,BM_ROWS-1],[BM_COLS-1,BM_ROWS-1]];
const BM_SPEED_BASE = 8; // cells/sec at base
const BM_SPEED_INCREMENT = 2;

function bmGenerateArena() {
  // 0=floor, 1=hard, 2=soft
  const grid = [];
  for (let y = 0; y < BM_ROWS; y++) {
    const row = [];
    for (let x = 0; x < BM_COLS; x++) {
      if (x % 2 === 1 && y % 2 === 1) row.push(1); // hard wall checkerboard
      else row.push(0);
    }
    grid.push(row);
  }
  // Clear spawn corners (2-cell corridors)
  for (const [cx, cy] of BM_SPAWN_CORNERS) {
    grid[cy][cx] = 0;
    if (cx + 1 < BM_COLS) grid[cy][cx + 1] = 0;
    if (cx - 1 >= 0) grid[cy][cx - 1] = 0;
    if (cy + 1 < BM_ROWS) grid[cy + 1][cx] = 0;
    if (cy - 1 >= 0) grid[cy - 1][cx] = 0;
  }
  // Place soft walls (~65% of remaining floor cells)
  const softPowerups = {};
  for (let y = 0; y < BM_ROWS; y++) {
    for (let x = 0; x < BM_COLS; x++) {
      if (grid[y][x] !== 0) continue;
      // Don't place on spawn corners
      let isSpawn = false;
      for (const [sx, sy] of BM_SPAWN_CORNERS) {
        if (Math.abs(x - sx) + Math.abs(y - sy) <= 2) { isSpawn = true; break; }
      }
      if (isSpawn) continue;
      if (Math.random() < 0.65) {
        grid[y][x] = 2;
        // assign powerup underneath
        if (Math.random() < BM_POWERUP_CHANCE) {
          const ptype = BM_POWERUP_TYPES[Math.floor(Math.random() * BM_POWERUP_TYPES.length)];
          softPowerups[y + ',' + x] = ptype;
        }
      }
    }
  }
  return { grid, softPowerups };
}

function bmStartMatch(room) {
  const humanIds = [...room.players.keys()];
  const bots = room.bmBots || [];
  const allIds = [...humanIds, ...bots.map(b => b.id)];
  const { grid, softPowerups } = bmGenerateArena();
  const players = {};
  allIds.forEach((pid, i) => {
    const [sx, sy] = BM_SPAWN_CORNERS[i % 4];
    const isBot = bots.some(b => b.id === pid);
    const name = isBot ? bots.find(b => b.id === pid).name : room.players.get(pid).name;
    players[pid] = {
      x: sx, y: sy, alive: true, disconnected: false,
      bombMax: 1, bombRadius: 2, speedLevel: 0,
      vest: false, ability: null,
      curse: null, curseUntil: 0,
      name, colorIdx: i,
      moving: false, moveDir: null,
      moveProgress: 0,
      facingDir: 'down',
      isBot,
      botNextMoveAt: 0,
    };
  });

  room.bomberman = {
    active: true, grid: grid.map(r => [...r]),
    softPowerups, powerupsOnFloor: {},
    players, bombs: [], explosions: [],
    roundWins: {},
    currentRound: 1, shrinking: false, shrinkRing: 0,
    roundStartedAt: 0, roundActive: false,
    tickInterval: null,
    nextBombId: 1,
  };
  for (const pid of allIds) room.bomberman.roundWins[pid] = 0;
  room.status = 'playing';
  broadcastLobby();

  // Send start countdown
  const playersInfo = allIds.map(pid => ({ id: pid, name: players[pid].name, colorIdx: players[pid].colorIdx, isBot: players[pid].isBot }));
  broadcastRoom(room.id, { type: 'bm-match-start', grid, playersInfo, roundWins: room.bomberman.roundWins });

  // Start round after countdown
  setTimeout(() => {
    if (!room.bomberman?.active) return;
    bmStartRound(room);
  }, BM_COUNTDOWN);
}

function bmStartRound(room) {
  const bm = room.bomberman;
  if (!bm.active) return;
  // Regenerate arena for new rounds (round 1 already generated)
  if (bm.currentRound > 1) {
    const { grid, softPowerups } = bmGenerateArena();
    bm.grid = grid;
    bm.softPowerups = softPowerups;
  }
  bm.powerupsOnFloor = {};
  bm.bombs = [];
  bm.explosions = [];
  bm.shrinking = false;
  bm.shrinkRing = 0;
  bm.roundStartedAt = Date.now();
  bm.roundActive = true;

  const playerIds = Object.keys(bm.players);
  playerIds.forEach((pid, i) => {
    const [sx, sy] = BM_SPAWN_CORNERS[i % 4];
    const ps = bm.players[pid];
    ps.x = sx; ps.y = sy; ps.alive = true;
    ps.bombMax = 1; ps.bombRadius = 2; ps.speedLevel = 0;
    ps.vest = false; ps.ability = null;
    ps.curse = null; ps.curseUntil = 0;
    ps.moving = false; ps.moveDir = null; ps.moveProgress = 0;
    ps.facingDir = 'down';
  });

  broadcastRoom(room.id, {
    type: 'bm-round-start', round: bm.currentRound,
    grid: bm.grid, players: bmSerializePlayers(bm),
  });

  // Start tick loop
  if (bm.tickInterval) clearInterval(bm.tickInterval);
  bm.tickInterval = setInterval(() => bmTick(room), BM_TICK_MS);
}

function bmSerializePlayers(bm) {
  const out = {};
  for (const [pid, ps] of Object.entries(bm.players)) {
    out[pid] = {
      x: ps.x, y: ps.y, alive: ps.alive,
      bombMax: ps.bombMax, bombRadius: ps.bombRadius,
      speedLevel: ps.speedLevel, vest: ps.vest,
      ability: ps.ability, curse: ps.curse,
      name: ps.name, colorIdx: ps.colorIdx,
      moving: ps.moving, moveDir: ps.moveDir,
      facingDir: ps.facingDir,
    };
  }
  return out;
}

function bmTick(room) {
  const bm = room.bomberman;
  if (!bm || !bm.active || !bm.roundActive) return;
  const now = Date.now();
  const events = [];

  // ── Curse effects (server-side only, no movement simulation) ──
  for (const [pid, ps] of Object.entries(bm.players)) {
    if (!ps.alive) continue;
    // auto-bomb curse
    if (ps.curse === 'auto-bomb' && ps.curseUntil > now) {
      bmPlaceBomb(room, pid);
    }
    // clear expired curses
    if (ps.curse && ps.curseUntil <= now) {
      ps.curse = null;
      ps.curseUntil = 0;
    }
  }

  // ── Update bombs ──
  const toDetonate = [];
  for (const b of bm.bombs) {
    if (!b.remote && now >= b.detonateAt) toDetonate.push(b);
  }
  for (const b of toDetonate) bmDetonateBomb(room, b, events, now);

  // ── Expire explosions ──
  bm.explosions = bm.explosions.filter(e => now < e.expiresAt);

  // ── Check shrink timer (2 min) ──
  const elapsed = now - bm.roundStartedAt;
  if (elapsed >= BM_ROUND_TIME && !bm.shrinking) {
    bm.shrinking = true;
    bm.shrinkRing = 0;
    bm.lastShrinkAt = now;
    events.push({ type: 'bm-shrink-warning' });
  }
  if (bm.shrinking && now - (bm.lastShrinkAt || now) >= BM_SHRINK_INTERVAL) {
    bm.lastShrinkAt = now;
    bmShrinkRing(room, events, now);
  }

  // ── Bot AI ──
  bmTickBots(room);

  // ── Broadcast state ──
  const state = {
    type: 'bm-state',
    players: bmSerializePlayers(bm),
    bombs: bm.bombs.map(b => ({ id: b.id, x: b.x, y: b.y, remote: b.remote, ownerId: b.ownerId, detonateAt: b.detonateAt })),
    explosions: bm.explosions.map(e => ({ cells: e.cells, expiresAt: e.expiresAt })),
    powerups: bm.powerupsOnFloor,
    elapsed: elapsed,
    shrinking: bm.shrinking,
    shrinkRing: bm.shrinkRing,
    events,
  };
  broadcastRoom(room.id, state);

  // ── Check round over ──
  bmCheckRoundEnd(room);
}

function bmPlaceBomb(room, pid) {
  const bm = room.bomberman;
  const ps = bm.players[pid];
  if (!ps || !ps.alive) return;
  // Count active bombs for this player
  const activeBombs = bm.bombs.filter(b => b.ownerId === pid).length;
  if (activeBombs >= ps.bombMax) return;
  // Check no bomb already at this cell
  if (bm.bombs.some(b => b.x === ps.x && b.y === ps.y)) return;
  const bomb = {
    id: bm.nextBombId++, x: ps.x, y: ps.y, ownerId: pid,
    radius: ps.bombRadius,
    remote: ps.ability === 'remote',
    detonateAt: ps.ability === 'remote' ? Infinity : Date.now() + BM_BOMB_FUSE,
  };
  bm.bombs.push(bomb);
}

function bmUseAbility(room, pid) {
  const bm = room.bomberman;
  const ps = bm.players[pid];
  if (!ps || !ps.alive) return;
  if (ps.ability === 'remote') {
    // Detonate all remote bombs
    const events = [];
    const myBombs = bm.bombs.filter(b => b.ownerId === pid && b.remote);
    for (const b of myBombs) bmDetonateBomb(room, b, events, Date.now());
    if (events.length > 0) broadcastRoom(room.id, { type: 'bm-remote-detonate', events });
  } else if (ps.ability === 'punch') {
    // Punch bomb in facing direction
    const dx = ps.facingDir === 'left' ? -1 : ps.facingDir === 'right' ? 1 : 0;
    const dy = ps.facingDir === 'up' ? -1 : ps.facingDir === 'down' ? 1 : 0;
    // Find bomb at current cell or adjacent in facing direction
    const nx = ps.x + dx, ny = ps.y + dy;
    let punchBomb = bm.bombs.find(b => b.x === ps.x && b.y === ps.y);
    if (!punchBomb) punchBomb = bm.bombs.find(b => b.x === nx && b.y === ny);
    if (punchBomb) {
      // Slide the bomb
      let bx = punchBomb.x, by = punchBomb.y;
      while (true) {
        const tx = bx + dx, ty = by + dy;
        if (tx < 0 || tx >= BM_COLS || ty < 0 || ty >= BM_ROWS || bm.grid[ty][tx] !== 0) break;
        if (bm.bombs.some(b => b !== punchBomb && b.x === tx && b.y === ty)) break;
        bx = tx; by = ty;
      }
      punchBomb.x = bx; punchBomb.y = by;
    }
  }
}

function bmDetonateBomb(room, bomb, events, now) {
  const bm = room.bomberman;
  const idx = bm.bombs.indexOf(bomb);
  if (idx === -1) return;
  bm.bombs.splice(idx, 1);

  const cells = [{ x: bomb.x, y: bomb.y }]; // center
  const dirs = [[0,-1],[0,1],[-1,0],[1,0]];
  for (const [dx, dy] of dirs) {
    for (let i = 1; i <= bomb.radius; i++) {
      const nx = bomb.x + dx * i, ny = bomb.y + dy * i;
      if (nx < 0 || nx >= BM_COLS || ny < 0 || ny >= BM_ROWS) break;
      if (bm.grid[ny][nx] === 1) break; // hard wall
      cells.push({ x: nx, y: ny });
      if (bm.grid[ny][nx] === 2) {
        // Destroy soft wall
        bm.grid[ny][nx] = 0;
        events.push({ type: 'bm-wall-destroyed', x: nx, y: ny });
        // Reveal powerup
        const key = ny + ',' + nx;
        if (bm.softPowerups[key]) {
          bm.powerupsOnFloor[key] = bm.softPowerups[key];
          delete bm.softPowerups[key];
          events.push({ type: 'bm-powerup-revealed', x: nx, y: ny, ptype: bm.powerupsOnFloor[key] });
        }
        break; // Stop blast at first soft wall
      }
    }
  }

  bm.explosions.push({ cells, expiresAt: now + BM_EXPLOSION_DURATION });

  // Check chain reaction — detonate any bombs in blast
  const chainBombs = bm.bombs.filter(b => cells.some(c => c.x === b.x && c.y === b.y));
  for (const cb of chainBombs) bmDetonateBomb(room, cb, events, now);

  // Check player damage
  for (const [pid, ps] of Object.entries(bm.players)) {
    if (!ps.alive) continue;
    if (cells.some(c => c.x === ps.x && c.y === ps.y)) {
      if (ps.vest) {
        ps.vest = false;
        events.push({ type: 'bm-vest-break', playerId: pid });
      } else {
        ps.alive = false;
        events.push({ type: 'bm-player-eliminated', playerId: pid, name: ps.name });
      }
    }
  }
}

function bmApplyPowerup(ps, ptype, now) {
  switch (ptype) {
    case 'extra-bomb': ps.bombMax++; break;
    case 'blast-up': ps.bombRadius = Math.min(8, ps.bombRadius + 1); break;
    case 'speed-up': ps.speedLevel = Math.min(3, ps.speedLevel + 1); break;
    case 'vest': ps.vest = true; break;
    case 'punch': ps.ability = 'punch'; break;
    case 'remote': ps.ability = 'remote'; break;
    case 'skull':
      ps.curse = BM_CURSE_TYPES[Math.floor(Math.random() * BM_CURSE_TYPES.length)];
      ps.curseUntil = now + BM_CURSE_DURATION;
      break;
  }
}

function bmShrinkRing(room, events, now) {
  const bm = room.bomberman;
  bm.shrinkRing++;
  const ring = bm.shrinkRing - 1;
  // Fill in edges ring by ring
  for (let x = ring; x < BM_COLS - ring; x++) {
    for (const y of [ring, BM_ROWS - 1 - ring]) {
      if (y >= 0 && y < BM_ROWS && x >= 0 && x < BM_COLS && bm.grid[y][x] !== 1) {
        bm.grid[y][x] = 1; // becomes hard wall
        // Kill any player standing here
        for (const [pid, ps] of Object.entries(bm.players)) {
          if (ps.alive && ps.x === x && ps.y === y) {
            ps.alive = false;
            events.push({ type: 'bm-player-eliminated', playerId: pid, name: ps.name });
          }
        }
      }
    }
  }
  for (let y = ring; y < BM_ROWS - ring; y++) {
    for (const x of [ring, BM_COLS - 1 - ring]) {
      if (y >= 0 && y < BM_ROWS && x >= 0 && x < BM_COLS && bm.grid[y][x] !== 1) {
        bm.grid[y][x] = 1;
        for (const [pid, ps] of Object.entries(bm.players)) {
          if (ps.alive && ps.x === x && ps.y === y) {
            ps.alive = false;
            events.push({ type: 'bm-player-eliminated', playerId: pid, name: ps.name });
          }
        }
      }
    }
  }
  events.push({ type: 'bm-shrink', ring: bm.shrinkRing, grid: bm.grid });
}

function bmCheckRoundEnd(room) {
  const bm = room.bomberman;
  if (!bm || !bm.active || !bm.roundActive) return;
  const alive = Object.entries(bm.players).filter(([, ps]) => ps.alive && !ps.disconnected);
  if (alive.length > 1) return;

  bm.roundActive = false;
  if (bm.tickInterval) { clearInterval(bm.tickInterval); bm.tickInterval = null; }

  const winnerId = alive.length === 1 ? alive[0][0] : null;
  if (winnerId) bm.roundWins[winnerId] = (bm.roundWins[winnerId] || 0) + 1;

  broadcastRoom(room.id, {
    type: 'bm-round-over',
    winnerId, winnerName: winnerId ? bm.players[winnerId].name : null,
    roundWins: bm.roundWins, round: bm.currentRound,
  });

  // Check match over
  if (winnerId && bm.roundWins[winnerId] >= BM_WINS_NEEDED) {
    setTimeout(() => {
      if (!room.bomberman?.active) return;
      room.bomberman.active = false;
      room.status = 'waiting';
      broadcastRoom(room.id, {
        type: 'bm-match-over',
        winnerId, winnerName: bm.players[winnerId].name,
        roundWins: bm.roundWins,
      });
      broadcastLobby();
    }, BM_BETWEEN_ROUNDS);
  } else {
    // Next round
    bm.currentRound++;
    setTimeout(() => {
      if (!room.bomberman?.active) return;
      bmStartRound(room);
    }, BM_BETWEEN_ROUNDS);
  }
}


// ── Bomberman Bot AI ────────────────────────────────────────────────

const BM_BOT_BASE_INTERVAL_MS = 320; // ms between bot moves at speed level 0

function bmTickBots(room) {
  const bm = room.bomberman;
  const now = Date.now();
  for (const [pid, ps] of Object.entries(bm.players)) {
    if (!ps.isBot || !ps.alive) continue;
    if ((ps.botNextMoveAt || 0) > now) continue;
    const speedInterval = Math.max(100, BM_BOT_BASE_INTERVAL_MS - (ps.speedLevel || 0) * 60);
    ps.botNextMoveAt = now + speedInterval;
    bmBotDecide(room, pid);
  }
}

function bmBotDecide(room, botId) {
  const bm = room.bomberman;
  const ps = bm.players[botId];
  if (!ps || !ps.alive) return;
  const now = Date.now();

  // ── Pick up powerup if standing on one ──────────────────────────
  const puKey = ps.y + ',' + ps.x;
  if (bm.powerupsOnFloor[puKey]) {
    const ptype = bm.powerupsOnFloor[puKey];
    delete bm.powerupsOnFloor[puKey];
    bmApplyPowerup(ps, ptype, now);
  }

  // ── 1. Build danger map (bombs with <2500ms fuse) ──────────────
  const dangerMap = new Set();
  for (const b of bm.bombs) {
    const fuseLeft = b.remote ? Infinity : (b.detonateAt - now);
    if (fuseLeft > 2500) continue;
    bmBotBlastCells(bm, b.x, b.y, b.radius).forEach(c => dangerMap.add(c.x + ',' + c.y));
  }

  // ── 2. FLEE if currently in danger ─────────────────────────────
  if (dangerMap.has(ps.x + ',' + ps.y)) {
    const safeCell = bmBotFindSafeCell(bm, ps.x, ps.y, dangerMap);
    if (safeCell) {
      const step = bmBotNextStep(bm, ps.x, ps.y, safeCell.x, safeCell.y, dangerMap, false);
      if (step) { ps.x = step.x; ps.y = step.y; ps.facingDir = step.dir; }
    }
    return;
  }

  // ── 2.5. Handle remote detonation ability ──────────────────────
  // Remote bombs have Infinity fuse so they never appear in dangerMap.
  // The bot must: (a) flee its own blast zone before detonating, (b) detonate once safe.
  if (ps.ability === 'remote') {
    const myRemoteBombs = bm.bombs.filter(b => b.ownerId === botId && b.remote);
    if (myRemoteBombs.length > 0) {
      const remoteDanger = new Set();
      for (const rb of myRemoteBombs) {
        bmBotBlastCells(bm, rb.x, rb.y, rb.radius).forEach(c => remoteDanger.add(c.x + ',' + c.y));
      }
      if (remoteDanger.has(ps.x + ',' + ps.y)) {
        // Still inside own blast zone — move to safety first
        const safeCell = bmBotFindSafeCell(bm, ps.x, ps.y, remoteDanger);
        if (safeCell) {
          const step = bmBotNextStep(bm, ps.x, ps.y, safeCell.x, safeCell.y, remoteDanger, false);
          if (step) { ps.x = step.x; ps.y = step.y; ps.facingDir = step.dir; }
        }
        return;
      }
      // Bot is clear — detonate (destroys walls and/or hits enemies in blast zone)
      bmUseAbility(room, botId);
      return;
    }
  }

  const activeBombs = bm.bombs.filter(b => b.ownerId === botId).length;
  const canBomb = activeBombs < ps.bombMax && !bm.bombs.some(b => b.x === ps.x && b.y === ps.y);

  // ── 3. BOMB if enemy is directly in blast range ─────────────────
  if (canBomb) {
    const blastCells = bmBotBlastCells(bm, ps.x, ps.y, ps.bombRadius);
    const hitsEnemy = blastCells.some(c =>
      Object.entries(bm.players).some(([epid, ep]) => epid !== botId && ep.alive && ep.x === c.x && ep.y === c.y)
    );
    if (hitsEnemy) {
      const futureDanger = new Set(dangerMap);
      blastCells.forEach(c => futureDanger.add(c.x + ',' + c.y));
      const escape = bmBotFindSafeCell(bm, ps.x, ps.y, futureDanger);
      if (escape) {
        bmPlaceBomb(room, botId);
        const step = bmBotNextStep(bm, ps.x, ps.y, escape.x, escape.y, futureDanger, false);
        if (step) { ps.x = step.x; ps.y = step.y; ps.facingDir = step.dir; }
        return;
      }
    }
  }

  // ── 4. Pick target: nearby powerup on open path, else nearest enemy ──
  let target = null;
  let bestDist = Infinity;
  for (const [key] of Object.entries(bm.powerupsOnFloor)) {
    const [ky, kx] = key.split(',').map(Number);
    const d = Math.abs(kx - ps.x) + Math.abs(ky - ps.y);
    if (d < 5 && d < bestDist) { bestDist = d; target = { x: kx, y: ky }; }
  }
  if (!target) {
    for (const [epid, ep] of Object.entries(bm.players)) {
      if (epid === botId || !ep.alive) continue;
      const d = Math.abs(ep.x - ps.x) + Math.abs(ep.y - ps.y);
      if (d < bestDist) { bestDist = d; target = { x: ep.x, y: ep.y }; }
    }
  }
  if (!target) return;

  // ── Navigation danger: all active bomb blast zones (any fuse), not just urgent ──
  // dangerMap only covers <2500ms fuse, so without navDanger the bot happily
  // walks back into the blast zone of its freshly placed bomb every tick.
  const navDanger = new Set(dangerMap);
  for (const b of bm.bombs) {
    bmBotBlastCells(bm, b.x, b.y, b.radius).forEach(c => navDanger.add(c.x + ',' + c.y));
  }

  // ── 5. Try direct floor-only path first ───────────────────────
  const directStep = bmBotNextStep(bm, ps.x, ps.y, target.x, target.y, navDanger, true);
  if (directStep) {
    ps.x = directStep.x; ps.y = directStep.y; ps.facingDir = directStep.dir;
    return;
  }

  // ── 6. No open path — wall-passthrough BFS to find direction ──
  // This finds the shortest path treating soft walls as passable, then:
  //   • If next cell is a soft wall → bomb it (and flee) to create a corridor
  //   • If next cell is floor → move there (longer detour around walls)
  const wallStep = bmBotPathThroughWalls(bm, ps.x, ps.y, target.x, target.y);
  if (!wallStep) return;

  if (wallStep.isWall) {
    // The soft wall is directly in our way — bomb it if we can escape
    if (canBomb) {
      const blastCells = bmBotBlastCells(bm, ps.x, ps.y, ps.bombRadius);
      const hitsWall = blastCells.some(c => bm.grid[c.y][c.x] === 2);
      if (hitsWall) {
        const futureDanger = new Set(dangerMap);
        blastCells.forEach(c => futureDanger.add(c.x + ',' + c.y));
        const escape = bmBotFindSafeCell(bm, ps.x, ps.y, futureDanger);
        if (escape) {
          bmPlaceBomb(room, botId);
          const step = bmBotNextStep(bm, ps.x, ps.y, escape.x, escape.y, futureDanger, false);
          if (step) { ps.x = step.x; ps.y = step.y; ps.facingDir = step.dir; }
          return;
        }
      }
    }
    // Can't bomb right now — face the wall and wait for bomb cooldown
    ps.facingDir = wallStep.dir;
  } else {
    // Detour through floor cells — only move if the cell is not inside a bomb blast zone
    if (!navDanger.has(wallStep.x + ',' + wallStep.y)) {
      ps.x = wallStep.x; ps.y = wallStep.y; ps.facingDir = wallStep.dir;
    } else {
      ps.facingDir = wallStep.dir; // face the direction but wait for blast to clear
    }
  }
}

// BFS that passes through soft walls (treats them as floor for planning).
// Returns the first step info including isWall flag.
function bmBotPathThroughWalls(bm, startX, startY, goalX, goalY) {
  if (startX === goalX && startY === goalY) return null;
  const visited = new Map([[startX + ',' + startY, null]]);
  const queue = [{ x: startX, y: startY }];
  while (queue.length) {
    const cur = queue.shift();
    if (cur.x === goalX && cur.y === goalY) {
      let node = cur;
      let prev = visited.get(node.x + ',' + node.y);
      while (prev !== null) {
        const pp = visited.get(prev.x + ',' + prev.y);
        if (pp === null) {
          const dx = node.x - startX, dy = node.y - startY;
          const dir = dx === 1 ? 'right' : dx === -1 ? 'left' : dy === 1 ? 'down' : 'up';
          const isWall = bm.grid[node.y][node.x] === 2;
          return { x: node.x, y: node.y, dir, isWall };
        }
        node = prev; prev = pp;
      }
      return null;
    }
    for (const [ddx, ddy] of [[0,-1],[0,1],[-1,0],[1,0]]) {
      const nx = cur.x + ddx, ny = cur.y + ddy;
      const k = nx + ',' + ny;
      if (visited.has(k)) continue;
      if (nx < 0 || nx >= BM_COLS || ny < 0 || ny >= BM_ROWS) continue;
      if (bm.grid[ny][nx] === 1) continue; // hard walls always block
      visited.set(k, cur);
      queue.push({ x: nx, y: ny });
    }
  }
  return null;
}

function bmBotBlastCells(bm, bx, by, radius) {
  const cells = [{ x: bx, y: by }];
  for (const [dx, dy] of [[0,-1],[0,1],[-1,0],[1,0]]) {
    for (let i = 1; i <= radius; i++) {
      const nx = bx + dx * i, ny = by + dy * i;
      if (nx < 0 || nx >= BM_COLS || ny < 0 || ny >= BM_ROWS) break;
      if (bm.grid[ny][nx] === 1) break;
      cells.push({ x: nx, y: ny });
      if (bm.grid[ny][nx] === 2) break;
    }
  }
  return cells;
}

function bmBotCanStep(bm, nx, ny) {
  if (nx < 0 || nx >= BM_COLS || ny < 0 || ny >= BM_ROWS) return false;
  if (bm.grid[ny][nx] !== 0) return false;
  if (bm.bombs.some(b => b.x === nx && b.y === ny)) return false;
  return true;
}

// BFS: find nearest reachable cell NOT in dangerMap (excluding start)
function bmBotFindSafeCell(bm, startX, startY, dangerMap) {
  const visited = new Set([startX + ',' + startY]);
  const queue = [{ x: startX, y: startY }];
  while (queue.length) {
    const { x, y } = queue.shift();
    if (!dangerMap.has(x + ',' + y) && (x !== startX || y !== startY)) return { x, y };
    for (const [dx, dy] of [[0,-1],[0,1],[-1,0],[1,0]]) {
      const nx = x + dx, ny = y + dy;
      const k = nx + ',' + ny;
      if (visited.has(k) || !bmBotCanStep(bm, nx, ny)) continue;
      visited.add(k);
      queue.push({ x: nx, y: ny });
    }
  }
  return null;
}

// BFS path: return {x, y, dir} of first step from start toward (goalX, goalY)
function bmBotNextStep(bm, startX, startY, goalX, goalY, dangerMap, avoidDanger) {
  const visited = new Map([[startX + ',' + startY, null]]);
  const queue = [{ x: startX, y: startY }];
  while (queue.length) {
    const cur = queue.shift();
    if (cur.x === goalX && cur.y === goalY) {
      // Trace back to find the first step
      let node = cur;
      let prev = visited.get(node.x + ',' + node.y);
      while (prev !== null) {
        const pp = visited.get(prev.x + ',' + prev.y);
        if (pp === null) {
          // prev is start — node is the first step
          const dx = node.x - startX, dy = node.y - startY;
          return { x: node.x, y: node.y, dir: dx === 1 ? 'right' : dx === -1 ? 'left' : dy === 1 ? 'down' : 'up' };
        }
        node = prev;
        prev = pp;
      }
      return null; // start === goal
    }
    for (const [dx, dy] of [[0,-1],[0,1],[-1,0],[1,0]]) {
      const nx = cur.x + dx, ny = cur.y + dy;
      const k = nx + ',' + ny;
      if (visited.has(k)) continue;
      if (!bmBotCanStep(bm, nx, ny)) continue;
      if (avoidDanger && dangerMap.has(k)) continue;
      visited.set(k, cur);
      queue.push({ x: nx, y: ny });
    }
  }
  return null;
}

// ═══════════════════════════════════════════════════════════════════
//  MINESWEEPER HELPERS
// ═══════════════════════════════════════════════════════════════════

function msStartGame(room, size, density, timeLimit) {
  const totalCells = size * size;
  const mineCount = Math.floor(totalCells * density / 100);
  const board = [];
  for (let r = 0; r < size; r++) {
    const row = [];
    for (let c = 0; c < size; c++) {
      row.push({ mine: false, adjacent: 0, revealed: false, revealedBy: null, flaggedBy: null, trap: null, decoy: null });
    }
    board.push(row);
  }
  // Mines placed after first click
  const players = {};
  let colorIdx = 0;
  for (const [pid, p] of room.players) {
    players[pid] = {
      name: p.name, colorIdx: colorIdx++,
      score: 0, flags: 10, charges: 0,
      stunUntil: 0, shield: false, frenzy: false, frenzyUntil: 0,
      targeting: null, pointsAccum: 0,
    };
  }

  room.minesweeper = {
    active: true, board, size, mineCount, density,
    minesPlaced: false, players,
    totalSafe: totalCells - mineCount,
    revealedCount: 0,
    timeLimit: timeLimit * 60 * 1000,
    startedAt: Date.now(),
    timer: null,
  };
  room.status = 'playing';
  broadcastLobby();

  const playersInfo = {};
  for (const [pid, ps] of Object.entries(players)) {
    playersInfo[pid] = { name: ps.name, colorIdx: ps.colorIdx, score: 0, flags: 10, charges: 0 };
  }
  broadcastRoom(room.id, {
    type: 'ms-start', size, mineCount, density,
    players: playersInfo, timeLimit: room.minesweeper.timeLimit,
  });

  // Set time limit
  room.minesweeper.timer = setTimeout(() => msEndGame(room), room.minesweeper.timeLimit);
  log('info', 'ms-start', { roomId: room.id, size, density, timeLimit, players: Object.keys(players).length });
}

function msPlaceMines(ms, safeR, safeC) {
  const positions = [];
  for (let r = 0; r < ms.size; r++) {
    for (let c = 0; c < ms.size; c++) {
      if (Math.abs(r - safeR) <= 1 && Math.abs(c - safeC) <= 1) continue;
      positions.push([r, c]);
    }
  }
  // Shuffle and pick
  for (let i = positions.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [positions[i], positions[j]] = [positions[j], positions[i]];
  }
  const count = Math.min(ms.mineCount, positions.length);
  for (let i = 0; i < count; i++) {
    const [r, c] = positions[i];
    ms.board[r][c].mine = true;
  }
  // Calculate adjacency
  for (let r = 0; r < ms.size; r++) {
    for (let c = 0; c < ms.size; c++) {
      if (ms.board[r][c].mine) continue;
      let adj = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue;
          const nr = r + dr, nc = c + dc;
          if (nr >= 0 && nr < ms.size && nc >= 0 && nc < ms.size && ms.board[nr][nc].mine) adj++;
        }
      }
      ms.board[r][c].adjacent = adj;
    }
  }
  ms.minesPlaced = true;
}

function msRevealCell(room, pid, r, c) {
  const ms = room.minesweeper;
  const msp = ms.players[pid];
  if (!msp) return;
  const now = Date.now();
  if (msp.stunUntil > now) return;
  const cell = ms.board[r][c];
  if (cell.revealed) return;
  if (cell.flaggedBy) return;

  if (!ms.minesPlaced) msPlaceMines(ms, r, c);

  // Check for decoy trap
  if (cell.decoy && cell.decoy !== pid) {
    cell.decoy = null;
    msp.stunUntil = now + 4000;
    broadcastRoom(room.id, { type: 'ms-trap-triggered', playerId: pid, row: r, col: c, stunUntil: msp.stunUntil });
    return;
  }

  // Check for planted trap on revealed cell
  if (cell.trap && cell.trap !== pid && cell.revealed) {
    cell.trap = null;
    msp.stunUntil = now + 4000;
    broadcastRoom(room.id, { type: 'ms-trap-triggered', playerId: pid, row: r, col: c, stunUntil: msp.stunUntil });
    return;
  }

  if (cell.mine) {
    // Hit mine
    msp.score -= 5;
    msp.stunUntil = now + (msp.frenzy && msp.frenzyUntil > now ? 0 : (msp.shield ? 0 : 4000));
    if (msp.shield) {
      msp.shield = false;
      msp.stunUntil = 0;
    }
    cell.revealed = true;
    cell.revealedBy = pid;
    broadcastRoom(room.id, {
      type: 'ms-mine-hit', playerId: pid, row: r, col: c,
      score: msp.score, stunUntil: msp.stunUntil,
    });
    msCheckEnd(room);
    return;
  }

  // Safe cell — flood fill if 0
  const revealed = [];
  const stack = [[r, c]];
  while (stack.length > 0) {
    const [cr, cc] = stack.pop();
    if (cr < 0 || cr >= ms.size || cc < 0 || cc >= ms.size) continue;
    const cl = ms.board[cr][cc];
    if (cl.revealed || cl.mine || cl.flaggedBy) continue;
    cl.revealed = true;
    cl.revealedBy = pid;
    ms.revealedCount++;
    msp.score++;
    msp.pointsAccum++;
    revealed.push({ row: cr, col: cc, adjacent: cl.adjacent });
    if (cl.adjacent === 0) {
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue;
          stack.push([cr + dr, cc + dc]);
        }
      }
    }
  }

  // Award charges: 1 per 10 points accumulated
  while (msp.pointsAccum >= 10) {
    msp.pointsAccum -= 10;
    if (msp.charges < 3) msp.charges++;
  }

  broadcastRoom(room.id, {
    type: 'ms-revealed', playerId: pid, cells: revealed,
    score: msp.score, charges: msp.charges,
  });

  msCheckEnd(room);
}

function msApplyInstantPowerup(room, pid, ptype) {
  const ms = room.minesweeper;
  const msp = ms.players[pid];
  if (msp.charges <= 0) return;
  msp.charges--;

  if (ptype === 'shield') {
    msp.shield = true;
    const p = room.players.get(pid);
    if (p) send(p.ws, { type: 'ms-powerup-applied', powerup: 'shield', charges: msp.charges });
  } else if (ptype === 'scanner') {
    // Reveal 3 random mine locations to this player only
    const mines = [];
    for (let r = 0; r < ms.size; r++) {
      for (let c = 0; c < ms.size; c++) {
        if (ms.board[r][c].mine && !ms.board[r][c].revealed) mines.push({ row: r, col: c });
      }
    }
    // Shuffle and take 3
    for (let i = mines.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [mines[i], mines[j]] = [mines[j], mines[i]];
    }
    const revealed = mines.slice(0, 3);
    const p = room.players.get(pid);
    if (p) send(p.ws, { type: 'ms-scanner', mines: revealed, duration: 5000, charges: msp.charges });
  } else if (ptype === 'frenzy') {
    msp.frenzy = true;
    msp.frenzyUntil = Date.now() + 6000;
    msp.shield = true; // frenzy includes stun immunity
    const p = room.players.get(pid);
    if (p) send(p.ws, { type: 'ms-frenzy', until: msp.frenzyUntil, charges: msp.charges });
    broadcastRoom(room.id, { type: 'ms-player-frenzy', playerId: pid, until: msp.frenzyUntil });
  }

  broadcastRoom(room.id, { type: 'ms-score-update', playerId: pid, score: msp.score, charges: msp.charges, shield: msp.shield });
}

function msUsePowerupTarget(room, pid, r, c) {
  const ms = room.minesweeper;
  const msp = ms.players[pid];
  if (!msp || msp.charges <= 0) { msp.targeting = null; return; }
  const ptype = msp.targeting;
  msp.targeting = null;
  msp.charges--;

  if (ptype === 'reveal') {
    // Safely reveal 3x3 area, mines stay hidden but flash for player
    const revealed = [];
    const minesInArea = [];
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        const nr = r + dr, nc = c + dc;
        if (nr < 0 || nr >= ms.size || nc < 0 || nc >= ms.size) continue;
        const cl = ms.board[nr][nc];
        if (cl.revealed) continue;
        if (cl.mine) {
          minesInArea.push({ row: nr, col: nc });
          continue;
        }
        cl.revealed = true;
        cl.revealedBy = pid;
        ms.revealedCount++;
        msp.score++;
        msp.pointsAccum++;
        revealed.push({ row: nr, col: nc, adjacent: cl.adjacent });
      }
    }
    while (msp.pointsAccum >= 10) { msp.pointsAccum -= 10; if (msp.charges < 3) msp.charges++; }
    broadcastRoom(room.id, { type: 'ms-revealed', playerId: pid, cells: revealed, score: msp.score, charges: msp.charges });
    const p = room.players.get(pid);
    if (p && minesInArea.length > 0) send(p.ws, { type: 'ms-reveal-mines-flash', mines: minesInArea, duration: 3000 });
  } else if (ptype === 'magnet') {
    // Place decoy trap
    const cl = ms.board[r][c];
    if (!cl.revealed) {
      cl.decoy = pid;
      const p = room.players.get(pid);
      if (p) send(p.ws, { type: 'ms-decoy-placed', row: r, col: c, charges: msp.charges });
    }
  } else if (ptype === 'trap') {
    // Plant trap on revealed safe cell
    const cl = ms.board[r][c];
    if (cl.revealed && !cl.mine) {
      cl.trap = pid;
      const p = room.players.get(pid);
      if (p) send(p.ws, { type: 'ms-trap-placed', row: r, col: c, charges: msp.charges });
    }
  }

  broadcastRoom(room.id, { type: 'ms-score-update', playerId: pid, score: msp.score, charges: msp.charges, shield: msp.shield });
  msCheckEnd(room);
}

function msCheckEnd(room) {
  const ms = room.minesweeper;
  if (!ms || !ms.active) return;
  if (ms.revealedCount >= ms.totalSafe) {
    msEndGame(room);
  }
}

function msEndGame(room) {
  const ms = room.minesweeper;
  if (!ms || !ms.active) return;
  ms.active = false;
  if (ms.timer) { clearTimeout(ms.timer); ms.timer = null; }
  room.status = 'waiting';

  // Calculate final scores — correct flags bonus, incorrect flag penalty
  const flagResults = {};
  for (let r = 0; r < ms.size; r++) {
    for (let c = 0; c < ms.size; c++) {
      const cl = ms.board[r][c];
      if (cl.flaggedBy) {
        const pid = cl.flaggedBy;
        if (!flagResults[pid]) flagResults[pid] = { correct: 0, incorrect: 0 };
        if (cl.mine) {
          flagResults[pid].correct++;
          if (ms.players[pid]) ms.players[pid].score += 3;
        } else {
          flagResults[pid].incorrect++;
          if (ms.players[pid]) ms.players[pid].score -= 2;
        }
      }
    }
  }

  // Find winner
  let winnerId = null, bestScore = -Infinity;
  for (const [pid, ps] of Object.entries(ms.players)) {
    if (ps.score > bestScore) { bestScore = ps.score; winnerId = pid; }
  }

  // Reveal all mines
  const mines = [];
  for (let r = 0; r < ms.size; r++) {
    for (let c = 0; c < ms.size; c++) {
      if (ms.board[r][c].mine) mines.push({ row: r, col: c });
    }
  }

  const finalScores = {};
  for (const [pid, ps] of Object.entries(ms.players)) {
    finalScores[pid] = { name: ps.name, score: ps.score, colorIdx: ps.colorIdx, flagResults: flagResults[pid] || { correct: 0, incorrect: 0 } };
  }

  broadcastRoom(room.id, {
    type: 'ms-game-over',
    winnerId, winnerName: winnerId ? ms.players[winnerId].name : null,
    finalScores, mines, flagResults,
  });
  broadcastLobby();
}

// ── Barricade (Malefiz) helpers ──────────────────────────────────

// ── Barricade v2 (Quoridor-style) helpers ──────────────────────────
const BAR2_GRID = 9, BAR2_MAX_WALLS = 10;
const BAR2_DIRS = [[0,1],[0,-1],[1,0],[-1,0]];

function startBarricade2(room) {
  const playerIds = [...room.players.keys()].slice(0, 2);
  const names = playerIds.map(pid => room.players.get(pid)?.name || 'Player');
  const bar = {
    active: true,
    players: [
      { id: playerIds[0], row: 0, col: 4, wallsLeft: BAR2_MAX_WALLS, goalRow: BAR2_GRID - 1 },
      { id: playerIds[1], row: BAR2_GRID - 1, col: 4, wallsLeft: BAR2_MAX_WALLS, goalRow: 0 }
    ],
    walls: [],
    turnOrder: playerIds,
    turnIdx: 0,
  };
  room.barricade = bar;
  room.status = 'playing';
  broadcastLobby();
  for (const [pid, p] of room.players) {
    const yourIdx = pid === playerIds[0] ? 0 : pid === playerIds[1] ? 1 : -1;
    send(p.ws, {
      type: 'bar2-start',
      yourIdx,
      players: [
        { name: names[0], row: bar.players[0].row, col: bar.players[0].col, wallsLeft: bar.players[0].wallsLeft, goalRow: bar.players[0].goalRow },
        { name: names[1], row: bar.players[1].row, col: bar.players[1].col, wallsLeft: bar.players[1].wallsLeft, goalRow: bar.players[1].goalRow }
      ],
      walls: [],
      currentPlayer: 0,
    });
  }
  log('info', 'bar2-start', { roomId: room.id, players: names });
}

function bar2AdvanceTurn(bar) {
  bar.turnIdx = 1 - bar.turnIdx;
}

function bar2CanPass(walls, r1, c1, r2, c2) {
  for (const w of walls) {
    if (w.type === 'h') {
      if (r2 === r1 + 1 && c1 === c2 && w.r === r1 && (w.c === c1 || w.c === c1 - 1)) return false;
      if (r2 === r1 - 1 && c1 === c2 && w.r === r1 - 1 && (w.c === c1 || w.c === c1 - 1)) return false;
    }
    if (w.type === 'v') {
      if (c2 === c1 + 1 && r1 === r2 && w.c === c1 && (w.r === r1 || w.r === r1 - 1)) return false;
      if (c2 === c1 - 1 && r1 === r2 && w.c === c1 - 1 && (w.r === r1 || w.r === r1 - 1)) return false;
    }
  }
  return true;
}

function bar2GetValidMoves(bar, pidx) {
  const p = bar.players[pidx], opp = bar.players[1 - pidx], moves = [];
  for (const [dr, dc] of BAR2_DIRS) {
    const nr = p.row + dr, nc = p.col + dc;
    if (nr < 0 || nr >= BAR2_GRID || nc < 0 || nc >= BAR2_GRID) continue;
    if (!bar2CanPass(bar.walls, p.row, p.col, nr, nc)) continue;
    if (nr === opp.row && nc === opp.col) {
      const jr = nr + dr, jc = nc + dc;
      if (jr >= 0 && jr < BAR2_GRID && jc >= 0 && jc < BAR2_GRID && bar2CanPass(bar.walls, nr, nc, jr, jc)) {
        moves.push({ row: jr, col: jc });
      } else {
        for (const [dr2, dc2] of BAR2_DIRS) {
          if (dr2 === -dr && dc2 === -dc) continue;
          const sr = nr + dr2, sc = nc + dc2;
          if (sr < 0 || sr >= BAR2_GRID || sc < 0 || sc >= BAR2_GRID) continue;
          if (sr === p.row && sc === p.col) continue;
          if (!bar2CanPass(bar.walls, nr, nc, sr, sc)) continue;
          moves.push({ row: sr, col: sc });
        }
      }
    } else {
      moves.push({ row: nr, col: nc });
    }
  }
  return moves;
}

function bar2Bfs(walls, sr, sc, goalRow) {
  const visited = new Set();
  const queue = [[sr, sc]];
  visited.add(sr * BAR2_GRID + sc);
  while (queue.length > 0) {
    const [r, c] = queue.shift();
    if (r === goalRow) return true;
    for (const [dr, dc] of BAR2_DIRS) {
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nr >= BAR2_GRID || nc < 0 || nc >= BAR2_GRID) continue;
      if (visited.has(nr * BAR2_GRID + nc)) continue;
      if (!bar2CanPass(walls, r, c, nr, nc)) continue;
      visited.add(nr * BAR2_GRID + nc);
      queue.push([nr, nc]);
    }
  }
  return false;
}

function bar2IsWallValid(bar, type, r, c) {
  if (r < 0 || r >= BAR2_GRID - 1 || c < 0 || c >= BAR2_GRID - 1) return false;
  for (const w of bar.walls) {
    if (w.type === type && w.r === r && w.c === c) return false;
    if (w.type !== type && w.r === r && w.c === c) return false;
    if (w.type === 'h' && type === 'h' && w.r === r && Math.abs(w.c - c) === 1) return false;
    if (w.type === 'v' && type === 'v' && w.c === c && Math.abs(w.r - r) === 1) return false;
  }
  return true;
}

function bar2WouldBlock(bar, type, r, c) {
  const testWalls = [...bar.walls, { type, r, c }];
  for (let i = 0; i < 2; i++) {
    if (!bar2Bfs(testWalls, bar.players[i].row, bar.players[i].col, bar.players[i].goalRow)) return true;
  }
  return false;
}

// ── Tower Defense ────────────────────────────────────────────────
const TD_COLS = 20, TD_ROWS = 15;
const TD_TICK_MS = 50;            // 20 ticks/sec
const TD_COUNTDOWN_MS = 3000;
const TD_SEND_REBATE = 5;
// Defaults (game modes override these)
const TD_PREP_MS = 15000;
const TD_FIRST_PREP_MS = 12000;
const TD_START_GOLD = 150;
const TD_START_HP = 20;
const TD_INCOME = 10;
const TD_INCOME_INTERVAL = 5000;
const TD_WAVE_CLEAR_BONUS = 20;

// ── Bot AI ────────────────────────────────────────────────────────────────────
const TD_BOT_NAMES    = ['Alaric','Seraph','Kira','Dex','Voss','Nyx','Colt','Zeta'];
const TD_BOT_THINK_MS = 1800;   // base ms between decisions
const TD_BOT_JITTER   = 1600;   // extra random ms added — total think gap 1.8s–3.4s

// Six personality archetypes; one is picked at match-start and noised ± 0.1
const TD_BOT_ARCHETYPES = [
  { name:'Rusher',    aggression:0.88, thrift:0.15, upgradeWeight:0.28 },
  { name:'Fortifier', aggression:0.22, thrift:0.42, upgradeWeight:0.82 },
  { name:'Economist', aggression:0.38, thrift:0.78, upgradeWeight:0.52 },
  { name:'Balanced',  aggression:0.52, thrift:0.44, upgradeWeight:0.56 },
  { name:'Blitzer',   aggression:0.92, thrift:0.08, upgradeWeight:0.22 },
  { name:'Turtle',    aggression:0.12, thrift:0.68, upgradeWeight:0.78 },
];

// Score every buildable cell for every affordable tower — returns { score, type, x, y }
function tdBotBestBuild(td, lane) {
  const rng = Math.random;
  // Sample candidate tiles (human-like: don't exhaustively search the map)
  const sampleN = 30 + Math.floor(rng() * 25);
  const cells = [];
  for (let i = 0; i < sampleN; i++) {
    const x = 1 + Math.floor(rng() * (TD_COLS - 2));
    const y = 1 + Math.floor(rng() * (TD_ROWS - 2));
    if (tdIsBuildable(td, x, y) && !lane.towers.some(t => t.x === x && t.y === y)) cells.push({x, y});
  }
  if (!cells.length) return null;

  const existTypes = new Set(lane.towers.map(t => t.type));
  let best = null, bestScore = 0;

  for (const [type, def] of Object.entries(TD_TOWERS)) {
    if (lane.gold < def.levels[0].cost) continue;
    const range = def.levels[0].range;
    const variety = existTypes.has(type) ? 0.7 : 1.2; // reward diversification

    for (const {x, y} of cells) {
      let coverage = 0, maxLate = 0;
      for (let i = 0; i < td.path.length; i++) {
        const p = td.path[i];
        const d = Math.sqrt((p.x - x) ** 2 + (p.y - y) ** 2);
        if (d <= range) { coverage++; maxLate = Math.max(maxLate, i / td.pathLen); }
      }
      if (!coverage) continue;
      const score = coverage * (0.55 + maxLate * 1.45) * variety * (0.82 + rng() * 0.36);
      if (score > bestScore) { bestScore = score; best = { type, x, y }; }
    }
  }
  return bestScore > 0 ? { score: bestScore, ...best } : null;
}

// Score the best upgrade available — returns { score, towerId } or null
function tdBotBestUpgrade(td, lane) {
  let best = null, bestScore = 0;
  for (const tower of lane.towers) {
    const def = TD_TOWERS[tower.type];
    if (tower.level >= def.levels.length) continue;
    const cost = def.levels[tower.level].cost;
    if (lane.gold < cost) continue;
    // Efficiency: kills earned per gold invested, with level-depth bonus
    const eff = (tower.kills || 0) / Math.max(1, tower.invested);
    const score = (eff * 800 + 1) * (1 + 0.25 * tower.level) * (0.75 + Math.random() * 0.5);
    if (score > bestScore) { bestScore = score; best = { score, towerId: tower.id }; }
  }
  return best;
}

// Best perk to buy — returns { score, towerId, perkId } or null
function tdBotBestPerk(td, lane) {
  let best = null, bestScore = 0;
  for (const tower of lane.towers) {
    for (const perk of (TD_PERKS[tower.type] || [])) {
      if ((tower.perks || []).includes(perk.id)) continue;
      if (lane.gold < perk.cost) continue;
      // Perks valued more on high-kill towers; scaled by wave progress
      const score = ((tower.kills || 0) + 5) / perk.cost * (0.8 + Math.random() * 0.4);
      if (score > bestScore) { bestScore = score; best = { score, towerId: tower.id, perkId: perk.id }; }
    }
  }
  return best;
}

// Main bot think function — called from tdTick at throttled intervals
function tdBotThink(room) {
  const td = room.td;
  const pid = td.botId;
  const lane = td.lanes[pid];
  if (!lane || !lane.alive) return;
  const now = Date.now();
  if (now < (td.botNextThink || 0)) return;

  // Irregular human-like think cadence
  td.botNextThink = now + TD_BOT_THINK_MS + Math.floor(Math.random() * TD_BOT_JITTER);

  // 13% hesitation — bot "thinks" but doesn't act this tick
  if (Math.random() < 0.13) return;

  const p = td.botPersonality;

  // ── Always check sending during wave ──
  if (lane.phase === 'wave') {
    let bestPkg = -1;
    for (let i = 0; i < TD_SEND_PACKAGES.length; i++) if (lane.sendMeter >= TD_SEND_PACKAGES[i].pts) bestPkg = i;
    if (bestPkg >= 0) {
      // Aggression roll: aggressive bots send at lower thresholds
      const rollNeeded = (1 - p.aggression) * 0.75; // 0=always send, 0.75=rarely send
      if (Math.random() > rollNeeded) {
        const targets = td.order.filter(q => q !== pid && td.lanes[q] && td.lanes[q].alive);
        if (targets.length) {
          const tgt = targets[Math.floor(Math.random() * targets.length)];
          tdSendEnemies(room, pid, bestPkg, tgt);
        }
      }
    }
  }

  // ── Gold threshold: thrifty bots wait for more gold before building ──
  const spendFloor = 100 + p.thrift * 250; // 100g (Blitzer) – 295g (Economist)
  if (lane.gold < spendFloor && lane.towers.length > 0) return;

  // ── Decide: build / upgrade / perk via noisy weighted comparison ──
  const build   = tdBotBestBuild(td, lane);
  const upgrade = tdBotBestUpgrade(td, lane);
  const perk    = (lane.wave >= 3) ? tdBotBestPerk(td, lane) : null;

  const bScore  = build   ? build.score   * (0.9 + Math.random() * 0.2)                      : 0;
  const uScore  = upgrade ? upgrade.score * (0.9 + Math.random() * 0.2) * (0.4 + p.upgradeWeight * 0.8) : 0;
  const pkScore = perk    ? perk.score    * (0.9 + Math.random() * 0.2) * (lane.wave / 8)     : 0;

  if (bScore <= 0 && uScore <= 0 && pkScore <= 0) return;

  if (uScore >= bScore && uScore >= pkScore && upgrade) {
    tdUpgradeTower(room, pid, upgrade.towerId);
  } else if (pkScore >= bScore && pkScore >= uScore && perk) {
    tdBuyPerk(room, pid, perk.towerId, perk.perkId);
  } else if (build) {
    tdPlaceTower(room, pid, build.type, build.x, build.y);
  }
}

// Expand orthogonal waypoints (each segment horizontal or vertical) into a full adjacent-cell path.
// ── Procedural path generator (seeded) ──────────────────────────────────────
// Zigzag bands with random turn depths, row gaps, and occasional short detours.
// Guaranteed: non-self-intersecting, all cells in-bounds, strictly adjacent.
function tdGenerateProceduralPath(seed) {
  let s = ((seed ^ 2463534242) >>> 0) || 1;
  function rng() { s ^= s << 13; s ^= s >> 17; s ^= s << 5; return (s >>> 0) / 4294967296; }
  function ri(a, b) { return a + Math.floor(rng() * (b - a + 1)); }

  const MX = TD_COLS - 2, MY = TD_ROWS - 2; // usable range 1..18, 1..13
  const out = [];
  const vis = new Set();
  function push(x, y) {
    const k = y * TD_COLS + x;
    if (x >= 1 && x <= MX && y >= 1 && y <= MY && !vis.has(k)) { out.push({x, y}); vis.add(k); return true; }
    return false;
  }

  let x = 1, y = ri(1, 3);
  push(x, y);
  let right = true;

  // Main band loop — each iteration does one horizontal run + vertical drop.
  // Randomised turn depth and row-gap guarantee non-self-intersecting paths.
  while (y < MY) {
    // How far to go this band (don't always reach the wall for variety)
    const tX = right ? ri(MX - 5, MX) : ri(1, 6);
    const dx = right ? 1 : -1;
    // Main horizontal run
    while (x !== tX) { x += dx; push(x, y); }
    // Vertical drop (random 1-4 rows)
    const drop = ri(1, Math.min(4, MY - y));
    for (let i = 0; i < drop; i++) { y++; push(x, y); }
    right = !right;
  }

  // Reach the bottom if not already there
  while (y < MY) { y++; push(x, y); }
  // Final horizontal to right side
  const fx = ri(MX - 4, MX);
  const fdx = x < fx ? 1 : -1;
  while (x !== fx) { x += fdx; push(x, y); }

  return out;
}

function tdExpand(waypoints) {
  const path = [{ x: waypoints[0].x, y: waypoints[0].y }];
  for (let i = 1; i < waypoints.length; i++) {
    const a = waypoints[i - 1], b = waypoints[i];
    const dx = Math.sign(b.x - a.x), dy = Math.sign(b.y - a.y);
    let cx = a.x, cy = a.y;
    while (cx !== b.x || cy !== b.y) { cx += dx; cy += dy; path.push({ x: cx, y: cy }); }
  }
  return path;
}
function tdBuildSerpent() {
  const path = [];
  const bands = [1, 3, 5, 7, 9, 11, 13]; // 7 horizontal bands
  for (let i = 0; i < bands.length; i++) {
    const y = bands[i];
    if (i % 2 === 0) { for (let x = 1; x <= 18; x++) path.push({ x, y }); }
    else { for (let x = 18; x >= 1; x--) path.push({ x, y }); }
    if (i < bands.length - 1) { const x = (i % 2 === 0) ? 18 : 1; path.push({ x, y: y + 1 }); path.push({ x, y: y + 2 }); }
  }
  return path;
}

// ── Maps ── each a distinct enemy route. Entrance = path[0], base = last cell.
const TD_MAPS = {
  serpent:    { name: 'Serpentine', desc: 'Classic 7-band weave — balanced.', path: tdBuildSerpent() },
  switchback: { name: 'Switchback', desc: 'Long open lanes — snipers thrive.',
    path: tdExpand([{x:1,y:1},{x:18,y:1},{x:18,y:5},{x:1,y:5},{x:1,y:9},{x:18,y:9},{x:18,y:13},{x:1,y:13}]) },
  spiral:     { name: 'Spiral', desc: 'Coils inward to the core — splash heaven.',
    path: tdExpand([{x:1,y:1},{x:18,y:1},{x:18,y:13},{x:1,y:13},{x:1,y:3},{x:16,y:3},{x:16,y:11},{x:3,y:11},{x:3,y:5},{x:14,y:5},{x:14,y:9},{x:5,y:9},{x:5,y:7},{x:12,y:7}]) },
  labyrinth:  { name: 'Labyrinth', desc: 'Tight comb — slows & AoE shine.',
    path: tdExpand([{x:1,y:1},{x:1,y:13},{x:3,y:13},{x:3,y:1},{x:5,y:1},{x:5,y:13},{x:7,y:13},{x:7,y:1},{x:9,y:1},{x:9,y:13},{x:11,y:13},{x:11,y:1},{x:13,y:1},{x:13,y:13},{x:15,y:13},{x:15,y:1},{x:17,y:1},{x:17,y:13}]) },
  // Procedural maps (seeded — same layout each game)
  delta:      { name: 'Delta', desc: 'Procedural meander — organic river bends.',    path: tdGenerateProceduralPath(0x1A2B3C4D) },
  canyon:     { name: 'Canyon', desc: 'Procedural gorge — deep flanking corridors.', path: tdGenerateProceduralPath(0xDEADBEEF) },
  ruins:      { name: 'Ruins', desc: 'Procedural ruins — chaotic broken passages.', path: tdGenerateProceduralPath(0xC0FFEE42) },
  // Special: regenerated fresh every match
  random:     { name: 'Random', desc: 'New procedural maze every game!', path: [] /* overridden at match start */ },
};
const TD_MAP_KEYS = Object.keys(TD_MAPS);
const TD_PATH = TD_MAPS.serpent.path;        // default / back-compat
const TD_PATH_LEN = TD_PATH.length;
function tdPathSet(path) { return new Set(path.map(p => p.y * TD_COLS + p.x)); }

// ── Game modes ── each tweaks economy, pacing and enemy stats.
const TD_MODES = {
  classic:  { name:'Classic',      icon:'🏰', desc:'Standard survival. Build, defend, send.',
    startGold:150, startHp:20, income:10, incomeIntervalMs:5000, prepMs:15000, firstPrepMs:12000, hpMul:1,    speedMul:1,    rewardMul:1,    sendMul:1,   sizeMul:1,    clearBonus:20 },
  blitz:    { name:'Blitz',        icon:'⚡', desc:'Short prep, rapid waves, fat income.',
    startGold:210, startHp:20, income:16, incomeIntervalMs:4000, prepMs:8000,  firstPrepMs:8000,  hpMul:0.9,  speedMul:1.35, rewardMul:1.1,  sendMul:1.2, sizeMul:1.15, clearBonus:25 },
  ironman:  { name:'Sudden Death', icon:'💀', desc:'Start at 3 HP. Every leak stings.',
    startGold:280, startHp:3,  income:15, incomeIntervalMs:4000, prepMs:14000, firstPrepMs:14000, hpMul:1,    speedMul:1,    rewardMul:1.2,  sendMul:1,   sizeMul:1,    clearBonus:35 },
  goldrush: { name:'Gold Rush',    icon:'💰', desc:'Booming economy vs beefy hordes.',
    startGold:320, startHp:25, income:24, incomeIntervalMs:4000, prepMs:15000, firstPrepMs:12000, hpMul:1.55, speedMul:1,    rewardMul:1.85, sendMul:1,   sizeMul:1.25, clearBonus:45 },
  bossrush: { name:'Boss Rush',    icon:'👑', desc:'Elites & bosses every single wave.',
    startGold:260, startHp:20, income:14, incomeIntervalMs:4500, prepMs:16000, firstPrepMs:14000, hpMul:1.1,  speedMul:1,    rewardMul:1.35, sendMul:1,   sizeMul:0.7,  clearBonus:30, everyWaveBoss:true },
  chaos:    { name:'Chaos',        icon:'🎲', desc:'A random twist every wave.',
    startGold:210, startHp:20, income:12, incomeIntervalMs:5000, prepMs:13000, firstPrepMs:12000, hpMul:1,    speedMul:1,    rewardMul:1.1,  sendMul:1.1, sizeMul:1,    clearBonus:25, chaos:true },
};
const TD_MODE_KEYS = Object.keys(TD_MODES);
const TD_CHAOS_TWISTS = [
  { label:'Calm Wave',       hpMul:1,    speedMul:1,    rewardMul:1,   sizeMul:1 },
  { label:'Swarm!',          hpMul:0.75, speedMul:1.05, rewardMul:0.9, sizeMul:1.8 },
  { label:'Juggernauts',     hpMul:1.9,  speedMul:0.8,  rewardMul:1.5, sizeMul:0.8 },
  { label:'Frenzy',          hpMul:0.8,  speedMul:1.7,  rewardMul:1.1, sizeMul:1 },
  { label:'Gilded Horde',    hpMul:1.25, speedMul:1,    rewardMul:2.0, sizeMul:1 },
  { label:'Glass Cannons',   hpMul:0.45, speedMul:1.5,  rewardMul:0.9, sizeMul:1.4 },
  { label:'Iron Tide',       hpMul:1.5,  speedMul:1.1,  rewardMul:1.3, sizeMul:1.1 },
  { label:'Blitz Storm',     hpMul:0.6,  speedMul:2.2,  rewardMul:0.85,sizeMul:1.3 },
  { label:'Nightmare',       hpMul:2.5,  speedMul:1.1,  rewardMul:2.0, sizeMul:0.9 },
  { label:'Phantom Army',    hpMul:1,    speedMul:1.2,  rewardMul:1.3, sizeMul:1,   typeOverride:'cloaker' },
  { label:'Air Raid!',       hpMul:0.9,  speedMul:1.4,  rewardMul:1.1, sizeMul:2,   typeOverride:'flyer' },
  { label:'Endless Tide',    hpMul:0.7,  speedMul:1,    rewardMul:0.8, sizeMul:3.0 },
  { label:'Splitter Wave',   hpMul:1.1,  speedMul:1,    rewardMul:1.2, sizeMul:1,   typeOverride:'splitter' },
  { label:'Regen Horde',     hpMul:1,    speedMul:0.9,  rewardMul:1.4, sizeMul:1.2, typeOverride:'regenerator' },
];

// Enemy definitions. armor reduces physical, magicRes reduces magic (negative = weakness).
// Special flags: flying (antiAir towers only), cloaked (reveals towers only),
//   blink (teleports forward), regenHps (heals per sec), splitInto (spawns on death).
const TD_ENEMIES = {
  grunt:       { name:'Grunt',      hp:60,   speed:1.7,  armor:0.0,  magicRes:0.0,  slowImmune:false, reward:10,  sendPts:1,  baseDmg:1 },
  runner:      { name:'Runner',     hp:40,   speed:3.4,  armor:0.0,  magicRes:0.0,  slowImmune:false, reward:8,   sendPts:1,  baseDmg:1 },
  brute:       { name:'Brute',      hp:240,  speed:1.1,  armor:0.3,  magicRes:0.0,  slowImmune:false, reward:25,  sendPts:3,  baseDmg:1 },
  armored:     { name:'Armored',    hp:150,  speed:1.5,  armor:0.6,  magicRes:-0.3, slowImmune:false, reward:20,  sendPts:3,  baseDmg:1 },
  phantom:     { name:'Phantom',    hp:110,  speed:2.8,  armor:0.0,  magicRes:0.0,  slowImmune:true,  reward:18,  sendPts:2,  baseDmg:1 },
  boss:        { name:'Boss',       hp:2600, speed:0.85, armor:0.4,  magicRes:0.4,  slowImmune:false, reward:100, sendPts:10, baseDmg:10 },
  // New types
  splitling:   { name:'Splitling',  hp:35,   speed:2.8,  armor:0.0,  magicRes:0.0,  slowImmune:false, reward:3,   sendPts:0,  baseDmg:1 },
  splitter:    { name:'Splitter',   hp:280,  speed:1.3,  armor:0.2,  magicRes:0.0,  slowImmune:false, reward:30,  sendPts:4,  baseDmg:1, splitInto:['splitling','splitling','splitling'] },
  cloaker:     { name:'Cloaker',    hp:120,  speed:2.1,  armor:0.0,  magicRes:0.2,  slowImmune:false, reward:22,  sendPts:3,  baseDmg:1, cloaked:true },
  flyer:       { name:'Flyer',      hp:65,   speed:4.5,  armor:0.0,  magicRes:0.0,  slowImmune:true,  reward:14,  sendPts:2,  baseDmg:1, flying:true },
  colossus:    { name:'Colossus',   hp:5500, speed:0.65, armor:0.6,  magicRes:0.4,  slowImmune:false, reward:200, sendPts:20, baseDmg:3 },
  blinker:     { name:'Blinker',    hp:80,   speed:1.6,  armor:0.0,  magicRes:0.2,  slowImmune:true,  reward:24,  sendPts:3,  baseDmg:1, blink:true },
  regenerator: { name:'Regen',      hp:400,  speed:1.1,  armor:0.25, magicRes:0.0,  slowImmune:false, reward:45,  sendPts:5,  baseDmg:1, regenHps:20 },
};

// Tower definitions per level (index 0 = level 1). cost = build/upgrade cost for that level.
const TD_TOWERS = {
  arrow: {
    name: 'Arrow', dmgClass: 'physical', behavior: 'single', antiAir: true,
    superName: 'Ballista',
    levels: [
      { cost: 50,  damage: 14,   range: 3.0, fireMs: 480 },
      { cost: 45,  damage: 26,   range: 3.3, fireMs: 420 },
      { cost: 75,  damage: 44,   range: 3.6, fireMs: 350 },
      { cost: 350, damage: 200,  range: 5.0, fireMs: 200 },
    ],
  },
  cannon: {
    name: 'Cannon', dmgClass: 'physical', behavior: 'splash',
    superName: 'Siege Engine',
    levels: [
      { cost: 100, damage: 45,  range: 2.6, fireMs: 1300, splash: 1.3 },
      { cost: 85,  damage: 80,  range: 2.7, fireMs: 1200, splash: 1.5 },
      { cost: 150, damage: 135, range: 2.9, fireMs: 1050, splash: 1.7 },
      { cost: 400, damage: 420, range: 3.5, fireMs: 800,  splash: 2.8 },
    ],
  },
  frost: {
    name: 'Frost', dmgClass: 'none', behavior: 'frost',
    superName: 'Blizzard',
    levels: [
      { cost: 80,  damage: 0, range: 2.8, fireMs: 700, slow: 0.4, slowMs: 2000 },
      { cost: 65,  damage: 0, range: 3.0, fireMs: 700, slow: 0.5, slowMs: 2000 },
      { cost: 110, damage: 0, range: 3.3, fireMs: 700, slow: 0.6, slowMs: 2500 },
      { cost: 350, damage: 0, range: 5.0, fireMs: 500, slow: 0.8, slowMs: 4000 },
    ],
  },
  tesla: {
    name: 'Tesla', dmgClass: 'magic', behavior: 'chain', antiAir: true,
    superName: 'Storm Spire',
    levels: [
      { cost: 150, damage: 24,  range: 3.0, fireMs: 700, chains: 4 },
      { cost: 115, damage: 38,  range: 3.2, fireMs: 650, chains: 5 },
      { cost: 185, damage: 58,  range: 3.4, fireMs: 600, chains: 6 },
      { cost: 450, damage: 200, range: 4.5, fireMs: 380, chains: 16 },
    ],
  },
  inferno: {
    name: 'Inferno', dmgClass: 'magic', behavior: 'burn',
    superName: 'Volcano',
    levels: [
      { cost: 120, damage: 0, range: 2.8, fireMs: 500, burn: 9,  burnMs: 3000 },
      { cost: 90,  damage: 0, range: 3.0, fireMs: 500, burn: 15, burnMs: 3000 },
      { cost: 150, damage: 0, range: 3.2, fireMs: 500, burn: 24, burnMs: 3000 },
      { cost: 400, damage: 0, range: 4.2, fireMs: 300, burn: 90, burnMs: 4500 },
    ],
  },
  sniper: {
    name: 'Sniper', dmgClass: 'physical', behavior: 'sniper', antiAir: true, reveals: true,
    superName: 'War Cannon',
    levels: [
      { cost: 180,  damage: 160,  range: 8.0,  fireMs: 3000 },
      { cost: 140,  damage: 300,  range: 8.5,  fireMs: 2600 },
      { cost: 220,  damage: 520,  range: 9.5,  fireMs: 2200 },
      { cost: 550,  damage: 1800, range: 14.0, fireMs: 1500 },
    ],
  },
  missile: {
    name: 'Missile', dmgClass: 'physical', behavior: 'missile', antiAir: true,
    superName: 'MLRS',
    levels: [
      { cost: 140, damage: 55,  range: 3.8, fireMs: 1200, splash: 0.9 },
      { cost: 110, damage: 90,  range: 4.1, fireMs: 1050, splash: 1.1 },
      { cost: 180, damage: 150, range: 4.4, fireMs: 900,  splash: 1.3 },
      { cost: 450, damage: 500, range: 6.0, fireMs: 600,  splash: 2.2 },
    ],
  },
  laser: {
    name: 'Laser', dmgClass: 'true', behavior: 'laser', antiAir: true, reveals: true,
    superName: 'Photon Cannon',
    levels: [
      { cost: 160, damage: 22,  range: 3.5, fireMs: 220 },
      { cost: 130, damage: 38,  range: 3.8, fireMs: 200 },
      { cost: 200, damage: 62,  range: 4.2, fireMs: 180 },
      { cost: 500, damage: 180, range: 5.5, fireMs: 120 },
    ],
  },
  venom: {
    name: 'Venom', dmgClass: 'magic', behavior: 'venom',
    superName: 'Plague Spire',
    levels: [
      { cost: 110, damage: 0, range: 2.7, fireMs: 600, venom: 10, venomMs: 4500 },
      { cost: 90,  damage: 0, range: 3.0, fireMs: 550, venom: 17, venomMs: 5000 },
      { cost: 145, damage: 0, range: 3.3, fireMs: 500, venom: 28, venomMs: 5500 },
      { cost: 380, damage: 0, range: 5.0, fireMs: 350, venom: 100, venomMs: 8000 },
    ],
  },
  railgun: {
    name: 'Railgun', dmgClass: 'physical', behavior: 'railgun', antiAir: true,
    superName: 'Mass Driver',
    levels: [
      { cost: 200, damage: 180,  range: 6.5,  fireMs: 3800 },
      { cost: 175, damage: 340,  range: 7.5,  fireMs: 3200 },
      { cost: 280, damage: 580,  range: 8.5,  fireMs: 2700 },
      { cost: 600, damage: 2200, range: 12.0, fireMs: 1500 },
    ],
  },
};

const TD_PERKS = {
  arrow: [
    { id:'pierce', name:'Piercing Shot',   icon:'➶', cost:120, desc:'Each shot strikes up to 3 enemies.' },
    { id:'eagle',  name:'Eagle Eye',       icon:'👁', cost:140, desc:'+0.8 range · 25% chance for a triple-damage crit.' },
    { id:'rapid',  name:'Rapid Fire',      icon:'💨', cost:130, desc:'Reload 35% faster.' },
  ],
  cannon: [
    { id:'cluster', name:'Cluster Bombs',  icon:'✸',  cost:150, desc:'+0.9 splash radius · +15% damage.' },
    { id:'siege',   name:'Siege Payload',  icon:'🛠', cost:170, desc:'+60% damage to Brutes, Armored & Bosses.' },
    { id:'napalm',  name:'Napalm',         icon:'🔥', cost:160, desc:'Blasts ignite everything hit.' },
  ],
  frost: [
    { id:'permafrost', name:'Permafrost',  icon:'🧊', cost:120, desc:'Stronger slow, lasts far longer.' },
    { id:'shatter',    name:'Shatter',     icon:'💔', cost:150, desc:'Slowed enemies take +25% damage.' },
    { id:'coldsnap',   name:'Cold Snap',   icon:'❄',  cost:200, desc:'12% chance to freeze for 0.8s.' },
  ],
  tesla: [
    { id:'overload', name:'Overload',      icon:'⚡', cost:160, desc:'+2 chain jumps · +20% damage.' },
    { id:'conduct',  name:'Conductor',     icon:'🔗', cost:170, desc:'Each chain jump deals 25% more.' },
    { id:'static',   name:'Static Field',  icon:'🌀', cost:140, desc:'Struck enemies are slowed 25%.' },
  ],
  inferno: [
    { id:'incinerate', name:'Incinerate',  icon:'☄',  cost:180, desc:'+60% burn damage.' },
    { id:'pyro',       name:'Pyromaniac',  icon:'🎇', cost:130, desc:'Burn stacks to 5, ignites two targets.' },
    { id:'wildfire',   name:'Wildfire',    icon:'🌋', cost:160, desc:'Burns spread to a nearby enemy.' },
  ],
  sniper: [
    { id:'armorpierce', name:'Armor Pierce', icon:'🗡', cost:150, desc:'Shots ignore all armor.' },
    { id:'execute',     name:'Executioner',  icon:'☠',  cost:220, desc:'Instakill non-bosses under 18% HP · +40% vs bosses.' },
    { id:'doubletap',   name:'Double Tap',   icon:'⏩', cost:200, desc:'Fires twice per shot.' },
  ],
  missile: [
    { id:'warhead',  name:'Warhead',   icon:'💥', cost:160, desc:'+0.6 splash radius · +40% damage vs flying.' },
    { id:'tracker',  name:'Tracker',   icon:'🔍', cost:140, desc:'+0.8 range · Missiles reveal & target cloakers.' },
    { id:'barrage',  name:'Barrage',   icon:'🚀', cost:180, desc:'Fires 2 missiles simultaneously.' },
  ],
  laser: [
    { id:'prismatic',  name:'Prismatic',   icon:'🌈', cost:180, desc:'Beam chains to 3 total enemies.' },
    { id:'overcharge', name:'Overcharge',  icon:'🔴', cost:160, desc:'Every 5th shot deals triple damage.' },
    { id:'blind',      name:'Blind',       icon:'🕶',  cost:150, desc:'Struck enemies are slowed 40% for 1.5s.' },
  ],
  venom: [
    { id:'corrosive',  name:'Corrosive',   icon:'🧪', cost:150, desc:'Poisoned enemies take +30% physical damage.' },
    { id:'plague',     name:'Plague',      icon:'☣',  cost:170, desc:'Venom spreads to 2 additional enemies.' },
    { id:'neurotoxin', name:'Neurotoxin',  icon:'🧠', cost:140, desc:'Venom slows enemies to 20% movement speed.' },
  ],
  railgun: [
    { id:'penetrator', name:'Penetrator',  icon:'⚫', cost:200, desc:'Shots ignore all armor.' },
    { id:'charged',    name:'Charged',     icon:'⚡', cost:220, desc:'+80% damage · -30% fire rate.' },
    { id:'emp',        name:'EMP Slug',    icon:'📡', cost:180, desc:'Hit enemies are stunned for 1.5s.' },
  ],
};

function tdTowerStats(tower) {
  const def = TD_TOWERS[tower.type];
  const base = def.levels[tower.level - 1];
  const s = {
    damage: base.damage || 0, range: base.range, fireMs: base.fireMs,
    splash: base.splash || 0, slow: base.slow || 0, slowMs: base.slowMs || 0,
    chains: base.chains || 0, burn: base.burn || 0, burnMs: base.burnMs || 0,
    venom: base.venom || 0, venomMs: base.venomMs || 0,
    pierce: 1, crit: 0, critMul: 3, vsBig: 1, napalm: false,
    shatter: false, freezeChance: 0, amplify: 1, staticSlow: 0,
    burnSpread: false, burnStacks: 3, burnTargets: 1,
    armorPierce: false, executeFrac: 0, bossBonus: 1, multishot: 1,
    vsFlying: 1, reveal: !!(def.reveals),
    laserChains: 1, overcharge: false, laserSlow: 0,
    venomTargets: 1, venomStacks: 3, venomCorrosive: false, venomSpread: false, venomSlow: 0,
    emp: false,
  };
  const perks = tower.perks || [];
  for (const id of perks) {
    switch (id) {
      case 'pierce': s.pierce = 3; break;
      case 'eagle':  s.range += 0.8; s.crit = 0.25; break;
      case 'rapid':  s.fireMs = Math.round(s.fireMs * 0.65); break;
      case 'cluster': s.splash += 0.9; s.damage = Math.round(s.damage * 1.15); break;
      case 'siege':   s.vsBig = 1.6; break;
      case 'napalm':  s.napalm = true; break;
      case 'permafrost': s.slow = Math.min(0.85, s.slow + 0.12); s.slowMs = Math.round(s.slowMs * 1.6); break;
      case 'shatter':    s.shatter = true; break;
      case 'coldsnap':   s.freezeChance = 0.12; break;
      case 'overload': s.chains += 2; s.damage = Math.round(s.damage * 1.2); break;
      case 'conduct':  s.amplify = 1.25; break;
      case 'static':   s.staticSlow = 0.25; break;
      case 'incinerate': s.burn = Math.round(s.burn * 1.6); break;
      case 'pyro':       s.burnStacks = 5; s.burnTargets = 2; break;
      case 'wildfire':   s.burnSpread = true; break;
      case 'armorpierce': s.armorPierce = true; break;
      case 'execute':     s.executeFrac = 0.18; s.bossBonus = 1.4; break;
      case 'doubletap':   s.multishot = 2; break;
      case 'warhead':  s.splash += 0.6; s.vsFlying = 1.4; break;
      case 'tracker':  s.range += 0.8; s.fireMs = Math.round(s.fireMs * 0.85); s.reveal = true; break;
      case 'barrage':  s.multishot = 2; break;
      case 'prismatic':  s.laserChains = 3; break;
      case 'overcharge': s.overcharge = true; break;
      case 'blind':      s.laserSlow = 0.4; break;
      case 'corrosive':  s.venomCorrosive = true; break;
      case 'plague':     s.venomSpread = true; s.venomTargets = Math.max(s.venomTargets, 2); break;
      case 'neurotoxin': s.venomSlow = 0.8; break;
      case 'penetrator': s.armorPierce = true; break;
      case 'charged':    s.damage = Math.round(s.damage * 1.8); s.fireMs = Math.round(s.fireMs * 1.3); break;
      case 'emp':        s.emp = true; break;
    }
  }
  return s;
}

const TD_SEND_PACKAGES = [
  { pts: 10,  label: '5 Grunts',               enemies: ['grunt','grunt','grunt','grunt','grunt'] },
  { pts: 20,  label: '3 Runners + Flyer',       enemies: ['runner','runner','runner','flyer'] },
  { pts: 30,  label: '2 Brutes',                enemies: ['brute','brute'] },
  { pts: 40,  label: '3 Blinkers',              enemies: ['blinker','blinker','blinker'] },
  { pts: 55,  label: '2 Cloakers + Armored',    enemies: ['cloaker','cloaker','armored'] },
  { pts: 75,  label: 'Splitter + 2 Runners',    enemies: ['splitter','runner','runner'] },
  { pts: 100, label: '1 Boss',                  enemies: ['boss'] },
  { pts: 140, label: '1 Colossus',              enemies: ['colossus'] },
];

// ── Lane-wide permanent upgrades (bought once each) ──────────────────────────
const TD_LANE_UPGRADES = {
  income:     { name:'Tax Office',     icon:'💰', cost:120, desc:'+6 passive income per interval.' },
  kill_gold:  { name:'Bounty Board',   icon:'🎯', cost:140, desc:'+2g per enemy killed.' },
  wave_bonus: { name:'War Chest',      icon:'🎁', cost:180, desc:'+50g at the start of each wave.' },
  dmg_amp:    { name:'Forge',          icon:'⚒',  cost:150, desc:'All towers deal +15% damage.' },
  range_amp:  { name:'Watchtower',     icon:'🗼', cost:160, desc:'All towers gain +0.5 range.' },
  speed_amp:  { name:'Clockwork',      icon:'⏱', cost:200, desc:'All towers reload 15% faster.' },
  regen:      { name:'Field Hospital', icon:'❤',  cost:180, desc:'Restore 1 HP every 3 clean waves.' },
  send_amp:   { name:'War Machine',    icon:'⚔',  cost:150, desc:'+25% send meter from kills.' },
  boss_bane:  { name:'Giant Slayer',   icon:'🐉', cost:220, desc:'All towers deal +35% damage to Bosses.' },
};
const TD_LANE_UPGRADE_ORDER = ['income','kill_gold','wave_bonus','dmg_amp','range_amp','speed_amp','regen','send_amp','boss_bane'];

// ── Active special abilities (buyable once, triggered by player, have cooldowns) ──
const TD_ABILITIES = {
  airstrike: { name:'Airstrike',  icon:'✈',  cost:350, cooldownMs:90000,  desc:'Deal 500 dmg to every enemy in your lane.' },
  gold_rush:  { name:'Gold Rush', icon:'💎', cost:200, cooldownMs:75000,  desc:'Instantly gain 150g.' },
  fortify:   { name:'Fortify',    icon:'🛡', cost:220, cooldownMs:120000, desc:'All towers +50% damage for 12 sec.' },
  overclock: { name:'Overclock',  icon:'⚡', cost:180, cooldownMs:100000, desc:'Towers fire 60% faster for 10 sec.' },
  repair:    { name:'Repair',     icon:'🔧', cost:300, cooldownMs:180000, desc:'Restore 2 HP to your base.' },
};
const TD_ABILITY_ORDER = ['airstrike','gold_rush','fortify','overclock','repair'];

function tdStartMatch(room, modeKey, mapKey, botEnabled) {
  const mode = TD_MODES[modeKey] || TD_MODES.classic;
  modeKey = TD_MODES[modeKey] ? modeKey : 'classic';

  // Inject a bot player if requested or if only 1 human is present
  if (botEnabled || room.players.size < 2) {
    const botId = 'bot_' + Date.now();
    const archetype = TD_BOT_ARCHETYPES[Math.floor(Math.random() * TD_BOT_ARCHETYPES.length)];
    const noise = () => (Math.random() - 0.5) * 0.2;
    const personality = {
      name: archetype.name,
      aggression:    Math.max(0, Math.min(1, archetype.aggression    + noise())),
      thrift:        Math.max(0, Math.min(1, archetype.thrift        + noise())),
      upgradeWeight: Math.max(0, Math.min(1, archetype.upgradeWeight + noise())),
    };
    const botName = TD_BOT_NAMES[Math.floor(Math.random() * TD_BOT_NAMES.length)] + ' [Bot]';
    // Mock ws — silently swallows all messages
    const botWs = { readyState: 1, send: () => {}, _bot: true };
    room.players.set(botId, { ws: botWs, name: botName, isBot: true });
    room.botMeta = { id: botId, personality, name: botName };
  }

  // Procedural 'random' map: generate a fresh path per match
  let map, path;
  if (mapKey === 'random') {
    const seed = Math.floor(Math.random() * 0xFFFFFFFF) >>> 0;
    path = tdGenerateProceduralPath(seed);
    map = { name: 'Random', desc: `Procedural maze (seed ${seed.toString(16).toUpperCase()})` };
    // mapKey stays 'random' for bookkeeping but we use the fresh path
  } else {
    map = TD_MAPS[mapKey] || TD_MAPS.serpent;
    mapKey = TD_MAPS[mapKey] ? mapKey : 'serpent';
    path = map.path;
  }

  const pathLen = path.length;
  const pathSet = tdPathSet(path);

  const ids = [...room.players.keys()];
  const lanes = {};
  ids.forEach((pid, i) => {
    const laneInitAt = Date.now();
    lanes[pid] = {
      name: room.players.get(pid).name,
      colorIdx: i,
      baseHp: mode.startHp,
      gold: mode.startGold,
      towers: [],
      enemies: [],
      spawnQueue: [],     // [{type, at, muls}]
      sendMeter: 0,
      alive: true,
      damagedThisWave: false,
      killsThisWave: 0,
      sentCount: 0,
      lastIncomeAt: 0,
      // Per-lane wave progression (independent)
      wave: 0,
      phase: 'prep',
      phaseEndsAt: laneInitAt + TD_COUNTDOWN_MS + mode.firstPrepMs,
      nextWaveData: null,
      // Upgrades & abilities
      upgrades: new Set(),
      abilityOwned: new Set(),
      abilityCooldown: {},  // abilityId -> expiresAt timestamp
      abilityActive: {},    // abilityId -> { until } for timed effects
      autoSend: { enabled: false, packageIdx: 0, targeting: 'random' },
      cleanWaves: 0,        // consecutive waves survived without damage (regen tracking)
      amps: { dmg:1, range:0, reload:1, killGold:0, income:0, waveBonus:0, regen:false, sendAmp:1, bossBonus:1 },
    };
  });

  const botMeta = room.botMeta || null;
  delete room.botMeta; // consumed here

  room.td = {
    active: true,
    lanes,
    order: ids,
    nextTowerId: 1,
    nextEnemyId: 1,
    eliminationOrder: [],   // [{id, name, wave, hpAtDeath}] in death order
    tickInterval: null,
    startedAt: Date.now(),
    mode, modeKey, mapKey,
    path, pathLen, pathSet,
    maxHp: mode.startHp,
    botId: botMeta ? botMeta.id : null,
    botPersonality: botMeta ? botMeta.personality : null,
    botNextThink: 0,
  };
  room.status = 'playing';
  broadcastLobby();

  const playersInfo = ids.map((pid, i) => ({
    id: pid, name: lanes[pid].name, colorIdx: i,
    isBot: !!(room.players.get(pid) && room.players.get(pid).isBot),
  }));
  broadcastRoom(room.id, {
    type: 'td-match-start',
    path, cols: TD_COLS, rows: TD_ROWS,
    playersInfo, startGold: mode.startGold, startHp: mode.startHp,
    prepMs: mode.firstPrepMs, countdownMs: TD_COUNTDOWN_MS,
    mode: modeKey, modeName: mode.name, modeIcon: mode.icon, modeDesc: mode.desc,
    map: mapKey, mapName: map.name, mapDesc: map.desc,
  });

  if (room.td.tickInterval) clearInterval(room.td.tickInterval);
  room.td.tickInterval = setInterval(() => tdTick(room), TD_TICK_MS);
}

// Generate the (shared) wave composition for a given wave number.
function tdGenerateWave(waveNum, opts) {
  opts = opts || {};
  const sizeMul = opts.sizeMul || 1;
  const sc = n => Math.max(0, Math.round(n * sizeMul));
  const out = [];
  let t = 0;
  const spawnGap = Math.max(200, 850 - waveNum * 50); // scales harder; min 200ms

  // Themed wave override (chaos mode twists)
  if (opts.typeOverride) {
    const count = sc(5 + Math.floor(waveNum * 1.8));
    for (let i = 0; i < count; i++) { out.push({ type: opts.typeOverride, at: t }); t += spawnGap; }
    if (opts.everyWaveBoss) { out.push({ type: 'boss', at: t + 500 }); }
    else if (waveNum % 5 === 0) { out.push({ type: 'boss', at: t + 500 }); }
    if (waveNum % 15 === 0 && waveNum > 0) out.push({ type: 'colossus', at: t + 1500 });
    return out;
  }

  // Standard escalating composition
  const grunts = sc(3 + Math.floor(waveNum * 1.2));
  for (let i = 0; i < grunts; i++) { out.push({ type: 'grunt', at: t }); t += spawnGap; }
  if (waveNum >= 2) {
    const runners = sc(2 + Math.floor(waveNum * 0.7));
    for (let i = 0; i < runners; i++) { out.push({ type: 'runner', at: t }); t += Math.round(spawnGap * 0.65); }
  }
  if (waveNum >= 3) {
    const brutes = sc(Math.floor(waveNum / 2));
    for (let i = 0; i < brutes; i++) { out.push({ type: 'brute', at: t }); t += Math.round(spawnGap * 1.3); }
  }
  if (waveNum >= 4) {
    const armored = sc(Math.floor(waveNum / 3));
    for (let i = 0; i < armored; i++) { out.push({ type: 'armored', at: t }); t += Math.round(spawnGap * 1.1); }
  }
  if (waveNum >= 5) {
    const phantoms = sc(Math.floor(waveNum / 3));
    for (let i = 0; i < phantoms; i++) { out.push({ type: 'phantom', at: t }); t += spawnGap; }
  }
  if (waveNum >= 6) {
    const flyers = sc(1 + Math.floor((waveNum - 6) * 0.6));
    for (let i = 0; i < flyers; i++) { out.push({ type: 'flyer', at: t }); t += Math.round(spawnGap * 0.7); }
  }
  if (waveNum >= 7) {
    const blinkers = sc(Math.floor((waveNum - 7) * 0.5 + 1));
    for (let i = 0; i < blinkers; i++) { out.push({ type: 'blinker', at: t }); t += Math.round(spawnGap * 0.9); }
  }
  if (waveNum >= 8) {
    const splitters = sc(Math.floor((waveNum - 8) * 0.4 + 1));
    for (let i = 0; i < splitters; i++) { out.push({ type: 'splitter', at: t }); t += Math.round(spawnGap * 1.5); }
  }
  if (waveNum >= 9) {
    const cloakers = sc(Math.floor((waveNum - 9) * 0.5 + 1));
    for (let i = 0; i < cloakers; i++) { out.push({ type: 'cloaker', at: t }); t += spawnGap; }
  }
  if (waveNum >= 10) {
    const regens = sc(Math.floor((waveNum - 10) * 0.4 + 1));
    for (let i = 0; i < regens; i++) { out.push({ type: 'regenerator', at: t }); t += Math.round(spawnGap * 1.4); }
  }
  if (opts.everyWaveBoss) {
    const bosses = 1 + Math.floor(waveNum / 6);
    for (let i = 0; i < bosses; i++) { out.push({ type: 'boss', at: t + 500 + i * 1200 }); }
  } else if (waveNum % 5 === 0) {
    out.push({ type: 'boss', at: t + 500 });
  }
  if (waveNum % 15 === 0 && waveNum > 0) {
    out.push({ type: 'colossus', at: t + 1500 });
  }
  return out;
}

// Recompute lane-level amplifier cache whenever upgrades change.
function tdResolveLaneAmps(lane) {
  const u = lane.upgrades;
  lane.amps = {
    dmg:       u.has('dmg_amp')    ? 1.15 : 1,
    range:     u.has('range_amp')  ? 0.5  : 0,
    reload:    u.has('speed_amp')  ? 0.85 : 1,
    killGold:  u.has('kill_gold')  ? 2    : 0,
    income:    u.has('income')     ? 6    : 0,
    waveBonus: u.has('wave_bonus') ? 50   : 0,
    regen:     u.has('regen'),
    sendAmp:   u.has('send_amp')   ? 1.25 : 1,
    bossBonus: u.has('boss_bane')  ? 1.35 : 1,
  };
}

// Skip the current prep phase — immediately start this player's next wave.
function tdSkipPrep(room, pid) {
  const lane = room.td.lanes[pid];
  if (!lane || !lane.alive || lane.phase !== 'prep') return;
  lane.gold += 20;
  send(room.players.get(pid).ws, { type: 'td-gold', gold: lane.gold });
  send(room.players.get(pid).ws, { type: 'td-skipped', bonus: 20 });
  tdStartLaneWave(room, pid);
}

// Use an active special ability.
function tdUseAbility(room, pid, abilityId) {
  const td = room.td;
  const lane = td.lanes[pid];
  if (!lane || !lane.alive) return;
  const abi = TD_ABILITIES[abilityId];
  if (!abi || !lane.abilityOwned.has(abilityId)) { send(room.players.get(pid).ws, { type: 'td-action-error', reason: 'Ability not unlocked' }); return; }
  const now = Date.now();
  if (lane.abilityCooldown[abilityId] && now < lane.abilityCooldown[abilityId]) {
    const rem = Math.ceil((lane.abilityCooldown[abilityId] - now) / 1000);
    send(room.players.get(pid).ws, { type: 'td-action-error', reason: `${abi.name} on cooldown (${rem}s)` }); return;
  }
  lane.abilityCooldown[abilityId] = now + abi.cooldownMs;
  switch (abilityId) {
    case 'airstrike':
      for (const e of lane.enemies) tdDamageEnemy(e, 500, 'true');
      broadcastRoom(room.id, { type: 'td-ability-used', pid, abilityId, label: abi.icon + ' Airstrike!' });
      break;
    case 'gold_rush':
      lane.gold += 150;
      send(room.players.get(pid).ws, { type: 'td-gold', gold: lane.gold });
      send(room.players.get(pid).ws, { type: 'td-ability-used', pid, abilityId, label: abi.icon + ' +150g!' });
      break;
    case 'fortify':
      lane.abilityActive.fortify = { until: now + 12000 };
      send(room.players.get(pid).ws, { type: 'td-ability-used', pid, abilityId, label: abi.icon + ' Fortify 12s!' });
      break;
    case 'overclock':
      lane.abilityActive.overclock = { until: now + 10000 };
      send(room.players.get(pid).ws, { type: 'td-ability-used', pid, abilityId, label: abi.icon + ' Overclock 10s!' });
      break;
    case 'repair':
      if (lane.baseHp >= td.maxHp) { send(room.players.get(pid).ws, { type: 'td-action-error', reason: 'HP already full' }); lane.abilityCooldown[abilityId] = 0; return; }
      lane.baseHp = Math.min(td.maxHp, lane.baseHp + 2);
      send(room.players.get(pid).ws, { type: 'td-ability-used', pid, abilityId, label: abi.icon + ' +2 HP!' });
      break;
  }
}

// Start the next wave for a single lane.
function tdStartLaneWave(room, pid) {
  const td = room.td;
  const lane = td.lanes[pid];
  if (!lane || !lane.alive) return;
  let comp, muls, twist;
  if (lane.nextWaveData) {
    ({ comp, muls, twist } = lane.nextWaveData);
    lane.wave = lane.nextWaveData.wave;
    lane.nextWaveData = null;
  } else {
    lane.wave++;
    twist = td.mode.chaos ? TD_CHAOS_TWISTS[Math.floor(Math.random() * TD_CHAOS_TWISTS.length)] : null;
    const sizeMul = td.mode.sizeMul * (twist ? twist.sizeMul : 1);
    comp = tdGenerateWave(lane.wave, { sizeMul, everyWaveBoss: td.mode.everyWaveBoss, typeOverride: twist && twist.typeOverride });
    muls = {
      hp: td.mode.hpMul * (twist ? twist.hpMul : 1),
      spd: td.mode.speedMul * (twist ? twist.speedMul : 1),
      reward: td.mode.rewardMul * (twist ? twist.rewardMul : 1),
      send: td.mode.sendMul,
    };
  }
  lane.phase = 'wave';
  lane.damagedThisWave = false;
  lane.killsThisWave = 0;
  const now = Date.now();
  lane.spawnQueue = comp.map(e => ({ type: e.type, at: now + e.at, muls }));
  // War Chest upgrade: bonus gold at wave start.
  const bonus = (lane.amps && lane.amps.waveBonus) || 0;
  if (bonus > 0) { lane.gold += bonus; send(room.players.get(pid).ws, { type: 'td-gold', gold: lane.gold }); }
  send(room.players.get(pid).ws, { type: 'td-wave-start', wave: lane.wave, twist: twist ? twist.label : null });
}

// End the current wave for a single lane, enter prep phase.
function tdEndLaneWave(room, pid) {
  const td = room.td;
  const lane = td.lanes[pid];
  if (!lane || !lane.alive) return;
  lane.phase = 'prep';
  lane.phaseEndsAt = Date.now() + td.mode.prepMs;
  // Precompute next wave so skip-prep can fire it immediately.
  const nextWave = lane.wave + 1;
  const twist = td.mode.chaos ? TD_CHAOS_TWISTS[Math.floor(Math.random() * TD_CHAOS_TWISTS.length)] : null;
  const sizeMul = td.mode.sizeMul * (twist ? twist.sizeMul : 1);
  const comp = tdGenerateWave(nextWave, { sizeMul, everyWaveBoss: td.mode.everyWaveBoss, typeOverride: twist && twist.typeOverride });
  const muls = {
    hp: td.mode.hpMul * (twist ? twist.hpMul : 1),
    spd: td.mode.speedMul * (twist ? twist.speedMul : 1),
    reward: td.mode.rewardMul * (twist ? twist.rewardMul : 1),
    send: td.mode.sendMul,
  };
  lane.nextWaveData = { wave: nextWave, comp, muls, twist };
  // Clear wave bonus + regen.
  if (!lane.damagedThisWave) {
    lane.gold += td.mode.clearBonus;
    if (lane.amps && lane.amps.regen) {
      lane.cleanWaves = (lane.cleanWaves || 0) + 1;
      if (lane.cleanWaves % 3 === 0) lane.baseHp = Math.min(td.maxHp, lane.baseHp + 1);
    }
  } else if (lane.amps && lane.amps.regen) {
    lane.cleanWaves = 0;
  }
  send(room.players.get(pid).ws, {
    type: 'td-wave-end', wave: lane.wave, prepMs: td.mode.prepMs,
    upcomingTwist: twist ? twist.label : null,
  });
}

// Validate a cell as a placeable buildable tile (in bounds, not on path).
function tdIsBuildable(td, x, y) {
  if (x < 0 || x >= TD_COLS || y < 0 || y >= TD_ROWS) return false;
  return !td.pathSet.has(y * TD_COLS + x);
}

function tdPlaceTower(room, pid, towerType, x, y) {
  const td = room.td;
  const lane = td.lanes[pid];
  if (!lane || !lane.alive) return;
  const def = TD_TOWERS[towerType];
  if (!def) return;
  if (!Number.isInteger(x) || !Number.isInteger(y) || !tdIsBuildable(td, x, y)) {
    send(room.players.get(pid).ws, { type: 'td-action-error', reason: 'Invalid tile' }); return;
  }
  if (lane.towers.some(t => t.x === x && t.y === y)) {
    send(room.players.get(pid).ws, { type: 'td-action-error', reason: 'Tile occupied' }); return;
  }
  const cost = def.levels[0].cost;
  if (lane.gold < cost) {
    send(room.players.get(pid).ws, { type: 'td-action-error', reason: 'Not enough gold' }); return;
  }
  lane.gold -= cost;
  const tower = {
    id: td.nextTowerId++, type: towerType, level: 1,
    x, y, invested: cost, cooldown: 0, perks: [],
  };
  lane.towers.push(tower);
  send(room.players.get(pid).ws, { type: 'td-gold', gold: lane.gold });
  broadcastRoom(room.id, { type: 'td-tower-placed', playerId: pid, tower: tdSerializeTower(tower) });
}

function tdUpgradeTower(room, pid, towerId) {
  const td = room.td;
  const lane = td.lanes[pid];
  if (!lane || !lane.alive) return;
  const tower = lane.towers.find(t => t.id === towerId);
  if (!tower) return;
  const def = TD_TOWERS[tower.type];
  if (tower.level >= def.levels.length) {
    send(room.players.get(pid).ws, { type: 'td-action-error', reason: 'Max level' }); return;
  }
  const cost = def.levels[tower.level].cost; // next level cost
  if (lane.gold < cost) {
    send(room.players.get(pid).ws, { type: 'td-action-error', reason: 'Not enough gold' }); return;
  }
  lane.gold -= cost;
  tower.level++;
  tower.invested += cost;
  send(room.players.get(pid).ws, { type: 'td-gold', gold: lane.gold });
  broadcastRoom(room.id, { type: 'td-tower-upgraded', playerId: pid, tower: tdSerializeTower(tower) });
}

function tdBuyPerk(room, pid, towerId, perkId) {
  const td = room.td;
  const lane = td.lanes[pid];
  if (!lane || !lane.alive) return;
  const tower = lane.towers.find(t => t.id === towerId);
  if (!tower) return;
  const list = TD_PERKS[tower.type] || [];
  const perk = list.find(p => p.id === perkId);
  if (!perk) return;
  if (!tower.perks) tower.perks = [];
  if (tower.perks.includes(perkId)) {
    send(room.players.get(pid).ws, { type: 'td-action-error', reason: 'Already installed' }); return;
  }
  if (lane.gold < perk.cost) {
    send(room.players.get(pid).ws, { type: 'td-action-error', reason: 'Not enough gold' }); return;
  }
  lane.gold -= perk.cost;
  tower.perks.push(perkId);
  tower.invested += perk.cost;
  send(room.players.get(pid).ws, { type: 'td-gold', gold: lane.gold });
  broadcastRoom(room.id, { type: 'td-tower-upgraded', playerId: pid, tower: tdSerializeTower(tower) });
}

function tdSellTower(room, pid, towerId) {
  const td = room.td;
  const lane = td.lanes[pid];
  if (!lane || !lane.alive) return;
  const idx = lane.towers.findIndex(t => t.id === towerId);
  if (idx === -1) return;
  const tower = lane.towers[idx];
  const refund = Math.floor(tower.invested * 0.6);
  lane.gold += refund;
  lane.towers.splice(idx, 1);
  send(room.players.get(pid).ws, { type: 'td-gold', gold: lane.gold });
  broadcastRoom(room.id, { type: 'td-tower-sold', playerId: pid, towerId, refund });
}

function tdSendEnemies(room, pid, packageIdx, targetId) {
  const td = room.td;
  const lane = td.lanes[pid];
  if (!lane || !lane.alive) return;
  const pkg = TD_SEND_PACKAGES[packageIdx];
  if (!pkg) return;
  if (lane.sendMeter < pkg.pts) {
    send(room.players.get(pid).ws, { type: 'td-action-error', reason: 'Meter not charged' }); return;
  }
  // Resolve target
  let target = targetId;
  const aliveOpponents = td.order.filter(o => o !== pid && td.lanes[o].alive);
  if (aliveOpponents.length === 0) return;
  if (aliveOpponents.length === 1) target = aliveOpponents[0];
  if (!aliveOpponents.includes(target)) {
    send(room.players.get(pid).ws, { type: 'td-action-error', reason: 'Pick a valid target' }); return;
  }
  lane.sendMeter = 0;
  lane.sentCount += pkg.enemies.length;
  const tLane = td.lanes[target];
  const now = Date.now();
  const muls = { hp: td.mode.hpMul, spd: td.mode.speedMul, reward: td.mode.rewardMul, send: td.mode.sendMul };
  pkg.enemies.forEach((etype, i) => {
    tLane.spawnQueue.push({ type: etype, at: now + i * 250, sentBy: pid, muls });
  });
  broadcastRoom(room.id, {
    type: 'td-enemies-sent', fromId: pid, fromName: lane.name,
    toId: target, toName: tLane.name, label: pkg.label, colorIdx: lane.colorIdx,
  });
  send(room.players.get(pid).ws, { type: 'td-send-meter', meter: lane.sendMeter });
}

function tdSpawnEnemy(td, lane, type, sentBy, muls) {
  const def = TD_ENEMIES[type];
  const m = muls || {};
  const now = Date.now();
  const hp = Math.max(1, Math.round(def.hp * (m.hp || 1)));
  const e = {
    id: td.nextEnemyId++, type, hp, maxHp: hp,
    dist: 0, slowUntil: 0, slowFactor: 1, freezeUntil: 0, shatterUntil: 0,
    burns: [], sentBy: sentBy || null,
    spdMul: m.spd || 1, rewardMul: m.reward || 1, sendMul: m.send || 1,
  };
  if (def.blink) e.blinkNext = now + 1500 + Math.random() * 1000;
  if (def.cloaked) e.cloaked = true;
  if (def.flying) e.flying = true;
  lane.enemies.push(e);
}

// Compute enemy world position (cell coords, floats) from path distance.
function tdEnemyPos(td, dist) {
  const path = td.path, len = td.pathLen;
  if (dist >= len - 1) return { x: path[len - 1].x, y: path[len - 1].y };
  const i = Math.floor(dist);
  const f = dist - i;
  const a = path[i], b = path[i + 1];
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
}

// Apply damage to an enemy accounting for class/armor/resistances. Returns actual damage dealt.
function tdDamageEnemy(enemy, amount, dmgClass) {
  const def = TD_ENEMIES[enemy.type];
  let mult = 1;
  if (dmgClass === 'physical') {
    let eff = def.armor;
    if (enemy.venomCorrosiveUntil && Date.now() < enemy.venomCorrosiveUntil) eff = Math.max(0, eff - 0.3);
    mult = 1 - eff;
  }
  else if (dmgClass === 'magic') mult = 1 - def.magicRes;
  else if (dmgClass === 'true') mult = 1;
  let dealt = Math.max(0, amount * mult);
  if (enemy.shatterUntil && Date.now() < enemy.shatterUntil) dealt *= 1.25; // Shatter perk vulnerability
  enemy.hp -= dealt;
  return dealt;
}

function tdTick(room) {
  const td = room.td;
  if (!td || !td.active) return;
  const now = Date.now();
  const dt = TD_TICK_MS / 1000;
  const events = [];

  // ── Bot AI ──
  if (td.botId) tdBotThink(room);

  // ── Passive income (per lane) ──
  for (const pid of td.order) {
    const lane = td.lanes[pid];
    if (!lane.alive) continue;
    if (lane.lastIncomeAt === 0) lane.lastIncomeAt = now;
    if (now - lane.lastIncomeAt >= td.mode.incomeIntervalMs) {
      lane.lastIncomeAt = now;
      const inc = td.mode.income + ((lane.amps && lane.amps.income) || 0);
      lane.gold += inc;
      send(room.players.get(pid).ws, { type: 'td-gold', gold: lane.gold });
    }
  }

  // ── Per-lane simulation (each lane advances independently) ──
  for (const pid of td.order) {
    const lane = td.lanes[pid];
    if (!lane.alive) continue;

    // Per-lane phase transition
    if (lane.phase === 'prep' && now >= lane.phaseEndsAt) {
      tdStartLaneWave(room, pid);
      if (!lane.alive) continue;
    }

    // Spawn from queue
    if (lane.spawnQueue.length) {
      const remain = [];
      for (const s of lane.spawnQueue) {
        if (now >= s.at) tdSpawnEnemy(td, lane, s.type, s.sentBy, s.muls);
        else remain.push(s);
      }
      lane.spawnQueue = remain;
    }

    // Move enemies + burn/venom DoT
    const burnSpawns = [];
    const survivors = [];
    for (const e of lane.enemies) {
      const eDef = TD_ENEMIES[e.type];
      // Burn / venom DoT ticks
      if (e.burns.length) {
        e.burns = e.burns.filter(b => now < b.until);
        for (const b of e.burns) tdDamageEnemy(e, b.dps * dt, b.dmgClass || 'magic');
      }
      // Regenerator heals
      if (eDef.regenHps && e.hp > 0 && e.hp < e.maxHp) e.hp = Math.min(e.maxHp, e.hp + eDef.regenHps * dt);
      if (e.hp <= 0) { tdOnKill(room, lane, e, events, pid, burnSpawns); continue; }
      const frozen = now < e.freezeUntil;
      const slowed = now < e.slowUntil && !eDef.slowImmune;
      const factor = frozen ? 0 : (slowed ? e.slowFactor : 1);
      e.dist += eDef.speed * (e.spdMul || 1) * factor * dt;
      // Blinker teleport
      if (eDef.blink && !frozen && e.hp > 0 && now >= (e.blinkNext || 0)) {
        e.dist += 10 + Math.random() * 10;
        e.blinkNext = now + 3000 + Math.random() * 2000;
        const bp = tdEnemyPos(td, e.dist);
        events.push({ ev: 'blink', pid, ex: bp.x, ey: bp.y });
      }
      if (e.dist >= td.pathLen - 1) {
        // Reached base
        lane.baseHp -= eDef.baseDmg;
        lane.damagedThisWave = true;
        events.push({ ev: 'reached', pid, etype: e.type });
        // Send rebate to whoever sent this enemy
        if (e.sentBy && td.lanes[e.sentBy]?.alive) {
          td.lanes[e.sentBy].gold += TD_SEND_REBATE;
          send(room.players.get(e.sentBy).ws, { type: 'td-gold', gold: td.lanes[e.sentBy].gold });
        }
        if (lane.baseHp <= 0) {
          lane.baseHp = 0;
          tdEliminatePlayer(room, pid, false);
        }
        continue;
      }
      survivors.push(e);
    }
    lane.enemies = [...survivors, ...burnSpawns];
    if (!lane.alive) continue;

    // Towers fire
    for (const tower of lane.towers) {
      tower.cooldown -= TD_TICK_MS;
      if (tower.cooldown > 0) continue;
      const def = TD_TOWERS[tower.type];
      const s = tdTowerStats(tower);
      // Apply lane-wide amplifiers + timed ability effects
      const la = lane.amps || {};
      const fortActive = lane.abilityActive && lane.abilityActive.fortify && now < lane.abilityActive.fortify.until;
      const clockActive = lane.abilityActive && lane.abilityActive.overclock && now < lane.abilityActive.overclock.until;
      s.range     += la.range || 0;
      const dmgMul = (la.dmg || 1) * (fortActive ? 1.5 : 1);
      if (s.damage > 0) s.damage = Math.round(s.damage * dmgMul);
      if (s.burn   > 0) s.burn   = Math.round(s.burn   * dmgMul);
      s.bossBonus  = (s.bossBonus || 1) * (la.bossBonus || 1);
      s.fireMs     = Math.round(s.fireMs * (la.reload || 1) * (clockActive ? 0.4 : 1));
      const fired = tdTowerFire(td, lane, tower, def, s, now, events, pid);
      if (fired) tower.cooldown = s.fireMs;
      else tower.cooldown = 0;
    }

    // Clean up enemies killed by towers
    const towerSpawns = [];
    const after = [];
    for (const e of lane.enemies) {
      if (e.hp <= 0) tdOnKill(room, lane, e, events, pid, towerSpawns);
      else after.push(e);
    }
    lane.enemies = [...after, ...towerSpawns];

    // Auto-send: fire automatically when meter threshold is reached
    const pws = room.players.get(pid);
    if (!pws || !pws._bot) { // human players only
      const as = lane.autoSend;
      if (as && as.enabled) {
        // Only fire when the meter reaches the exact configured package threshold
        const bestPkg = (TD_SEND_PACKAGES[as.packageIdx] && lane.sendMeter >= TD_SEND_PACKAGES[as.packageIdx].pts) ? as.packageIdx : -1;
        if (bestPkg >= 0) {
          const targets = td.order.filter(q => q !== pid && td.lanes[q] && td.lanes[q].alive);
          if (targets.length) {
            let tgt;
            if (as.targeting === 'lowest_hp')  tgt = targets.reduce((a,b) => td.lanes[a].baseHp <= td.lanes[b].baseHp ? a : b);
            else if (as.targeting === 'highest_hp') tgt = targets.reduce((a,b) => td.lanes[a].baseHp >= td.lanes[b].baseHp ? a : b);
            else tgt = targets[Math.floor(Math.random() * targets.length)];
            tdSendEnemies(room, pid, bestPkg, tgt);
          }
        }
      }
    }

    // Per-lane end-of-wave detection
    if (lane.alive && lane.phase === 'wave' && lane.enemies.length === 0 && lane.spawnQueue.length === 0) {
      tdEndLaneWave(room, pid);
    }
  }

  // Check win condition
  tdCheckGameOver(room);
  if (!td.active) return;

  // ── Broadcast compact state ──
  const laneState = {};
  for (const pid of td.order) {
    const lane = td.lanes[pid];
    const cdMs = {}; for (const [k,v] of Object.entries(lane.abilityCooldown||{})) cdMs[k] = Math.max(0, v - now);
    const actMs = {}; for (const [k,v] of Object.entries(lane.abilityActive||{})) actMs[k] = Math.max(0, v.until - now);
    laneState[pid] = {
      baseHp: lane.baseHp, gold: lane.gold, alive: lane.alive,
      sendMeter: lane.sendMeter, kills: lane.killsThisWave, sent: lane.sentCount,
      wave: lane.wave, phase: lane.phase,
      phaseRemainingMs: lane.phase === 'prep' ? Math.max(0, lane.phaseEndsAt - now) : 0,
      towers: lane.towers.map(tdSerializeTower),
      enemies: lane.enemies.map(e => {
        const p = tdEnemyPos(td, e.dist);
        return { i: e.id, t: e.type, x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100,
                 h: Math.max(0, Math.round(e.hp / e.maxHp * 100) / 100),
                 sl: now < e.slowUntil ? 1 : 0, bn: e.burns.length ? 1 : 0,
                 fz: now < e.freezeUntil ? 1 : 0,
                 fl: e.flying ? 1 : 0, cl: e.cloaked ? 1 : 0 };
      }),
      upgrades: [...(lane.upgrades||[])],
      abilityOwned: [...(lane.abilityOwned||[])],
      abilityCooldownMs: cdMs,
      abilityActiveMs: actMs,
      autoSend: lane.autoSend,
    };
  }
  broadcastRoom(room.id, { type: 'td-state', lanes: laneState, events });
}

function tdSerializeTower(t) {
  return { id: t.id, type: t.type, level: t.level, x: t.x, y: t.y, invested: t.invested, perks: t.perks || [] };
}

// Find best target & fire. Returns true if it actually fired. `s` = resolved stats+perk flags.
function tdTowerFire(td, lane, tower, def, s, now, events, pid) {
  const inRange = [];
  for (const e of lane.enemies) {
    if (e.hp <= 0) continue;
    if (e.flying && !def.antiAir) continue;    // only antiAir towers hit flyers
    if (e.cloaked && !s.reveal) continue;      // only reveal towers hit cloakers
    const p = tdEnemyPos(td, e.dist);
    const d = Math.hypot(p.x - tower.x, p.y - tower.y);
    if (d <= s.range) inRange.push({ e, d, p });
  }
  if (!inRange.length) return false;

  // Shared damage resolver
  const resolve = (e, amount, cls) => {
    let amt = amount;
    if (s.vsBig > 1 && (e.type === 'brute' || e.type === 'armored' || e.type === 'boss' || e.type === 'colossus')) amt *= s.vsBig;
    if ((e.type === 'boss' || e.type === 'colossus') && s.bossBonus > 1) amt *= s.bossBonus;
    if (e.flying && s.vsFlying > 1) amt *= s.vsFlying;
    const useCls = (s.armorPierce && cls === 'physical') ? 'true' : cls;
    if (s.executeFrac > 0 && e.type !== 'boss' && e.type !== 'colossus' && e.maxHp > 0 && (e.hp / e.maxHp) <= s.executeFrac) {
      const d = e.hp; e.hp = 0; return d;
    }
    let dealt = tdDamageEnemy(e, amt, useCls);
    if (s.crit > 0 && Math.random() < s.crit) dealt += tdDamageEnemy(e, amt * (s.critMul - 1), useCls);
    return dealt;
  };

  if (def.behavior === 'frost') {
    for (const { e } of inRange) {
      if (s.freezeChance > 0 && Math.random() < s.freezeChance && !TD_ENEMIES[e.type].slowImmune) e.freezeUntil = now + 800;
      e.slowUntil = now + s.slowMs;
      e.slowFactor = 1 - s.slow;
      if (s.shatter) e.shatterUntil = now + s.slowMs;
    }
    events.push({ ev: 'frost', pid, tx: tower.x, ty: tower.y });
    return true;
  }

  if (def.behavior === 'burn') {
    const ordered = inRange.slice().sort((a, b) => b.e.dist - a.e.dist);
    const targets = ordered.slice(0, s.burnTargets);
    for (const c of targets) {
      const e = c.e;
      if (e.burns.length < s.burnStacks) e.burns.push({ dps: s.burn, until: now + s.burnMs });
      else e.burns[e.burns.length - 1] = { dps: s.burn, until: now + s.burnMs };
      events.push({ ev: 'burn', pid, tx: tower.x, ty: tower.y, ex: c.p.x, ey: c.p.y });
    }
    if (s.burnSpread) {
      const tset = new Set(targets.map(c => c.e.id));
      let near = null, nd = 1.8;
      for (const c of inRange) {
        if (tset.has(c.e.id)) continue;
        for (const tg of targets) { const dd = Math.hypot(c.p.x - tg.p.x, c.p.y - tg.p.y); if (dd < nd) { nd = dd; near = c; } }
      }
      if (near && near.e.burns.length < s.burnStacks) near.e.burns.push({ dps: s.burn, until: now + s.burnMs });
    }
    return true;
  }

  if (def.behavior === 'chain') {
    inRange.sort((a, b) => a.d - b.d);
    const hits = inRange.slice(0, s.chains);
    const chainPts = [{ x: tower.x, y: tower.y }];
    let amp = 1;
    for (const c of hits) {
      const dealt = tdDamageEnemy(c.e, s.damage * amp, def.dmgClass);
      if (s.staticSlow > 0 && !TD_ENEMIES[c.e.type].slowImmune) {
        c.e.slowUntil = Math.max(c.e.slowUntil, now + 1000);
        c.e.slowFactor = Math.min(c.e.slowFactor || 1, 1 - s.staticSlow);
      }
      chainPts.push({ x: c.p.x, y: c.p.y });
      events.push({ ev: 'hit', pid, ex: c.p.x, ey: c.p.y, dmg: Math.round(dealt) });
      amp *= s.amplify;
    }
    events.push({ ev: 'chain', pid, pts: chainPts });
    return true;
  }

  if (def.behavior === 'splash') {
    let target = inRange[0];
    for (const c of inRange) if (c.e.dist > target.e.dist) target = c;
    const cx = target.p.x, cy = target.p.y;
    for (const e of lane.enemies) {
      if (e.hp <= 0) continue;
      const p = tdEnemyPos(td, e.dist);
      if (Math.hypot(p.x - cx, p.y - cy) <= s.splash) {
        const dealt = resolve(e, s.damage, def.dmgClass);
        if (s.napalm && e.burns.length < 3) e.burns.push({ dps: Math.round(s.damage * 0.1) + 4, until: now + 2500 });
        events.push({ ev: 'hit', pid, ex: p.x, ey: p.y, dmg: Math.round(dealt) });
      }
    }
    events.push({ ev: 'splash', pid, x: cx, y: cy, r: s.splash, tx: tower.x, ty: tower.y });
    return true;
  }

  if (def.behavior === 'sniper') {
    let target = inRange[0];
    for (const c of inRange) if (c.e.hp > target.e.hp) target = c;
    let total = 0;
    for (let k = 0; k < s.multishot; k++) { if (target.e.hp <= 0) break; total += resolve(target.e, s.damage, def.dmgClass); }
    events.push({ ev: 'snipe', pid, tx: tower.x, ty: tower.y, ex: target.p.x, ey: target.p.y, dmg: Math.round(total) });
    return true;
  }

  // ── New tower behaviors ──
  if (def.behavior === 'missile') {
    for (let k = 0; k < (s.multishot || 1); k++) {
      // Prioritize flying targets (furthest first), fallback to any furthest enemy
      let target = null;
      for (const c of inRange) if (c.e.flying && c.e.hp > 0 && (!target || c.e.dist > target.e.dist)) target = c;
      if (!target) { target = inRange[0]; for (const c of inRange) if (c.e.dist > target.e.dist) target = c; }
      const cx = target.p.x, cy = target.p.y;
      for (const e of lane.enemies) {
        if (e.hp <= 0) continue;
        const p = tdEnemyPos(td, e.dist);
        if (Math.hypot(p.x - cx, p.y - cy) <= s.splash) {
          events.push({ ev: 'hit', pid, ex: p.x, ey: p.y, dmg: Math.round(resolve(e, s.damage, def.dmgClass)) });
        }
      }
      events.push({ ev: 'splash', pid, x: cx, y: cy, r: s.splash, tx: tower.x, ty: tower.y });
    }
    return true;
  }

  if (def.behavior === 'laser') {
    inRange.sort((a, b) => a.d - b.d);
    const targets = inRange.slice(0, s.laserChains);
    let dmgMul = 1;
    if (s.overcharge) { tower.shotCount = (tower.shotCount || 0) + 1; if (tower.shotCount % 5 === 0) dmgMul = 3; }
    for (const c of targets) {
      const dealt = tdDamageEnemy(c.e, s.damage * dmgMul, 'true');
      if (s.laserSlow > 0 && !TD_ENEMIES[c.e.type].slowImmune) {
        c.e.slowUntil = Math.max(c.e.slowUntil, now + 1500);
        c.e.slowFactor = Math.min(c.e.slowFactor || 1, 1 - s.laserSlow);
      }
      events.push({ ev: 'snipe', pid, tx: tower.x, ty: tower.y, ex: c.p.x, ey: c.p.y, dmg: Math.round(dealt) });
    }
    return true;
  }

  if (def.behavior === 'venom') {
    const ordered = inRange.slice().sort((a, b) => b.e.dist - a.e.dist);
    const targets = ordered.slice(0, s.venomTargets);
    for (const c of targets) {
      const e = c.e;
      const venomStacks = e.burns.filter(b => b.isVenom);
      if (venomStacks.length < s.venomStacks) {
        e.burns.push({ dps: s.venom, until: now + s.venomMs, isVenom: true });
      } else {
        venomStacks.sort((a, b) => a.until - b.until);
        venomStacks[0].until = now + s.venomMs; venomStacks[0].dps = s.venom;
      }
      if (s.venomSlow > 0 && !TD_ENEMIES[e.type].slowImmune) {
        e.slowUntil = Math.max(e.slowUntil, now + s.venomMs);
        e.slowFactor = Math.min(e.slowFactor || 1, 1 - s.venomSlow);
      }
      if (s.venomCorrosive) e.venomCorrosiveUntil = now + s.venomMs;
      events.push({ ev: 'venom', pid, tx: tower.x, ty: tower.y, ex: c.p.x, ey: c.p.y });
    }
    if (s.venomSpread) {
      const tset = new Set(targets.map(c => c.e.id));
      let spread = 0;
      for (const c of inRange) {
        if (tset.has(c.e.id) || spread >= 2) continue;
        const vs = c.e.burns.filter(b => b.isVenom);
        if (vs.length < s.venomStacks) { c.e.burns.push({ dps: s.venom, until: now + s.venomMs, isVenom: true }); spread++; }
      }
    }
    return true;
  }

  if (def.behavior === 'railgun') {
    // Fires through ALL enemies in range (furthest first); reuses chain visual
    const ordered = inRange.slice().sort((a, b) => b.e.dist - a.e.dist);
    const pts = [{ x: tower.x, y: tower.y }];
    for (const c of ordered) {
      if (c.e.hp <= 0) continue;
      const dealt = resolve(c.e, s.damage, def.dmgClass);
      if (s.emp && !TD_ENEMIES[c.e.type].slowImmune) c.e.freezeUntil = Math.max(c.e.freezeUntil, now + 1500);
      pts.push({ x: c.p.x, y: c.p.y });
      events.push({ ev: 'hit', pid, ex: c.p.x, ey: c.p.y, dmg: Math.round(dealt), tx: tower.x, ty: tower.y });
    }
    events.push({ ev: 'chain', pid, pts });
    return true;
  }

  // single (arrow): furthest-along enemies (Piercing hits several)
  const ordered = inRange.slice().sort((a, b) => b.e.dist - a.e.dist).slice(0, s.pierce);
  for (const c of ordered) {
    const dealt = resolve(c.e, s.damage, def.dmgClass);
    events.push({ ev: 'hit', pid, ex: c.p.x, ey: c.p.y, dmg: Math.round(dealt), tx: tower.x, ty: tower.y, single: 1 });
  }
  return true;
}

function tdOnKill(room, lane, enemy, events, pid, spawned) {
  const def = TD_ENEMIES[enemy.type];
  const reward = Math.round(def.reward * (enemy.rewardMul || 1));
  lane.gold += reward + ((lane.amps && lane.amps.killGold) || 0);
  lane.killsThisWave++;
  const rawPts = def.sendPts * (enemy.sendMul || 1) * ((lane.amps && lane.amps.sendAmp) || 1);
  if (rawPts > 0) lane.sendMeter += Math.max(1, Math.round(rawPts));
  const p = tdEnemyPos(room.td, enemy.dist);
  events.push({ ev: 'kill', pid, etype: enemy.type, ex: p.x, ey: p.y, reward });
  // Split on death
  if (def.splitInto && spawned) {
    for (const stype of def.splitInto) {
      const sdef = TD_ENEMIES[stype];
      if (!sdef) continue;
      const hp = Math.max(1, Math.round(sdef.hp));
      const ne = {
        id: room.td.nextEnemyId++, type: stype, hp, maxHp: hp,
        dist: Math.max(0, enemy.dist - 0.5), slowUntil: 0, slowFactor: 1,
        freezeUntil: 0, shatterUntil: 0, burns: [],
        sentBy: enemy.sentBy, spdMul: enemy.spdMul || 1,
        rewardMul: enemy.rewardMul || 1, sendMul: 0,
      };
      if (sdef.blink) ne.blinkNext = Date.now() + 1500;
      if (sdef.cloaked) ne.cloaked = true;
      if (sdef.flying) ne.flying = true;
      spawned.push(ne);
    }
    events.push({ ev: 'split', pid, ex: p.x, ey: p.y });
  }
}

function tdEliminatePlayer(room, pid, isDisconnect) {
  const td = room.td;
  const lane = td.lanes[pid];
  if (!lane || !lane.alive) return;
  lane.alive = false;
  lane.enemies = [];
  lane.spawnQueue = [];
  td.eliminationOrder.push({ id: pid, name: lane.name, wave: lane.wave, hpAtDeath: lane.baseHp });
  broadcastRoom(room.id, {
    type: 'td-player-eliminated', playerId: pid, name: lane.name,
    reason: isDisconnect ? 'disconnect' : 'base-destroyed', wave: lane.wave,
  });
}

function tdCheckGameOver(room) {
  const td = room.td;
  if (!td || !td.active) return;
  const alive = td.order.filter(pid => td.lanes[pid].alive);
  if (alive.length > 1) return;

  td.active = false;
  if (td.tickInterval) { clearInterval(td.tickInterval); td.tickInterval = null; }

  let winnerId = alive[0] || null;
  // Build final ranking: survivors first, then by survival (later wave / higher HP at death ranks higher).
  const ranking = [];
  if (winnerId) ranking.push({ id: winnerId, name: td.lanes[winnerId].name, place: 1 });
  const elims = [...td.eliminationOrder].sort((a, b) => b.wave - a.wave || b.hpAtDeath - a.hpAtDeath);
  let place = ranking.length + 1;
  for (const e of elims) {
    if (e.id === winnerId) continue;
    ranking.push({ id: e.id, name: e.name, place: place++ });
  }

  if (winnerId) {
    const p = room.players.get(winnerId);
    if (p) {
      // Persist a win for the leaderboard (mirrors other win-increment games)
      send(p.ws, { type: 'td-record-win' });
    }
  }

  const maxWave = Math.max(...td.order.map(p => td.lanes[p].wave));
  broadcastRoom(room.id, { type: 'td-game-over', winnerId, winnerName: winnerId ? td.lanes[winnerId].name : null, ranking, wave: maxWave });
  room.status = 'waiting';
  broadcastLobby();
  log('info', 'td-game-over', { roomId: room.id, winner: winnerId ? td.lanes[winnerId].name : '(none)', wave: td.wave });
}

// Detect end of wave: all alive lanes have no enemies & empty spawn queue while in wave phase.
// ── GeoGuessr helpers ────────────────────────────────────────────

function geoHaversine(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function geoCalcScore(distKm) {
  return Math.max(0, Math.floor(1000 * Math.exp(-distKm / 2000)));
}

function geoStartViewPhase(room) {
  const g = room.geo;
  if (!g || !g.active) return;
  const effectiveTotal = Math.min(g.totalRounds, g.rounds.length);
  if (g.currentRound >= effectiveTotal) { geoEndGame(room); return; }
  g.phase = 'viewing';
  g.viewStart = Date.now();
  g.ready = new Set();
  g.guesses = {};
  const round = g.rounds[g.currentRound];
  broadcastRoom(room.id, {
    type: 'geo-round-start',
    round: g.currentRound + 1, total: effectiveTotal,
    photoUrl: round.photoUrl, title: round.title || '',
    country: g.difficulty !== 'nohints' ? (round.country || '') : '',
    city: g.difficulty !== 'nohints' ? (round.city || '') : '',
  });
  g.phaseTimer = setTimeout(() => {
    const r = rooms.get(room.id);
    if (r?.geo?.phase === 'viewing') geoStartGuessPhase(r);
  }, 30000);
}

function geoStartGuessPhase(room) {
  const g = room.geo;
  if (!g || !g.active) return;
  g.phase = 'guessing';
  g.guessStart = Date.now();
  broadcastRoom(room.id, { type: 'geo-guess-phase', timeLimit: 45 });
  g.phaseTimer = setTimeout(() => {
    const r = rooms.get(room.id);
    if (r?.geo?.phase === 'guessing') geoResolveRound(r);
  }, 45000);
}

function geoResolveRound(room) {
  const g = room.geo;
  if (!g || !g.active) return;
  g.phase = 'reveal';
  const round = g.rounds[g.currentRound];
  const effectiveTotal = Math.min(g.totalRounds, g.rounds.length);
  const results = [];
  let winnerId = null, bestDist = Infinity;
  for (const [pid, p] of room.players) {
    const guess = g.guesses[pid];
    let distKm = 20000, roundScore = 0, speedBonus = 0;
    let guessLat = null, guessLng = null;
    if (guess) {
      guessLat = guess.lat; guessLng = guess.lng;
      distKm = geoHaversine(round.lat, round.lng, guess.lat, guess.lng);
      roundScore = geoCalcScore(distKm);
      const elapsedS = (guess.confirmedAt - g.guessStart) / 1000;
      const remaining = 45 - elapsedS;
      if (remaining > 20) speedBonus = Math.floor(100 * (remaining - 20) / 25);
      if (distKm < bestDist) { bestDist = distKm; winnerId = pid; }
    }
    const total = roundScore + speedBonus;
    g.scores[pid] = (g.scores[pid] || 0) + total;
    results.push({ id: pid, name: p.name, lat: guessLat, lng: guessLng,
      distKm: Math.round(distKm), roundScore, speedBonus, totalRoundScore: total,
      cumulativeScore: g.scores[pid] });
  }
  g.roundHistory.push({ round: g.currentRound + 1, photoUrl: round.photoUrl,
    correctLat: round.lat, correctLng: round.lng,
    country: round.country || '', city: round.city || '', title: round.title || '', results });
  broadcastRoom(room.id, {
    type: 'geo-round-reveal',
    round: g.currentRound + 1, total: effectiveTotal,
    correctLat: round.lat, correctLng: round.lng,
    country: round.country || '', city: round.city || '', title: round.title || '',
    results, winnerId,
  });
  g.currentRound++;
  const nextRound = g.currentRound;
  const geoRoomId = room.id;
  g.phaseTimer = setTimeout(() => {
    const r = rooms.get(geoRoomId);
    if (!r?.geo?.active) return;
    if (nextRound >= Math.min(r.geo.totalRounds, r.geo.rounds.length)) geoEndGame(r);
    else geoStartViewPhase(r);
  }, 8000);
}

function geoEndGame(room) {
  const g = room.geo;
  if (!g) return;
  if (g.phaseTimer) { clearTimeout(g.phaseTimer); g.phaseTimer = null; }
  g.active = false; g.phase = 'done';
  room.status = 'waiting';
  let winnerId = null, winnerScore = -1;
  const finalScores = [];
  for (const [pid] of room.players) {
    const score = g.scores[pid] || 0;
    finalScores.push({ id: pid, name: room.players.get(pid)?.name || '?', score });
    if (score > winnerScore) { winnerScore = score; winnerId = pid; }
  }
  broadcastRoom(room.id, {
    type: 'geo-game-over', winnerId,
    winnerName: room.players.get(winnerId)?.name || '?',
    finalScores, roundHistory: g.roundHistory,
  });
  broadcastLobby();
  log('info', 'geo-game-over', { roomId: room.id, winnerId, score: winnerScore });
}

// Wikimedia API policy requires a descriptive User-Agent; omitting it causes aggressive rate limiting
const GEO_UA = 'ArenaMultiplayerGames/1.0 (multiplayer-arena; https://arena-games.onrender.com)';
function geoFetch(url, timeoutMs = 7000) {
  return fetch(url, { headers: { 'User-Agent': GEO_UA, 'Api-User-Agent': GEO_UA }, signal: AbortSignal.timeout(timeoutMs) });
}

async function resolveWikimediaThumb(filename) {
  try {
    const apiUrl = `https://commons.wikimedia.org/w/api.php?action=query&titles=${encodeURIComponent('File:' + filename)}&prop=imageinfo&iiprop=url&iiurlwidth=1200&format=json&origin=*`;
    const resp = await geoFetch(apiUrl, 5000);
    if (!resp.ok) { log('warn', 'geo-thumb-http', { file: filename.slice(0, 60), status: resp.status }); return null; }
    const data = await resp.json();
    const page = Object.values(data.query?.pages || {})[0];
    const url = page?.imageinfo?.[0]?.thumburl || page?.imageinfo?.[0]?.url;
    if (url && /\.(jpg|jpeg|png|webp|gif)/i.test(url)) return url;
    log('warn', 'geo-thumb-badext', { file: filename.slice(0, 60), url: String(url).slice(0, 80) });
    return null;
  } catch (e) { log('warn', 'geo-thumb-err', { file: filename.slice(0, 60), err: String(e).slice(0, 80) }); return null; }
}

async function fetchWikipediaPhoto(wikiTitle, lat, lng, meta) {
  try {
    const url = `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(wikiTitle)}&prop=pageimages&pithumbsize=1200&format=json&origin=*`;
    const resp = await geoFetch(url, 6000);
    if (!resp.ok) { log('warn', 'geo-wp-http', { title: wikiTitle, status: resp.status }); return null; }
    const data = await resp.json();
    for (const page of Object.values(data.query?.pages || {})) {
      if (page.thumbnail?.source) {
        log('debug', 'geo-wp-ok', { title: wikiTitle });
        return { photoUrl: page.thumbnail.source, lat, lng, country: meta.country || '?', city: meta.city || '?', difficulty: meta.difficulty || 'medium', title: meta.title || wikiTitle.replace(/_/g, ' ') };
      }
    }
    log('warn', 'geo-wp-nothumb', { title: wikiTitle });
    return null;
  } catch (e) { log('warn', 'geo-wp-err', { title: wikiTitle, err: String(e).slice(0, 80) }); return null; }
}

async function fetchWikimediaTextSearch(searchTerm, lat, lng, meta) {
  try {
    // gsrnamespace and gsrlimit are the correct prefixed params for generator=search
    const url = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(searchTerm)}&gsrlimit=5&prop=imageinfo&iiprop=url&iiurlwidth=1200&format=json&origin=*`;
    const resp = await geoFetch(url, 6000);
    if (!resp.ok) { log('warn', 'geo-textsearch-http', { term: searchTerm.slice(0,40), status: resp.status }); return null; }
    const data = await resp.json();
    const pages = Object.values(data.query?.pages || {});
    if (data.warnings) log('warn', 'geo-textsearch-apiwarn', { term: searchTerm.slice(0,40), warn: JSON.stringify(data.warnings).slice(0,120) });
    for (const page of pages) {
      const info = page.imageinfo?.[0];
      const photoUrl = info?.thumburl || info?.url;
      if (photoUrl && /\.(jpg|jpeg|png|webp)/i.test(photoUrl)) {
        log('debug', 'geo-textsearch-ok', { term: searchTerm.slice(0,40) });
        return { photoUrl, lat, lng, country: meta.country || '?', city: meta.city || '?', difficulty: meta.difficulty || 'medium', title: meta.title || searchTerm };
      }
    }
    log('warn', 'geo-textsearch-none', { term: searchTerm.slice(0,40), hits: pages.length });
    return null;
  } catch (e) { log('warn', 'geo-textsearch-err', { term: searchTerm.slice(0,40), err: String(e).slice(0, 80) }); return null; }
}

async function fetchGeoPhoto(lat, lng, meta) {
  const label = (meta.title || 'unknown').slice(0, 40);
  // Layer 1: Wikimedia Commons geosearch (50km then 200km)
  for (const radius of [50000, 200000]) {
    try {
      const url = `https://commons.wikimedia.org/w/api.php?action=query&list=geosearch&gsradius=${radius}&gscoord=${lat}|${lng}&gslimit=10&gsnamespace=6&format=json&origin=*`;
      const resp = await geoFetch(url, 6000);
      if (!resp.ok) { log('warn', 'geo-geosearch-http', { label, radius, status: resp.status }); break; }
      const data = await resp.json();
      const hits = (data.query?.geosearch || [])
        .filter(h => !/\.(pdf|ogg|ogv|webm|mp4|mp3|wav|flac|midi|djvu)$/i.test(h.title))
        .slice(0, 5);
      log('debug', 'geo-geosearch-hits', { label, radius, hits: hits.length });
      for (const hit of hits) {
        const thumbUrl = await resolveWikimediaThumb(hit.title.replace(/^File:/i, ''));
        if (thumbUrl) {
          log('debug', 'geo-photo-found', { label, layer: 'geosearch', radius });
          return { photoUrl: thumbUrl, lat: hit.lat, lng: hit.lon, country: meta.country || '?', city: meta.city || '?', difficulty: meta.difficulty || 'medium', title: hit.title.replace(/^File:/i,'').replace(/_/g,' ').replace(/\.[^.]+$/,'').slice(0,80) };
        }
      }
    } catch (e) { log('warn', 'geo-geosearch-err', { label, radius, err: String(e).slice(0, 80) }); }
  }
  // Layer 2: Wikipedia article thumbnail (reliable for famous places with wikiTitle)
  if (meta.wikiTitle) {
    const wp = await fetchWikipediaPhoto(meta.wikiTitle, lat, lng, meta);
    if (wp) { log('debug', 'geo-photo-found', { label, layer: 'wikipedia' }); return wp; }
  }
  // Layer 3 (text search) removed — returns non-location images (books, diagrams, etc.)
  log('warn', 'geo-photo-fail', { label, wikiTitle: meta.wikiTitle || 'none' });
  return null;
}

// Tracks titles used in recent games so the same location isn't repeated across games
const geoRecentTitles = new Set();
const GEO_RECENT_MAX = 40;

async function selectGeoRounds(difficulty, totalRounds, customPhotos) {
  const rounds = [];
  for (const cp of (customPhotos || [])) {
    if (rounds.length >= totalRounds) break;
    const lat = parseFloat(cp.lat), lng = parseFloat(cp.lng);
    const url = typeof cp.photoUrl === 'string' && /^https?:\/\//i.test(cp.photoUrl) ? cp.photoUrl.slice(0, 500) : null;
    if (!isFinite(lat) || !isFinite(lng) || lat < -90 || lat > 90 || !url) continue;
    rounds.push({ photoUrl: url, lat, lng, country: String(cp.country || '?').slice(0, 50), city: String(cp.city || '').slice(0, 50), title: 'Custom Photo', difficulty: 'medium' });
  }
  const needed = totalRounds - rounds.length;
  if (needed <= 0) return rounds;
  const pool = getGeoDifficultyPool(difficulty);
  // Prefer entries not seen recently; fall back to all entries if not enough fresh ones
  const fresh = pool.filter(e => !geoRecentTitles.has(e.title));
  const candidates = (fresh.length >= needed ? fresh : pool).sort(() => Math.random() - 0.5).slice(0, Math.min(needed * 3, pool.length));
  log('info', 'geo-select-start', { difficulty, totalRounds, poolSize: pool.length, fresh: fresh.length, trying: candidates.length });
  const usedUrls = new Set(rounds.map(r => r.photoUrl));
  // Sequential fetching — parallel requests trigger Wikimedia 429 rate limiting
  for (const entry of candidates) {
    if (rounds.length >= totalRounds) break;
    const result = await fetchGeoPhoto(entry.lat, entry.lng, entry);
    if (result && !usedUrls.has(result.photoUrl)) {
      usedUrls.add(result.photoUrl); rounds.push(result);
      geoRecentTitles.add(entry.title);
      if (geoRecentTitles.size > GEO_RECENT_MAX) geoRecentTitles.delete(geoRecentTitles.values().next().value);
    }
  }
  log('info', 'geo-select-done', { got: rounds.length, needed: totalRounds });
  return rounds.slice(0, totalRounds);
}

function randomGeoCoord() {
  const regions = [
    [35, 60, -10, 40], [20, 40, -10, 55], [-35, 35, -20, 55],
    [5, 55, 60, 145], [25, 50, -130, -60], [-55, 15, -80, -35], [-45, -10, 110, 180],
  ];
  const r = regions[Math.floor(Math.random() * regions.length)];
  return { lat: r[0] + Math.random() * (r[1] - r[0]), lng: r[2] + Math.random() * (r[3] - r[2]) };
}

function getGeoDifficultyPool(difficulty) {
  if (difficulty === 'easy') return GEO_DB.filter(e => e.difficulty === 'easy');
  if (difficulty === 'hard' || difficulty === 'nohints') return GEO_DB.filter(e => e.difficulty !== 'easy');
  return GEO_DB;
}

// ── Cryptogram helpers ───────────────────────────────────────────
// [text, author, category, difficulty, optional_fun_fact]
const CG_QUOTES = [
  // EASY (30-50 chars)
  ["Be yourself; everyone else is taken.","Oscar Wilde","humor","e","Wilde made this quip in conversation and it spread worldwide after his death."],
  ["All that glitters is not gold.","Shakespeare","movie","e","The original line from 1596 reads 'All that glisters is not gold.'"],
  ["Do or do not, there is no try.","Yoda, Star Wars","movie","e","Said to Luke Skywalker in The Empire Strikes Back (1980)."],
  ["The best revenge is massive success.","Frank Sinatra","motivation","e"],
  ["It always seems impossible until it's done.","Nelson Mandela","motivation","e","Mandela spent 27 years in prison before leading South Africa to democracy."],
  ["Time you enjoy wasting is not wasted time.","Bertrand Russell","philosophy","e"],
  ["Float like a butterfly, sting like a bee.","Muhammad Ali","history","e","Ali's trainer Bundini Brown first coined this phrase."],
  ["Well-behaved women rarely make history.","Laurel Thatcher Ulrich","history","e","Written in a 1976 academic article about Puritan funeral sermons."],
  ["Life is what happens while you make plans.","John Lennon","music","e","Lennon included a version of this in the song Beautiful Boy (1980)."],
  ["Happiness is not something readymade.","Dalai Lama","philosophy","e"],
  ["The pen is mightier than the sword.","Edward Bulwer-Lytton","history","e","From the 1839 play Richelieu."],
  ["A smile is the best makeup a girl can wear.","Marilyn Monroe","humor","e"],
  ["Give me liberty, or give me death!","Patrick Henry","history","e","Delivered in 1775 to spark the American Revolution."],
  ["With great power comes great responsibility.","Stan Lee, Spider-Man","movie","e","First appeared in Amazing Fantasy #15 (1962)."],
  ["Every cloud has a silver lining.","English Proverb","motivation","e"],
  ["I feel the need, the need for speed.","Top Gun","movie","e","Said by Maverick and Goose in the 1986 film."],
  ["A camel is a horse designed by committee.","Alec Issigonis","humor","e","Issigonis designed the Mini and made this quip about committee design."],
  ["Truth is rarely pure and never simple.","Oscar Wilde","philosophy","e","From The Importance of Being Earnest (1895)."],
  ["The unexamined life is not worth living.","Socrates","philosophy","e","Socrates said this at his trial, choosing death over exile."],
  ["He who laughs last laughs best.","Proverb","humor","e"],
  ["Not all those who wander are lost.","J.R.R. Tolkien","motivation","e","From the poem in The Fellowship of the Ring."],
  ["Failure is only the opportunity to begin again.","Henry Ford","motivation","e"],
  ["An eye for an eye makes the whole world blind.","Mahatma Gandhi","history","e"],
  ["Music is the shorthand of emotion.","Leo Tolstoy","music","e"],
  ["Patience is the key to paradise.","Islamic Proverb","tunisian","e","In Arabic: Assabr miftah al-faraj."],
  ["The eye cannot see its own eyelash.","Arabic Proverb","tunisian","e","Means we are blind to our own faults."],
  ["A good friend is worth more than silver or gold.","Tunisian Proverb","tunisian","e"],
  ["In the beginning was the Word.","The Bible, John 1:1","history","e"],
  ["To boldly go where no man has gone before.","Star Trek","movie","e","The original TV series opening narration from 1966."],
  ["Why so serious? Let's put a smile on that face.","The Dark Knight","movie","e","Said by Heath Ledger's Joker in the 2008 film."],
  ["I'm going to make him an offer he can't refuse.","The Godfather","movie","e","Said by Marlon Brando as Don Corleone in 1972."],
  ["Keep your friends close, and your enemies closer.","The Godfather Part II","movie","e"],
  ["You talking to me? There is no one else here.","Taxi Driver, paraphrase","movie","e","De Niro improvised the original scene."],
  ["The stuff that dreams are made of.","The Maltese Falcon","movie","e","Said by Humphrey Bogart in the 1941 classic."],
  ["After all, tomorrow is another day.","Gone with the Wind","movie","e","Scarlett O'Hara's closing line from the 1939 film."],
  ["May the odds be ever in your favor.","The Hunger Games","movie","e"],
  ["No, I am your father. Search your feelings.","Star Wars, paraphrase","movie","e","From The Empire Strikes Back."],
  ["Carpe diem. Seize the day, boys.","Dead Poets Society","movie","e","Robin Williams as Professor Keating in 1989."],
  ["Life is like a box of chocolates.","Forrest Gump","movie","e","Forrest's mama told him this in the 1994 film."],
  ["I am inevitable. And I am Iron Man.","Avengers: Endgame","movie","e","Tony Stark's final words in the 2019 film."],
  // NORMAL (50-80 chars)
  ["Two things are infinite: the universe and human stupidity.","Albert Einstein","humor","n","Einstein may have added: 'And I'm not sure about the universe.'"],
  ["You only live once, but if you do it right, once is enough.","Mae West","humor","n"],
  ["In three words I can sum up everything about life: it goes on.","Robert Frost","philosophy","n"],
  ["I am not a product of my circumstances; I am a product of my decisions.","Stephen Covey","motivation","n","From The 7 Habits of Highly Effective People."],
  ["The only way to do great work is to love what you do.","Steve Jobs","motivation","n","From Jobs' 2005 Stanford commencement address."],
  ["I have a dream that one day this nation will rise up and live out its creed.","Martin Luther King Jr.","history","n","Delivered at the March on Washington, August 28, 1963."],
  ["Ask not what your country can do for you, ask what you can do for your country.","John F. Kennedy","history","n","From JFK's inaugural address, January 20, 1961."],
  ["We shall fight on the beaches, and we shall never surrender.","Winston Churchill","history","n","Delivered to the House of Commons on June 4, 1940."],
  ["The most common form of despair is not being who you truly are.","Soren Kierkegaard","philosophy","n"],
  ["In the middle of every difficulty lies opportunity.","Albert Einstein","motivation","n"],
  ["An investment in knowledge always pays the best interest.","Benjamin Franklin","motivation","n"],
  ["It does not matter how slowly you go as long as you do not stop.","Confucius","motivation","n"],
  ["The best time to plant a tree was 20 years ago; the second best is now.","Chinese Proverb","motivation","n"],
  ["You can't use up creativity. The more you use, the more you have.","Maya Angelou","motivation","n"],
  ["One small step for man, one giant leap for all of mankind.","Neil Armstrong","history","n","Armstrong landed on the moon on July 20, 1969."],
  ["Imagination is more important than knowledge, for knowledge is limited.","Albert Einstein","philosophy","n"],
  ["You've got to ask yourself one question: do I feel lucky? Well, do ya, punk?","Dirty Harry","movie","n","From the 1971 Clint Eastwood film."],
  ["You can't handle the truth! Son, we live in a world with walls.","A Few Good Men, paraphrase","movie","n"],
  ["Get busy living, or get busy dying. That is the only real choice.","The Shawshank Redemption","movie","n","Said by Andy Dufresne in the 1994 film."],
  ["Why do we fall? So we can learn to pick ourselves back up.","Batman Begins","movie","n"],
  ["There is no greater agony than bearing an untold story inside you.","Maya Angelou","motivation","n","From I Know Why the Caged Bird Sings."],
  ["The only true wisdom is in knowing you know nothing at all.","Socrates","philosophy","n"],
  ["What we think, we become. Our thoughts shape our entire world.","Buddha","philosophy","n"],
  ["The lion does not turn around when a small dog barks at him.","African Proverb","tunisian","n"],
  ["He who does not travel does not fully know the value of other men.","Ibn Battuta","tunisian","n","Ibn Battuta traveled over 75,000 miles in the 14th century."],
  ["Knowledge without action is like a tree without fruit.","Arabic Proverb","tunisian","n"],
  ["One good thing about music is that when it hits you, you feel no pain.","Bob Marley","music","n"],
  ["Always forgive your enemies; nothing annoys them so much.","Oscar Wilde","humor","n"],
  ["I have not failed. I've just found 10,000 ways that won't work.","Thomas Edison","motivation","n"],
  ["Do not go where the path may lead; go instead where there is no path.","Ralph Waldo Emerson","motivation","n"],
  ["We are what we repeatedly do. Excellence is not an act, but a habit.","Aristotle","philosophy","n"],
  ["The secret of change is to focus your energy on building the new.","Socrates","motivation","n"],
  ["People will forget what you said, but never how you made them feel.","Maya Angelou","motivation","n"],
  ["A day without laughter is a day wasted. Make someone smile today.","Charlie Chaplin, adapted","humor","n"],
  ["Behind every great man there is a great woman rolling her eyes.","Jim Carrey","humor","n"],
  ["Stars cannot shine without darkness. Embrace your struggles.","Proverb","motivation","n"],
  ["To change the world, you must first change yourself from the inside out.","Mahatma Gandhi","motivation","n"],
  ["Music gives wings to the mind, flight to the imagination, and life to everything.","Plato","music","n"],
  ["In seeking wisdom you are wise; imagining you have attained it, you are a fool.","Rabbi Ben Azai","philosophy","n"],
  ["A journey of a thousand miles begins with a single step forward.","Lao Tzu","motivation","n"],
  ["Yesterday is history, tomorrow is a mystery, and today is a gift.","Alice Morse Earle, adapted","philosophy","n"],
  ["The privilege of a lifetime is being who you are and never apologizing for it.","Carl Jung","motivation","n"],
  ["Science without religion is lame, religion without science is blind.","Albert Einstein","philosophy","n"],
  ["Education is not the filling of a bucket, but the lighting of a fire.","William Butler Yeats","motivation","n"],
  ["If you want to know the measure of a man, watch how he treats others.","Anonymous","motivation","n"],
  // HARD (80-120 chars)
  ["The greatest glory in living lies not in never falling, but in rising every time we fall.","Nelson Mandela","motivation","h","Mandela used this idea to inspire South Africa after apartheid."],
  ["It is not death that a man should fear, but he should fear never beginning to live.","Marcus Aurelius","philosophy","h","From Meditations, written in the 2nd century AD."],
  ["In the end, it's not the years in your life that count. It's the life in your years.","Abraham Lincoln","motivation","h"],
  ["Success is not final, failure is not fatal: it is the courage to continue that counts.","Winston Churchill","motivation","h"],
  ["The most difficult thing is to make decisions, and the rest is merely tenacity and hard work.","Amelia Earhart","motivation","h","Earhart was the first woman to fly solo across the Atlantic Ocean."],
  ["You have power over your mind, not outside events. Realize this and you will find true strength.","Marcus Aurelius","philosophy","h"],
  ["Darkness cannot drive out darkness; only light can do that. Hate cannot drive out hate; only love can.","Martin Luther King Jr.","history","h","From Strength to Love (1963)."],
  ["I am not afraid of storms, for I am learning how to sail my ship through the roughest of seas.","Louisa May Alcott","motivation","h","Alcott wrote this in Little Women (1868)."],
  ["First they ignore you, then they laugh at you, then they fight you, then you win.","Mahatma Gandhi","history","h"],
  ["Logic will get you from A to B. But imagination will take you everywhere in the universe.","Albert Einstein","philosophy","h"],
  ["The way to get started is to quit talking and begin doing. Action beats intention every time.","Walt Disney","motivation","h"],
  ["The two most important days in your life are the day you are born and the day you find out why.","Mark Twain","philosophy","h"],
  ["Innovation distinguishes between a leader and a follower. Dare to be different every single day.","Steve Jobs","motivation","h"],
  ["Live as if you were to die tomorrow. Learn as if you were to live forever, growing wiser with every breath.","Mahatma Gandhi","motivation","h"],
  ["There is only one way to avoid criticism: do nothing, say nothing, and be nothing at all.","Aristotle","humor","h"],
  ["The mind that opens to a new idea never returns to its original size. That is the power of learning.","Albert Einstein","philosophy","h"],
  ["Whoever is happy will make others happy too. That is the only true measure of real human kindness.","Anne Frank","philosophy","h","From Anne Frank's diary, written while hiding from the Nazis."],
  ["We must accept finite disappointment, but we must never lose infinite hope in the face of adversity.","Martin Luther King Jr.","motivation","h"],
  ["The only person you are destined to become is the person you decide to be each single day you live.","Ralph Waldo Emerson","motivation","h"],
  ["Nothing in life is to be feared, it is only to be understood. Now is the time to understand more.","Marie Curie","philosophy","h","Curie was the first person to win two Nobel Prizes."],
  ["Education is the most powerful weapon which you can use to change the world around you.","Nelson Mandela","history","h"],
  ["He who fights with monsters should look to it that he himself does not become a monster.","Friedrich Nietzsche","philosophy","h","From Beyond Good and Evil (1886)."],
  ["For it is in giving that we receive, and in losing ourselves that we find the greatest truth.","St. Francis of Assisi","philosophy","h"],
  ["Twenty years from now you will be more disappointed by the things you didn't do than by the ones you did.","Mark Twain","motivation","h"],
  ["The greatest revolution of our generation is discovering that human beings can alter their lives.","William James","motivation","h"],
  ["Try not to become a person of success, but rather try to become a person of value and true purpose.","Albert Einstein","motivation","h"],
  ["When you reach the end of your rope, tie a knot in it and hold on with all your might.","Franklin D. Roosevelt","motivation","h"],
  ["Do what you feel in your heart to be right, even if you will be criticized no matter what you do.","Eleanor Roosevelt","motivation","h"],
  ["A ship in the harbor is safe, but that is not what ships are for. Sail into the unknown.","William G.T. Shedd","motivation","h"],
  ["The purpose of life is not to be happy alone, but to be useful, honorable, and deeply compassionate.","Ralph Waldo Emerson","philosophy","h"],
  ["A leader is one who knows the way, goes the way, and shows the way to those who are willing to follow.","John C. Maxwell","motivation","h"],
  ["Not everything that is faced can be changed, but nothing can be changed until it is faced head-on.","James Baldwin","motivation","h"],
  ["The measure of intelligence is the ability to change when change is necessary and wisdom demands it.","Albert Einstein","philosophy","h"],
  ["The world is changed by your example, not by your opinion alone, for actions speak louder than words.","Paulo Coelho","motivation","h"],
  ["Know thyself, control thyself, give of thyself to the world, and the world shall reward you greatly.","Ancient Proverb","philosophy","h"],
  ["Blessed are those who dream, for they will eventually have to wake up and make those dreams real.","Anonymous","motivation","h"],
  ["The secret of success is to know something nobody else knows, and to use it wisely and fearlessly.","Anonymous","motivation","h"],
  ["Science and religion are not enemies; they are two sides of the same coin in our search for truth.","Anonymous","philosophy","h"],
  ["In seeking wisdom you are wise; imagining that you have attained it, thou art indeed a fool.","Rabbi Ben Azai","philosophy","h"],
  ["Whoever does not know their history has neither present nor future. Learn your roots.","Arabic adapted","tunisian","h"],
  // EXPERT (120-180 chars)
  ["I've learned that people will forget what you said, people will forget what you did, but people will never forget how you made them feel.","Maya Angelou","motivation","x","Angelou is one of the most quoted women in the world."],
  ["I have a dream that my four little children will one day live in a nation where they will not be judged by the color of their skin but by their character.","Martin Luther King Jr.","history","x","Delivered at the March on Washington, DC, on August 28, 1963."],
  ["To be yourself in a world that is constantly trying to make you something else is the greatest accomplishment a human being can achieve in a lifetime.","Ralph Waldo Emerson","motivation","x"],
  ["We hold these truths to be self-evident, that all men are created equal, endowed by their Creator with certain unalienable Rights among these Life and Liberty.","Thomas Jefferson","history","x","From the United States Declaration of Independence, 1776."],
  ["The world is a book, and those who do not travel read only one page; those who travel read every chapter and write their own remarkable story.","St. Augustine, adapted","motivation","x"],
  ["Thousands of candles can be lighted from a single candle, and the life of the candle will not be shortened. Happiness never decreases by being shared.","Buddha","philosophy","x"],
  ["Our deepest fear is not that we are inadequate. Our deepest fear is that we are powerful beyond measure. It is our light, not our darkness, that most frightens us.","Marianne Williamson","motivation","x","From A Return to Love (1992)."],
  ["In the depth of winter, I finally learned that within me there lay an invincible summer. That discovery changed everything about how I faced the cold seasons of life.","Albert Camus","philosophy","x","Camus won the Nobel Prize in Literature in 1957."],
  ["Many of life's failures are people who did not realize how close they were to success when they gave up and walked away. Do not be one of them.","Thomas Edison","motivation","x"],
  ["Keep your face always toward the sunshine, and shadows will fall behind you. That is the motto of those who choose to live with joy and purpose.","Walt Whitman","motivation","x"],
  ["The key is not to prioritize what is on your schedule, but to schedule your priorities wisely, for time once lost can never be regained by anyone.","Stephen Covey","motivation","x","From The 7 Habits of Highly Effective People."],
  ["Not everything that can be counted counts, and not everything that counts can be counted. That is the paradox at the heart of all meaningful measurement.","William Bruce Cameron","philosophy","x"],
  ["I am not discouraged, because every wrong attempt discarded is another step forward toward the goal. Failure and success are two sides of the same coin.","Thomas Edison","motivation","x"],
  ["The mediocre teacher tells, the good teacher explains, the superior teacher demonstrates, and the great teacher inspires those around them every day.","William Arthur Ward","motivation","x"],
  ["If you hear a voice within you saying you cannot paint, then by all means paint and that voice will be silenced by the beauty of your own creation.","Vincent van Gogh","motivation","x"],
  ["The most wasted of all days is one without laughter, without learning, and without love. Fill each day with purpose, curiosity, and connections that matter.","Nicolas Chamfort, adapted","motivation","x"],
  ["All that is gold does not glitter, not all those who wander are lost; the old that is strong does not wither, deep roots are not reached by the frost.","J.R.R. Tolkien","music","x","From the poem in The Fellowship of the Ring."],
  ["You have brains in your head, you have feet in your shoes, you can steer yourself in any direction you choose. You are on your own and you know what you know.","Dr. Seuss","motivation","x","From Oh, the Places You'll Go! (1990)."],
  ["Yesterday is history, tomorrow is a mystery, but today is a gift; that is why they call it the present. Open it fully and live every moment with deep intention.","Anonymous","motivation","x"],
  ["The privilege of a lifetime is being who you are, standing fully in your truth, and never apologizing for the person that life and experience have shaped you to become.","Carl Jung, adapted","motivation","x"],
  ["Not the ones speaking the same language but the ones sharing the same feeling understand each other, and that understanding forms the truest bond of human friendship.","Rumi","philosophy","x","Rumi was a 13th-century Persian poet and Islamic scholar."],
  ["We do not inherit the earth from our ancestors; we borrow it from our children, and we owe them a world worth living in when they finally come of age and take our place.","Native American Proverb","tunisian","x"],
  ["In the garden of life, patience is the water that nourishes every seed; those who cannot wait will never taste the sweetest fruit that time and perseverance bring forth.","Arabic Proverb","tunisian","x"],
  ["The ink of the scholar is holier than the blood of the martyr, for knowledge is the light that guides humanity through every darkness it will ever encounter on its path.","Islamic Proverb","tunisian","x"],
  ["Whoever does not know the past has no present and no future; learn your history, honor your roots, and build upon the foundation of those who came before and paved your way.","Arabic adapted","tunisian","x"],
  ["The tongue has no bones, but it is strong enough to break a heart; use it wisely, for every word you speak leaves a permanent mark that cannot always be undone by apology.","Tunisian Proverb","tunisian","x"],
  ["Music, when soft voices die, vibrates in the memory; odours, when sweet violets sicken, live within the sense they quicken in our hearts and remain with us forever.","Percy Bysshe Shelley","music","x"],
  ["The reason we struggle with insecurity is because we compare our behind-the-scenes with everyone else's highlight reel, and inevitably find ourselves painfully wanting.","Steven Furtick","motivation","x"],
  ["Your time is limited, so don't waste it living someone else's life. Don't be trapped by dogma, which is living with the results of other people's thinking and choices.","Steve Jobs","motivation","x","From Jobs' 2005 Stanford commencement address."],
  ["Believe you can and you're halfway there; the remaining half is nothing but relentless action, unwavering persistence, and the courage to never stop trying no matter what.","Theodore Roosevelt","motivation","x"],
];

function cgGenerateCipher() {
  const nums = Array.from({length: 26}, (_, i) => i + 1);
  for (let i = 25; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [nums[i], nums[j]] = [nums[j], nums[i]];
  }
  const ltn = {}, ntl = {};
  for (let i = 0; i < 26; i++) {
    const l = String.fromCharCode(65 + i);
    ltn[l] = nums[i];
    ntl[nums[i]] = l;
  }
  return {ltn, ntl};
}

function cgEncryptQuote(text, ltn) {
  return text.toUpperCase().split('').map(ch => {
    if (/[A-Z]/.test(ch)) return {k:'l', n:ltn[ch]};
    if (ch === ' ') return {k:'s'};
    return {k:'p', c:ch};
  });
}

function cgGetPreRevealed(tokens, ntl, diff) {
  const countMap = {e:4, n:2, h:1, x:0};
  const count = countMap[diff] || 0;
  const uNums = [...new Set(tokens.filter(t => t.k === 'l').map(t => t.n))];
  for (let i = uNums.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [uNums[i], uNums[j]] = [uNums[j], uNums[i]];
  }
  return uNums.slice(0, count).map(n => ({n, l:ntl[n]}));
}

function cgPickQuote(diff, cat, usedSet) {
  const pool = CG_QUOTES.filter((q, i) => q[3] === diff && (cat === 'all' || q[2] === cat));
  let unused = pool.filter(q => !usedSet.has(CG_QUOTES.indexOf(q)));
  if (unused.length === 0) unused = pool;
  if (unused.length === 0) return null;
  return unused[Math.floor(Math.random() * unused.length)];
}

// ── Domino helpers ───────────────────────────────────────────────
function dominoCreateSet() {
  const tiles = [];
  for (let a = 0; a <= 6; a++) for (let b = a; b <= 6; b++) tiles.push({ a, b });
  return tiles;
}

function dominoShuffle(tiles) {
  for (let i = tiles.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [tiles[i], tiles[j]] = [tiles[j], tiles[i]];
  }
  return tiles;
}

function dominoHandPips(hand) {
  return hand.reduce((s, t) => s + t.a + t.b, 0);
}

function dominoCanPlay(hand, leftEnd, rightEnd) {
  if (leftEnd === null) return true; // first tile of round
  return hand.some(t => t.a === leftEnd || t.b === leftEnd || t.a === rightEnd || t.b === rightEnd);
}

function dominoIsBlocked(dm) {
  if (dm.boneyard.length > 0) return false;
  for (const [, hand] of dm.hands) {
    if (dominoCanPlay(hand, dm.leftEnd, dm.rightEnd)) return false;
  }
  return true;
}

function dominoNextTurn(dm) {
  dm.turnIdx = (dm.turnIdx + 1) % dm.turnOrder.length;
  return dm.turnOrder[dm.turnIdx];
}

function dominoStartRound(room, firstPlayerId, isFirstRound) {
  const dm = room.domino;
  const tiles = dominoShuffle(dominoCreateSet());
  const order = dm.turnOrder;

  const hands = new Map();
  for (const pid of order) hands.set(pid, tiles.splice(0, 7));
  const boneyard = tiles; // leftover (0 for 4 players, 7 for 3, 14 for 2)

  // Find first player + forced starting tile
  let firstId = firstPlayerId;
  let mustPlayTile = null;

  if (isFirstRound) {
    // Highest double goes first
    outer: for (let v = 6; v >= 0; v--) {
      for (const pid of order) {
        const dbl = hands.get(pid).find(t => t.a === v && t.b === v);
        if (dbl) { firstId = pid; mustPlayTile = dbl; break outer; }
      }
    }
    // No double — highest pip total tile
    if (!firstId) {
      let maxPips = -1;
      for (const pid of order) {
        for (const t of hands.get(pid)) {
          if (t.a + t.b > maxPips) { maxPips = t.a + t.b; firstId = pid; mustPlayTile = t; }
        }
      }
    }
  } else {
    firstId = firstId || order[0];
  }

  // Reorder turnOrder so firstId goes first
  const startIdx = order.indexOf(firstId);
  const reordered = startIdx >= 0 ? [...order.slice(startIdx), ...order.slice(0, startIdx)] : order;

  dm.hands = hands;
  dm.boneyard = boneyard;
  dm.chain = [];
  dm.leftEnd = null; dm.rightEnd = null;
  dm.turnOrder = reordered;
  dm.turnIdx = 0;
  dm.roundActive = true;
  dm.passCount = 0;
  dm.lastPlayedBy = null;
  dm.mustPlayTile = mustPlayTile;

  const roundNumber = dm.roundHistory.length + 1;

  // Send each player their hand + game state
  for (const [pid, hand] of hands) {
    const p = room.players.get(pid);
    if (!p || !p.ws) continue;
    send(p.ws, {
      type: 'domino-deal',
      hand,
      turnOrder: reordered.map(rid => ({ id: rid, name: room.players.get(rid)?.name || '?', handSize: hands.get(rid)?.length || 0 })),
      currentTurn: reordered[0],
      boneyardCount: boneyard.length,
      matchScores: { ...dm.matchScores },
      mustPlayTile: pid === reordered[0] ? mustPlayTile : null,
      roundNumber,
    });
  }
  log('info', 'domino-round-start', { roomId: room.id, round: roundNumber, firstId, boneyard: boneyard.length });
}

function dominoEndRound(room, winnerId, reason) {
  const dm = room.domino;
  dm.roundActive = false;

  const allHands = {};
  for (const [pid, hand] of dm.hands) allHands[pid] = dominoHandPips(hand);

  let finalWinnerId = winnerId;
  let roundScore = 0;

  if (reason === 'emptied') {
    // Sum of opponents' pips, rounded to nearest 5
    const total = Object.entries(allHands)
      .filter(([pid]) => pid !== winnerId)
      .reduce((s, [, pips]) => s + pips, 0);
    roundScore = Math.round(total / 5) * 5;
  } else {
    // Blocked — lowest pip total wins; tiebreak = lastPlayedBy
    let minPips = Infinity;
    for (const [pid, pips] of Object.entries(allHands)) {
      if (pips < minPips || (pips === minPips && pid === dm.lastPlayedBy)) {
        minPips = pips; finalWinnerId = pid;
      }
    }
    const total = Object.values(allHands).reduce((s, p) => s + p, 0);
    roundScore = Math.round((total - (allHands[finalWinnerId] || 0)) / 5) * 5;
  }

  if (finalWinnerId) {
    dm.matchScores[finalWinnerId] = (dm.matchScores[finalWinnerId] || 0) + roundScore;
  }
  dm.lastRoundWinner = finalWinnerId;
  dm.roundHistory.push({ winner: finalWinnerId, scores: { ...dm.matchScores } });

  broadcastRoom(room.id, {
    type: 'domino-round-over',
    winnerId: finalWinnerId, reason, roundScore,
    allHands, matchScores: { ...dm.matchScores },
    winnerName: room.players.get(finalWinnerId)?.name || '?',
  });

  // Check match winner
  const matchWinner = Object.entries(dm.matchScores).find(([, s]) => s >= dm.config.target);
  if (matchWinner) {
    dm.active = false;
    room.status = 'waiting';
    broadcastRoom(room.id, {
      type: 'domino-match-over',
      winnerId: matchWinner[0], finalScores: { ...dm.matchScores },
      winnerName: room.players.get(matchWinner[0])?.name || '?',
    });
    broadcastLobby();
    // Report win for leaderboard
    const winP = room.players.get(matchWinner[0]);
    if (winP) log('info', 'domino-match-over', { winner: winP.name, roomId: room.id });
  }
}

// ── Memory Duel helpers ───────────────────────────────────────────
const MD_EMOJIS = ['🐶','🐱','🐸','🦊','🐼','🐨','🦁','🐯','🦋','🌸','🌺','🍕','🍔','🎸','🎮','🚀','🌈','⚡','🔥','💎','👑','🎯','🎪','🏆'];
const MD_COLORS = ['#6d28d9','#1d4ed8','#0891b2','#059669','#65a30d','#d97706','#dc2626','#db2777','#7c3aed','#2563eb','#0e7490','#047857','#4d7c0f','#b45309','#b91c1c','#9d174d','#5b21b6','#1e40af','#155e75','#064e3b','#365314','#78350f','#7f1d1d','#831843'];

function mdAdvanceTurn(room, fromId) {
  if (!room.md?.active) return;
  const md = room.md;
  const playerIds = [...room.players.keys()];
  const fromIdx = playerIds.indexOf(fromId);
  let nextIdx = (fromIdx + 1) % playerIds.length;
  let nextId = playerIds[nextIdx];
  let skipReason = undefined;
  if (md.penalties.has(nextId)) {
    md.penalties.delete(nextId);
    skipReason = 'steal-penalty';
    const skippedId = nextId;
    nextIdx = (nextIdx + 1) % playerIds.length;
    nextId = playerIds[nextIdx];
    broadcastRoom(room.id, { type: 'md-turn-change', activeId: skippedId, skipped: true, skipReason, nextId });
    setTimeout(() => {
      if (!room.md?.active) return;
      md.turnId = nextId;
      md.firstFlip = null;
      md.stealWindow = null;
      md.turnPhase = 'idle';
      broadcastRoom(room.id, { type: 'md-turn-change', activeId: nextId });
    }, 1500);
    return;
  }
  md.turnId = nextId;
  md.firstFlip = null;
  md.stealWindow = null;
  md.turnPhase = 'idle';
  broadcastRoom(room.id, { type: 'md-turn-change', activeId: nextId });
}

function mdEndGame(room) {
  if (!room.md) return;
  const md = room.md;
  md.active = false;
  room.status = 'waiting';
  const playerIds = [...room.players.keys()];
  let winnerId = null, highScore = -1, tie = false;
  for (const pid of playerIds) {
    const s = md.scores[pid] || 0;
    if (s > highScore) { highScore = s; winnerId = pid; tie = false; }
    else if (s === highScore) { tie = true; }
  }
  if (tie && md.lastCaptor) winnerId = md.lastCaptor;
  md.winner = winnerId;
  const winnerName = room.players.get(winnerId)?.name || '?';
  const stats = {};
  for (const pid of playerIds) {
    stats[pid] = { score: md.scores[pid] || 0, stealAttempts: md.stealStats[pid]?.attempts || 0, stealSuccesses: md.stealStats[pid]?.successes || 0, stealFailures: md.stealStats[pid]?.failures || 0, longestStreak: md.longestStreak[pid] || 0 };
  }
  broadcastRoom(room.id, { type: 'md-game-over', winnerId, winnerName, scores: { ...md.scores }, stats });
  broadcastLobby();
  log('info', 'md-end', { roomId: room.id, winnerId, winnerName });
}

const GEO_DB = [
  // ── Easy — famous landmarks ──────────────────────────────────
  { lat: 48.8584, lng: 2.2945, country: 'France', city: 'Paris', difficulty: 'easy', title: 'Eiffel Tower', wikiTitle: 'Eiffel_Tower' },
  { lat: 41.8902, lng: 12.4922, country: 'Italy', city: 'Rome', difficulty: 'easy', title: 'Colosseum', wikiTitle: 'Colosseum' },
  { lat: 27.1751, lng: 78.0421, country: 'India', city: 'Agra', difficulty: 'easy', title: 'Taj Mahal', wikiTitle: 'Taj_Mahal' },
  { lat: 40.4319, lng: 116.5704, country: 'China', city: 'Beijing', difficulty: 'easy', title: 'Great Wall of China', wikiTitle: 'Great_Wall_of_China' },
  { lat: 29.9792, lng: 31.1342, country: 'Egypt', city: 'Giza', difficulty: 'easy', title: 'Pyramids of Giza', wikiTitle: 'Egyptian_pyramids' },
  { lat: 40.6892, lng: -74.0445, country: 'USA', city: 'New York', difficulty: 'easy', title: 'Statue of Liberty', wikiTitle: 'Statue_of_Liberty' },
  { lat: 51.5007, lng: -0.1246, country: 'UK', city: 'London', difficulty: 'easy', title: 'Big Ben', wikiTitle: 'Big_Ben' },
  { lat: 41.4036, lng: 2.1744, country: 'Spain', city: 'Barcelona', difficulty: 'easy', title: 'Sagrada Familia', wikiTitle: 'Sagrada_Família' },
  { lat: -33.8568, lng: 151.2153, country: 'Australia', city: 'Sydney', difficulty: 'easy', title: 'Sydney Opera House', wikiTitle: 'Sydney_Opera_House' },
  { lat: -22.9519, lng: -43.2105, country: 'Brazil', city: 'Rio de Janeiro', difficulty: 'easy', title: 'Christ the Redeemer', wikiTitle: 'Christ_the_Redeemer_(statue)' },
  { lat: 25.1972, lng: 55.2744, country: 'UAE', city: 'Dubai', difficulty: 'easy', title: 'Burj Khalifa', wikiTitle: 'Burj_Khalifa' },
  { lat: 37.9715, lng: 23.7257, country: 'Greece', city: 'Athens', difficulty: 'easy', title: 'Acropolis of Athens', wikiTitle: 'Acropolis_of_Athens' },
  { lat: -13.1631, lng: -72.5450, country: 'Peru', city: 'Cusco', difficulty: 'easy', title: 'Machu Picchu', wikiTitle: 'Machu_Picchu' },
  { lat: 13.4125, lng: 103.8660, country: 'Cambodia', city: 'Siem Reap', difficulty: 'easy', title: 'Angkor Wat', wikiTitle: 'Angkor_Wat' },
  { lat: 35.3606, lng: 138.7274, country: 'Japan', city: 'Fujiyoshida', difficulty: 'easy', title: 'Mount Fuji', wikiTitle: 'Mount_Fuji' },
  { lat: 43.8791, lng: 10.8997, country: 'Italy', city: 'Pisa', difficulty: 'easy', title: 'Leaning Tower of Pisa', wikiTitle: 'Leaning_Tower_of_Pisa' },
  { lat: 37.8199, lng: -122.4783, country: 'USA', city: 'San Francisco', difficulty: 'easy', title: 'Golden Gate Bridge', wikiTitle: 'Golden_Gate_Bridge' },
  { lat: 36.1069, lng: -112.1129, country: 'USA', city: 'Grand Canyon', difficulty: 'easy', title: 'Grand Canyon', wikiTitle: 'Grand_Canyon' },
  { lat: 48.2093, lng: 16.3728, country: 'Austria', city: 'Vienna', difficulty: 'easy', title: 'Schönbrunn Palace', wikiTitle: 'Schönbrunn_Palace' },
  { lat: 51.1789, lng: -1.8262, country: 'UK', city: 'Wiltshire', difficulty: 'easy', title: 'Stonehenge', wikiTitle: 'Stonehenge' },
  { lat: 36.3932, lng: 25.4615, country: 'Greece', city: 'Santorini', difficulty: 'easy', title: 'Santorini Caldera', wikiTitle: 'Santorini' },
  { lat: 45.4371, lng: 12.3328, country: 'Italy', city: 'Venice', difficulty: 'easy', title: 'Venice Grand Canal', wikiTitle: 'Grand_Canal_(Venice)' },
  { lat: 55.7558, lng: 37.6173, country: 'Russia', city: 'Moscow', difficulty: 'easy', title: 'Red Square', wikiTitle: 'Red_Square' },
  { lat: 39.9163, lng: 116.3972, country: 'China', city: 'Beijing', difficulty: 'easy', title: 'Forbidden City', wikiTitle: 'Forbidden_City' },
  { lat: 20.9101, lng: 107.1839, country: 'Vietnam', city: 'Ha Long Bay', difficulty: 'easy', title: 'Ha Long Bay', wikiTitle: 'Ha_Long_Bay' },
  { lat: 30.3285, lng: 35.4444, country: 'Jordan', city: 'Petra', difficulty: 'easy', title: 'Petra Treasury', wikiTitle: 'Petra' },
  { lat: 38.6431, lng: 34.8289, country: 'Turkey', city: 'Nevşehir', difficulty: 'easy', title: 'Cappadocia', wikiTitle: 'Cappadocia' },
  { lat: 43.0799, lng: -79.0747, country: 'Canada', city: 'Niagara', difficulty: 'easy', title: 'Niagara Falls', wikiTitle: 'Niagara_Falls' },
  { lat: -3.0674, lng: 37.3556, country: 'Tanzania', city: 'Kilimanjaro', difficulty: 'easy', title: 'Mount Kilimanjaro', wikiTitle: 'Mount_Kilimanjaro' },
  { lat: -17.9243, lng: 25.8572, country: 'Zimbabwe', city: 'Victoria Falls', difficulty: 'easy', title: 'Victoria Falls', wikiTitle: 'Victoria_Falls' },
  { lat: -33.9625, lng: 18.4107, country: 'South Africa', city: 'Cape Town', difficulty: 'easy', title: 'Table Mountain', wikiTitle: 'Table_Mountain' },
  { lat: -25.3444, lng: 131.0369, country: 'Australia', city: 'Northern Territory', difficulty: 'easy', title: 'Uluru', wikiTitle: 'Uluru' },
  // ── Tunisia (20 entries) ──────────────────────────────────────
  { lat: 35.2965, lng: 8.6935, country: 'Tunisia', city: 'El Jem', difficulty: 'easy', title: 'Amphitheater of El Jem', wikiTitle: 'El_Djem' },
  { lat: 36.7992, lng: 10.1714, country: 'Tunisia', city: 'Tunis', difficulty: 'medium', title: 'Medina of Tunis', wikiTitle: 'Medina_of_Tunis' },
  { lat: 36.8705, lng: 10.3434, country: 'Tunisia', city: 'Sidi Bou Said', difficulty: 'easy', title: 'Sidi Bou Said', wikiTitle: 'Sidi_Bou_Said' },
  { lat: 35.6781, lng: 10.0517, country: 'Tunisia', city: 'Kairouan', difficulty: 'easy', title: 'Great Mosque of Kairouan', wikiTitle: 'Great_Mosque_of_Kairouan' },
  { lat: 36.4228, lng: 9.2191, country: 'Tunisia', city: 'Dougga', difficulty: 'medium', title: 'Dougga Roman Ruins', wikiTitle: 'Dougga' },
  { lat: 33.5000, lng: 8.0000, country: 'Tunisia', city: 'Tozeur', difficulty: 'medium', title: 'Chott el Djerid' },
  { lat: 33.0667, lng: 9.0167, country: 'Tunisia', city: 'Tataouine', difficulty: 'hard', title: 'Ksar Ouled Soltane' },
  { lat: 33.5406, lng: 9.9715, country: 'Tunisia', city: 'Matmata', difficulty: 'medium', title: 'Matmata Underground Houses' },
  { lat: 33.9197, lng: 8.1337, country: 'Tunisia', city: 'Tozeur', difficulty: 'medium', title: 'Tozeur Oasis' },
  { lat: 37.2736, lng: 9.8736, country: 'Tunisia', city: 'Bizerte', difficulty: 'medium', title: 'Port of Bizerte' },
  { lat: 36.4000, lng: 10.6167, country: 'Tunisia', city: 'Hammamet', difficulty: 'medium', title: 'Hammamet Beach' },
  { lat: 35.8286, lng: 10.6380, country: 'Tunisia', city: 'Sousse', difficulty: 'medium', title: 'Sousse Medina' },
  { lat: 34.7398, lng: 10.7600, country: 'Tunisia', city: 'Sfax', difficulty: 'medium', title: 'Sfax Old City' },
  { lat: 36.8528, lng: 10.3232, country: 'Tunisia', city: 'Carthage', difficulty: 'easy', title: 'Carthage Ruins' },
  { lat: 36.4533, lng: 10.7358, country: 'Tunisia', city: 'Nabeul', difficulty: 'hard', title: 'Nabeul Pottery Town' },
  { lat: 36.9553, lng: 8.7582, country: 'Tunisia', city: 'Tabarka', difficulty: 'hard', title: 'Tabarka Coastline' },
  { lat: 35.7765, lng: 10.8262, country: 'Tunisia', city: 'Monastir', difficulty: 'medium', title: 'Monastir Ribat' },
  { lat: 36.5569, lng: 8.7565, country: 'Tunisia', city: 'Jendouba', difficulty: 'hard', title: 'Bulla Regia Ruins' },
  { lat: 33.4567, lng: 9.0236, country: 'Tunisia', city: 'Douz', difficulty: 'medium', title: 'Douz Desert Gateway' },
  { lat: 33.2167, lng: 10.6833, country: 'Tunisia', city: 'Zarzis', difficulty: 'hard', title: 'Zarzis Coastal Area' },
  // ── North Africa ──────────────────────────────────────────────
  { lat: 31.6259, lng: -7.9891, country: 'Morocco', city: 'Marrakech', difficulty: 'easy', title: 'Djemaa el-Fna', wikiTitle: 'Djemaa_el-Fna' },
  { lat: 35.1686, lng: -5.2697, country: 'Morocco', city: 'Chefchaouen', difficulty: 'easy', title: 'Blue City Chefchaouen', wikiTitle: 'Chefchaouen' },
  { lat: 33.6083, lng: -7.6325, country: 'Morocco', city: 'Casablanca', difficulty: 'medium', title: 'Hassan II Mosque', wikiTitle: 'Hassan_II_Mosque' },
  { lat: 34.0641, lng: -4.9776, country: 'Morocco', city: 'Fez', difficulty: 'medium', title: 'Fes el-Bali Medina', wikiTitle: 'Fes_el-Bali' },
  { lat: 31.0475, lng: -7.1295, country: 'Morocco', city: 'Ouarzazate', difficulty: 'medium', title: 'Ait Benhaddou', wikiTitle: 'Aït_Benhaddou' },
  { lat: 29.9753, lng: 31.1376, country: 'Egypt', city: 'Giza', difficulty: 'easy', title: 'Great Sphinx of Giza', wikiTitle: 'Great_Sphinx_of_Giza' },
  { lat: 25.7188, lng: 32.6573, country: 'Egypt', city: 'Luxor', difficulty: 'easy', title: 'Karnak Temple', wikiTitle: 'Karnak' },
  { lat: 22.3372, lng: 31.6259, country: 'Egypt', city: 'Aswan', difficulty: 'easy', title: 'Abu Simbel Temple', wikiTitle: 'Abu_Simbel' },
  { lat: 30.0444, lng: 31.2357, country: 'Egypt', city: 'Cairo', difficulty: 'medium', title: 'Cairo Citadel', wikiTitle: 'Cairo_Citadel' },
  { lat: 35.4842, lng: 6.4684, country: 'Algeria', city: 'Batna', difficulty: 'hard', title: 'Timgad Roman Ruins' },
  { lat: 32.4908, lng: 3.6740, country: 'Algeria', city: 'Ghardaia', difficulty: 'hard', title: "Ghardaia M'Zab Valley" },
  { lat: 32.6387, lng: 14.2975, country: 'Libya', city: 'Al Khums', difficulty: 'hard', title: 'Leptis Magna' },
  // ── Europe ───────────────────────────────────────────────────
  { lat: 50.0755, lng: 14.4378, country: 'Czech Republic', city: 'Prague', difficulty: 'medium', title: 'Prague Castle', wikiTitle: 'Prague_Castle' },
  { lat: 52.3702, lng: 4.8952, country: 'Netherlands', city: 'Amsterdam', difficulty: 'medium', title: 'Amsterdam Canals', wikiTitle: 'Amsterdam' },
  { lat: 55.9486, lng: -3.1999, country: 'UK', city: 'Edinburgh', difficulty: 'medium', title: 'Edinburgh Castle', wikiTitle: 'Edinburgh_Castle' },
  { lat: 42.6507, lng: 18.0944, country: 'Croatia', city: 'Dubrovnik', difficulty: 'medium', title: 'Dubrovnik Old Town', wikiTitle: 'Dubrovnik' },
  { lat: 37.1767, lng: -3.5886, country: 'Spain', city: 'Granada', difficulty: 'medium', title: 'Alhambra Palace', wikiTitle: 'Alhambra' },
  { lat: 64.1355, lng: -21.8954, country: 'Iceland', city: 'Reykjavík', difficulty: 'medium', title: 'Icelandic Landscape' },
  { lat: 60.3913, lng: 5.3221, country: 'Norway', city: 'Bergen', difficulty: 'medium', title: 'Bergen Fjords' },
  { lat: 48.1351, lng: 11.5820, country: 'Germany', city: 'Munich', difficulty: 'medium', title: 'Marienplatz Munich' },
  { lat: 47.3769, lng: 8.5417, country: 'Switzerland', city: 'Zürich', difficulty: 'hard', title: 'Zurich Old Town' },
  { lat: 53.3498, lng: -6.2603, country: 'Ireland', city: 'Dublin', difficulty: 'hard', title: 'Dublin Streets' },
  // ── Asia ──────────────────────────────────────────────────────
  { lat: -8.4095, lng: 115.1889, country: 'Indonesia', city: 'Bali', difficulty: 'medium', title: 'Bali Rice Terraces' },
  { lat: 35.0116, lng: 135.7681, country: 'Japan', city: 'Kyoto', difficulty: 'medium', title: 'Kyoto Fushimi Inari' },
  { lat: 13.7563, lng: 100.5018, country: 'Thailand', city: 'Bangkok', difficulty: 'medium', title: 'Bangkok Temples' },
  { lat: 28.6139, lng: 77.2090, country: 'India', city: 'New Delhi', difficulty: 'medium', title: 'India Gate Delhi' },
  { lat: 27.9881, lng: 86.9250, country: 'Nepal', city: 'Solukhumbu', difficulty: 'hard', title: 'Everest Base Camp Area' },
  { lat: 27.4728, lng: 89.6390, country: 'Bhutan', city: 'Thimphu', difficulty: 'hard', title: 'Bhutan Mountains' },
  { lat: 4.1755, lng: 73.5093, country: 'Maldives', city: 'Malé', difficulty: 'hard', title: 'Maldives Atoll' },
  { lat: 21.1717, lng: 94.8586, country: 'Myanmar', city: 'Bagan', difficulty: 'medium', title: 'Bagan Temples' },
  { lat: 1.3521, lng: 103.8198, country: 'Singapore', city: 'Singapore', difficulty: 'medium', title: 'Singapore City' },
  // ── Americas ─────────────────────────────────────────────────
  { lat: 40.7580, lng: -73.9855, country: 'USA', city: 'New York', difficulty: 'easy', title: 'Times Square NYC' },
  { lat: 19.4326, lng: -99.1332, country: 'Mexico', city: 'Mexico City', difficulty: 'medium', title: 'Zócalo Mexico City' },
  { lat: 23.1370, lng: -82.3589, country: 'Cuba', city: 'Havana', difficulty: 'medium', title: 'Old Havana' },
  { lat: 10.4230, lng: -75.5500, country: 'Colombia', city: 'Cartagena', difficulty: 'medium', title: 'Cartagena Walled City' },
  { lat: -34.6037, lng: -58.3816, country: 'Argentina', city: 'Buenos Aires', difficulty: 'medium', title: 'Buenos Aires Centro' },
  { lat: -33.4489, lng: -70.6693, country: 'Chile', city: 'Santiago', difficulty: 'medium', title: 'Santiago de Chile' },
  { lat: -54.8019, lng: -68.3030, country: 'Argentina', city: 'Ushuaia', difficulty: 'hard', title: 'Ushuaia End of the World' },
  { lat: -13.5319, lng: -71.9675, country: 'Peru', city: 'Cusco', difficulty: 'medium', title: 'Cusco Main Square' },
  // ── Africa ───────────────────────────────────────────────────
  { lat: -2.3333, lng: 34.8333, country: 'Tanzania', city: 'Serengeti', difficulty: 'hard', title: 'Serengeti Plains' },
  { lat: 12.0320, lng: 39.0472, country: 'Ethiopia', city: 'Lalibela', difficulty: 'hard', title: 'Lalibela Rock Churches' },
  { lat: 14.7167, lng: -17.4677, country: 'Senegal', city: 'Dakar', difficulty: 'medium', title: 'Dakar Atlantic Coast' },
  // ── Oceania ──────────────────────────────────────────────────
  { lat: -36.8485, lng: 174.7633, country: 'New Zealand', city: 'Auckland', difficulty: 'medium', title: 'Auckland City' },
  { lat: -18.2861, lng: 147.6992, country: 'Australia', city: 'Queensland', difficulty: 'medium', title: 'Great Barrier Reef' },
  { lat: -38.1368, lng: 176.2497, country: 'New Zealand', city: 'Rotorua', difficulty: 'hard', title: 'Rotorua Geysers' },
  { lat: -37.8136, lng: 144.9631, country: 'Australia', city: 'Melbourne', difficulty: 'medium', title: 'Melbourne CBD' },
];

// ── Hangman helpers ───────────────────────────────────────────────
const HM_COMMON = new Set(['E','T','A','O','I','N','S','R']);
const HM_UNCOMMON = new Set(['H','L','D','C','U','M','F','P','G','W','Y','B']);
const HM_RARE = new Set(['V','K','X','J','Q','Z']);
const HM_DIFF_MULT = { easy: 1.3, medium: 1.0, hard: 0.8, expert: 0.65 };
const HM_SCORE_MULT = { easy: 1.0, medium: 1.5, hard: 2.5, expert: 4.0 };
const HM_HINTS_BUDGET = { easy: 2, medium: 2, hard: 1, expert: 0 };

function calcHangmanTries(word, difficultyTier) {
  const w = word.toUpperCase();
  const base = Math.floor(w.length * 0.8);
  const unique = new Set(w.split(''));
  let bonusRaw = 0;
  for (const ch of unique) {
    if (HM_RARE.has(ch)) bonusRaw += 0.7;
    else if (HM_UNCOMMON.has(ch)) bonusRaw += 0.3;
  }
  const bonus = Math.round(bonusRaw);
  const counts = {};
  for (const ch of w) counts[ch] = (counts[ch] || 0) + 1;
  let penaltyRaw = 0;
  for (const ch in counts) { if (counts[ch] > 1) penaltyRaw += (counts[ch] - 1) * 0.3; }
  const penalty = Math.max(0, Math.round(penaltyRaw));
  const mult = HM_DIFF_MULT[difficultyTier] || 1.0;
  let tries = Math.round((base + bonus - penalty) * mult);
  tries = Math.max(6, Math.min(14, tries));
  return { tries, breakdown: { base, bonus, penalty, mult } };
}

function calcHangmanScore({ wrong, maxWrong, hintsUsed, elapsedSeconds, difficulty, won }) {
  if (!won) return 0;
  const base = 1000;
  const wrongPenalty = wrong * (100 / Math.max(1, maxWrong)) * 0.8;
  const hintPenalty = hintsUsed * 200;
  const speedBonus = Math.max(0, 500 - elapsedSeconds * 5);
  const mult = HM_SCORE_MULT[difficulty] || 1.0;
  return Math.max(50, Math.round((base - wrongPenalty - hintPenalty + speedBonus) * mult));
}

function hangmanRating(wrong, maxWrong, won) {
  if (!won) return { stars: 0, label: '💀 Lost' };
  if (wrong === 0) return { stars: 3, label: '⭐⭐⭐ Perfect' };
  if (wrong <= 2) return { stars: 3, label: '⭐⭐⭐ Excellent' };
  if (wrong <= 4) return { stars: 2, label: '⭐⭐ Good' };
  if (wrong <= 6) return { stars: 1, label: '⭐ Survived' };
  if (wrong > maxWrong / 2) return { stars: 1, label: '😅 Close Call' };
  return { stars: 1, label: '⭐ Survived' };
}

function hw(word, category, difficulty, lang) {
  return { word: word.toUpperCase(), category, difficulty, lang: lang || 'en' };
}
function hwList(category, difficulty, words, lang) {
  return words.map(w => hw(w, category, difficulty, lang));
}

const HANGMAN_HINTS = {
  CAT: 'A small domesticated feline', DOG: "Man's best friend", LION: 'King of the jungle',
  TIGER: 'Largest wild cat with orange stripes', ELEPHANT: 'Largest land mammal with a trunk',
  GIRAFFE: 'Tallest land animal with a long neck', DOLPHIN: 'Intelligent marine mammal that clicks and whistles',
  CHEETAH: 'The fastest land animal', KANGAROO: 'Australian marsupial that hops', KOALA: 'Eucalyptus-eating Australian marsupial',
  OCTOPUS: 'Eight-armed sea creature', PENGUIN: 'Flightless bird that lives in cold climates',
  CHINA: 'Most populous country in Asia', JAPAN: 'Island nation known as the Land of the Rising Sun',
  EGYPT: 'Home of the ancient pyramids', TUNISIA: 'North African country on the Mediterranean',
  MOROCCO: 'North African kingdom famous for its medinas', BRAZIL: 'Largest country in South America',
  AUSTRALIA: 'Country and continent known for kangaroos', CHAD: 'Landlocked African country, short name',
  OMAN: 'Gulf country on the Arabian Peninsula', FIJI: 'Pacific island nation',
  PIZZA: 'Italian dish with cheese and toppings on dough', SUSHI: 'Japanese dish with vinegared rice and fish',
  HUMMUS: 'Chickpea dip popular in the Middle East', FALAFEL: 'Fried chickpea balls',
  BAKLAVA: 'Sweet layered pastry with nuts and honey', TIRAMISU: 'Italian coffee-flavored dessert',
  PHOTOSYNTHESIS: 'Process plants use to convert light into energy', GRAVITY: 'Force that pulls objects toward each other',
  MITOCHONDRIA: "The cell's powerhouse", EVOLUTION: 'Gradual change of species over time',
  ECOSYSTEM: 'A community of organisms and their environment', VOLCANO: 'Mountain that can erupt with lava',
  TITANIC: 'Movie about a doomed ocean liner', AVATAR: 'Blue aliens on the moon Pandora',
  FROZEN: 'Animated movie with Elsa and Anna', JOKER: 'Gotham villain origin story film',
  INCEPTION: 'A movie about dreams within dreams', GRAVITY: 'Space survival film starring Sandra Bullock',
  SOCCER: 'The world\'s most popular sport played with a ball and feet', BASKETBALL: 'Sport played by shooting a ball through a hoop',
  TENNIS: 'Racket sport played on a court with a net', MARATHON: 'A 42-kilometer long-distance race',
  COMPUTER: 'Electronic device for processing data', INTERNET: 'Global network connecting computers',
  ALGORITHM: 'A step-by-step procedure for solving a problem', BLOCKCHAIN: 'Distributed digital ledger technology',
  MOUNTAIN: 'A large natural elevation of land', WATERFALL: 'Water falling from a height',
  HURRICANE: 'A powerful rotating tropical storm', RAINBOW: 'Colorful arc in the sky after rain',
  BRIK: 'Crispy Tunisian pastry filled with egg and tuna', HARISSA: 'Spicy Tunisian chili paste',
  COUSCOUS: 'Steamed semolina dish, a Tunisian staple', TAJINE: 'Slow-cooked North African stew',
  LABLABI: 'Tunisian chickpea soup with bread and harissa', SFAX: "Tunisia's second-largest city",
  TUNIS: 'Capital city of Tunisia', SOUSSE: 'Coastal Tunisian city with a historic medina',
  DJERBA: 'Tunisian island known for its beaches', KAIROUAN: 'Holy city of Tunisia with a great mosque',
  MEDINA: 'Historic old quarter of a North African city', KASBAH: 'Fortress or citadel in North Africa',
  CARTHAGE: 'Ancient city near Tunis founded by the Phoenicians', SIDIBOUSAID: 'Blue and white village near Tunis',
};

const HANGMAN_WORDS = [
  ...hwList('animals', 'easy', ['CAT','DOG','LION','TIGER','BEAR','WOLF','FOX','DEER','HORSE','ZEBRA','GIRAFFE','ELEPHANT','MONKEY','GORILLA','RABBIT','SHEEP','GOAT','EAGLE','HAWK','OWL','PARROT','PENGUIN','DOLPHIN','WHALE','SHARK','OCTOPUS','CRAB','LOBSTER','SNAKE','LIZARD','FROG','TURTLE','BUTTERFLY','DUCK','COW','PIG','RAT']),
  ...hwList('animals', 'medium', ['CHEETAH','LEOPARD','PANTHER','JAGUAR','HIPPOPOTAMUS','RHINOCEROS','KANGAROO','KOALA','PLATYPUS','ARMADILLO','PORCUPINE','HEDGEHOG','RACCOON','SQUIRREL','CHIPMUNK','BEAVER','OTTER','WALRUS','SEAL','FLAMINGO','PEACOCK','VULTURE','FALCON','CONDOR','STINGRAY']),
  ...hwList('countries', 'easy', ['CHINA','JAPAN','INDIA','BRAZIL','CANADA','MEXICO','EGYPT','FRANCE','ITALY','SPAIN','GERMANY','RUSSIA','TUNISIA','MOROCCO','ALGERIA','TURKEY','GREECE','AUSTRALIA','ARGENTINA','NIGERIA']),
  ...hwList('countries', 'medium', ['PORTUGAL','NETHERLANDS','BELGIUM','SWITZERLAND','AUSTRIA','POLAND','UKRAINE','SWEDEN','NORWAY','FINLAND','DENMARK','IRELAND','SCOTLAND','THAILAND','VIETNAM','INDONESIA','MALAYSIA','PHILIPPINES','PAKISTAN','BANGLADESH','KENYA','ETHIOPIA','SENEGAL','LEBANON','JORDAN','SYRIA','IRAQ','IRAN','COLOMBIA','PERU']),
  ...hwList('countries', 'hard', ['CHAD','OMAN','FIJI','TOGO','LAOS','YEMEN','MALTA','QATAR','KIRIBATI','VANUATU']),
  ...hwList('food', 'easy', ['PIZZA','BURGER','PASTA','RICE','BREAD','CHEESE','APPLE','BANANA','ORANGE','GRAPE','MANGO','POTATO','TOMATO','CARROT','ONION','GARLIC','CHICKEN','BEEF','FISH','SHRIMP','SALAD','SOUP','SANDWICH','TACO','BURRITO','SUSHI','NOODLES','PANCAKE','WAFFLE','DONUT']),
  ...hwList('food', 'medium', ['SPAGHETTI','LASAGNA','RISOTTO','PAELLA','CROISSANT','BAGUETTE','HUMMUS','FALAFEL','SHAWARMA','KEBAB','CURRY','DUMPLING','TERIYAKI','CEVICHE','GUACAMOLE','QUESADILLA','ENCHILADA','RAVIOLI','GNOCCHI','TIRAMISU']),
  ...hwList('food', 'hard', ['BOUILLABAISSE','CASSOULET','RATATOUILLE','JAMBALAYA','MOUSSAKA','BAKLAVA','SHAKSHUKA','TABBOULEH','GAZPACHO','PROSCIUTTO']),
  ...hwList('science', 'medium', ['GRAVITY','ENERGY','ATOM','MOLECULE','PLANET','GALAXY','VOLCANO','EARTHQUAKE','BACTERIA','VIRUS','VACCINE','ELECTRON','MAGNET','PRESSURE','VELOCITY']),
  ...hwList('science', 'hard', ['PHOTOSYNTHESIS','EVOLUTION','GENETICS','CHROMOSOME','ECOSYSTEM','RADIATION','ELECTRICITY','THERMODYNAMICS','ASTEROID','SUPERNOVA','GRAVITATION','CATALYST','ENZYME','HORMONE','ANTIBODY','NEURON','SYNAPSE','METABOLISM','OSMOSIS','DIFFRACTION','ISOTOPE','POLYMER','CRYSTALLIZATION','SEDIMENTARY','PALEONTOLOGY']),
  ...hwList('science', 'expert', ['MITOCHONDRIA','CHLOROPHYLL','ELECTROMAGNETISM','QUANTUM','RELATIVITY','THERMODYNAMIC','BIOLUMINESCENCE','PHOTORECEPTOR','NEUROTRANSMITTER','MICROORGANISM','CRYSTALLOGRAPHY','THERMONUCLEAR','PARTHENOGENESIS','MAGNETOSPHERE']),
  ...hwList('movies', 'easy', ['TITANIC','AVATAR','FROZEN','JOKER','GLADIATOR','JAWS','ROCKY','ALIENS','PREDATOR','TWISTER','SPEED','GHOST','PSYCHO','VERTIGO','CHINATOWN','SCARFACE','HEAT','CASINO','SEVEN','GATTACA']),
  ...hwList('movies', 'medium', ['INTERSTELLAR','WHIPLASH','PARASITE','MOONLIGHT','ARRIVAL','DUNKIRK','TENET','INCEPTION','MEMENTO','BRAVEHEART','SIDEWAYS','TRAFFIC','CRASH','BABEL','AMELIE','OLDBOY','COCO','BRAVE','SOUL','LUCA','ONWARD','ENCANTO','MOANA','ZOOTOPIA']),
  ...hwList('movies', 'hard', ['MAGNOLIA','SYRIANA','TRAINSPOTTING','PHILADELPHIA','UNFORGIVEN','GOODFELLAS','PLATOON','AMADEUS','CASABLANCA','DELICATESSEN']),
  ...hwList('sports', 'easy', ['SOCCER','FOOTBALL','BASKETBALL','BASEBALL','TENNIS','GOLF','HOCKEY','BOXING','SWIMMING','CYCLING','RUNNING','VOLLEYBALL','CRICKET','RUGBY','SKIING','SURFING','BOWLING','ARCHERY','WRESTLING','KARATE','JUDO','FENCING','ROWING','SAILING','CLIMBING','SKATING','DIVING','DARTS','BILLIARDS','CURLING']),
  ...hwList('sports', 'medium', ['BADMINTON','HANDBALL','LACROSSE','TRIATHLON','MARATHON','DECATHLON','PENTATHLON','GYMNASTICS','WEIGHTLIFTING','POWERLIFTING','SNOWBOARDING','TAEKWONDO','PARKOUR','MOTOCROSS','PADDLEBOARD','BOBSLEIGH','SHORTSTOP','QUARTERBACK','GOALKEEPER','MIDFIELDER']),
  ...hwList('sports', 'hard', ['STEEPLECHASE','DRESSAGE','BIATHLON','SEPAKTAKRAW','KABADDI']),
  ...hwList('tech', 'easy', ['COMPUTER','LAPTOP','KEYBOARD','MOUSE','MONITOR','INTERNET','WEBSITE','SOFTWARE','HARDWARE','PROGRAM','ROBOT','PHONE','TABLET','CAMERA','PRINTER','ROUTER','BATTERY','CABLE','SPEAKER','HEADPHONES']),
  ...hwList('tech', 'medium', ['ALGORITHM','DATABASE','NETWORK','ENCRYPTION','FIREWALL','BLUETOOTH','PROCESSOR','MOTHERBOARD','GRAPHICS','BANDWIDTH','DOWNLOAD','UPLOAD','STREAMING','BROWSER','PROTOCOL','INTERFACE','COMPILER','DEBUGGING','FRAMEWORK','VARIABLE','FUNCTION','ITERATION','RECURSION','BOOLEAN','JAVASCRIPT']),
  ...hwList('tech', 'hard', ['CYBERSECURITY','VIRTUALIZATION','BLOCKCHAIN','MICROPROCESSOR','AUTHENTICATION','MULTITHREADING','CRYPTOGRAPHY','KUBERNETES','MIDDLEWARE','POLYMORPHISM']),
  ...hwList('nature', 'easy', ['TREE','FLOWER','RIVER','MOUNTAIN','OCEAN','FOREST','DESERT','BEACH','ISLAND','VALLEY','CLOUD','RAIN','SNOW','WIND','STORM','SUNSET','SUNRISE','RAINBOW','WATERFALL','FJORD','GLACIER','CANYON','JUNGLE','MEADOW','LAKE']),
  ...hwList('nature', 'medium', ['AVALANCHE','HURRICANE','TORNADO','TSUNAMI','DROUGHT','WETLAND','SAVANNA','TUNDRA','PLATEAU','ESTUARY','LAGOON','ARCHIPELAGO','PENINSULA','ISTHMUS','STALACTITE','STALAGMITE','PERMAFROST','BIODIVERSITY','DEFORESTATION','POLLINATION']),
  ...hwList('nature', 'hard', ['SEDIMENTATION','BIOACCUMULATION','DESERTIFICATION','EUTROPHICATION','MICROCLIMATE','GEOTHERMAL','TOPOGRAPHY','TROPOSPHERE','STRATOSPHERE','THERMOCLINE']),
  ...hwList('tunisian', 'easy', ['BRIK','HARISSA','COUSCOUS','TAJINE','LABLABI','OJJA','MAKROUD','BAMBALOUNI','MLOUKHIA','MERGUEZ','SFAX','TUNIS','SOUSSE','DJERBA','KAIROUAN','BIZERTE','GABES','GAFSA','MEDINA','KASBAH','SOUK','JASMINE','HENNA','JEBBA','CHECHIA'], 'arabic_transliterated'),
  ...hwList('tunisian', 'medium', ['CARTHAGE','DOUGGA','BULLAREGIA','ELJEM','MATMATA','TOZEUR','NEFTA','ZARZIS','TATAOUINE','KERKENNAH','UTICA','HAMMAMET','MONASTIR','NABEUL','KEBILI','SBEITLA','ZAGHOUAN','BEJA','JENDOUBA','SILIANA','KASSERINE','MAHDIA','ARIANA','MANOUBA','SIDIBOUSAID'], 'arabic_transliterated'),
  ...hwList('tunisian', 'hard', ['CHENINI','DOUIRET','GHOMRASSEN','OUDHREF','TAKROUNA','GHARDIMAOU','FERNANA','AINDRAHAM','TABARKA','ZRAOUA'], 'arabic_transliterated'),
];
for (const w of HANGMAN_WORDS) { if (HANGMAN_HINTS[w.word]) w.hint = HANGMAN_HINTS[w.word]; }

const HANGMAN_CATEGORY_ICONS = { animals: '🐾', countries: '🌍', food: '🍕', science: '🔬', movies: '🎬', sports: '🏆', tech: '💻', nature: '🌿', tunisian: '🇹🇳' };

function pickHangmanWord(room, difficulty, category, arabicMode) {
  let pool = HANGMAN_WORDS.filter(w => w.difficulty === difficulty);
  if (arabicMode) pool = pool.filter(w => w.lang === 'arabic_transliterated');
  else if (category && category !== 'all') pool = pool.filter(w => w.category === category);
  if (pool.length === 0) pool = HANGMAN_WORDS.filter(w => w.difficulty === difficulty);
  let fresh = pool.filter(w => !room.hangman.usedWords.has(w.word));
  if (fresh.length === 0) { room.hangman.usedWords.clear(); fresh = pool; }
  const entry = fresh[Math.floor(Math.random() * fresh.length)];
  room.hangman.usedWords.add(entry.word);
  return entry;
}

function hmNewPlayerState() {
  return { wrong: 0, guessedLetters: new Set(), revealed: null, solved: false, solveTime: null, hintsUsed: 0, hintsLeft: 0 };
}

function hmBlanksRemaining(pstate, word) {
  if (!pstate.revealed) return word.length;
  return pstate.revealed.filter(r => !r).length;
}

function hmPublicWord(word, revealed) {
  return word.split('').map((ch, i) => revealed[i] ? ch : '_').join('');
}

// Starts a fresh word/round for solo or race mode
function hmBeginRound(room) {
  const g = room.hangman;
  const entry = pickHangmanWord(room, g.difficulty, g.category, g.variants.arabicMode);
  const { tries, breakdown } = calcHangmanTries(entry.word, g.difficulty);
  g.word = entry.word;
  g.wordCategory = entry.category;
  g.hintText = entry.hint || null;
  g.triesBudget = tries;
  g.breakdown = breakdown;
  g.startedAt = Date.now();
  g.roundActive = true;
  for (const [pid] of room.players) {
    const ps = hmNewPlayerState();
    ps.revealed = new Array(entry.word.length).fill(false);
    ps.hintsLeft = HM_HINTS_BUDGET[g.difficulty] || 0;
    g.players[pid] = ps;
  }
  for (const [pid, p] of room.players) {
    send(p.ws, {
      type: 'hm-go', mode: g.mode, round: g.round, totalRounds: g.totalRounds,
      wordLength: entry.word.length, category: g.variants.hiddenCategory ? null : entry.category,
      categoryIcon: HANGMAN_CATEGORY_ICONS[entry.category] || '❓',
      difficulty: g.difficulty, triesBudget: tries, breakdown, variants: g.variants,
      hintsLeft: g.players[pid].hintsLeft,
    });
  }
  broadcastLobby();
}

// Starts a host-vs-guesser round — waits for host to submit a word
function hmBeginHostRound(room) {
  const g = room.hangman;
  const ids = [...room.players.keys()];
  const hostIdx = g.round % 2;
  g.hostId = ids[hostIdx];
  g.guesserId = ids[1 - hostIdx];
  g.word = null;
  g.roundActive = false;
  g.taunt = { used: 0, timer: null };
  const hostP = room.players.get(g.hostId);
  const guesserP = room.players.get(g.guesserId);
  if (hostP) send(hostP.ws, { type: 'hm-your-turn-to-host', round: g.round + 1, totalRounds: g.totalRounds, difficulty: g.difficulty });
  if (guesserP) send(guesserP.ws, { type: 'hm-waiting-for-host', round: g.round + 1, totalRounds: g.totalRounds, hostName: hostP ? hostP.name : '?' });
}

function hmResolveSoloRound(room, id, won) {
  const g = room.hangman;
  g.roundActive = false;
  const ps = g.players[id];
  const elapsed = (Date.now() - g.startedAt) / 1000;
  const score = calcHangmanScore({ wrong: ps.wrong, maxWrong: g.triesBudget, hintsUsed: ps.hintsUsed, elapsedSeconds: elapsed, difficulty: g.difficulty, won });
  const rating = hangmanRating(ps.wrong, g.triesBudget, won);
  g.round++;
  const p = room.players.get(id);
  if (p) send(p.ws, {
    type: 'hm-round-over', mode: 'solo', won, word: g.word, hint: g.hintText,
    wrong: ps.wrong, triesBudget: g.triesBudget, score, rating: rating.label, stars: rating.stars,
    category: g.wordCategory, round: g.round,
  });
}

function hmResolveRaceRound(room, forcedWinnerId) {
  const g = room.hangman;
  if (!g.roundActive) return;
  g.roundActive = false;
  const elapsed = (Date.now() - g.startedAt) / 1000;
  const stats = {};
  let winnerId = forcedWinnerId;
  for (const [pid, ps] of Object.entries(g.players)) {
    const won = !!ps.solved;
    const score = calcHangmanScore({ wrong: ps.wrong, maxWrong: g.triesBudget, hintsUsed: ps.hintsUsed, elapsedSeconds: elapsed, difficulty: g.difficulty, won });
    g.scores[pid] = (g.scores[pid] || 0) + score;
    stats[pid] = { wrong: ps.wrong, solved: won, score, cumulativeScore: g.scores[pid] };
  }
  if (winnerId === null) {
    const entries = Object.entries(g.players);
    const [aId, aPs] = entries[0], [bId, bPs] = entries[1] || [null, null];
    if (bPs && aPs.wrong !== bPs.wrong) winnerId = aPs.wrong < bPs.wrong ? aId : bId;
    else winnerId = null; // draw
  }
  if (winnerId) g.roundWins[winnerId] = (g.roundWins[winnerId] || 0) + 1;
  g.round++;
  broadcastRoom(room.id, {
    type: 'hm-round-over', mode: 'race', winnerId, word: g.word, hint: g.hintText,
    category: g.wordCategory, stats, roundWins: g.roundWins, round: g.round, totalRounds: g.totalRounds,
  });
  const majority = Math.ceil(g.totalRounds / 2);
  const matchOver = g.round >= g.totalRounds || Object.values(g.roundWins).some(w => w >= majority);
  if (matchOver) { hmEndMatch(room); return; }
  g.roundTimer = setTimeout(() => { const r = rooms.get(room.id); if (r?.hangman?.active) hmBeginRound(r); }, 5000);
}

function hmResolveHostRound(room, winnerId) {
  const g = room.hangman;
  if (!g.roundActive) return;
  g.roundActive = false;
  if (g.taunt?.timer) { clearTimeout(g.taunt.timer); g.taunt.timer = null; }
  const gp = g.players[g.guesserId];
  const elapsed = (Date.now() - g.startedAt) / 1000;
  const won = winnerId === g.guesserId;
  const score = calcHangmanScore({ wrong: gp.wrong, maxWrong: g.triesBudget, hintsUsed: gp.hintsUsed, elapsedSeconds: elapsed, difficulty: g.difficulty, won });
  g.scores[g.guesserId] = (g.scores[g.guesserId] || 0) + score;
  g.roundWins[winnerId] = (g.roundWins[winnerId] || 0) + 1;
  g.round++;
  broadcastRoom(room.id, {
    type: 'hm-round-over', mode: 'host', winnerId, word: g.word, hostId: g.hostId, guesserId: g.guesserId,
    guesserWrong: gp.wrong, score, roundWins: g.roundWins, round: g.round, totalRounds: g.totalRounds,
  });
  if (g.round >= g.totalRounds) { hmEndMatch(room); return; }
  g.roundTimer = setTimeout(() => { const r = rooms.get(room.id); if (r?.hangman?.active) hmBeginHostRound(r); }, 4000);
}

function hmEndMatch(room) {
  const g = room.hangman;
  g.active = false;
  room.status = 'waiting';
  let matchWinnerId = null, best = -1;
  for (const [pid, w] of Object.entries(g.roundWins)) { if (w > best) { best = w; matchWinnerId = pid; } }
  const tie = Object.values(g.roundWins).filter(w => w === best).length > 1;
  broadcastRoom(room.id, {
    type: 'hm-game-over', matchWinnerId: tie ? null : matchWinnerId, roundWins: g.roundWins, scores: g.scores,
  });
  broadcastLobby();
  log('info', 'hm-game-over', { roomId: room.id, matchWinnerId: tie ? null : matchWinnerId, roundWins: g.roundWins });
}

// ── End Hangman helpers ─────────────────────────────────────────

const WORDLE_WORDS = [
  'aahed','aalii','aapas','aargh','aarti','abaca','abaci','aback','abacs','abaft','abaht','abaka','abamp','aband','abase',
  'abash','abask','abate','abaya','abbas','abbed','abbes','abbey','abbot','abcee','abeam','abear','abeat','abeer','abele',
  'abeng','abers','abets','abeys','abhor','abide','abies','abius','abjad','abjud','abled','abler','ables','ablet','ablow',
  'abmho','abnet','abode','abohm','aboil','aboma','aboon','abord','abore','aborn','abort','about','above','abram','abray',
  'abrim','abrin','abris','absey','absit','abuna','abune','abura','aburn','abuse','abuts','abuzz','abyes','abysm','abyss',
  'acais','acara','acari','accas','accha','accoy','accra','acedy','acene','acerb','acers','aceta','achar','ached','acher',
  'aches','achey','achoo','acids','acidy','acies','acing','acini','ackee','acker','acmes','acmic','acned','acnes','acock',
  'acoel','acold','acone','acorn','acral','acred','acres','acrid','acron','acros','acryl','actas','acted','actin','acton',
  'actor','actus','acute','acyls','adage','adapt','adats','adawn','adaws','adays','adbot','addas','addax','added','adder',
  'addin','addio','addle','addra','adead','adeem','adept','adhan','adhoc','adieu','adios','adits','adlib','adman','admen',
  'admin','admit','admix','adnex','adobe','adobo','adoon','adopt','adorb','adore','adorn','adown','adoze','adrad','adraw',
  'adred','adret','adrip','adsum','aduki','adult','adunc','adust','advew','advts','adyta','adyts','adzed','adzes','aecia',
  'aedes','aeger','aegis','aeons','aerie','aeros','aesir','aevum','afald','afanc','afara','afars','afear','affix','affly',
  'afion','afire','afizz','aflaj','aflap','aflow','afoam','afoot','afore','afoul','afret','afrit','afros','after','aftos',
  'again','agals','agama','agami','agamy','agape','agars','agasp','agast','agate','agaty','agave','agaze','agbas','agene',
  'agent','agers','aggag','agger','aggie','aggri','aggro','aggry','aghas','agidi','agila','agile','aging','agios','agism',
  'agist','agita','aglee','aglet','agley','agloo','aglow','aglus','agmas','agoge','agogo','agone','agons','agony','agood',
  'agora','agree','agria','agrin','agros','agrum','agued','agues','aguey','aguna','agush','aguti','ahead','aheap','ahent',
  'ahigh','ahind','ahing','ahint','ahold','ahole','ahull','ahuru','aidas','aided','aider','aides','aidoi','aidos','aiery',
  'aigas','aight','ailed','aimag','aimak','aimed','aimer','ainee','ainga','aioli','aired','airer','airns','airth','airts',
  'aisle','aitch','aitus','aiver','aixes','aiyah','aiyee','aiyoh','aiyoo','aizle','ajies','ajiva','ajuga','ajupa','ajwan',
  'akara','akees','akela','akene','aking','akita','akkas','akker','akoia','akoja','akoya','aksed','akses','alaap','alack',
  'alala','alamo','aland','alane','alang','alans','alant','alapa','alaps','alarm','alary','alata','alate','alays','albas',
  'albee','albid','album','alcea','alces','alcid','alcos','aldea','alder','aldol','aleak','aleck','alecs','aleem','alefs',
  'aleft','aleph','alert','alews','aleye','alfas','algae','algal','algas','algid','algin','algor','algos','algum','alias',
  'alibi','alick','alien','alifs','align','alike','alims','aline','alios','alist','alive','aliya','alkie','alkin','alkos',
  'alkyd','alkyl','allan','allay','allee','allel','allen','aller','alley','allin','allis','allod','allot','allow','alloy',
  'allus','allyl','almah','almas','almeh','almes','almud','almug','alods','aloed','aloes','aloft','aloha','aloin','alone',
  'along','aloof','aloos','alose','aloud','alowe','alpha','altar','alter','altho','altos','alula','alums','alumy','alure',
  'alurk','alvar','alway','amahs','amain','amari','amaro','amass','amate','amaut','amaze','amban','amber','ambit','amble',
  'ambos','ambry','ameba','ameer','amend','amene','amens','ament','amias','amice','amici','amide','amido','amids','amies',
  'amiga','amigo','amine','amino','amins','amirs','amiss','amity','amlas','amman','ammas','ammon','ammos','amnia','amnic',
  'amnio','amoks','amole','among','amore','amort','amour','amove','amowt','amped','ample','amply','ampul','amrit','amuck',
  'amuse','amyls','anana','anata','ancho','ancle','ancon','andic','andro','anear','anele','anent','angas','angel','anger',
  'angle','anglo','angry','angst','anigh','anile','anils','anima','anime','animi','anion','anise','anker','ankhs','ankle',
  'ankus','anlas','annal','annan','annas','annat','annex','annoy','annul','annum','annus','anoas','anode','anole','anomy',
  'ansae','ansas','antae','antar','antas','anted','antes','antic','antis','antra','antre','antsy','anura','anvil','anyon',
  'aorta','apace','apage','apaid','apart','apayd','apays','apeak','apeek','apers','apert','apery','apgar','aphid','aphis',
  'apian','aping','apiol','apish','apism','apnea','apode','apods','apols','apoop','aport','appal','appam','appay','appel',
  'apple','apply','appro','appts','appui','appuy','apres','apron','apses','apsis','apsos','apted','apter','aptly','aquae',
  'aquas','araba','araks','arame','arars','arbah','arbas','arbor','arced','archi','arcos','arcus','ardeb','ardor','ardri',
  'aread','areae','areal','arear','areas','areca','aredd','arede','arefy','areic','arena','arene','arepa','arere','arete',
  'arets','arett','argal','argan','argil','argle','argol','argon','argot','argue','argus','arhat','arias','ariel','ariki',
  'arils','ariot','arise','arish','arith','arked','arled','arles','armed','armer','armet','armil','armor','arnas','arnis',
  'arnut','aroba','aroha','aroid','aroma','arose','arpas','arpen','arrah','arras','array','arret','arris','arrow','arroz',
  'arsed','arses','arsey','arsis','arson','artal','artel','arter','artic','artis','artly','artsy','aruhe','arums','arval',
  'arvee','arvos','aryls','asada','asana','ascon','ascot','ascus','asdic','ashed','ashen','ashes','ashet','aside','asity',
  'askar','asked','asker','askew','askoi','askos','aspen','asper','aspic','aspie','aspis','aspro','assai','assam','assay',
  'assed','asses','asset','assez','assot','aster','astir','astun','asura','asway','aswim','asyla','ataps','ataxy','atigi',
  'atilt','atimy','atlas','atman','atmas','atmos','atocs','atoke','atoks','atoll','atoms','atomy','atone','atony','atopy',
  'atria','atrip','attap','attar','attas','atter','attic','atuas','aucht','audad','audax','audio','audit','augen','auger',
  'auges','aught','augur','aulas','aulic','auloi','aulos','aumil','aunes','aunts','aunty','aurae','aural','aurar','auras',
  'aurei','aures','auric','auris','aurum','autos','auxin','avail','avale','avant','avast','avels','avens','avers','avert',
  'avgas','avian','avine','avion','avise','aviso','avize','avoid','avows','avyze','await','awake','award','aware','awari',
  'awarn','awash','awato','awave','aways','awdls','aweel','aweto','awful','awing','awkin','awmry','awned','awner','awoke',
  'awols','awork','axels','axial','axile','axils','axing','axiom','axion','axite','axled','axles','axman','axmen','axoid',
  'axone','axons','ayahs','ayaya','ayelp','aygre','ayins','aymag','ayont','ayres','ayrie','azans','azide','azido','azine',
  'azlon','azoic','azole','azons','azote','azoth','azuki','azure','azurn','azury','azygy','azyme','azyms','baaed','baals',
  'baaps','babas','babby','babel','babes','babka','baboo','babul','babus','bacca','bacco','baccy','bacha','bachs','backs',
  'backy','bacne','bacon','badam','baddy','badge','badly','baels','baffs','baffy','bafta','bafts','bagel','baggy','baghs',
  'bagie','bagsy','bagua','bahts','bahus','bahut','baiks','baile','bails','bairn','baisa','baith','baits','baiza','baize',
  'bajan','bajra','bajri','bajus','baked','baken','baker','bakes','bakra','balas','balds','baldy','baled','baler','bales',
  'balks','balky','ballo','balls','bally','balms','balmy','baloi','balon','baloo','balot','balsa','balti','balun','balus',
  'balut','bamas','bambi','bamma','bammy','banak','banal','banco','bancs','banda','bandh','bands','bandy','baned','banes',
  'bangs','bania','banjo','banks','banky','banns','bants','bantu','banty','bantz','banya','baons','baozi','bappu','bapus',
  'barbe','barbs','barby','barca','barde','bardo','bards','bardy','bared','barer','bares','barfi','barfs','barfy','barge',
  'baric','barks','barky','barms','barmy','barns','barny','baron','barps','barra','barre','barro','barry','barye','basal',
  'basan','basas','based','basen','baser','bases','basha','basho','basic','basij','basil','basin','basis','basks','bason',
  'basse','bassi','basso','bassy','basta','baste','basti','basto','basts','batch','bated','bates','bathe','baths','batik',
  'baton','batos','batta','batts','battu','batty','bauds','bauks','baulk','baurs','bavin','bawds','bawdy','bawks','bawls',
  'bawns','bawrs','bawty','bayas','bayed','bayer','bayes','bayle','bayou','bayts','bazar','bazas','bazoo','bball','bdays',
  'beach','beads','beady','beaks','beaky','beals','beams','beamy','beano','beans','beany','beard','beare','bears','beast',
  'beath','beats','beaty','beaus','beaut','beaux','bebop','becap','becke','becks','bedad','bedel','bedes','bedew','bedim',
  'bedye','beech','beedi','beefs','beefy','beeps','beers','beery','beets','befit','befog','begad','began','begar','begat',
  'begem','beget','begin','begob','begot','begum','begun','beige','beigy','being','beins','beira','beisa','bekah','belah',
  'belar','belay','belch','belee','belga','belie','belit','belle','belli','bello','bells','belly','belon','below','belts',
  'belve','bemad','bemas','bemix','bemud','bench','bends','bendy','benes','benet','benga','benis','benji','benne','benni',
  'benny','bento','bents','benty','bepat','beray','beres','beret','bergs','berko','berks','berme','berms','berob','berry',
  'berth','beryl','besat','besaw','besee','beses','beset','besit','besom','besot','besti','bests','betas','beted','betel',
  'betes','beths','betid','beton','betta','betty','bevan','bevel','bever','bevor','bevue','bevvy','bewdy','bewet','bewig',
  'bezel','bezes','bezil','bezzy','bhais','bhaji','bhang','bhats','bhava','bhels','bhoot','bhuna','bhuts','biach','biali',
  'bialy','bibbs','bibes','bibis','bible','biccy','bicep','bices','bicky','biddy','bided','bider','bides','bidet','bidis',
  'bidon','bidri','bield','biers','biffo','biffs','biffy','bifid','bigae','biggs','biggy','bigha','bight','bigly','bigos',
  'bigot','bihon','bijou','biked','biker','bikes','bikie','bikky','bilal','bilat','bilbo','bilby','biled','biles','bilge',
  'bilgy','bilks','bills','billy','bimah','bimas','bimbo','binal','bindi','binds','biner','bines','binge','bingo','bings',
  'bingy','binit','binks','binky','bints','biogs','biome','bions','biont','biose','biota','biped','bipod','bippy','birch',
  'birdo','birds','biris','birks','birle','birls','biros','birrs','birse','birsy','birth','birze','birzz','bises','bisks',
  'bisom','bison','bitch','biter','bites','bitey','bitos','bitou','bitsy','bitte','bitts','bitty','bivia','bivvy','bizes',
  'bizzo','bizzy','blabs','black','blade','blads','blady','blaer','blaes','blaff','blags','blahs','blain','blame','blams',
  'blanc','bland','blank','blare','blart','blase','blash','blast','blate','blats','blatt','blaud','blawn','blaws','blays',
  'blaze','bleah','bleak','blear','bleat','blebs','blech','bleed','bleep','blees','blend','blent','blert','bless','blest',
  'blets','bleys','blimp','blimy','blind','bling','blini','blink','blins','bliny','blips','bliss','blist','blite','blits',
  'blitz','blive','bloat','blobs','block','blocs','blogs','bloke','blond','blonx','blood','blook','bloom','bloop','blore',
  'blots','blown','blows','blowy','blubs','blude','bluds','bludy','blued','bluer','blues','bluet','bluey','bluff','bluid',
  'blume','blunk','blunt','blurb','blurs','blurt','blush','blype','boabs','boaks','board','boars','boart','boast','boats',
  'boaty','bobac','bobak','bobas','bobby','bobol','bobos','bocca','bocce','bocci','boche','bocks','boded','bodes','bodge',
  'bodgy','bodhi','bodle','bodoh','boeps','boers','boeti','boets','boeuf','boffo','boffs','bogan','bogey','boggy','bogie',
  'bogle','bogue','bogus','bohea','bohos','boils','boing','boink','boite','boked','bokeh','bokes','bokos','bolar','bolas',
  'boldo','bolds','boles','bolet','bolix','bolks','bolls','bolos','bolts','bolus','bomas','bombe','bombo','bombs','bomoh',
  'bomor','bonce','bonds','boned','boner','bones','boney','bongo','bongs','bonie','bonks','bonne','bonny','bonum','bonus',
  'bonza','bonze','booai','booay','boobs','booby','boody','booed','boofy','boogy','boohs','books','booky','bools','booms',
  'boomy','boong','boons','boord','boors','boose','boost','booth','boots','booty','booze','boozy','boppy','borak','boral',
  'boras','borax','borde','bords','bored','boree','borek','borel','borer','bores','borgo','boric','borks','borms','borna',
  'borne','boron','borts','borty','bortz','bosey','bosie','bosks','bosky','bosom','boson','bossa','bossy','bosun','botas',
  'botch','boteh','botel','botes','botew','bothy','botos','botte','botts','botty','bouge','bough','bouks','boule','boult',
  'bound','bouns','bourd','bourg','bourn','bouse','bousy','bouts','boutu','bovid','bowat','bowed','bowel','bower','bowes',
  'bowet','bowie','bowls','bowne','bowrs','bowse','boxed','boxen','boxer','boxes','boxla','boxty','boyar','boyau','boyed',
  'boyey','boyfs','boygs','boyla','boyly','boyos','boysy','bozos','braai','brace','brach','brack','bract','brads','braes',
  'brags','brahs','braid','brail','brain','brake','braks','braky','brame','brand','brane','brank','brans','brant','brash',
  'brass','brast','brats','brava','brave','bravi','bravo','brawl','brawn','braws','braxy','brays','braza','braze','bread',
  'break','bream','brede','breds','breed','breem','breer','brees','breid','breis','breme','brens','brent','brere','brers',
  'breve','brews','breys','briar','bribe','brick','bride','brief','brier','bries','brigs','briki','briks','brill','brims',
  'brine','bring','brink','brins','briny','brios','brise','brisk','briss','brith','brits','britt','brize','broad','broch',
  'brock','brods','brogh','brogs','broil','broke','brome','bromo','bronc','brond','brood','brook','brool','broom','broos',
  'brose','brosy','broth','brown','brows','bruck','brugh','bruhs','bruin','bruit','bruja','brujo','brule','brume','brung',
  'brunt','brush','brusk','brust','brute','bruts','bruvs','buats','buaze','bubal','bubas','bubba','bubbe','bubby','bubus',
  'buchu','bucko','bucks','bucku','budas','buddy','buded','budes','budge','budis','budos','buena','buffa','buffe','buffi',
  'buffo','buffs','buffy','bufos','bufty','bugan','buggy','bugle','buhls','buhrs','buiks','build','built','buist','bukes',
  'bukos','bulbs','bulge','bulgy','bulks','bulky','bulla','bulls','bully','bulse','bumbo','bumfs','bumph','bumps','bumpy',
  'bunas','bunce','bunch','bunco','bunde','bundh','bunds','bundt','bundu','bundy','bungs','bungy','bunia','bunje','bunjy',
  'bunko','bunks','bunns','bunny','bunts','bunty','bunya','buoys','buppy','buran','buras','burbs','burds','buret','burfi',
  'burgh','burgs','burin','burka','burke','burks','burls','burly','burns','burnt','buroo','burps','burqa','burra','burro',
  'burrs','burry','bursa','burse','burst','busby','bused','buses','bushy','busks','busky','bussu','busti','busts','busty',
  'butch','buteo','butes','butle','butoh','butte','butts','butty','butut','butyl','buxom','buyer','buyin','buzzy','bwana',
  'bwazi','byded','bydes','byked','bykes','bylaw','byres','byrls','byssi','bytes','byway','caaed','cabal','cabas','cabby',
  'caber','cabin','cable','cabob','caboc','cabre','cacao','cacas','cache','cacks','cacky','cacti','caddy','cadee','cades',
  'cadet','cadge','cadgy','cadie','cadis','cadre','caeca','caese','cafes','caffe','caffs','caged','cager','cages','cagey',
  'cagot','cahow','caids','cains','caird','cairn','cajon','cajun','caked','cakes','cakey','calfs','calid','calif','calix',
  'calks','calla','calle','calls','calms','calmy','calos','calpa','calps','calve','calyx','caman','camas','camel','cameo',
  'cames','camis','camos','campi','campo','camps','campy','camus','canal','cando','candy','caned','caneh','caner','canes',
  'cangs','canid','canna','canns','canny','canoe','canon','canso','canst','canti','canto','cants','canty','capas','capax',
  'caped','caper','capes','capex','caphs','capiz','caple','capon','capos','capot','capri','capul','caput','carap','carat',
  'carbo','carbs','carby','cardi','cards','cardy','cared','carer','cares','caret','carex','cargo','carks','carle','carls',
  'carne','carns','carny','carob','carol','carom','caron','carpe','carpi','carps','carrs','carry','carse','carta','carte',
  'carts','carve','carvy','casas','casco','cased','caser','cases','casks','casky','caste','casts','casus','catch','cater',
  'cates','catty','cauda','cauks','cauld','caulk','cauls','caums','caups','cauri','causa','cause','cavas','caved','cavel',
  'caver','caves','cavie','cavil','cavus','cawed','cawks','caxon','cease','ceaze','cebid','cecal','cecum','cedar','ceded',
  'ceder','cedes','cedis','ceiba','ceili','ceils','celeb','cella','celli','cello','cells','celly','celom','celts','cense',
  'cento','cents','centu','ceorl','cepes','cerci','cered','ceres','cerge','ceria','ceric','cerne','ceroc','ceros','certs',
  'certy','cesse','cesta','cesti','cetes','cetyl','cezve','chaap','chaat','chace','chack','chaco','chado','chads','chafe',
  'chaff','chaft','chain','chair','chais','chalk','chals','champ','chams','chana','chang','chank','chant','chaos','chape',
  'chaps','chapt','chara','chard','chare','chark','charm','charr','chars','chart','chary','chase','chasm','chats','chava',
  'chave','chavs','chawk','chawl','chaws','chaya','chays','cheap','cheat','cheba','check','chedi','cheeb','cheek','cheep',
  'cheer','cheet','chefs','cheka','chela','chelp','chemo','chems','chere','chert','chess','chest','cheth','chevy','chews',
  'chewy','chiao','chias','chiba','chibs','chica','chich','chick','chico','chics','chide','chief','chiel','chiko','chiks',
  'child','chile','chili','chill','chimb','chime','chimo','chimp','china','chine','ching','chink','chino','chins','chips',
  'chirk','chirl','chirm','chiro','chirp','chirr','chirt','chiru','chiti','chits','chiva','chive','chivs','chivy','chizz',
  'chock','choco','chocs','chode','chogs','choil','choir','choke','choko','choky','chola','choli','cholo','chomp','chons',
  'choof','chook','choom','choon','chops','chord','chore','chose','choss','chota','chott','chout','choux','chowk','chows',
  'chubs','chuck','chufa','chuff','chugs','chump','chums','chunk','churl','churn','churr','chuse','chute','chuts','chyle',
  'chyme','chynd','cibol','cided','cider','cides','ciels','cigar','ciggy','cilia','cills','cimar','cimex','cinch','cinct',
  'cines','cinqs','cions','cippi','circa','circs','cires','cirls','cirri','cisco','cissy','cists','cital','cited','citee',
  'citer','cites','cives','civet','civic','civie','civil','civvy','clach','clack','clade','clads','claes','clags','claim',
  'clair','clame','clamp','clams','clang','clank','clans','claps','clapt','claro','clart','clary','clash','clasp','class',
  'clast','clats','claut','clave','clavi','claws','clays','clean','clear','cleat','cleck','cleek','cleep','clefs','cleft',
  'clegs','cleik','clems','clepe','clept','clerk','cleve','clews','click','clied','clies','cliff','clift','climb','clime',
  'cline','cling','clink','clint','clipe','clips','clipt','clits','cloak','cloam','clock','clods','cloff','clogs','cloke',
  'clomb','clomp','clone','clonk','clons','cloop','cloot','clops','close','clote','cloth','clots','cloud','clour','clous',
  'clout','clove','clown','clows','cloye','cloys','cloze','clubs','cluck','clued','clues','cluey','clump','clung','clunk',
  'clype','cnida','coach','coact','coady','coala','coals','coaly','coapt','coarb','coast','coate','coati','coats','cobbs',
  'cobby','cobia','coble','cobot','cobra','cobza','cocas','cocci','cocco','cocks','cocky','cocoa','cocos','cocus','codas',
  'codec','coded','coden','coder','codes','codex','codon','coeds','coffs','cogie','cogon','cogue','cohab','cohen','cohoe',
  'cohog','cohos','coifs','coign','coils','coins','coirs','coits','coked','cokes','cokey','colas','colby','colds','coled',
  'coles','coley','colic','colin','colle','colls','colly','colog','colon','color','colts','colza','comae','comal','comas',
  'combe','combi','combo','combs','comby','comer','comes','comet','comfy','comic','comix','comma','comme','commo','comms',
  'commy','compo','comps','compt','comte','comus','conch','condo','coned','cones','conex','coney','confs','conga','conge',
  'congo','conia','conic','conin','conks','conky','conne','conns','conte','conto','conus','convo','cooch','cooed','cooee',
  'cooer','cooey','coofs','cooks','cooky','cools','cooly','coomb','cooms','coomy','coons','coops','coopt','coost','coots',
  'cooty','cooze','copal','copay','coped','copen','coper','copes','copha','coppy','copra','copse','copsy','coqui','coral',
  'coram','corbe','corby','corda','cords','cored','corer','cores','corey','corgi','coria','corks','corky','corms','corni',
  'corno','corns','cornu','corny','corps','corse','corso','cosec','cosed','coses','coset','cosey','cosie','costa','coste',
  'costs','cotan','cotch','coted','cotes','coths','cotta','cotts','couch','coude','cough','could','count','coupe','coups',
  'courb','courd','coure','cours','court','couta','couth','coved','coven','cover','coves','covet','covey','covin','cowal',
  'cowan','cowed','cower','cowks','cowls','cowps','cowry','coxae','coxal','coxed','coxes','coxib','coyau','coyed','coyer',
  'coyly','coypu','cozed','cozen','cozes','cozey','cozie','craal','crabs','crack','craft','crags','craic','craig','crake',
  'crame','cramp','crams','crane','crank','crans','crape','craps','crapy','crare','crash','crass','crate','crave','crawl',
  'craws','crays','craze','crazy','creak','cream','credo','creds','creed','creek','creel','creep','crees','crein','crema',
  'creme','crems','crena','crepe','creps','crept','crepy','cress','crest','crewe','crews','crias','cribo','cribs','crick',
  'cried','crier','cries','crime','crimp','crims','crine','crink','crins','crios','cripe','crips','crise','crisp','criss',
  'crith','crits','croak','croci','crock','crocs','croft','crogs','cromb','crome','crone','cronk','crons','crony','crook',
  'crool','croon','crops','crore','cross','crost','croup','crout','crowd','crowl','crown','crows','croze','cruck','crude',
  'crudo','cruds','crudy','cruel','crues','cruet','cruft','crumb','crump','crunk','cruor','crura','cruse','crush','crust',
  'crusy','cruve','crwth','cryer','cryne','crypt','ctene','cubby','cubeb','cubed','cuber','cubes','cubic','cubit','cucks',
  'cudda','cuddy','cueca','cuffo','cuffs','cuifs','cuing','cuish','cuits','cukes','culch','culet','culex','culls','cully',
  'culms','culpa','culti','cults','culty','cumec','cumin','cundy','cunei','cunit','cunny','cunts','cupel','cupid','cuppa',
  'cuppy','cupro','curat','curbs','curch','curds','curdy','cured','curer','cures','curet','curfs','curia','curie','curio',
  'curli','curls','curly','curns','curny','currs','curry','curse','cursi','curst','curve','curvy','cusec','cushy','cusks',
  'cusps','cuspy','cusso','cusum','cutch','cuter','cutes','cutey','cutie','cutin','cutis','cutto','cutty','cutup','cuvee',
  'cuzes','cwtch','cyano','cyans','cyber','cycad','cycas','cycle','cyclo','cyder','cylix','cymae','cymar','cymas','cymes',
  'cymol','cynic','cysts','cytes','cyton','czars','daals','dabba','daces','dacha','dacks','dadah','dadas','daddy','dadis',
  'dadla','dados','daffs','daffy','dagga','daggy','dagos','dahis','dahls','daiko','daily','daine','daint','dairy','daisy',
  'daker','daled','dalek','dales','dalis','dalle','dally','dalts','daman','damar','dames','damme','damna','damns','damps',
  'dampy','dance','dancy','danda','dandy','dangs','danio','danks','danny','danse','dants','dappy','daraf','darbs','darcy',
  'dared','darer','dares','darga','dargs','daric','daris','darks','darky','darls','darns','darre','darts','darzi','dashi',
  'dashy','datal','dated','dater','dates','datil','datos','datto','datum','daube','daubs','dauby','dauds','dault','daunt',
  'daurs','dauts','daven','davit','dawah','dawds','dawed','dawen','dawgs','dawks','dawns','dawts','dayal','dayan','daych',
  'daynt','dazed','dazer','dazes','dbags','deads','deair','deals','dealt','deans','deare','dearn','dears','deary','deash',
  'death','deave','deaws','deawy','debag','debar','debby','debel','debes','debit','debts','debud','debug','debur','debus',
  'debut','debye','decad','decaf','decal','decan','decay','decim','decko','decks','decor','decos','decoy','decry','decyl',
  'dedal','deeds','deedy','deely','deems','deens','deeps','deere','deers','deets','deeve','deevs','defat','defer','deffo',
  'defis','defog','degas','degum','degus','deice','deids','deify','deign','deils','deink','deism','deist','deity','deked',
  'dekes','dekko','delay','deled','deles','delfs','delft','delis','della','dells','delly','delos','delph','delta','delts',
  'delve','deman','demes','demic','demit','demob','demoi','demon','demos','demot','dempt','demur','denar','denay','dench',
  'denes','denet','denim','denis','dense','dente','dents','deoch','deoxy','depot','depth','derat','deray','derby','dered',
  'deres','derig','derma','derms','derns','derny','deros','derpy','derro','derry','derth','dervs','desex','deshi','desis',
  'desks','desse','detag','deter','detox','deuce','devas','devel','devil','devis','devon','devos','devot','dewan','dewar',
  'dewax','dewed','dexes','dexie','dexys','dhaba','dhaks','dhals','dhikr','dhobi','dhole','dholl','dhols','dhoni','dhoti',
  'dhows','dhuti','diact','dials','diana','diane','diary','diazo','dibbs','diced','dicer','dices','dicey','dicht','dicks',
  'dicky','dicot','dicta','dicto','dicts','dictu','dicty','diddy','didie','didis','didos','didst','diebs','diels','diene',
  'diets','diffs','dight','digit','dikas','diked','diker','dikes','dikey','dildo','dilli','dills','dilly','dimbo','dimer',
  'dimes','dimly','dimps','dinar','dined','diner','dines','dinge','dingo','dings','dingy','dinic','dinks','dinky','dinlo',
  'dinna','dinos','dints','dioch','diode','diols','diota','dippy','dipso','diram','direr','dirge','dirke','dirks','dirls',
  'dirts','dirty','disas','disci','disco','discs','dishy','disks','disme','dital','ditas','ditch','dited','dites','ditsy',
  'ditto','ditts','ditty','ditzy','divan','divas','dived','diver','dives','divey','divis','divna','divos','divot','divvy',
  'diwan','dixie','dixit','diyas','dizen','dizzy','djinn','djins','doabs','doats','dobby','dobes','dobie','dobla','doble',
  'dobra','dobro','docht','docks','docos','docus','doddy','dodge','dodgy','dodos','doeks','doers','doest','doeth','doffs',
  'dogal','dogan','doges','dogey','doggo','doggy','dogie','dogly','dogma','dohyo','doilt','doily','doing','doits','dojos',
  'dolce','dolci','doled','dolee','doles','doley','dolia','dolie','dolls','dolly','dolma','dolor','dolos','dolts','domal',
  'domed','domes','domic','donah','donas','donee','doner','donga','dongs','donko','donna','donne','donny','donor','donsy',
  'donut','doobs','dooce','doody','doofs','dooks','dooky','doole','dools','dooly','dooms','doomy','doona','doorn','doors',
  'doozy','dopas','doped','doper','dopes','dopey','doppe','dorad','dorba','dorbs','doree','dores','doric','doris','dorje',
  'dorks','dorky','dorms','dormy','dorps','dorrs','dorsa','dorse','dorts','dorty','dosai','dosas','dosed','doseh','doser',
  'doses','dosha','dotal','doted','doter','dotes','dotty','douar','doubt','douce','doucs','dough','douks','doula','douma',
  'doums','doups','doura','douse','douts','doved','doven','dover','doves','dovie','dowak','dowar','dowds','dowdy','dowed',
  'dowel','dower','dowfs','dowie','dowle','dowls','dowly','downa','downs','downy','dowps','dowry','dowse','dowts','doxed',
  'doxes','doxie','doyen','doyly','dozed','dozen','dozer','dozes','drabs','drack','draco','draff','draft','drags','drail',
  'drain','drake','drama','drams','drank','drant','drape','draps','drapy','drats','drave','drawl','drawn','draws','drays',
  'dread','dream','drear','dreck','dreed','dreer','drees','dregs','dreks','drent','drere','dress','drest','dreys','dribs',
  'drice','dried','drier','dries','drift','drill','drily','drink','drips','dript','drive','drock','droid','droil','droit',
  'droke','drole','droll','drome','drone','drony','droob','droog','drook','drool','droop','drops','dropt','dross','drouk',
  'drove','drown','drows','drubs','drugs','druid','drums','drunk','drupe','druse','drusy','druxy','dryad','dryas','dryer',
  'dryly','dsobo','dsomo','duads','duals','duans','duars','dubbo','dubby','ducal','ducat','duces','duchy','ducks','ducky',
  'ducti','ducts','duddy','duded','dudes','duels','duets','duett','duffs','dufus','duing','duits','dukas','duked','dukes',
  'dukka','dukun','dulce','dules','dulia','dulls','dully','dulse','dumas','dumbo','dumbs','dumka','dumky','dummy','dumps',
  'dumpy','dunam','dunce','dunch','dunes','dungs','dungy','dunks','dunno','dunny','dunsh','dunts','duomi','duomo','duped',
  'duper','dupes','duple','duply','duppy','dural','duras','dured','dures','durgy','durns','duroc','duros','duroy','durra',
  'durrs','durry','durst','durum','durzi','dusks','dusky','dusts','dusty','dutch','duvet','duxes','dwaal','dwale','dwalm',
  'dwams','dwamy','dwang','dwarf','dwaum','dweeb','dwell','dwelt','dwile','dwine','dyads','dyers','dying','dyked','dykes',
  'dykey','dykon','dynel','dynes','dynos','dzhos','eager','eagle','eagly','eagre','ealed','eales','eaned','eards','eared',
  'earls','early','earns','earnt','earst','earth','eased','easel','easer','eases','easle','easts','eaten','eater','eathe',
  'eatin','eaved','eaver','eaves','ebank','ebbed','ebbet','ebena','ebene','ebike','ebons','ebony','ebook','ecads','ecard',
  'ecash','eched','eches','echos','ecigs','eclat','ecole','ecrus','edema','edged','edger','edges','edict','edify','edile',
  'edits','educe','educt','eejit','eensy','eerie','eeven','eever','eevns','effed','effer','efits','egads','egers','egest',
  'eggar','egged','egger','egmas','egret','ehing','eider','eidos','eight','eigne','eiked','eikon','eilds','eiron','eisel',
  'eject','ejido','ekdam','eking','ekkas','elain','eland','elans','elate','elbow','elchi','elder','eldin','elect','eleet',
  'elegy','elemi','elfed','elfin','eliad','elide','elint','elite','elmen','eloge','elogy','eloin','elope','elops','elpee',
  'elsin','elude','elute','elvan','elven','elver','elves','emacs','email','embar','embay','embed','ember','embog','embow',
  'embox','embus','emcee','emeer','emend','emerg','emery','emeus','emics','emirs','emits','emmas','emmer','emmet','emmew',
  'emmys','emoji','emong','emote','emove','empts','empty','emule','emure','emyde','emyds','enact','enarm','enate','ended',
  'ender','endew','endow','endue','enema','enemy','enews','enfix','eniac','enjoy','enlit','enmew','ennog','ennui','enoki',
  'enols','enorm','enows','enrol','ensew','ensky','ensue','enter','entia','entre','entry','enure','enurn','envoi','envoy',
  'enzym','eolid','eorls','eosin','epact','epees','epena','epene','ephah','ephas','ephod','ephor','epics','epoch','epode',
  'epopt','epoxy','eppie','epris','equal','eques','equid','equip','erase','erbia','erect','erevs','ergon','ergos','ergot',
  'erhus','erica','erick','erics','ering','erned','ernes','erode','erose','erred','error','erses','eruct','erugo','erupt',
  'eruvs','erven','ervil','escar','escot','esile','eskar','esker','esnes','esrog','essay','esses','ester','estoc','estop',
  'estro','etage','etape','etats','etens','ethal','ether','ethic','ethne','ethos','ethyl','etics','etnas','etrog','ettin',
  'ettle','etude','etuis','etwee','etyma','eughs','euked','eupad','euros','eusol','evade','evegs','evens','event','evert',
  'every','evets','evhoe','evict','evils','evite','evohe','evoke','ewers','ewest','ewhow','ewked','exact','exalt','exams',
  'excel','exeat','execs','exeem','exeme','exert','exfil','exier','exies','exile','exine','exing','exist','exite','exits',
  'exode','exome','exons','expat','expel','expos','extol','extra','exude','exuls','exult','exurb','eyass','eyers','eying',
  'eyots','eyras','eyres','eyrie','eyrir','ezine','fabbo','fabby','fable','faced','facer','faces','facet','facey','facia',
  'facie','facta','facto','facts','facty','faddy','faded','fader','fades','fadge','fados','faena','faery','faffs','faffy',
  'faggy','fagin','fagot','faiks','fails','faine','fains','faint','faire','fairs','fairy','faith','faked','faker','fakes',
  'fakey','fakie','fakir','falaj','fales','falls','false','falsy','famed','fames','fanal','fancy','fands','fanes','fanga',
  'fango','fangs','fanks','fanny','fanon','fanos','fanum','faqir','farad','farce','farci','farcy','fards','fared','farer',
  'fares','farle','farls','farms','faros','farro','farse','farts','fasci','fasti','fasts','fatal','fated','fates','fatly',
  'fatso','fatty','fatwa','fauch','faugh','fauld','fault','fauna','fauns','faurd','faute','fauts','fauve','favas','favel',
  'faver','faves','favor','favus','fawns','fawny','faxed','faxes','fayed','fayer','fayne','fayre','fazed','fazes','feals',
  'feard','feare','fears','feart','fease','feast','feats','feaze','fecal','feces','fecht','fecit','fecks','fedai','fedex',
  'feebs','feeds','feels','feely','feens','feers','feese','feeze','fehme','feign','feint','feist','felch','felid','felix',
  'fella','fells','felly','felon','felts','felty','femal','femes','femic','femme','femmy','femur','fence','fends','fendy',
  'fenis','fenks','fenny','fents','feods','feoff','feral','ferer','feres','feria','ferly','fermi','ferms','ferns','ferny',
  'ferox','ferry','fesse','festa','fests','festy','fetal','fetas','fetch','feted','fetes','fetid','fetor','fetta','fetts',
  'fetus','fetwa','feuar','feuds','feued','fever','fewer','feyed','feyer','feyly','fezes','fezzy','fiars','fiats','fiber',
  'fibre','fibro','fices','fiche','fichu','ficin','ficos','ficta','ficus','fides','fidge','fidos','fidus','fiefs','field',
  'fiend','fient','fiere','fieri','fiers','fiery','fiest','fifed','fifer','fifes','fifis','fifth','fifty','figgy','fight',
  'figos','fiked','fikes','filar','filch','filed','filer','files','filet','filii','filks','fille','fillo','fills','filly',
  'filmi','films','filmy','filon','filos','filth','filum','final','finca','finch','finds','fined','finer','fines','finis',
  'finks','finny','finos','fiord','fiqhs','fique','fired','firer','fires','firie','firks','firma','firms','firni','firns',
  'firry','first','firth','fiscs','fisho','fishy','fisks','fists','fisty','fitch','fitly','fitna','fitte','fitts','fiver',
  'fives','fixed','fixer','fixes','fixie','fixit','fizzy','fjeld','fjord','flabs','flack','flaff','flags','flail','flair',
  'flake','flaks','flaky','flame','flamm','flams','flamy','flane','flank','flans','flaps','flare','flary','flash','flask',
  'flats','flava','flawn','flaws','flawy','flaxy','flays','fleam','fleas','fleck','fleek','fleer','flees','fleet','flegs',
  'fleme','flesh','fleur','flews','flexi','flexo','fleys','flick','flics','flied','flier','flies','flimp','flims','fling',
  'flint','flips','flirs','flirt','flisk','flite','flits','flitt','float','flobs','flock','flocs','floes','flogs','flong',
  'flood','floor','flops','flora','flore','flors','flory','flosh','floss','flota','flote','flour','flout','flown','flows',
  'flowy','flubs','flued','flues','fluey','fluff','fluid','fluke','fluky','flume','flump','flung','flunk','fluor','flurr',
  'flush','flute','fluty','fluyt','flyby','flyer','flyin','flype','flyte','fnarr','foals','foams','foamy','focal','focus',
  'foehn','fogey','foggy','fogie','fogle','fogos','fogou','fohns','foids','foils','foins','foist','folds','foley','folia',
  'folic','folie','folio','folks','folky','folly','fomes','fonda','fonds','fondu','fones','fonio','fonly','fonts','foods',
  'foody','fools','foots','footy','foram','foray','forbs','forby','force','fordo','fords','forel','fores','forex','forge',
  'forgo','forks','forky','forma','forme','forms','forte','forth','forts','forty','forum','forza','forze','fossa','fosse',
  'fouat','fouds','fouer','fouet','foule','fouls','found','fount','fours','fouth','fovea','fowls','fowth','foxed','foxes',
  'foxie','foyer','foyle','foyne','frabs','frack','fract','frags','frail','fraim','frais','frame','franc','frank','frape',
  'fraps','frass','frate','frati','frats','fraud','fraus','frays','freak','freed','freer','frees','freet','freit','fremd',
  'frena','freon','frere','fresh','frets','friar','fribs','fried','frier','fries','frigs','frill','frise','frisk','frist',
  'frita','frite','frith','frits','fritt','fritz','frize','frizz','frock','froes','frogs','fromm','frond','frons','front',
  'froom','frore','frorn','frory','frosh','frost','froth','frown','frows','frowy','froyo','froze','frugs','fruit','frump',
  'frush','frust','fryer','fubar','fubby','fubsy','fucks','fucus','fuddy','fudge','fudgy','fuels','fuero','fuffs','fuffy',
  'fugal','fuggy','fugie','fugio','fugis','fugle','fugly','fugue','fugus','fujis','fulla','fulls','fully','fulth','fulwa',
  'fumed','fumer','fumes','fumet','funda','fundi','fundo','funds','fundy','fungi','fungo','fungs','funic','funis','funks',
  'funky','funny','funsy','funts','fural','furan','furca','furls','furol','furor','furos','furrs','furry','furth','furze',
  'furzy','fused','fusee','fusel','fuses','fusil','fusks','fussy','fusts','fusty','futon','fuzed','fuzee','fuzes','fuzil',
  'fuzzy','fyces','fyked','fykes','fyles','fyrds','fytte','gabba','gabby','gable','gaddi','gades','gadge','gadgy','gadid',
  'gadis','gadje','gadjo','gadso','gaffe','gaffs','gaged','gager','gages','gaids','gaily','gains','gairs','gaita','gaits',
  'gaitt','gajos','galah','galas','galax','galea','galed','gales','galia','galis','galls','gally','galop','galut','galvo',
  'gamas','gamay','gamba','gambe','gambo','gambs','gamed','gamer','games','gamey','gamic','gamin','gamma','gamme','gammy',
  'gamps','gamut','ganch','gandy','ganef','ganev','gangs','ganja','ganks','ganof','gants','gaols','gaped','gaper','gapes',
  'gapos','gappy','garam','garba','garbe','garbo','garbs','garda','garde','gares','garis','garms','garni','garre','garri',
  'garth','garum','gases','gashy','gasps','gaspy','gassy','gasts','gatch','gated','gater','gates','gaths','gator','gauch',
  'gaucy','gauds','gaudy','gauge','gauje','gault','gaums','gaumy','gaunt','gaups','gaurs','gauss','gauze','gauzy','gavel',
  'gavot','gawcy','gawds','gawks','gawky','gawps','gawsy','gayal','gayer','gayly','gazal','gazar','gazed','gazer','gazes',
  'gazon','gazoo','geals','geans','geare','gears','geasa','geats','gebur','gecko','gecks','geeks','geeky','geeps','geese',
  'geest','geist','geits','gelds','gelee','gelid','gelly','gelts','gemel','gemma','gemmy','gemot','genae','genal','genas',
  'genes','genet','genic','genie','genii','genin','genio','genip','genny','genoa','genom','genre','genro','gents','genty',
  'genua','genus','geode','geoid','gerah','gerbe','geres','gerle','germs','germy','gerne','gesse','gesso','geste','gests',
  'getas','getup','geums','geyan','geyer','ghast','ghats','ghaut','ghazi','ghees','ghest','ghost','ghoul','ghusl','ghyll',
  'giant','gibed','gibel','giber','gibes','gibli','gibus','giddy','gifts','gigas','gighe','gigot','gigue','gilas','gilds',
  'gilet','gilia','gills','gilly','gilpy','gilts','gimel','gimme','gimps','gimpy','ginch','ginga','ginge','gings','ginks',
  'ginny','ginzo','gipon','gippo','gippy','gipsy','girds','girlf','girls','girly','girns','giron','giros','girrs','girsh',
  'girth','girts','gismo','gisms','gists','gitch','gites','giust','gived','given','giver','gives','gizmo','glace','glade',
  'glads','glady','glaik','glair','glamp','glams','gland','glans','glare','glary','glass','glatt','glaum','glaur','glaze',
  'glazy','gleam','glean','gleba','glebe','gleby','glede','gleds','gleed','gleek','glees','gleet','gleis','glens','glent',
  'gleys','glial','glias','glibs','glide','gliff','glift','glike','glime','glims','glint','glisk','glits','glitz','gloam',
  'gloat','globe','globi','globs','globy','glode','glogg','gloms','gloom','gloop','glops','glory','gloss','glost','glout',
  'glove','glows','glowy','gloze','glued','gluer','glues','gluey','glugg','glugs','glume','glums','gluon','glute','gluts',
  'glyph','gnapi','gnarl','gnarr','gnars','gnash','gnats','gnawn','gnaws','gnome','gnows','goads','goafs','goaft','goals',
  'goary','goats','goaty','goave','goban','gobar','gobbe','gobbi','gobbo','gobby','gobis','gobos','godet','godly','godso',
  'goels','goers','goest','goeth','goety','gofer','goffs','gogga','gogos','goier','going','gojis','gokes','golds','goldy',
  'golem','goles','golfs','golly','golpe','golps','gombo','gomer','gompa','gonad','gonch','gonef','goner','gongs','gonia',
  'gonif','gonks','gonna','gonof','gonys','gonzo','gooby','goodo','goods','goody','gooey','goofs','goofy','googs','gooks',
  'gooky','goold','gools','gooly','goomy','goons','goony','goops','goopy','goors','goory','goose','goosy','gopak','gopik',
  'goral','goras','goray','gorbs','gordo','gored','gores','gorge','goris','gorms','gormy','gorps','gorse','gorsy','gosht',
  'gosse','gotch','goths','gothy','gotta','gouch','gouge','gouks','goura','gourd','gouts','gouty','goved','goves','gowan',
  'gowds','gowfs','gowks','gowls','gowns','goxes','goyim','goyle','graal','grabs','grace','grade','grads','graff','graft',
  'grail','grain','graip','grama','grame','gramp','grams','grana','grand','grano','grans','grant','grape','graph','grapy',
  'grasp','grass','grata','grate','grats','grave','gravs','gravy','grays','graze','great','grebe','grebo','grece','greed',
  'greek','green','grees','greet','grege','grego','grein','grens','greps','grese','greve','grews','greys','grice','gride',
  'grids','grief','griff','grift','grigs','grike','grill','grime','grimy','grind','grins','griot','gripe','grips','gript',
  'gripy','grise','grist','grisy','grith','grits','grize','groan','groat','grody','grogs','groin','groks','groma','groms',
  'grone','groof','groom','grope','gross','grosz','grots','grouf','group','grout','grove','grovy','growl','grown','grows',
  'grrls','grrrl','grubs','grued','gruel','grues','grufe','gruff','grume','grump','grund','grunt','gryce','gryde','gryke',
  'grype','grypt','guaco','guana','guano','guans','guard','guars','guava','gubba','gucks','gucky','gudes','guess','guest',
  'guffs','gugas','guggl','guide','guido','guids','guild','guile','guilt','guimp','guiro','guise','gulab','gulag','gular',
  'gulas','gulch','gules','gulet','gulfs','gulfy','gulls','gully','gulph','gulps','gulpy','gumbo','gumma','gummi','gummy',
  'gumps','gunas','gundi','gundy','gunge','gungy','gunks','gunky','gunny','guppy','guqin','gurdy','gurge','gurks','gurls',
  'gurly','gurns','gurry','gursh','gurus','gushy','gusla','gusle','gusli','gussy','gusto','gusts','gusty','gutsy','gutta',
  'gutty','guyed','guyle','guyot','guyse','gwine','gyals','gyans','gybed','gybes','gyeld','gymps','gynae','gynie','gynny',
  'gynos','gyoza','gypes','gypos','gyppo','gyppy','gypsy','gyral','gyred','gyres','gyron','gyros','gyrus','gytes','gyved',
  'gyver','gyves','haafs','haars','haats','habit','hable','habus','hacek','hacks','hacky','hadal','haded','hades','hadji',
  'hadst','haems','haere','haets','haffs','hafiz','hafta','hafts','haggs','haham','hahas','haick','haika','haiks','haiku',
  'hails','haily','hains','haint','hairs','hairy','haith','hajes','hajis','hajji','hakam','hakas','hakea','hakes','hakim',
  'hakus','halal','haldi','haled','haler','hales','halfa','halfs','halid','hallo','halls','halma','halms','halon','halos',
  'halse','halsh','halts','halva','halve','halwa','hamal','hamba','hamed','hamel','hames','hammy','hamza','hanap','hance',
  'hanch','handi','hands','handy','hangi','hangs','hanks','hanky','hansa','hanse','hants','haole','haoma','hapas','hapax',
  'haply','happi','happy','hapus','haram','hards','hardy','hared','harem','hares','harim','harks','harls','harms','harns',
  'haros','harps','harpy','harry','harsh','harts','hashy','hasks','hasps','hasta','haste','hasty','hatch','hated','hater',
  'hates','hatha','hathi','hatty','hauds','haufs','haugh','haugo','hauld','haulm','hauls','hault','hauns','haunt','hause',
  'haute','havan','havel','haven','haver','haves','havoc','hawed','hawks','hawms','hawse','hayed','hayer','hayey','hayle',
  'hazan','hazed','hazel','hazer','hazes','hazle','heads','heady','heald','heals','heame','heaps','heapy','heard','heare',
  'hears','heart','heast','heath','heats','heaty','heave','heavy','heben','hebes','hecht','hecks','heder','hedge','hedgy',
  'heeds','heedy','heels','heeze','hefte','hefts','hefty','heiau','heids','heigh','heils','heirs','heist','hejab','hejra',
  'heled','heles','helio','helix','hella','hello','hells','helly','helms','helos','helot','helps','helve','hemal','hemes',
  'hemic','hemin','hemps','hempy','hence','hench','hends','henge','henna','henny','henry','hents','hepar','herbs','herby',
  'herds','heres','herls','herma','herms','herns','heron','heros','herps','herry','herse','hertz','herye','hesps','hests',
  'hetes','heths','heuch','heugh','hevea','hevel','hewed','hewer','hewgh','hexad','hexed','hexer','hexes','hexyl','heyed',
  'hiant','hibas','hicks','hided','hider','hides','hiems','hifis','highs','hight','hijab','hijra','hiked','hiker','hikes',
  'hikoi','hilar','hilch','hillo','hills','hilly','hilsa','hilts','hilum','hilus','himbo','hinau','hinds','hinge','hings',
  'hinky','hinny','hints','hiois','hiped','hiper','hipes','hiply','hippo','hippy','hired','hiree','hirer','hires','hissy',
  'hists','hitch','hithe','hived','hiver','hives','hizen','hoach','hoaed','hoagy','hoard','hoars','hoary','hoast','hobby',
  'hobos','hocks','hocus','hodad','hodja','hoers','hogan','hogen','hoggs','hoghs','hogoh','hogos','hohed','hoick','hoied',
  'hoiks','hoing','hoise','hoist','hokas','hoked','hokes','hokey','hokis','hokku','hokum','holds','holed','holes','holey',
  'holks','holla','hollo','holly','holme','holms','holon','holos','holts','homas','homed','homer','homes','homey','homie',
  'homme','homos','honan','honda','honds','honed','honer','hones','honey','hongi','hongs','honks','honky','honor','hooch',
  'hoods','hoody','hooey','hoofs','hoogo','hooha','hooka','hooks','hooky','hooly','hoons','hoops','hoord','hoors','hoosh',
  'hoots','hooty','hoove','hopak','hoped','hoper','hopes','hoppy','horah','horal','horas','horde','horis','horks','horme',
  'horns','horny','horse','horst','horsy','hosed','hosel','hosen','hoser','hoses','hosey','hosta','hosts','hotch','hotel',
  'hoten','hotis','hotly','hotte','hotty','houff','houfs','hough','hound','houri','hours','house','houts','hovea','hoved',
  'hovel','hoven','hover','hoves','howay','howbe','howdy','howes','howff','howfs','howks','howls','howre','howso','howto',
  'hoxed','hoxes','hoyas','hoyed','hoyle','hubba','hubby','hucks','hudna','hudud','huers','huffs','huffy','huger','huggy',
  'huhus','huias','huies','hukou','hulas','hules','hulks','hulky','hullo','hulls','hully','human','humas','humfs','humic',
  'humid','humor','humph','humps','humpy','humus','hunch','hundo','hunks','hunky','hunts','hurds','hurls','hurly','hurra',
  'hurry','hurst','hurts','hurty','hushy','husks','husky','husos','hussy','hutch','hutia','huzza','huzzy','hwyls','hydel',
  'hydra','hydro','hyena','hyens','hygge','hying','hykes','hylas','hyleg','hyles','hylic','hymen','hymns','hynde','hyoid',
  'hyped','hyper','hypes','hypha','hyphy','hypos','hyrax','hyson','hythe','iambi','iambs','ibrik','icers','iched','iches',
  'ichor','icier','icily','icing','icker','ickle','icons','ictal','ictic','ictus','idant','iddah','iddat','iddut','ideal',
  'ideas','idees','ident','idiom','idiot','idled','idler','idles','idlis','idola','idols','idyll','idyls','iftar','igapo',
  'igged','igloo','iglus','ignis','ihram','iiwis','ikans','ikats','ikons','ileac','ileal','ileum','ileus','iliac','iliad',
  'ilial','ilium','iller','illth','image','imago','imagy','imams','imari','imaum','imbar','imbed','imbos','imbue','imide',
  'imido','imids','imine','imino','imlis','immew','immit','immix','imped','impel','impis','imply','impot','impro','imshi',
  'imshy','inane','inapt','inarm','inbox','inbye','incas','incel','incle','incog','incur','incus','incut','indew','index',
  'india','indie','indol','indow','indri','indue','inept','inerm','inert','infer','infix','infos','infra','ingan','ingle',
  'ingot','inion','inked','inker','inkle','inlay','inlet','inned','inner','innie','innit','inorb','input','inros','inrun',
  'insee','inset','inspo','intel','inter','intil','intis','intra','intro','inula','inure','inurn','inust','invar','inver',
  'inwit','iodic','iodid','iodin','ionic','ioras','iotas','ippon','irade','irate','irids','iring','irked','iroko','irone',
  'irons','irony','isbas','ishes','isled','isles','islet','isnae','issei','issue','istle','itchy','items','ither','ivied',
  'ivies','ivory','ixias','ixnay','ixora','ixtle','izard','izars','izzat','jaaps','jabot','jacal','jacet','jacks','jacky',
  'jaded','jades','jafas','jaffa','jagas','jager','jaggs','jaggy','jagir','jagra','jails','jaker','jakes','jakey','jakie',
  'jalap','jaleo','jalop','jambe','jambo','jambs','jambu','james','jammy','jamon','jamun','janes','janky','janns','janny',
  'janty','japan','japed','japer','japes','jarks','jarls','jarps','jarta','jarul','jasey','jaspe','jasps','jatha','jatis',
  'jatos','jauks','jaune','jaunt','jaups','javas','javel','jawan','jawed','jawns','jaxie','jazzy','jeans','jeats','jebel',
  'jedis','jeels','jeely','jeeps','jeera','jeers','jeeze','jefes','jeffs','jehad','jehus','jelab','jello','jells','jelly',
  'jembe','jemmy','jenny','jeons','jerid','jerks','jerky','jerry','jesse','jessy','jests','jesus','jetee','jetes','jeton',
  'jetty','jeune','jewed','jewel','jewie','jhala','jheel','jhils','jiaos','jibba','jibbs','jibed','jiber','jibes','jiffs',
  'jiffy','jiggy','jigot','jihad','jills','jilts','jimmy','jimpy','jingo','jings','jinks','jinne','jinni','jinns','jirds',
  'jirga','jirre','jisms','jitis','jitty','jived','jiver','jives','jivey','jnana','jobed','jobes','jocko','jocks','jocky',
  'jocos','jodel','joeys','johns','joins','joint','joist','joked','joker','jokes','jokey','jokol','joled','joles','jolie',
  'jollo','jolls','jolly','jolts','jolty','jomon','jomos','jones','jongs','jonty','jooks','joram','jorts','jorum','jotas',
  'jotty','jotun','joual','jougs','jouks','joule','jours','joust','jowar','jowed','jowls','jowly','joyed','jubas','jubes',
  'jucos','judas','judge','judgy','judos','jugal','jugum','juice','juicy','jujus','juked','jukes','jukus','julep','julia',
  'jumar','jumbo','jumby','jumps','jumpy','junco','junks','junky','junta','junto','jupes','jupon','jural','jurat','jurel',
  'jures','juris','juror','juste','justs','jutes','jutty','juves','juvie','kaama','kabab','kabar','kabob','kacha','kacks',
  'kadai','kades','kadis','kafir','kagos','kagus','kahal','kaiak','kaids','kaies','kaifs','kaika','kaiks','kails','kaims',
  'kaing','kains','kajal','kakas','kakis','kalam','kalas','kales','kalif','kalis','kalpa','kalua','kamas','kames','kamik',
  'kamis','kamme','kanae','kanal','kanas','kanat','kandy','kaneh','kanes','kanga','kangs','kanji','kants','kanzu','kaons',
  'kapai','kapas','kapha','kaphs','kapok','kapow','kappa','kapur','kapus','kaput','karai','karas','karat','karee','karez',
  'karks','karma','karns','karoo','karos','karri','karst','karsy','karts','karzy','kasha','kasme','katal','katas','katis',
  'katti','kaugh','kauri','kauru','kaury','kaval','kavas','kawas','kawau','kawed','kayak','kayle','kayos','kazis','kazoo',
  'kbars','kcals','keaki','kebab','kebar','kebob','kecks','kedge','kedgy','keech','keefs','keeks','keels','keema','keeno',
  'keens','keeps','keets','keeve','kefir','kehua','keirs','kelep','kelim','kells','kelly','kelps','kelpy','kelts','kelty',
  'kembo','kembs','kemps','kempt','kempy','kenaf','kench','kendo','kenos','kente','kents','kepis','kerbs','kerel','kerfs',
  'kerky','kerma','kerne','kerns','keros','kerry','kerve','kesar','kests','ketas','ketch','ketes','ketol','kevel','kevil',
  'kexes','keyed','keyer','khadi','khads','khafs','khaki','khana','khans','khaph','khats','khaya','khazi','kheda','kheer',
  'kheth','khets','khirs','khoja','khors','khoum','khuds','khula','khyal','kiaat','kiack','kiaki','kiang','kiasu','kibbe',
  'kibbi','kibei','kibes','kibla','kicks','kicky','kiddo','kiddy','kidel','kideo','kidge','kiefs','kiers','kieve','kievs',
  'kight','kikay','kikes','kikoi','kiley','kilig','kilim','kills','kilns','kilos','kilps','kilts','kilty','kimbo','kimet',
  'kinas','kinda','kinds','kindy','kines','kings','kingy','kinin','kinks','kinky','kinos','kiore','kiosk','kipah','kipas',
  'kipes','kippa','kipps','kipsy','kirby','kirks','kirns','kirri','kisan','kissy','kists','kitab','kited','kiter','kites',
  'kithe','kiths','kitke','kitty','kitul','kivas','kiwis','klang','klaps','klett','klick','klieg','kliks','klong','kloof',
  'kluge','klutz','knack','knags','knaps','knarl','knars','knaur','knave','knawe','knead','kneed','kneel','knees','knell',
  'knelt','knick','knife','knish','knits','knive','knobs','knock','knoll','knoop','knops','knosp','knots','knoud','knout',
  'knowd','knowe','known','knows','knubs','knule','knurl','knurr','knurs','knuts','koala','koans','koaps','koban','kobos',
  'koels','koffs','kofta','kogal','kohas','kohen','kohls','koine','koiwi','kojis','kokam','kokas','koker','kokra','kokum',
  'kolas','kolos','kombi','kombu','konbu','kondo','konks','kooks','kooky','koori','kopek','kophs','kopje','koppa','korai',
  'koran','koras','korat','kores','koris','korma','koros','korun','korus','koses','kotch','kotos','kotow','koura','kraal',
  'krabs','kraft','krais','krait','krang','krans','kranz','kraut','krays','kreef','kreen','kreep','kreng','krewe','krill',
  'kriol','krona','krone','kroon','krubi','krump','krunk','ksars','kubie','kudos','kudus','kudzu','kufis','kugel','kuias',
  'kukri','kukus','kulak','kulan','kulas','kulfi','kumis','kumys','kunas','kunds','kuris','kurre','kurta','kurus','kusso',
  'kusti','kutai','kutas','kutch','kutis','kutus','kuyas','kuzus','kvass','kvell','kwaai','kwela','kwink','kwirl','kyack',
  'kyaks','kyang','kyars','kyats','kybos','kydst','kyles','kylie','kylin','kylix','kyloe','kynde','kynds','kypes','kyrie',
  'kytes','kythe','kyudo','laarf','laari','labda','label','labia','labis','labne','labor','labra','laccy','laced','lacer',
  'laces','lacet','lacey','lacis','lacka','lacks','lacky','laddu','laddy','laded','ladee','laden','lader','lades','ladle',
  'ladoo','laers','laevo','lagan','lagar','lager','laggy','lahal','lahar','laich','laics','laide','laids','laigh','laika',
  'laiks','laird','lairs','lairy','laith','laity','laked','laker','lakes','lakhs','lakin','laksa','laldy','lalls','lamas',
  'lambs','lamby','lamed','lamer','lames','lamia','lammy','lamps','lanai','lanas','lance','lanch','lande','lands','laned',
  'lanes','lanks','lanky','lants','lapas','lapel','lapin','lapis','lapje','lappa','lappy','lapse','larch','lards','lardy',
  'laree','lares','larfs','larga','large','largo','laris','larks','larky','larns','larnt','larum','larva','lased','laser',
  'lases','lassi','lasso','lassu','lassy','lasts','latah','latch','lated','laten','later','latex','lathe','lathi','laths',
  'lathy','latke','latte','latus','lauan','lauch','laude','lauds','laufs','laugh','laund','laura','laval','lavas','laved',
  'laver','laves','lavra','lavvy','lawed','lawer','lawin','lawks','lawns','lawny','lawsy','laxed','laxer','laxes','laxly',
  'layby','layed','layer','layin','layup','lazar','lazed','lazes','lazos','lazzi','lazzo','leach','leads','leady','leafs',
  'leafy','leaks','leaky','leams','leans','leant','leany','leaps','leapt','leare','learn','lears','leary','lease','leash',
  'least','leats','leave','leavy','leaze','leben','leccy','leche','ledes','ledge','ledgy','ledum','leear','leech','leeks',
  'leeps','leers','leery','leese','leets','leeze','lefte','lefts','lefty','legal','leger','leges','legge','leggo','leggy',
  'legit','legno','lehrs','lehua','leirs','leish','leman','lemed','lemel','lemes','lemma','lemme','lemon','lemur','lends',
  'lenes','lengs','lenis','lenos','lense','lenti','lento','leone','lepak','leper','lepid','lepra','lepta','lered','leres',
  'lerps','lesbo','leses','lesos','lests','letch','lethe','letty','letup','leuch','leuco','leuds','leugh','levas','levee',
  'level','lever','leves','levin','levis','lewis','lexes','lexis','lezes','lezza','lezzo','lezzy','liana','liane','liang',
  'liard','liars','liart','libel','liber','libor','libra','libre','libri','licet','lichi','licht','licit','licks','lidar',
  'lidos','liefs','liege','liens','liers','lieus','lieve','lifer','lifes','lifey','lifts','ligan','liger','ligge','light',
  'ligne','liked','liken','liker','likes','likin','lilac','lills','lilos','lilts','lilty','liman','limas','limax','limba',
  'limbi','limbo','limbs','limby','limed','limen','limes','limey','limit','limma','limns','limos','limpa','limps','linac',
  'linch','linds','lindy','lined','linen','liner','lines','liney','linga','lingo','lings','lingy','linin','links','linky',
  'linns','linny','linos','lints','linty','linum','linux','lions','lipas','lipes','lipid','lipin','lipos','lippy','liras',
  'lirks','lirot','lises','lisks','lisle','lisps','lists','litai','litas','lited','litem','liter','lites','lithe','litho',
  'liths','litie','litre','lived','liven','liver','lives','livid','livor','livre','liwaa','liwas','llama','llano','loach',
  'loads','loafs','loams','loamy','loans','loast','loath','loave','lobar','lobby','lobed','lobes','lobos','lobus','local',
  'loche','lochs','lochy','locie','locis','locks','locky','locos','locum','locus','loden','lodes','lodge','loess','lofts',
  'lofty','logan','loges','loggy','logia','logic','logie','login','logoi','logon','logos','lohan','loids','loins','loipe',
  'loirs','lokes','lokey','lokum','lolas','loled','lollo','lolls','lolly','lolog','lolos','lomas','lomed','lomes','loner',
  'longa','longe','longs','looby','looed','looey','loofa','loofs','looie','looks','looky','looms','loons','loony','loops',
  'loopy','loord','loose','loots','loped','loper','lopes','loppy','loral','loran','lords','lordy','lorel','lores','loric',
  'loris','lorry','losed','losel','losen','loser','loses','lossy','lotah','lotas','lotes','lotic','lotos','lotsa','lotta',
  'lotte','lotto','lotus','loued','lough','louie','louis','louma','lound','louns','loupe','loups','loure','lours','loury',
  'louse','lousy','louts','lovat','loved','lovee','lover','loves','lovey','lovie','lowan','lowed','lowen','lower','lowes',
  'lowly','lownd','lowne','lowns','lowps','lowry','lowse','lowth','lowts','loxed','loxes','loyal','lozen','luach','luaus',
  'lubed','lubes','lubra','luces','lucid','lucks','lucky','lucre','ludes','ludic','ludos','luffa','luffs','luged','luger',
  'luges','lulls','lulus','lumas','lumbi','lumen','lumme','lummy','lumps','lumpy','lunar','lunas','lunch','lunes','lunet',
  'lunge','lungi','lungs','lunks','lunts','lupin','lupus','lurch','lured','lurer','lures','lurex','lurgi','lurgy','lurid',
  'lurks','lurry','lurve','luser','lushy','lusks','lusts','lusty','lusus','lutea','luted','luter','lutes','luvvy','luxed',
  'luxer','luxes','lweis','lyams','lyard','lyart','lyase','lycea','lycee','lycra','lying','lymes','lymph','lynch','lynes',
  'lyres','lyric','lysed','lyses','lysin','lysis','lysol','lyssa','lyted','lytes','lythe','lytic','lytta','maaed','maare',
  'maars','maban','mabes','macas','macaw','macca','maced','macer','maces','mache','machi','macho','machs','macka','macks',
  'macle','macon','macro','macte','madal','madam','madar','maddy','madge','madid','madly','mados','madre','maedi','maerl',
  'mafia','mafic','mafts','magas','mages','maggs','magic','magma','magna','magot','magus','mahal','mahem','mahis','mahoe',
  'mahrs','mahua','mahwa','maids','maiko','maiks','maile','maill','mailo','mails','maims','mains','maire','mairs','maise',
  'maist','maize','majas','majat','majoe','major','majos','makaf','makai','makan','makar','makee','maker','makes','makie',
  'makis','makos','malae','malai','malam','malar','malas','malax','maleo','males','malic','malik','malis','malky','malls',
  'malms','malmy','malts','malty','malus','malva','malwa','mamak','mamas','mamba','mambo','mambu','mamee','mamey','mamie',
  'mamil','mamma','mammy','manas','manat','mandi','mands','mandy','maneb','maned','maneh','manes','manet','manga','mange',
  'mangi','mango','mangs','mangy','mania','manic','manie','manis','manks','manky','manly','manna','manny','manoa','manor',
  'manos','manse','manso','manta','mante','manto','mants','manty','manul','manus','manzo','mapau','mapes','maple','mapou',
  'mappy','maqam','maqui','marae','marah','maral','maran','maras','maray','march','marcs','mards','mardy','mares','marga',
  'marge','margo','margs','maria','marid','maril','marka','marks','marle','marls','marly','marma','marms','maron','maror',
  'marra','marri','marry','marse','marsh','marts','marua','marvy','masas','mased','maser','mases','masha','mashy','masks',
  'mason','massa','masse','massy','masts','masty','masur','masus','masut','matai','match','mated','mater','mates','matey',
  'mathe','maths','matin','matlo','matra','matsu','matte','matts','matty','matza','matzo','mauby','mauds','mauka','maula',
  'mauls','maums','maumy','maund','maunt','mauri','mausy','mauts','mauve','mauvy','mauzy','maven','mavie','mavin','mavis',
  'mawed','mawks','mawky','mawla','mawns','mawps','mawrs','maxed','maxes','maxim','maxis','mayan','mayas','maybe','mayed',
  'mayor','mayos','mayst','mazac','mazak','mazar','mazas','mazed','mazel','mazer','mazes','mazet','mazey','mazut','mbari',
  'mbars','mbila','mbira','mbret','mbube','mbuga','meads','meake','meaks','meals','mealy','meane','means','meant','meany',
  'meare','mease','meath','meats','meaty','mebbe','mebos','mecca','mecha','mechs','mecks','mecum','medal','media','medic',
  'medii','medin','medle','meech','meeds','meeja','meeps','meers','meets','meffs','meids','meiko','meils','meins','meint',
  'meiny','meism','meith','mekka','melam','melas','melba','melch','melds','melee','meles','melic','melik','mells','meloe',
  'melon','melos','melts','melty','memes','memic','memos','menad','mence','mends','mened','menes','menge','mengs','menil',
  'mensa','mense','mensh','menta','mento','ments','menus','meous','meows','merch','mercs','mercy','merde','merds','mered',
  'merel','merer','meres','merge','meril','meris','merit','merks','merle','merls','merry','merse','mersk','mesad','mesal',
  'mesas','mesca','mesel','mesem','meses','meshy','mesia','mesic','mesne','meson','messy','mesto','mesyl','metal','metas',
  'meted','meteg','metel','meter','metes','methi','metho','meths','methy','metic','metif','metis','metol','metre','metro',
  'metta','meums','meuse','meved','meves','mewed','mewls','meynt','mezes','mezza','mezze','mezzo','mgals','mhorr','miais',
  'miaou','miaow','miasm','miaul','micas','miche','michi','micht','micks','micky','micos','micra','micro','middy','midge',
  'midgy','midis','midst','miens','mieux','mieve','miffs','miffy','mifty','miggs','might','migma','migod','mihas','mihis',
  'mikan','miked','mikes','mikos','mikra','mikva','milch','milds','miler','miles','milfs','milia','milko','milks','milky',
  'mille','mills','milly','milor','milos','milpa','milts','milty','miltz','mimed','mimeo','mimer','mimes','mimic','mimis',
  'mimsy','minae','minar','minas','mince','mincy','mindi','minds','mined','miner','mines','minge','mingi','mings','mingy',
  'minim','minis','minke','minks','minny','minor','minos','minse','mints','minty','minus','minxy','miraa','mirah','mirch',
  'mired','mires','mirex','mirid','mirin','mirkn','mirks','mirky','mirls','mirly','miros','mirrl','mirrs','mirth','mirvs',
  'mirza','misal','misch','misdo','miser','mises','misgo','misky','misls','misos','missa','missy','misto','mists','misty',
  'mitas','mitch','miter','mites','mitey','mitie','mitis','mitre','mitry','mitta','mitts','mivey','mivvy','mixed','mixen',
  'mixer','mixes','mixie','mixis','mixte','mixup','miyas','mizen','mizes','mizzy','mmkay','mneme','moais','moaky','moals',
  'moana','moans','moany','moars','moats','mobby','mobed','mobee','mobes','mobey','mobie','moble','mobos','mocap','mocha',
  'mochi','mochs','mochy','mocks','mocky','mocos','mocus','modal','model','modem','moder','modes','modge','modii','modin',
  'modoc','modom','modus','moeni','moers','mofos','mogar','mogas','moggy','mogos','mogra','mogue','mogul','mohar','mohel',
  'mohos','mohrs','mohua','mohur','moile','moils','moira','moire','moist','moits','moity','mojos','moker','mokes','mokey',
  'mokis','mokky','mokos','mokus','molal','molar','molas','molds','moldy','moled','moler','moles','moley','molie','molla',
  'molle','mollo','molls','molly','moloi','molos','molto','molts','molue','molvi','molys','momes','momie','momma','momme',
  'mommy','momos','mompe','momus','monad','monal','monas','monde','mondo','moner','money','mongo','mongs','monic','monie',
  'monks','monos','monpe','monte','month','monty','moobs','mooch','moods','moody','mooed','mooey','mooks','moola','mooli',
  'mools','mooly','moong','mooni','moons','moony','moops','moors','moory','moose','mooth','moots','moove','moped','moper',
  'mopes','mopey','moppy','mopsy','mopus','morae','morah','moral','moran','moras','morat','moray','moree','morel','mores',
  'morgy','moria','morin','mormo','morna','morne','morns','moron','moror','morph','morra','morro','morse','morts','moruk',
  'mosed','moses','mosey','mosks','mosso','mossy','moste','mosto','mosts','moted','motel','moten','motes','motet','motey',
  'moths','mothy','motif','motis','moton','motor','motte','motto','motts','motty','motus','motza','mouch','moues','moufs',
  'mould','moule','mouls','moult','mouly','mound','mount','moups','mourn','mouse','moust','mousy','mouth','moved','mover',
  'moves','movie','mowas','mowed','mower','mowie','mowra','moxas','moxie','moyas','moyle','moyls','mozed','mozes','mozos',
  'mpret','mrads','msasa','mtepe','mucho','mucic','mucid','mucin','mucko','mucks','mucky','mucor','mucro','mucus','mudar',
  'muddy','mudge','mudif','mudim','mudir','mudra','muffs','muffy','mufti','mugga','muggs','muggy','mugho','mugil','mugos',
  'muhly','muids','muils','muirs','muiry','muist','mujik','mukim','mukti','mulai','mulch','mulct','muled','mules','muley',
  'mulga','mulie','mulla','mulls','mulse','mulsh','mumbo','mumms','mummy','mumph','mumps','mumsy','mumus','munch','munds',
  'mundu','munga','munge','mungi','mungo','mungs','mungy','munia','munis','munja','munjs','munts','muntu','muons','mural',
  'muras','mured','mures','murex','murgh','murgi','murid','murks','murky','murls','murly','murra','murre','murri','murrs',
  'murry','murth','murti','muruk','murva','musar','musca','mused','musee','muser','muses','muset','musha','mushy','music',
  'musit','musks','musky','musos','musse','mussy','musta','musth','musts','musty','mutas','mutch','muted','muter','mutes',
  'mutha','mutic','mutis','muton','mutti','mutts','mutum','muvva','muxed','muxes','muzak','muzzy','mvula','mvule','mvuli',
  'myall','myals','mylar','mynah','mynas','myoid','myoma','myons','myope','myops','myopy','myrrh','mysid','mysie','mythi',
  'myths','mythy','myxos','mzees','naams','naans','naats','nabam','nabby','nabes','nabis','nabks','nabla','nabob','nache',
  'nacho','nacre','nadas','nadir','naeve','naevi','naffs','nagar','nagas','nages','naggy','nagor','nahal','naiad','naibs',
  'naice','naids','naieo','naifs','naiks','nails','naily','nains','naios','naira','nairu','naive','najib','nakas','naked',
  'naker','nakfa','nalas','naled','nalla','namad','namak','namaz','named','namer','names','namma','namus','nanas','nance',
  'nancy','nandu','nanna','nanny','nanos','nante','nanti','nanto','nants','nanty','nanua','napas','naped','napes','napoh',
  'napoo','nappa','nappe','nappy','naras','narco','narcs','nards','nares','naric','naris','narks','narky','narod','narra',
  'narre','nasal','nashi','nasho','nasis','nason','nasty','nasus','natak','natal','natch','nates','natis','natto','natty',
  'natya','nauch','naunt','naval','navar','naved','navel','naves','navew','navvy','nawab','nawal','nazar','nazes','nazir',
  'nazis','nazzy','nduja','neafe','neals','neant','neaps','nears','neath','neato','neats','nebby','nebek','nebel','neche',
  'necks','neddy','neebs','needs','needy','neefs','neeld','neele','neemb','neems','neeps','neese','neeze','nefie','negri',
  'negro','negus','neifs','neigh','neist','neive','nelia','nelis','nelly','nemas','nemic','nemns','nempt','nenes','nenta',
  'neons','neosa','neoza','neper','nepit','neral','neram','nerds','nerdy','nerfs','nerka','nerks','nerol','nerts','nertz',
  'nerve','nervy','neski','nests','nesty','netas','netes','netop','netta','netts','netty','neuks','neume','neums','nevel',
  'never','neves','nevis','nevus','nevvy','newbs','newed','newel','newer','newie','newly','newsy','newts','nexal','nexin',
  'nexts','nexum','nexus','ngaio','ngaka','ngana','ngapi','ngati','ngege','ngoma','ngoni','ngram','ngwee','nibby','nicad',
  'niced','nicer','nicey','niche','nicht','nicks','nicky','nicol','nidal','nided','nides','nidor','nidus','niece','niefs',
  'niess','nieve','nifes','niffs','niffy','nifle','nifty','niger','nigga','nighs','night','nigre','nigua','nihil','nikab',
  'nikah','nikau','nilas','nills','nimbi','nimbs','nimby','nimps','niner','nines','ninja','ninny','ninon','ninta','ninth',
  'niopo','nioza','nipas','nipet','nippy','niqab','nirls','nirly','nisei','nisin','nisse','nisus','nital','niter','nites',
  'nitid','niton','nitre','nitro','nitry','nitta','nitto','nitty','nival','nivas','nivel','nixed','nixer','nixes','nixie',
  'nizam','njirl','nkosi','nmoli','nmols','noahs','nobby','noble','nobly','nocks','nodal','noddy','noded','nodes','nodum',
  'nodus','noels','noema','noeme','nogal','noggs','noggy','nohow','noias','noils','noily','noint','noire','noirs','noise',
  'noisy','nokes','noles','nolle','nolls','nolos','nomad','nomas','nomen','nomes','nomic','nomoi','nomos','nonan','nonas',
  'nonce','noncy','nonda','nondo','nones','nonet','nongs','nonic','nonis','nonna','nonno','nonny','nonyl','noobs','noois',
  'nooit','nooks','nooky','noone','noons','noops','noose','noove','nopal','noria','norie','noris','norks','norma','norms',
  'north','nosed','noser','noses','nosey','noshi','nosir','notal','notam','notch','noted','noter','notes','notum','nougs',
  'nouja','nould','noule','nouls','nouns','nouny','noups','noust','novae','novas','novel','novia','novio','novum','noway',
  'nowds','nowed','nowls','nowts','nowty','noxal','noxas','noxes','noyau','noyed','noyes','nrtta','nrtya','nsima','nubby',
  'nubia','nucha','nucin','nuddy','nuder','nudes','nudge','nudgy','nudie','nudzh','nuevo','nuffs','nugae','nujol','nuked',
  'nukes','nulla','nullo','nulls','nully','numbs','numen','nummy','numps','nunks','nunky','nunny','nunus','nuque','nurds',
  'nurdy','nurls','nurrs','nurse','nurts','nurtz','nused','nuses','nutso','nutsy','nutty','nyaff','nyala','nyams','nying',
  'nylon','nymph','nyong','nyssa','nyung','nyuse','nyuze','oafos','oaked','oaken','oaker','oakum','oared','oarer','oasal',
  'oases','oasis','oasts','oaten','oater','oaths','oaves','obang','obbos','obeah','obeli','obese','obeys','obias','obied',
  'obiit','obits','objet','oboes','obole','oboli','obols','occam','occur','ocean','ocher','oches','ochre','ochry','ocker',
  'ocote','ocrea','octad','octal','octan','octas','octet','octic','octli','octyl','oculi','odahs','odals','odder','oddly',
  'odeon','odeum','odism','odist','odium','odoom','odors','odour','odums','odyle','odyls','ofays','offal','offed','offer',
  'offie','oflag','often','ofter','ofuro','ogams','ogeed','ogees','oggin','ogham','ogive','ogled','ogler','ogles','ogmic',
  'ogres','ohelo','ohias','ohing','ohmic','ohone','oicks','oidia','oiled','oiler','oilet','oinks','oints','oiran','ojime',
  'okapi','okays','okehs','okies','oking','okole','okras','okrug','oktas','olate','olden','older','oldie','oldly','olehs',
  'oleic','olein','olent','oleos','oleum','oleyl','oligo','olios','oliva','olive','ollas','ollav','oller','ollie','ology',
  'olona','olpae','olpes','omasa','omber','ombre','ombus','omdah','omdas','omdda','omdeh','omees','omega','omens','omers',
  'omiai','omits','omlah','ommel','ommin','omnes','omovs','omrah','omuls','oncer','onces','oncet','oncus','ondes','ondol',
  'onely','oners','onery','ongon','onion','onium','onkus','onlap','onlay','onmun','onned','onsen','onset','ontal','ontic',
  'ooaas','oobit','oohed','ooids','oojah','oomph','oonts','oopak','ooped','oopsy','oorie','ooses','ootid','ooyah','oozed',
  'oozes','oozie','oozle','opahs','opals','opens','opepe','opera','opery','opgaf','opihi','opine','oping','opium','oppos',
  'opsat','opsin','opsit','opted','opter','optic','opzit','orach','oracy','orals','orang','orans','orant','orate','orbat',
  'orbed','orbic','orbit','orcas','orcin','order','ordie','ordos','oread','orfes','orful','organ','orgia','orgic','orgue',
  'oribi','oriel','origo','orixa','orles','orlon','orlop','ormer','ornee','ornis','orped','orpin','orris','ortet','ortho',
  'orval','orzos','osars','oscar','osetr','oseys','oshac','osier','oskin','oslin','osmic','osmol','osone','ossia','ostia',
  'otaku','otary','other','othyl','otium','ottar','otter','ottos','oubit','ouche','oucht','oueds','ouens','ought','ouija',
  'oulks','oumas','ounce','oundy','oupas','ouped','ouphe','ouphs','ourey','ourie','ousel','ousia','ousts','outby','outdo',
  'outed','outen','outer','outgo','outie','outre','outro','outta','ouzel','ouzos','ovals','ovary','ovate','ovels','ovens',
  'overs','overt','ovine','ovism','ovist','ovoid','ovoli','ovolo','ovule','oware','owari','owche','owers','owies','owing',
  'owled','owler','owlet','owned','owner','ownio','owres','owrie','owsen','oxbow','oxeas','oxers','oxeye','oxide','oxids',
  'oxies','oxime','oxims','oxine','oxlip','oxman','oxmen','oxter','oyama','oyers','ozeki','ozena','ozone','ozzie','paaho',
  'paals','paans','pacai','pacas','pacay','paced','pacer','paces','pacey','pacha','packs','packy','pacos','pacta','pacts',
  'padam','padas','paddo','paddy','padis','padle','padma','padou','padre','padri','paean','paedo','paeon','pagan','paged',
  'pager','pages','pagle','pagne','pagod','pagri','pahit','pahos','pahus','paiks','pails','pains','paint','paipe','paips',
  'paire','pairs','paisa','paise','pakay','pakka','pakki','pakua','pakul','palak','palar','palas','palay','palea','paled',
  'paler','pales','palet','palis','palki','palla','palls','pallu','pally','palms','palmy','palpi','palps','palsa','palsy',
  'palus','pamby','pampa','panax','pance','panch','panda','pands','pandy','paned','panel','panes','panga','pangs','panic',
  'panim','panir','panko','panks','panna','panne','panni','panny','pansy','panto','pants','panty','paoli','paolo','papad',
  'papal','papas','papaw','paper','papes','papey','pappi','pappy','papri','parae','paras','parch','parcs','pardi','pards',
  'pardy','pared','paren','pareo','parer','pares','pareu','parev','parge','pargo','parid','paris','parka','parki','parks',
  'parky','parle','parly','parma','parmo','parms','parol','parps','parra','parrs','parry','parse','parte','parti','parts',
  'party','parve','parvo','pasag','pasar','pasch','paseo','pases','pasha','pashm','paska','pasmo','paspy','passe','passu',
  'pasta','paste','pasts','pasty','patas','patch','pated','patee','patel','paten','pater','pates','paths','patia','patin',
  'patio','patka','patly','patsy','patta','patte','pattu','patty','patus','pauas','pauls','pause','pauxi','pavan','pavas',
  'paved','paven','paver','paves','pavid','pavie','pavin','pavis','pavon','pavvy','pawas','pawaw','pawed','pawer','pawks',
  'pawky','pawls','pawns','paxes','payed','payee','payer','payor','paysd','peace','peach','peage','peags','peake','peaks',
  'peaky','peals','peans','peare','pearl','pears','peart','pease','peasy','peats','peaty','peavy','peaze','pebas','pecan',
  'pechs','pecia','pecke','pecks','pecky','pects','pedal','pedes','pedis','pedon','pedos','pedro','peece','peeks','peeky',
  'peels','peely','peens','peent','peeoy','peepe','peeps','peepy','peers','peery','peeve','peevo','peggy','peghs','pegma',
  'pegos','peine','peins','peise','peisy','peize','pekan','pekau','pekea','pekes','pekid','pekin','pekoe','pelas','pelau',
  'pelch','peles','pelfs','pells','pelma','pelog','pelon','pelsh','pelta','pelts','pelus','penal','pence','pends','pendu',
  'pened','penes','pengo','penie','penis','penks','penna','penne','penni','penny','pense','pensy','pents','peola','peons',
  'peony','pepla','peple','pepon','pepos','peppy','pepsi','pequi','perae','perai','perce','perch','percs','perdu','perdy',
  'perea','peres','perfs','peril','peris','perks','perky','perle','perls','perms','permy','perne','perns','perog','perps',
  'perry','perse','persp','perst','perts','perve','pervo','pervs','pervy','pesch','pesky','pesos','pesta','pesto','pests',
  'pesty','petal','petar','peter','petit','petos','petre','petri','petti','petto','petty','pewed','pewee','pewit','peyse',
  'pfftt','phage','phang','phare','pharm','phase','phasm','pheer','pheme','phene','pheon','phese','phial','phies','phish',
  'phizz','phlox','phobe','phoca','phone','phono','phons','phony','phooh','phooo','phota','photo','phots','photy','phpht',
  'phubs','phuts','phutu','phwat','phyla','phyle','phyma','phynx','physa','piais','piani','piano','pians','pibal','pical',
  'picas','piccy','picey','pichi','picks','picky','picon','picot','picra','picul','piece','pieds','piend','piers','piert',
  'pieta','piets','piety','piezo','piggy','pight','pigly','pigmy','piing','pikas','pikau','piked','pikel','piker','pikes',
  'pikey','pikis','pikul','pilae','pilaf','pilao','pilar','pilau','pilaw','pilch','pilea','piled','pilei','piler','piles',
  'piley','pilin','pilis','pills','pilon','pilot','pilow','pilum','pilus','pimas','pimps','pinas','pinax','pince','pinch',
  'pinda','pinds','pined','piner','pines','piney','pinga','pinge','pingo','pings','pinko','pinks','pinky','pinna','pinny',
  'pinol','pinon','pinot','pinta','pinto','pints','pinup','pions','piony','pious','pioye','pioys','pipal','pipas','piped',
  'piper','pipes','pipet','pipid','pipis','pipit','pippy','pipul','pique','piqui','pirai','pirks','pirls','pirns','pirog',
  'pirre','pirri','pirrs','pisco','pises','pisky','pisos','pissy','piste','pitas','pitch','piths','pithy','piton','pitot',
  'pitso','pitsu','pitta','pittu','piuma','piums','pivos','pivot','pixel','pixes','pixie','piyut','pized','pizer','pizes',
  'pizza','plaas','place','plack','plaga','plage','plaid','plaig','plain','plait','planc','plane','planh','plank','plans',
  'plant','plaps','plash','plasm','plast','plate','plats','platt','platy','plaud','plaur','plavs','playa','plays','plaza',
  'plead','pleas','pleat','plebe','plebs','pleck','pleep','plein','plena','plene','pleno','pleon','plesh','plets','plews',
  'plexi','plica','plied','plier','plies','pligs','plims','pling','plink','plips','plish','ploat','ploce','plock','plods',
  'ploit','plomb','plong','plonk','plook','ploot','plops','plore','plots','plotz','plouk','plout','plows','plowt','ploye',
  'ploys','pluck','pluds','plues','pluff','plugs','pluke','plumb','plume','plump','plums','plumy','plung','plunk','pluot',
  'plups','plush','plute','pluto','pluty','plyer','pneus','poach','poaka','poake','poalo','pobby','poboy','pocan','poche',
  'pocho','pocks','pocky','podal','poddy','podex','podge','podgy','podia','podos','podus','poems','poena','poeps','poesy',
  'poete','poets','pogey','pogge','poggy','pogos','pogue','pohed','poilu','poind','point','poire','poise','pokal','poked',
  'poker','pokes','pokey','pokie','pokit','polar','poled','poler','poles','poley','polio','polis','polje','polka','polks',
  'pollo','polls','polly','polos','polts','polyp','polys','pomas','pombe','pomes','pomme','pommy','pomos','pompa','pomps',
  'ponce','poncy','ponds','pondy','pones','poney','ponga','pongo','pongs','pongy','ponks','ponor','ponto','ponts','ponty',
  'ponzu','pooay','pooch','poods','pooed','pooey','poofs','poofy','poohs','poohy','pooja','pooka','pooks','pools','pooly',
  'poons','poopa','poops','poopy','poori','poort','poots','pooty','poove','poovy','popes','popia','popos','poppa','poppy',
  'popsy','popup','porae','poral','porch','pored','porer','pores','porey','porge','porgy','porin','porks','porky','porno',
  'porns','porny','porta','porte','porth','ports','porty','porus','posca','posed','poser','poses','poset','posey','posho',
  'posit','posol','posse','poste','posts','potae','potai','potch','poted','potes','potin','potoo','potro','potsy','potto',
  'potts','potty','pouce','pouch','pouff','poufs','poufy','pouis','pouke','pouks','poule','poulp','poult','pound','poupe',
  'poupt','pours','pousy','pouts','pouty','povos','powan','power','powie','powin','powis','powlt','pownd','powns','powny',
  'powre','powsy','poxed','poxes','poyas','poynt','poyou','poyse','pozzy','praam','prads','prags','prahu','prams','prana',
  'prang','prank','praos','praps','prase','prate','prats','pratt','praty','praus','prawn','prays','preak','predy','preed',
  'preem','preen','prees','preif','preke','prems','premy','prent','preon','preop','preps','presa','prese','press','prest',
  'preta','preux','preve','prexy','preys','prial','prian','price','prick','pricy','pride','pridy','pried','prief','prier',
  'pries','prigs','prill','prima','prime','primi','primo','primp','prims','primy','pring','prink','print','prion','prior',
  'prise','prism','priss','prius','privy','prize','proal','proas','probe','probs','proby','prodd','prods','proem','profs',
  'progs','proin','proke','prole','proll','promo','proms','prone','prong','pronk','proof','prook','proot','props','prora',
  'prore','prose','proso','pross','prost','prosy','proto','proud','proul','prove','prowk','prowl','prows','proxy','proyn',
  'prude','prune','pruno','prunt','pruny','pruta','pryan','pryer','pryse','psalm','pseud','pshaw','pshut','psias','psion',
  'psoae','psoai','psoas','psora','psych','psyop','ptish','ptype','pubby','pubco','pubes','pubic','pubis','pubsy','pucan',
  'pucer','puces','pucka','pucks','puddy','pudge','pudgy','pudic','pudor','pudsy','pudus','puers','puffa','puffs','puffy',
  'puggy','pugil','puhas','pujah','pujas','pukas','puked','puker','pukes','pukey','pukka','pukus','pulao','pulas','puled',
  'puler','pules','pulik','pulis','pulka','pulks','pulli','pulls','pully','pulmo','pulps','pulpy','pulse','pulus','pulut',
  'pumas','pumie','pumps','pumpy','punas','punce','punch','punga','pungi','pungo','pungs','pungy','punim','punji','punka',
  'punks','punky','punny','punto','punts','punty','pupae','pupal','pupas','pupil','puppa','puppy','pupus','purao','purau',
  'purda','purdy','pured','puree','purer','pures','purga','purge','purin','puris','purls','puros','purps','purpy','purre',
  'purrs','purry','purse','pursy','purty','puses','pushy','pusle','pussy','putas','puter','putid','putin','puton','putos',
  'putti','putto','putts','puttu','putty','putza','puuko','puyas','puzel','puzta','pwned','pyats','pyets','pygal','pygmy',
  'pyins','pylon','pyned','pynes','pyoid','pyots','pyral','pyran','pyres','pyrex','pyric','pyros','pyrus','pyuff','pyxed',
  'pyxes','pyxie','pyxis','pzazz','qadis','qaids','qajaq','qanat','qapik','qibla','qilas','qipao','qophs','qorma','quabs',
  'quack','quads','quaff','quags','quail','quair','quais','quake','quaky','quale','qualm','qualy','quank','quant','quare',
  'quark','quarl','quart','quash','quasi','quass','quate','quats','quawk','quaws','quayd','quays','qubit','quean','queck',
  'queek','queem','queen','queer','quell','queme','quena','quern','query','queso','quest','quete','queue','queyn','queys',
  'queyu','quibs','quich','quick','quids','quies','quiet','quiff','quila','quill','quilt','quims','quina','quine','quink',
  'quino','quins','quint','quipo','quips','quipu','quire','quirk','quirl','quirt','quist','quite','quits','quoad','quods',
  'quoif','quoin','quois','quoit','quoll','quonk','quops','quork','quorl','quota','quote','quoth','quouk','quoys','quran',
  'qursh','quyte','raads','raake','rabat','rabbi','rabic','rabid','rabis','raced','racer','races','rache','racks','racon',
  'radar','raddi','raddy','radge','radgy','radif','radii','radio','radix','radon','rafee','raffs','raffy','rafik','rafiq',
  'rafts','rafty','ragas','ragde','raged','ragee','rager','rages','ragga','raggs','raggy','ragis','ragus','rahed','rahui',
  'raiah','raias','raids','raike','raiks','raile','rails','raine','rains','rainy','raird','raise','raita','raith','raits',
  'rajah','rajas','rajes','raked','rakee','raker','rakes','rakhi','rakia','rakis','rakki','raksi','rakus','rales','ralli',
  'rally','ralph','ramal','ramee','ramen','rames','ramet','ramie','ramin','ramis','rammy','ramon','ramps','ramse','ramsh',
  'ramus','ranas','rance','ranch','rando','rands','randy','raned','ranee','ranes','ranga','range','rangi','rangs','rangy',
  'ranid','ranis','ranke','ranks','ranns','ranny','ranse','rants','ranty','raped','rapee','raper','rapes','raphe','rapid',
  'rapin','rappe','rapso','rared','raree','rarer','rares','rarks','rasam','rasas','rased','raser','rases','rasps','raspy',
  'rasse','rasta','ratal','ratan','ratas','ratch','rated','ratel','rater','rates','ratha','rathe','raths','ratio','ratoo',
  'ratos','ratti','ratty','ratus','rauli','rauns','raupo','raved','ravel','raven','raver','raves','ravey','ravin','rawdy',
  'rawer','rawin','rawks','rawly','rawns','raxed','raxes','rayah','rayas','rayed','rayle','rayls','rayne','rayon','razai',
  'razed','razee','razer','razes','razet','razoo','razor','reach','react','readd','reads','ready','reais','reaks','realm',
  'realo','reals','reame','reams','reamy','reans','reaps','reard','rearm','rears','reast','reata','reate','reave','rebab',
  'rebar','rebbe','rebec','rebel','rebid','rebit','rebop','rebud','rebus','rebut','rebuy','recal','recap','recce','recco',
  'reccy','recep','recit','recks','recon','recta','recte','recti','recto','recue','recur','recut','redan','redds','reddy',
  'reded','redes','redia','redid','redif','redig','redip','redly','redon','redos','redox','redry','redub','redug','redux',
  'redye','reeaf','reech','reede','reeds','reedy','reefs','reefy','reeks','reeky','reels','reely','reems','reens','reerd',
  'reest','reeve','reeze','refan','refed','refel','refer','reffo','refis','refit','refix','refly','refry','regal','regar',
  'reges','reget','regex','reggo','regia','regie','regle','regma','regna','regos','regot','regur','rehab','rehem','reifs',
  'reify','reign','reiki','reiks','reine','reing','reink','reins','reird','reist','reive','rejas','rejig','rejon','reked',
  'rekes','rekey','relax','relay','relet','relic','relie','relit','rello','relos','reman','remap','remen','remet','remex',
  'remit','remix','remou','renal','renay','rends','rendu','renew','reney','renga','rengs','renig','renin','renks','renne',
  'renos','rente','rents','reoil','reorg','repas','repat','repay','repeg','repel','repen','repin','repla','reply','repos',
  'repot','repps','repro','repun','reput','reran','rerig','rerun','resam','resat','resaw','resay','resee','reses','reset',
  'resew','resid','resin','resit','resod','resol','resow','resto','rests','resty','resue','resus','retag','retam','retax',
  'retch','retem','retia','retie','retin','retip','retox','retro','retry','reune','reups','reuse','revel','revet','revie',
  'revow','revue','rewan','rewax','rewed','rewet','rewin','rewon','rewth','rexes','rezes','rhabd','rheas','rheid','rheme',
  'rheum','rhies','rhime','rhine','rhino','rhody','rhomb','rhone','rhumb','rhyme','rhymy','rhyne','rhyta','riads','rials',
  'riant','riata','riato','ribas','ribby','ribes','riced','ricer','rices','ricey','riche','richt','ricin','ricks','rider',
  'rides','ridge','ridgy','ridic','riels','riems','rieve','rifer','riffs','riffy','rifle','rifte','rifts','rifty','riggs',
  'right','rigid','rigmo','rigol','rigor','rikka','rikwa','riled','riles','riley','rille','rills','rilly','rimae','rimed',
  'rimer','rimes','rimon','rimus','rince','rinds','rindy','rines','ringe','rings','ringy','rinks','rinse','rioja','rione',
  'riots','rioty','riped','ripen','riper','ripes','ripps','riqqs','risen','riser','rises','rishi','risks','risky','risps',
  'rists','risus','rites','rithe','ritts','ritzy','rival','rivas','rived','rivel','riven','river','rives','rivet','riyal',
  'rizas','roach','roads','roady','roake','roaky','roams','roans','roany','roars','roary','roast','roate','robbo','robed',
  'rober','robes','robin','roble','robot','robug','robur','roche','rocks','rocky','roded','rodeo','rodes','rodny','roers',
  'rogan','roger','rogue','roguy','rohan','rohes','rohun','rohus','roids','roils','roily','roins','roist','rojak','rojis',
  'roked','roker','rokes','rokey','rokos','rolag','roleo','roles','rolfs','rolls','rolly','romal','roman','romeo','romer',
  'romps','rompu','rompy','ronde','rondo','roneo','rones','ronin','ronne','ronte','ronts','ronuk','roods','roofs','roofy',
  'rooks','rooky','rooms','roomy','roons','roops','roopy','roosa','roose','roost','roots','rooty','roped','roper','ropes',
  'ropey','roque','roral','rores','roric','rorid','rorie','rorts','rorty','rosal','rosco','rosed','roses','roset','rosha',
  'roshi','rosin','rosit','rosps','rossa','rosso','rosti','rosts','rotal','rotan','rotas','rotch','roted','rotes','rotis',
  'rotls','roton','rotor','rotos','rotta','rotte','rotto','rotty','rouen','roues','rouet','roufs','rouge','rough','rougy',
  'rouks','rouky','roule','rouls','roums','round','roups','roupy','rouse','roust','route','routh','routs','roved','roven',
  'rover','roves','rowan','rowdy','rowed','rowel','rowen','rower','rowet','rowie','rowme','rownd','rowns','rowth','rowts',
  'royal','royet','royne','royst','rozes','rozet','rozit','ruach','ruana','rubai','ruban','rubby','rubel','rubes','rubin',
  'rubio','ruble','rubli','rubor','rubus','ruche','ruchy','rucks','rudas','rudds','ruddy','ruder','rudes','rudie','rudis',
  'rueda','ruers','ruffe','ruffs','ruffy','rufus','rugae','rugal','rugas','rugby','ruggy','ruice','ruing','ruins','rukhs',
  'ruled','ruler','rules','rully','rumal','rumba','rumbo','rumen','rumes','rumly','rummy','rumor','rumpo','rumps','rumpy',
  'runce','runch','runds','runed','runer','runes','rungs','runic','runny','runos','runts','runty','runup','ruote','rupee',
  'rupia','rural','rurps','rurus','rusas','ruses','rushy','rusks','rusky','rusma','russe','rusts','rusty','ruths','rutin',
  'rutty','ruvid','ryals','rybat','ryiji','ryijy','ryked','rykes','rymer','rymme','rynds','ryoti','ryots','ryper','rypin',
  'rythe','ryugi','saags','sabal','sabed','saber','sabes','sabha','sabin','sabir','sabji','sable','sabos','sabot','sabra',
  'sabre','sabzi','sacks','sacra','sacre','saddo','saddy','sades','sadhe','sadhu','sadic','sadis','sadly','sados','sadza',
  'saeta','safed','safer','safes','sagar','sagas','sager','sages','saggy','sagos','sagum','sahab','saheb','sahib','saice',
  'saick','saics','saids','saiga','sails','saims','saine','sains','saint','sairs','saist','saith','sajou','sakai','saker',
  'sakes','sakia','sakis','sakti','salad','salal','salas','salat','salep','sales','salet','salic','salis','salix','salle',
  'sally','salmi','salol','salon','salop','salpa','salps','salsa','salse','salto','salts','salty','salud','salue','salut',
  'salve','salvo','saman','samas','samba','sambo','samek','samel','samen','sames','samey','samfi','samfu','sammy','sampi',
  'samps','sanad','sands','sandy','saned','saner','sanes','sanga','sangh','sango','sangs','sanko','sansa','santo','sants',
  'saola','sapan','sapid','sapor','sappy','saran','sards','sared','saree','sarge','sargo','sarin','sarir','saris','sarks',
  'sarky','sarod','saros','sarus','sarvo','saser','sasin','sasse','sassy','satai','satay','sated','satem','sater','sates',
  'satin','satis','satyr','sauba','sauce','sauch','saucy','saugh','sauls','sault','sauna','saunf','saunt','saury','saute',
  'sauts','sauve','saved','saver','saves','savey','savin','savor','savoy','savvy','sawah','sawed','sawer','saxes','sayas',
  'sayed','sayee','sayer','sayid','sayne','sayon','sayst','sazes','scabs','scads','scaff','scags','scail','scala','scald',
  'scale','scall','scalp','scaly','scamp','scams','scand','scans','scant','scapa','scape','scapi','scare','scarf','scarp',
  'scars','scart','scary','scath','scats','scatt','scaud','scaup','scaur','scaws','sceat','scena','scend','scene','scent',
  'schav','schif','schmo','schul','schwa','scifi','scind','scion','scire','sclim','scobe','scody','scoff','scogs','scold',
  'scone','scoog','scoop','scoot','scopa','scope','scops','score','scorn','scorp','scote','scots','scoug','scoup','scour',
  'scout','scowl','scowp','scows','scrab','scrae','scrag','scram','scran','scrap','scrat','scraw','scray','scree','screw',
  'scrim','scrip','scrob','scrod','scrog','scroo','scrow','scrub','scrum','scuba','scudi','scudo','scuds','scuff','scuft',
  'scugs','sculk','scull','sculp','sculs','scums','scups','scurf','scurs','scuse','scuta','scute','scuts','scuzz','scyes',
  'sdayn','sdein','seals','seame','seams','seamy','seans','seare','sears','sease','seats','seaze','sebum','secco','sechs',
  'sects','sedan','seder','sedes','sedge','sedgy','sedum','seeds','seedy','seeks','seeld','seels','seely','seems','seeps',
  'seepy','seers','sefer','segar','segas','segni','segno','segol','segos','segue','sehri','seifs','seils','seine','seirs',
  'seise','seism','seity','seiza','seize','sekos','sekts','selah','seles','selfs','selfy','selky','sella','selle','sells',
  'selva','semas','semee','semen','semes','semie','semis','senas','sends','senes','senex','sengi','senna','senor','sensa',
  'sense','sensi','sensu','sente','senti','sents','senvy','senza','sepad','sepal','sepia','sepic','sepoy','seppo','septa',
  'septs','serac','serai','seral','sered','serer','seres','serfs','serge','seria','seric','serif','serin','serir','serks',
  'seron','serow','serra','serre','serrs','serry','serum','serve','servo','sesey','sessa','setae','setal','seter','seths',
  'seton','setts','setup','sevak','seven','sever','sevir','sewan','sewar','sewed','sewel','sewen','sewer','sewin','sexed',
  'sexer','sexes','sexor','sexto','sexts','seyen','sezes','shack','shade','shads','shady','shaft','shags','shahs','shaka',
  'shake','shako','shakt','shaky','shale','shall','shalm','shalt','shaly','shama','shame','shams','shand','shank','shans',
  'shape','shaps','shard','share','shark','sharn','sharp','shart','shash','shaul','shave','shawl','shawm','shawn','shaws',
  'shaya','shays','shchi','sheaf','sheal','shear','sheas','sheds','sheel','sheen','sheep','sheer','sheet','sheik','shelf',
  'shell','shend','sheng','shent','sheol','sherd','shere','shero','shets','sheva','shewn','shews','shiai','shied','shiel',
  'shier','shies','shift','shill','shily','shims','shine','shins','shiny','shiok','ships','shire','shirk','shirr','shirs',
  'shirt','shish','shiso','shist','shite','shits','shiur','shiva','shive','shivs','shlep','shlub','shmek','shmoe','shoal',
  'shoat','shock','shoed','shoer','shoes','shogi','shogs','shoji','shojo','shola','shone','shonk','shook','shool','shoon',
  'shoos','shoot','shope','shops','shore','shorl','shorn','short','shote','shots','shott','shoud','shout','shove','showd',
  'shown','shows','showy','shoyu','shred','shrew','shris','shrow','shrub','shrug','shtar','shtik','shtum','shtup','shuba',
  'shuck','shule','shuln','shuls','shuns','shunt','shura','shush','shute','shuts','shwas','shyer','shyly','sials','sibbs',
  'sibia','sibyl','sices','sicht','sicko','sicks','sicky','sidas','sided','sider','sides','sidey','sidha','sidhe','sidle',
  'siege','sield','siens','sient','sieth','sieur','sieve','sifts','sighs','sight','sigil','sigla','sigma','signa','signs',
  'sigri','sijos','sikas','siker','sikes','silds','siled','silen','siler','siles','silex','silks','silky','sills','silly',
  'silos','silts','silty','silva','simar','simas','simba','simis','simps','simul','since','sinds','sined','sines','sinew',
  'singe','sings','sinhs','sinks','sinky','sinsi','sinus','siped','sipes','sippy','sired','siree','siren','sires','sirih',
  'siris','siroc','sirra','sirup','sisal','sises','sissy','sista','sists','sitar','sitch','sited','sites','sithe','sitka',
  'situp','situs','siver','sixer','sixes','sixmo','sixte','sixth','sixty','sizar','sized','sizel','sizer','sizes','skags',
  'skail','skald','skank','skarn','skart','skate','skats','skatt','skaws','skean','skear','skeds','skeed','skeef','skeen',
  'skeer','skees','skeet','skeev','skeez','skegg','skegs','skein','skelf','skell','skelm','skelp','skene','skens','skeos',
  'skeps','skerm','skers','skets','skews','skids','skied','skier','skies','skiey','skiff','skill','skimo','skimp','skims',
  'skink','skins','skint','skios','skips','skirl','skirr','skirt','skite','skits','skive','skivy','sklim','skoal','skobe',
  'skody','skoff','skofs','skogs','skols','skool','skort','skosh','skran','skrik','skroo','skuas','skugs','skulk','skull',
  'skunk','skyed','skyer','skyey','skyfs','skyre','skyrs','skyte','slabs','slack','slade','slaes','slags','slaid','slain',
  'slake','slams','slane','slang','slank','slant','slaps','slart','slash','slate','slats','slaty','slave','slaws','slays',
  'slebs','sleds','sleek','sleep','sleer','sleet','slept','slews','sleys','slice','slick','slide','slier','slily','slime',
  'slims','slimy','sling','slink','slipe','slips','slipt','slish','slits','slive','sloan','slobs','sloes','slogs','sloid',
  'slojd','sloka','slomo','sloom','sloop','sloot','slope','slops','slopy','slorm','slosh','sloth','slots','slove','slows',
  'sloyd','slubb','slubs','slued','slues','sluff','slugs','sluit','slump','slums','slung','slunk','slurb','slurp','slurs',
  'sluse','slush','sluts','slyer','slyly','slype','smaak','smack','smaik','small','smalm','smalt','smarm','smart','smash',
  'smaze','smear','smeek','smees','smeik','smeke','smell','smelt','smerk','smews','smick','smile','smily','smirk','smirr',
  'smirs','smite','smith','smits','smize','smock','smogs','smoke','smoko','smoky','smolt','smoor','smoot','smore','smorg',
  'smote','smout','smowt','smugs','smurs','smush','smuts','snabs','snack','snafu','snags','snail','snake','snaky','snaps',
  'snare','snarf','snark','snarl','snars','snary','snash','snath','snaws','snead','sneak','sneap','snebs','sneck','sneds',
  'sneed','sneer','snees','snell','snibs','snick','snide','snied','snies','sniff','snift','snigs','snipe','snips','snipy',
  'snirt','snits','snive','snobs','snods','snoek','snoep','snogs','snoke','snood','snook','snool','snoop','snoot','snore',
  'snort','snots','snout','snowk','snows','snowy','snubs','snuck','snuff','snugs','snush','snyes','soaks','soaps','soapy',
  'soare','soars','soave','sobas','sober','socas','soces','socia','socko','socks','socle','sodas','soddy','sodic','sodom',
  'sofar','sofas','softa','softs','softy','soger','soggy','sohur','soils','soily','sojas','sojus','sokah','soken','sokes',
  'sokol','solah','solan','solar','solas','solde','soldi','soldo','solds','soled','solei','soler','soles','solid','solon',
  'solos','solum','solus','solve','soman','somas','sonar','sonce','sonde','sones','songo','songs','songy','sonic','sonly',
  'sonne','sonny','sonse','sonsy','sooey','sooks','sooky','soole','sools','sooms','soops','soote','sooth','soots','sooty',
  'sophs','sophy','sopor','soppy','sopra','soral','soras','sorbi','sorbo','sorbs','sorda','sordo','sords','sored','soree',
  'sorel','sorer','sores','sorex','sorgo','sorns','sorra','sorry','sorta','sorts','sorus','soths','sotol','sotto','souce',
  'souct','sough','souks','souls','souly','soums','sound','soups','soupy','sours','souse','south','souts','sowar','sowce',
  'sowed','sower','sowff','sowfs','sowle','sowls','sowms','sownd','sowne','sowps','sowse','sowth','soxes','soyas','soyle',
  'soyuz','sozin','space','spack','spacy','spade','spado','spads','spaed','spaer','spaes','spags','spahi','spail','spain',
  'spait','spake','spald','spale','spall','spalt','spams','spane','spang','spank','spans','spard','spare','spark','spars',
  'spart','spasm','spate','spats','spaul','spawl','spawn','spaws','spayd','spays','spaza','spazz','speak','speal','spean',
  'spear','speat','speck','specs','spect','speed','speel','speer','speil','speir','speks','speld','spelk','spell','spelt',
  'spend','spent','speos','sperm','spesh','spets','speug','spews','spewy','spial','spica','spice','spick','spics','spicy',
  'spide','spied','spiel','spier','spies','spiff','spifs','spike','spiks','spiky','spile','spill','spilt','spims','spina',
  'spine','spink','spins','spiny','spire','spirt','spiry','spite','spits','spitz','spivs','splat','splay','split','splog',
  'spode','spods','spoil','spoke','spoof','spook','spool','spoom','spoon','spoor','spoot','spore','spork','sport','sposa',
  'sposh','sposo','spots','spout','sprad','sprag','sprat','spray','spred','spree','sprew','sprig','sprit','sprod','sprog',
  'sprue','sprug','spuds','spued','spuer','spues','spugs','spule','spume','spumy','spunk','spurn','spurs','spurt','sputa',
  'spyal','spyre','squab','squad','squat','squaw','squee','squeg','squib','squid','squit','squiz','srsly','stabs','stack',
  'stade','staff','stage','stags','stagy','staid','staig','stain','stair','stake','stale','stalk','stall','stamp','stand',
  'stane','stang','stank','stans','staph','staps','stare','stark','starn','starr','stars','start','stary','stash','state',
  'stats','statu','staun','stave','staws','stays','stead','steak','steal','steam','stean','stear','stedd','stede','steds',
  'steed','steek','steel','steem','steen','steep','steer','steez','steik','steil','stein','stela','stele','stell','steme',
  'stems','stend','steno','stens','stent','steps','stept','stere','stern','stets','stews','stewy','steys','stich','stick',
  'stied','sties','stiff','stilb','stile','still','stilt','stime','stims','stimy','sting','stink','stint','stipa','stipe',
  'stire','stirk','stirp','stirs','stive','stivy','stoae','stoai','stoas','stoat','stobs','stock','stoep','stogs','stogy',
  'stoic','stoit','stoke','stole','stoln','stoma','stomp','stond','stone','stong','stonk','stonn','stony','stood','stook',
  'stool','stoop','stoor','stope','stops','stopt','store','stork','storm','story','stoss','stots','stott','stoun','stoup',
  'stour','stout','stove','stown','stowp','stows','strad','strae','strag','strak','strap','straw','stray','strep','strew',
  'stria','strig','strim','strip','strop','strow','stroy','strum','strut','stubs','stuck','stucs','stude','studs','study',
  'stuff','stull','stulm','stumm','stump','stums','stung','stunk','stuns','stunt','stupa','stupe','sture','sturt','stush',
  'styed','styes','style','styli','stylo','styme','stymy','styre','styte','suave','subah','subak','subas','subby','suber',
  'subha','succi','sucks','sucky','sucre','sudan','sudds','sudor','sudsy','suede','suent','suers','suete','suets','suety',
  'sugan','sugar','sughs','sugos','suhur','suids','suing','suint','suite','suits','sujee','sukhs','sukis','sukuk','sulci',
  'sulfa','sulfo','sulks','sulky','sulls','sully','sulph','sulus','sumac','sumis','summa','sumos','sumph','sumps','sunis',
  'sunks','sunna','sunns','sunny','sunts','sunup','suona','suped','super','supes','supra','surah','sural','suras','surat',
  'surds','sured','surer','sures','surfs','surfy','surge','surgy','surly','surra','sused','suses','sushi','susus','sutor',
  'sutra','sutta','swabs','swack','swads','swage','swags','swail','swain','swale','swaly','swami','swamp','swamy','swang',
  'swank','swans','swaps','swapt','sward','sware','swarf','swarm','swart','swash','swath','swats','swayl','sways','sweal',
  'swear','sweat','swede','sweed','sweel','sweep','sweer','swees','sweet','sweir','swell','swelt','swept','swerf','sweys',
  'swies','swift','swigs','swile','swill','swims','swine','swing','swink','swipe','swire','swirl','swish','swiss','swith',
  'swits','swive','swizz','swobs','swole','swoll','swoln','swoon','swoop','swops','swopt','sword','swore','sworn','swots',
  'swoun','swung','sybbe','sybil','syboe','sybow','sycee','syces','sycon','syeds','syens','syker','sykes','sylis','sylph',
  'sylva','symar','synch','syncs','synds','syned','synes','synod','synth','syped','sypes','syphs','syrah','syren','syrup',
  'sysop','sythe','syver','taals','taata','tabac','tabby','taber','tabes','tabid','tabis','tabla','table','tabls','taboo',
  'tabor','tabos','tabun','tabus','tacan','taces','tacet','tache','tachi','tacho','tachs','tacit','tacks','tacky','tacos',
  'tacts','tadah','taels','taffy','tafia','taggy','tagma','tagua','tahas','tahrs','taiga','taigs','taiko','tails','tains',
  'taint','taira','taish','taits','tajes','takas','taken','taker','takes','takhi','takht','takin','takis','takky','talak',
  'talaq','talar','talas','talcs','talcy','talea','taler','tales','talik','talks','talky','talls','tally','talma','talon',
  'talpa','taluk','talus','tamal','tamas','tamed','tamer','tames','tamin','tamis','tammy','tamps','tanas','tanga','tangi',
  'tango','tangs','tangy','tanhs','tania','tanka','tanks','tanky','tanna','tansu','tansy','tante','tanti','tanto','tanty',
  'tapas','taped','tapen','taper','tapes','tapet','tapir','tapis','tappa','tapus','taras','tardo','tards','tardy','tared',
  'tares','targa','targe','tarka','tarns','taroc','tarok','taros','tarot','tarps','tarre','tarry','tarse','tarsi','tarte',
  'tarts','tarty','tarzy','tasar','tasca','tased','taser','tases','tasks','tassa','tasse','tasso','taste','tasto','tasty',
  'tatar','tater','tates','taths','tatie','tatou','tatts','tatty','tatus','taube','tauld','taunt','tauon','taupe','tauts',
  'tauty','tavah','tavas','taver','tawaf','tawai','tawas','tawed','tawer','tawie','tawny','tawse','tawts','taxed','taxer',
  'taxes','taxis','taxol','taxon','taxor','taxus','tayra','tazza','tazze','teach','teade','teads','teaed','teaks','teals',
  'teams','tears','teary','tease','teats','teaze','techs','techy','tecta','tecum','teddy','teels','teems','teend','teene',
  'teens','teeny','teers','teeth','teets','teffs','teggs','tegua','tegus','tehee','tehrs','teiid','teils','teind','teins',
  'tekke','telae','telco','teles','telex','telia','telic','tells','telly','teloi','telos','temed','temes','tempi','tempo',
  'temps','tempt','temse','tench','tends','tendu','tenes','tenet','tenge','tenia','tenne','tenno','tenny','tenon','tenor',
  'tense','tenth','tents','tenty','tenue','tepal','tepas','tepee','tepid','tepoy','terai','teras','terce','terek','teres',
  'terfe','terfs','terga','terms','terne','terns','terra','terre','terry','terse','terts','terza','tesla','testa','teste',
  'tests','testy','tetes','teths','tetra','tetri','teuch','teugh','tewed','tewel','tewit','texas','texes','texta','texts',
  'thack','thagi','thaim','thale','thali','thana','thane','thang','thank','thans','thanx','tharm','thars','thaws','thawt',
  'thawy','thebe','theca','theed','theek','thees','theft','thegn','theic','thein','their','thelf','thema','theme','thens',
  'theor','theow','there','therm','these','thesp','theta','thete','thews','thewy','thick','thief','thigh','thigs','thilk',
  'thill','thine','thing','think','thins','thiol','third','thirl','thoft','thole','tholi','thong','thorn','thoro','thorp',
  'those','thots','thous','thowl','thrae','thraw','three','threw','thrid','thrip','throb','throe','throw','thrum','thuds',
  'thugs','thuja','thumb','thump','thunk','thurl','thuya','thyme','thymi','thymy','tians','tiara','tiare','tiars','tibia',
  'tical','ticca','ticed','tices','tichy','ticks','ticky','tidal','tiddy','tided','tides','tiefs','tiers','tiffs','tifos',
  'tifts','tiger','tiges','tight','tigon','tikas','tikes','tikia','tikis','tikka','tilak','tilde','tiled','tiler','tiles',
  'tills','tilly','tilth','tilts','timbo','timed','timer','times','timid','timon','timps','tinas','tinct','tinds','tinea',
  'tined','tines','tinge','tings','tinks','tinny','tinto','tints','tinty','tipis','tippy','tipsy','tipup','tired','tires',
  'tirls','tiros','tirrs','tirth','titan','titar','titas','titch','titer','tithe','tithi','titin','titir','titis','title',
  'titre','titty','titup','tiyin','tiyns','tizes','tizzy','toads','toady','toast','toaze','tocks','tocky','tocos','today',
  'todde','toddy','todea','todos','toeas','toffs','toffy','tofts','tofus','togae','togas','toged','toges','togue','tohos',
  'toidy','toile','toils','toing','toise','toits','toity','tokay','toked','token','toker','tokes','tokos','tolan','tolar',
  'tolas','toled','toles','tolls','tolly','tolts','tolus','tolyl','toman','tombo','tombs','tomen','tomes','tomia','tomin',
  'tomme','tommy','tomos','tomoz','tonal','tondi','tondo','toned','toner','tones','toney','tonga','tongs','tonic','tonka',
  'tonks','tonne','tonus','tools','tooms','toons','tooth','toots','topaz','toped','topee','topek','toper','topes','tophe',
  'tophi','tophs','topic','topis','topoi','topos','toppy','toque','torah','toran','toras','torch','torcs','tores','toric',
  'torii','toros','torot','torrs','torse','torsi','torsk','torso','torta','torte','torts','torus','tosas','tosed','toses',
  'toshy','tossy','tosyl','total','toted','totem','toter','totes','totty','touch','tough','touks','touns','tours','touse',
  'tousy','touts','touze','touzy','towai','towed','towel','tower','towie','towno','towns','towny','towse','towsy','towts',
  'towze','towzy','toxic','toxin','toyed','toyer','toyon','toyos','tozed','tozes','tozie','trabs','trace','track','tract',
  'trade','trads','trady','traga','tragi','trags','tragu','traik','trail','train','trait','tramp','trams','trank','tranq',
  'trans','trant','trape','trapo','traps','trapt','trash','trass','trats','tratt','trave','trawl','trayf','trays','tread',
  'treat','treck','treed','treen','trees','trefa','treif','treks','trema','trems','trend','tress','trest','trets','trews',
  'treyf','treys','triac','triad','trial','tribe','trice','trick','tride','tried','trier','tries','trifa','triff','trigo',
  'trigs','trike','trild','trill','trims','trine','trins','triol','trior','trios','tripe','trips','tripy','trist','trite',
  'troad','troak','troat','trock','trode','trods','trogs','trois','troke','troll','tromp','trona','tronc','trone','tronk',
  'trons','troop','trooz','trope','tropo','troth','trots','trout','trove','trows','troys','truce','truck','trued','truer',
  'trues','trugo','trugs','trull','truly','trump','trunk','truss','trust','truth','tryer','tryke','tryma','tryps','tryst',
  'tsade','tsadi','tsars','tsked','tsuba','tsubo','tuans','tuart','tuath','tubae','tubal','tubar','tubas','tubby','tubed',
  'tuber','tubes','tucks','tufas','tuffe','tuffs','tufts','tufty','tugra','tuile','tuina','tuism','tuktu','tules','tulip',
  'tulle','tulpa','tulps','tulsi','tumid','tummy','tumor','tumps','tumpy','tunas','tunds','tuned','tuner','tunes','tungs',
  'tunic','tunny','tupek','tupik','tuple','tuque','turbo','turds','turfs','turfy','turks','turme','turms','turns','turnt',
  'turon','turps','turrs','tushy','tusks','tusky','tutee','tutes','tutor','tutti','tutty','tutus','tuxes','tuyer','twaes',
  'twain','twals','twang','twank','twats','tways','tweak','tweed','tweel','tween','tweep','tweer','tweet','twerk','twerp',
  'twice','twier','twigs','twill','twilt','twine','twink','twins','twiny','twire','twirk','twirl','twirp','twist','twite',
  'twits','twixt','twocs','twoer','twonk','twyer','tyees','tyers','tying','tyiyn','tykes','tyler','tymps','tynde','tyned',
  'tynes','typal','typed','types','typey','typic','typos','typps','typto','tyran','tyred','tyres','tyros','tythe','tzars',
  'ubacs','ubity','udals','udder','udons','udyog','ugali','ugged','uhlan','uhuru','ukase','ulama','ulans','ulcer','ulema',
  'ulmin','ulmos','ulnad','ulnae','ulnar','ulnas','ulpan','ultra','ulvas','ulyie','ulzie','umami','umbel','umber','umble',
  'umbos','umbra','umbre','umiac','umiak','umiaq','ummah','ummas','ummed','umped','umphs','umpie','umpty','umrah','umras',
  'unagi','unais','unapt','unarm','unary','unaus','unbag','unban','unbar','unbed','unbid','unbox','uncap','unces','uncia',
  'uncle','uncos','uncoy','uncus','uncut','undam','undee','under','undid','undos','undue','undug','uneth','unfed','unfit',
  'unfix','ungag','unget','ungod','ungot','ungum','unhat','unhip','unica','unify','union','unios','unite','units','unity',
  'unjam','unked','unket','unkey','unkid','unkut','unlap','unlaw','unlay','unled','unleg','unlet','unlid','unlit','unmad',
  'unman','unmet','unmew','unmix','unode','unold','unown','unpay','unpeg','unpen','unpin','unply','unpot','unput','unred',
  'unrid','unrig','unrip','unsaw','unsay','unsee','unset','unsew','unsex','unsod','unsub','untag','untax','untie','until',
  'untin','unwed','unwet','unwit','unwon','unzip','upbow','upbye','updos','updry','upend','upful','upjet','uplay','upled',
  'uplit','upped','upper','upran','uprun','upsee','upset','upsey','uptak','upter','uptie','uraei','urali','uraos','urare',
  'urari','urase','urate','urban','urbex','urbia','urdee','ureal','ureas','uredo','ureic','ureid','urena','urent','urged',
  'urger','urges','urial','urine','urite','urman','urnal','urned','urped','ursae','ursid','urson','urubu','urupa','urvas',
  'usage','usens','users','useta','usher','using','usnea','usnic','usque','ustad','uster','usual','usure','usurp','usury',
  'uteri','utero','utile','utter','uveal','uveas','uvula','vacas','vacay','vacua','vacui','vacuo','vadas','vaded','vades',
  'vadge','vagal','vague','vagus','vaids','vails','vaire','vairs','vairy','vajra','vakas','vakil','vales','valet','valid',
  'valis','valli','valor','valse','value','valve','vamps','vampy','vanda','vaned','vanes','vanga','vangs','vants','vaped',
  'vaper','vapes','vapid','vapor','varan','varas','varda','vardo','vardy','varec','vares','varia','varix','varna','varus',
  'varve','vasal','vases','vasts','vasty','vatas','vatha','vatic','vatje','vatos','vatus','vauch','vault','vaunt','vaute',
  'vauts','vawte','vaxes','veale','veals','vealy','veena','veeps','veers','veery','vegan','vegas','veges','veggo','vegie',
  'vegos','vehme','veils','veily','veins','veiny','velar','velds','veldt','veles','vells','velum','venae','venal','venas',
  'vends','vendu','veney','venge','venin','venom','venti','vents','venue','venus','verba','verbs','verde','verge','verra',
  'verre','verry','versa','verse','verso','verst','verte','verts','vertu','verve','vespa','vesta','vests','vetch','veuve',
  'veves','vexed','vexer','vexes','vexil','vezir','vials','viand','vibed','vibes','vibex','vibey','vicar','viced','vices',
  'vichy','vicus','video','viers','vieux','views','viewy','vifda','viffs','vigas','vigia','vigil','vigor','vilde','viler',
  'villa','ville','villi','vills','vimen','vinal','vinas','vinca','vined','viner','vines','vinew','vinho','vinic','vinny',
  'vinos','vints','vinyl','viola','viold','viols','viper','viral','vired','vireo','vires','virga','virge','virgo','virid',
  'virls','virtu','virus','visas','vised','vises','visie','visit','visna','visne','vison','visor','vista','visto','vitae',
  'vital','vitas','vitex','vitro','vitta','vivas','vivat','vivda','viver','vives','vivid','vivos','vivre','vixen','vizir',
  'vizor','vlast','vleis','vlies','vlogs','voars','vobla','vocab','vocal','voces','voddy','vodka','vodou','vodun','voema',
  'vogie','vogue','voice','voici','voids','voila','voile','voips','volae','volar','voled','voles','volet','volke','volks',
  'volta','volte','volti','volts','volva','volve','vomer','vomit','voted','voter','votes','vouch','vouge','voulu','vowed',
  'vowel','vower','voxel','voxes','vozhd','vraic','vrils','vroom','vrous','vrouw','vrows','vuggs','vuggy','vughs','vughy',
  'vulgo','vulns','vulva','vutty','vygie','vying','waacs','wacke','wacko','wacks','wacky','wadas','wadds','waddy','waded',
  'wader','wades','wadge','wadis','wadts','wafer','waffs','wafts','waged','wager','wages','wagga','wagon','wagyu','wahay',
  'wahey','wahoo','waide','waifs','waift','wails','wains','wairs','waist','waite','waits','waive','wakas','waked','waken',
  'waker','wakes','wakfs','waldo','walds','waled','waler','wales','walie','walis','walks','walla','walls','wally','walty',
  'waltz','wamed','wames','wamus','wands','waned','wanes','waney','wangs','wanks','wanky','wanle','wanly','wanna','wanta',
  'wants','wanty','wanze','waqfs','warbs','warby','wards','wared','wares','warez','warks','warms','warns','warps','warre',
  'warst','warts','warty','wases','washi','washy','wasms','wasps','waspy','waste','wasts','watap','watch','water','watts',
  'wauff','waugh','wauks','waulk','wauls','waurs','waved','waver','waves','wavey','wawas','wawes','wawls','waxed','waxen',
  'waxer','waxes','wayed','wazir','wazoo','weald','weals','weamb','weans','wears','weary','weave','webby','weber','wecht',
  'wedel','wedge','wedgy','weeds','weedy','weeis','weeke','weeks','weels','weems','weens','weeny','weeps','weepy','weest',
  'weete','weets','wefte','wefts','weids','weigh','weils','weird','weirs','weise','weize','wekas','welch','welds','welke',
  'welks','welkt','wells','welly','welsh','welts','wembs','wench','wends','wenge','wenny','wents','werfs','weros','wersh',
  'wests','wetas','wetly','wexed','wexes','whack','whale','whamo','whams','whang','whaps','whare','wharf','whata','whats',
  'whaup','whaur','wheal','whear','wheat','wheek','wheel','wheen','wheep','wheft','whelk','whelm','whelp','whens','where',
  'whets','whews','wheys','which','whids','whies','whiff','whift','whigs','while','whilk','whims','whine','whins','whiny',
  'whios','whips','whipt','whirl','whirr','whirs','whish','whisk','whiss','whist','white','whits','whity','whizz','whole',
  'whomp','whoof','whoop','whoot','whops','whore','whorl','whort','whose','whoso','whows','whump','whups','whyda','wicca',
  'wicks','wicky','widdy','widen','wider','wides','widow','width','wield','wiels','wifed','wifes','wifey','wifie','wifts',
  'wifty','wigan','wigga','wiggy','wight','wikis','wilco','wilds','wiled','wiles','wilga','wilis','wilja','wills','willy',
  'wilts','wimps','wimpy','wince','winch','winds','windy','wined','wines','winey','winge','wings','wingy','winks','winky',
  'winna','winns','winos','winze','wiped','wiper','wipes','wired','wirer','wires','wirra','wirri','wised','wiser','wises',
  'wisha','wisht','wisps','wispy','wists','witan','witch','wited','wites','withe','withs','withy','witty','wived','wiver',
  'wives','wizen','wizes','wizzo','woads','woady','woald','wocks','wodge','wodgy','woful','wojus','woken','woker','wokka',
  'wolds','wolfs','wolly','wolve','woman','womas','wombs','womby','women','womyn','wonga','wongi','wonks','wonky','wonts',
  'woods','woody','wooed','wooer','woofs','woofy','woold','wools','wooly','woons','woops','woopy','woose','woosh','wootz',
  'woozy','words','wordy','works','worky','world','worms','wormy','worry','worse','worst','worth','worts','would','wound',
  'woven','wowed','wowee','wowse','woxen','wrack','wrang','wraps','wrapt','wrast','wrate','wrath','wrawl','wreak','wreck',
  'wrens','wrest','wrick','wried','wrier','wries','wring','wrist','write','writs','wroke','wrong','wroot','wrote','wroth',
  'wrung','wryer','wryly','wuddy','wudus','wuffs','wulls','wunga','wurst','wuses','wushu','wussy','wuxia','wyled','wyles',
  'wynds','wynns','wyted','wytes','wythe','xebec','xenia','xenic','xenon','xeric','xerox','xerus','xoana','xolos','xrays',
  'xviii','xylan','xylem','xylic','xylol','xylyl','xysti','xysts','yaars','yaass','yabas','yabba','yabby','yacca','yacht',
  'yacka','yacks','yadda','yaffs','yager','yages','yagis','yagna','yahoo','yaird','yajna','yakka','yakow','yales','yamen',
  'yampa','yampy','yamun','yandy','yangs','yanks','yapok','yapon','yapps','yappy','yarak','yarco','yards','yarer','yarfa',
  'yarks','yarns','yarra','yarrs','yarta','yarto','yates','yatra','yauds','yauld','yaups','yawed','yawey','yawls','yawns',
  'yawny','yawps','yayas','ybore','yclad','ycled','ycond','ydrad','ydred','yeads','yeahs','yealm','yeans','yeard','yearn',
  'years','yeast','yecch','yechs','yechy','yedes','yeeds','yeeek','yeesh','yeggs','yelks','yells','yelms','yelps','yelts',
  'yenta','yente','yerba','yerds','yerks','yeses','yesks','yests','yesty','yetis','yetts','yeuch','yeuks','yeuky','yeven',
  'yeves','yewen','yexed','yexes','yfere','yield','yiked','yikes','yills','yince','yipes','yippy','yirds','yirks','yirrs',
  'yirth','yites','yitie','ylems','ylide','ylids','ylike','ylkes','ymolt','ympes','yobbo','yobby','yocks','yodel','yodhs',
  'yodle','yogas','yogee','yoghs','yogic','yogin','yogis','yohah','yohay','yoick','yojan','yokan','yoked','yokeg','yokel',
  'yoker','yokes','yokul','yolks','yolky','yolps','yomim','yomps','yonic','yonis','yonks','yonny','yoofs','yoops','yopos',
  'yoppo','yores','yorga','yorks','yorps','youks','young','yourn','yours','yourt','youse','youth','yowed','yowes','yowie',
  'yowls','yowsa','yowza','yoyos','yrapt','yrent','yrivd','yrneh','ysame','ytost','yuans','yucas','yucca','yucch','yucko',
  'yucks','yucky','yufts','yugas','yuked','yukes','yukky','yukos','yulan','yules','yummo','yummy','yumps','yupon','yuppy',
  'yurta','yurts','yuzus','zabra','zacks','zaida','zaide','zaidy','zaire','zakat','zamac','zamak','zaman','zambo','zamia',
  'zamis','zanja','zante','zanza','zanze','zappy','zarda','zarfs','zaris','zatis','zawns','zaxes','zayde','zayin','zazen',
  'zeals','zebec','zebra','zebub','zebus','zedas','zeera','zeins','zendo','zerda','zerks','zeros','zests','zesty','zetas',
  'zexes','zezes','zhomo','zhush','zhuzh','zibet','ziffs','zigan','zikrs','zilas','zilch','zilla','zills','zimbi','zimbs',
  'zinco','zincs','zincy','zineb','zines','zings','zingy','zinke','zinky','zinos','zippo','zippy','ziram','zitis','zitty',
  'zizel','zizit','zlote','zloty','zoaea','zobos','zobus','zocco','zoeae','zoeal','zoeas','zoism','zoist','zokor','zolle',
  'zombi','zonae','zonal','zonda','zoned','zoner','zones','zonks','zooea','zooey','zooid','zooks','zooms','zoomy','zoons',
  'zooty','zoppa','zoppo','zoril','zoris','zorro','zorse','zouks','zowee','zowie','zulus','zupan','zupas','zuppa','zurfs',
  'zuzim','zygal','zygon','zymes','zymic',
];


// ── Wordle helpers ────────────────────────────────────────────────
function wdMulberry32(seed) {
  return () => {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

const WD_TOP10 = new Set('ETAOINSRHL'.split(''));
const WD_TOP15 = new Set('ETAOINSHRDLCUMW'.split(''));
const WD_RARE = new Set('JKQVWXYZ'.split(''));
const WD_VOWELS = new Set('AEIOUY'.split(''));

// Classify a word into a difficulty tier using letter-rarity rules (no external
// frequency data is available, so letter composition stands in for "commonness")
function classifyWordleWord(word) {
  const letters = word.toUpperCase().split('');
  const unique = new Set(letters);
  const hasDouble = letters.length !== unique.size;
  const rareCount = [...unique].filter(c => WD_RARE.has(c)).length;
  const outsideTop15 = [...unique].filter(c => !WD_TOP15.has(c)).length;
  const vowelCount = letters.filter(c => WD_VOWELS.has(c)).length;
  const allTop10 = [...unique].every(c => WD_TOP10.has(c));
  if (allTop10 && !hasDouble) return 'easy';
  if (rareCount >= 2 || (rareCount >= 1 && hasDouble) || (unique.has('Y') && rareCount >= 1) || vowelCount <= 1) return 'expert';
  if (rareCount >= 1 || hasDouble) return 'hard';
  if (outsideTop15 <= 1) return 'normal';
  return 'hard';
}

const WORDLE_TIERS = { easy: [], normal: [], hard: [], expert: [] };
for (const w of WORDLE_WORDS) { WORDLE_TIERS[classifyWordleWord(w)].push(w); }
log('info', 'wordle-bank-loaded', {
  total: WORDLE_WORDS.length, easy: WORDLE_TIERS.easy.length, normal: WORDLE_TIERS.normal.length,
  hard: WORDLE_TIERS.hard.length, expert: WORDLE_TIERS.expert.length,
});

const WORDLE_GLOBAL_RECENT = [];
function selectWordleWord(difficulty, roomHistory, seenWords) {
  const pool = WORDLE_TIERS[difficulty] && WORDLE_TIERS[difficulty].length > 0 ? WORDLE_TIERS[difficulty] : WORDLE_WORDS;
  let filtered = pool.filter(w => !roomHistory.has(w) && !WORDLE_GLOBAL_RECENT.includes(w) && !(seenWords && seenWords.has(w)));
  if (filtered.length < 10) filtered = pool.filter(w => !roomHistory.has(w));
  if (filtered.length === 0) filtered = pool;
  const word = filtered[Math.floor(Math.random() * filtered.length)];
  roomHistory.add(word);
  WORDLE_GLOBAL_RECENT.unshift(word);
  if (WORDLE_GLOBAL_RECENT.length > 500) WORDLE_GLOBAL_RECENT.length = 500;
  return word;
}

function dailyWordleWord(dateStr) {
  const pool = WORDLE_TIERS.normal.length > 0 ? WORDLE_TIERS.normal : WORDLE_WORDS;
  let seed = 0;
  for (const ch of dateStr) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const rng = wdMulberry32(seed);
  return pool[Math.floor(rng() * pool.length)];
}

// Correct Wordle feedback algorithm — two-pass to handle duplicate letters
function wdFeedback(answer, guess) {
  const a = answer.split(''), g = guess.split('');
  const res = new Array(5).fill(null);
  const remaining = {};
  for (let i = 0; i < 5; i++) {
    if (g[i] === a[i]) res[i] = { letter: g[i], state: 'correct' };
    else remaining[a[i]] = (remaining[a[i]] || 0) + 1;
  }
  for (let i = 0; i < 5; i++) {
    if (res[i]) continue;
    if (remaining[g[i]] > 0) { res[i] = { letter: g[i], state: 'present' }; remaining[g[i]]--; }
    else res[i] = { letter: g[i], state: 'absent' };
  }
  return res;
}

function wdCheckHardMode(prevFeedbacks, guess) {
  const mustPos = {};
  const mustHave = new Set();
  for (const fb of prevFeedbacks) {
    fb.forEach((f, i) => { if (f.state === 'correct') mustPos[i] = f.letter; else if (f.state === 'present') mustHave.add(f.letter); });
  }
  for (const posStr in mustPos) {
    const i = +posStr;
    if (guess[i] !== mustPos[i]) return `Must use ${mustPos[i].toUpperCase()} in position ${i + 1}`;
  }
  for (const letter of mustHave) {
    if (!guess.includes(letter)) return `Must use ${letter.toUpperCase()} somewhere`;
  }
  return null;
}

function wdClosenessScore(fb) {
  if (!fb) return 0;
  return fb.filter(f => f.state === 'correct').length * 2 + fb.filter(f => f.state === 'present').length;
}

function wdBeginRound(room) {
  const g = room.wordle;
  const word = g.isDaily ? dailyWordleWord(new Date().toISOString().slice(0, 10)) : selectWordleWord(g.difficulty, g.usedWords, g.seenWords);
  g.word = word;
  g.roundActive = true;
  g.startedAt = Date.now();
  for (const [pid] of room.players) {
    g.players[pid] = { guesses: [], feedbacks: [], solved: false, solveTime: null, guessCount: 0 };
  }
  broadcastRoom(room.id, {
    type: 'wd-go', mode: g.mode, round: g.round, totalRounds: g.totalRounds,
    difficulty: g.difficulty, hardMode: g.hardMode, isDaily: g.isDaily, wordLength: 5,
  });
  broadcastLobby();
}

function wdResolveSoloRound(room, id, won) {
  const g = room.wordle;
  g.roundActive = false;
  const ps = g.players[id];
  const p = room.players.get(id);
  if (p) send(p.ws, {
    type: 'wd-round-over', mode: 'solo', won, word: g.word, guessCount: ps.guessCount,
    feedbacks: ps.feedbacks, isDaily: g.isDaily,
  });
}

function wdMaybeEndRound(room) {
  const g = room.wordle;
  // Unlimited guesses: the round ends the moment either player solves it
  if (Object.values(g.players).some(p => p.solved)) wdResolveRaceRound(room);
}

function wdResolveRaceRound(room) {
  const g = room.wordle;
  if (!g.roundActive) return;
  g.roundActive = false;
  const ids = Object.keys(g.players);
  const [aId, bId] = ids;
  const a = g.players[aId], b = g.players[bId];
  const aTime = a.solveTime ?? (Date.now() - g.startedAt);
  const bTime = b.solveTime ?? (Date.now() - g.startedAt);
  let winnerId;
  if (a.solved && b.solved) {
    if (a.guessCount !== b.guessCount) winnerId = a.guessCount < b.guessCount ? aId : bId;
    else if (aTime !== bTime) winnerId = aTime < bTime ? aId : bId;
    else winnerId = null;
  } else if (a.solved !== b.solved) {
    winnerId = a.solved ? aId : bId;
  } else {
    const aScore = wdClosenessScore(a.feedbacks[a.feedbacks.length - 1]);
    const bScore = wdClosenessScore(b.feedbacks[b.feedbacks.length - 1]);
    winnerId = aScore === bScore ? null : (aScore > bScore ? aId : bId);
  }
  if (winnerId) g.roundWins[winnerId] = (g.roundWins[winnerId] || 0) + 1;
  g.round++;
  broadcastRoom(room.id, {
    type: 'wd-round-over', mode: 'race', winnerId, word: g.word, round: g.round, totalRounds: g.totalRounds,
    roundWins: g.roundWins,
    stats: { [aId]: { guesses: a.guessCount, solved: a.solved, time: aTime }, [bId]: { guesses: b.guessCount, solved: b.solved, time: bTime } },
  });
  const majority = Math.ceil(g.totalRounds / 2);
  if (g.round >= g.totalRounds || Object.values(g.roundWins).some(w => w >= majority)) { wdEndMatch(room); return; }
  g.roundTimer = setTimeout(() => { const r = rooms.get(room.id); if (r?.wordle?.active) wdBeginRound(r); }, 5000);
}

function wdEndMatch(room) {
  const g = room.wordle;
  g.active = false;
  room.status = 'waiting';
  let matchWinnerId = null, best = -1;
  for (const [pid, w] of Object.entries(g.roundWins)) { if (w > best) { best = w; matchWinnerId = pid; } }
  const tie = Object.values(g.roundWins).filter(w => w === best).length > 1;
  broadcastRoom(room.id, { type: 'wd-game-over', matchWinnerId: tie ? null : matchWinnerId, roundWins: g.roundWins });
  broadcastLobby();
  log('info', 'wd-game-over', { roomId: room.id, matchWinnerId: tie ? null : matchWinnerId, roundWins: g.roundWins });
}
// ── End Wordle helpers ────────────────────────────────────────────

// ── Chess Stratego helpers ──────────────────────────────────────
// room.cs is the only source of truth. Clients only ever receive csView(cs, seat), which strips
// enemy identities and all move-legality info. Seat index === color (0 = white, 1 = black).
const CS_COUNTS = Object.freeze({ K: 1, Q: 1, R: 2, B: 2, N: 2, P: 8 });
const CS_CLOCKS = Object.freeze({ untimed: null, '5+0': { base: 300000, inc: 0 }, '10+0': { base: 600000, inc: 0 }, '15+10': { base: 900000, inc: 10000 } });
const CS_SETUP_MS = 60000;
const CS_PICK_MS = 20000;
const CS_RECONNECT_MS = 60000;
const CS_PROMOS = ['Q', 'R', 'B', 'N'];
const CS_KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const CS_ROOK_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const CS_BISHOP_DIRS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const CS_KING_DIRS = CS_ROOK_DIRS.concat(CS_BISHOP_DIRS);

const csIsType = t => typeof t === 'string' && /^[KQRBNP]$/.test(t);
const csHome = (c, sq) => (c === 0 ? sq < 16 : sq >= 48);
const csNewStats = () => ({ moves: 0, bluffs: 0, caught: 0, calls: 0, correctCalls: 0, falseCalls: 0 });

function csShuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// Remorse Mode: every tunable rule lives here. The lobby only overrides the keys csSanitizeRemorse whitelists.
const remorseConfig = Object.freeze({
  enabled: false,
  visibility: 'public',                 // 'public' | 'owner-only'
  absolveTurns: 3,                      // owner turns a devastated piece has to be absolved
  promotionKeepsReaction: true,
  guiltEffect: 'pacifist',              // 'pacifist' | 'custom' (custom = hook, currently no restriction)
  dieSides: 6,
  reactionTable: Object.freeze(['devastated', 'guilt', 'guilt', 'unaffected', 'unaffected', 'psycho']), // index = roll - 1
  psychoExtraMove: true,                // a psychopath that captures moves again with the same piece (never chains)
  bloodlustAtCaptures: 3,               // psycho total captures before Bloodlust
  absolveRadius: 1,                     // bishop must end its move within this many squares (8 directions)
  options: Object.freeze({ visibility: ['public', 'owner-only'], absolveTurns: [2, 3, 4], guiltEffect: ['pacifist', 'custom'] }),
});
const CS_STANDARD_BACK = Object.freeze(['R', 'N', 'B', 'Q', 'K', 'B', 'N', 'R']);

function csSanitizeRemorse(m) {
  const d = remorseConfig, o = m && typeof m === 'object' ? m : {};
  return {
    enabled: !!o.enabled,
    visibility: d.options.visibility.includes(o.visibility) ? o.visibility : d.visibility,
    absolveTurns: d.options.absolveTurns.includes(Number(o.absolveTurns)) ? Number(o.absolveTurns) : d.absolveTurns,
    promotionKeepsReaction: o.promotionKeepsReaction === undefined ? d.promotionKeepsReaction : !!o.promotionKeepsReaction,
    guiltEffect: d.options.guiltEffect.includes(o.guiltEffect) ? o.guiltEffect : d.guiltEffect,
  };
}

function csDefaultConfig() {
  return { hidden: true, clock: 'untimed', callWindowSec: 15, enPassant: true, revealPromotions: false, startColor: 'random', drawMoves: 0, remorse: csSanitizeRemorse(null) };
}

function csSanitizeConfig(m) {
  const d = csDefaultConfig();
  if (!m || typeof m !== 'object') return d;
  return {
    hidden: m.hidden === undefined ? d.hidden : !!m.hidden,
    remorse: csSanitizeRemorse(m.remorse),
    clock: Object.prototype.hasOwnProperty.call(CS_CLOCKS, m.clock) ? m.clock : d.clock,
    callWindowSec: [10, 15, 20, 30].includes(Number(m.callWindowSec)) ? Number(m.callWindowSec) : d.callWindowSec,
    enPassant: m.enPassant === undefined ? d.enPassant : !!m.enPassant,
    revealPromotions: !!m.revealPromotions,
    startColor: ['random', 'white', 'black'].includes(m.startColor) ? m.startColor : d.startColor,
    drawMoves: [0, 25, 50, 75].includes(Number(m.drawMoves)) ? Number(m.drawMoves) : d.drawMoves,
  };
}

// Orthodox destinations for the piece on `from` (no check rules exist in this variant).
// `ep` = { sq, victim, c } en-passant target or null. `capAll` lets the piece capture its own side (Bloodlust).
function csPieceTargets(board, from, ep, capAll) {
  const p = board[from];
  if (!p) return [];
  const out = [];
  const f0 = from & 7, r0 = from >> 3;
  const on = (f, r) => f >= 0 && f < 8 && r >= 0 && r < 8;
  if (p.t === 'P') {
    const d = p.c === 0 ? 1 : -1, r1 = r0 + d;
    if (on(f0, r1) && !board[r1 * 8 + f0]) {
      out.push(r1 * 8 + f0);
      const r2 = r0 + 2 * d;
      if (!p.moved && on(f0, r2) && !board[r2 * 8 + f0]) out.push(r2 * 8 + f0);
    }
    for (const df of [-1, 1]) {
      const f = f0 + df;
      if (!on(f, r1)) continue;
      const s = r1 * 8 + f;
      if (board[s] && (capAll || board[s].c !== p.c)) out.push(s);
      else if (!board[s] && ep && ep.sq === s && ep.c !== p.c) out.push(s);
    }
  } else if (p.t === 'N' || p.t === 'K') {
    for (const [df, dr] of p.t === 'N' ? CS_KNIGHT : CS_KING_DIRS) {
      const f = f0 + df, r = r0 + dr;
      if (on(f, r) && (!board[r * 8 + f] || capAll || board[r * 8 + f].c !== p.c)) out.push(r * 8 + f);
    }
  } else {
    const dirs = p.t === 'R' ? CS_ROOK_DIRS : p.t === 'B' ? CS_BISHOP_DIRS : CS_KING_DIRS;
    for (const [df, dr] of dirs) {
      let f = f0 + df, r = r0 + dr;
      while (on(f, r)) {
        const s = r * 8 + f;
        if (board[s]) { if (capAll || board[s].c !== p.c) out.push(s); break; }
        out.push(s);
        f += df; r += dr;
      }
    }
  }
  return out;
}

function csIsCapture(board, from, to, ep) {
  if (board[to]) return true;
  const p = board[from];
  return !!(p && p.t === 'P' && ep && to === ep.sq && ep.c !== p.c && (to & 7) !== (from & 7));
}

// ── Remorse helpers: reaction state lives on the piece objects, so board snapshots roll it back too ──
const csFreshRx = () => ({ reaction: null, captureCount: 0, bloodlust: false, absolveTurnsLeft: 0, forgiven: false, rollTurn: -1 });
const csDevastated = p => p.reaction === 'devastated' && !p.forgiven;
const csBloodlusted = p => p.reaction === 'psycho' && p.bloodlust;
function csCanCapture(cs, p) {
  if (!cs.remorse) return true;
  if (csDevastated(p)) return false;
  return !(p.reaction === 'guilt' && cs.rc.guiltEffect === 'pacifist');
}

// Destinations the piece may legally use: orthodox geometry narrowed by its reaction.
function csLegalTargets(cs, from, ep) {
  const p = cs.board[from];
  if (!p) return [];
  if (!cs.remorse) return csPieceTargets(cs.board, from, ep);
  if (csDevastated(p)) return [];
  const lust = csBloodlusted(p);
  let t = csPieceTargets(cs.board, from, ep, lust);
  if (lust) t = t.filter(s => csIsCapture(cs.board, from, s, ep));
  else if (!csCanCapture(cs, p)) t = t.filter(s => !csIsCapture(cs.board, from, s, ep));
  return t;
}

function csCastleLegalRx(cs, k, s) {
  if (!csCastleLegal(cs.board, k, s)) return false;
  return !cs.remorse || [cs.board[k], cs.board[s]].every(p => !csDevastated(p) && !p.bloodlust);
}

function csHasMove(cs, seat) {
  const ep = cs.config.enPassant ? cs.ep : null;
  for (let sq = 0; sq < 64; sq++) {
    const x = cs.board[sq];
    if (!x || x.c !== seat) continue;
    if (csLegalTargets(cs, sq, ep).length) return true;
    if (x.t === 'K') for (let s = 0; s < 64; s++) if (cs.board[s]?.c === seat && cs.board[s].t === 'R' && csCastleLegalRx(cs, sq, s)) return true;
  }
  return false;
}

// Castling geometry (any distance): rook slides next to the king, king hops over it.
function csCastleGeom(board, k, s) {
  const kp = board[k], rp = board[s];
  if (!kp || !rp || kp.c !== rp.c || k === s || (k >> 3) !== (s >> 3)) return null;
  const dir = (s & 7) > (k & 7) ? 1 : -1;
  const kingFile = (k & 7) + 2 * dir;
  if (kingFile < 0 || kingFile > 7) return null;
  const rookTo = k + dir, kingTo = k + 2 * dir;
  if ((board[rookTo] && rookTo !== s) || (board[kingTo] && kingTo !== s)) return null;
  return { rookTo, kingTo };
}

function csCastleLegal(board, k, s) {
  if (!csCastleGeom(board, k, s)) return false;
  const kp = board[k], rp = board[s];
  if (kp.t !== 'K' || rp.t !== 'R' || kp.moved || rp.moved) return false;
  for (let x = Math.min(k, s) + 1; x < Math.max(k, s); x++) if (board[x]) return false;
  return true;
}

function csSeatOf(cs, pid) { return cs.seats[0].id === pid ? 0 : cs.seats[1].id === pid ? 1 : -1; }
function csSendSeat(room, seat, msg) {
  const p = room.players.get(room.cs.seats[seat].id);
  if (!p) return;
  send(p.ws, msg);
  if (msg.view && room.csLens?.has(room.cs.seats[seat].uid)) csSendLens(room, seat, p.ws);
}
function csAlive(room, cs) { return rooms.get(room.id) === room && room.cs === cs; }
function csErr(ws, msg) { send(ws, { type: 'cs-error', msg }); }
function csEmit(room, type, extra) {
  for (let s = 0; s < 2; s++) {
    csSendSeat(room, s, { type, ...(typeof extra === 'function' ? extra(s) : extra), view: csView(room.cs, s) });
  }
}

// ── Clock ──
function csCharge(cs) {
  if (!cs.clocks || cs.running === null || cs.paused) return;
  const now = Date.now();
  cs.clocks[cs.running] -= now - cs.clockAt;
  cs.clockAt = now;
}
function csRun(cs, seat) { csCharge(cs); cs.running = seat; cs.clockAt = Date.now(); }
function csClocksNow(cs) {
  if (!cs.clocks) return null;
  const c = cs.clocks.slice();
  if (cs.running !== null && !cs.paused && cs.phase === 'play') c[cs.running] -= Date.now() - cs.clockAt;
  return c.map(v => Math.max(0, Math.round(v)));
}
function csFlagged(room) {
  const cs = room.cs;
  csCharge(cs);
  if (cs.clocks && cs.running !== null && cs.clocks[cs.running] <= 0) { csGameOver(room, 1 - cs.running, 'timeout'); return true; }
  return false;
}

// ── Timers ──
function csClearTimers(cs) {
  for (const k of Object.keys(cs.timers)) { clearTimeout(cs.timers[k]); cs.timers[k] = null; }
}
function csArm(room) {
  const cs = room.cs;
  csClearTimers(cs);
  if (!cs.active || cs.paused) return;
  const now = Date.now();
  const guard = fn => () => { if (csAlive(room, cs) && cs.active && !cs.paused) fn(); };
  if (cs.phase === 'setup') {
    cs.timers.setup = setTimeout(guard(() => csBeginPlay(room)), Math.max(0, cs.setupDeadline - now));
    return;
  }
  if (cs.pending) cs.timers.call = setTimeout(guard(() => csCallExpired(room)), Math.max(0, cs.pending.deadline - now));
  if (cs.blindPick) cs.timers.pick = setTimeout(guard(() => csPickTimeout(room)), Math.max(0, cs.blindPick.deadline - now));
  if (cs.clocks && cs.running !== null) {
    cs.timers.flag = setTimeout(guard(() => { if (!csFlagged(room)) csArm(room); }), Math.max(0, cs.clocks[cs.running] - (now - cs.clockAt)) + 50);
  }
}
function csPause(cs) {
  if (cs.paused) return;
  csCharge(cs);
  cs.paused = Date.now();
  csClearTimers(cs);
}
function csResume(room) {
  const cs = room.cs;
  if (!cs.paused) return;
  const delta = Date.now() - cs.paused;
  cs.paused = 0;
  cs.setupDeadline += delta;
  if (cs.pending) cs.pending.deadline += delta;
  if (cs.blindPick) cs.blindPick.deadline += delta;
  cs.clockAt = Date.now();
  csArm(room);
}

// ── Per-player view (never contains hidden enemy identities or legality flags) ──
function csPickable(cs, picker) {
  const victim = 1 - picker, all = [], hidden = [];
  cs.board.forEach((x, sq) => {
    if (x && x.c === victim) { all.push(sq); if (!cs.revealed.has(x.id)) hidden.push(sq); }
  });
  return hidden.length ? hidden : all;
}

function csLogView(cs, seat) {
  const over = cs.phase === 'over';
  return cs.log.map(e => {
    if (e.kind === 'rx') {
      const known = over || e.c === seat || cs.revealed.has(e.pid);
      const masked = cs.rc.visibility === 'owner-only' && e.c !== seat && !over && ['roll', 'devastated', 'bloodlust', 'countdown', 'absolved'].includes(e.ev);
      return { kind: 'rx', ev: e.ev, c: e.c, sq: e.sq, t: known ? e.t : null, roll: masked ? null : e.roll, reaction: masked ? null : e.reaction, left: masked ? null : e.left, masked, void: !!e.void };
    }
    if (e.kind !== 'move') return e;
    const known = over || e.c === seat || cs.revealed.has(e.pid);
    const o = { kind: 'move', n: e.n, c: e.c, from: e.from, to: e.to, t: known ? e.t : null, cap: e.cap, castle: e.castle, called: e.called };
    if (over || e.c === seat) o.bluff = e.bluff;
    if (e.promo && (known || cs.config.revealPromotions)) o.promo = e.promo;
    return o;
  });
}

function csView(cs, seat) {
  const over = cs.phase === 'over';
  const now = cs.paused || Date.now();
  const board = cs.board.map(x => {
    if (!x) return null;
    const own = x.c === seat, rv = cs.revealed.has(x.id);
    const o = { id: x.id, c: x.c, t: own || rv || over ? x.t : null, rv };
    if (own) o.mv = x.moved;
    if (cs.remorse && x.reaction && (own || over || cs.rc.visibility === 'public')) {
      o.rx = { r: x.reaction, cc: x.captureCount, bl: x.bloodlust, tl: x.absolveTurnsLeft, fg: x.forgiven };
    }
    return o;
  });
  const v = {
    phase: cs.phase, gameNo: cs.gameNo, color: seat, turn: cs.turn, config: cs.config,
    names: cs.seats.map(s => s.name), connected: cs.seats.map(s => s.connected),
    board, captured: cs.captured.map(l => l.map(x => x.t)),
    clocks: csClocksNow(cs), running: cs.phase === 'play' && !cs.paused ? cs.running : null,
    lastMove: cs.lastMove, moveNo: cs.moveNo, noCapture: cs.noCapture, drawOffer: cs.drawOffer, paused: !!cs.paused,
    pending: cs.pending ? { mover: cs.pending.mover, from: cs.pending.from, to: cs.pending.to, kingCapture: cs.pending.kingCapture, remainingMs: Math.max(0, cs.pending.deadline - now) } : null,
    blindPick: cs.blindPick ? { picker: cs.blindPick.picker, remainingMs: Math.max(0, cs.blindPick.deadline - now), tokens: cs.blindPick.picker === seat ? csPickable(cs, seat) : null } : null,
    log: csLogView(cs, seat),
    extra: cs.extra ? { seat: cs.extra.seat, id: cs.extra.pieceId } : null,
  };
  if (cs.phase === 'setup') v.setup = { placements: cs.placements[seat], ready: cs.ready.slice(), remainingMs: Math.max(0, cs.setupDeadline - now) };
  if (cs.phase === 'play' && cs.turn === seat && !cs.blindPick && !cs.pending?.kingCapture) {
    // Legal moves derived only from public occupancy + own pieces; en passant is offered only when
    // the double-stepping token is known to be a pawn, otherwise it is flagged as "maybe".
    const legal = {}, castles = [], epMaybe = [];
    const only = cs.extra ? cs.extra.pieceId : null; // psychopath extra move: only that piece may act
    cs.board.forEach((x, sq) => {
      if (!x || x.c !== seat || (only !== null && x.id !== only)) return;
      const t = csLegalTargets(cs, sq, null);
      if (t.length) legal[sq] = t;
      if (x.t === 'K' && only === null) cs.board.forEach((y, s) => { if (y && y.c === seat && y.t === 'R' && csCastleLegalRx(cs, sq, s)) castles.push({ from: sq, to: s }); });
    });
    const lm = cs.lastMove;
    if (cs.config.enPassant && lm && lm.c !== seat && !lm.castle && (lm.from & 7) === (lm.to & 7) && (lm.to >> 3) - (lm.from >> 3) === (lm.c === 0 ? 2 : -2)) {
      const mid = (lm.from + lm.to) / 2, tok = cs.board[lm.to];
      if (!cs.board[mid] && tok && tok.c !== seat) {
        const known = cs.revealed.has(tok.id);
        if (!known || tok.t === 'P') {
          for (const df of [-1, 1]) {
            const f = (lm.to & 7) + df;
            if (f < 0 || f > 7) continue;
            const s = (lm.to & ~7) + f, y = cs.board[s];
            if (!y || y.c !== seat || y.t !== 'P' || !csCanCapture(cs, y) || (only !== null && y.id !== only)) continue;
            if (known) (legal[s] = legal[s] || []).push(mid);
            else epMaybe.push({ from: s, to: mid });
          }
        }
      }
    }
    v.legal = legal; v.castles = castles; v.epMaybe = epMaybe;
  }
  return v;
}

// ── Lifecycle ──
function csStartSetup(room, rematch) {
  const prev = room.cs;
  if (prev) { csClearTimers(prev); if (prev.discTimer) clearTimeout(prev.discTimer); }
  let order;
  if (rematch && prev) {
    order = [prev.seats[1].id, prev.seats[0].id];
  } else {
    const [host, guest] = [...room.players.keys()];
    const sc = room.csConfig.startColor;
    const hostWhite = sc === 'white' ? true : sc === 'black' ? false : randomInt(2) === 0;
    order = hostWhite ? [host, guest] : [guest, host];
  }
  const config = { ...room.csConfig };
  const clk = CS_CLOCKS[config.clock];
  const cs = room.cs = {
    active: true, phase: 'setup', config, gameNo: (prev?.gameNo || 0) + 1,
    seats: order.map(pid => ({ id: pid, name: room.players.get(pid).name, uid: conns.get(pid)?.uid || null, connected: true })),
    board: new Array(64).fill(null), captured: [[], []], revealed: new Set(),
    placements: [new Array(64).fill(null), new Array(64).fill(null)], ready: [false, false],
    setupDeadline: Date.now() + CS_SETUP_MS,
    turn: 0, ep: null, pending: null, blindPick: null, lastMove: null, drawOffer: null, rematch: new Set(),
    clocks: clk ? [clk.base, clk.base] : null, inc: clk ? clk.inc : 0, running: null, clockAt: 0,
    paused: 0, timers: {}, discTimer: null,
    moveNo: 0, noCapture: 0, log: [], stats: [csNewStats(), csNewStats()], luckyGuess: false,
    startedAt: Date.now(), result: null,
    rc: { ...remorseConfig, ...(config.remorse || {}) }, remorse: !!config.remorse?.enabled, extra: null, turnSeq: 0,
    rxStats: [{ absolved: 0, selfCaptured: 0, extraMoves: 0 }, { absolved: 0, selfCaptured: 0, extraMoves: 0 }],
  };
  room.status = 'playing';
  broadcastLobby();
  log('info', 'cs-setup', { roomId: room.id, white: cs.seats[0].name, black: cs.seats[1].name, rematch: !!rematch, clock: config.clock, hidden: config.hidden, remorse: cs.remorse });
  if (!config.hidden) {
    // Open (standard) chess: fixed orthodox layout, no setup phase
    for (let s = 0; s < 2; s++) {
      CS_STANDARD_BACK.forEach((t, f) => { cs.placements[s][(s === 0 ? 0 : 56) + f] = t; cs.placements[s][(s === 0 ? 8 : 48) + f] = 'P'; });
    }
    csBeginPlay(room);
    return;
  }
  csEmit(room, rematch ? 'cs-rematch-start' : 'cs-setup-start', { setupMs: CS_SETUP_MS });
  csArm(room);
}

function csFillLayout(grid, seat) {
  const have = { K: 0, Q: 0, R: 0, B: 0, N: 0, P: 0 };
  for (const t of grid) if (t) have[t]++;
  const missing = [];
  for (const t of Object.keys(CS_COUNTS)) for (let i = have[t]; i < CS_COUNTS[t]; i++) missing.push(t);
  const empty = [];
  for (let s = 0; s < 64; s++) if (csHome(seat, s) && !grid[s]) empty.push(s);
  csShuffle(empty);
  missing.forEach((t, i) => { grid[empty[i]] = t; });
}

function csBeginPlay(room) {
  const cs = room.cs;
  if (cs.phase !== 'setup') return;
  for (let s = 0; s < 2; s++) csFillLayout(cs.placements[s], s);
  // Token ids are shuffled so they can never correlate with piece type or placement order
  const ids = csShuffle(Array.from({ length: 32 }, (_, i) => i + 1));
  let k = 0;
  for (let s = 0; s < 2; s++) {
    for (let sq = 0; sq < 64; sq++) {
      const t = cs.placements[s][sq];
      if (t) cs.board[sq] = { id: ids[k++], c: s, t, moved: false, ...csFreshRx() };
    }
  }
  if (!cs.config.hidden) cs.board.forEach(x => { if (x) cs.revealed.add(x.id); });
  cs.phase = 'play';
  cs.ready = [true, true];
  cs.turn = 0;
  csRun(cs, 0);
  cs.log.push({ kind: 'sys', text: 'Game started. White moves first.' });
  if (cs.remorse) cs.log.push({ kind: 'sys', text: 'Remorse Mode is on: every piece rolls a d6 on its first capture.' });
  csEmit(room, 'cs-game-start', { firstTurn: 0 });
  csArm(room);
  log('info', 'cs-play', { roomId: room.id });
}

function csMove(room, seat, msg, ws) {
  const cs = room.cs;
  if (cs.phase !== 'play' || cs.paused || cs.turn !== seat || cs.blindPick || cs.pending?.kingCapture) return csErr(ws, 'You cannot move right now');
  if (csFlagged(room)) return;
  const from = Number(msg.from), to = Number(msg.to);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from > 63 || to < 0 || to > 63 || from === to) return csErr(ws, 'Invalid move');
  const board = cs.board, p = board[from];
  if (!p || p.c !== seat) return csErr(ws, 'That is not your piece');
  if (cs.extra && p.id !== cs.extra.pieceId) return csErr(ws, 'Only the psychopath may move now');
  const castle = !!msg.castle;
  if (castle && cs.extra) return csErr(ws, 'Castling is not possible during an extra move');
  const geom = castle ? csCastleGeom(board, from, to) : null;
  if (castle && !geom) return csErr(ws, 'Castling is not possible there');
  if (!castle && board[to] && board[to].c === seat && !(cs.remorse && csBloodlusted(p))) return csErr(ws, 'You cannot move onto your own piece');

  const ep = cs.config.enPassant ? cs.ep : null;
  const wasLegal = castle ? csCastleLegalRx(cs, from, to) : csLegalTargets(cs, from, ep).includes(to);
  if (!wasLegal && !cs.config.hidden) return csErr(ws, 'Illegal move');
  cs.pending = null; // moving silently accepts the opponent's previous move
  const wasExtra = !!cs.extra;
  const prevSteps = cs.extra ? cs.extra.steps : [];
  cs.extra = null;
  const snapshot = structuredClone({ board, captured: cs.captured });
  const typeBefore = p.t;
  const revealedIds = [];
  let captured = null, castleInfo = null, promo = null, dest = to;
  if (castle) {
    const r = board[to];
    board[from] = null; board[to] = null;
    board[geom.rookTo] = r; board[geom.kingTo] = p;
    p.moved = true; r.moved = true;
    dest = geom.kingTo;
    castleInfo = { kFrom: from, kTo: geom.kingTo, rFrom: to, rTo: geom.rookTo };
    revealedIds.push(p.id, r.id);
  } else {
    let capSq = board[to] ? to : -1;
    if (capSq < 0 && wasLegal && p.t === 'P' && ep && to === ep.sq) capSq = ep.victim;
    if (capSq >= 0) {
      const v = board[capSq];
      board[capSq] = null;
      captured = { sq: capSq, t: v.t, c: v.c, id: v.id };
      cs.captured[v.c].push({ id: v.id, t: v.t });
      revealedIds.push(v.id);
    }
    board[from] = null; board[to] = p; p.moved = true;
    if (p.t === 'P' && (to >> 3) === (seat === 0 ? 7 : 0)) {
      promo = CS_PROMOS.includes(msg.promotion) ? msg.promotion : 'Q';
      p.t = promo;
      if (cs.config.revealPromotions) revealedIds.push(p.id);
      if (cs.remorse && !cs.rc.promotionKeepsReaction) Object.assign(p, csFreshRx());
    }
  }
  for (const rid of revealedIds) cs.revealed.add(rid);
  const dr = (to >> 3) - (from >> 3);
  cs.ep = !castle && !promo && typeBefore === 'P' && (to & 7) === (from & 7) && dr === (seat === 0 ? 2 : -2)
    ? { sq: (from + to) / 2, victim: to, c: seat } : null;
  cs.noCapture = captured ? 0 : cs.noCapture + 1;
  cs.moveNo++;
  cs.lastMove = { from, to: dest, c: seat, castle: castleInfo };
  cs.drawOffer = null;
  const logIdx = cs.log.push({
    kind: 'move', n: cs.moveNo, c: seat, from, to: dest, pid: p.id, t: typeBefore, promo,
    cap: captured && { t: captured.t, c: captured.c },
    castle: castleInfo && { rFrom: castleInfo.rFrom, rTo: castleInfo.rTo, rt: board[geom.rookTo].t },
    bluff: !wasLegal, called: null,
  }) - 1;
  cs.stats[seat].moves++;
  if (!wasLegal) cs.stats[seat].bluffs++;
  if (cs.clocks && !wasExtra) cs.clocks[seat] += cs.inc;
  const kingCapture = captured?.t === 'K';
  const step = { from, to: dest, wasLegal, snapshot, logIdx, kingCapture, rxLog: [] };
  const steps = prevSteps.concat(step);
  const rx = csApplyReactions(room, seat, p, dest, captured, step, wasExtra);
  const turnId = cs.turnSeq;
  const extraGranted = rx.extra === 'granted';
  if (extraGranted) cs.extra = { seat, pieceId: p.id, steps };
  else { cs.turn = 1 - seat; cs.turnSeq++; csRun(cs, cs.turn); }
  const callWindowMs = cs.config.callWindowSec * 1000;
  if (cs.config.hidden && !extraGranted) {
    cs.pending = { mover: seat, from, to: dest, pieceId: p.id, wasLegal: steps.every(s => s.wasLegal), steps, turnId, kingCapture, deadline: Date.now() + callWindowMs };
  }
  const pieceRef = { id: p.id, sq: dest };
  csEmit(room, 'cs-move-result', s => ({
    from, to: dest, castle: castleInfo, captured, revealed: revealedIds, kingCaptured: kingCapture && cs.config.hidden, callWindowMs: cs.config.hidden ? callWindowMs : 0,
    promoted: promo && (s === seat || cs.config.revealPromotions) ? promo : null,
    extraMove: wasExtra,
    reaction: cs.remorse ? {
      pieceRef, rolled: !!rx.roll, extra: rx.extra, absolved: rx.absolved.length,
      roll: rx.roll && (s === seat || cs.rc.visibility === 'public') ? rx.roll.roll : null,
      reaction: rx.roll && (s === seat || cs.rc.visibility === 'public') ? rx.roll.reaction : null,
    } : null,
  }));
  if (rx.roll) {
    csEmitRx(room, 'cs-reaction-roll', seat, { pieceRef, c: seat, roll: rx.roll.roll, reaction: rx.roll.reaction }, { pieceRef, c: seat, roll: null, reaction: null });
    if (rx.roll.reaction === 'devastated') csEmitRx(room, 'cs-devastated-countdown', seat, { pieceRef, turnsLeft: p.absolveTurnsLeft }, null);
  }
  if (rx.bloodlust) csEmitRx(room, 'cs-bloodlust-awarded', seat, { pieceRef, captures: p.captureCount }, null);
  for (const a of rx.absolved) {
    csEmitRx(room, 'cs-piece-absolved', seat, { pieceRef: { id: a.id, sq: a.sq }, absolverRef: pieceRef }, null);
  }
  if (wasExtra) csEmit(room, 'cs-extra-move-used', { pieceRef, c: seat });
  if (extraGranted) {
    csSendSeat(room, seat, { type: 'cs-extra-move-granted', pieceRef, view: csView(cs, seat) });
    csSendSeat(room, 1 - seat, { type: 'cs-state', view: csView(cs, 1 - seat) });
  }
  if (captured?.t === 'K' && captured.c === seat) { csGameOver(room, 1 - seat, 'own_king_captured'); return; }
  if (kingCapture && !cs.config.hidden) { csGameOver(room, seat, 'king_captured'); return; }
  if (!extraGranted) {
    csEndTurnEffects(room, seat, turnId, false);
    if (cs.phase === 'over') return;
    csSettleTurn(room);
    if (cs.phase === 'over') return;
  }
  if (!kingCapture && cs.config.drawMoves && cs.noCapture >= cs.config.drawMoves * 2) { csGameOver(room, null, 'no_capture'); return; }
  csArm(room);
}

// ── Remorse resolution ──
const csRef = (p, sq) => ({ id: p.id, sq });
function csRxLog(cs, step, entry) {
  const i = cs.log.push({ kind: 'rx', ...entry }) - 1;
  if (step) step.rxLog.push(i);
}
// Public events are sent to both seats. With owner-only visibility, `mask` is what the opponent gets (null = nothing but a state refresh).
function csEmitRx(room, type, owner, payload, mask) {
  const cs = room.cs, hide = cs.rc.visibility === 'owner-only' && mask !== undefined;
  for (let s = 0; s < 2; s++) {
    if (s !== owner && hide && mask === null) csSendSeat(room, s, { type: 'cs-state', view: csView(cs, s) });
    else csSendSeat(room, s, { type, ...(s !== owner && hide ? mask : payload), view: csView(cs, s) });
  }
}
function csRoll(cs) {
  const roll = randomInt(1, cs.rc.dieSides + 1);
  return { roll, reaction: cs.rc.reactionTable[roll - 1] };
}

// Applies roll / bloodlust / absolution / extra-move decision for one finished move. State only; the caller emits.
function csApplyReactions(room, seat, p, sq, captured, step, isExtra) {
  const cs = room.cs, rc = cs.rc;
  const out = { roll: null, bloodlust: false, absolved: [], extra: null };
  if (!cs.remorse || captured?.t === 'K') return out;
  if (captured) {
    p.captureCount++;
    if (p.reaction === null) {
      const r = csRoll(cs);
      p.reaction = r.reaction;
      p.rollTurn = cs.turnSeq;
      if (r.reaction === 'devastated') p.absolveTurnsLeft = rc.absolveTurns;
      out.roll = r;
      csRxLog(cs, step, { ev: 'roll', c: seat, sq, pid: p.id, t: p.t, roll: r.roll, reaction: r.reaction });
      if (r.reaction === 'devastated') csRxLog(cs, step, { ev: 'devastated', c: seat, sq, pid: p.id, t: p.t, left: p.absolveTurnsLeft });
      log('info', 'cs-reaction-roll', { roomId: room.id, piece: p.id, type: p.t, square: sq, roll: r.roll, reaction: r.reaction, seat });
    }
    if (p.reaction === 'psycho' && !p.bloodlust && p.captureCount >= rc.bloodlustAtCaptures) {
      p.bloodlust = true;
      out.bloodlust = true;
      csRxLog(cs, step, { ev: 'bloodlust', c: seat, sq, pid: p.id, t: p.t });
    }
  }
  if (p.t === 'B') {
    const r0 = sq >> 3, f0 = sq & 7;
    cs.board.forEach((x, s) => {
      if (!x || x.c !== seat || x.id === p.id || !csDevastated(x)) return;
      if (Math.max(Math.abs((s >> 3) - r0), Math.abs((s & 7) - f0)) > rc.absolveRadius) return;
      x.forgiven = true;
      x.absolveTurnsLeft = 0;
      cs.rxStats[seat].absolved++;
      if (rc.visibility === 'public') cs.revealed.add(p.id); // absolving gives the bishop away
      out.absolved.push({ id: x.id, sq: s });
      csRxLog(cs, step, { ev: 'absolved', c: seat, sq: s, pid: x.id, t: x.t });
    });
  }
  if (captured && p.reaction === 'psycho' && !isExtra && rc.psychoExtraMove) {
    const ep = cs.config.enPassant ? cs.ep : null;
    if (csLegalTargets(cs, sq, ep).length) { out.extra = 'granted'; cs.rxStats[seat].extraMoves++; csRxLog(cs, step, { ev: 'extra', c: seat, sq, pid: p.id, t: p.t }); }
    else { out.extra = 'skipped'; csRxLog(cs, step, { ev: 'extra-skip', c: seat, sq, pid: p.id, t: p.t }); }
  }
  return out;
}

// End of the owner's turn: devastated pieces (except ones rolled this turn) lose a turn; at 0 they self-capture.
// `silent` re-applies the effects after a caught bluff rolled the board back, without logs or events.
function csEndTurnEffects(room, seat, turnId, silent) {
  const cs = room.cs;
  if (!cs.remorse) return;
  for (let sq = 0; sq < 64; sq++) {
    const x = cs.board[sq];
    if (!x || x.c !== seat || !csDevastated(x) || x.rollTurn === turnId) continue;
    x.absolveTurnsLeft--;
    if (x.absolveTurnsLeft > 0) {
      if (!silent) {
        csRxLog(cs, null, { ev: 'countdown', c: seat, sq, pid: x.id, t: x.t, left: x.absolveTurnsLeft });
        csEmitRx(room, 'cs-devastated-countdown', seat, { pieceRef: csRef(x, sq), turnsLeft: x.absolveTurnsLeft }, null);
      }
      continue;
    }
    cs.board[sq] = null;
    cs.captured[seat].push({ id: x.id, t: x.t });
    cs.revealed.add(x.id);
    if (!silent) {
      cs.rxStats[seat].selfCaptured++;
      csRxLog(cs, null, { ev: 'self', c: seat, sq, pid: x.id, t: x.t });
      log('info', 'cs-self-capture', { roomId: room.id, piece: x.id, type: x.t, square: sq, seat });
      csEmit(room, 'cs-piece-self-captured', { pieceRef: csRef(x, sq), t: x.t, c: seat, gameOver: x.t === 'K' });
    }
    if (x.t === 'K') { csGameOver(room, 1 - seat, 'king_self_captured'); return; }
  }
}

// Open (standard) chess has no bluffing, so a side with nothing legal to do just loses the turn.
function csSettleTurn(room) {
  const cs = room.cs;
  if (cs.config.hidden) return;
  let passes = 0;
  while (cs.phase === 'play' && !csHasMove(cs, cs.turn)) {
    if (++passes > 2) { csGameOver(room, null, 'stalemate'); return; }
    const seat = cs.turn;
    cs.log.push({ kind: 'sys', text: `${cs.seats[seat].name} has no legal moves: turn skipped.` });
    csEndTurnEffects(room, seat, -1, false);
    if (cs.phase !== 'play') return;
    cs.turn = 1 - seat; cs.turnSeq++;
    csRun(cs, cs.turn);
    csEmit(room, 'cs-turn-skipped', { seat });
  }
}

function csCall(room, seat) {
  const cs = room.cs, pd = cs.pending;
  if (cs.phase !== 'play' || cs.paused || !pd || pd.mover === seat || cs.turn !== seat || cs.blindPick) return;
  if (csFlagged(room)) return;
  cs.pending = null;
  const mover = pd.mover;
  cs.stats[seat].calls++;
  const bad = pd.steps.findIndex(s => !s.wasLegal);
  if (bad >= 0) {
    // Bluff caught: undo the first illegal move (and anything chained after it, rolls included), then remove the bluffing piece. Turn stays with the caller.
    const st = pd.steps[bad];
    cs.board = st.snapshot.board;
    cs.captured = st.snapshot.captured;
    cs.ep = null; cs.noCapture = 0; cs.lastMove = null;
    let voided = 0;
    pd.steps.forEach((s, i) => {
      if (i < bad) return;
      cs.log[s.logIdx].called = i === bad ? 'caught' : 'undone';
      for (const li of s.rxLog) { cs.log[li].void = true; if (cs.log[li].ev === 'roll') voided++; }
    });
    const sq = cs.board.findIndex(x => x && x.id === pd.pieceId);
    const piece = cs.board[sq];
    cs.board[sq] = null;
    cs.revealed.add(piece.id);
    cs.captured[mover].push({ id: piece.id, t: piece.t });
    cs.stats[seat].correctCalls++;
    cs.stats[mover].caught++;
    cs.log.push({ kind: 'call', c: seat, outcome: 'caught', t: piece.t, sq });
    csEndTurnEffects(room, mover, pd.turnId, true);
    const info = { sq, t: piece.t, c: mover, id: piece.id };
    const over = piece.t === 'K';
    if (cs.phase === 'over') return;
    csEmit(room, 'cs-bluff-resolved', { outcome: 'caught', revealedPiece: info, removedPiece: info, gameOver: over, rollsVoided: voided });
    if (over) csGameOver(room, seat, 'bluff_caught_king');
    else csArm(room);
    return;
  }
  // False accusation: the move stands, the moved piece is revealed, the accused takes a blind pick.
  const sq = cs.board.findIndex(x => x && x.id === pd.pieceId);
  const piece = cs.board[sq];
  cs.revealed.add(piece.id);
  for (const s of pd.steps) cs.log[s.logIdx].called = 'legal';
  cs.stats[seat].falseCalls++;
  cs.log.push({ kind: 'call', c: seat, outcome: 'false_call', t: piece.t, sq });
  const info = { sq, t: piece.t, c: mover, id: piece.id };
  if (pd.kingCapture) {
    csEmit(room, 'cs-bluff-resolved', { outcome: 'false_call', revealedPiece: info, removedPiece: null, gameOver: true });
    csGameOver(room, mover, 'king_captured');
    return;
  }
  csRun(cs, null);
  cs.blindPick = { picker: mover, deadline: Date.now() + CS_PICK_MS };
  csEmit(room, 'cs-bluff-resolved', { outcome: 'false_call', revealedPiece: info, removedPiece: null, gameOver: false });
  csSendSeat(room, mover, { type: 'cs-blind-pick-request', tokens: csPickable(cs, mover), timeMs: CS_PICK_MS });
  csArm(room);
}

function csDoPick(room, sq, auto) {
  const cs = room.cs, picker = cs.blindPick.picker, victim = 1 - picker;
  cs.blindPick = null;
  const piece = cs.board[sq];
  cs.board[sq] = null;
  cs.revealed.add(piece.id);
  cs.captured[victim].push({ id: piece.id, t: piece.t });
  cs.noCapture = 0;
  const lucky = piece.t === 'K';
  cs.log.push({ kind: 'pick', c: picker, t: piece.t, sq, auto: !!auto, lucky });
  if (lucky) cs.luckyGuess = true;
  else csRun(cs, cs.turn);
  csEmit(room, 'cs-blind-pick-result', { removedPiece: { sq, t: piece.t, c: victim, id: piece.id }, auto: !!auto, lucky, gameOver: lucky });
  if (lucky) csGameOver(room, picker, 'lucky_guess');
  else csArm(room);
}

function csPickTimeout(room) {
  const cs = room.cs;
  if (!cs.blindPick) return;
  const opts = csPickable(cs, cs.blindPick.picker);
  csDoPick(room, opts[randomInt(opts.length)], true);
}

function csCallExpired(room) {
  const cs = room.cs, pd = cs.pending;
  if (!pd) return;
  if (pd.kingCapture) { csGameOver(room, pd.mover, 'king_captured'); return; }
  cs.pending = null;
  csEmit(room, 'cs-call-window-closed', {});
  csArm(room);
}

function csGameOver(room, winner, reason) {
  const cs = room.cs;
  if (!cs || cs.phase === 'over') return;
  csCharge(cs);
  cs.running = null;
  cs.phase = 'over';
  cs.active = false;
  cs.pending = null; cs.blindPick = null; cs.drawOffer = null; cs.paused = 0;
  csClearTimers(cs);
  if (cs.discTimer) { clearTimeout(cs.discTimer); cs.discTimer = null; }
  cs.rematch = new Set();
  cs.log.push({ kind: 'end', winner, reason });
  room.status = 'waiting';
  broadcastLobby();
  cs.result = {
    winner, winnerName: winner === null ? null : cs.seats[winner].name, reason,
    finalBoard: cs.board.map(x => x && { id: x.id, c: x.c, t: x.t }),
    stats: cs.stats, moveCount: cs.moveNo, luckyGuess: cs.luckyGuess, durationMs: Date.now() - cs.startedAt,
    remorse: cs.remorse ? {
      rolls: cs.log.filter(e => e.kind === 'rx' && e.ev === 'roll' && !e.void).map(e => ({ c: e.c, t: e.t, sq: e.sq, roll: e.roll, reaction: e.reaction })),
      stats: cs.rxStats,
    } : null,
  };
  csEmit(room, 'cs-game-over', cs.result);
  log('info', 'cs-game-over', { roomId: room.id, winner: cs.result.winnerName, reason, moves: cs.moveNo });
}

// ── Disconnect / reconnect (60s window, game paused meanwhile) ──
function csFindRejoinSeat(room, conn) {
  const cs = room.cs;
  let best = -1;
  for (let i = 0; i < 2; i++) {
    const s = cs.seats[i];
    if (room.players.has(s.id) || !conn.uid || s.uid !== conn.uid) continue;
    if (best < 0 || s.name === conn.name) best = i;
  }
  return best;
}

function csOnLeave(room, conn) {
  const cs = room.cs;
  if (!cs) return;
  if (room.players.size === 0) {
    csClearTimers(cs);
    if (cs.discTimer) clearTimeout(cs.discTimer);
    room.cs = null;
    return;
  }
  const seat = csSeatOf(cs, conn.id);
  if (seat < 0) return;
  if (!cs.active) {
    if (cs.rematch.size) { cs.rematch.clear(); broadcastRoom(room.id, { type: 'cs-rematch-cancelled' }); }
    return;
  }
  cs.seats[seat].connected = false;
  csPause(cs);
  if (cs.discTimer) clearTimeout(cs.discTimer);
  cs.discTimer = setTimeout(() => {
    if (csAlive(room, cs) && cs.active && !cs.seats[seat].connected) csGameOver(room, 1 - seat, 'disconnect');
  }, CS_RECONNECT_MS);
  csEmit(room, 'cs-opponent-disconnected', { name: conn.name, reconnectMs: CS_RECONNECT_MS });
  log('info', 'cs-disconnect', { roomId: room.id, name: conn.name });
}

function csOnJoin(room, conn, pid) {
  send(conn.ws, { type: 'cs-lobby-config', config: room.csConfig || csDefaultConfig() });
  const cs = room.cs;
  if (!cs) return;
  const seat = csFindRejoinSeat(room, conn);
  if (seat < 0) return;
  const s = cs.seats[seat];
  const wasDisconnected = !s.connected;
  s.id = pid; s.connected = true; s.name = conn.name;
  if (!cs.active) {
    if (cs.result) csSendSeat(room, seat, { type: 'cs-game-over', ...cs.result, rejoin: true, view: csView(cs, seat) });
    return;
  }
  if (wasDisconnected) {
    if (cs.discTimer) { clearTimeout(cs.discTimer); cs.discTimer = null; }
    if (cs.seats.every(x => x.connected)) csResume(room);
    csSendSeat(room, 1 - seat, { type: 'cs-opponent-reconnected', name: conn.name, view: csView(cs, 1 - seat) });
  }
  csSendSeat(room, seat, { type: 'cs-state', view: csView(cs, seat) });
  log('info', 'cs-reconnect', { roomId: room.id, name: conn.name });
}

// ── Lens: hidden full-knowledge move advisor ──
// Only accounts listed in CS_LENS_UIDS (comma-separated Firebase UIDs) can enable it; the client
// trigger is public JS, so the allow-list is the real gate. Everyone else is silently ignored.
const CS_LENS_UIDS = new Set(String(process.env.CS_LENS_UIDS || '').split(',').map(s => s.trim()).filter(Boolean));
const CS_VALUE = { K: 1000, Q: 9, R: 5, B: 3, N: 3, P: 1 };
const CS_WIN = 100000;
const CS_LENS_NODE_CAP = 150000;

function csLensEval(b, side) {
  let s = 0;
  for (let i = 0; i < 64; i++) {
    const p = b[i];
    if (!p) continue;
    let v = CS_VALUE[p.t];
    if (p.t === 'P') v += 0.08 * (p.c === 0 ? i >> 3 : 7 - (i >> 3));
    else if (p.t !== 'K') v += 0.15 - 0.04 * (Math.abs((i & 7) - 3.5) + Math.abs((i >> 3) - 3.5));
    s += p.c === side ? v : -v;
  }
  return s;
}

function csLensGen(b, side, capturesOnly) {
  const out = [];
  for (let sq = 0; sq < 64; sq++) {
    if (!b[sq] || b[sq].c !== side) continue;
    for (const to of csPieceTargets(b, sq, null)) {
      const v = b[to] ? CS_VALUE[b[to].t] : 0;
      if (v || !capturesOnly) out.push({ from: sq, to, v });
    }
  }
  return out.sort((x, y) => y.v - x.v);
}

function csLensDo(b, from, to) {
  const p = b[from], u = { p, cap: b[to], t: p.t, moved: p.moved };
  b[to] = p; b[from] = null; p.moved = true;
  if (p.t === 'P' && (to >> 3) === (p.c === 0 ? 7 : 0)) p.t = 'Q';
  return u;
}
function csLensUndo(b, from, to, u) { b[from] = u.p; b[to] = u.cap; u.p.t = u.t; u.p.moved = u.moved; }

function csLensQuiesce(b, side, alpha, beta, qd, ctx) {
  ctx.nodes++;
  const stand = csLensEval(b, side);
  if (qd === 0 || ctx.nodes > CS_LENS_NODE_CAP) return stand;
  if (stand >= beta) return stand;
  if (stand > alpha) alpha = stand;
  for (const m of csLensGen(b, side, true)) {
    if (m.v === CS_VALUE.K) return CS_WIN;
    const u = csLensDo(b, m.from, m.to);
    const v = -csLensQuiesce(b, 1 - side, -beta, -alpha, qd - 1, ctx);
    csLensUndo(b, m.from, m.to, u);
    if (v >= beta) return v;
    if (v > alpha) alpha = v;
  }
  return alpha;
}

// Perfect-information negamax: assumes the opponent sees everything, so suggestions are conservative.
function csLensSearch(b, side, depth, alpha, beta, ctx) {
  if (depth === 0 || ctx.nodes > CS_LENS_NODE_CAP) return csLensQuiesce(b, side, alpha, beta, 4, ctx);
  ctx.nodes++;
  const moves = csLensGen(b, side, false);
  if (!moves.length) return csLensEval(b, side);
  if (moves[0].v === CS_VALUE.K) return CS_WIN + depth;
  let best = -Infinity;
  for (const m of moves) {
    const u = csLensDo(b, m.from, m.to);
    const v = -csLensSearch(b, 1 - side, depth - 1, -beta, -alpha, ctx);
    csLensUndo(b, m.from, m.to, u);
    if (v > best) best = v;
    if (v > alpha) alpha = v;
    if (alpha >= beta) break;
  }
  return best;
}

function csLensBest(cs, s) {
  const b = cs.board.map(x => x && { c: x.c, t: x.t, moved: x.moved });
  const ep = cs.config.enPassant ? cs.ep : null;
  const ctx = { nodes: 0 };
  const base = csLensEval(b, s);
  const scored = [];
  const roots = [];
  for (let from = 0; from < 64; from++) {
    const p = b[from];
    if (!p || p.c !== s) continue;
    for (const to of csPieceTargets(b, from, ep)) {
      const epSq = p.t === 'P' && !b[to] && ep && to === ep.sq ? ep.victim : -1;
      const victim = epSq >= 0 ? b[epSq] : b[to];
      roots.push({ from, to, epSq, capT: victim ? victim.t : null, v: victim ? CS_VALUE[victim.t] : 0 });
    }
    if (p.t === 'K') {
      for (let r = 0; r < 64; r++) {
        if (b[r] && b[r].c === s && b[r].t === 'R' && csCastleLegal(b, from, r)) roots.push({ from, to: r, castle: true, v: 0 });
      }
    }
  }
  roots.sort((x, y) => y.v - x.v);
  for (const m of roots) {
    let score;
    if (m.capT === 'K') score = CS_WIN;
    else if (m.castle) {
      const k = b[m.from], rook = b[m.to], g = csCastleGeom(b, m.from, m.to);
      b[m.from] = null; b[m.to] = null; b[g.rookTo] = rook; b[g.kingTo] = k;
      // Castling reveals the King's square, so it carries a flat penalty
      score = -csLensSearch(b, 1 - s, 2, -Infinity, Infinity, ctx) - 1.5;
      b[g.rookTo] = null; b[g.kingTo] = null; b[m.from] = k; b[m.to] = rook;
      m.kTo = g.kingTo;
    } else {
      const held = m.epSq >= 0 ? b[m.epSq] : null;
      if (held) b[m.epSq] = null;
      const u = csLensDo(b, m.from, m.to);
      score = -csLensSearch(b, 1 - s, 2, -Infinity, Infinity, ctx);
      csLensUndo(b, m.from, m.to, u);
      if (held) b[m.epSq] = held;
    }
    scored.push({ from: m.from, to: m.to, castle: !!m.castle, kTo: m.kTo, capT: m.capT || null,
      score: Math.abs(score) >= CS_WIN / 2 ? Math.sign(score) * CS_WIN : Math.round((score - base) * 10) / 10 });
  }
  scored.sort((x, y) => y.score - x.score);
  return { moves: scored.slice(0, 3), b };
}

// Illegal capture of a big piece that looks like a legal move for a type the opponent can't rule out.
function csLensBluff(cs, s, b) {
  const known = { K: 0, Q: 0, R: 0, B: 0, N: 0, P: 0 };
  for (const x of cs.captured[s]) known[x.t]++;
  cs.board.forEach(x => { if (x && x.c === s && cs.revealed.has(x.id)) known[x.t]++; });
  let best = null;
  cs.board.forEach((x, from) => {
    if (!x || x.c !== s || x.t === 'K' || cs.revealed.has(x.id)) return;
    const legal = new Set(csPieceTargets(b, from, null));
    for (const as of ['Q', 'R', 'B', 'N', 'P']) {
      if (as === x.t || known[as] >= CS_COUNTS[as]) continue;
      b[from].t = as;
      const targets = csPieceTargets(b, from, null);
      b[from].t = x.t;
      for (const to of targets) {
        const v = b[to];
        if (legal.has(to) || !v || v.c === s || v.t === 'K') continue;
        const gain = CS_VALUE[v.t] - CS_VALUE[x.t];
        if (gain >= 3 && (!best || gain > best.gain)) best = { from, to, as, gain, capT: v.t };
      }
    }
  });
  return best;
}

function csSendLens(room, s, ws) {
  const cs = room.cs;
  const out = { type: 'cs-lens', moves: [], bluff: null, call: null, pick: null };
  if (cs.phase === 'play' && !cs.paused) {
    if (cs.pending && cs.pending.mover !== s) out.call = !cs.pending.wasLegal;
    if (cs.blindPick && cs.blindPick.picker === s) {
      const opts = csPickable(cs, s);
      out.pick = opts.reduce((a, sq) => (CS_VALUE[cs.board[sq].t] > CS_VALUE[cs.board[a].t] ? sq : a), opts[0]);
      out.pickT = cs.board[out.pick].t;
    } else if (cs.turn === s && !cs.pending?.kingCapture) {
      const { moves, b } = csLensBest(cs, s);
      out.moves = moves;
      out.bluff = csLensBluff(cs, s, b);
    }
  }
  send(ws, out);
}
// ── End Chess Stratego helpers ──────────────────────────────────

// ── Start ───────────────────────────────────────────────────────
beatgame.checkTools(log);
ensureFirestoreDatabase().then(async dbReady => {
  if (!dbReady) {
    log('warn', 'firestore-unavailable', { msg: 'Leaderboard/skins will not work until Firestore is ready' });
  } else {
    await ensureFirestoreIndexes();
  }
  httpServer.listen(PORT, () => {
    console.log(`\n  🎮 Game Arena running at http://localhost:${PORT}\n`);
    log('info', 'server-start', { port: PORT, node: process.version, pid: process.pid });
  });
});

// ── Periodic stats ───────────────────────────────────────────────
setInterval(() => {
  const uptimeSec = Math.floor((Date.now() - startTime) / 1000);
  const memMB = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);
  log('stats', 'heartbeat', { conns: conns.size, rooms: rooms.size, totalConnections, uptimeSec, memMB });
}, 60_000);
