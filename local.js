'use strict';
// ============================================================================================
//  local.js — the LOCAL AREA / ZONE screen (surface 2 of 4) + ⭐ THE CITY BUILDER's BUILD MODE.
//  Renders ONE world-hex as its 50 building-hexes (a hex-of-hexes grid — the fractal zoom made literal,
//  canon §4). The server now owns the CELL LAYOUT (world.js localCellLayout): each of the 50 cells is
//  'clear' | 'wild' | 'camp' | 'built', overlaid with the live PROJECTS. This page renders that layout
//  (so built structures + cleared sites + scaffolds show), and BUILD MODE lets the present group:
//    • click a CLEAR cell → the build menu (recipes vs the group's stock, labor est, greyed "needs planks")
//    • click a WILD cell  → "Clear this site" (salvage preview)
//    • projects show on cells (scaffold + progress); a projects panel lists active builds with ETA.
//  Structures render from art slots building-<kind>.png (emoji fallback). Keeps the visual language.
//
//  Reads /api/world/hex (cells + projects + structureEffects) and /api/construction/* (recipes, start,
//  projects, cancel). NO interiors — wild buildings have none (nature has no insides, confirmed canon).
// ============================================================================================
const $ = (id) => document.getElementById(id);
const SVGNS = 'http://www.w3.org/2000/svg';
const ART = '/kingdom-art/';
const BH_SIZE = 34;   // building-hex radius (center-to-corner)

const params = new URLSearchParams(location.search);
const Q = Number(params.get('q') ?? 0), R = Number(params.get('r') ?? 0);

// peasant face emoji (matches the dashboard FACE set) — the EMOJI FALLBACK until founder art lands.
const PFACE = ['\u{1F9D1}', '\u{1F468}', '\u{1F469}', '\u{1F9D4}'];
const faceFor = (id) => PFACE[id % PFACE.length];
// ⭐ FOUNDER SPRITE SLOTS (11-21: "use the sprites i have"): peasant-01.png for workers, child-01.png for
//    backing<$0.10 children. The kingdom-art folder has no PNGs yet, so trySprite() upgrades automatically
//    the moment his art lands (emoji figure is the clean fallback meanwhile).
const PEASANT_SPRITE = 'peasant-01';
// founder 11-21: "we can use half men half women" — deterministic by member id (stable forever):
// odd ids = peasant-01 (the bearded man), even ids = peasant-02 (the braided woman).
const peasantSpriteFor = (id) => (id % 2 === 1 ? 'peasant-01' : 'peasant-02');

// ── the PRESENT GROUP (members standing on this hex) + its live job map — for ground-figures + the picker ──
//    reads /api/groups: a non-moving group whose atHex is (Q,R) is present; HOME's jobs come from
//    /api/assignments, an expedition's from its own group.assignments.
const present = { groupId: null, members: [], jobMap: {}, home: false };
async function loadPresentGroup() {
  present.groupId = null; present.members = []; present.jobMap = {}; present.home = false;
  try {
    const g = await fetch('/api/groups').then((x) => x.json());
    for (const [gid, grp] of Object.entries(g.groups || {})) {
      if (grp.isMoving) continue;
      const at = grp.atHex || grp.standingHex;
      if (at && at.q === Q && at.r === R) {
        present.groupId = gid; present.members = (grp.members || []).map(Number); present.home = !!grp.home;
        if (grp.home) { try { const a = await fetch('/api/assignments').then((x) => x.json()); for (const [id, x] of Object.entries(a.peasants || {})) present.jobMap[id] = x && x.job; } catch {} }
        else present.jobMap = { ...(grp.assignments || {}) };
        break;
      }
    }
  } catch {}
}
// which members are IDLE right now (no job / job==='idle') — the pool the work-station picker draws from.
function idleMembers() { return present.members.filter((m) => !present.jobMap[String(m)] || present.jobMap[String(m)] === 'idle'); }
// members assigned to the job that works a given resource (for "who's here" on a site).
function membersOnResource(resource, jobToSite) {
  const jobs = Object.keys(jobToSite || {}).filter((j) => (jobToSite[j] || []).includes(resource));
  return present.members.filter((m) => jobs.includes(present.jobMap[String(m)]));
}

// ── BUILD MODE state ───────────────────────────────────────────────────────────────────────
const build = {
  on: false,
  group: null,         // the present group id doing the building
  selectedRecipe: null,// the build-menu recipe currently selected (for a clear cell click it's clear_site)
  recipes: [],         // priced recipe list for the present group
  targetCell: null,    // the cell the menu is open for (clear build / wild clear)
  lastData: null,      // last /api/world/hex payload (for re-render)
};

