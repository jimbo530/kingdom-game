'use strict';
// ============================================================================================
//  map.js — THE HOME SURFACE (UX-consolidation 11-21). The World Map is now the base of operations:
//  it renders the endless world (per-terrain patterns, fog/explored/materialized) WITH live group
//  markers, and docks a GROUP PANEL where every group is a card with three task buttons —
//  🚶 Travel · 🛠 Assign jobs · 🎒 Pack food (groupcards.js). The founder's two lost flows now live here:
//
//   • TRAVEL = GUIDED: press Travel on a card → a banner appears ("Click a hex to travel to"), the map
//     enters TARGETING mode (crosshair + gold hover) → click a hex → a confirm box (distance · hours ·
//     food packed vs needed · March / Cancel). Escape or Cancel exits targeting. After March the card
//     shows the live "en route → (q,r), ETA" readout.
//   • ASSIGN JOBS = PER-MEMBER DROPDOWNS: press Assign jobs → a panel lists the group's members, each with
//     a job dropdown built from the group's CURRENT hex's available jobs (+ build/clear when projects
//     exist, + socialize/mill/idle). Each option shows the job's site capacity ("2 slots") + assigned
//     count. One change = one save (HOME → /api/assignments; expeditions → /api/groups/assign).
//   • PACK FOOD = the loadout allocator + feeding levers (/api/groups/loadout + /api/groups/levers).
//
//  Reuses the SAME travel math (window.Travel) the server runs (dot interpolation) and the existing APIs —
//  no new endpoints. Deep-linkable: map.html?group=<id>&do=travel|assign|food opens that task on load.
// ============================================================================================
const $ = (id) => document.getElementById(id);
const SVGNS = 'http://www.w3.org/2000/svg';
const ART = '/kingdom-art/';
const HEX_SIZE = 30;

const state = {
  center: { q: 0, r: 0 }, radius: 4, origin: { q: 0, r: 0 }, seed: '',
  hexes: [], groups: {}, granary: {}, markers: [],
  cfg: null,                 // kingdom.config (jobs/foods) — for job names + food allocation
  names: {}, worldSeed: '', collection: '',  // ⭐ citizen names (names.js) — custom registry + auto-name inputs
  selectedGroup: null,       // the group a task panel targets
  targeting: false,          // guided-travel: map is waiting for a destination click
  dest: null,                // pending destination {q,r}
  hexCache: {},              // q,r → /api/world/hex payload (for the assign panel's available jobs)
  formPick: new Set(),
  homeMembers: [],
};

// ── terrain patterns (one per land type — founder art-direction; generated fallback, PNG override) ──
const TERRAIN = {
  forest:    { color:'#2f5a33', ink:'#6fae63', motif:'trees'   },
  hills:     { color:'#6b6a42', ink:'#b7b06a', motif:'bumps'   },
  grassland: { color:'#6f8f3f', ink:'#a7c56a', motif:'tufts'   },
  dry_grass: { color:'#9c8f4a', ink:'#cbb970', motif:'tufts'   },
  mountains: { color:'#7d7d85', ink:'#c2c2cc', motif:'peaks'   },
  river:     { color:'#3f6f8f', ink:'#8fc3dd', motif:'waves'   },
  desert:    { color:'#b89b5e', ink:'#e4cf96', motif:'dots'    },
};
function makePattern(key) {
  const t = TERRAIN[key];
  const p = document.createElementNS(SVGNS, 'pattern');
  p.setAttribute('id', 'pat-' + key); p.setAttribute('patternUnits', 'userSpaceOnUse');
  p.setAttribute('width', '16'); p.setAttribute('height', '16');
  const bg = document.createElementNS(SVGNS, 'rect');
  bg.setAttribute('width', '16'); bg.setAttribute('height', '16'); bg.setAttribute('fill', t.color);
  p.appendChild(bg);
  const add = (el) => p.appendChild(el);
  const mk = (tag, attrs) => { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
  const ink = t.ink;
  switch (t.motif) {
    case 'trees': [[4,5],[11,9],[7,13]].forEach(([x,y]) => { add(mk('circle',{cx:x,cy:y,r:1.7,fill:ink,opacity:.75})); add(mk('rect',{x:x-0.5,y:y,width:1,height:2.5,fill:ink,opacity:.5})); }); break;
    case 'bumps': [2,10].forEach((y) => add(mk('path',{d:`M0 ${y+4} q4 -4 8 0 q4 4 8 0`,fill:'none',stroke:ink,'stroke-width':1,opacity:.6}))); break;
    case 'tufts': [[3,13],[8,15],[13,12]].forEach(([x,y]) => { for (const dx of [-1.5,0,1.5]) add(mk('line',{x1:x,y1:y,x2:x+dx,y2:y-4,stroke:ink,'stroke-width':0.9,opacity:.7})); }); break;
    case 'peaks': add(mk('path',{d:'M1 14 L6 4 L11 14 Z',fill:'none',stroke:ink,'stroke-width':1,opacity:.7})); add(mk('path',{d:'M8 15 L12 8 L16 15',fill:'none',stroke:ink,'stroke-width':1,opacity:.5})); break;
    case 'waves': [3,8,13].forEach((y) => add(mk('path',{d:`M0 ${y} q4 -3 8 0 q4 3 8 0`,fill:'none',stroke:ink,'stroke-width':1,opacity:.65}))); break;
    case 'dots': [[4,4],[12,7],[7,12],[14,13]].forEach(([x,y]) => add(mk('circle',{cx:x,cy:y,r:1,fill:ink,opacity:.6}))); break;
  }
  return p;
}
function tryArtPattern(key) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const p = document.createElementNS(SVGNS, 'pattern');
      p.setAttribute('id', 'pat-' + key); p.setAttribute('patternUnits', 'userSpaceOnUse');
      p.setAttribute('width', '40'); p.setAttribute('height', '40');
      const im = document.createElementNS(SVGNS, 'image');
      im.setAttribute('href', ART + 'pattern-' + key + '.png'); im.setAttribute('width', '40'); im.setAttribute('height', '40');
      p.appendChild(im); resolve(p);
    };
    img.onerror = () => resolve(null);
    img.src = ART + 'pattern-' + key + '.png';
  });
}

