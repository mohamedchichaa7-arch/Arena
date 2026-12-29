/*
 * Dead End Codex — cell explanation builder.
 * Everything here is derived from the evaluator's effect records, so an explanation can never disagree with
 * the engine. The same resolution precedence as evaluator.resolve() is re-read from those records.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./registry'), require('./evaluator'));
  else (root.DD = root.DD || {}).explain = factory(root.DD.registry, root.DD.evaluator);
})(typeof self !== 'undefined' ? self : globalThis, function (registry, E) {
  'use strict';
  const { TYPE_LIST } = registry;
  const { ST, FLAG } = E;
  const label = (ev, i) => ev.topo.label(ev.topo.cell(i));
  const rname = id => E.RULE_BY_ID[id] ? E.RULE_BY_ID[id].title : String(id);
  const rtag = id => (typeof id === 'number' ? 'Rule ' + id : 'Local rule') + ' · ' + rname(id);

  /** Splits the effect records of a cell into decisive groups, following the evaluator's precedence. */
  function classify(ev, idx) {
    const recs = ev.fx[idx] || [];
    let maxSafe = 0;
    for (const r of recs) if (r.kind === 'safe' && r.level > maxSafe) maxSafe = r.level;
    const activeDeadly = [], cancelledDeadly = [], safes = [], flags = [], notes = [];
    for (const r of recs) {
      if (r.kind === 'deadly') {
        let cancelled = false;
        if (!r.area) cancelled = maxSafe >= 1;
        else cancelled = maxSafe >= 3 || (maxSafe >= 2 && r.origin === 'creature');
        (cancelled ? cancelledDeadly : activeDeadly).push(r);
      } else if (r.kind === 'safe') safes.push(r);
      else if (r.kind === 'flag') flags.push(r);
      else notes.push(r);
    }
    return { recs, maxSafe, activeDeadly, cancelledDeadly, safes, flags, notes };
  }

  const SAFE_LEVEL_TEXT = { 1: 'neutralised the occupant', 2: 'cleared the cell', 3: 'protected the cell from every deadly effect' };

  /**
   * @returns {{idx, title, finalState, baseState, lines:string[], steps:object[], highlight:{causes:number[], protectors:number[]}}}
   */
  function explainCell(ev, idx) {
    const info = ev.info(idx);
    const cls = classify(ev, idx);
    const phys = TYPE_LIST[ev.book.types[idx]];
    const lines = [], steps = [];
    const causes = new Set(), protectors = new Set();
    const add = (kind, rule, text, sources) => { steps.push({ kind, rule, text, sources: sources || [] }); lines.push(text); };

    const content = info.content.name;
    lines.push(content + ' at ' + label(ev, idx) + '.');
    if (ev.eff[idx] !== ev.phys[idx]) {
      lines.push('Effective identity: ' + TYPE_LIST[ev.eff[idx]].name + (ev.phys[idx] === registry.TYPE.mimic ? ' (copied by the Mimic)' : '') + '.');
    }
    lines.push('Base state: ' + info.baseState + ' — ' + phys.tip);
    for (const r of cls.notes) {
      if (r.kind === 'identity') add('identity', r.rule, rtag(r.rule) + ': ' + r.why + '.', r.sources);
    }
    for (const r of cls.flags) {
      if (r.bit & (FLAG.WALL | FLAG.BAND | FLAG.PETRIFIED)) { add('block', r.rule, rtag(r.rule) + ': ' + r.why + '.', r.sources); r.sources.forEach(s => causes.add(s)); }
    }
    for (const r of cls.activeDeadly) { add('deadly', r.rule, rtag(r.rule) + ': ' + r.why + ' → deadly.', r.sources); r.sources.forEach(s => causes.add(s)); }
    for (const r of cls.cancelledDeadly) { add('cancelled', r.rule, rtag(r.rule) + ': ' + r.why + ' (cancelled below).', r.sources); }
    for (const r of cls.safes) {
      add('safe', r.rule, rtag(r.rule) + ': ' + r.why + ' (' + SAFE_LEVEL_TEXT[r.level] + ').', r.sources);
      r.sources.forEach(s => protectors.add(s));
    }
    for (const r of cls.notes) {
      if (r.kind === 'inactive') add('inactive', r.rule, rtag(r.rule) + ': ' + r.why + '.', r.sources);
      else if (r.kind === 'info') add('info', r.rule, rtag(r.rule) + ': ' + r.why + '.', r.sources);
    }

    const st = ev.state[idx], f = ev.flags[idx];
    let verdict;
    if (f & FLAG.WALL) verdict = 'Final state: IMPASSABLE — a Wall can never be crossed, whatever else happens.';
    else if (f & FLAG.BAND) verdict = st === ST.SAFE
      ? 'Final state: SAFE — the Oracle is immune to everything, even the Titan band.'
      : st === ST.DEADLY
        ? 'Final state: DEADLY — this cell lies inside a Titan band: it kills and also behaves like a Wall (no movement, no light).'
        : 'Final state: IMPASSABLE — the Titan band keeps its wall behaviour even though its deadly part was overridden.';
    else if (ev.phys[idx] === registry.TYPE.boss && ev.rules.has('L2')) verdict = st === ST.SAFE
      ? 'Final state: SAFE — the Boss is slain: the path carries the Bazooka, the Tweezers and Excalibur.'
      : 'Final state: DEADLY — the Boss only falls to a path that has already collected the Bazooka, the Tweezers and Excalibur; nothing else can open it.';
    else if (st === ST.IMPASSABLE) verdict = 'Final state: IMPASSABLE — the creature here was turned to stone.';
    else if (st === ST.DEADLY) {
      const ids = Array.from(new Set(cls.activeDeadly.map(r => r.rule)));
      verdict = 'Final state: DEADLY — caused by ' + ids.map(rtag).join(' and ') + '.';
    } else if (cls.cancelledDeadly.length) {
      const by = Array.from(new Set(cls.safes.map(r => r.rule)));
      verdict = 'Final state: SAFE — the danger was cancelled by ' + by.map(rtag).join(' and ') + '.';
    } else if (cls.safes.length) {
      verdict = 'Final state: SAFE — ' + Array.from(new Set(cls.safes.map(r => rtag(r.rule)))).join(' and ') + '.';
    } else {
      verdict = 'Final state: SAFE — no enabled rule makes this cell dangerous.';
    }
    lines.push(verdict);
    steps.push({ kind: 'final', text: verdict });

    return {
      idx, title: content, finalState: info.finalState, baseState: info.baseState,
      lines, steps,
      highlight: { causes: Array.from(causes).filter(c => c !== idx), protectors: Array.from(protectors).filter(c => c !== idx) },
      rulesAffecting: info.rulesAffecting, rulesProtecting: info.rulesProtecting,
    };
  }

  return { explainCell, classify };
});
