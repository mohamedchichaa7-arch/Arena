'use strict';
/** The seven cursed possessions. Using one ends the setup phase and costs sanity; hunts they cause ignore thresholds. */
const MISC = require('../../public/phasmo/data/misc');
const GH = require('../../public/phasmo/data/ghosts');

function place(g) {
  const count = Math.min(7, Number(g.settings.cursedCount) || 0);
  if (!count) return [];
  const chosen = (g.settings.cursedChoices || []).filter(c => MISC.CURSED[c]);
  const pool = g.rng.shuffle(Object.keys(MISC.CURSED).filter(c => !chosen.includes(c)));
  const types = [...new Set(chosen)];
  while (types.length < count && pool.length) types.push(pool.shift());
  let spots = g.map.cursedSpots.slice();
  if (spots.length < types.length) {
    spots = spots.concat(g.map.rooms.filter(r => r.ghost && !spots.some(s => s.room === r.idx)).map(r => ({ floor: r.floor, room: r.idx, x: r.cx + 0.4, y: r.cy + 0.4 })));
  }
  spots = g.rng.shuffle(spots.filter(s => !g.map.rooms[s.room].sealed));
  return types.slice(0, count).map((type, i) => {
    const s = spots[i % spots.length];
    return { id: 'c_' + type, type, floor: s.floor, x: s.x, y: s.y, used: false, uses: 0 };
  });
}

function begin(g, p, cost) {
  if (g.phase === 'setup') {
    g.phase = 'investigation';
    g.emit({ ev: 'phase', phase: 'investigation' });
  }
  if (cost) g.drainSanity(p, cost);
}

function hunt(g) { g.ghost.cooldownUntil = 0; g.ghost.tryHunt('cursed'); }

function tell(g, p, text, extra) { g.emit(Object.assign({ ev: 'cursed', text }, extra || {}), p.id); }

function revive(g, p) {
  const dead = [...g.players.values()].filter(o => !o.alive && !o.spectator && o.connected);
  if (!dead.length) return false;
  const o = g.rng.pick(dead);
  o.alive = true; o.sanity = 0; o.floor = p.floor; o.x = p.x; o.y = p.y; o.inputs.length = 0;
  g.bodies = g.bodies.filter(b => b.id !== o.id);
  g.emit({ ev: 'revive', id: o.id, name: o.name });
  return true;
}