// pointy-top axial → pixel (matches world.js geometry exactly).
function hexToPixel(q, r) { return { x: HEX_SIZE * Math.sqrt(3) * (q + r / 2), y: HEX_SIZE * 1.5 * r }; }
function hexCorners(cx, cy) {
  const pts = [];
  for (let i = 0; i < 6; i++) { const a = Math.PI / 180 * (60 * i - 30); pts.push([cx + HEX_SIZE * Math.cos(a), cy + HEX_SIZE * Math.sin(a)]); }
  return pts;
}

let viewOff = { x: 0, y: 0 };
function computeOffsets() { const cpx = hexToPixel(state.center.q, state.center.r); viewOff = { x: 800 / 2 - cpx.x, y: 640 / 2 - cpx.y }; }

async function buildDefs(svg) {
  const defs = document.createElementNS(SVGNS, 'defs');
  for (const key of Object.keys(TERRAIN)) { const art = await tryArtPattern(key); defs.appendChild(art || makePattern(key)); }
  svg.appendChild(defs);
}

function render() { const svg = $('map'); svg.innerHTML = ''; buildDefs(svg).then(() => { drawHexes(svg); drawPaths(svg); drawMarkers(svg); }); }

function drawHexes(svg) {
  computeOffsets();
  for (const h of state.hexes) {
    const { x, y } = hexToPixel(h.q, h.r);
    const px = x + viewOff.x, py = y + viewOff.y;
    const poly = document.createElementNS(SVGNS, 'polygon');
    poly.setAttribute('points', hexCorners(px, py).map((p) => p.join(',')).join(' '));
    let cls = 'hex';
    if (h.materialized) cls += ' materialized'; else if (h.explored) cls += ' explored'; else cls += ' fog';
    if (state.dest && state.dest.q === h.q && state.dest.r === h.r) cls += ' dest';
    poly.setAttribute('class', cls);
    poly.setAttribute('fill', 'url(#pat-' + h.biome + ')');
    poly.dataset.q = h.q; poly.dataset.r = h.r;
    poly.addEventListener('click', () => onHexClick(h));
    svg.appendChild(poly);
    const t = document.createElementNS(SVGNS, 'text');
    t.setAttribute('class', 'hexlabel'); t.setAttribute('x', px); t.setAttribute('y', py + HEX_SIZE - 6);
    t.textContent = h.q + ',' + h.r; svg.appendChild(t);
    // ⭐ SETTLEMENT NAME (christened) — the map becomes real cartography as hexes take names.
    if (h.placeName) {
      const nm = document.createElementNS(SVGNS, 'text');
      nm.setAttribute('x', px); nm.setAttribute('y', py - HEX_SIZE + 10); nm.setAttribute('text-anchor', 'middle');
      nm.setAttribute('font-size', '10'); nm.setAttribute('fill', '#d4af37'); nm.setAttribute('font-family', 'Georgia,serif'); nm.style.pointerEvents = 'none';
      nm.textContent = h.placeName; svg.appendChild(nm);
    }
    // static markers: origin camp / another claim / jackpot (group markers drawn separately on top)
    let marker = '';
    if (h.isOrigin) marker = '\u{1F3D5}';
    else if (h.claim) marker = '\u{1F6A9}';
    if (marker) { const m = document.createElementNS(SVGNS, 'text'); m.setAttribute('class', 'marker'); m.setAttribute('x', px + HEX_SIZE * 0.55); m.setAttribute('y', py - HEX_SIZE * 0.4); m.setAttribute('font-size', '11'); m.textContent = marker; svg.appendChild(m); }
    if (h.materialized && h.jackpot) { const j = document.createElementNS(SVGNS, 'text'); j.setAttribute('class', 'marker'); j.setAttribute('x', px - HEX_SIZE * 0.55); j.setAttribute('y', py - HEX_SIZE * 0.4); j.setAttribute('font-size', '11'); j.textContent = '⭐'; svg.appendChild(j); }
  }
}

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
  // each moving group's remaining path (gold dashed)
  for (const mk of state.markers) {
    if (!mk.isMoving || !mk.to) continue;
    const path = window.Travel.linePath(mk.currentHex.q, mk.currentHex.r, mk.to.q, mk.to.r);
    let d = '';
    path.forEach((h, i) => { const px = hexToPixel(h.q, h.r); d += (i === 0 ? 'M' : 'L') + (px.x + viewOff.x) + ' ' + (px.y + viewOff.y) + ' '; });
    const line = document.createElementNS(SVGNS, 'path'); line.setAttribute('class', 'pathline'); line.setAttribute('d', d); svg.appendChild(line);
  }
  // the pending (targeting) preview for the selected group → its destination (teal dashed)
  if (state.selectedGroup && state.dest) {
    const g = state.markers.find((m) => m.id === state.selectedGroup);
    if (g && !g.isMoving && g.atHex) {
      const path = window.Travel.linePath(g.atHex.q, g.atHex.r, state.dest.q, state.dest.r);
      let d = '';
      path.forEach((h, i) => { const px = hexToPixel(h.q, h.r); d += (i === 0 ? 'M' : 'L') + (px.x + viewOff.x) + ' ' + (px.y + viewOff.y) + ' '; });
      const line = document.createElementNS(SVGNS, 'path'); line.setAttribute('class', 'pathline'); line.setAttribute('d', d); line.setAttribute('stroke', '#5f9ea0'); svg.appendChild(line);
    }
  }
}

