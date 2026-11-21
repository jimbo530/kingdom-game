'use strict';
// ============================================================================================
//  groups.js — the GROUPS & TRAVEL screen logic. Renders the world map with LIVE group markers
//  (home + expeditions; moving dots interpolated continuously with ETA tooltips), lets the founder
//  select a group → click a hex → confirm travel (distance / hours / food-needed vs loadout), and
//  manage expeditions (form / disband / loadout / levers). Reads/writes the /api/groups/* API.
//  Uses window.Travel (travel.js) for the SAME math the server runs (pixel interpolation of dots).
// ============================================================================================
const $ = (id) => document.getElementById(id);
const SVGNS = 'http://www.w3.org/2000/svg';
const HEX_SIZE = 30;

const state = {
  center: { q: 0, r: 0 }, radius: 4, origin: { q: 0, r: 0 }, seed: '',
  hexes: [], groups: {}, granary: {}, markers: [],
  selectedGroup: null,   // group id selected for travel
  dest: null,            // {q,r} pending destination
  formPick: new Set(),   // member ids picked for a new expedition
  homeMembers: [],
};

// pointy-top axial → pixel (matches world.js + map.js)
function hexToPixel(q, r) { return { x: HEX_SIZE * Math.sqrt(3) * (q + r / 2), y: HEX_SIZE * 1.5 * r }; }
function hexCorners(cx, cy) {
  const pts = [];
  for (let i = 0; i < 6; i++) { const a = Math.PI / 180 * (60 * i - 30); pts.push([cx + HEX_SIZE * Math.cos(a), cy + HEX_SIZE * Math.sin(a)]); }
  return pts;
}
// biome base colors (mirror map.js TERRAIN) for a quick fill (no patterns needed on this screen)
const BIOME_COLOR = { forest:'#2f5a33', hills:'#6b6a42', grassland:'#6f8f3f', dry_grass:'#9c8f4a', mountains:'#7d7d85', river:'#3f6f8f', desert:'#b89b5e' };

let viewOff = { x: 0, y: 0 };
function computeOffsets() {
  const cpx = hexToPixel(state.center.q, state.center.r);
  viewOff = { x: 800 / 2 - cpx.x, y: 640 / 2 - cpx.y };
}

function drawMap() {
  const svg = $('map'); svg.innerHTML = '';
  computeOffsets();
  const byKey = {};
  for (const h of state.hexes) byKey[h.q + ',' + h.r] = h;

  // hex tiles
  for (const h of state.hexes) {
    const { x, y } = hexToPixel(h.q, h.r);
    const px = x + viewOff.x, py = y + viewOff.y;
    const poly = document.createElementNS(SVGNS, 'polygon');
    poly.setAttribute('points', hexCorners(px, py).map((p) => p.join(',')).join(' '));
    let cls = 'hex';
    if (h.materialized) cls += ' materialized'; else if (h.explored) cls += ' explored'; else cls += ' fog';
    if (state.dest && state.dest.q === h.q && state.dest.r === h.r) cls += ' dest';
    poly.setAttribute('class', cls);
    poly.setAttribute('fill', BIOME_COLOR[h.biome] || '#333');
    poly.addEventListener('click', () => onHexClick(h));
    svg.appendChild(poly);
    const t = document.createElementNS(SVGNS, 'text');
    t.setAttribute('class', 'hexlabel'); t.setAttribute('x', px); t.setAttribute('y', py + HEX_SIZE - 6);
    t.textContent = h.q + ',' + h.r; svg.appendChild(t);
  }

  // the selected group's pending path (gold dashed line) + any moving group's remaining path
  drawPaths(svg);
  // group markers (home camp + expedition dots, interpolated for movers)
  drawMarkers(svg);
}