function pointyPixel(q, r) { return { x: BH_SIZE * Math.sqrt(3) * (q + r / 2), y: BH_SIZE * 1.5 * r }; }
function corners(cx, cy) {
  const pts = [];
  for (let i = 0; i < 6; i++) { const a = Math.PI / 180 * (60 * i - 30); pts.push([cx + BH_SIZE * Math.cos(a), cy + BH_SIZE * Math.sin(a)]); }
  return pts;
}
// the SAME spiral the server uses (world.js cellSpiral) — cell index i ↔ spiral position i.
function spiral(count) {
  const cells = [{ q: 0, r: 0 }];
  const DIRS = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
  let radius = 1;
  while (cells.length < count) {
    let q = -radius, r = radius;
    for (let side = 0; side < 6 && cells.length < count; side++) {
      for (let step = 0; step < radius && cells.length < count; step++) {
        cells.push({ q, r }); q += DIRS[side][0]; r += DIRS[side][1];
      }
    }
    radius++;
  }
  return cells.slice(0, count);
}

// try a sprite (wild-<site>.png or building-<kind>.png); resolve a usable href or null (emoji fallback).
const spriteCache = {};
function trySprite(name) {
  if (name in spriteCache) return Promise.resolve(spriteCache[name]);
  return new Promise((resolve) => {
    const href = ART + name + '.png';
    const img = new Image();
    img.onload = () => { spriteCache[name] = href; resolve(href); };
    img.onerror = () => { spriteCache[name] = null; resolve(null); };
    img.src = href;
  });
}