function drawMarkers(svg) {
  for (const mk of state.markers) {
    const { x, y } = markerPixel(mk);
    const g = document.createElementNS(SVGNS, 'g');
    const circ = document.createElementNS(SVGNS, 'circle');
    circ.setAttribute('cx', x); circ.setAttribute('cy', y); circ.setAttribute('r', mk.home ? 13 : 11);
    circ.setAttribute('fill', mk.id === state.selectedGroup ? '#d4af37' : (mk.home ? '#3f6f8f' : '#3b5233'));
    circ.setAttribute('stroke', '#0e130e'); circ.setAttribute('stroke-width', '2'); circ.style.cursor = 'pointer';
    circ.addEventListener('click', (e) => { e.stopPropagation(); selectGroup(mk.id); });
    g.appendChild(circ);
    const glyph = document.createElementNS(SVGNS, 'text');
    glyph.setAttribute('class', 'marker'); glyph.setAttribute('x', x); glyph.setAttribute('y', y + 1);
    glyph.setAttribute('font-size', '13'); glyph.setAttribute('dominant-baseline', 'central');
    glyph.textContent = mk.home ? '\u{1F3D5}' : (mk.isMoving ? '\u{1F42B}' : '⛺');
    g.appendChild(glyph);
    const cnt = document.createElementNS(SVGNS, 'text');
    cnt.setAttribute('class', 'marker'); cnt.setAttribute('x', x + (mk.home ? 13 : 11)); cnt.setAttribute('y', y - 8);
    cnt.setAttribute('font-size', '9'); cnt.setAttribute('fill', '#d8e0cf'); cnt.textContent = mk.members; g.appendChild(cnt);
    const title = document.createElementNS(SVGNS, 'title');
    title.textContent = mk.isMoving ? `${mk.name}: ${window.GroupCards.fmtEta(mk.remainingMs)} to (${mk.to.q},${mk.to.r})` : `${mk.name} — ${mk.members} here (click to select)`;
    g.appendChild(title);
    svg.appendChild(g);
  }
}