// pixel position for a marker — interpolate between currentHex and nextHex by legFraction while moving.
function markerPixel(mk) {
  if (mk.isMoving && mk.currentHex && mk.nextHex) {
    const a = hexToPixel(mk.currentHex.q, mk.currentHex.r);
    const b = hexToPixel(mk.nextHex.q, mk.nextHex.r);
    const f = mk.legFraction;
    return { x: a.x + (b.x - a.x) * f + viewOff.x, y: a.y + (b.y - a.y) * f + viewOff.y };
  }
  const h = mk.atHex || mk.currentHex || { q: 0, r: 0 };
  const px = hexToPixel(h.q, h.r);
  return { x: px.x + viewOff.x, y: px.y + viewOff.y };
}

function drawPaths(svg) {
  for (const mk of state.markers) {
    if (!mk.isMoving || !mk.to) continue;
    // draw the straight path from current position to destination
    const path = window.Travel.linePath(mk.currentHex.q, mk.currentHex.r, mk.to.q, mk.to.r);
    let d = '';
    path.forEach((h, i) => { const px = hexToPixel(h.q, h.r); d += (i === 0 ? 'M' : 'L') + (px.x + viewOff.x) + ' ' + (px.y + viewOff.y) + ' '; });
    const line = document.createElementNS(SVGNS, 'path');
    line.setAttribute('class', 'pathline'); line.setAttribute('d', d); svg.appendChild(line);
  }
  // the pending (not-yet-committed) travel preview for the selected group
  if (state.selectedGroup && state.dest) {
    const g = state.markers.find((m) => m.id === state.selectedGroup);
    if (g && !g.isMoving && g.atHex) {
      const path = window.Travel.linePath(g.atHex.q, g.atHex.r, state.dest.q, state.dest.r);
      let d = '';
      path.forEach((h, i) => { const px = hexToPixel(h.q, h.r); d += (i === 0 ? 'M' : 'L') + (px.x + viewOff.x) + ' ' + (px.y + viewOff.y) + ' '; });
      const line = document.createElementNS(SVGNS, 'path');
      line.setAttribute('class', 'pathline'); line.setAttribute('d', d); line.setAttribute('stroke', '#5f9ea0'); svg.appendChild(line);
    }
  }
}

function drawMarkers(svg) {
  for (const mk of state.markers) {
    const { x, y } = markerPixel(mk);
    const g = document.createElementNS(SVGNS, 'g');
    // a dot + glyph
    const circ = document.createElementNS(SVGNS, 'circle');
    circ.setAttribute('cx', x); circ.setAttribute('cy', y); circ.setAttribute('r', mk.home ? 13 : 11);
    circ.setAttribute('fill', mk.id === state.selectedGroup ? '#d4af37' : (mk.home ? '#3f6f8f' : '#3b5233'));
    circ.setAttribute('stroke', '#0e130e'); circ.setAttribute('stroke-width', '2');
    circ.style.cursor = 'pointer';
    circ.addEventListener('click', () => selectGroup(mk.id));
    g.appendChild(circ);
    const glyph = document.createElementNS(SVGNS, 'text');
    glyph.setAttribute('class', 'marker'); glyph.setAttribute('x', x); glyph.setAttribute('y', y + 1);
    glyph.setAttribute('font-size', '13'); glyph.setAttribute('dominant-baseline', 'central');
    glyph.textContent = mk.home ? '\u{1F3D5}' : (mk.isMoving ? '\u{1F42B}' : '⛺'); // camp / camel / tent
    g.appendChild(glyph);
    // a small count badge
    const cnt = document.createElementNS(SVGNS, 'text');
    cnt.setAttribute('class', 'marker'); cnt.setAttribute('x', x + (mk.home ? 13 : 11)); cnt.setAttribute('y', y - 8);
    cnt.setAttribute('font-size', '9'); cnt.setAttribute('fill', '#d8e0cf'); cnt.textContent = mk.members;
    g.appendChild(cnt);
    // ETA tooltip (title) for movers
    const title = document.createElementNS(SVGNS, 'title');
    title.textContent = mk.isMoving ? `${mk.name}: ${fmtEta(mk.remainingMs)} to (${mk.to.q},${mk.to.r})` : `${mk.name} — ${mk.members} here`;
    g.appendChild(title);
    svg.appendChild(g);
  }
}