// ── the zone render — driven by the server's cells[] (clear/wild/camp/built + project overlay) ──
async function draw(data) {
  const svg = $('zone'); svg.innerHTML = '';
  const positions = spiral(data.buildingHexes); // 50 positions, index == cell index
  const cellByIdx = {}; for (const c of (data.cells || [])) cellByIdx[c.cell] = c;

  // ⭐ GROUND OCCUPANCY (founder 11-21): the present group's IDLE members stand on clear cells, 2 per cell.
  //    (Assigned members render AT their wild site instead — see membersOnResource below.) We fill the
  //    clear cells in index order so occupancy is stable between renders.
  const groundByCell = {};
  {
    const idle = idleMembers();
    const clearIdx = positions.map((_, i) => i).filter((i) => {
      const c = cellByIdx[i] || { type: 'clear' };
      const kind = c.type === 'camp' ? 'clear' : c.type;
      return kind === 'clear' && !c.project;
    });
    let ci = 0;
    for (const mid of idle) { const cellIdx = clearIdx[Math.floor(ci / 2)]; if (cellIdx == null) break; (groundByCell[cellIdx] = groundByCell[cellIdx] || []).push(mid); ci++; }
  }

  const VB_W = 760, VB_H = 680;
  const offX = VB_W / 2, offY = VB_H / 2;
  const pending = [];

  positions.forEach((c, i) => {
    const { x, y } = pointyPixel(c.q, c.r);
    const px = x + offX, py = y + offY;
    const cell = cellByIdx[i] || { cell: i, type: 'clear' };
    const poly = document.createElementNS(SVGNS, 'polygon');
    poly.setAttribute('points', corners(px, py).map((p) => p.join(',')).join(' '));
    let cls = 'bh';
    const hasProject = !!cell.project;
    // ⭐ NO STARTING BUILDINGS (founder 11-21): the placeholder "camp centre" is NOT a built structure —
    //    render it as plain clear ground (occupiable). The 🏕 only ever appears when a fire/structure is
    //    actually BUILT (cell.type==='built'). Treat 'camp' as 'clear' everywhere in this render.
    const kind = cell.type === 'camp' ? 'clear' : cell.type;
    // ground occupancy: idle members cluster on clear cells, 2 per cell (groundByCell computed below).
    const occupants = (kind === 'clear' && !hasProject) ? (groundByCell[i] || []) : [];
    if (hasProject) cls += ' project';
    else if (kind === 'wild') cls += ' wild';
    else if (kind === 'built') cls += ' built';
    else cls += occupants.length ? ' clear occupied' : ' clear';
    // build-mode affordances: a clear cell is buildable; a wild cell is clearable.
    if (build.on && !hasProject) {
      if (kind === 'clear') cls += ' buildable';
      else if (kind === 'wild') cls += ' clearable';
    }
    poly.setAttribute('class', cls);
    if (kind === 'wild' && !hasProject) { poly.setAttribute('fill', data.color); poly.style.filter = 'brightness(1.05)'; }
    svg.appendChild(poly);

    // click handling: build mode routes to the menu; otherwise wild→picker / clear→nothing.
    poly.addEventListener('click', () => onCellClick(cell, data));

    // ── glyphs ──
    if (hasProject) {
      // scaffold + % label
      const g = document.createElementNS(SVGNS, 'text');
      g.setAttribute('class', 'glyph'); g.setAttribute('x', px); g.setAttribute('y', py - 4); g.setAttribute('font-size', '18');
      g.textContent = cell.project.status === 'stalled' ? '\u{1F6A7}' : '\u{1F3D7}'; // 🚧 stalled / 🏗 building
      svg.appendChild(g);
      const pc = document.createElementNS(SVGNS, 'text');
      pc.setAttribute('class', 'slotface'); pc.setAttribute('x', px); pc.setAttribute('y', py + 14); pc.setAttribute('font-size', '11'); pc.setAttribute('fill', '#d4af37');
      pc.textContent = cell.project.pct + '%'; svg.appendChild(pc);
      const t = document.createElementNS(SVGNS, 'title'); t.textContent = `${cell.project.name} — ${cell.project.laborDone}/${cell.project.laborDaysTotal} worker-days (${cell.project.pct}%)${cell.project.status === 'stalled' ? ' · STALLED (gather materials)' : ''}`; poly.appendChild(t);
    } else if (kind === 'wild') {
      pending.push(trySprite('wild-' + String(cell.resource).replace('_', '-')).then((href) => {
        if (href) {
          const im = document.createElementNS(SVGNS, 'image');
          im.setAttribute('class', 'sprite'); im.setAttribute('href', href);
          im.setAttribute('x', px - 18); im.setAttribute('y', py - 22); im.setAttribute('width', 36); im.setAttribute('height', 36);
          svg.appendChild(im);
        } else {
          const g = document.createElementNS(SVGNS, 'text');
          g.setAttribute('class', 'glyph'); g.setAttribute('x', px); g.setAttribute('y', py - 6); g.setAttribute('font-size', '20');
          g.textContent = cell.emoji || '❓'; svg.appendChild(g);
        }
      }));
      // ⭐ workers assigned to this site render AT it (sprite + id), up to 2 slots
      const onSite = membersOnResource(cell.resource, present.jobToSite).slice(0, 2);
      onSite.forEach((mid, k) => drawFigure(svg, pending, px + (k === 0 ? -11 : 11), py + 16, mid, false));
      const who = onSite.length ? ' · ' + onSite.map((m) => nameOf(m)).join(', ') : '';
      const t = document.createElementNS(SVGNS, 'title'); t.textContent = `${cell.label} (${cell.resource}) — ${onSite.length}/2 working${who}${build.on ? ' · click to clear' : ' · click to assign'}`; poly.appendChild(t);
    } else if (kind === 'built') {
      pending.push(trySprite('building-' + String(cell.buildingKind).replace('_', '-')).then((href) => {
        if (href) {
          const im = document.createElementNS(SVGNS, 'image');
          im.setAttribute('class', 'sprite'); im.setAttribute('href', href);
          im.setAttribute('x', px - 18); im.setAttribute('y', py - 20); im.setAttribute('width', 36); im.setAttribute('height', 36);
          svg.appendChild(im);
        } else {
          const g = document.createElementNS(SVGNS, 'text');
          g.setAttribute('class', 'glyph'); g.setAttribute('x', px); g.setAttribute('y', py); g.setAttribute('font-size', '22');
          g.textContent = cell.buildingEmoji || '\u{1F3D7}'; svg.appendChild(g);
        }
      }));
      const t = document.createElementNS(SVGNS, 'title'); t.textContent = cell.buildingName || cell.buildingKind; poly.appendChild(t);
    } else if (occupants.length) {
      // ⭐ PEOPLE ON THE GROUND: idle members stand on this clear cell, 2 per square (founder 11-21).
      occupants.slice(0, 2).forEach((mid, k) => drawFigure(svg, pending, px + (occupants.length === 1 ? 0 : (k === 0 ? -11 : 11)), py, mid, false));
      const t = document.createElementNS(SVGNS, 'title'); t.textContent = `${occupants.map((m) => nameOf(m)).join(', ')} resting here (idle) — click a workshop to put them to work`; poly.appendChild(t);
    } else if (build.on) {
      // a faint "+" marker on buildable clear cells
      const g = document.createElementNS(SVGNS, 'text');
      g.setAttribute('class', 'glyph'); g.setAttribute('x', px); g.setAttribute('y', py); g.setAttribute('font-size', '15'); g.setAttribute('fill', '#4a5a3a');
      g.textContent = '+'; svg.appendChild(g);
    }
  });
  await Promise.all(pending);
}

// draw a single PERSON figure (founder sprite peasant-01.png / child-01.png, emoji figure fallback).
function drawFigure(svg, pending, cx, cy, memberId, isChild) {
  const slot = isChild ? 'child-01' : peasantSpriteFor(memberId);
  pending.push(trySprite(slot).then((href) => {
    if (href) {
      const im = document.createElementNS(SVGNS, 'image');
      im.setAttribute('class', 'ground-figure'); im.setAttribute('href', href);
      im.setAttribute('x', cx - 11); im.setAttribute('y', cy - 13); im.setAttribute('width', 22); im.setAttribute('height', 26);
      svg.appendChild(im);
    } else {
      const g = document.createElementNS(SVGNS, 'text');
      g.setAttribute('class', 'ground-figure'); g.setAttribute('text-anchor', 'middle'); g.setAttribute('dominant-baseline', 'central');
      g.setAttribute('x', cx); g.setAttribute('y', cy); g.setAttribute('font-size', '18');
      g.textContent = isChild ? '\u{1F9D2}' : faceFor(memberId); svg.appendChild(g);
    }
  }));
}