// ── group panel (cards) ──────────────────────────────────────────────────────────────────────
function jobNames() { const j = {}; for (const [k, v] of Object.entries((state.cfg && state.cfg.jobs) || {})) j[k] = v.name; return j; }

// the current {tokenId:job} map for a group (home reads assignments; expedition reads group.assignments).
function jobMapFor(id, g) {
  if (g.home) return state.homeJobMap || {};
  return g.assignments || {};
}

function renderGroups() {
  const el = $('groups'); el.innerHTML = '';
  const names = jobNames();
  const opts = {
    jobNames: names, granary: state.granary,
    onSelect: selectGroup,
    onTravel: (id) => { selectGroup(id, true); beginTargeting(); },
    onAssign: (id) => { selectGroup(id, true); openAssign(id); },
    onFood: (id) => { selectGroup(id, true); openFood(id); },
  };
  for (const [id, g] of Object.entries(state.groups)) {
    const card = window.GroupCards.renderCard(document, id, g, { ...opts, selected: id === state.selectedGroup, jobMap: jobMapFor(id, g) });
    el.appendChild(card);
  }
  $('grouphint').textContent = state.selectedGroup ? `selected: ${state.groups[state.selectedGroup].name}` : 'pick a group to act';
}

function selectGroup(id, keepPanels) {
  state.selectedGroup = (!keepPanels && state.selectedGroup === id) ? null : id;
  if (!keepPanels) { closeTargeting(); closeTask(); state.dest = null; $('confirmPanel').style.display = 'none'; }
  renderGroups(); render();
}

// ── GUIDED TRAVEL ────────────────────────────────────────────────────────────────────────────
function beginTargeting() {
  const g = state.selectedGroup && state.groups[state.selectedGroup];
  if (!g) return;
  if (g.isMoving) { $('grouphint').textContent = `${g.name} is already moving`; return; }
  closeTask();
  state.targeting = true; state.dest = null;
  $('map').classList.add('targeting');
  $('targetMsg').textContent = `Click a hex to send ${g.name} there.`;
  $('targetBanner').classList.add('show');
}
function closeTargeting() {
  state.targeting = false;
  $('map').classList.remove('targeting');
  $('targetBanner').classList.remove('show');
}

async function onHexClick(h) {
  if (!state.targeting) {
    // not in travel mode: a hex click jumps into that hex's local zone (discoverable drill-down)
    location.href = `local.html?q=${h.q}&r=${h.r}`; return;
  }
  const g = state.groups[state.selectedGroup];
  if (!g || g.isMoving) return;
  state.dest = { q: h.q, r: h.r };
  render();
  const est = await fetch(`/api/groups/estimate?id=${state.selectedGroup}&q=${h.q}&r=${h.r}`).then((r) => r.json());
  const packed = est.loadoutUnits != null ? est.loadoutUnits : 0;
  const prov = g.home ? '' : (est.provisioned ? '<span class="ok">food packed OK</span>' : `<span class="warn">short on food (packed ${packed} / need ${est.foodNeeded})</span>`);
  const stopOk = est.stop && est.stop.ok;
  $('confirmPanel').style.display = '';
  $('confirm').innerHTML = `
    <div><b style="color:var(--gold)">${g.name}</b> &rarr; <b>${est.destLabel}</b> <span style="color:var(--dim)">(${h.q},${h.r})</span></div>
    <div class="row" style="color:var(--dim)">distance <b style="color:var(--ink)">${est.legs}</b> hex${est.legs===1?'':'es'} · ~<b style="color:var(--ink)">${est.hours}</b> h · food needed ~<b style="color:var(--ink)">${est.foodNeeded}</b> ${prov}</div>
    ${stopOk ? '' : `<div class="warn">cannot stop there: ${est.stop.reason}</div>`}
    <div class="row">
      <button class="primary" id="gobtn" ${stopOk ? '' : 'disabled'}>&#128747; March there (${est.legs} hex${est.legs===1?'':'es'})</button>
      <button id="cancelbtn">Cancel</button>
    </div>
    <div class="hint">Travel is ~30 min/hex. The dot moves in real time; the group works nothing until it stops.</div>`;
  $('gobtn').onclick = () => commitTravel(h);
  $('cancelbtn').onclick = () => { state.dest = null; $('confirmPanel').style.display = 'none'; closeTargeting(); render(); };
}

