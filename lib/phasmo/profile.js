'use strict';
/** Persistent hunter profiles (Firestore `phasmo_profiles/{uid}`, in-memory when Firestore is unavailable). */
const EQ = require('../../public/phasmo/data/equipment');
const MISC = require('../../public/phasmo/data/misc');

const P = MISC.PROGRESSION;

function levelFor(xp) {
  let level = 0, need = P.xpBase;
  let left = xp;
  while (left >= need && level < P.maxLevel) { left -= need; level++; need = P.xpBase + P.xpStep * level; }
  return { level, into: left, need };
}

function fresh(uid, name) {
  return { uid, name, xp: 0, money: P.startMoney, color: null, owned: {}, tiers: {}, presets: [null, null, null], stats: { contracts: 0, correct: 0, deaths: 0, earned: 0 } };
}

/** Starter equipment can never run out. */
function ownedCount(profile, id) {
  return Math.max(profile.owned[id] || 0, EQ.STARTER.includes(id) ? 1 : 0);
}

function publicProfile(profile) {
  const lv = levelFor(profile.xp);
  const owned = {};
  for (const e of EQ.LIST) owned[e.id] = ownedCount(profile, e.id);
  return { xp: profile.xp, level: lv.level, into: lv.into, need: lv.need, money: profile.money, color: profile.color, owned, tiers: profile.tiers, presets: profile.presets, stats: profile.stats };
}

/** Clamp a requested loadout to what the player owns, has unlocked, and the per-contract maximum. */
function cleanLoadout(profile, items, sandbox) {
  const level = levelFor(profile.xp).level;
  const out = {};
  for (const e of EQ.LIST) {
    let n = Math.floor(Number(items && items[e.id]) || 0);
    if (n <= 0) continue;
    if (!sandbox) {
      if (level < e.tiers[0].level && !EQ.STARTER.includes(e.id)) continue;
      n = Math.min(n, ownedCount(profile, e.id));
    }
    n = Math.min(n, e.max);
    if (n > 0) out[e.id] = n;
  }
  return out;
}

function starterLoadout() { return Object.fromEntries(EQ.STARTER.map(id => [id, 1])); }

function shop(profile, op, id, n) {
  const def = EQ.BY_ID[id];
  if (!def) return 'Unknown item';
  const level = levelFor(profile.xp).level;
  if (op === 'buy') {
    const count = Math.max(1, Math.min(10, Math.floor(Number(n) || 1)));
    if (level < def.tiers[0].level && !EQ.STARTER.includes(id)) return `Unlocks at level ${def.tiers[0].level}`;
    const have = ownedCount(profile, id);
    if (have + count > 20) return 'Storage full (20)';
    if (profile.money < def.price * count) return 'Not enough money';
    profile.money -= def.price * count;
    profile.owned[id] = have + count;
    return null;
  }
  if (op === 'tier') {
    const next = (profile.tiers[id] || 1) + 1;
    if (next > 3) return 'Already at Tier III';
    const tp = def.tiers[next - 1];
    if (level < tp.level) return `Unlocks at level ${tp.level}`;
    if (profile.money < tp.cost) return 'Not enough money';
    profile.money -= tp.cost;
    profile.tiers[id] = next;
    return null;
  }
  return 'Unknown operation';
}

function applyResults(profile, result, uid) {
  const mine = result.perPlayer[uid];
  if (!mine) return;
  profile.money += mine.money;
  profile.xp += mine.xp;
  profile.stats.contracts++;
  profile.stats.earned += mine.money;
  if (result.correct) profile.stats.correct++;
  if (!mine.survived) profile.stats.deaths++;
  for (const [id, count] of Object.entries(mine.lost)) profile.owned[id] = Math.max(0, ownedCount(profile, id) - count);
}

function createProfiles(env) {
  const cache = new Map();
  const loading = new Map();
  const db = () => env.getDb && env.getDb();

  function load(uid, name) {
    if (cache.has(uid)) { cache.get(uid).name = name; return Promise.resolve(cache.get(uid)); }
    if (!loading.has(uid)) {
      loading.set(uid, (async () => {
        let data = null, ok = true;
        const store = db();
        if (store) {
          try {
            const snap = await store.collection('phasmo_profiles').doc(uid).get();
            if (snap.exists) data = snap.data();
          } catch (e) { ok = false; env.log('warn', 'ph-profile-load', { err: String(e.message || e).slice(0, 120) }); }
        }
        const profile = Object.assign(fresh(uid, name), data || {}, { name });
        // Never overwrite a stored profile we failed to read.
        profile.persist = ok;
        if (ok) cache.set(uid, profile);
        loading.delete(uid);
        return profile;
      })());
    }
    return loading.get(uid);
  }

  function save(profile) {
    const store = db();
    if (!store || !profile.persist) return;
    const data = Object.assign({}, profile);
    delete data.persist;
    store.collection('phasmo_profiles').doc(profile.uid).set(data).catch(e => env.log('warn', 'ph-profile-save', { err: String(e.message || e).slice(0, 120) }));
  }

  return { load, save, peek: uid => cache.get(uid) };
}

module.exports = { createProfiles, levelFor, fresh, publicProfile, cleanLoadout, starterLoadout, shop, applyResults, ownedCount };