// ── cell click: build-mode routes to the build menu; otherwise a WILD site opens the IDLE-WORKER PICKER
//    (founder 11-21 PRIMARY assignment flow: "when i click a work station i should be able to assign any
//    idle workers"). A clear cell outside build-mode just highlights.
async function onCellClick(cell, data) {
  const kind = cell.type === 'camp' ? 'clear' : cell.type;
  if (!build.on) {
    if (kind === 'wild') { highlightSite(cell.resource); openWorkerPicker(cell, data); }
    return;
  }
  if (cell.project) { openProjectMenu(cell, data); return; }
  if (kind === 'clear') { build.targetCell = cell.cell; openBuildMenu(cell, data, 'structure'); }
  else if (kind === 'wild') { build.targetCell = cell.cell; openBuildMenu(cell, data, 'clear'); }
  else { $('buildmenu').innerHTML = '<span style="color:var(--dim)">that cell can\'t be built on (occupied)</span>'; }
}

// ⭐ THE IDLE-WORKER PICKER — click a wild workshop → assign any idle member to its open slot (one tap,
//    auto-persist). Shows who's already here (2 slots); click an assigned face to unassign.
async function openWorkerPicker(cell, data) {
  const panel = $('pickerPanel'); const el = $('picker');
  if (!present.groupId) {
    panel.style.display = '';
    $('pickerTitle').innerHTML = `${cell.emoji || ''} ${cell.label}`;
    el.innerHTML = '<div class="hint warn" style="color:#c88a3a">No group is standing on this hex. March a group here (World map → Travel) to work this site.</div>';
    panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    return;
  }
  // the job that works this resource (the first job whose jobToSite includes it)
  const job = Object.keys(present.jobToSite || {}).find((j) => (present.jobToSite[j] || []).includes(cell.resource));
  if (!job) { panel.style.display = ''; el.innerHTML = '<div class="hint">no job maps to this site type yet</div>'; return; }
  const onSite = membersOnResource(cell.resource, present.jobToSite);
  const idle = idleMembers();
  panel.style.display = '';
  $('pickerTitle').innerHTML = `${cell.emoji || ''} ${cell.label} <span style="color:var(--dim);font-size:11px">— ${onSite.length}/2 slots · ${(state.jobs[job] && state.jobs[job].name) || job}</span>`;
  let html = '';
  if (onSite.length) {
    html += '<div class="hint">Working here (click to unassign):</div><div style="margin-bottom:8px">';
    for (const m of onSite) html += `<span class="assigned-face" data-un="${m}">${faceFor(m)} ${nameOf(m)} &times;</span>`;
    html += '</div>';
  }
  if (onSite.length >= 2) {
    html += '<div class="hint">This site is full (2/2). Unassign someone to free a slot.</div>';
  } else if (!idle.length) {
    html += '<div class="hint">No idle workers to assign — everyone in the group is already working. Unassign someone (click their face on a site) to free them up.</div>';
  } else {
    html += '<div class="hint">Idle workers — click one to put them on this workshop (pencil to rename):</div>';
    for (const m of idle) {
      html += `<div class="pick-worker" data-assign="${m}"><span class="pf">${faceFor(m)}</span><span class="pid"><b>${nameOf(m)}</b> <small>#${m} · idle</small></span><span style="margin-left:auto;cursor:pointer" title="rename" data-rename="${m}">&#9999;</span></div>`;
    }
  }
  el.innerHTML = html;
  el.querySelectorAll('[data-assign]').forEach((row) => row.addEventListener('click', (e) => { if (e.target.dataset.rename != null) return; setMemberJob(Number(row.dataset.assign), job).then(() => reopenPicker(cell)); }));
  el.querySelectorAll('[data-un]').forEach((row) => row.addEventListener('click', () => setMemberJob(Number(row.dataset.un), 'idle').then(() => reopenPicker(cell))));
  el.querySelectorAll('[data-rename]').forEach((pen) => pen.addEventListener('click', (e) => { e.stopPropagation(); renameCitizen(Number(pen.dataset.rename)).then(() => reopenPicker(cell)); }));
  panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
async function reopenPicker(cell) { await loadPresentGroup(); await load(); openWorkerPicker(cell, build.lastData); }

// ⭐ RENAME a citizen (founder 11-21 "let people name citizens") — the owner sets a custom name; empty
//    clears back to the deterministic auto-name. Persists to the world-state names registry.
async function renameCitizen(id) {
  const cur = nameOf(id);
  const input = window.prompt(`Name for citizen #${id} (blank = auto-name "${window.Names ? window.Names.autoName(state.worldSeed, state.collection, id) : id}")`, cur);
  if (input === null) return; // cancelled
  const r = await fetch('/api/citizens/name', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tokenId: id, name: input }) });
  const j = await r.json(); if (!r.ok) { alert(j.error || 'rename failed'); return; }
  await loadNames();
}