function fmtEta(ms) {
  if (ms <= 0) return 'arriving';
  const mins = Math.round(ms / 60000);
  if (mins < 60) return mins + ' min';
  const h = Math.floor(mins / 60), m = mins % 60;
  return h + 'h' + (m ? ' ' + m + 'm' : '');
}

// ── interactions ──────────────────────────────────────────────────────────────────────────
function selectGroup(id) {
  state.selectedGroup = (state.selectedGroup === id) ? null : id;
  state.dest = null;
  $('confirmPanel').style.display = 'none';
  renderGroups(); drawMap(); renderDetail();
  $('selhint').textContent = state.selectedGroup ? `selected: ${state.groups[state.selectedGroup].name} — click a hex` : '';
}

async function onHexClick(h) {
  if (!state.selectedGroup) { $('selhint').textContent = 'pick a group first (click a marker or a group card)'; return; }
  const g = state.groups[state.selectedGroup];
  if (g.isMoving) { $('selhint').textContent = `${g.name} is already moving — wait for arrival`; return; }
  state.dest = { q: h.q, r: h.r };
  drawMap();
  // estimate
  const est = await fetch(`/api/groups/estimate?id=${state.selectedGroup}&q=${h.q}&r=${h.r}`).then((r) => r.json());
  const prov = est.provisioned ? '<span class="ok">loadout OK</span>' : `<span class="warn">loadout short (${est.loadoutUnits}/${est.foodNeeded})</span>`;
  const stopOk = est.stop && est.stop.ok;
  $('confirmPanel').style.display = '';
  $('confirm').innerHTML = `
    <div><b style="color:var(--gold)">${g.name}</b> &rarr; <b>${est.destLabel}</b> <span class="k">(${h.q},${h.r})</span></div>
    <div class="row k">distance <b style="color:var(--ink)">${est.legs}</b> hexes · ~<b style="color:var(--ink)">${est.hours}</b> h · food needed ~<b style="color:var(--ink)">${est.foodNeeded}</b> ${g.home ? '' : prov}</div>
    ${stopOk ? '' : `<div class="warn">cannot stop: ${est.stop.reason}</div>`}
    <div class="row">
      <button class="primary" id="gobtn" ${stopOk ? '' : 'disabled'}>&#128747; March there (${est.legs} hex${est.legs===1?'':'es'})</button>
      <button id="cancelbtn">cancel</button>
    </div>
    <div class="hint">Travel is ~30 min/hex. The dot moves in real time; the group works nothing until it stops.</div>`;
  $('gobtn').onclick = () => commitTravel(h);
  $('cancelbtn').onclick = () => { state.dest = null; $('confirmPanel').style.display = 'none'; drawMap(); };
}

async function commitTravel(h) {
  const r = await fetch('/api/groups/travel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: state.selectedGroup, q: h.q, r: h.r }) });
  const j = await r.json();
  if (!r.ok) { $('confirm').innerHTML += `<div class="warn">${j.error}</div>`; return; }
  state.dest = null; $('confirmPanel').style.display = 'none';
  await refresh();
}

// ── form / loadout / levers / disband ───────────────────────────────────────────────────────
function renderFormMembers() {
  const el = $('formmembers'); el.innerHTML = '';
  if (!state.homeMembers.length) { el.innerHTML = '<span class="k" style="color:var(--dim)">(home is empty — recall an expedition)</span>'; return; }
  for (const id of state.homeMembers) {
    const chip = document.createElement('span');
    chip.className = 'memchip' + (state.formPick.has(id) ? ' pick' : '');
    chip.textContent = '#' + id;
    chip.onclick = () => { state.formPick.has(id) ? state.formPick.delete(id) : state.formPick.add(id); renderFormMembers(); };
    el.appendChild(chip);
  }
}

async function formExpedition() {
  const id = $('newid').value.trim(), name = $('newname').value.trim();
  const members = [...state.formPick];
  if (!id || !members.length) { $('formmsg').innerHTML = '<span class="warn">need an id and at least one member</span>'; return; }
  const r = await fetch('/api/groups/form', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, name, members }) });
  const j = await r.json();
  if (!r.ok) { $('formmsg').innerHTML = `<span class="warn">${j.error}</span>`; return; }
  $('newid').value = ''; $('newname').value = ''; state.formPick.clear();
  $('formmsg').innerHTML = '<span class="ok">expedition formed</span>';
  await refresh();
}

