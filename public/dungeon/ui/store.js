/* Dead End Codex UI — localStorage persistence (key `dungeon_save`, schema versioned) and per-puzzle marks. */
(function () {
  'use strict';
  const DDUI = window.DDUI = window.DDUI || {};
  const SAVE_KEY = 'dungeon_save';
  const MARKS_PREFIX = 'dungeon_marks_';
  const VERSION = 1;
  const MASTERY_SOLVES = 3;     // clean solves (no hints, no dead ends) of levels featuring a rule before it counts as mastered
  const MAX_MARK_SETS = 40;

  const modeStats = () => ({ attempts: 0, completed: 0, totalMs: 0, bestMs: null });
  function defaults() {
    return {
      v: VERSION,
      settings: { sound: false, colorblind: false, reduceMotion: 'auto', layout: 'auto', rowNums: true, tooltips: true, zoom: 1, pathNumbers: true },
      campaign: { levels: {}, started: null },
      mastery: {},
      discovered: {},
      stats: { attempts: 0, completed: 0, deadEnds: 0, hints: 0, totalMs: 0, bestMs: null, dailyCompleted: 0, raceWins: 0, raceLosses: 0, coopCompleted: 0,
        byMode: { campaign: modeStats(), free: modeStats(), daily: modeStats(), race: modeStats(), coop: modeStats() } },
      daily: { date: null, status: 'none', timeMs: null, hints: 0, deadEnds: 0, score: null },
      dailyHistory: [],
      recent: [],
      freeConfig: null,
      attempts: [],
      marksIndex: [],
    };
  }
  function merge(base, src) {
    if (!src || typeof src !== 'object') return base;
    for (const k of Object.keys(base)) {
      if (!(k in src)) continue;
      const b = base[k], s = src[k];
      if (b && typeof b === 'object' && !Array.isArray(b) && s && typeof s === 'object' && !Array.isArray(s)) base[k] = merge(b, s);
      else if (s !== undefined && s !== null) base[k] = s;
    }
    return base;
  }
  function migrate(raw) {
    const d = defaults();
    if (!raw || typeof raw !== 'object') return d;
    // v1 is the first schema; future versions transform `raw` here before merging.
    const m = merge(d, raw);
    // free-form maps keyed by level / rule id are copied verbatim
    if (raw.campaign && raw.campaign.levels) m.campaign.levels = raw.campaign.levels;
    if (raw.mastery) m.mastery = raw.mastery;
    if (raw.discovered) m.discovered = raw.discovered;
    m.v = VERSION;
    return m;
  }

  let data = null;
  function load() {
    try { data = migrate(JSON.parse(localStorage.getItem(SAVE_KEY))); } catch (e) { data = defaults(); }
    return data;
  }
  function get() { return data || load(); }
  function save() { try { localStorage.setItem(SAVE_KEY, JSON.stringify(get())); } catch (e) { /* storage full or blocked */ } }
  function update(fn) { const d = get(); fn(d); save(); return d; }
  function reset() { data = defaults(); save(); return data; }

  // ── Settings ──────────────────────────────────────────────────
  function settings() { return get().settings; }
  function setSetting(k, v) { update(d => { d.settings[k] = v; }); }

  // ── Campaign ──────────────────────────────────────────────────
  function levelRec(n) { return get().campaign.levels[String(n)] || null; }
  function isLevelDone(n) { const r = levelRec(n); return !!(r && r.done); }
  function isLevelUnlocked(n) { return n <= 1 || isLevelDone(n - 1) || isLevelDone(n); }
  function nextLevel(total) {
    for (let n = 1; n <= total; n++) if (!isLevelDone(n)) return n;
    return null;
  }
  function resetCampaign() { update(d => { d.campaign = { levels: {}, started: Date.now() }; d.mastery = {}; }); }
  function masteryOf(rule) { const m = get().mastery[String(rule)]; return m ? m.clean || 0 : 0; }
  function isMastered(rule) { return masteryOf(rule) >= MASTERY_SOLVES; }
  function masteredCount() { return Object.keys(get().mastery).filter(k => (get().mastery[k].clean || 0) >= MASTERY_SOLVES).length; }

  // ── Codex discovery ───────────────────────────────────────────
  function discover(rule) {
    const d = get(), k = String(rule);
    const fresh = !d.discovered[k];
    d.discovered[k] = Date.now(); save();
    return fresh;
  }
  function discoveredList() {
    const d = get().discovered;
    return Object.keys(d).sort((a, b) => d[b] - d[a]);
  }

  // ── Attempts / results ────────────────────────────────────────
  /** Called once per fresh puzzle (not on reconnect). Returns true when it was a new attempt. */
  function recordAttempt(p) {
    const key = p.id + '@' + (p.startedAt || 0);
    const d = get();
    if (d.attempts.includes(key)) return false;
    d.attempts.push(key);
    if (d.attempts.length > 60) d.attempts.shift();
    d.stats.attempts++;
    const m = d.stats.byMode[p.mode]; if (m) m.attempts++;
    for (const r of p.rules || []) { const k = String(r); if (!d.discovered[k]) d.discovered[k] = Date.now(); }
    if (p.mode === 'daily') d.daily = { date: DDUI.util.utcDate(), status: 'started', timeMs: null, hints: 0, deadEnds: 0, score: null };
    if (p.mode === 'campaign' && !d.campaign.started) d.campaign.started = Date.now();
    save();
    return true;
  }
  function bump(field, n) { update(d => { d.stats[field] = (d.stats[field] || 0) + (n || 1); }); }

  /** r: {timeMs, deadEnds, hints, score}. Returns {clean, newlyMastered:[rules]} */
  function recordSolved(p, r) {
    const out = { clean: false, newlyMastered: [] };
    update(d => {
      const st = d.stats;
      st.completed++; st.totalMs += r.timeMs || 0;
      if (r.timeMs != null && (st.bestMs == null || r.timeMs < st.bestMs)) st.bestMs = r.timeMs;
      const m = st.byMode[p.mode];
      if (m) { m.completed++; m.totalMs += r.timeMs || 0; if (r.timeMs != null && (m.bestMs == null || r.timeMs < m.bestMs)) m.bestMs = r.timeMs; }
      out.clean = !(r.hints > 0) && !(r.deadEnds > 0);
      if (p.mode === 'campaign' && p.level) {
        const k = String(p.level);
        const rec = d.campaign.levels[k] || { done: false, solves: 0, clean: 0 };
        rec.done = true; rec.solves++; if (out.clean) rec.clean++;
        if (rec.bestMs == null || r.timeMs < rec.bestMs) { rec.bestMs = r.timeMs; rec.bestHints = r.hints; rec.bestDeadEnds = r.deadEnds; }
        if (r.score != null && (rec.bestScore == null || r.score > rec.bestScore)) rec.bestScore = r.score;
        rec.lastAt = Date.now();
        d.campaign.levels[k] = rec;
        if (out.clean) {
          for (const rule of p.rules || []) {
            const mk = String(rule);
            const before = (d.mastery[mk] && d.mastery[mk].clean) || 0;
            d.mastery[mk] = { clean: before + 1 };
            if (before + 1 === MASTERY_SOLVES) out.newlyMastered.push(rule);
          }
        }
      }
      if (p.mode === 'daily') {
        const date = DDUI.util.utcDate();
        d.daily = { date, status: 'solved', timeMs: r.timeMs, hints: r.hints, deadEnds: r.deadEnds, score: r.score };
        st.dailyCompleted++;
        d.dailyHistory.push({ date, timeMs: r.timeMs, score: r.score });
        if (d.dailyHistory.length > 60) d.dailyHistory.shift();
      }
      if (p.mode === 'coop') st.coopCompleted++;
      d.recent.unshift({ mode: p.mode, title: p.title || p.mode, at: Date.now(), timeMs: r.timeMs, result: 'solved', level: p.level || null });
      d.recent.length = Math.min(d.recent.length, 12);
    });
    return out;
  }
  function recordRaceResult(won) { update(d => { if (won) d.stats.raceWins++; else d.stats.raceLosses++; }); }
  function recordRecent(entry) { update(d => { d.recent.unshift(Object.assign({ at: Date.now() }, entry)); d.recent.length = Math.min(d.recent.length, 12); }); }
  function dailyStatus() {
    const d = get().daily, today = DDUI.util.utcDate();
    return d.date === today ? d : { date: today, status: 'none', timeMs: null, hints: 0, deadEnds: 0, score: null };
  }
  function markDailyAbandoned() { update(d => { if (d.daily.date === DDUI.util.utcDate() && d.daily.status === 'started') d.daily.status = 'abandoned'; }); }

  // ── Per-puzzle marks (solo / race) ────────────────────────────
  function loadMarks(id) {
    try {
      const j = JSON.parse(localStorage.getItem(MARKS_PREFIX + id));
      if (j && Array.isArray(j.m)) return { marks: new Map(j.m), notes: new Map(j.n || []) };
    } catch (e) { /* ignore corrupt entry */ }
    return { marks: new Map(), notes: new Map() };
  }
  function saveMarks(id, marks, notes) {
    try {
      if (marks.size === 0 && notes.size === 0) { localStorage.removeItem(MARKS_PREFIX + id); return; }
      localStorage.setItem(MARKS_PREFIX + id, JSON.stringify({ m: Array.from(marks), n: Array.from(notes), t: Date.now() }));
      const d = get();
      d.marksIndex = d.marksIndex.filter(x => x !== id); d.marksIndex.push(id);
      while (d.marksIndex.length > MAX_MARK_SETS) { try { localStorage.removeItem(MARKS_PREFIX + d.marksIndex.shift()); } catch (e) { /* ignore */ } }
      save();
    } catch (e) { /* storage full */ }
  }
  function clearMarks(id) { try { localStorage.removeItem(MARKS_PREFIX + id); } catch (e) { /* ignore */ } }

  load();
  DDUI.store = {
    SAVE_KEY, VERSION, MASTERY_SOLVES, get, save, update, reset, load, settings, setSetting,
    levelRec, isLevelDone, isLevelUnlocked, nextLevel, resetCampaign, masteryOf, isMastered, masteredCount,
    discover, discoveredList, recordAttempt, bump, recordSolved, recordRaceResult, recordRecent, dailyStatus, markDailyAbandoned,
    loadMarks, saveMarks, clearMarks,
  };
})();
