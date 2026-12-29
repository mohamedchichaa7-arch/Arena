/* In-game HUD and overlays: journal, truck console, phrase wheel, cursed menus, results, settings, tutorial. */
(function (root) {
  'use strict';
  const PH = root.PH = root.PH || {};
  const $ = id => document.getElementById(id);
  const esc = s => PH.lobby.esc(s);
  const EV = PH.ghosts.EVIDENCE_NAMES;
  let S = null, send = () => {};
  let journalTab = 'evidence', truckTab = 'map', expanded = null;

  const open = id => { $(id).classList.remove('hidden'); };
  const close = id => { $(id).classList.add('hidden'); };
  const isOpen = id => !$(id).classList.contains('hidden');
  const anyOpen = () => ['journal', 'truck', 'menu', 'results', 'settings', 'rules'].some(isOpen);
  function closeAll() {
    let closed = false;
    for (const id of ['journal', 'truck', 'menu', 'settings', 'rules']) if (isOpen(id)) { close(id); closed = true; }
    if (closed && S) setWatch(null);
    return closed;
  }

  function toast(text, kind) {
    const el = document.createElement('div');
    el.className = 'ph-toast ' + (kind || '');
    el.textContent = text;
    $('toasts').appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  function chat(msg) {
    const el = document.createElement('div');
    el.className = 'chat-line ' + msg.channel;
    const tag = msg.channel === 'radio' ? '📻 ' : msg.channel === 'dead' ? '👻 ' : '';
    el.innerHTML = `<b style="color:${esc(msg.color || '#e2e8f0')}">${tag}${esc(msg.from)}</b> ${esc(msg.text)}`;
    const log = $('chatLog');
    log.appendChild(el);
    while (log.children.length > 8) log.firstChild.remove();
    setTimeout(() => el.classList.add('old'), 9000);
  }

  const SUBTITLES = {
    door_open: 'Door creaks', door_close: 'Door closes', slam: 'Door slams!', switch: 'Light switch', breaker: 'Power goes out', fuse_on: 'Power hums on',
    knock: 'Knocking', throw: 'Something is thrown', whisper: 'Whispering', groan: 'A low groan', hum: 'Humming', sing: 'Singing', wail: 'A shriek',
    breath: 'Heavy breathing', laugh: 'Laughter', airball: 'A rush of air', write: 'Scratching on paper', water: 'Running water', crunch: 'Crunching salt',
    creak: 'A creak', ghost_step: 'Footsteps', death: 'A scream', hunt_start: 'Something wakes', crucifix: 'Crucifix burns', blow: 'A flame goes out',
    musicbox: 'Music box', glass: 'Glass shatters', static: 'Static', spirit: 'A voice on the radio', locked: 'Locked', summon: 'The circle roars',
    footstep: 'Someone walking', window_knock: 'Tapping on a window', piano: 'A piano key', guitar: 'Guitar strings', phone: 'A phone rings',
    tv_on: 'The TV comes on', tv_off: 'The TV cuts out', car_alarm: 'Car alarm', microwave: 'Microwave beeps', drawers: 'A drawer', closet: 'A cabinet door',
    fence: 'A fence rattles', pipe: 'Metal clangs', whine: 'Metal whines', scrape: 'Scraping wood', unlock: 'A lock clicks open', flush: 'A toilet flushes',
    stairs: 'Footsteps on the stairs',
  };
  const subs = new Map();
  function subtitle(kind, dx, dy, muffled) {
    if (!PH.input.prefs.subtitles || !SUBTITLES[kind]) return;
    const dir = Math.hypot(dx, dy) < 2 ? 'close' : Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'above' : 'below');
    const key = kind;
    let el = subs.get(key);
    if (!el) { el = document.createElement('div'); subs.set(key, el); $('subtitles').appendChild(el); }
    el.textContent = `[${SUBTITLES[kind]} — ${muffled ? 'another floor' : dir}]`;
    clearTimeout(el.t);
    el.t = setTimeout(() => { el.remove(); subs.delete(key); }, 1800);
  }

  // ───────────────────────── HUD ─────────────────────────
  function slotHtml(it, i, selected) {
    const def = it && PH.equipment.BY_ID[it.type];
    const icon = it ? (def ? def.icon : '✨') : '';
    const extra = it && it.uses !== undefined ? it.uses : it && it.fuel !== undefined ? `${it.fuel}s` : '';
    return `<div class="slot ${selected ? 'sel' : ''}" data-slot="${i}"><small>${i === 3 ? '4 · head' : i + 1}</small><span>${icon}</span><em>${extra}${it && it.on ? ' ●' : ''}</em></div>`;
  }

  function readout() {
    const it = S.held, r = S.me.readings || {};
    if (!it) return '';
    const def = PH.equipment.BY_ID[it.type];
    let body = '';
    if (r.type === 'emf') {
      body = `<div class="emf">${[1, 2, 3, 4, 5].map(l => `<i class="l${l} ${r.level >= l ? 'on' : ''}"></i>`).join('')}</div><b>EMF ${r.level}</b>`;
      if (r.spots) body += r.spots.map(s => `<small>${s.level} · ${s.d.toFixed(1)} m <span class="arrow" style="transform:rotate(${s.a}rad)">➤</span></small>`).join('');
    } else if (r.type === 'thermo') body = `<b class="${r.temp < 0 ? 'cold' : ''}">${r.temp.toFixed(1)} °C</b>`;
    else if (r.type === 'spirit') body = `<b>${S.spiritText && S.time - S.spiritAt < 4 ? esc(S.spiritText) : '~ ~ ~'}</b><small>Ask with the phrase wheel (${keyName('wheel')})</small>`;
    else if (r.type === 'parabolic') {
      body = `<div class="bars">${[1, 2, 3, 4, 5].map(l => `<i class="${r.level >= l ? 'on' : ''}"></i>`).join('')}</div>`;
      if (r.d !== undefined) body += `<small>${r.d} m <span class="arrow" style="transform:rotate(${r.a}rad)">➤</span>${r.floor ? ` · ${r.floor > 0 ? 'above' : 'below'}` : ''}</small>`;
      if (r.kind) body += `<small>${esc(SUBTITLES[r.kind] || r.kind)}</small>`;
    } else if (it.type === 'camera') body = `<canvas id="heldFeed" width="240" height="150"></canvas><small>${it.on ? 'Night vision' : 'Left click: view · Right click: place'}</small>`;
    else if (def && def.kind === 'place') body = '<small>Right click: place · R rotate</small>';
    else body = `<small>Left click to use${def && def.placeable ? ' · Right click to place' : ''}</small>`;
    return `<h4>${def ? def.name : it.type} ${def ? `<i class="pips">${'●'.repeat(it.tier)}</i>` : ''}</h4>${body}`;
  }

  const keyName = a => String(PH.input.keys[a] || '').replace(/^Key|^Digit/, '').replace('Left', '').replace('Control', 'Ctrl');

  let lastHud = {};
  function set(id, html) { if (lastHud[id] !== html) { $(id).innerHTML = html; lastHud[id] = html; } }

  function update() {
    if (!S || !S.me) return;
    const me = S.me, m = S.map;
    $('sanityBar').style.width = me.sanity + '%';
    $('sanityText').textContent = Math.round(me.sanity) + '%';
    $('staminaBar').style.width = me.stamina + '%';
    $('staminaBar').classList.toggle('tired', !!me.exhausted);
    const phaseText = S.phase === 'setup' ? `Setup ${Math.floor(S.setupLeft / 60)}:${String(S.setupLeft % 60).padStart(2, '0')}` : S.phase === 'journal' ? `Submit journal (${S.journalLeft}s)` : me.alive ? '' : 'Spectating';
    const room = m.roomAt(S.viewFloor, S.pred.x, S.pred.y);
    set('floorInfo', `<b>${esc(m.floors[S.viewFloor].name)}</b> <small>${room ? esc(room.name) : ''}</small>${phaseText ? `<em>${phaseText}</em>` : ''}`);
    set('teamList', [...S.teamInfo.values()].map(p => `<div class="team ${p.alive ? '' : 'dead'} ${p.connected ? '' : 'gone'}"><span class="dot" style="background:${p.color}"></span>${esc(p.name)} <i class="band ${p.band}">${p.band === 'dead' ? '✝' : p.band}</i></div>`).join(''));
    set('objectives', `<h4>Objectives</h4><div class="obj main">Identify the ghost</div>` + S.objectives.map(o => `<div class="obj ${o.done ? 'done' : ''}">${o.done ? '✓' : '○'} ${esc(o.text)}</div>`).join(''));
    set('slots', [0, 1, 2].map(i => slotHtml(me.inv[i], i, me.slot === i)).join('') + slotHtml(me.head, 3, me.slot === 3));
    set('readout', readout());
    const feedCanvas = $('heldFeed');
    if (feedCanvas && S.held && S.held.on) PH.render.drawFeed(feedCanvas, S, S.feed);
    const hl = S.highlight;
    set('prompt', hl && me.alive && !anyOpen() ? `<kbd>${keyName('interact')}</kbd> ${esc(hl.label)}` : me.hidden ? `<kbd>${keyName('interact')}</kbd> Leave hiding spot` : '');
    $('deadBanner').classList.toggle('hidden', me.alive || me.spectator);
    if (isOpen('truck')) drawTruck();
    if (isOpen('journal')) renderJournal();
  }

  function setWatch(id) {
    if (S.watch === id) return;
    S.watch = id;
    send({ type: 'ph-watch', feed: id });
    if (!id) S.feed = null;
  }

  // ───────────────────────── journal ─────────────────────────
  const ghostHas = (g, code) => g.evidence.includes(code) || (g.id === 'mimic' && code === 'ORB');
  function compatible(g, marks) {
    for (const ev of PH.ghosts.EVIDENCE) {
      if (marks[ev] === 'found' && !ghostHas(g, ev)) return false;
      if (marks[ev] === 'no' && g.evidence.includes(ev)) return false;
    }
    return true;
  }

  // What the pointer is over. Highlighting is applied straight to the DOM (applyHover) so hovering never re-renders.
  let hoverGhost = null, hoverEv = null;

  function ghostDetail(g, marks) {
    const chip = code => {
      const guaranteed = (g.guaranteed || []).includes(code);
      return `<span class="chip ${marks[code] === 'found' ? 'found' : ''}">${marks[code] === 'found' ? '✔ ' : ''}${EV[code]}${guaranteed ? ' ★' : ''}</span>`;
    };
    return `<h5>${esc(g.name)}${g.original ? ' <small>original</small>' : ''}</h5>
      <div class="chips">${g.evidence.map(chip).join('')}${g.id === 'mimic' ? '<span class="chip fake">Ghost Orb (fake, always shown)</span>' : ''}</div>
      ${(g.guaranteed || []).length ? '<p class="hint">★ always shown, even on the hardest difficulties</p>' : ''}
      <p class="hint">Hunts around ${g.threshold}% sanity · base speed ${g.speed} m/s</p>
      <ul>${g.tells.map(t => `<li>${esc(t)}</li>`).join('')}</ul>`;
  }

  function applyHover() {
    if (journalTab !== 'evidence' || !isOpen('journal')) return;
    const root = $('journalBody');
    const gid = hoverEv ? null : (hoverGhost || expanded);
    const g = gid ? PH.ghosts.BY_ID[gid] : null;
    for (const el of root.querySelectorAll('.ev[data-ev]')) {
      const lit = !!g && ghostHas(g, el.dataset.ev);
      el.classList.toggle('hl', lit);
      el.classList.toggle('dim', !!g && !lit);
      el.classList.toggle('src', hoverEv === el.dataset.ev);
    }
    for (const el of root.querySelectorAll('.ghost[data-gid]')) {
      const lit = !!hoverEv && ghostHas(PH.ghosts.BY_ID[el.dataset.gid], hoverEv);
      el.classList.toggle('hl', lit);
      el.classList.toggle('dim', !!hoverEv && !lit);
      el.classList.toggle('pinned', expanded === el.dataset.gid);
      el.classList.toggle('active', gid === el.dataset.gid);
    }
    const box = $('ghostDetail');
    if (!box) return;
    const key = `${gid}|${JSON.stringify(S.journal.evidence)}`;
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    box.innerHTML = g ? ghostDetail(g, S.journal.evidence)
      : '<p class="hint">Hover a ghost to see the evidence it can leave. Hover an evidence type to see which ghosts can leave it. Click a ghost\'s name to pin its details.</p>';
  }

  function renderJournal() {
    const j = S.journal;
    let body = '';
    if (journalTab === 'evidence') {
      const pool = PH.ghosts.LIST.filter(g => S.originals || !g.original);
      const possible = pool.filter(g => compatible(g, j.evidence) && !j.crossed[g.id]).length;
      body = `<div class="inv">
        <div class="inv-ev">
          <h4>Evidence</h4>
          <div class="ev-list">${PH.ghosts.EVIDENCE.map(ev => {
            const st = j.evidence[ev];
            return `<button class="ev ${st || ''}" data-ev="${ev}"><span>${st === 'found' ? '✔' : st === 'no' ? '✘' : '·'}</span>${EV[ev]}<i>${ev}</i></button>`;
          }).join('')}</div>
          <p class="hint">Click to cycle: found → ruled out → unknown. Harder difficulties hide some evidence.</p>
          <div class="ghost-detail" id="ghostDetail"></div>
        </div>
        <div class="inv-gh">
          <h4>Ghosts <small>${possible} of ${pool.length} still possible</small></h4>
          <div class="ghost-list">${pool.map(g => {
            const ok = compatible(g, j.evidence) && !j.crossed[g.id];
            return `<div class="ghost ${ok ? '' : 'out'} ${j.guess === g.id ? 'guess' : ''}" data-gid="${g.id}">
              <div class="row"><button class="name" data-expand="${g.id}">${esc(g.name)}${g.original ? ' <sup>original</sup>' : ''}</button>
              <span class="tags">${g.evidence.map(e => `<i class="${j.evidence[e] === 'found' ? 'hit' : ''}" title="${esc(EV[e])}">${e}</i>`).join('')}</span>
              <button class="btn btn-sm" data-cross="${g.id}">${j.crossed[g.id] ? 'Restore' : 'Cross out'}</button>
              <button class="btn btn-sm btn-primary" data-guess="${g.id}">${j.guess === g.id ? '★ Guess' : 'Guess'}</button></div>
            </div>`;
          }).join('')}</div>
        </div>
      </div>`;
    } else if (journalTab === 'comm') {
      body = `<p>Say these with the phrase wheel (hold <kbd>${keyName('wheel')}</kbd>) or click one here.</p><div class="ev-grid">` +
        PH.misc.PHRASES.map(p => `<button class="ev" data-phrase="${p.id}">${p.spirit ? '📻 ' : '💬 '}${esc(p.text)}</button>`).join('') + '</div>';
    } else {
      const md = S.media;
      body = `<h4>Photos (${md.photos.length})</h4><div class="gallery">${md.photos.map(p => `<div class="photo"><b>${esc(p.type)}</b><small>$${p.value} · ${esc(p.by)}</small></div>`).join('') || '<p class="hint">No photos yet.</p>'}</div>
        <h4>Recordings (${md.recordings.length})</h4><p>${md.recordings.map(r => `${esc(SUBTITLES[r.kind] || r.kind)} (${esc(r.by)})`).join(', ') || '—'}</p><h4>Video clips</h4><p>${md.videos}</p>`;
    }
    const guess = j.guess ? PH.ghosts.BY_ID[j.guess].name : 'none yet';
    const submit = S.phase === 'journal' ? '<button class="btn btn-accent" data-submit>Submit journal</button>' : '';
    // Keep the list's scroll position when the markup is replaced (e.g. after ticking evidence).
    const list = $('journalBody').querySelector('.inv-gh'), side = $('journalBody').querySelector('.inv-ev');
    const scroll = [list ? list.scrollTop : 0, side ? side.scrollTop : 0];
    const before = lastHud.journalBody;
    set('journalBody', body);
    if (before !== body && journalTab === 'evidence') {
      const l = $('journalBody').querySelector('.inv-gh'), s = $('journalBody').querySelector('.inv-ev');
      if (l) l.scrollTop = scroll[0];
      if (s) s.scrollTop = scroll[1];
    }
    set('journalFoot', `<span>Current guess: <b>${esc(guess)}</b></span>${submit}`);
    for (const b of $('journal').querySelectorAll('[data-tab]')) b.classList.toggle('active', b.dataset.tab === journalTab);
    applyHover();
  }

  function openJournal(tab) {
    closeAll();
    if (tab) journalTab = tab === 'ghosts' ? 'evidence' : tab;
    hoverGhost = hoverEv = null;
    delete lastHud.journalBody;
    open('journal'); renderJournal();
    PH.audio.play('journal', { gain: 0.6 });
  }

  // ───────────────────────── truck ─────────────────────────
  function openTruck() {
    if (!S.me.inTruck && S.me.alive && S.phase !== 'journal') return toast('The truck console only works from the truck');
    closeAll();
    S.truckFloor = S.truckFloor ?? S.map.truck.floor;
    delete lastHud.truckBody;
    open('truck'); drawTruck();
  }

  function drawTruck() {
    const t = S.truck;
    for (const b of $('truck').querySelectorAll('[data-ttab]')) b.classList.toggle('active', b.dataset.ttab === truckTab);
    if (!t) return set('truckBody', '<p class="hint">Connecting…</p>');
    if (!S.me.inTruck && S.me.alive && S.phase !== 'journal') { close('truck'); return setWatch(null); }
    let html = '';
    if (truckTab === 'map') {
      html = `<div class="floors">${S.map.floors.map((f, i) => `<button class="btn btn-sm ${i === S.truckFloor ? 'btn-primary' : ''}" data-floor="${i}">${esc(f.name)}</button>`).join('')}</div>
        <canvas id="truckMap" width="760" height="500"></canvas>
        <label>Mark the ghost room <select id="roomMark"><option value="">—</option>${S.map.rooms.filter(r => !r.truck && !r.outdoor).map(r => `<option value="${r.id}" ${S.journal.room === r.id ? 'selected' : ''}>${esc(r.name)} (${esc(S.map.floors[r.floor].name)})</option>`).join('')}</select></label>`;
    } else if (truckTab === 'cameras') {
      html = `<div class="floors">${t.cameras.map(c => `<button class="btn btn-sm ${S.watch === c.id ? 'btn-primary' : ''}" data-cam="${c.id}">${esc(c.name)} · ${esc(S.map.floors[c.floor].name)}</button>`).join('') || '<p class="hint">Place a video camera or wear head gear to get a feed.</p>'}</div>
        ${t.cameras.some(c => c.id === S.watch) ? '<canvas id="truckFeed" width="640" height="420"></canvas>' : ''}
        ${t.cameras.some(c => c.id === S.watch && c.remote) ? '<div><button class="btn btn-sm" data-rotate="-1">⟲ Rotate</button> <button class="btn btn-sm" data-rotate="1">⟳ Rotate</button></div>' : ''}`;
    } else if (truckTab === 'sensors') {
      html = t.sensors.length ? '<table class="sensors">' + t.sensors.map(s => `<tr><td>#${s.n}</td><td>${s.type === 'motion' ? 'Motion' : 'Sound'}</td><td>${esc(S.map.floors[s.floor].name)}</td><td>${s.type === 'motion' ? (s.ago === null ? 'quiet' : s.ago < 3 ? '<b class="alert">TRIGGERED</b>' : `${s.ago}s ago`) : `<div class="bars">${[1, 2, 3, 4, 5].map(l => `<i class="${s.level >= l ? 'on' : ''}"></i>`).join('')}</div> <button class="btn btn-sm" data-range="${s.id}">${s.range} m</button>`}</td></tr>`).join('') + '</table>' : '<p class="hint">No sensors placed.</p>';
    } else if (truckTab === 'monitors') {
      const names = new Map(t.players.map(p => [p.id, p]));
      html = '<h4>Sanity</h4>' + (t.sanity ? t.sanity.map(s => `<div class="monitor"><span style="color:${names.get(s.id)?.color}">${esc(names.get(s.id)?.name || '')}</span><div class="bar"><div style="width:${s.sanity}%"></div></div><b>${s.sanity}%</b></div>`).join('') + `<p>Average <b>${Math.round(t.sanity.reduce((a, s) => a + s.sanity, 0) / Math.max(1, t.sanity.length))}%</b></p>` : '<p class="hint">Sanity monitor disabled on this difficulty.</p>')
        + '<h4>Activity</h4>' + (t.activity === null ? '<p class="hint">Activity monitor disabled.</p>' : `<div class="bar big"><div style="width:${t.activity * 10}%"></div></div>`);
    } else if (truckTab === 'board') {
      html = `<div class="notes">${t.notes.map(n => `<div><b>${esc(n.name)}:</b> ${esc(n.text)}</div>`).join('') || '<p class="hint">Share notes with the team.</p>'}</div>
        <form id="noteForm"><input id="noteInput" maxlength="140" placeholder="Note for the team"><button class="btn btn-sm">Post</button></form>`;
    } else {
      html = `<p>Get everyone back in the truck and press Leave. The contract ends when every living investigator is ready.</p>
        <ul>${t.players.map(p => `<li style="color:${p.color}">${esc(p.name)} — ${!p.alive ? 'dead' : p.ready ? 'ready' : 'not ready'}</li>`).join('')}</ul>
        ${S.me.alive ? `<button class="btn btn-primary" data-leave>${S.me.ready ? 'Cancel' : 'Leave site'}</button>` : ''}`;
    }
    // Avoid clobbering a focused input or an open dropdown.
    const active = document.activeElement;
    if (!(active && $('truckBody').contains(active) && (active.tagName === 'INPUT' || active.tagName === 'SELECT'))) set('truckBody', html);
    const map = $('truckMap');
    if (map) PH.render.drawMap(map, S, S.truckFloor, t);
    const feed = $('truckFeed');
    if (feed) PH.render.drawFeed(feed, S, S.feed);
  }

  // ───────────────────────── menus ─────────────────────────
  function cursedMenu(c) {
    const def = PH.misc.CURSED[c.type];
    let options = [];
    if (c.type === 'ouija') options = PH.misc.OUIJA.map(q => ({ id: q.id, text: q.text }));
    if (c.type === 'paw') options = PH.misc.WISHES.map(w => ({ id: w.id, text: w.text }));
    $('menuTitle').textContent = `${def.icon} ${def.name}`;
    $('menuBody').innerHTML = `<p>${esc(def.desc)}</p>` + options.map(o => `<button class="btn btn-sm" data-choice="${o.id}" data-cursed="${c.id}">${esc(o.text)}</button>`).join('');
    open('menu');
  }

  // ───────────────────────── phrase wheel ─────────────────────────
  let wheelSel = null;
  function openWheel() {
    const n = PH.misc.PHRASES.length;
    $('wheel').innerHTML = PH.misc.PHRASES.map((p, i) => {
      const a = -Math.PI / 2 + i * Math.PI * 2 / n;
      return `<div class="pw" data-i="${i}" style="left:${50 + Math.cos(a) * 40}%;top:${50 + Math.sin(a) * 40}%">${esc(p.text)}</div>`;
    }).join('') + '<div class="pw-center">Flick to choose</div>';
    wheelSel = null;
    open('wheel');
  }
  function aimWheel(dx, dy) {
    if (!isOpen('wheel') || Math.hypot(dx, dy) < 30) return;
    const n = PH.misc.PHRASES.length;
    wheelSel = ((Math.round((Math.atan2(dy, dx) + Math.PI / 2) / (Math.PI * 2 / n)) % n) + n) % n;
    for (const el of $('wheel').querySelectorAll('.pw')) el.classList.toggle('sel', +el.dataset.i === wheelSel);
  }
  function closeWheel() {
    close('wheel');
    if (wheelSel !== null) send({ type: 'ph-act', act: 'phrase', id: PH.misc.PHRASES[wheelSel].id });
    wheelSel = null;
  }

  // ───────────────────────── results ─────────────────────────
  function results(r) {
    const mine = r.perPlayer[r.you];
    const ghost = PH.ghosts.BY_ID[r.ghost.type];
    const map = PH.maps.BY_ID[r.map];
    const preset = PH.difficulty.BY_ID[r.difficulty];
    $('resultsBody').innerHTML = `
      <h2 class="${r.correct ? 'good' : 'bad'}">${r.correct ? 'Identified!' : 'Wrong call'}</h2>
      <p>The ghost was <b>${esc(ghost.name)}</b> — ${esc(r.ghost.name)}, ${r.ghost.age}, ${r.ghost.gender}, haunting the ${esc(r.ghost.room)}.<br>
      Your team guessed <b>${r.guess ? esc(PH.ghosts.BY_ID[r.guess].name) : 'nothing'}</b>. ${esc(r.reason || '')}</p>
      <p class="hint">${esc(map ? map.name : r.map)} · ${preset ? preset.name : 'Custom'} · ${esc(PH.misc.WEATHER[r.weather].name)} · evidence: ${ghost.evidence.map(e => EV[e]).join(', ')}</p>
      <ul class="res-obj">${r.objectives.map(o => `<li class="${o.done ? 'done' : ''}">${o.done ? '✓' : '✗'} ${esc(o.text)}</li>`).join('')}</ul>
      <table class="res-pay">
        <tr><td>Identification</td><td>$${r.breakdown.correct}</td></tr>
        <tr><td>Objectives</td><td>$${r.breakdown.objectives}</td></tr>
        <tr><td>Photos (${r.photos.length})</td><td>$${r.breakdown.photos}</td></tr>
        <tr><td>Video (${r.videos})</td><td>$${r.breakdown.videos}</td></tr>
        <tr><td>Recordings (${r.recordings})</td><td>$${r.breakdown.recordings}</td></tr>
        <tr><td>Survival</td><td>$${mine ? mine.survival : 0}</td></tr>
        <tr><td>Multiplier${r.penalised ? ' (wrong guess penalty)' : ''}</td><td>×${r.multiplier}</td></tr>
        <tr class="total"><td>You earned</td><td>${mine ? `$${mine.money} · ${mine.xp} XP` : 'spectator'}</td></tr>
      </table>
      ${mine && Object.keys(mine.lost).length ? `<p class="bad">Lost: ${Object.entries(mine.lost).map(([id, n]) => `${PH.equipment.BY_ID[id].name} ×${n}`).join(', ')}</p>` : ''}
      <ul class="res-team">${Object.values(r.perPlayer).map(p => `<li>${esc(p.name)} — ${p.survived ? 'survived' : 'died'} · $${p.money}</li>`).join('')}</ul>`;
    closeAll();
    open('results');
  }

  // ───────────────────────── settings ─────────────────────────
  const KEY_LABELS = { up: 'Move up', down: 'Move down', left: 'Move left', right: 'Move right', sprint: 'Sprint', crouch: 'Crouch', crouchAlt: 'Crouch (alt)', interact: 'Interact', flashlight: 'Flashlight', drop: 'Drop', rotate: 'Rotate placement', journal: 'Journal', map: 'Truck console', wheel: 'Phrase wheel', chat: 'Chat', slot1: 'Slot 1', slot2: 'Slot 2', slot3: 'Slot 3', slot4: 'Head slot' };
  function renderSettings() {
    const p = PH.input.prefs;
    const range = (k, label, min, max, step) => `<label><span>${label}</span><input type="range" data-pref="${k}" min="${min}" max="${max}" step="${step}" value="${p[k]}"></label>`;
    const check = (k, label) => `<label class="check"><input type="checkbox" data-pref="${k}" ${p[k] ? 'checked' : ''}> ${label}</label>`;
    $('settingsBody').innerHTML = `<h4>Accessibility</h4>
      ${range('brightness', 'Brightness', 0, 1, 0.05)}${range('flicker', 'Flicker intensity', 0, 1, 0.1)}${range('shake', 'Screen shake', 0, 1, 0.1)}${range('volume', 'Volume', 0, 1, 0.05)}
      ${check('subtitles', 'Subtitles for sounds')}${check('colorblind', 'Colour-blind markers (shapes and numbers)')}${check('noJumpscare', 'No jump-scare visuals')}
      <h4>Controls <small>(click, then press a key)</small></h4>
      <div class="keys">${Object.entries(KEY_LABELS).map(([a, l]) => `<div><span>${l}</span><button class="btn btn-sm" data-key="${a}">${keyName(a)}</button></div>`).join('')}</div>
      <button class="btn btn-sm" data-reset-keys>Reset controls</button>
      <p class="hint">Gamepad: left stick move, right stick aim, A interact, B drop, X flashlight, RT use, LT place, LB/RB slots, Y journal, Start truck, Back phrase wheel, L3 sprint, R3 crouch. Browsers reserve Ctrl+W, so C is the safe crouch key.</p>`;
  }

  // ───────────────────────── tutorial ─────────────────────────
  const held = type => S.held && S.held.type === type;
  const TUTORIAL = [
    ['Move with WASD. Walk towards the house.', () => S.pred.x > 4],
    ['Aim with the mouse — you only see inside your cone.', () => S.turned > 8],
    ['Press F to switch your flashlight on.', () => S.me.flash],
    ['Open the front door (E) and step inside.', () => { const r = S.map.roomAt(S.viewFloor, S.pred.x, S.pred.y); return r && !r.outdoor && !r.truck; }],
    ['Flip a light switch. If the power is off, use the fuse box first.', () => S.lights.size > 0],
    ['Grab an EMF Reader from the truck, hold it and left-click to switch it on.', () => held('emf') && S.held.on],
    ['Now the Thermometer: below 0 °C means freezing temperatures.', () => held('thermometer') && S.held.on],
    ['Spirit Box: turn it on in a dark room and ask a question with the phrase wheel (hold Q).', () => held('spiritbox') && S.saidPhrase],
    ['UV Light reveals fingerprints and footprints.', () => held('uv') && (S.held.on || S.items.some(i => i.type === 'glowstick'))],
    ['Place a Ghost Writing Book with right-click.', () => S.items.some(i => i.type === 'book' && i.placed)],
    ['Video Camera: ghost orbs only show in night vision. Turn it on.', () => held('camera') && S.held.on],
    ['D.O.T.S. projector: ghosts may walk through the dots.', () => held('dots') && S.held.on],
    ['Open your journal with Tab to tick off evidence.', () => isOpen('journal')],
    ['Hunts: find the closet in the bedroom and hide in it (E).', () => !!S.me.hidden],
    ['Stay hidden — a practice hunt is starting. Listen.', () => S.huntsSeen > 0 && !S.hunting, () => send({ type: 'ph-act', act: 'practice-hunt' })],
    ['Go back to the truck and open the console (M).', () => isOpen('truck')],
    ['Pick the ghost in the journal and press Leave in the truck to finish.', () => S.phase === 'journal'],
  ];
  function tutorial() {
    if (!S || !S.training) { $('tutorial').classList.add('hidden'); return; }
    const step = TUTORIAL[S.tutorialStep];
    if (!step) { $('tutorial').classList.add('hidden'); return; }
    if (step[2] && !step.started) { step.started = true; step[2](); }
    set('tutorial', `<b>Training ${S.tutorialStep + 1}/${TUTORIAL.length}</b> ${esc(step[0])} <button class="btn btn-sm" data-skip>Skip</button>`);
    $('tutorial').classList.remove('hidden');
    if (step[1]()) { S.tutorialStep++; PH.audio.play('beep', { gain: 0.4 }); }
  }

  function bind(state, sendFn) {
    S = state; send = sendFn;
    lastHud = {};
    TUTORIAL.forEach(s => { s.started = false; });
  }

  function bindDom() {
    document.addEventListener('click', e => {
      const b = e.target.closest('button, [data-close]');
      if (!b) return;
      const d = b.dataset;
      if (d.close !== undefined) { close(d.close); if (d.close === 'truck') setWatch(null); return; }
      if (!S) return;
      if (d.tab) { journalTab = d.tab; renderJournal(); }
      else if (d.ev) { const cur = S.journal.evidence[d.ev]; send({ type: 'ph-act', act: 'truck', cmd: 'evidence', ev: d.ev, state: cur === 'found' ? 'no' : cur === 'no' ? null : 'found' }); }
      else if (d.expand) { expanded = expanded === d.expand ? null : d.expand; renderJournal(); }
      else if (d.cross) send({ type: 'ph-act', act: 'truck', cmd: 'cross', id: d.cross, on: !S.journal.crossed[d.cross] });
      else if (d.guess) send({ type: 'ph-act', act: 'truck', cmd: 'guess', id: S.journal.guess === d.guess ? null : d.guess });
      else if (d.phrase) { S.saidPhrase = true; send({ type: 'ph-act', act: 'phrase', id: d.phrase }); }
      else if (d.submit !== undefined) send({ type: 'ph-act', act: 'truck', cmd: 'submit' });
      else if (d.ttab) { truckTab = d.ttab; if (truckTab !== 'cameras') setWatch(null); delete lastHud.truckBody; drawTruck(); }
      else if (d.floor !== undefined) { S.truckFloor = +d.floor; delete lastHud.truckBody; drawTruck(); }
      else if (d.cam) { setWatch(d.cam); delete lastHud.truckBody; drawTruck(); }
      else if (d.rotate) { PH.audio.play('remote', {}); send({ type: 'ph-act', act: 'truck', cmd: 'rotate', id: S.watch, dir: +d.rotate }); }
      else if (d.range) send({ type: 'ph-act', act: 'truck', cmd: 'sensorRange', id: d.range });
      else if (d.leave !== undefined) { PH.audio.play('car_lock', {}); send({ type: 'ph-act', act: 'truck', cmd: 'leave' }); }
      else if (d.choice) { send({ type: 'ph-act', act: 'cursed', id: d.cursed, choice: d.choice }); close('menu'); }
      else if (d.skip !== undefined) S.tutorialStep++;
    });
    $('truck').addEventListener('change', e => { if (e.target.id === 'roomMark' && e.target.value) { send({ type: 'ph-act', act: 'truck', cmd: 'room', id: e.target.value }); e.target.blur(); } });
    // Hovering a ghost lights up its evidence, and hovering evidence lights up the ghosts that can leave it.
    const body = $('journalBody');
    body.addEventListener('mouseover', e => {
      const g = e.target.closest('.ghost[data-gid]'), ev = e.target.closest('.ev[data-ev]');
      const nextGhost = g ? g.dataset.gid : null, nextEv = !g && ev ? ev.dataset.ev : null;
      if (nextGhost === hoverGhost && nextEv === hoverEv) return;
      hoverGhost = nextGhost; hoverEv = nextEv;
      applyHover();
    });
    body.addEventListener('mouseleave', () => { if (hoverGhost || hoverEv) { hoverGhost = hoverEv = null; applyHover(); } });
    $('truck').addEventListener('submit', e => {
      e.preventDefault();
      const input = $('noteInput');
      if (input.value.trim()) send({ type: 'ph-act', act: 'truck', cmd: 'note', text: input.value });
      input.value = ''; input.blur();
    });
    const settings = $('settings');
    settings.addEventListener('input', e => {
      const k = e.target.dataset.pref;
      if (!k) return;
      PH.input.prefs[k] = e.target.type === 'checkbox' ? e.target.checked : +e.target.value;
      if (k === 'volume') PH.audio.setVolume(PH.input.prefs.volume);
      PH.input.save();
    });
    settings.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.key) {
        b.textContent = '…';
        PH.input.on('capture', code => {
          PH.input.off('capture');
          if (code !== 'Escape') { PH.input.keys[b.dataset.key] = code; PH.input.save(); }
          renderSettings();
        });
      } else if (b.hasAttribute('data-reset-keys')) { Object.assign(PH.input.keys, PH.input.DEFAULT_KEYS); PH.input.save(); renderSettings(); }
    });
    $('btnSettings').addEventListener('click', () => { closeAll(); renderSettings(); open('settings'); });
    $('btnSettingsGame').addEventListener('click', () => { closeAll(); renderSettings(); open('settings'); });
    $('btnRules').addEventListener('click', () => { closeAll(); open('rules'); });
  }

  PH.hud = { bind, bindDom, update, tutorial, toast, chat, subtitle, openJournal, openTruck, cursedMenu, openWheel, aimWheel, closeWheel, results, closeAll, isOpen, anyOpen, close };
})(window);
