/* Dead End Codex UI — shared helpers (DOM building, formatting, icons, toasts, live region). */
(function () {
  'use strict';
  const DDUI = window.DDUI = window.DDUI || {};
  DDUI.screens = DDUI.screens || {};

  const $ = id => document.getElementById(id);

  /** el('div', {class:'x', text:'hi', on:{click:fn}, dataset:{a:1}, aria:{label:'x'}}, child, child) */
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    if (attrs) {
      for (const k of Object.keys(attrs)) {
        const v = attrs[k];
        if (v == null || v === false) continue;
        if (k === 'class') n.className = v;
        else if (k === 'text') n.textContent = v;
        else if (k === 'html') n.innerHTML = v;
        else if (k === 'on') for (const ev of Object.keys(v)) n.addEventListener(ev, v[ev]);
        else if (k === 'dataset') for (const d of Object.keys(v)) n.dataset[d] = v[d];
        else if (k === 'aria') for (const a of Object.keys(v)) n.setAttribute('aria-' + a, v[a]);
        else if (k === 'style' && typeof v === 'object') { for (const sk of Object.keys(v)) { if (sk.startsWith('--')) n.style.setProperty(sk, v[sk]); else n.style[sk] = v[sk]; } }
        else if (v === true) n.setAttribute(k, '');
        else n.setAttribute(k, v);
      }
    }
    for (const kid of kids) append(n, kid);
    return n;
  }
  function append(parent, kid) {
    if (kid == null || kid === false) return;
    if (Array.isArray(kid)) kid.forEach(k => append(parent, k));
    else parent.appendChild(typeof kid === 'string' || typeof kid === 'number' ? document.createTextNode(String(kid)) : kid);
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function fmtTime(ms) {
    if (ms == null || !isFinite(ms)) return '–:––';
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(r).padStart(2, '0');
  }
  function fmtDuration(ms) {
    const s = Math.round(ms / 1000);
    return s < 60 ? s + 's' : Math.floor(s / 60) + 'm ' + String(s % 60).padStart(2, '0') + 's';
  }
  function utcDate(d) { return (d || new Date()).toISOString().slice(0, 10); }
  function throttle(fn, ms) {
    let last = 0, timer = null, lastArgs;
    return function (...args) {
      lastArgs = args;
      const now = Date.now();
      if (now - last >= ms) { last = now; fn.apply(this, args); }
      else if (!timer) timer = setTimeout(() => { timer = null; last = Date.now(); fn.apply(this, lastArgs); }, ms - (now - last));
    };
  }
  function debounce(fn, ms) { let t; return function (...a) { clearTimeout(t); t = setTimeout(() => fn.apply(this, a), ms); }; }
  function mulberry32(seed) {
    return () => {
      seed |= 0; seed = seed + 0x6D2B79F5 | 0;
      let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  // ── Icons ─────────────────────────────────────────────────────
  const iconCache = new Map();
  const PLACEHOLDER = id => '<svg viewBox="0 0 64 64" aria-hidden="true" focusable="false"><circle cx="32" cy="32" r="24" fill="none" stroke="currentColor" stroke-width="4"/><text x="32" y="42" text-anchor="middle" font-size="28" fill="currentColor" stroke="none">' + esc((id || '?').charAt(0).toUpperCase()) + '</text></svg>';
  /** Inline SVG markup for an icon id with the built-in <title> / role removed (the host element carries the label). */
  function svg(id) {
    let s = iconCache.get(id);
    if (s) return s;
    const lib = window.DD && window.DD.icons;
    if (lib && lib.get) {
      s = lib.get(id).replace(/<title>[^<]*<\/title>/, '').replace(/ role="img" aria-label="[^"]*"/, ' aria-hidden="true" focusable="false"');
    } else s = PLACEHOLDER(id);
    iconCache.set(id, s);
    return s;
  }
  function icon(id, cls) { return el('span', { class: 'dd-ico' + (cls ? ' ' + cls : ''), html: svg(id) }); }

  const RULE_ICON = { 1: 'skeleton', 2: 'goblin', 3: 'rat', 4: 'wolf', 5: 'mimic', 6: 'mage', 7: 'orc', 8: 'vampire', 9: 'giant', 10: 'oracle', 11: 'reaper', 12: 'titan', 13: 'chuck', 14: 'spikes', 15: 'bridge', 16: 'wall', 17: 'lava', 18: 'tunnel', 19: 'number', 20: 'gold', 21: 'torch', 22: 'bow', 23: 'sword', 24: 'mask', 25: 'molotov', L1: 'medusa', L2: 'boss' };
  const ruleIcon = (id, cls) => icon(RULE_ICON[id] || 'unknown', cls);
  /** Original codex title when the codex data is loaded, else the engine's rule title. */
  function ruleTitle(id) {
    if (window.DDCodex && window.DDCodex.titleOf) return window.DDCodex.titleOf(id);
    const r = window.DD && window.DD.RULE_BY_ID && window.DD.RULE_BY_ID[id];
    return r ? r.title : String(id);
  }
  const ruleName = id => (typeof id === 'number' ? 'Rule ' + id : 'Local rule') + ' · ' + ruleTitle(id);

  // ── Toasts + live region ──────────────────────────────────────
  function live(msg) {
    const n = $('ddLive');
    if (!n) return;
    n.textContent = '';
    setTimeout(() => { n.textContent = msg; }, 30);
  }
  function toast(msg, kind, ms) {
    const host = $('ddToasts');
    if (!host) return;
    const t = el('div', { class: 'dd-toast' + (kind ? ' ' + kind : ''), role: 'status', text: msg });
    host.appendChild(t);
    live(msg);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 400); }, ms || 3200);
  }
  function status(msg) { const s = $('status'); if (s) s.textContent = msg; }

  /** Simple confirm dialog (promise). */
  function confirmDialog(title, body, okText, cancelText) {
    return new Promise(resolve => {
      const ov = el('div', { class: 'modal-overlay dd-confirm', role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
      const done = v => { ov.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
      const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } };
      const ok = el('button', { class: 'btn btn-primary btn-sm', type: 'button', text: okText || 'OK', on: { click: () => done(true) } });
      ov.appendChild(el('div', { class: 'modal-card dd-card' },
        el('h2', { text: title }),
        typeof body === 'string' ? el('p', { text: body }) : body,
        el('div', { class: 'dd-row-end' },
          el('button', { class: 'btn btn-back btn-sm', type: 'button', text: cancelText || 'Cancel', on: { click: () => done(false) } }), ok)));
      document.body.appendChild(ov);
      document.addEventListener('keydown', onKey, true);
      ok.focus();
    });
  }

  function typingTarget(e) {
    const t = e.target;
    return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  }
  const reducedMotion = () => document.body.classList.contains('dd-reduce-motion') ||
    (!document.body.classList.contains('dd-allow-motion') && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  DDUI.util = { $, el, clear, esc, clamp, fmtTime, fmtDuration, utcDate, throttle, debounce, mulberry32, svg, icon, ruleIcon, ruleTitle, ruleName, RULE_ICON, live, toast, status, confirmDialog, typingTarget, reducedMotion };
})();
