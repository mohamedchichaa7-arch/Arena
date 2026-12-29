/* Pre-contract screen: contract settings, custom difficulty with live multiplier, loadout and shop. */
(function (root) {
  'use strict';
  const PH = root.PH = root.PH || {};
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const cap = s => String(s).replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()).replace('Veryhigh', 'Very high');
  let last = null, send = () => {};

  const fmt = (key, v) => {
    const o = PH.difficulty.CUSTOM_OPTIONS[key];
    if (key === 'fingerprintDuration' && v === 0) return 'Infinite';
    if (key === 'setupTime' && v === 0) return 'None';
    if (key === 'weather') return v === 'random' ? 'Random' : PH.misc.WEATHER[v].name;
    return typeof v === 'number' ? v + (o && o.unit || '') : cap(v);
  };
  const options = (list, sel, label) => list.map(v => `<option value="${esc(v)}" ${String(v) === String(sel) ? 'selected' : ''}>${esc(label(v))}</option>`).join('');

  function render(msg, sendFn) {
    last = msg; send = sendFn;
    const view = $('lobbyView');
    const scroll = view.scrollTop, itemScroll = view.querySelector('.ph-items')?.scrollTop || 0;
    const isHost = msg.me === msg.hostUid;
    const cfg = msg.config;
    const prof = msg.profile;
    const level = prof ? prof.level : 0;
    const hostLevel = (msg.players.find(p => p.uid === msg.hostUid) || {}).level || 0;
    const dis = isHost ? '' : 'disabled';

    const mapOptions = PH.maps.LIST.map(m => {
      const locked = !cfg.sandbox && m.level > hostLevel;
      return `<option value="${m.id}" ${cfg.mapId === m.id ? 'selected' : ''} ${locked ? 'disabled' : ''}>${esc(m.name)} · ${cap(m.size)} · ${m.floors.length} fl${locked ? ` · 🔒 Lv ${m.level}` : ''}</option>`;
    }).join('') + `<option value="vote" ${cfg.mapId === 'vote' ? 'selected' : ''}>🗳 Vote for a map</option>`;

    const diffOptions = PH.difficulty.PRESETS.map(p => {
      const locked = !cfg.sandbox && p.unlockLevel > hostLevel;
      return `<option value="${p.id}" ${msg.difficultyId === p.id ? 'selected' : ''} ${locked ? 'disabled' : ''}>${esc(p.name)} (×${p.multiplier})${locked ? ` · 🔒 Lv ${p.unlockLevel}` : ''}</option>`;
    }).join('') + `<option value="custom" ${msg.difficultyId === 'custom' ? 'selected' : ''}>Custom…</option>`;

    const breakdown = msg.zeroReasons.length
      ? `No reward: ${msg.zeroReasons.join(', ')}`
      : (msg.breakdown.length ? msg.breakdown.map(b => `${b.label}: ${fmt(b.key, b.value)}  ${b.weight > 0 ? '+' : ''}${b.weight}`).join('\n') : 'Baseline settings');

    const s = msg.settings;
    const custom = msg.difficultyId === 'custom' ? `
      <div class="ph-custom">
        ${Object.entries(PH.difficulty.CUSTOM_OPTIONS).map(([key, o]) => {
          const values = key === 'forcedGhost' ? ['random', ...PH.ghosts.LIST.map(g => g.id), ...(s[key] === 'hidden' ? ['hidden'] : [])] : o.values;
          const label = v => key === 'forcedGhost' ? (v === 'random' ? 'Random' : v === 'hidden' ? 'Chosen by the host' : PH.ghosts.BY_ID[v].name) : fmt(key, v);
          return `<label><span>${o.label}</span><select data-custom="${key}" ${dis}>${options(values, s[key], label)}</select></label>`;
        }).join('')}
        <fieldset class="ph-cursedpick"><legend>Choose cursed possessions (others random)</legend>
          ${Object.entries(PH.misc.CURSED).map(([id, c]) => `<label><input type="checkbox" data-cursed="${id}" ${dis} ${s.cursedChoices.includes(id) ? 'checked' : ''}> ${c.icon} ${c.name}</label>`).join('')}
        </fieldset>
        <div class="ph-presets">
          ${[0, 1, 2].map(i => `<span>Preset ${i + 1}${prof && prof.presets[i] ? '' : ' (empty)'}
            <button class="btn btn-sm" data-preset-save="${i}">Save</button>
            <button class="btn btn-sm" data-preset-load="${i}" ${dis} ${prof && prof.presets[i] ? '' : 'disabled'}>Load</button></span>`).join('')}
        </div>
      </div>` : `
      <div class="ph-summary">${['evidenceGiven', 'sanityDrain', 'setupTime', 'huntDuration', 'gracePeriod', 'ghostSpeed', 'cursedCount'].map(k => `<span>${PH.difficulty.CUSTOM_OPTIONS[k].label}: <b>${fmt(k, s[k])}</b></span>`).join('')}</div>`;

    const mine = (msg.players.find(p => p.uid === msg.me) || {}).loadout;
    const loadout = mine || Object.fromEntries(PH.equipment.STARTER.map(id => [id, 1]));
    const rows = PH.equipment.LIST.map(e => {
      const tier = cfg.sandbox ? cfg.sandboxTier : (prof && prof.tiers[e.id]) || 1;
      const owned = cfg.sandbox ? e.max : (prof ? prof.owned[e.id] : 0);
      const locked = !cfg.sandbox && level < e.tiers[0].level && !PH.equipment.STARTER.includes(e.id);
      const next = e.tiers[tier];
      const n = loadout[e.id] || 0;
      const upgrade = cfg.sandbox || !next ? '' : `<button class="btn btn-sm" data-tier="${e.id}" ${level < next.level || !prof || prof.money < next.cost ? 'disabled' : ''} title="${esc(next.desc)}">T${tier + 1} · ${level < next.level ? `Lv ${next.level}` : '$' + next.cost}</button>`;
      return `<tr class="${locked ? 'locked' : ''}">
        <td class="ic">${e.icon}</td>
        <td><b>${esc(e.name)}</b> <i class="pips">${'●'.repeat(tier)}${'○'.repeat(3 - tier)}</i><small>${locked ? `Unlocks at level ${e.tiers[0].level}` : esc(e.tiers[tier - 1].desc)}</small></td>
        <td>${upgrade}</td>
        <td class="num">${cfg.sandbox ? '∞' : owned}</td>
        <td>${cfg.sandbox || locked ? '' : `<button class="btn btn-sm" data-buy="${e.id}" ${!prof || prof.money < e.price ? 'disabled' : ''}>+1 $${e.price}</button>`}</td>
        <td class="stepper">${locked || cfg.loadoutRule === 'starter' ? '' : `<button data-bring="${e.id}" data-d="-1">−</button><span>${n}</span><button data-bring="${e.id}" data-d="1" ${n >= Math.min(e.max, owned) ? 'disabled' : ''}>+</button><small>/${e.max}</small>`}</td>
      </tr>`;
    }).join('');

    const team = msg.players.map(p => `<li><span class="dot" style="background:${p.color || '#64748b'}"></span><b>${esc(p.name)}</b> <small>Lv ${p.level}${p.uid === msg.hostUid ? ' · 👑 host' : ''}${p.vote ? ` · votes ${esc(PH.maps.BY_ID[p.vote]?.name || '')}` : ''}</small>
      <div class="loadout-mini">${p.loadout ? Object.entries(p.loadout).map(([id, n]) => `${PH.equipment.BY_ID[id].icon}${n > 1 ? '×' + n : ''}`).join(' ') : 'starter kit'}</div></li>`).join('');

    const pct = prof ? Math.round(100 * prof.into / prof.need) : 0;
    view.innerHTML = `
      <div class="ph-profile">
        <div><small>Level</small><b>${level}</b></div>
        <div class="xp"><div style="width:${pct}%"></div><small>${prof ? `${prof.into} / ${prof.need} XP` : '…'}</small></div>
        <div><small>Money</small><b>$${prof ? prof.money : 0}</b></div>
        <div class="swatches">${PH.misc.PROGRESSION.colors.map(c => `<button data-color="${c}" style="background:${c}" class="${prof && prof.color === c ? 'sel' : ''}" aria-label="Colour ${c}"></button>`).join('')}</div>
      </div>
      <div class="ph-cols">
        <section class="ph-card">
          <h2>Contract</h2>
          ${msg.inGame ? '<p class="ph-warn">A contract is running — you will join as a spectator.</p>' : ''}
          <label><span>Map</span><select data-cfg="mapId" ${dis}>${mapOptions}</select></label>
          ${cfg.mapId === 'vote' || !isHost ? `<label><span>Your map vote</span><select data-vote><option value="">—</option>${PH.maps.LIST.map(m => `<option value="${m.id}" ${(msg.players.find(p => p.uid === msg.me) || {}).vote === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>` : ''}
          <label><span>Difficulty</span><select data-cfg="difficultyId" ${dis || (cfg.mapId === 'training' ? 'disabled' : '')}>${diffOptions}</select></label>
          <label><span>Weather</span><select data-cfg="weather" ${dis}>${options(['default', 'random', ...Object.keys(PH.misc.WEATHER).filter(w => w !== 'blood_moon')], cfg.weather, v => v === 'default' ? 'From difficulty' : fmt('weather', v))}</select></label>
          <label><span>Map memory</span><select data-cfg="mapMemory" ${dis}>${options(['off', 'walls', 'full'], cfg.mapMemory, v => ({ off: 'Off', walls: 'Walls only', full: 'Full' })[v])}</select></label>
          <label><span>Loadouts</span><select data-cfg="loadoutRule" ${dis}>${options(['bring', 'starter'], cfg.loadoutRule, v => v === 'bring' ? 'Bring your own' : 'Starter kit only')}</select></label>
          <label class="check"><input type="checkbox" data-check="originals" ${cfg.originals ? 'checked' : ''} ${dis}> Original ghosts</label>
          <label class="check"><input type="checkbox" data-check="sandbox" ${cfg.sandbox ? 'checked' : ''} ${dis}> Unlock everything (sandbox, no progression)</label>
          ${cfg.sandbox ? `<label><span>Sandbox equipment tier</span><select data-cfg="sandboxTier" ${dis}>${options([1, 2, 3], cfg.sandboxTier, v => 'Tier ' + 'I'.repeat(v))}</select></label>` : ''}
          <div class="ph-mult ${msg.multiplier === 0 ? 'zero' : ''}" title="${esc(breakdown)}">Reward multiplier <b>×${msg.multiplier}</b> <small>ⓘ</small></div>
          ${custom}
          <ul class="ph-team">${team}</ul>
          ${isHost ? `<button class="btn btn-primary btn-lg" data-start ${msg.inGame ? 'disabled' : ''}>Start contract</button>` : '<p class="ph-wait">Waiting for the host to start…</p>'}
        </section>
        <section class="ph-card grow">
          <h2>Truck loadout &amp; shop</h2>
          <div class="ph-items"><table><thead><tr><th></th><th>Equipment</th><th>Upgrade</th><th>Owned</th><th>Buy</th><th>Bring</th></tr></thead><tbody>${rows}</tbody></table></div>
        </section>
      </div>`;
    view.scrollTop = scroll;
    const items = view.querySelector('.ph-items');
    if (items) items.scrollTop = itemScroll;
  }

  function sendLoadout(id, d) {
    const mine = (last.players.find(p => p.uid === last.me) || {}).loadout;
    const items = Object.assign({}, mine || Object.fromEntries(PH.equipment.STARTER.map(x => [x, 1])));
    items[id] = Math.max(0, (items[id] || 0) + d);
    send({ type: 'ph-loadout', items });
  }

  function bind() {
    const view = $('lobbyView');
    view.addEventListener('change', e => {
      const t = e.target;
      if (t.dataset.cfg) send({ type: 'ph-config', patch: { [t.dataset.cfg]: t.dataset.cfg === 'sandboxTier' ? +t.value : t.value } });
      else if (t.dataset.check) send({ type: 'ph-config', patch: { [t.dataset.check]: t.checked } });
      else if (t.dataset.custom) {
        const key = t.dataset.custom;
        const values = PH.difficulty.CUSTOM_OPTIONS[key].values;
        const v = key === 'forcedGhost' ? t.value : values.find(x => String(x) === t.value);
        send({ type: 'ph-config', patch: { custom: { [key]: v } } });
      } else if (t.dataset.cursed) {
        const chosen = [...view.querySelectorAll('[data-cursed]:checked')].map(x => x.dataset.cursed);
        send({ type: 'ph-config', patch: { custom: { cursedChoices: chosen, cursedCount: Math.max(chosen.length, Number(last.settings.cursedCount)) } } });
      } else if (t.hasAttribute('data-vote') && t.value) send({ type: 'ph-vote', mapId: t.value });
    });
    view.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b || b.disabled) return;
      if (b.dataset.buy) send({ type: 'ph-shop', op: 'buy', item: b.dataset.buy, n: 1 });
      else if (b.dataset.tier) send({ type: 'ph-shop', op: 'tier', item: b.dataset.tier });
      else if (b.dataset.bring) sendLoadout(b.dataset.bring, +b.dataset.d);
      else if (b.dataset.color) send({ type: 'ph-color', color: b.dataset.color });
      else if (b.dataset.presetSave !== undefined) send({ type: 'ph-preset', op: 'save', slot: +b.dataset.presetSave });
      else if (b.dataset.presetLoad !== undefined) send({ type: 'ph-preset', op: 'load', slot: +b.dataset.presetLoad });
      else if (b.hasAttribute('data-start')) { PH.audio.init(); send({ type: 'ph-start' }); }
    });
  }

  PH.lobby = { render, bind, esc, fmt };
})(window);