// set ONE member's job — HOME writes assignments.json; an expedition writes /api/groups/assign. Auto-persist.
async function setMemberJob(memberId, job) {
  if (present.home) {
    const a = await fetch('/api/assignments').then((x) => x.json());
    a.peasants = a.peasants || {}; a.peasants[String(memberId)] = { job };
    const r = await fetch('/api/assignments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(a) });
    if (!r.ok) { const j = await r.json().catch(() => ({})); alert(j.error || 'save failed'); return; }
  } else {
    const next = { ...present.jobMap, [String(memberId)]: job };
    const r = await fetch('/api/groups/assign', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: present.groupId, assignments: next }) });
    const j = await r.json(); if (!r.ok) { alert(j.error); return; }
  }
  present.jobMap[String(memberId)] = job;
}

// open the BUILD MENU for a target cell: structures (clear cell) or the clear job (wild cell).
function openBuildMenu(cell, data, mode) {
  const el = $('buildmenu');
  const g = build.group;
  if (!g) { el.innerHTML = '<span class="warn" style="color:#c88a3a">pick a present group first</span>'; return; }
  if (mode === 'clear') {
    // clearing a wild site → salvage preview + confirm
    const sal = window.Construction ? window.Construction.salvageFor(cell.resource) : {};
    const salStr = Object.entries(sal).map(([s, n]) => `${n} ${s}`).join(', ') || '—';
    const rec = build.recipes.find((r) => r.key === 'clear_site');
    el.innerHTML = `
      <div class="k" style="margin-bottom:6px">Clear <b style="color:var(--ink)">${cell.label}</b> <span class="k">(cell ${cell.cell})</span></div>
      <div class="rec sel">
        <div>\u{1FA93} <b>Clear this site</b> <span class="prop">PROPOSED</span></div>
        <div class="k">~${rec ? rec.daysEstimate : '?'} day(s) with this group · frees the cell</div>
        <div class="k">Salvage: <span class="cost">${salStr}</span></div>
      </div>
      <button class="primary" id="doClear">&#129693; Start clearing</button>
      <button id="cancelMenu">cancel</button>`;
    $('doClear').onclick = () => startProject('clear_site', cell.cell);
    $('cancelMenu').onclick = () => { build.targetCell = null; openDefaultMenu(); };
    return;
  }
  // structures on a clear cell
  const structures = build.recipes.filter((r) => r.kind === 'structure');
  let html = `<div class="k" style="margin-bottom:6px">Build on cell <b style="color:var(--ink)">${cell.cell}</b> (clear ground) — ${build.group} stock</div>`;
  for (const r of structures) {
    const costStr = Object.entries(r.materials).map(([s, n]) => {
      const short = r.shortfalls && r.shortfalls[s];
      return `<span class="cost${short ? ' short' : ''}">${n} ${s}</span>`;
    }).join(' · ');
    const canBuild = r.affordable;
    const gate = r.gated ? `<span class="k" style="color:#c88a3a"> — needs ${r.gateItem}</span>` : '';
    html += `
      <div class="rec ${canBuild ? '' : 'no'}" data-k="${r.key}">
        <div>${r.emoji} <b>${r.name}</b> <span class="prop">PROPOSED</span>${r.mobile ? '<span class="prop" style="border-color:var(--teal);color:var(--teal)">mobile</span>' : ''}${r.stone ? '<span class="prop">stone</span>' : ''}</div>
        <div class="k">cost ${costStr} · ~${r.daysEstimate} day(s)${gate}</div>
        <div class="k">${effectStr(r.effects)}</div>
      </div>`;
  }
  el.innerHTML = html + `<button id="cancelMenu" style="margin-top:4px">cancel</button>`;
  el.querySelectorAll('.rec[data-k]').forEach((div) => {
    const key = div.dataset.k; const r = structures.find((x) => x.key === key);
    if (!r.affordable) return;
    div.onclick = () => startProject(key, cell.cell);
  });
  $('cancelMenu').onclick = () => { build.targetCell = null; openDefaultMenu(); };
}

function effectStr(e) {
  if (!e) return '';
  const parts = [];
  if (e.beds) parts.push(`+${e.beds} beds`);
  if (e.itemSlots) parts.push(`+${e.itemSlots} item slots`);
  if (e.cooking) parts.push('cooking');
  if (e.morale) parts.push(`morale +${e.morale}`);
  return parts.join(' · ');
}