function renderDetail() {
  const el = $('detail'); const wrap = $('grpDetail');
  if (!state.selectedGroup) { wrap.style.display = 'none'; return; }
  const g = state.groups[state.selectedGroup];
  wrap.style.display = '';
  const where = g.isMoving ? `<span class="moving">&#128747; moving &rarr; (${g.inTransit.to.q},${g.inTransit.to.r}) · ETA ${fmtEta(g.remainingMs)}</span>`
    : `at (${g.atHex.q},${g.atHex.r})`;
  const lv = g.levers || { mealsPerDay: 1, pullFrom: 'bottom', autoEat: true };
  const loadoutStr = Object.entries(g.loadout || {}).map(([s, n]) => `${s} ${n}`).join(' · ') || '(empty)';
  const granaryStr = Object.entries(state.granary || {}).map(([s, n]) => `${s} ${n}`).join(' · ') || '(empty — gather to fill)';
  let html = `
    <div><b style="color:var(--gold)">${g.name}</b> ${g.home ? '<span class="badge">home</span>' : ''} <span class="k">${where}</span></div>
    <div class="k" style="margin-top:4px">members: ${(g.members || []).map((m) => '#' + m).join(' ') || '(none)'}</div>`;
  // levers
  html += `<div class="row" style="margin-top:8px">
      <span class="k">meals/day</span>
      <select id="mpd">${[1,2,3,4,5].map((n) => `<option value="${n}" ${n===lv.mealsPerDay?'selected':''}>${n}</option>`).join('')}</select>
      <span class="k">pull</span>
      <select id="pull"><option value="bottom" ${lv.pullFrom==='bottom'?'selected':''}>cheapest</option><option value="top" ${lv.pullFrom==='top'?'selected':''}>best</option></select>
      <label class="k"><input type="checkbox" id="auto" ${lv.autoEat!==false?'checked':''}> auto-eat</label>
    </div>`;
  if (!g.home) {
    html += `<div class="hint" style="margin-top:6px">Loadout (the expedition's own food): <b class="k">${loadoutStr}</b></div>`;
    html += `<div class="hint">Granary (home stock): <b class="k">${granaryStr}</b></div>`;
    if (g.atHex && g.atHex.q === state.origin.q && g.atHex.r === state.origin.r) {
      // loadout editor — a simple MEAT allocator (extendable to all foods)
      html += `<div class="row" style="margin-top:6px"><span class="k">pack MEAT</span><input id="ldmeat" type="number" min="0" value="${(g.loadout||{}).MEAT||0}" size="5" style="width:70px"><button id="ldbtn">allocate</button></div>`;
    } else {
      html += `<div class="hint">(loadout can only be changed at origin)</div>`;
    }
    html += `<div class="row" style="margin-top:6px"><button id="disbandbtn" ${g.isMoving || !(g.atHex && g.atHex.q===state.origin.q && g.atHex.r===state.origin.r) ? 'disabled' : ''}>disband (recall to home)</button></div>`;
  }
  html += `<div class="row"><a href="local.html?q=${g.atHex?g.atHex.q:g.inTransit.to.q}&r=${g.atHex?g.atHex.r:g.inTransit.to.r}">&#127795; view local zone &rarr;</a></div>`;
  el.innerHTML = html;

  // wire lever changes
  const saveLevers = async () => {
    await fetch('/api/groups/levers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: state.selectedGroup, levers: { mealsPerDay: Number($('mpd').value), pullFrom: $('pull').value, autoEat: $('auto').checked } }) });
    await refresh(true);
  };
  $('mpd').onchange = saveLevers; $('pull').onchange = saveLevers; $('auto').onchange = saveLevers;
  if ($('ldbtn')) $('ldbtn').onclick = async () => {
    const r = await fetch('/api/groups/loadout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: state.selectedGroup, items: { MEAT: Number($('ldmeat').value) || 0 } }) });
    const j = await r.json(); if (!r.ok) alert(j.error); await refresh(true);
  };
  if ($('disbandbtn')) $('disbandbtn').onclick = async () => {
    if (!confirm('Recall ' + g.name + ' to home and disband?')) return;
    const r = await fetch('/api/groups/disband', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: state.selectedGroup }) });
    const j = await r.json(); if (!r.ok) { alert(j.error); return; }
    state.selectedGroup = null; await refresh();
  };
}