async function commitTravel(h) {
  const r = await fetch('/api/groups/travel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: state.selectedGroup, q: h.q, r: h.r }) });
  const j = await r.json();
  if (!r.ok) { $('confirm').innerHTML += `<div class="warn">${j.error}</div>`; return; }
  state.dest = null; $('confirmPanel').style.display = 'none'; closeTargeting();
  await refresh();
}

// ── ASSIGN JOBS (per-member dropdowns, built from the group's current hex) ─────────────────────
async function hexFor(q, r) {
  const key = q + ',' + r;
  if (state.hexCache[key]) return state.hexCache[key];
  const d = await fetch(`/api/world/hex?q=${q}&r=${r}`).then((x) => x.json()).catch(() => null);
  if (d) state.hexCache[key] = d;
  return d;
}

// available jobs on a hex: the jobs its wild sites support (+ capacity), always-available social/mill/idle,
// and build/clear when a project is underway here. Returns [{job, name, slots, assigned}] for the dropdown.
function availableJobs(hexData, jobMapNow) {
  const names = jobNames();
  const assignedByJob = {}; for (const j of Object.values(jobMapNow || {})) assignedByJob[j] = (assignedByJob[j] || 0) + 1;
  const list = [];
  const seen = new Set();
  // site-backed jobs (capacity = sites × worker slots)
  for (const grp of (hexData.sitesByResource || [])) {
    const job = grp.job; if (!job || seen.has(job)) continue; seen.add(job);
    const slots = grp.count * (grp.workerSlots || 2);
    list.push({ job, name: names[job] || job, slots, assigned: assignedByJob[job] || 0 });
  }
  // build/clear when there are projects on this hex
  const hasProjects = (hexData.projects || []).length > 0;
  if (hasProjects) {
    for (const job of ['build', 'clear']) { if (!seen.has(job)) { seen.add(job); list.push({ job, name: names[job] || job, slots: null, assigned: assignedByJob[job] || 0 }); } }
  }
  // always-available jobs (no site needed)
  for (const job of ['socialize', 'mill', 'idle']) {
    if ((state.cfg.jobs || {})[job] && !seen.has(job)) { seen.add(job); list.push({ job, name: names[job] || job, slots: null, assigned: assignedByJob[job] || 0 }); }
  }
  return list;
}

async function openAssign(id) {
  closeTargeting(); $('confirmPanel').style.display = 'none'; state.dest = null;
  const g = state.groups[id];
  const panel = $('taskPanel'); panel.style.display = '';
  $('taskTitle').textContent = '🛠 Assign jobs — ' + g.name;
  const body = $('taskBody');
  if (g.isMoving) { body.innerHTML = '<div class="empty">This group is moving. Let it arrive, then assign jobs on the hex it stops at.</div>'; return; }
  const at = g.atHex;
  const hexData = await hexFor(at.q, at.r);
  if (!hexData) { body.innerHTML = '<div class="warn">could not read this hex</div>'; return; }
  const jobMapNow = jobMapFor(id, g);
  const avail = availableJobs(hexData, jobMapNow);
  const members = g.members || [];
  if (!members.length) { body.innerHTML = '<div class="empty">No members in this group.</div>'; return; }
  let html = `<div class="hint">Standing on <b style="color:var(--ink)">${hexData.label}</b> (${at.q},${at.r}). Pick a job for each worker — it saves instantly.</div>`;
  const FACE = ['\u{1F9D1}', '\u{1F468}', '\u{1F469}', '\u{1F9D4}'];
  for (const m of members) {
    const cur = jobMapNow[String(m)] || 'idle';
    const opts = avail.map((a) => {
      const capTxt = a.slots != null ? ` — ${a.slots} slots` : '';
      return `<option value="${a.job}" ${a.job === cur ? 'selected' : ''}>${a.name}${capTxt}</option>`;
    }).join('');
    // if the current job is not in the available list (e.g. stale), inject it so we don't silently drop it
    const injected = avail.find((a) => a.job === cur) ? '' : `<option value="${cur}" selected>${(jobNames()[cur] || cur)} (not here)</option>`;
    html += `
      <div class="memrow">
        <div class="face">${FACE[m % FACE.length]}</div>
        <div class="nm"><b>${nameOf(m)}</b> <small>#${m}</small> <span style="cursor:pointer" title="rename" data-rename="${m}">&#9999;</span></div>
        <select data-member="${m}">${injected}${opts}</select>
      </div>`;
  }
  // capacity readout per job (so the founder sees "2 gathering of 4 slots")
  html += '<div class="hint" id="capline"></div>';
  body.innerHTML = html;
  const saveOne = async (member, job) => {
    if (g.home) {
      // HOME writes the shared assignments.json (the keeper + dashboard read it)
      const a = await fetch('/api/assignments').then((x) => x.json());
      a.peasants = a.peasants || {}; a.peasants[String(member)] = { job };
      const r = await fetch('/api/assignments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(a) });
      if (!r.ok) { const j = await r.json().catch(() => ({})); alert(j.error || 'save failed'); }
      state.homeJobMap = { ...(state.homeJobMap || {}), [String(member)]: job };
    } else {
      const next = { ...(g.assignments || {}), [String(member)]: job };
      const r = await fetch('/api/groups/assign', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, assignments: next }) });
      const j = await r.json(); if (!r.ok) { alert(j.error); return; }
      g.assignments = next;
    }
    renderGroups();
    refreshCapLine(id);
  };
  body.querySelectorAll('select[data-member]').forEach((sel) => {
    sel.addEventListener('change', () => saveOne(Number(sel.dataset.member), sel.value));
  });
  body.querySelectorAll('[data-rename]').forEach((pen) => pen.addEventListener('click', () => renameCitizen(Number(pen.dataset.rename)).then(() => openAssign(id))));
  refreshCapLine(id);
}

