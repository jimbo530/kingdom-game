'use strict';
// ============================================================================================
//  groupcards.js — the ONE consistent GROUP CARD used across every surface (map home + dashboard).
//  UX-consolidation pass (founder 11-21: "i dont understand how to assign workers or move the caravan").
//  A group card shows, at a glance: WHERE it is, what it's DOING (a jobs summary), its FED state, and
//  three big labeled task buttons — 🚶 Travel · 🛠 Assign jobs · 🎒 Pack food — so the two things the
//  founder couldn't find are a click away on the home surface.
//
//  Pure render helpers (no I/O): the host page passes a group record (the /api/groups shape) + callbacks
//  for the three buttons and gets back a DOM node. Formatters (ETA, fed-state, jobs-summary) are shared so
//  every surface speaks the same language. CJS export (for node tests) + window.GroupCards (browser).
// ============================================================================================

// human ETA for a remainingMs (shared with every surface so the words match).
function fmtEta(ms) {
  if (ms == null) return '';
  if (ms <= 0) return 'arriving';
  const mins = Math.round(ms / 60000);
  if (mins < 60) return mins + ' min';
  const h = Math.floor(mins / 60), m = mins % 60;
  return h + 'h' + (m ? ' ' + m + 'm' : '');
}

// WHERE a group is, in one short phrase (moving → "en route → (q,r), ETA hh:mm"; at rest → "at (q,r)").
function whereText(g) {
  if (g.isMoving && g.inTransit) {
    return `en route → (${g.inTransit.to.q},${g.inTransit.to.r}), ETA ${fmtEta(g.remainingMs != null ? g.remainingMs : (g.etaMs ? g.etaMs - Date.now() : null))}`;
  }
  const at = g.atHex || (g.inTransit ? g.inTransit.to : null);
  return at ? `at (${at.q},${at.r})` : 'somewhere';
}

// a tiny jobs SUMMARY from a {tokenId:job} map: "3 gathering · 2 hunting · 5 idle" (what it's DOING).
// jobNames maps a job key → its display name (from kingdom.config jobs); falls back to the key.
function jobsSummary(jobMap, jobNames) {
  const counts = {};
  for (const job of Object.values(jobMap || {})) { const j = job || 'idle'; counts[j] = (counts[j] || 0) + 1; }
  const order = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  if (!order.length) return 'no workers';
  const working = order.filter(([j]) => j !== 'idle').reduce((a, [, n]) => a + n, 0);
  if (!working) return 'all idle — press Assign jobs';
  return order.map(([j, n]) => `${n} ${(jobNames && jobNames[j]) || j}`).join(' · ');
}

// FED state from the group's levers + whether its food stock is empty. Returns { text, cls }.
//   home eats the granary; an expedition eats its loadout. An empty stock = "unfed (pack food)".
function fedState(g, granary) {
  const stock = g.home ? (granary || {}) : (g.loadout || {});
  const units = Object.values(stock).reduce((a, n) => a + Number(n || 0), 0);
  const mpd = (g.levers && g.levers.mealsPerDay) || 1;
  if (units <= 0) return { text: g.home ? 'granary empty — gather food' : 'no food packed', cls: 'warn' };
  return { text: `${units} food · ${mpd} meal${mpd === 1 ? '' : 's'}/day`, cls: 'ok' };
}

// ── the card node (browser). opts: { selected, jobMap, jobNames, granary, onSelect, onTravel, onAssign, onFood } ──
function renderCard(doc, id, g, opts) {
  opts = opts || {};
  const el = doc.createElement('div');
  el.className = 'gcard' + (g.home ? ' home' : '') + (opts.selected ? ' sel' : '');
  el.dataset.group = id;
  const members = (g.members || []).length;
  const fed = fedState(g, opts.granary);
  const jobs = jobsSummary(opts.jobMap || g.assignments || {}, opts.jobNames);
  const moving = g.isMoving;
  const glyph = g.home ? '\u{1F3D5}' : (moving ? '\u{1F42B}' : '\u{26FA}'); // camp / camel / tent
  el.innerHTML = `
    <div class="gc-head">
      <span class="gc-glyph">${glyph}</span>
      <b class="gc-name">${g.name}</b>
      ${g.home ? '<span class="gc-badge">home</span>' : ''}
      <span class="gc-mem">${members} member${members === 1 ? '' : 's'}</span>
    </div>
    <div class="gc-where ${moving ? 'moving' : ''}">${whereText(g)}</div>
    <div class="gc-jobs"><span class="gc-k">doing:</span> ${jobs}</div>
    <div class="gc-fed ${fed.cls}">${fed.text}</div>
    <div class="gc-btns">
      <button class="gc-btn gc-travel" ${moving ? 'disabled title="already moving"' : ''}>\u{1F6B6} Travel</button>
      <button class="gc-btn gc-assign" ${moving ? 'disabled title="stop to assign"' : ''}>\u{1F6E0} Assign jobs</button>
      <button class="gc-btn gc-food">\u{1F392} Pack food</button>
    </div>`;
  // the whole head selects; the buttons fire their tasks (and select first so the panels target this group).
  el.querySelector('.gc-head').addEventListener('click', () => opts.onSelect && opts.onSelect(id));
  el.querySelector('.gc-where').addEventListener('click', () => opts.onSelect && opts.onSelect(id));
  const wire = (sel, cb) => { const b = el.querySelector(sel); if (b) b.addEventListener('click', (e) => { e.stopPropagation(); if (b.disabled) return; opts.onSelect && opts.onSelect(id); cb && cb(id); }); };
  wire('.gc-travel', opts.onTravel);
  wire('.gc-assign', opts.onAssign);
  wire('.gc-food', opts.onFood);
  return el;
}

const API = { fmtEta, whereText, jobsSummary, fedState, renderCard };
if (typeof module !== 'undefined' && module.exports) module.exports = API;
if (typeof window !== 'undefined') window.GroupCards = API;