// a cell with an active project → cancel option
function openProjectMenu(cell, data) {
  const el = $('buildmenu');
  el.innerHTML = `
    <div class="k" style="margin-bottom:6px">${cell.project.emoji} <b style="color:var(--ink)">${cell.project.name}</b> underway (cell ${cell.cell}) — ${cell.project.pct}%</div>
    <div class="k">${cell.project.status === 'stalled' ? 'STALLED — gather more materials' : 'assign builders (the "build"/"clear" job) to progress it'}</div>
    <button id="cancelProj">abandon project</button>
    <button id="cancelMenu">close</button>`;
  $('cancelProj').onclick = async () => {
    if (!confirm('Abandon this project? Materials already pulled are spent.')) return;
    const r = await fetch('/api/construction/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ q: Q, r: R, cell: cell.cell }) });
    if (!r.ok) { const j = await r.json(); alert(j.error); return; }
    build.targetCell = null; await load();
  };
  $('cancelMenu').onclick = () => { build.targetCell = null; openDefaultMenu(); };
}

function openDefaultMenu() {
  $('buildmenu').innerHTML = '<span style="color:var(--dim)">click a <b style="color:#3a6a2a">clear</b> cell to build, or a <b style="color:#c88a3a">wild</b> site to clear</span>';
}

async function startProject(recipeKey, cell) {
  if (!build.group) { alert('pick a present group first'); return; }
  const r = await fetch('/api/construction/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ group: build.group, q: Q, r: R, cell, recipe: recipeKey }) });
  const j = await r.json();
  if (!r.ok) { alert(j.error + (j.shortfalls ? ' — short: ' + Object.entries(j.shortfalls).map(([s, n]) => n + ' ' + s).join(', ') : '')); return; }
  build.targetCell = null;
  $('buildhint').textContent = 'project started — assign the "build" job to progress it';
  await load();
}

function highlightSite(resource) {
  document.querySelectorAll('#sites .site').forEach((el) => { el.style.borderColor = el.dataset.res === resource ? 'var(--teal)' : 'var(--line)'; });
  const target = document.querySelector(`#sites .site[data-res="${resource}"]`);
  if (target) target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

// ── sidebar renders ──
function renderSites(data) {
  const el = $('sites'); el.innerHTML = '';
  // context hint: if a group is here, tell the founder the workshops are clickable to assign.
  const hintEl = $('siteshint');
  if (hintEl) hintEl.innerHTML = present.groupId
    ? `<span style="color:var(--teal)">&#128100; ${present.members.length} here · click a workshop (on the map or below) to assign an idle worker.</span>`
    : '<span style="color:var(--dim)">No group standing here — march one over on the World map to work these sites.</span>';
  if (!data.sitesByResource.length) { el.innerHTML = '<span style="color:var(--dim)">bare ground — no wild workshops here</span>'; return; }
  for (const grp of data.sitesByResource) {
    const totalSlots = grp.count * grp.workerSlots;
    const filled = grp.peasants.length;
    const extra = grp.metal ? ` <span class="badge gold">${grp.metal} ore</span>` : '';
    const gem = grp.gemProspect ? ` <span class="k" title="a mine built here would prospect this gem">· mine&rarr;${grp.gemProspect}</span>` : '';
    let slotsHtml = '';
    for (let s = 0; s < Math.min(totalSlots, 12); s++) {
      const p = grp.peasants[s];
      slotsHtml += p ? `<span class="slotpill filled" title="peasant #${p.id} (${p.jobName})">#${p.id}</span>` : `<span class="slotpill empty">·</span>`;
    }
    if (totalSlots > 12) slotsHtml += `<span class="slotpill empty">+${totalSlots - 12}</span>`;
    // ⭐ "Assign a worker +" affordance when a group is present (the site card is a shortcut to the picker)
    const assignBtn = present.groupId ? `<div style="margin-top:4px"><button class="assignSite" data-res="${grp.resource}" style="font-size:11px;padding:3px 8px">&#10133; Assign a worker</button></div>` : '';
    const div = document.createElement('div');
    div.className = 'site'; div.dataset.res = grp.resource;
    div.innerHTML = `
      <div>${grp.emoji} <b>${grp.label}</b> <span class="k">×${grp.count}</span>${extra}${gem}</div>
      <div class="k">Job: ${grp.job} · ${totalSlots} worker slots (${filled} assigned)</div>
      <div class="slots">${slotsHtml}</div>${assignBtn}`;
    el.appendChild(div);
  }
  // wire the Assign-a-worker buttons → the idle-worker picker for that site type
  el.querySelectorAll('.assignSite').forEach((btn) => btn.addEventListener('click', () => {
    const resource = btn.dataset.res;
    const sample = (build.lastData.cells || []).find((c) => c.resource === resource) || { resource, label: resource, emoji: '' };
    openWorkerPicker(sample, build.lastData);
  }));
}

function renderBuilt(data) {
  const panel = $('builtPanel');
  const built = data.buildings || [];
  const eff = data.structureEffects || { beds: 0, itemSlots: 0, cooking: false, roughSleepers: data.memberCount || 0 };
  if (!built.length) { panel.style.display = 'none'; }
  else {
    panel.style.display = '';
    const el = $('built'); el.innerHTML = '';
    for (const b of built) {
      const rc = window.Construction ? window.Construction.getRecipe(b.kind) : null;
      el.innerHTML += `<div class="site" style="margin-bottom:6px"><div>${rc ? rc.emoji : '\u{1F3D7}'} <b>${rc ? rc.name : b.kind}</b> <span class="k">cell ${b.cell}</span></div><div class="k">${rc ? effectStr(rc.effects) : ''}</div></div>`;
    }
    $('shelter').innerHTML = `
      <span>\u{1F6CF} beds <b>${eff.beds}</b></span>
      <span>\u{1F3E0} housed <b>${eff.housed || 0}</b> · rough <b>${eff.roughSleepers}</b></span>
      <span>\u{1F4E6} +item slots <b>${eff.itemSlots}</b></span>
      <span>${eff.cooking ? '\u{1F525} cooking' : 'no fire'}</span>`;
  }
}

async function renderProjects() {
  const r = await fetch(`/api/construction/projects?q=${Q}&r=${R}`).then((x) => x.json()).catch(() => ({ projects: [] }));
  const panel = $('projectsPanel'); const el = $('projects');
  const list = r.projects || [];
  if (!list.length) { panel.style.display = build.on ? '' : 'none'; el.innerHTML = '<span style="color:var(--dim)">no projects — start one in build mode</span>'; return; }
  panel.style.display = '';
  el.innerHTML = '';
  for (const p of list) {
    const eta = p.etaDays === null || p.etaDays === Infinity || p.builders === 0 ? 'no builders assigned' : `~${p.etaDays} day(s)`;
    el.innerHTML += `
      <div class="proj ${p.status === 'stalled' ? 'stalled' : ''}">
        <div>${p.emoji} <b>${p.recipeName}</b> <span class="k">cell ${p.cell}</span> <span class="k" style="float:right">${p.pct}%</span></div>
        <div class="k">${p.builders} builder(s) · ${eta}${p.status === 'stalled' ? ' · STALLED' : ''}</div>
        <div class="pbar"><div style="width:${p.pct}%"></div></div>
      </div>`;
  }
}

// ── build-mode toolbar ──
async function loadGroupsForBuild(data) {
  // populate the present-group picker with groups STANDING on this hex (can build here).
  const g = await fetch('/api/groups').then((x) => x.json()).catch(() => ({ groups: {} }));
  const sel = $('buildGroup'); sel.innerHTML = '';
  const here = [];
  for (const [gid, grp] of Object.entries(g.groups || {})) {
    if (grp.isMoving) continue;
    const at = grp.atHex || (grp.standingHex);
    if (at && at.q === Q && at.r === R) here.push([gid, grp]);
  }
  if (!here.length) {
    sel.innerHTML = '<option value="">(no group here)</option>';
    build.group = null;
  } else {
    for (const [gid, grp] of here) { const o = document.createElement('option'); o.value = gid; o.textContent = `${grp.name} (${(grp.members || []).length})`; sel.appendChild(o); }
    // keep prior selection if still valid
    if (!here.find(([gid]) => gid === build.group)) build.group = here[0][0];
    sel.value = build.group;
  }
  sel.onchange = async () => { build.group = sel.value; await loadRecipes(); openDefaultMenu(); };
}

async function loadRecipes() {
  if (!build.group) { build.recipes = []; return; }
  const r = await fetch(`/api/construction/recipes?group=${build.group}`).then((x) => x.json()).catch(() => ({ recipes: [] }));
  build.recipes = r.recipes || [];
}

async function toggleBuild() {
  build.on = !build.on;
  $('buildToggle').classList.toggle('on', build.on);
  $('buildPanel').style.display = build.on ? '' : 'none';
  $('zonehint').textContent = build.on
    ? 'BUILD MODE: click a clear cell to build, or a wild site to clear. Projects progress when you assign the "build"/"clear" job on the Dashboard.'
    : 'Wild-building sprites load from wild-<site>.png in kingdom-art/ (emoji fallback). Hover a site for its hex.';
  $('buildhint').textContent = build.on ? (build.group ? '' : 'no present group — a group must be standing here') : '';
  if (build.on) { await loadRecipes(); openDefaultMenu(); }
  await renderProjects();
  if (build.lastData) await draw(build.lastData);
}

async function load() {
  const r = await fetch(`/api/world/hex?q=${Q}&r=${R}`);
  if (!r.ok) { $('zonetitle').textContent = 'hex not found'; return; }
  const data = await r.json();
  build.lastData = data;
  const jackpot = data.endowment.jackpot ? ' <span class="badge gold">confluence</span>' : (data.endowment.variety ? ' <span class="badge">variety</span>' : '');
  // ⭐ LOCATION NAME (founder 11-21) — a christened hex shows its settlement name; a pencil renames it.
  const placeName = data.placeName || '';
  const nameLabel = placeName ? `<b style="color:var(--gold)">${placeName}</b> <span style="color:var(--dim)">— ${data.label}</span>` : `${data.label} <span style="color:var(--dim)">(unnamed)</span>`;
  const renamePen = data.materialized ? ` <span id="hexRename" style="cursor:pointer;font-size:14px" title="name this place">&#9999;</span>` : '';
  $('zonetitle').innerHTML = `${data.emoji} ${nameLabel} <span style="color:var(--dim)">(${data.q},${data.r})</span>${jackpot}${renamePen}`;
  if ($('hexRename')) $('hexRename').onclick = () => renameHex(data);
  // ⭐ THE CHRISTENING THRESHOLD (PROPOSED N=3): once a hex reaches N built structures and is still
  //    unnamed, prompt for a name (dismissible per-session; re-prompts on the next building).
  maybeChristen(data);
  const resident = data.residentGroup ? ` · <span style="color:var(--teal)">&#128747; ${data.residentGroup} here</span>` : '';
  $('coordlbl').innerHTML = (data.materialized ? (data.isOrigin ? 'origin · founder' : 'materialized') : 'unexplored (seed preview)') + resident;
  const eff = data.structureEffects || {};
  $('zonestat').innerHTML = `
    <span>\u{1F3D7} wild sites <b>${data.endowment.totalWildSites}</b>/50</span>
    <span>\u{1F3D5} clear ground <b>${data.clearGround}</b></span>
    <span>\u{1F6CF} beds <b>${eff.beds || 0}</b> · rough <b>${eff.roughSleepers != null ? eff.roughSleepers : (data.memberCount || 0)}</b></span>
    <span>${eff.cooking ? '\u{1F525} cooking' : ''}</span>`;
  $('wildsw').style.background = data.color;
  await loadPresentGroup();
  renderSites(data);
  renderBuilt(data);
  await loadGroupsForBuild(data);
  if (build.on) await loadRecipes();
  await renderProjects();
  await draw(data);
}

// config: the jobs table + jobToSite (which job works which wild-site resource) — for the picker + figures.
const state = { jobs: {}, jobToSite: {}, names: {}, worldSeed: '', collection: '' };
async function loadLocalConfig() {
  try { const c = await fetch('/api/config').then((x) => x.json()); state.jobs = c.jobs || {}; } catch {}
  try { const w = await fetch('/api/world/config').then((x) => x.json()); present.jobToSite = w.jobToSite || {}; state.jobToSite = w.jobToSite || {}; } catch {}
  await loadNames();
}
// ⭐ CITIZEN NAMES — the custom registry + the seed/collection to compute auto-names (names.js, pure math).
async function loadNames() {
  try { const c = await fetch('/api/citizens').then((x) => x.json()); state.names = c.names || {}; state.worldSeed = c.worldSeed || ''; state.collection = c.collection || ''; } catch {}
}
// the DISPLAY name for a citizen (custom override wins, else the deterministic auto-name).
function nameOf(id) { return window.Names ? window.Names.displayName(state.names, state.worldSeed, state.collection, id) : ('#' + id); }

// ⭐ CHRISTENING THRESHOLD (PROPOSED N=3) — prompt to name a hex once it has N buildings and is unnamed.
const CHRISTEN_N = 3;
const christenedThisSession = new Set();
function maybeChristen(data) {
  const buildings = (data.buildings || []).length;
  const key = data.q + ',' + data.r;
  if (data.placeName || buildings < CHRISTEN_N || christenedThisSession.has(key + ':' + buildings)) return;
  christenedThisSession.add(key + ':' + buildings); // dismiss re-prompts until the NEXT building lands
  const suggest = window.Names ? window.Names.autoPlaceName(state.worldSeed, data.q, data.r) : '';
  setTimeout(() => {
    const input = window.prompt(`Your camp has grown into a settlement — name it (blank to skip, suggestion: "${suggest}")`, suggest);
    if (input === null || !input.trim()) return;
    fetch('/api/hex/name', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ q: data.q, r: data.r, name: input }) })
      .then((r) => r.json()).then((j) => { if (j.error) { alert(j.error); return; } loadNames(); load(); });
  }, 300);
}
// rename / christen a hex by hand (the header pencil).
async function renameHex(data) {
  const suggest = window.Names ? window.Names.autoPlaceName(state.worldSeed, data.q, data.r) : '';
  const input = window.prompt(`Name for this place (blank clears it, suggestion: "${suggest}")`, data.placeName || '');
  if (input === null) return;
  const r = await fetch('/api/hex/name', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ q: data.q, r: data.r, name: input }) });
  const j = await r.json(); if (!r.ok) { alert(j.error || 'rename failed'); return; }
  await loadNames(); await load();
}

$('buildToggle').onclick = toggleBuild;
(async () => { await loadLocalConfig(); await load(); })();