function act(g, p, a) {
  const c = (g.cursed || []).find(x => x.id === a.id);
  if (!c || c.broken || !g.reachableSeen(p, c.floor, c.x, c.y) && !g.reachable(p, c.floor, c.x, c.y, 0.6)) return;
  const gh = g.ghost, rng = g.rng;
  const choice = a.choice;

  if (c.type === 'mirror') {
    if (p.mirror) { p.mirror = false; return; }
    begin(g, p, 3);
    p.mirror = true;
    c.used = true;
  } else if (c.type === 'ouija') {
    const q = MISC.OUIJA.find(x => x.id === choice);
    if (!q) return;
    begin(g, p, q.cost);
    c.used = true;
    let answer;
    if (q.bad) answer = 'GOODBYE';
    else if (q.id === 'where') answer = gh.favRoom.name.toUpperCase();
    else if (q.id === 'age') answer = String(gh.age);
    else if (q.id === 'died') answer = `${rng.int(3, 90)} YEARS`;
    else if (q.id === 'friendly') answer = 'NO';
    else answer = gh.name.split(' ')[0].toUpperCase();
    g.sound('ouija', c.floor, c.x, c.y, { radius: 8 });
    tell(g, p, `The planchette spells: ${answer}`);
    if (q.bad || p.sanity <= 5) { c.broken = true; hunt(g); }
  } else if (c.type === 'paw') {
    if (c.uses >= 5 || !MISC.WISHES.some(w => w.id === choice)) return;
    c.uses++; c.used = true;
    begin(g, p, 5);
    if (choice === 'see') {
      gh.floor = p.floor; gh.x = p.x + Math.cos(p.aim) * 1.8; gh.y = p.y + Math.sin(p.aim) * 1.8;
      if (!g.roomAt(gh.floor, gh.x, gh.y)) { gh.x = p.x; gh.y = p.y; }
      gh.manifest = { kind: 'appear', until: g.t + 4, alpha: 1 };
      for (const d of g.map.doors) if (d.floor === p.floor && Math.hypot(d.x - p.x, d.y - p.y) < 6) g.setDoor(d, false, { ghost: true, slam: true });
      tell(g, p, 'The paw curls. It is right in front of you.');
    } else if (choice === 'safe') {
      const sp = g.map.spawns[0];
      p.floor = sp.floor; p.x = sp.x; p.y = sp.y;
      g.fuse.state = 'broken'; g.worldRev++;
      tell(g, p, 'You are back at the truck. Every light has died.');
    } else if (choice === 'knowledge') {
      const e = rng.pick([...gh.evidence]) || rng.pick(GH.BY_ID[gh.type].evidence);
      tell(g, p, `A whisper: "${GH.EVIDENCE_NAMES[e]}"`);
      hunt(g);
    } else if (choice === 'sanity') {
      for (const o of g.alivePlayers()) o.sanity = 50;
      tell(g, p, 'Your heads clear. Something else wakes.');
      hunt(g);
    } else if (choice === 'revive') {
      if (revive(g, p)) { tell(g, p, 'They breathe again, barely.'); hunt(g); }
      else tell(g, p, 'The paw does not move.');
    }
    if (c.uses >= 5) c.broken = true;
  } else if (c.type === 'circle') {
    if (c.used) return;
    if (!require('./tools').spendFlame(g, p)) return;
    begin(g, p, 16);
    c.used = true;
    gh.floor = c.floor; gh.x = c.x; gh.y = c.y; gh.path = [];
    gh.manifest = { kind: 'appear', until: g.t + 5, alpha: 1 };
    c.huntAt = g.t + 5;
    g.sound('summon', c.floor, c.x, c.y, { radius: 25 });
  } else if (c.type === 'musicbox') {
    if (c.playingUntil > g.t) { c.playingUntil = 0; return; }
    begin(g, p, 4);
    c.used = true;
    c.playingUntil = g.t + 30;
    c.nextNote = 0;
  } else if (c.type === 'tarot') {
    if (c.uses >= 10) return;
    c.uses++; c.used = true;
    begin(g, p, 2);
    let card = rng.weighted(MISC.TAROT.map(t => [t.id, t.weight]));
    const name = MISC.TAROT.find(t => t.id === card).name;
    g.sound('card', c.floor, c.x, c.y, { radius: 5 });
    tell(g, p, `You draw ${name}.`);
    if (card === 'sun') p.sanity = 100;
    else if (card === 'moon') p.sanity = 0;
    else if (card === 'wheel') g.drainSanity(p, rng.chance(0.5) ? 25 : -25);
    else if (card === 'tower') c.frenzyUntil = g.t + 40;
    else if (card === 'devil') { gh.floor = p.floor; gh.x = p.x; gh.y = p.y; gh.event('appear'); }
    else if (card === 'death') hunt(g);
    else if (card === 'hermit') gh.confinedUntil = g.t + 60;
    else if (card === 'priestess') revive(g, p);
    else if (card === 'hanged') g.die(p, 'tarot');
    if (c.uses >= 10) c.broken = true;
  } else if (c.type === 'voodoo') {
    if (c.uses >= 10) return;
    c.uses++; c.used = true;
    begin(g, p, 5);
    g.sound('pin', c.floor, c.x, c.y, { radius: 5 });
    gh.interact();
    if (c.uses >= 10 || rng.chance(0.08)) { tell(g, p, 'The last pin finds its heart.'); c.broken = true; hunt(g); }
  }
  g.itemsRev++;
}

function update(g, dt) {
  for (const p of g.players.values()) {
    if (!p.mirror) continue;
    const c = g.cursed.find(x => x.type === 'mirror');
    if (!p.alive || !c || c.broken || c.floor !== p.floor || Math.hypot(c.x - p.x, c.y - p.y) > 2.5) { p.mirror = false; continue; }
    g.drainSanity(p, 7 * dt);
    if (Math.floor(g.t) !== Math.floor(g.t - dt)) {
      const r = g.ghost.favRoom;
      g.emit({ ev: 'mirror', room: r.name, floor: r.floor, x: r.cx, y: r.cy }, p.id);
    }
    if (p.sanity <= 0) { p.mirror = false; c.broken = true; g.sound('glass', c.floor, c.x, c.y, { radius: 20 }); g.itemsRev++; hunt(g); }
  }
  for (const c of g.cursed) {
    if (c.huntAt && g.t >= c.huntAt) { c.huntAt = 0; hunt(g); }
    if (c.type === 'musicbox' && c.playingUntil > g.t) {
      const gh = g.ghost;
      if (g.t >= c.nextNote) {
        c.nextNote = g.t + 1.6;
        g.sound('musicbox', c.floor, c.x, c.y, { radius: 18 });
        g.sound('sing', gh.floor, gh.x, gh.y, { radius: 14, ghost: true });
        for (const p of g.alivePlayers()) if (p.floor === c.floor && Math.hypot(p.x - c.x, p.y - c.y) < 4) g.drainSanity(p, 2);
      }
      if (!gh.hunt) {
        if (!gh.path.length) gh.path = g.nav.path(gh.floor, gh.x, gh.y, c.floor, c.x, c.y) || [];
        if (gh.floor === c.floor && Math.hypot(gh.x - c.x, gh.y - c.y) < 0.8) { c.playingUntil = 0; c.broken = true; g.itemsRev++; hunt(g); }
      }
    }
    if (c.frenzyUntil > g.t && g.ghost.nextInteract > g.t + 3) g.ghost.nextInteract = g.t + 3;
  }
}

module.exports = { place, act, update };