// ⭐ RENAME a citizen (shared affordance) — custom name overrides the auto-name; blank clears to auto.
async function renameCitizen(id) {
  const auto = window.Names ? window.Names.autoName(state.worldSeed, state.collection, id) : String(id);
  const input = window.prompt(`Name for citizen #${id} (blank = auto-name "${auto}")`, nameOf(id));
  if (input === null) return;
  const r = await fetch('/api/citizens/name', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tokenId: id, name: input }) });
  const j = await r.json(); if (!r.ok) { alert(j.error || 'rename failed'); return; }
  await loadNames();
}

function refreshCapLine(id) {
  const line = $('capline'); if (!line) return;
  const g = state.groups[id];
  const jm = jobMapFor(id, g);
  const counts = {}; for (const j of Object.values(jm)) counts[j] = (counts[j] || 0) + 1;
  const names = jobNames();
  const parts = Object.entries(counts).filter(([j]) => j !== 'idle').map(([j, n]) => `${n} ${names[j] || j}`);
  line.innerHTML = parts.length ? 'assigned: ' + parts.join(' · ') : '<span class="empty">no workers assigned yet — pick a job above</span>';
}

// ── PACK FOOD (loadout allocator + levers) ─────────────────────────────────────────────────────
async function openFood(id) {
  closeTargeting(); $('confirmPanel').style.display = 'none'; state.dest = null;
  const g = state.groups[id];
  const panel = $('taskPanel'); panel.style.display = '';
  $('taskTitle').textContent = '🎒 Pack food — ' + g.name;
  const body = $('taskBody');
  const lv = g.levers || { mealsPerDay: 1, pullFrom: 'bottom', autoEat: true };
  let html = `
    <div class="row"><span style="color:var(--dim)">meals/day</span>
      <select id="mpd">${[1,2,3,4,5].map((n) => `<option value="${n}" ${n===lv.mealsPerDay?'selected':''}>${n}</option>`).join('')}</select>
      <span style="color:var(--dim)">pull</span>
      <select id="pull"><option value="bottom" ${lv.pullFrom==='bottom'?'selected':''}>cheapest</option><option value="top" ${lv.pullFrom==='top'?'selected':''}>best</option></select>
      <label style="color:var(--dim)"><input type="checkbox" id="auto" ${lv.autoEat!==false?'checked':''}> auto-eat</label>
    </div>`;
  if (g.home) {
    const granaryStr = Object.entries(state.granary || {}).map(([s, n]) => `${s} ${n}`).join(' · ') || '(empty — gather food)';
    html += `<div class="hint">HOME eats straight from the granary: <b style="color:var(--ink)">${granaryStr}</b>. No packing needed — only expeditions pack a loadout.</div>`;
  } else {
    const loadoutStr = Object.entries(g.loadout || {}).map(([s, n]) => `${s} ${n}`).join(' · ') || '(empty)';
    const granaryStr = Object.entries(state.granary || {}).map(([s, n]) => `${s} ${n}`).join(' · ') || '(empty — gather food)';
    const atOrigin = g.atHex && g.atHex.q === state.origin.q && g.atHex.r === state.origin.r;
    html += `<div class="hint">Loadout (this expedition's food): <b style="color:var(--ink)">${loadoutStr}</b></div>`;
    html += `<div class="hint">Granary (home stock to pack from): <b style="color:var(--ink)">${granaryStr}</b></div>`;
    if (atOrigin) {
      // one input per food that EXISTS in the granary or loadout (keep it simple — whole-unit allocation)
      const foods = new Set([...Object.keys(state.granary || {}), ...Object.keys(g.loadout || {})]);
      if (!foods.size) {
        html += '<div class="empty">Nothing in the granary yet — run a day of gathering first, then pack.</div>';
      } else {
        html += '<div style="margin-top:8px">';
        for (const sym of foods) html += `<div class="ldrow"><span style="color:var(--dim);min-width:60px">${sym}</span><input id="ld_${sym}" type="number" min="0" value="${(g.loadout||{})[sym]||0}" style="width:80px"></div>`;
        html += `</div><div class="row"><button class="primary" id="ldbtn">Pack it</button></div>`;
      }
    } else {
      html += '<div class="hint warn">March the expedition home to origin to pack food (the granary is there).</div>';
    }
  }
  body.innerHTML = html;
  const saveLevers = async () => {
    await fetch('/api/groups/levers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, levers: { mealsPerDay: Number($('mpd').value), pullFrom: $('pull').value, autoEat: $('auto').checked } }) });
    await refresh(true); openFood(id);
  };
  $('mpd').onchange = saveLevers; $('pull').onchange = saveLevers; $('auto').onchange = saveLevers;
  if ($('ldbtn')) $('ldbtn').onclick = async () => {
    const items = {};
    body.querySelectorAll('input[id^="ld_"]').forEach((inp) => { const sym = inp.id.slice(3); const n = Number(inp.value) || 0; if (n > 0) items[sym] = n; });
    const r = await fetch('/api/groups/loadout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, items }) });
    const j = await r.json(); if (!r.ok) { alert(j.error); return; }
    await refresh(true); openFood(id);
  };
}

function closeTask() { $('taskPanel').style.display = 'none'; }

// ── FORM expedition ────────────────────────────────────────────────────────────────────────────
function renderFormMembers() {
  const el = $('formmembers'); el.innerHTML = '';
  if (!state.homeMembers.length) { el.innerHTML = '<span class="empty">(home is empty — recall an expedition)</span>'; return; }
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
  $('formmsg').innerHTML = '<span class="ok">expedition formed — select its card to act</span>';
  await refresh();
}

// ── legend ──
function buildLegend() {
  const el = $('legend'); el.innerHTML = '';
  for (const [key, t] of Object.entries(TERRAIN)) el.innerHTML += `<div><span class="sw" style="background:${t.color}"></span>${key.replace('_', ' ')}</div>`;
}

// ── data ──
async function loadConfig() { try { state.cfg = await fetch('/api/config').then((x) => x.json()); } catch { state.cfg = { jobs: {}, foods: {} }; } await loadNames(); }
// ⭐ CITIZEN NAMES (names.js): the custom registry + seed/collection to resolve display names.
async function loadNames() { try { const c = await fetch('/api/citizens').then((x) => x.json()); state.names = c.names || {}; state.worldSeed = c.worldSeed || ''; state.collection = c.collection || ''; } catch {} }
function nameOf(id) { return window.Names ? window.Names.displayName(state.names || {}, state.worldSeed, state.collection, id) : ('#' + id); }
async function loadMap() {
  const r = await fetch(`/api/world/map?q=${state.center.q}&r=${state.center.r}&radius=${state.radius}`).then((x) => x.json());
  state.hexes = r.hexes; state.origin = r.origin; state.seed = r.worldSeed; state.radius = r.radius;
  $('seedlbl').textContent = r.worldSeed; $('centerlbl').textContent = `centre ${r.center.q},${r.center.r} · ${r.radius} rings`;
  $('matcount').textContent = r.hexes.filter((h) => h.materialized).length + ' materialized in view';
}
async function loadGroups() {
  const g = await fetch('/api/groups').then((x) => x.json());
  state.groups = g.groups; state.granary = g.granary || {};
  state.homeMembers = (g.groups.home && g.groups.home.members) || [];
  // HOME's shared job map (assignments.json) → so the home card's "doing" summary is honest
  try { const a = await fetch('/api/assignments').then((x) => x.json()); const m = {}; for (const [k, v] of Object.entries(a.peasants || {})) m[k] = v && v.job; state.homeJobMap = m; } catch { state.homeJobMap = {}; }
  const m = await fetch('/api/groups/markers').then((x) => x.json()); state.markers = m.markers;
}

async function refresh(skipMap) {
  if (!skipMap) await loadMap();
  await loadGroups();
  state.hexCache = {}; // positions may have changed — re-read hexes on demand
  renderGroups(); renderFormMembers(); render();
}

// live ticking: re-fetch markers every 5s; tween moving dots every 1s client-side with the SAME Travel math.
function startLiveTick() {
  setInterval(async () => { try { const m = await fetch('/api/groups/markers').then((x) => x.json()); state.markers = m.markers; const g = await fetch('/api/groups').then((x) => x.json()); state.groups = g.groups; state.granary = g.granary || {}; render(); renderGroups(); } catch {} }, 5000);
  setInterval(() => {
    let anyMoving = false;
    for (const mk of state.markers) {
      const g = state.groups[mk.id];
      if (g && g.isMoving && g.inTransit) {
        const pos = window.Travel.positionAtTime(g.inTransit, Date.now());
        mk.isMoving = !pos.arrived; mk.currentHex = pos.currentHex; mk.nextHex = pos.nextHex; mk.legFraction = pos.legFraction; mk.remainingMs = pos.remainingMs;
        anyMoving = true;
      }
    }
    if (anyMoving) { render(); renderGroups(); }
  }, 1000);
}

// ── boot ──
$('formbtn').onclick = formExpedition;
$('howtoClose').onclick = () => { $('howto').style.display = 'none'; try { localStorage.setItem('kb_howto_dismissed', '1'); } catch {} };
$('targetCancel').onclick = () => { state.dest = null; $('confirmPanel').style.display = 'none'; closeTargeting(); render(); };
$('localnav').addEventListener('click', (e) => { e.preventDefault(); const g = state.selectedGroup && state.groups[state.selectedGroup]; const h = g ? (g.atHex || (g.inTransit && g.inTransit.to)) : state.origin; location.href = `local.html?q=${h.q}&r=${h.r}`; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.targeting) { state.dest = null; $('confirmPanel').style.display = 'none'; closeTargeting(); render(); } });

// pan: drag re-centres the viewshed (disabled while targeting so a click means "pick a hex").
function wirePan() {
  const svg = $('map');
  let dragging = false, sx = 0, sy = 0;
  svg.addEventListener('pointerdown', (e) => { if (state.targeting) return; dragging = true; sx = e.clientX; sy = e.clientY; svg.classList.add('drag'); });
  window.addEventListener('pointerup', (e) => {
    if (!dragging) return; dragging = false; svg.classList.remove('drag');
    const dx = e.clientX - sx, dy = e.clientY - sy;
    if (Math.abs(dx) < 18 && Math.abs(dy) < 18) return;
    const rect = svg.getBoundingClientRect();
    const scale = 800 / rect.width;
    const pdx = -dx * scale, pdy = -dy * scale;
    const dq = Math.round((Math.sqrt(3) / 3 * pdx - 1 / 3 * pdy) / HEX_SIZE);
    const dr = Math.round((2 / 3 * pdy) / HEX_SIZE);
    state.center = { q: state.center.q + dq, r: state.center.r + dr };
    loadMap().then(render);
  });
}

(async () => {
  try { if (localStorage.getItem('kb_howto_dismissed') === '1') $('howto').style.display = 'none'; } catch {}
  buildLegend();
  wirePan();
  await loadConfig();
  await refresh();
  startLiveTick();
  // deep-link: map.html?group=<id>&do=travel|assign|food
  const params = new URLSearchParams(location.search);
  const dg = params.get('group'), task = params.get('do');
  if (dg && state.groups[dg]) {
    selectGroup(dg, true);
    if (task === 'travel') beginTargeting();
    else if (task === 'assign') openAssign(dg);
    else if (task === 'food') openFood(dg);
  }
})();