function renderGroups() {
  const el = $('groups'); el.innerHTML = '';
  for (const [id, g] of Object.entries(state.groups)) {
    const div = document.createElement('div');
    div.className = 'grp' + (g.home ? ' home' : '') + (id === state.selectedGroup ? ' sel' : '');
    const where = g.isMoving ? `<span class="moving">&#128747; &rarr; (${g.inTransit.to.q},${g.inTransit.to.r}) · ${fmtEta(g.remainingMs)}</span>` : `at (${g.atHex.q},${g.atHex.r})`;
    div.innerHTML = `<div><b>${g.name}</b> <span class="k">${(g.members||[]).length} member${(g.members||[]).length===1?'':'s'}</span></div><div class="k">${where}</div>`;
    div.onclick = () => selectGroup(id);
    el.appendChild(div);
  }
}

// ── data ────────────────────────────────────────────────────────────────────────────────────
async function loadMap() {
  const r = await fetch(`/api/world/map?q=${state.center.q}&r=${state.center.r}&radius=${state.radius}`).then((x) => x.json());
  state.hexes = r.hexes; state.origin = r.origin; state.seed = r.worldSeed; state.radius = r.radius;
}
async function loadGroups() {
  const g = await fetch('/api/groups').then((x) => x.json());
  state.groups = g.groups; state.granary = g.granary || {};
  state.homeMembers = (g.groups.home && g.groups.home.members) || [];
  const m = await fetch('/api/groups/markers').then((x) => x.json());
  state.markers = m.markers;
}

async function refresh(skipMap) {
  if (!skipMap) await loadMap();
  await loadGroups();
  renderGroups(); renderFormMembers(); renderDetail(); drawMap();
}

// live ticking: re-fetch markers every 5s (positions are server-computed), and smoothly re-interpolate
// moving dots every 1s client-side using the SAME Travel math (no server round-trip for the tween).
function startLiveTick() {
  setInterval(async () => { try { const m = await fetch('/api/groups/markers').then((x) => x.json()); state.markers = m.markers; drawMap(); renderGroups(); } catch {} }, 5000);
  setInterval(() => {
    // client-side tween: advance moving markers by recomputing position from their transit if we have it.
    let anyMoving = false;
    for (const mk of state.markers) {
      const g = state.groups[mk.id];
      if (g && g.isMoving && g.inTransit) {
        const pos = window.Travel.positionAtTime(g.inTransit, Date.now());
        mk.isMoving = !pos.arrived; mk.currentHex = pos.currentHex; mk.nextHex = pos.nextHex; mk.legFraction = pos.legFraction; mk.remainingMs = pos.remainingMs;
        anyMoving = true;
      }
    }
    if (anyMoving) drawMap();
  }, 1000);
}

$('formbtn').onclick = formExpedition;
$('localnav').onclick = (e) => { e.preventDefault(); const g = state.selectedGroup && state.groups[state.selectedGroup]; const h = g ? (g.atHex || g.inTransit.to) : state.origin; location.href = `local.html?q=${h.q}&r=${h.r}`; };

refresh().then(startLiveTick);
