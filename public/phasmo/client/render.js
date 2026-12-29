/* Canvas renderer: world, lighting, vision cone and fog of war, map memory, night-vision feeds and the truck map. */
(function (root) {
  'use strict';
  const PH = root.PH = root.PH || {};
  const DEG = Math.PI / 180;
  const TAU = Math.PI * 2;

  const PALETTE = ['#3b2f26', '#2f3236', '#36291f', '#2b3138', '#3a3033', '#2c3a33', '#33302a', '#2d2a37'];
  const layer = {};
  function canvas(name, w, h) {
    let c = layer[name];
    if (!c) c = layer[name] = document.createElement('canvas');
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    return c;
  }
  const hashStr = s => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h); };
  const poly = (ctx, pts) => { ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); };

  /* Sight geometry per floor, rebuilt only when doors change. */
  const geoCache = new Map();
  function geometry(state, floor) {
    const key = `${state.map.id}:${state.section}:${floor}`;
    let c = geoCache.get(key);
    if (!c || c.rev !== state.doorsRev) {
      c = PH.mapc.geometry(state.map, floor, state.doors);
      c.rev = state.doorsRev;
      c.lamps = new Map();
      geoCache.set(key, c);
    }
    return c;
  }
  function resetCaches() { geoCache.clear(); for (const k of Object.keys(layer)) delete layer[k]; }

  // ───────────────────────── static world ─────────────────────────
  function roomTiles(state, floor) {
    const key = `tiles:${state.map.id}:${floor}`;
    if (!layer[key]) {
      const m = state.map, fl = m.floors[floor], paths = new Map();
      for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) {
        const r = fl.grid[y * m.w + x];
        if (r < 0) continue;
        if (!paths.has(r)) paths.set(r, new Path2D());
        paths.get(r).rect(x, y, 1.02, 1.02);
      }
      layer[key] = paths;
    }
    return layer[key];
  }

  function drawFurniture(ctx, f) {
    const { x, y, w, h, type } = f;
    const fill = (c, ix = 0) => { ctx.fillStyle = c; ctx.fillRect(x + ix, y + ix, w - ix * 2, h - ix * 2); };
    ctx.lineWidth = 0.05; ctx.strokeStyle = '#140f0c';
    switch (type) {
      case 'bed': case 'bunk': fill('#4a5468'); ctx.fillStyle = '#b9bccb'; if (w >= h) ctx.fillRect(x + 0.08, y + 0.1, w * 0.22, h - 0.2); else ctx.fillRect(x + 0.1, y + 0.08, w - 0.2, h * 0.22); break;
      case 'sofa': fill('#5a3540'); fill('#6e4250', 0.12); break;
      case 'table': case 'desk': case 'bench': case 'pew': case 'dresser': fill('#5c4330'); fill('#6b4f39', 0.08); break;
      case 'shelf': fill('#43301f'); for (let i = 0; i < Math.floor(Math.max(w, h) / 0.2); i++) { ctx.fillStyle = ['#7a3b3b', '#3b5a7a', '#6b6b35'][i % 3]; if (w > h) ctx.fillRect(x + 0.05 + i * 0.2, y + 0.06, 0.12, h - 0.12); else ctx.fillRect(x + 0.06, y + 0.05 + i * 0.2, w - 0.12, 0.12); } break;
      case 'counter': case 'stove': fill('#6d6f74'); if (type === 'stove') { ctx.fillStyle = '#1d1d20'; for (const [dx, dy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) { ctx.beginPath(); ctx.arc(x + w * dx, y + h * dy, 0.09, 0, TAU); ctx.fill(); } } break;
      case 'fridge': fill('#aeb6bd'); break;
      case 'sink': case 'toilet': fill('#cfd6da'); ctx.fillStyle = '#5b7a86'; ctx.beginPath(); ctx.ellipse(x + w / 2, y + h / 2, w * 0.3, h * 0.3, 0, 0, TAU); ctx.fill(); break;
      case 'tub': fill('#cfd6da'); fill('#8fa9b3', 0.15); break;
      case 'tv': fill('#111216'); break;
      case 'piano': fill('#141112'); ctx.fillStyle = '#ddd'; ctx.fillRect(x + 0.1, y + h - 0.18, w - 0.2, 0.12); break;
      case 'crate': fill('#6d5132'); ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + w, y + h); ctx.moveTo(x + w, y); ctx.lineTo(x, y + h); ctx.stroke(); break;
      case 'barrel': ctx.fillStyle = '#5d4327'; ctx.beginPath(); ctx.arc(x + w / 2, y + h / 2, w / 2, 0, TAU); ctx.fill(); ctx.stroke(); break;
      case 'lockers': case 'locker': fill('#3f5162'); ctx.strokeStyle = '#17222d'; ctx.strokeRect(x + 0.05, y + 0.05, w - 0.1, h - 0.1); break;
      case 'closet': fill('#3d2a1c'); ctx.strokeStyle = '#8a6a48'; ctx.strokeRect(x + 0.06, y + 0.06, w - 0.12, h - 0.12); ctx.beginPath(); ctx.moveTo(x + w / 2, y + 0.06); ctx.lineTo(x + w / 2, y + h - 0.06); ctx.stroke(); break;
      case 'board': fill('#22403a'); break;
      case 'rug': ctx.fillStyle = 'rgba(120,45,55,.45)'; ctx.fillRect(x, y, w, h); ctx.strokeStyle = 'rgba(210,170,110,.4)'; ctx.strokeRect(x + 0.12, y + 0.12, w - 0.24, h - 0.24); return;
      case 'tree': ctx.fillStyle = '#1f3a24'; for (const [dx, dy, r] of [[0.5, 0.5, 0.62], [0.25, 0.35, 0.35], [0.75, 0.65, 0.38]]) { ctx.beginPath(); ctx.arc(x + w * dx, y + h * dy, r * w, 0, TAU); ctx.fill(); } return;
      case 'car': fill('#31445c'); ctx.fillStyle = '#10141c'; ctx.fillRect(x + 0.2, y + h * 0.22, w - 0.4, h * 0.22); ctx.fillRect(x + 0.2, y + h * 0.68, w - 0.4, h * 0.12); break;
      case 'stall': ctx.strokeStyle = '#6b4a2a'; ctx.lineWidth = 0.12; ctx.strokeRect(x, y, w, h); return;
      default: fill('#4c4036');
    }
    ctx.strokeStyle = '#140f0c'; ctx.lineWidth = 0.05; ctx.strokeRect(x, y, w, h);
  }

  function drawStatic(ctx, state, floor) {
    const m = state.map, fl = m.floors[floor];
    for (const [ri, path] of roomTiles(state, floor)) {
      const r = m.rooms[ri];
      ctx.fillStyle = r.truck ? '#1b2230' : r.outdoor ? (r.color || '#1f2b1e') : PALETTE[hashStr(r.id) % PALETTE.length];
      ctx.fill(path);
      ctx.save(); ctx.clip(path);
      ctx.strokeStyle = r.outdoor ? 'rgba(255,255,255,.025)' : 'rgba(0,0,0,.28)'; ctx.lineWidth = 0.03;
      const wood = !r.outdoor && hashStr(r.id) % 3 === 0;
      ctx.beginPath();
      for (let x = r.x; x <= r.x + r.w; x += wood ? 0.5 : 1) { ctx.moveTo(x, r.y); ctx.lineTo(x, r.y + r.h); }
      if (!wood) for (let y = r.y; y <= r.y + r.h; y++) { ctx.moveTo(r.x, y); ctx.lineTo(r.x + r.w, y); }
      ctx.stroke();
      ctx.restore();
    }
    for (const f of fl.furniture) drawFurniture(ctx, f);
    const tr = m.truck;
    if (tr.floor === floor) {
      ctx.strokeStyle = '#5b6b85'; ctx.lineWidth = 0.18; ctx.strokeRect(tr.x, tr.y, tr.w, tr.h);
      ctx.fillStyle = '#0e1420'; ctx.fillRect(tr.x + 0.3, tr.y + 0.2, tr.w - 0.6, 0.6);
      ctx.fillStyle = '#2dd4bf'; ctx.fillRect(tr.x + 0.45, tr.y + 0.32, 0.6, 0.35); ctx.fillRect(tr.x + 1.2, tr.y + 0.32, 0.6, 0.35);
    }
    for (const s of m.stairs) {
      for (const [a, b] of [[s.a, s.b], [s.b, s.a]]) {
        if (a.floor !== floor) continue;
        // A real staircase footprint (1.3 × 1.9 m) rather than a single tile, so it reads as stairs.
        const up = m.floors[b.floor].level > fl.level;
        ctx.fillStyle = '#2b2118'; ctx.fillRect(a.x - 0.65, a.y - 0.95, 1.3, 1.9);
        ctx.fillStyle = '#6b5440';
        for (let i = 0; i < 8; i++) ctx.fillRect(a.x - 0.6, a.y - 0.9 + i * 0.23, 1.2, 0.14);
        ctx.strokeStyle = '#140f0c'; ctx.lineWidth = 0.05; ctx.strokeRect(a.x - 0.65, a.y - 0.95, 1.3, 1.9);
        ctx.fillStyle = '#e8d9b8'; ctx.font = '700 0.7px Inter'; ctx.textAlign = 'center';
        ctx.fillText(up ? '▲' : '▼', a.x, a.y + 0.25);
      }
    }
    for (const s of state.map.sinks) if (s.floor === floor && state.sinks.some(d => Math.abs(d.x - s.x) < 0.1 && Math.abs(d.y - s.y) < 0.1)) { ctx.fillStyle = 'rgba(90,70,30,.85)'; ctx.beginPath(); ctx.arc(s.x, s.y, 0.18, 0, TAU); ctx.fill(); }
  }

  function drawWalls(ctx, state, floor, color) {
    const fl = state.map.floors[floor];
    ctx.lineCap = 'round';
    ctx.strokeStyle = color || '#0b0a0f'; ctx.lineWidth = 0.2;
    ctx.beginPath(); for (const s of fl.walls) { ctx.moveTo(s.x1, s.y1); ctx.lineTo(s.x2, s.y2); } ctx.stroke();
    if (!color) {
      ctx.strokeStyle = '#5d5468'; ctx.lineWidth = 0.05;
      ctx.beginPath(); for (const s of fl.walls) { ctx.moveTo(s.x1, s.y1); ctx.lineTo(s.x2, s.y2); } ctx.stroke();
      ctx.strokeStyle = '#3a3344'; ctx.lineWidth = 0.08; ctx.setLineDash([0.3, 0.2]);
      ctx.beginPath(); for (const s of fl.fenceSegs) { ctx.moveTo(s.x1, s.y1); ctx.lineTo(s.x2, s.y2); } ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.strokeStyle = color || '#7dd3fc'; ctx.lineWidth = 0.09;
    ctx.beginPath(); for (const s of fl.glass) { ctx.moveTo(s.x1, s.y1); ctx.lineTo(s.x2, s.y2); } ctx.stroke();
  }

  function drawDoors(ctx, state, floor) {
    for (const d of state.map.doors) {
      if (d.floor !== floor) continue;
      const open = !d.locked && state.doors[d.id];
      ctx.strokeStyle = d.exterior ? '#8b5a2b' : '#9b7a52'; ctx.lineWidth = 0.16; ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.moveTo(d.seg.x1, d.seg.y1);
      if (open) ctx.lineTo(d.horiz ? d.seg.x1 : d.seg.x1 + 0.9, d.horiz ? d.seg.y1 + 0.9 : d.seg.y1);
      else ctx.lineTo(d.seg.x2, d.seg.y2);
      ctx.stroke();
      if (d.locked || (state.lockdown && d.exterior)) { ctx.fillStyle = '#ef4444'; ctx.beginPath(); ctx.arc(d.x, d.y, 0.09, 0, TAU); ctx.fill(); }
    }
  }

  function drawSwitches(ctx, state, floor) {
    for (const s of state.map.switches) {
      if (s.floor !== floor) continue;
      ctx.fillStyle = '#d6d3d1'; ctx.fillRect(s.x - 0.08, s.y - 0.1, 0.16, 0.2);
      ctx.fillStyle = state.switches.has(s.id) ? '#fde047' : '#57534e'; ctx.fillRect(s.x - 0.04, s.y - (state.switches.has(s.id) ? 0.08 : 0), 0.08, 0.08);
    }
    const f = state.fuse;
    if (f && f.floor === floor) {
      ctx.fillStyle = '#525a63'; ctx.fillRect(f.x - 0.28, f.y - 0.18, 0.56, 0.36);
      ctx.fillStyle = f.state === 'on' ? '#4ade80' : f.state === 'broken' ? '#ef4444' : '#facc15'; ctx.fillRect(f.x - 0.06, f.y - 0.06, 0.12, 0.12);
    }
  }

  // ───────────────────────── entities ─────────────────────────
  function drawItem(ctx, it, t) {
    ctx.save(); ctx.translate(it.x, it.y); ctx.rotate(it.rot || 0);
    const box = (c, w, h) => { ctx.fillStyle = c; ctx.fillRect(-w / 2, -h / 2, w, h); ctx.strokeStyle = '#000'; ctx.lineWidth = 0.03; ctx.strokeRect(-w / 2, -h / 2, w, h); };
    const dot = (c, x, y, r) => { ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill(); };
    switch (it.type) {
      case 'flashlight': box('#374151', 0.34, 0.13); dot(it.on ? '#fef9c3' : '#9ca3af', 0.18, 0, 0.07); break;
      case 'emf': box('#334155', 0.3, 0.18); dot('#22c55e', 0.06, 0, 0.035); break;
      case 'spiritbox': box('#1f2937', 0.28, 0.22); dot(it.on ? '#f87171' : '#6b7280', 0, 0, 0.05); break;
      case 'uv': box('#4c1d95', 0.3, 0.12); break;
      case 'thermometer': box('#e5e7eb', 0.3, 0.09); dot('#ef4444', -0.12, 0, 0.04); break;
      case 'camera': box('#111827', 0.32, 0.24); dot(it.on && it.placed ? '#ef4444' : '#60a5fa', 0.16, 0, 0.07); break;
      case 'book':
        box('#7c2d12', 0.46, 0.34); ctx.fillStyle = '#f5f0e1'; ctx.fillRect(-0.2, -0.14, 0.4, 0.28);
        if (it.written) { ctx.rotate(-(it.rot || 0)); ctx.fillStyle = '#1c1917'; ctx.font = '0.14px Inter'; ctx.textAlign = 'center'; ctx.fillText(it.written, 0, 0.05); }
        break;
      case 'dots': box('#14532d', 0.26, 0.18); dot('#4ade80', 0.1, 0, 0.05); break;
      case 'crucifix': box('#d4a84f', 0.09, 0.4); ctx.translate(0, -0.07); box('#d4a84f', 0.26, 0.09); break;
      case 'firelight':
        box('#e7e5e4', 0.12, 0.2);
        if (it.on) { dot(`rgba(251,146,60,${0.8 + 0.2 * Math.sin(t * 17)})`, 0, -0.16, 0.08); dot('#fef08a', 0, -0.15, 0.04); }
        break;
      case 'headgear': dot('#52525b', 0, 0, 0.16); dot('#60a5fa', 0.1, 0, 0.05); break;
      case 'igniter': box('#b91c1c', 0.14, 0.2); break;
      case 'incense': box('#a8a29e', 0.3, 0.05); dot('#fb923c', 0.16, 0, 0.03); break;
      case 'motion': box('#e5e7eb', 0.22, 0.16); dot(it.lit ? '#f87171' : '#475569', 0.04, 0, 0.05); break;
      case 'parabolic': ctx.strokeStyle = '#cbd5e1'; ctx.lineWidth = 0.07; ctx.beginPath(); ctx.arc(0, 0, 0.2, -1.2, 1.2); ctx.stroke(); box('#334155', 0.2, 0.08); break;
      case 'photo': box('#27272a', 0.26, 0.2); dot('#94a3b8', 0.04, 0, 0.06); break;
      case 'salt': box('#e5e5e5', 0.16, 0.24); break;
      case 'meds': box('#f97316', 0.16, 0.22); ctx.fillStyle = '#fff'; ctx.fillRect(-0.08, -0.14, 0.16, 0.06); break;
      case 'recorder': box('#1e293b', 0.28, 0.14); dot('#ef4444', 0.08, 0, 0.035); break;
      case 'soundsensor': dot('#475569', 0, 0, 0.18); dot('#38bdf8', 0, 0, 0.07); break;
      case 'tripod': ctx.strokeStyle = '#94a3b8'; ctx.lineWidth = 0.05; ctx.beginPath(); for (let i = 0; i < 3; i++) { ctx.moveTo(0, 0); ctx.lineTo(Math.cos(i * 2.1) * 0.3, Math.sin(i * 2.1) * 0.3); } ctx.stroke(); break;
      case 'glowstick': box('#a855f7', 0.32, 0.07); break;
      default: box('#9ca3af', 0.2, 0.2);
    }
    ctx.restore();
  }

  function drawProps(ctx, state, floor) {
    for (const p of state.map.props) {
      if (p.floor !== floor) continue;
      ctx.fillStyle = { cup: '#d6d3d1', book: '#7f1d1d', toy: '#2563eb', can: '#a3a3a3', plate: '#f5f5f4', bottle: '#166534', frame: '#a16207', shoe: '#44403c' }[p.type];
      ctx.beginPath(); ctx.arc(p.x, p.y, 0.09, 0, TAU); ctx.fill();
    }
  }

  function drawPlayer(ctx, p, color, index, name, prefs) {
    ctx.save(); ctx.translate(p.x, p.y);
    ctx.save(); ctx.rotate(p.a || 0);
    const s = p.crouch ? 0.82 : 1;
    ctx.fillStyle = '#1f2430'; ctx.beginPath(); ctx.ellipse(-0.02, 0, 0.2 * s, 0.31 * s, 0, 0, TAU); ctx.fill();
    ctx.strokeStyle = color; ctx.lineWidth = 0.09; ctx.stroke();
    ctx.fillStyle = '#d8b89a'; ctx.beginPath(); ctx.arc(0.04, 0, 0.16 * s, 0, TAU); ctx.fill();
    ctx.fillStyle = color; ctx.beginPath(); ctx.arc(0, 0, 0.14 * s, Math.PI * 0.55, Math.PI * 1.45); ctx.fill();
    ctx.restore();
    if (prefs.colorblind) {
      ctx.fillStyle = '#fff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 0.03;
      const sides = 3 + (index % 4);
      ctx.beginPath(); for (let i = 0; i < sides; i++) { const a = -Math.PI / 2 + i * TAU / sides; ctx.lineTo(Math.cos(a) * 0.13, -0.5 + Math.sin(a) * 0.13); } ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    if (name) { ctx.fillStyle = color; ctx.font = '600 0.26px Inter'; ctx.textAlign = 'center'; ctx.fillText(name, 0, prefs.colorblind ? -0.72 : -0.45); }
    ctx.restore();
  }

  function drawBody(ctx, b) {
    ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(hashStr(b.id) % 6);
    ctx.fillStyle = 'rgba(90,0,0,.6)'; ctx.beginPath(); ctx.ellipse(0.1, 0.05, 0.6, 0.42, 0, 0, TAU); ctx.fill();
    ctx.fillStyle = '#1f2430'; ctx.fillRect(-0.45, -0.18, 0.75, 0.36);
    ctx.strokeStyle = b.color; ctx.lineWidth = 0.07; ctx.strokeRect(-0.45, -0.18, 0.75, 0.36);
    ctx.fillStyle = '#b9a39a'; ctx.beginPath(); ctx.arc(0.45, 0, 0.16, 0, TAU); ctx.fill();
    ctx.restore();
  }

  function drawGhost(ctx, g, t, prefs) {
    ctx.save(); ctx.translate(g.x, g.y);
    const jitter = g.hunting ? Math.sin(t * 43) * 0.03 : 0;
    ctx.globalAlpha = Math.max(0, Math.min(1, g.alpha * (prefs.noJumpscare ? 0.55 : 1) * (0.8 + 0.2 * Math.sin(t * 11))));
    if (g.form === 'mist') {
      for (let i = 0; i < 9; i++) {
        const a = i * 0.7 + t * (0.6 + i * 0.05);
        ctx.fillStyle = 'rgba(200,215,235,.28)';
        ctx.beginPath(); ctx.arc(Math.cos(a) * 0.3, Math.sin(a * 1.3) * 0.3, 0.22 + (i % 3) * 0.08, 0, TAU); ctx.fill();
      }
    } else {
      ctx.rotate(g.a || 0); ctx.translate(jitter, 0);
      ctx.fillStyle = g.form === 'shadow' ? '#05050a' : '#dbe4ee';
      ctx.beginPath(); ctx.moveTo(0.22, -0.3); ctx.quadraticCurveTo(-0.1, -0.42, -0.75 - Math.sin(t * 5) * 0.08, 0); ctx.quadraticCurveTo(-0.1, 0.42, 0.22, 0.3); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.arc(0.14, 0, 0.21, 0, TAU); ctx.fill();
      if (g.form === 'shift') for (let i = 0; i < 4; i++) { ctx.fillRect(-0.3, -0.6 + i * 0.38, 0.5, 0.06); }
      ctx.fillStyle = g.form === 'shadow' ? '#7f1d1d' : '#111';
      ctx.beginPath(); ctx.arc(0.24, -0.08, 0.04, 0, TAU); ctx.arc(0.24, 0.08, 0.04, 0, TAU); ctx.fill();
    }
    ctx.restore();
  }

  function drawCursed(ctx, c, t) {
    ctx.save(); ctx.translate(c.x, c.y);
    if (c.broken) ctx.globalAlpha = 0.45;
    if (c.type === 'circle') {
      ctx.strokeStyle = '#b91c1c'; ctx.lineWidth = 0.07; ctx.beginPath(); ctx.arc(0, 0, 0.7, 0, TAU); ctx.stroke();
      ctx.beginPath(); for (let i = 0; i <= 5; i++) { const a = i * TAU * 2 / 5 - Math.PI / 2; ctx.lineTo(Math.cos(a) * 0.7, Math.sin(a) * 0.7); } ctx.stroke();
    } else if (c.type === 'mirror') { ctx.fillStyle = '#a16207'; ctx.beginPath(); ctx.ellipse(0, 0, 0.22, 0.28, 0, 0, TAU); ctx.fill(); ctx.fillStyle = '#bae6fd'; ctx.beginPath(); ctx.ellipse(0, 0, 0.16, 0.22, 0, 0, TAU); ctx.fill(); }
    else if (c.type === 'ouija') { ctx.fillStyle = '#b08968'; ctx.fillRect(-0.35, -0.24, 0.7, 0.48); ctx.fillStyle = '#3f2a14'; ctx.font = '0.16px serif'; ctx.textAlign = 'center'; ctx.fillText('YES  NO', 0, -0.05); ctx.fillText('ABCDEF', 0, 0.13); }
    else if (c.type === 'paw') { ctx.fillStyle = '#6b4423'; ctx.beginPath(); ctx.arc(0, 0.05, 0.16, 0, TAU); for (let i = 0; i < 4; i++) ctx.arc(-0.15 + i * 0.1, -0.14, 0.05, 0, TAU); ctx.fill(); }
    else if (c.type === 'musicbox') { ctx.fillStyle = '#7c2d12'; ctx.fillRect(-0.2, -0.15, 0.4, 0.3); ctx.fillStyle = '#fde68a'; ctx.font = '0.25px serif'; ctx.textAlign = 'center'; ctx.fillText(c.playing ? (Math.sin(t * 6) > 0 ? '♪' : '♫') : '♪', 0, 0.09); }
    else if (c.type === 'tarot') { for (let i = 0; i < 3; i++) { ctx.fillStyle = '#4c1d95'; ctx.fillRect(-0.18 + i * 0.07, -0.2 + i * 0.03, 0.22, 0.34); ctx.strokeStyle = '#fde68a'; ctx.lineWidth = 0.02; ctx.strokeRect(-0.18 + i * 0.07, -0.2 + i * 0.03, 0.22, 0.34); } }
    else { ctx.fillStyle = '#a8917a'; ctx.beginPath(); ctx.arc(0, -0.15, 0.11, 0, TAU); ctx.fill(); ctx.fillRect(-0.09, -0.06, 0.18, 0.28); ctx.fillRect(-0.24, 0, 0.48, 0.07); for (let i = 0; i < (c.uses || 0); i++) { ctx.fillStyle = '#e5e7eb'; ctx.fillRect(-0.1 + (i % 4) * 0.06, -0.05 + Math.floor(i / 4) * 0.08, 0.02, 0.09); } }
    ctx.restore();
  }

  function drawSalt(ctx, s) {
    ctx.save(); ctx.translate(s.x, s.y); ctx.rotate(s.rot);
    let h = 7;
    for (let i = 0; i < 60 * s.size; i++) {
      h = (h * 73 + 41) % 997;
      const x = (h / 997 - 0.5) * s.size, y = (((h * 31) % 101) / 101 - 0.5) * 0.28;
      if (s.stepped && Math.abs(x) < 0.16 && Math.abs(y) < 0.1) continue;
      ctx.fillStyle = '#e7e5e4'; ctx.fillRect(x, y, 0.045, 0.045);
    }
    ctx.restore();
  }

  function printShape(ctx, p) {
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
    ctx.beginPath();
    if (p.kind === 'foot') { ctx.ellipse(0, 0, 0.13, 0.07, 0, 0, TAU); ctx.ellipse(0.15, 0, 0.05, 0.05, 0, 0, TAU); }
    else {
      ctx.ellipse(0, 0.04, 0.09, 0.1, 0, 0, TAU);
      const fingers = p.odd ? 6 : 4;
      for (let i = 0; i < fingers; i++) { const x = -0.1 + i * 0.2 / (fingers - 1); ctx.moveTo(x + 0.022, -0.1); ctx.ellipse(x, -0.1, 0.022, 0.065, 0, 0, TAU); }
      ctx.moveTo(0.14, 0.03); ctx.ellipse(0.13, 0.03, 0.05, 0.022, -0.5, 0, TAU);
    }
    ctx.fill(); ctx.restore();
  }

  function dotsSources(state) {
    const out = [];
    const tiers = PH.equipment.BY_ID.dots.tiers;
    const me = state.me, held = state.held;
    if (held && held.type === 'dots' && held.on && tiers[held.tier - 1].mode === 'pen' && me.alive) out.push({ x: state.pred.x, y: state.pred.y, rot: state.aim, fov: tiers[0].fov, range: tiers[0].range });
    for (const p of state.team.values()) if (p.x !== undefined && p.floor === state.viewFloor && p.held === 'dots' && p.on && p.tier === 1) out.push({ x: p.x, y: p.y, rot: p.a, fov: tiers[0].fov, range: tiers[0].range });
    for (const it of state.items) {
      if (it.type !== 'dots' || !it.placed || !it.on || it.floor !== state.viewFloor) continue;
      const tp = tiers[it.tier - 1];
      if (tp.mode === 'area') out.push({ x: it.x, y: it.y, rot: 0, fov: 359.9, range: tp.range });
      else out.push({ x: it.x, y: it.y, rot: it.rot + (tp.mode === 'scan' ? Math.sin(state.serverT * 0.7) * 0.9 : 0), fov: tp.fov || 30, range: tp.range });
    }
    return out;
  }

  // ───────────────────────── lighting & vision ─────────────────────────
  function myBeam(state) {
    const me = state.me;
    if (!me.alive || me.hidden) return null;
    let best = null;
    if (me.flash && state.settings.flashlights === 'on') {
      for (const it of me.inv) {
        if (!it || it.type !== 'flashlight') continue;
        const tp = PH.equipment.BY_ID.flashlight.tiers[it.tier - 1];
        if (!best || tp.intensity > best.intensity) best = tp;
      }
    }
    if (!best && me.head && me.head.on && PH.equipment.BY_ID.headgear.tiers[me.head.tier - 1].mode === 'led') best = PH.equipment.BY_ID.headgear.tiers[1];
    return best;
  }

  const nightVision = state => !!(state.me.head && state.me.head.on && PH.equipment.BY_ID.headgear.tiers[state.me.head.tier - 1].mode === 'nv');

  function radial(ctx, x, y, r, a0, mid) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(255,255,255,${a0})`);
    g.addColorStop(mid || 0.55, `rgba(255,255,255,${a0 * 0.75})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    return g;
  }

  function drawCone(ctx, geo, x, y, aim, fovDeg, range, alpha) {
    const pts = PH.geom.visibility(geo.sight, x, y, aim, fovDeg * DEG, range);
    ctx.save(); poly(ctx, pts); ctx.clip();
    ctx.fillStyle = radial(ctx, x, y, range, alpha, 0.6);
    ctx.fillRect(x - range, y - range, range * 2, range * 2);
    ctx.restore();
  }

  function drawPoint(ctx, geo, x, y, range, alpha) {
    const pts = PH.geom.visibility(geo.sight, x, y, 0, TAU, range);
    ctx.save(); poly(ctx, pts); ctx.clip();
    ctx.fillStyle = radial(ctx, x, y, range, alpha, 0.5);
    ctx.fillRect(x - range, y - range, range * 2, range * 2);
    ctx.restore();
  }

  function flickerAmount(state, x, y) {
    const prefs = PH.input.prefs;
    for (const e of state.effects) if (e.kind === 'flicker' && e.floor === state.viewFloor && Math.hypot(e.x - x, e.y - y) <= e.radius) return 1 - prefs.flicker * (Math.random() < 0.5 ? 0.85 : 0.1);
    return 1;
  }

  /* Flashlight brightness on screen: even the dim tier should clearly light what it hits. */
  const beamAlpha = i => 0.55 + 0.45 * i;

  function lightLayer(ctx, state, geo, view) {
    const floor = state.viewFloor, m = state.map;
    const weather = PH.misc.WEATHER[state.weather];
    const t = state.time;
    ctx.save(); view(ctx);
    ctx.globalCompositeOperation = 'lighter';
    const tiles = roomTiles(state, floor);
    for (const [ri, path] of tiles) {
      const r = m.rooms[ri];
      if (r.outdoor || r.truck) { ctx.fillStyle = `rgba(255,255,255,${r.truck ? 0.55 : weather.moon})`; ctx.fill(path); }
      else if (state.lights.has(ri)) { ctx.fillStyle = `rgba(255,255,255,${0.42 * flickerAmount(state, r.cx, r.cy)})`; ctx.fill(path); }
    }
    for (const l of m.lights) {
      if (l.floor !== floor || !state.lights.has(l.room)) continue;
      const r = m.rooms[l.room];
      drawPoint(ctx, geo, l.x, l.y, Math.max(r.w, r.h) * 0.7 + 3, 0.75 * flickerAmount(state, l.x, l.y));
    }
    for (const l of m.lamps) if (l.floor === floor) drawPoint(ctx, geo, l.x, l.y, 5, 0.5);
    for (const it of state.items) {
      if (it.floor !== floor) continue;
      if (it.type === 'firelight' && it.on) drawPoint(ctx, geo, it.x, it.y, (it.radius || 2) + 1.5, (0.75 + 0.06 * Math.sin(t * 13 + it.x)) * flickerAmount(state, it.x, it.y));
      else if (it.type === 'glowstick') drawPoint(ctx, geo, it.x, it.y, 3.5, 0.5);
      else if (it.type === 'flashlight' && it.on && !it.holder) { const tp = PH.equipment.BY_ID.flashlight.tiers[it.tier - 1]; drawCone(ctx, geo, it.x, it.y, it.rot, tp.fov, tp.range, beamAlpha(tp.intensity) * flickerAmount(state, it.x, it.y)); }
      else if (it.type === 'motion' && it.lit) drawPoint(ctx, geo, it.x, it.y, 2, 0.7);
      else if (it.type === 'camera' && it.on && it.placed) drawPoint(ctx, geo, it.x, it.y, 0.7, 0.4);
    }
    for (const p of state.team.values()) {
      if (p.x === undefined || p.floor !== floor) continue;
      drawPoint(ctx, geo, p.x, p.y, 1.2, 0.3);
      if (p.beam) drawCone(ctx, geo, p.x, p.y, p.a, p.beam[0], p.beam[1], beamAlpha(p.beam[2]) * flickerAmount(state, p.x, p.y));
    }
    if (state.me.alive) {
      const glitch = state.me.glitch ? 1 - PH.input.prefs.flicker * (Math.random() < 0.45 ? 0.9 : 0.15) : 1;
      drawPoint(ctx, geo, state.pred.x, state.pred.y, 1.3, 0.3);
      const beam = myBeam(state);
      if (beam) drawCone(ctx, geo, state.pred.x, state.pred.y, state.aim, beam.fov, beam.range, beamAlpha(beam.intensity) * glitch * flickerAmount(state, state.pred.x, state.pred.y));
      const held = state.held;
      if (held && held.type === 'uv' && held.on) { const tp = PH.equipment.BY_ID.uv.tiers[held.tier - 1]; drawCone(ctx, geo, state.pred.x, state.pred.y, state.aim, tp.fov || 30, tp.range, 0.3 * glitch); }
    }
    if (state.thunder > 0) { ctx.fillStyle = `rgba(255,255,255,${state.thunder * 0.5})`; for (const [ri, path] of tiles) if (m.rooms[ri].outdoor) ctx.fill(path); }
    ctx.restore();
  }

  function visionPolygons(state, geo) {
    const sanity = state.me.sanity;
    const fov = sanity < 50 ? 100 - (50 - sanity) * 0.6 : 100;
    const range = state.weather === 'windy' ? 15 : 16;
    return {
      cone: PH.geom.visibility(geo.sight, state.pred.x, state.pred.y, state.aim, fov * DEG, range),
      aware: PH.geom.visibility(geo.sight, state.pred.x, state.pred.y, 0, TAU, PH.misc.TUNING.awareness),
    };
  }

  // ───────────────────────── map memory ─────────────────────────
  const MEM_SCALE = 8;
  function remember(state, floor, vis) {
    const m = state.map;
    const c = canvas(`mem:${floor}`, m.w * MEM_SCALE, m.h * MEM_SCALE);
    const ctx = c.getContext('2d');
    ctx.save(); ctx.scale(MEM_SCALE, MEM_SCALE); ctx.fillStyle = '#fff';
    poly(ctx, vis.cone); ctx.fill(); poly(ctx, vis.aware); ctx.fill(); ctx.restore();
  }
  function memoryLayer(state, floor) {
    const m = state.map;
    const key = `memview:${floor}`;
    const c = canvas(key, m.w * MEM_SCALE * 2, m.h * MEM_SCALE * 2);
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.save(); ctx.scale(MEM_SCALE * 2, MEM_SCALE * 2);
    if (state.mapMemory === 'full') drawStatic(ctx, state, floor);
    drawWalls(ctx, state, floor, '#8b93b8');
    ctx.globalCompositeOperation = 'destination-in';
    const mem = canvas(`mem:${floor}`, m.w * MEM_SCALE, m.h * MEM_SCALE);
    ctx.drawImage(mem, 0, 0, m.w, m.h);
    ctx.restore();
    return c;
  }

  // ───────────────────────── particles ─────────────────────────
  const particles = [];
  function weatherParticles(ctx, state, dt) {
    const w = PH.misc.WEATHER[state.weather];
    const rate = (w.rain || 0) * 420 + (w.snow || 0) * 160;
    for (let i = 0; i < rate * dt; i++) particles.push({ x: state.cam.x + (Math.random() - 0.5) * 26, y: state.cam.y + (Math.random() - 0.5) * 18, life: w.snow ? 2.5 : 0.35, snow: !!w.snow });
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life -= dt;
      p.x += (p.snow ? Math.sin(p.life * 3) * 0.3 : 2) * dt;
      p.y += (p.snow ? 0.6 : 9) * dt;
      if (p.life <= 0 || particles.length > 900) { particles.splice(i, 1); continue; }
      const room = state.map.roomAt(state.viewFloor, p.x, p.y);
      if (!room || !room.outdoor) continue;
      ctx.fillStyle = p.snow ? 'rgba(226,232,240,.5)' : 'rgba(147,197,253,.35)';
      ctx.fillRect(p.x, p.y, p.snow ? 0.06 : 0.025, p.snow ? 0.06 : 0.35);
    }
  }

  let grain = null;
  function grainTile() {
    if (grain) return grain;
    grain = document.createElement('canvas'); grain.width = grain.height = 128;
    const g = grain.getContext('2d'), img = g.createImageData(128, 128);
    for (let i = 0; i < img.data.length; i += 4) { const v = Math.random() * 255; img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255; }
    g.putImageData(img, 0, 0);
    return grain;
  }

  // ───────────────────────── main frame ─────────────────────────
  function frame(main, state, dt) {
    const ctx = main.getContext('2d');
    const W = main.width, H = main.height;
    const prefs = PH.input.prefs;
    const spectate = !state.me.alive;
    const floor = state.viewFloor;
    const scale = Math.max(24, Math.min(W / 19, H / 13)) * (spectate ? 0.8 : 1);
    state.scale = scale;
    const shake = state.shake > 0 ? state.shake * prefs.shake * 9 : 0;
    const ox = W / 2 - state.cam.x * scale + (Math.random() - 0.5) * shake;
    const oy = H / 2 - state.cam.y * scale + (Math.random() - 0.5) * shake;
    state.offset = [ox, oy];
    const view = c => c.setTransform(scale, 0, 0, scale, ox, oy);
    const geo = geometry(state, floor);
    const t = state.time;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#050508'; ctx.fillRect(0, 0, W, H);
    ctx.save(); view(ctx);
    drawStatic(ctx, state, floor);
    drawProps(ctx, state, floor);
    drawWalls(ctx, state, floor);
    drawDoors(ctx, state, floor);
    drawSwitches(ctx, state, floor);
    for (const s of state.salt) if (s.floor === floor) drawSalt(ctx, s);
    for (const b of state.bodies) if (b.floor === floor) drawBody(ctx, b);
    for (const c of state.cursed) if (c.floor === floor) drawCursed(ctx, c, t);
    if (state.bone && state.bone.floor === floor) { ctx.fillStyle = '#e7e5d8'; ctx.save(); ctx.translate(state.bone.x, state.bone.y); ctx.rotate(0.6); ctx.fillRect(-0.14, -0.035, 0.28, 0.07); for (const x of [-0.14, 0.14]) { ctx.beginPath(); ctx.arc(x, -0.04, 0.045, 0, TAU); ctx.arc(x, 0.04, 0.045, 0, TAU); ctx.fill(); } ctx.restore(); }
    for (const it of state.items) if (it.floor === floor) drawItem(ctx, it, t);
    let idx = 0;
    for (const p of state.team.values()) {
      const i = state.rosterIndex.get(p.id) || idx++;
      if (p.x !== undefined && p.floor === floor && p.alive && !p.hidden) drawPlayer(ctx, p, p.color, i, p.name, prefs);
    }
    if (state.me.alive && !state.me.hidden) drawPlayer(ctx, { x: state.pred.x, y: state.pred.y, a: state.aim, crouch: state.crouch }, state.color, state.rosterIndex.get(state.myId) || 0, null, prefs);
    if (state.ghost && state.ghost.floor === floor) drawGhost(ctx, state.ghost, t, prefs);
    for (const h of state.hallucinations) if (h.floor === floor) drawGhost(ctx, h, t, prefs);
    ctx.restore();

    // Darkness, punched by (lights ∩ vision) plus faint ambient and awareness.
    const vis = spectate ? null : visionPolygons(state, geo);
    const light = canvas('light', W, H), lctx = light.getContext('2d');
    lctx.setTransform(1, 0, 0, 1, 0, 0); lctx.clearRect(0, 0, W, H);
    lightLayer(lctx, state, geo, view);
    const dark = canvas('dark', W, H), dctx = dark.getContext('2d');
    dctx.setTransform(1, 0, 0, 1, 0, 0); dctx.globalCompositeOperation = 'source-over'; dctx.clearRect(0, 0, W, H);
    dctx.fillStyle = `rgba(3,3,8,${spectate ? 0.45 : Math.max(0.8, 0.985 - prefs.brightness * 0.12)})`;
    dctx.fillRect(0, 0, W, H);
    if (vis) {
      const mask = canvas('mask', W, H), mctx = mask.getContext('2d');
      mctx.setTransform(1, 0, 0, 1, 0, 0); mctx.clearRect(0, 0, W, H);
      view(mctx); mctx.fillStyle = '#fff'; poly(mctx, vis.cone); mctx.fill(); poly(mctx, vis.aware); mctx.fill();
      lctx.setTransform(1, 0, 0, 1, 0, 0); lctx.globalCompositeOperation = 'destination-in'; lctx.drawImage(mask, 0, 0); lctx.globalCompositeOperation = 'source-over';
      lctx.globalAlpha = nightVision(state) ? 0.75 : 0.07 + prefs.brightness * 0.12; lctx.drawImage(mask, 0, 0); lctx.globalAlpha = 1;
      view(lctx); lctx.fillStyle = 'rgba(255,255,255,.17)'; poly(lctx, vis.aware); lctx.fill();
    }
    dctx.globalCompositeOperation = 'destination-out';
    dctx.drawImage(light, 0, 0);
    dctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(dark, 0, 0);

    // Warm lamp light versus cold moonlight.
    ctx.save(); view(ctx); ctx.globalCompositeOperation = 'soft-light';
    for (const [ri, path] of roomTiles(state, floor)) {
      const r = state.map.rooms[ri];
      ctx.fillStyle = r.outdoor ? 'rgba(80,120,255,.5)' : state.lights.has(ri) ? 'rgba(255,170,70,.55)' : null;
      if (ctx.fillStyle && (r.outdoor || state.lights.has(ri))) ctx.fill(path);
    }
    ctx.restore();

    if (vis && state.mapMemory !== 'off') {
      if ((state.frameNo = (state.frameNo || 0) + 1) % 6 === 1) { remember(state, floor, vis); state.memory = memoryLayer(state, floor); state.memoryKey = floor; }
      if (state.memory && state.memoryKey === floor) {
        const m = canvas('memscreen', W, H), x = m.getContext('2d');
        x.setTransform(1, 0, 0, 1, 0, 0); x.globalCompositeOperation = 'source-over'; x.clearRect(0, 0, W, H);
        view(x); x.drawImage(state.memory, 0, 0, state.map.w, state.map.h);
        x.setTransform(1, 0, 0, 1, 0, 0); x.globalCompositeOperation = 'destination-out'; x.globalAlpha = 0.9; x.drawImage(light, 0, 0); x.globalAlpha = 1;
        ctx.globalAlpha = state.mapMemory === 'full' ? 0.16 : 0.2;
        ctx.drawImage(m, 0, 0);
        ctx.globalAlpha = 1;
      }
    }

    // Glowing things that show through darkness, but only within what you can see.
    ctx.save(); view(ctx);
    if (vis) { ctx.beginPath(); for (const pts of [vis.cone, vis.aware]) pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.clip(); }
    // Stairs stay readable in the dark: a pulsing cyan chevron and where they lead.
    for (const s of state.map.stairs) {
      for (const [a, b] of [[s.a, s.b], [s.b, s.a]]) {
        if (a.floor !== floor) continue;
        const up = state.map.floors[b.floor].level > state.map.floors[floor].level;
        const pulse = 0.55 + 0.35 * Math.sin(t * 3);
        ctx.fillStyle = `rgba(103,232,249,${0.16 * pulse})`; ctx.fillRect(a.x - 0.65, a.y - 0.95, 1.3, 1.9);
        ctx.strokeStyle = `rgba(103,232,249,${pulse})`; ctx.lineWidth = 0.07; ctx.strokeRect(a.x - 0.65, a.y - 0.95, 1.3, 1.9);
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        for (let i = 0; i < 2; i++) {
          const y = a.y + (up ? 0.3 - i * 0.4 : -0.3 + i * 0.4);
          ctx.beginPath(); ctx.moveTo(a.x - 0.32, y + (up ? 0.2 : -0.2)); ctx.lineTo(a.x, y - (up ? 0.2 : -0.2)); ctx.lineTo(a.x + 0.32, y + (up ? 0.2 : -0.2)); ctx.stroke();
        }
        ctx.fillStyle = `rgba(165,243,252,${pulse})`; ctx.font = '700 0.42px Inter'; ctx.textAlign = 'center';
        ctx.fillText(`${up ? 'UP' : 'DOWN'} · ${state.map.floors[b.floor].name}`, a.x, a.y + 1.35);
      }
    }
    for (const p of state.prints) {
      if (p.floor !== floor) continue;
      ctx.fillStyle = `rgba(163,230,53,${Math.min(0.9, p.glow)})`; printShape(ctx, p);
    }
    const sources = dotsSources(state);
    if (sources.length) {
      ctx.fillStyle = '#22c55e';
      for (const s of sources) {
        const pts = PH.geom.visibility(geo.sight, s.x, s.y, s.rot, s.fov * DEG, s.range);
        ctx.save(); poly(ctx, pts); ctx.clip();
        for (let x = Math.floor((s.x - s.range) * 2) / 2; x < s.x + s.range; x += 0.45) {
          for (let y = Math.floor((s.y - s.range) * 2) / 2; y < s.y + s.range; y += 0.45) {
            const d = state.dots && Math.hypot(x - state.dots.x, y - state.dots.y);
            if (state.dots && d < 0.45) continue;
            ctx.globalAlpha = 0.55 + 0.3 * Math.sin(t * 3 + x * 7 + y * 5);
            ctx.fillRect(x, y, 0.06, 0.06);
          }
        }
        ctx.restore();
      }
      ctx.globalAlpha = 1;
      if (state.dots && state.dots.floor === floor) {
        ctx.save(); ctx.translate(state.dots.x, state.dots.y); ctx.rotate(state.dots.a || 0);
        ctx.strokeStyle = 'rgba(74,222,128,.85)'; ctx.lineWidth = 0.07;
        ctx.beginPath(); ctx.arc(0.1, 0, 0.2, 0, TAU); ctx.moveTo(-0.05, -0.28); ctx.quadraticCurveTo(-0.7, 0, -0.05, 0.28); ctx.stroke(); ctx.restore();
      }
    }
    for (const it of state.items) {
      if (it.floor !== floor) continue;
      if (it.type === 'firelight' && it.on) { ctx.fillStyle = `rgba(251,146,60,${0.85 + 0.15 * Math.sin(t * 19)})`; ctx.beginPath(); ctx.arc(it.x, it.y - 0.16, 0.07, 0, TAU); ctx.fill(); }
      if (it.type === 'glowstick') { ctx.fillStyle = 'rgba(192,132,252,.95)'; ctx.fillRect(it.x - 0.16, it.y - 0.035, 0.32, 0.07); }
      if (it.type === 'motion' && it.lit) { ctx.fillStyle = '#f87171'; ctx.beginPath(); ctx.arc(it.x, it.y, 0.09, 0, TAU); ctx.fill(); }
    }
    const held = state.held;
    if (held && held.type === 'uv' && held.on && state.me.alive) {
      const tp = PH.equipment.BY_ID.uv.tiers[held.tier - 1];
      ctx.fillStyle = 'rgba(168,85,247,.16)';
      poly(ctx, PH.geom.visibility(geo.sight, state.pred.x, state.pred.y, state.aim, (tp.fov || 30) * DEG, tp.range)); ctx.fill();
    }
    ctx.restore();

    ctx.save(); view(ctx);
    for (const e of state.effects) {
      if (e.floor !== floor) continue;
      if (e.kind === 'smoke') {
        ctx.fillStyle = `rgba(203,213,225,${0.18 * e.life})`;
        for (let i = 0; i < 6; i++) { ctx.beginPath(); ctx.arc(e.x + Math.cos(i + t) * e.r * 0.4, e.y + Math.sin(i * 2 + t) * e.r * 0.4, e.r * 0.45, 0, TAU); ctx.fill(); }
      } else if (e.kind === 'breath') {
        ctx.fillStyle = `rgba(226,232,240,${0.35 * e.life})`; ctx.beginPath(); ctx.arc(e.x, e.y, 0.3 * (1.6 - e.life), 0, TAU); ctx.fill();
      }
    }
    weatherParticles(ctx, state, dt);
    const beam = state.me.alive && myBeam(state);
    if (beam) {
      ctx.save();
      poly(ctx, PH.geom.visibility(geo.sight, state.pred.x, state.pred.y, state.aim, beam.fov * DEG, beam.range)); ctx.clip();
      ctx.fillStyle = 'rgba(255,250,220,.25)';
      for (let i = 0; i < 26; i++) {
        const a = state.aim + Math.sin(i * 91.7 + t * 0.17) * beam.fov * DEG * 0.45;
        const d = 0.7 + ((i * 0.618 + t * 0.03 * (1 + (i % 3))) % 1) * beam.range * 0.6;
        ctx.fillRect(state.pred.x + Math.cos(a) * d, state.pred.y + Math.sin(a) * d, 0.025, 0.025);
      }
      ctx.restore();
    }
    if (state.highlight && state.highlight.floor === floor) {
      const h = state.highlight;
      ctx.strokeStyle = 'rgba(167,139,250,.95)'; ctx.lineWidth = 0.06;
      ctx.beginPath(); ctx.arc(h.x, h.y, 0.4 + Math.sin(t * 6) * 0.03, 0, TAU); ctx.stroke();
    }
    if (state.placing) {
      const p = state.placing;
      ctx.globalAlpha = 0.65; drawItem(ctx, Object.assign({}, state.held, { x: p.x, y: p.y, rot: p.rot, placed: true }), t); ctx.globalAlpha = 1;
      ctx.strokeStyle = p.ok ? '#4ade80' : '#ef4444'; ctx.lineWidth = 0.05;
      ctx.beginPath(); ctx.arc(p.x, p.y, 0.35, 0, TAU); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x + Math.cos(p.rot) * 0.7, p.y + Math.sin(p.rot) * 0.7); ctx.stroke();
    }
    ctx.restore();

    // Screen effects: sanity noise and vignette, night-vision tint, flash.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (nightVision(state)) { ctx.globalCompositeOperation = 'multiply'; ctx.fillStyle = '#7dff9a'; ctx.fillRect(0, 0, W, H); ctx.globalCompositeOperation = 'source-over'; }
    const stress = spectate ? 0 : Math.max(0, (50 - state.me.sanity) / 50);
    ctx.globalAlpha = 0.025 + stress * 0.09;
    const tile = grainTile();
    const gx = Math.random() * 128, gy = Math.random() * 128;
    for (let x = -gx; x < W; x += 128) for (let y = -gy; y < H; y += 128) ctx.drawImage(tile, x, y);
    ctx.globalAlpha = 1;
    const vg = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * (0.45 - stress * 0.2), W / 2, H / 2, Math.max(W, H) * 0.75);
    vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, `rgba(${Math.round(40 * stress)},0,0,${0.55 + stress * 0.4})`);
    ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);
    if (state.flash > 0 && !prefs.noJumpscare) { ctx.fillStyle = `rgba(255,255,255,${state.flash * 0.6 * prefs.flicker})`; ctx.fillRect(0, 0, W, H); }
    if (state.fade > 0) { ctx.fillStyle = `rgba(0,0,0,${Math.min(1, state.fade * 2.5)})`; ctx.fillRect(0, 0, W, H); }
  }

  // ───────────────────────── night-vision feed ─────────────────────────
  function drawFeed(target, state, feed) {
    const ctx = target.getContext('2d');
    const q = PH.equipment.BY_ID.camera.tiers[0].quality;
    const low = canvas('feedlow', Math.round(target.width * (0.45 + q * 0.6)), Math.round(target.height * (0.45 + q * 0.6)));
    const c = low.getContext('2d');
    c.setTransform(1, 0, 0, 1, 0, 0); c.fillStyle = '#020403'; c.fillRect(0, 0, low.width, low.height);
    if (!feed) { c.fillStyle = '#4ade80'; c.font = '14px monospace'; c.fillText('NO SIGNAL', 12, 24); }
    else {
      const geo = geometry(state, feed.floor);
      const scale = Math.min(low.height / (feed.range + 0.6), low.width / (2 * feed.range * Math.sin(Math.min(89, feed.fov / 2) * DEG)));
      c.translate(low.width / 2, low.height - 8); c.rotate(-Math.PI / 2 - feed.rot); c.scale(scale, scale);
      // rotate(-π/2 − rot) after translating puts the camera's facing direction up.
      c.translate(-feed.x, -feed.y);
      c.save(); poly(c, PH.geom.visibility(geo.sight, feed.x, feed.y, feed.rot, feed.fov * DEG, feed.range)); c.clip();
      drawStatic(c, state, feed.floor); drawProps(c, state, feed.floor); drawWalls(c, state, feed.floor); drawDoors(c, state, feed.floor);
      for (const s of state.salt) if (s.floor === feed.floor) drawSalt(c, s);
      for (const it of state.items) if (it.floor === feed.floor) drawItem(c, it, state.time);
      for (const b of state.bodies) if (b.floor === feed.floor) drawBody(c, b);
      for (const p of feed.players) drawPlayer(c, { x: p.x, y: p.y, a: 0 }, '#dddddd', 0, null, PH.input.prefs);
      if (feed.ghost) drawGhost(c, feed.ghost, state.time, PH.input.prefs);
      if (feed.dots) drawGhost(c, { x: feed.dots.x, y: feed.dots.y, a: feed.dots.a, alpha: 0.8, form: 'figure' }, state.time, PH.input.prefs);
      if (feed.orbs) {
        for (let i = 0; i < 7; i++) {
          const o = feed.orbs, t = state.time * 0.13 + i * 0.37;
          const x = o.x + ((Math.sin(t * 1.3 + i * 4) + 1) / 2) * o.w, y = o.y + ((Math.cos(t + i * 2.3) + 1) / 2) * o.h;
          c.fillStyle = `rgba(255,255,255,${0.5 + 0.4 * Math.sin(state.time * 3 + i)})`;
          c.beginPath(); c.arc(x, y, 0.055, 0, TAU); c.fill();
        }
      }
      c.restore();
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.globalCompositeOperation = 'multiply'; c.fillStyle = '#6bff8a'; c.fillRect(0, 0, low.width, low.height);
      c.globalCompositeOperation = 'lighter'; c.fillStyle = 'rgba(10,40,16,.35)'; c.fillRect(0, 0, low.width, low.height);
      c.globalCompositeOperation = 'source-over';
    }
    c.globalAlpha = 0.09; c.drawImage(grainTile(), Math.random() * -40, Math.random() * -40, low.width + 40, low.height + 40); c.globalAlpha = 1;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(low, 0, 0, target.width, target.height);
  }

  // ───────────────────────── truck map ─────────────────────────
  function drawMap(target, state, floor, truck) {
    const ctx = target.getContext('2d'), m = state.map;
    const scale = Math.min(target.width / (m.w + 1), target.height / (m.h + 1));
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = '#04110f'; ctx.fillRect(0, 0, target.width, target.height);
    ctx.setTransform(scale, 0, 0, scale, (target.width - m.w * scale) / 2, (target.height - m.h * scale) / 2);
    for (const [ri, path] of roomTiles(state, floor)) { ctx.fillStyle = m.rooms[ri].outdoor ? '#07201c' : '#0d332d'; ctx.fill(path); }
    drawWalls(ctx, state, floor, '#2dd4bf');
    ctx.font = '600 0.7px Inter'; ctx.textAlign = 'center'; ctx.fillStyle = '#99f6e4';
    for (const r of m.rooms) if (r.floor === floor && !r.outdoor) ctx.fillText(r.name, r.cx, r.cy + 0.25, r.w);
    if (state.journal.room) { const r = m.roomById[state.journal.room]; if (r && r.floor === floor) { ctx.strokeStyle = '#facc15'; ctx.lineWidth = 0.2; ctx.strokeRect(r.x, r.y, r.w, r.h); } }
    // Stairs, labelled with where they lead.
    for (const s of m.stairs) {
      for (const [a, b] of [[s.a, s.b], [s.b, s.a]]) {
        if (a.floor !== floor) continue;
        const up = m.floors[b.floor].level > m.floors[floor].level;
        ctx.fillStyle = '#facc15'; ctx.fillRect(a.x - 0.65, a.y - 0.95, 1.3, 1.9);
        ctx.fillStyle = '#04110f'; ctx.font = '700 1px Inter'; ctx.textAlign = 'center';
        ctx.fillText(up ? '▲' : '▼', a.x, a.y + 0.35);
        ctx.fillStyle = '#facc15'; ctx.font = '600 0.65px Inter';
        ctx.fillText(`to ${m.floors[b.floor].name}`, a.x, a.y + 1.7);
      }
    }
    if (truck) {
      for (const s of truck.sensors) {
        if (s.floor !== floor) continue;
        ctx.fillStyle = (s.type === 'motion' ? s.ago !== null && s.ago < 3 : s.level > 0) ? '#f87171' : '#38bdf8';
        ctx.beginPath(); ctx.arc(s.x, s.y, 0.45, 0, TAU); ctx.fill();
        ctx.fillStyle = '#001'; ctx.fillText(String(s.n), s.x, s.y + 0.25);
      }
      if (truck.fuse && truck.fuse.floor === floor) { ctx.fillStyle = truck.fuse.state === 'on' ? '#4ade80' : '#facc15'; ctx.fillText('⚡', truck.fuse.x, truck.fuse.y + 0.3); }
      truck.players.forEach((p, i) => {
        if (p.floor !== floor) return;
        ctx.fillStyle = p.color; ctx.beginPath(); ctx.arc(p.x, p.y, 0.45, 0, TAU); ctx.fill();
        ctx.fillStyle = '#e2e8f0'; ctx.fillText((p.alive ? '' : '✝ ') + p.name + (PH.input.prefs.colorblind ? ` [${i + 1}]` : ''), p.x, p.y - 0.65);
      });
    }
  }

  PH.render = { frame, drawFeed, drawMap, geometry, resetCaches, myBeam };
})(window);
