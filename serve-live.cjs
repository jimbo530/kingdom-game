'use strict';
// ============================================================================================
//  serve-live.cjs — LOCALHOST static + tiny API server for the KINGDOM BUILDER LIVE dashboard.
//
//  Serves live.html / live.js and a minimal JSON API the management screen writes to:
//    GET  /api/assignments           → the current assignments.json (jobs + feeding levers)
//    POST /api/assignments           → overwrite assignments.json (body = the full object; validated)
//    GET  /api/config                → kingdom.config.json (addresses, jobs, foods — read-only)
//    GET  /api/ledger/latest         → the newest peasant-ledger-*.json (the chronicle tail)
//    POST /api/tick                  → shell ONE tick (fork by default; MODE=live only with the right env set)
//
//  ⛔ NO KEYS IN THE PAGE. The server holds no keys for reads; a tick runs the keeper as a child process
//     (which itself is fork-by-default and requires FLOAT_WALLET_KEY + MODE=live for a real broadcast — the
//     page never sees a key). LOCALHOST ONLY (binds 127.0.0.1).
//
//  RUN:  node orktober/kingdom-game/serve-live.cjs           (serves http://127.0.0.1:8899)
//        PORT=9000 node orktober/kingdom-game/serve-live.cjs
// ============================================================================================
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
// ⭐ THE SEED ENGINE — world.js lives beside this server. The /api/world/* endpoints below render
//    endless-world terrain from the seed (pure math) and merge the per-hex materialized STATE.
const World = require('./world.js');
// ⭐ THE TRAVEL ENGINE — travel.js: groups, straight-line paths, position-at-time (30 min/hex), ETA,
//    stopping rule, loadout math, presence claim/release, explored fog-lift. The /api/groups/* endpoints
//    below drive the nomad system; the keeper reads the same group state for per-group work + feed.
const Travel = require('./travel.js');
// ⭐ THE CITY BUILDER — construction.js: project recipes, start/validate, pull-as-you-go material math,
//    labor pacing (the GROUP-DAY anchor), clearing salvage, structure effects (beds/capacity/cooking/
//    rough-sleepers), work-lock. The /api/construction/* endpoints drive BUILD MODE; the keeper's work
//    phase progresses 'build'/'clear' assignments off the SAME math.
const Construction = require('./construction.js');
// ⭐ CITIZEN NAMES — names.js: the deterministic auto-namer (worldSeed+collection+tokenId → stable tribal
//    name) + custom-override resolution. The /api/citizens endpoints below read/write the custom registry
//    (world-state.names); the auto name is pure math so it needs no storage.
const Names = require('./names.js');

const PORT = Number(process.env.PORT || 8899);
const HOST = '127.0.0.1';
const WEB_DIR = __dirname;
// the game-layer state lives with the keeper (single source of truth both sides share).
const KEEPERS_DIR = process.env.KINGDOM_KEEPERS || path.resolve(__dirname, 'keepers');
const ASSIGN_PATH = path.join(KEEPERS_DIR, 'assignments.json');
const CONFIG_PATH = path.join(KEEPERS_DIR, 'kingdom.config.json');
const LEDGER_DIR = path.resolve(KEEPERS_DIR, '..', 'ledger');
const KEEPER = path.join(KEEPERS_DIR, 'kingdom-tick.cjs');
// world files live beside this server (the seed-math layer + the materialized-state registry).
const WORLD_CONFIG_PATH = path.join(WEB_DIR, 'world.config.json');
const WORLD_STATE_PATH = path.join(WEB_DIR, 'world-state.json');

function readWorldConfig() { return JSON.parse(fs.readFileSync(WORLD_CONFIG_PATH, 'utf8')); }
function readWorldState() { return JSON.parse(fs.readFileSync(WORLD_STATE_PATH, 'utf8')); }
function writeWorldState(st) { st.updatedUtc = new Date().toISOString(); fs.writeFileSync(WORLD_STATE_PATH, JSON.stringify(st, null, 2)); }

// the clan's granary stock = the float's per-food balances, read from the chain-free game ledger view.
// At MVP the GRANARY is a game-layer counter of what the clan has earned (the keeper attributes earns to
// the home group's granary; loadouts are allocated from it). We hold the granary in world-state so loadout
// allocation is a pure ledger move the page can do without touching chain (canon: ledger-side transfer).
function ensureGranary(st) {
  if (!st.granary) st.granary = {}; // {sym: wholeUnits} — the home clan stock the loadouts draw from
  return st.granary;
}

// materialize a hex (first-touch state row) if it isn't already — returns the (possibly new) row.
function materializeHex(st, q, r, by) {
  const key = q + ',' + r;
  if (!st.hexes[key]) {
    st.hexes[key] = { q, r, materializedUtc: new Date().toISOString(), materializedBy: by || 'arrival', claim: null, camp: null };
  }
  return st.hexes[key];
}

// ⭐ CITY BUILDER state: a hex row carries BUILDINGS (completed structures) + PROJECTS (active builds/clears).
//   buildings[] = { kind, cell, builtAt, materialsLocked:{sym:units}, groupId } (cell = the 50-grid index).
//   projects[]  = the construction.js project records (active/stalled). Both default to [] on read.
function hexBuildings(row) { if (!row) return []; if (!Array.isArray(row.buildings)) row.buildings = []; return row.buildings; }
function hexProjects(row) { if (!row) return []; if (!Array.isArray(row.projects)) row.projects = []; return row.projects; }
// the clearedSites set: wild CELL indices this hex has had cleared (so the cell renders as clear ground,
// freed of its nature-workshop). Stored as an array of cell indices. Default [].
function hexClearedCells(row) { if (!row) return []; if (!Array.isArray(row.clearedCells)) row.clearedCells = []; return row.clearedCells; }

// the HOME group's per-member job map, read from assignments.json (the management screen's source).
function homeJobMap() {
  try { const a = JSON.parse(fs.readFileSync(ASSIGN_PATH, 'utf8')); const m = {}; for (const [id, x] of Object.entries(a.peasants || {})) m[String(id)] = x && x.job; return m; }
  catch { return {}; }
}

// a GROUP's build stock = the granary (home) or the group's own loadout (expedition). Returns a live
// reference into world-state so pulls/mints persist. (Same stock the keeper/feed use — ONE stock per group.)
function groupBuildStock(st, group) {
  if (group.home) { st.granary = st.granary || {}; return st.granary; }
  group.loadout = group.loadout || {}; return group.loadout;
}

// resolve a cell's KIND on a hex right now: 'camp' | 'wild' | 'built' | 'clear'. Uses the canonical
// world.js cell layout (seed) overlaid with world-state (cleared wild cells become clear; built cells
// become 'built'). Returns { kind, cell, resource?, buildingKind? }.
function cellKindAt(wcfg, st, q, r, cell) {
  const key = q + ',' + r;
  const row = st.hexes[key] || null;
  const hasCamp = !!(row && row.camp);
  const layout = World.localCellLayout(wcfg.worldSeed, q, r, hasCamp);
  const base = layout.cells[cell] || { cell, type: 'clear' };
  const cleared = new Set(hexClearedCells(row));
  const builtAt = hexBuildings(row).find((b) => b.cell === cell);
  if (builtAt) return { kind: 'built', cell, buildingKind: builtAt.kind };
  if (base.type === 'wild' && cleared.has(cell)) return { kind: 'clear', cell };   // cleared wild → clear ground
  if (base.type === 'wild') return { kind: 'wild', cell, resource: base.resource };
  if (base.type === 'camp') return { kind: 'camp', cell };
  return { kind: 'clear', cell };
}

// ⭐ LAZY ARRIVAL SETTLEMENT — any group whose transit ETA has passed is SETTLED: atHex set, inTransit
//    cleared, the destination hex MATERIALIZED (first-touch), a presence claim recorded (buildings outrank),
//    the explored set grown, and — if the destination is origin and the group is NOT home — its loadout
//    re-merged into the granary (return to the clan network, canon §3). Mutates st; returns true if changed.
//    Called on every read/write so the world is always consistent with wall-clock, no tick needed.
function settleArrivals(st, wcfg, nowMs) {
  let changed = false;
  const viewR = Math.max(1, Number(wcfg.viewshedRadius || 4));
  for (const [gid, g] of Object.entries(st.groups || {})) {
    if (!g.inTransit) continue;
    const pos = Travel.positionAtTime(g.inTransit, nowMs);
    if (!pos.arrived) continue;
    const dest = pos.currentHex;
    // leave the FROM hex: release our presence there (buildings stay).
    const fromKey = g.inTransit.from ? g.inTransit.from.q + ',' + g.inTransit.from.r : null;
    if (fromKey && st.hexes[fromKey]) {
      const rel = Travel.releasePresence(st.hexes[fromKey].claim, (wcfg.clanWallet && 'starter') || 'starter');
      if (rel.released) st.hexes[fromKey].claim = rel.claim;
    }
    // arrive: materialize + presence-claim the destination.
    const row = materializeHex(st, dest.q, dest.r, 'arrival:' + gid);
    const outcome = Travel.presenceClaimOutcome(row.claim, { clan: 'starter' });
    row.claim = outcome.claim;
    g.atHex = { q: dest.q, r: dest.r };
    g.inTransit = null;
    // fog-lift: the walk is remembered (visited hex + viewshed).
    const merged = Travel.mergeExplored(st.explored || [], dest.q, dest.r, viewR);
    st.explored = merged.explored;
    // return-to-origin re-merges an expedition's loadout into the clan granary (back in the network).
    if (!g.home && dest.q === wcfg.origin.q && dest.r === wcfg.origin.r && Object.keys(g.loadout || {}).length) {
      const gr = ensureGranary(st);
      const m = Travel.mergeLoadout(gr, g.loadout);
      st.granary = m.granary; g.loadout = m.loadout;
    }
    changed = true;
  }
  return changed;
}

// resolve a group's LIVE standing hex + movement for API responses (continuous position).
function groupLive(group, nowMs) {
  const w = Travel.workHexOf(group, nowMs);
  const out = {
    name: group.name, home: !!group.home, members: group.members || [],
    loadout: group.loadout || {}, levers: group.levers || { mealsPerDay: 1, pullFrom: 'bottom', autoEat: true },
    assignments: group.assignments || {},
    isMoving: w.isMoving, standingHex: w.standingHex,
    atHex: group.atHex || null, inTransit: group.inTransit || null,
  };
  if (group.inTransit && w.pos) {
    out.pos = w.pos; // {currentHex,nextHex,legIndex,legFraction,etaMs,remainingMs,arrived}
    out.etaMs = w.pos.etaMs; out.remainingMs = w.pos.remainingMs;
  }
  return out;
}

// which GROUP is standing on (q,r) right now, and its per-member job map. HOME reads its jobs from
// assignments.json (the existing management screen); expeditions read their own group.assignments.
//   returns { groupId, jobMap:{tokenId:job} } | null  (null = no resident group on this hex).
function residentGroupAt(st, q, r, nowMs) {
  for (const [gid, g] of Object.entries(st.groups || {})) {
    const w = Travel.workHexOf(g, nowMs);
    if (w.standingHex && w.standingHex.q === q && w.standingHex.r === r) {
      let jobMap = {};
      if (g.home) {
        try { const a = JSON.parse(fs.readFileSync(ASSIGN_PATH, 'utf8')); for (const [id, x] of Object.entries(a.peasants || {})) jobMap[id] = x && x.job; }
        catch { jobMap = {}; }
      } else {
        jobMap = { ...(g.assignments || {}) };
      }
      return { groupId: gid, group: g, jobMap };
    }
  }
  return null;
}

// map a resident group's per-member jobs → the wild sites they work on THIS hex, so the LOCAL screen can
// draw assigned peasants on the sites. Read-only (world-state groups + kingdom cfg + world jobToSite).
function groupAssignmentsAt(wcfg, st, q, r, nowMs) {
  try {
    const res = residentGroupAt(st, q, r, nowMs);
    if (!res) return { groupId: null, byJob: {} };
    const kcfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    const jobToSite = wcfg.jobToSite || {};
    const out = {}; // job → { job, jobName, siteKeys, peasants:[{id}] }
    for (const [id, job] of Object.entries(res.jobMap)) {
      if (!job) continue;
      const siteKeys = jobToSite[job] || [];
      out[job] = out[job] || { job, jobName: (kcfg.jobs?.[job]?.name) || job, siteKeys, peasants: [] };
      out[job].peasants.push({ id: Number(id) });
    }
    return { groupId: res.groupId, byJob: out };
  } catch { return { groupId: null, byJob: {} }; }
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json' };

function sendJson(res, code, obj) { const b = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b) }); res.end(b); }
function readBody(req) { return new Promise((resolve) => { let d = ''; req.on('data', (c) => { d += c; if (d.length > 1e6) req.destroy(); }); req.on('end', () => resolve(d)); }); }

// validate an assignments object before writing (never persist garbage the keeper would choke on).
function validateAssignments(obj, cfg) {
  if (!obj || typeof obj !== 'object') return 'not an object';
  const lv = obj.levers || {};
  const mpd = Number(lv.mealsPerDay);
  if (!(mpd >= 1 && mpd <= 5)) return 'levers.mealsPerDay must be 1-5';
  if (lv.pullFrom !== 'top' && lv.pullFrom !== 'bottom') return "levers.pullFrom must be 'top' or 'bottom'";
  if (typeof lv.autoEat !== 'boolean') return 'levers.autoEat must be boolean';
  const jobs = Object.keys(cfg.jobs || {});
  const pe = obj.peasants || {};
  for (const [id, a] of Object.entries(pe)) {
    if (!cfg.clan.peasantIds.map(String).includes(String(id))) return 'unknown peasant id ' + id;
    if (a && a.job && !jobs.includes(a.job)) return 'unknown job ' + a.job + ' for peasant ' + id;
  }
  return null;
}

function latestLedgerFile() {
  try {
    const files = fs.readdirSync(LEDGER_DIR).filter((f) => f.startsWith('peasant-ledger-') && f.endsWith('.json'));
    if (!files.length) return null;
    files.sort((a, b) => fs.statSync(path.join(LEDGER_DIR, b)).mtimeMs - fs.statSync(path.join(LEDGER_DIR, a)).mtimeMs);
    return path.join(LEDGER_DIR, files[0]);
  } catch { return null; }
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://${HOST}:${PORT}`);
  const p = u.pathname;
  try {
    // ── WORLD API (seed-math terrain + materialized state) ──
    if (p === '/api/world/config' && req.method === 'GET') {
      return sendJson(res, 200, readWorldConfig());
    }
    if (p === '/api/world/state' && req.method === 'GET') {
      return sendJson(res, 200, readWorldState());
    }
    // the WORLD MAP: a viewshed of seed-hexes around a center, each tagged materialized? / claimed? / camp?
    if (p === '/api/world/map' && req.method === 'GET') {
      const wcfg = readWorldConfig();
      const st = readWorldState();
      const cq = Number(u.searchParams.get('q') ?? wcfg.origin.q);
      const cr = Number(u.searchParams.get('r') ?? wcfg.origin.r);
      const radius = Math.max(1, Math.min(8, Number(u.searchParams.get('radius') ?? wcfg.viewshedRadius ?? 4)));
      const now = Date.now();
      if (settleArrivals(st, wcfg, now)) writeWorldState(st);
      const exploredSet = new Set(st.explored || []);
      const hexNames = st.hexNames || {};
      const hexes = World.viewshed(wcfg.worldSeed, cq, cr, radius).map((h) => {
        const key = h.q + ',' + h.r;
        const s = st.hexes[key] || null;
        return {
          q: h.q, r: h.r, biome: h.biome, label: h.label, color: h.color, emoji: h.emoji,
          slotDensity: h.slotDensity,
          wildSites: h.endowment.totalWildSites, clearGround: h.clearGround,
          variety: h.endowment.variety, jackpot: h.endowment.jackpot,
          materialized: !!s,
          explored: exploredSet.has(key),      // fog lifts permanently for walked hexes (persisted)
          claim: s ? s.claim : null,
          camp: s ? s.camp : null,
          placeName: hexNames[key] || '',      // ⭐ settlement name (christened) — rendered as a map label
          buildingCount: s ? (Array.isArray(s.buildings) ? s.buildings.length : 0) : 0,
          isOrigin: h.q === wcfg.origin.q && h.r === wcfg.origin.r,
        };
      });
      return sendJson(res, 200, { worldSeed: wcfg.worldSeed, center: { q: cq, r: cr }, radius, origin: wcfg.origin, hexes });
    }
    // the LOCAL AREA: one hex's full 50-slot detail + the RESIDENT GROUP's current peasant assignments
    //   (generalized from origin-only: ANY hex with a group standing on it shows its workers on the sites).
    if (p === '/api/world/hex' && req.method === 'GET') {
      const wcfg = readWorldConfig();
      const st = readWorldState();
      const now = Date.now();
      if (settleArrivals(st, wcfg, now)) writeWorldState(st);
      const q = Number(u.searchParams.get('q'));
      const r = Number(u.searchParams.get('r'));
      if (!Number.isFinite(q) || !Number.isFinite(r)) return sendJson(res, 400, { error: 'q and r required' });
      const seed = World.hexSeed(wcfg.worldSeed, q, r);
      const key = q + ',' + r;
      const s = st.hexes[key] || null;
      const isOrigin = q === wcfg.origin.q && r === wcfg.origin.r;
      // group the flat site list by resource for a tidy LOCAL render; attach the resident group's peasants.
      const resident = groupAssignmentsAt(wcfg, st, q, r, now);   // { groupId, byJob }
      const byResource = {};
      for (const site of seed.sites) {
        byResource[site.resource] = byResource[site.resource] || { resource: site.resource, label: site.label, job: site.job, emoji: site.emoji, metal: site.metal || null, gemProspect: site.gemProspect || null, count: 0, workerSlots: World.WILD_WORKER_SLOTS, peasants: [] };
        byResource[site.resource].count++;
      }
      // attach the resident group's peasants to the site types their job works (visualize current assignments)
      for (const grp of Object.values(resident.byJob)) {
        for (const resKey of grp.siteKeys) {
          if (byResource[resKey]) byResource[resKey].peasants.push(...grp.peasants.map((pp) => ({ id: pp.id, job: grp.job, jobName: grp.jobName })));
        }
      }
      // ⭐ CITY BUILDER: the canonical cell layout (clear/wild/camp), overlaid with BUILT structures and
      //   CLEARED wild cells (cleared → clear ground), plus the live PROJECTS on this hex. The local page
      //   renders BUILD MODE off this: clear cells = buildable, wild cells = clearable, built cells show
      //   the structure, project cells show the scaffold + progress.
      const built = hexBuildings(s);
      const projects = hexProjects(s);
      const cleared = new Set(hexClearedCells(s));
      const builtByCell = {}; for (const b of built) builtByCell[b.cell] = b;
      const projByCell = {}; for (const pr of projects) if (pr.status === 'active' || pr.status === 'stalled') projByCell[pr.cell] = pr;
      const layout = World.localCellLayout(wcfg.worldSeed, q, r, !!(s && s.camp));
      const cells = layout.cells.map((c) => {
        const out = { cell: c.cell, type: c.type };
        if (c.type === 'wild') { out.resource = c.resource; out.label = c.label; out.job = c.job; out.emoji = c.emoji; out.metal = c.metal; out.gemProspect = c.gemProspect; if (cleared.has(c.cell)) { out.type = 'clear'; out.cleared = true; } }
        const b = builtByCell[c.cell];
        if (b) { out.type = 'built'; const rc = Construction.getRecipe(b.kind); out.buildingKind = b.kind; out.buildingName = rc ? rc.name : b.kind; out.buildingEmoji = rc ? rc.emoji : '🏗'; out.builtAt = b.builtAt; }
        const pr = projByCell[c.cell];
        if (pr) { const rc = Construction.getRecipe(pr.recipeKey); out.project = { recipeKey: pr.recipeKey, name: rc ? rc.name : pr.recipeKey, emoji: rc ? rc.emoji : '🔨', kind: pr.kind, laborDone: pr.laborDone, laborDaysTotal: pr.laborDaysTotal, pct: Math.round((pr.laborDone / Math.max(1, pr.laborDaysTotal)) * 100), status: pr.status }; }
        return out;
      });
      // structure effects for the resident group (beds / item slots / cooking / rough sleepers).
      const residentGroupObj = resident.groupId ? st.groups[resident.groupId] : null;
      const memberCount = residentGroupObj ? (residentGroupObj.members || []).length : 0;
      const effects = Construction.structureEffects(built, memberCount);
      return sendJson(res, 200, {
        worldSeed: wcfg.worldSeed, q, r, biome: seed.biome, label: seed.label, color: seed.color, emoji: seed.emoji,
        slotDensity: seed.slotDensity, buildingHexes: seed.buildingHexes,
        endowment: seed.endowment,
        sitesByResource: Object.values(byResource),
        clearGround: seed.clearGround, clearGroundSleeps: seed.clearGroundSleeps,
        materialized: !!s, claim: s ? s.claim : null, camp: s ? s.camp : null, isOrigin,
        placeName: (st.hexNames || {})[key] || '',   // ⭐ settlement name (christened) — '' until named
        residentGroup: resident.groupId,   // the group standing here now (null if none)
        cells,                             // ⭐ the 50-cell layout with built/cleared/project overlay (BUILD MODE)
        buildings: built.map((b) => ({ kind: b.kind, cell: b.cell, builtAt: b.builtAt })),
        projects: projects.filter((pr) => pr.status === 'active' || pr.status === 'stalled').map((pr) => ({ recipeKey: pr.recipeKey, cell: pr.cell, kind: pr.kind, laborDone: pr.laborDone, laborDaysTotal: pr.laborDaysTotal, status: pr.status })),
        structureEffects: effects,         // { beds, itemSlots, cooking, morale, housed, roughSleepers }
        memberCount,
      });
    }

    // ══════════════════════════════════════════════════════════════════════════════════════
    //  GROUPS / TRAVEL API (the nomad system). All reads settle arrivals first (continuous time).
    // ══════════════════════════════════════════════════════════════════════════════════════
    if (p === '/api/groups' && req.method === 'GET') {
      const wcfg = readWorldConfig();
      const st = readWorldState();
      const now = Date.now();
      if (settleArrivals(st, wcfg, now)) writeWorldState(st);
      const groups = {};
      for (const [gid, g] of Object.entries(st.groups || {})) groups[gid] = groupLive(g, now);
      return sendJson(res, 200, { nowMs: now, origin: wcfg.origin, granary: ensureGranary(st), groups });
    }
    // group markers for the MAP (live dots): id, standing or interpolated pixel-ready position, eta.
    if (p === '/api/groups/markers' && req.method === 'GET') {
      const wcfg = readWorldConfig();
      const st = readWorldState();
      const now = Date.now();
      if (settleArrivals(st, wcfg, now)) writeWorldState(st);
      const markers = [];
      for (const [gid, g] of Object.entries(st.groups || {})) {
        const w = Travel.workHexOf(g, now);
        const mk = { id: gid, name: g.name, home: !!g.home, members: (g.members || []).length, isMoving: w.isMoving };
        if (w.isMoving && w.pos) {
          mk.from = g.inTransit.from; mk.to = g.inTransit.to;
          mk.currentHex = w.pos.currentHex; mk.nextHex = w.pos.nextHex;
          mk.legFraction = w.pos.legFraction; mk.etaMs = w.pos.etaMs; mk.remainingMs = w.pos.remainingMs;
        } else {
          mk.atHex = w.standingHex;
        }
        markers.push(mk);
      }
      return sendJson(res, 200, { nowMs: now, markers });
    }
    // FORM an expedition: {id, name, members:[ids]} — moves members OUT of home into a new group at origin.
    if (p === '/api/groups/form' && req.method === 'POST') {
      const wcfg = readWorldConfig();
      const st = readWorldState();
      let body; try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'bad json' }); }
      const id = String(body.id || '').trim();
      const name = String(body.name || '').trim() || id;
      const members = Array.isArray(body.members) ? body.members.map(Number).filter(Number.isFinite) : [];
      if (!id || id === 'home') return sendJson(res, 400, { error: "id required and cannot be 'home'" });
      if (st.groups[id]) return sendJson(res, 400, { error: 'group id already exists: ' + id });
      if (!members.length) return sendJson(res, 400, { error: 'pick at least one member' });
      const home = st.groups.home;
      const homeSet = new Set((home.members || []).map(Number));
      for (const m of members) if (!homeSet.has(m)) return sendJson(res, 400, { error: 'member ' + m + ' is not in HOME (already in an expedition?)' });
      if (home.inTransit) return sendJson(res, 400, { error: 'HOME is in transit — cannot split while moving' });
      // move members out of home
      home.members = (home.members || []).filter((m) => !members.includes(Number(m)));
      st.groups[id] = {
        name, home: false, members, atHex: { q: wcfg.origin.q, r: wcfg.origin.r }, inTransit: null,
        loadout: {}, levers: { mealsPerDay: 1, pullFrom: 'bottom', autoEat: true }, assignments: {},
      };
      writeWorldState(st);
      return sendJson(res, 200, { ok: true, group: groupLive(st.groups[id], Date.now()) });
    }
    // DISBAND an expedition: members return to HOME, loadout re-merges to granary (must be at origin / not moving).
    if (p === '/api/groups/disband' && req.method === 'POST') {
      const wcfg = readWorldConfig();
      const st = readWorldState();
      let body; try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'bad json' }); }
      const id = String(body.id || '').trim();
      const g = st.groups[id];
      if (!g || g.home) return sendJson(res, 400, { error: 'no such expedition: ' + id });
      if (g.inTransit) return sendJson(res, 400, { error: 'cannot disband a moving group — let it arrive first' });
      if (!(g.atHex && g.atHex.q === wcfg.origin.q && g.atHex.r === wcfg.origin.r))
        return sendJson(res, 400, { error: 'expedition must be AT ORIGIN to disband (march it home first)' });
      const gr = ensureGranary(st);
      const m = Travel.mergeLoadout(gr, g.loadout || {});
      st.granary = m.granary;
      st.groups.home.members = [...(st.groups.home.members || []), ...(g.members || [])];
      // release this group's presence at origin if it held one (home keeps the settlement claim)
      delete st.groups[id];
      writeWorldState(st);
      return sendJson(res, 200, { ok: true, granary: st.granary });
    }
    // SET LOADOUT: {id, items:{sym:count}} — allocate from granary into the group's loadout (ledger move).
    //   items are the TARGET loadout; the server computes the delta and transfers (positive = add, the UI
    //   sends the whole desired loadout). Over-draw rejected. Only at origin / not moving.
    if (p === '/api/groups/loadout' && req.method === 'POST') {
      const wcfg = readWorldConfig();
      const st = readWorldState();
      let body; try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'bad json' }); }
      const g = st.groups[String(body.id || '')];
      if (!g || g.home) return sendJson(res, 400, { error: 'no such expedition' });
      if (g.inTransit) return sendJson(res, 400, { error: 'cannot change loadout while moving' });
      if (!(g.atHex && g.atHex.q === wcfg.origin.q && g.atHex.r === wcfg.origin.r))
        return sendJson(res, 400, { error: 'loadout can only be allocated AT ORIGIN (the granary is here)' });
      const target = body.items && typeof body.items === 'object' ? body.items : {};
      const gr = ensureGranary(st);
      // return the CURRENT loadout to the granary, then re-allocate the target (clean recompute).
      const back = Travel.mergeLoadout(gr, g.loadout || {});
      const alloc = Travel.allocateLoadout(back.granary, {}, target);
      if (alloc.error) {
        // allocation failed — leave state untouched (do NOT persist the merge-back) and report.
        return sendJson(res, 400, { error: alloc.error });
      }
      st.granary = alloc.granary; g.loadout = alloc.loadout;
      writeWorldState(st);
      return sendJson(res, 200, { ok: true, loadout: g.loadout, granary: st.granary });
    }
    // SET LEVERS: {id, levers:{mealsPerDay,pullFrom,autoEat}} — per-group feeding levers (same as home).
    if (p === '/api/groups/levers' && req.method === 'POST') {
      const st = readWorldState();
      let body; try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'bad json' }); }
      const g = st.groups[String(body.id || '')];
      if (!g) return sendJson(res, 400, { error: 'no such group' });
      const lv = body.levers || {};
      const mpd = Number(lv.mealsPerDay);
      if (!(mpd >= 1 && mpd <= 5)) return sendJson(res, 400, { error: 'mealsPerDay must be 1-5' });
      if (lv.pullFrom !== 'top' && lv.pullFrom !== 'bottom') return sendJson(res, 400, { error: "pullFrom must be 'top' or 'bottom'" });
      g.levers = { mealsPerDay: mpd, pullFrom: lv.pullFrom, autoEat: lv.autoEat !== false };
      writeWorldState(st);
      return sendJson(res, 200, { ok: true, levers: g.levers });
    }
    // SET PER-GROUP ASSIGNMENTS: {id, assignments:{tokenId:job}} — assign this group's members to the jobs
    //   of the hex they STAND on (the keeper enforces the hex's seeded sites + 2-slot caps). Moving = rejected.
    if (p === '/api/groups/assign' && req.method === 'POST') {
      const st = readWorldState();
      const kcfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      let body; try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'bad json' }); }
      const g = st.groups[String(body.id || '')];
      if (!g) return sendJson(res, 400, { error: 'no such group' });
      if (g.inTransit) return sendJson(res, 400, { error: 'a moving group cannot work — stop to assign' });
      const jobs = Object.keys(kcfg.jobs || {});
      const memberSet = new Set((g.members || []).map(String));
      const asg = body.assignments && typeof body.assignments === 'object' ? body.assignments : {};
      for (const [id, job] of Object.entries(asg)) {
        if (!memberSet.has(String(id))) return sendJson(res, 400, { error: 'member ' + id + ' not in this group' });
        if (job && !jobs.includes(job)) return sendJson(res, 400, { error: 'unknown job ' + job });
      }
      g.assignments = asg;
      writeWorldState(st);
      return sendJson(res, 200, { ok: true, assignments: g.assignments });
    }
    // ESTIMATE a travel (for the confirm dialog): /api/groups/estimate?id&q&r — distance, hours, food vs loadout.
    if (p === '/api/groups/estimate' && req.method === 'GET') {
      const wcfg = readWorldConfig();
      const st = readWorldState();
      const now = Date.now();
      if (settleArrivals(st, wcfg, now)) writeWorldState(st);
      const g = st.groups[String(u.searchParams.get('id') || '')];
      if (!g) return sendJson(res, 400, { error: 'no such group' });
      const q = Number(u.searchParams.get('q')), r = Number(u.searchParams.get('r'));
      if (!Number.isFinite(q) || !Number.isFinite(r)) return sendJson(res, 400, { error: 'q,r required' });
      const mpd = (g.levers && g.levers.mealsPerDay) || 1;
      const est = Travel.travelEstimate(g, q, r, mpd);
      // destination open slots from the seed (clearGround) for the stopping-rule readout
      const seed = World.hexSeed(wcfg.worldSeed, q, r);
      const stop = Travel.canStop((g.members || []).length, seed.clearGround);
      return sendJson(res, 200, { ...est, destOpenSlots: seed.clearGround, stop, destLabel: seed.label, destBiome: seed.biome });
    }
    // TRAVEL: {id, q, r} — commit a travel. Validates the stopping rule; departs NOW (departedAtMs=Date.now()).
    if (p === '/api/groups/travel' && req.method === 'POST') {
      const wcfg = readWorldConfig();
      const st = readWorldState();
      const now = Date.now();
      if (settleArrivals(st, wcfg, now)) writeWorldState(st);
      let body; try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'bad json' }); }
      const g = st.groups[String(body.id || '')];
      if (!g) return sendJson(res, 400, { error: 'no such group' });
      const q = Number(body.q), r = Number(body.r);
      if (!Number.isFinite(q) || !Number.isFinite(r)) return sendJson(res, 400, { error: 'q,r required' });
      // destination open slots from the seed (enforce the stopping rule even though MIN-20 ~always passes)
      const seed = World.hexSeed(wcfg.worldSeed, q, r);
      const plan = Travel.planTravel(g, q, r, seed.clearGround, now);
      if (plan.error) return sendJson(res, 400, { error: plan.error, stop: plan.stop });
      if (plan.noop) return sendJson(res, 200, { ok: true, noop: true, note: plan.note });
      // depart: release presence at the current hex (buildings stay), set inTransit.
      const fromKey = g.atHex.q + ',' + g.atHex.r;
      if (st.hexes[fromKey] && !g.home) {
        const rel = Travel.releasePresence(st.hexes[fromKey].claim, 'starter');
        if (rel.released) st.hexes[fromKey].claim = rel.claim;
      }
      g.inTransit = plan.inTransit; g.atHex = null;
      writeWorldState(st);
      return sendJson(res, 200, { ok: true, inTransit: g.inTransit, legs: plan.legs, etaMs: plan.etaMs, durationMs: plan.durationMs });
    }

    // ══════════════════════════════════════════════════════════════════════════════════════
    //  CITY BUILDER / CONSTRUCTION API (BUILD MODE). Projects live per-hex in world-state; the keeper's
    //  work phase progresses them from 'build'/'clear' assignments. All reads settle arrivals first.
    // ══════════════════════════════════════════════════════════════════════════════════════
    // the recipe table (BUILD MENU) — PROPOSED rows flagged. Optionally priced vs a group's stock.
    if (p === '/api/construction/recipes' && req.method === 'GET') {
      const st = readWorldState();
      const gid = String(u.searchParams.get('group') || '');
      const g = gid ? st.groups[gid] : null;
      const stock = g ? groupBuildStock(st, g) : {};
      const builderCount = g ? Math.max(1, (g.members || []).length) : 1;  // affordability + labor est display
      const recipes = Construction.listRecipes().map((r) => {
        const aff = Construction.affordability(r, stock);
        return {
          key: r.key, name: r.name, kind: r.kind, size: r.size,
          materials: r.materials, laborDays: r.laborDays, mobile: r.mobile, stone: r.stone,
          effects: r.effects, emoji: r.emoji, needs: r.needs || null, proposed: !!r.proposed, note: r.note,
          affordable: aff.ok, shortfalls: aff.shortfalls, gated: aff.gated, gateItem: aff.gateItem,
          daysEstimate: Construction.daysToFinish(r.laborDays, builderCount, 0),
        };
      });
      return sendJson(res, 200, { recipes, group: gid || null, stock });
    }
    // active projects — all, or filtered to a hex (?q&r).
    if (p === '/api/construction/projects' && req.method === 'GET') {
      const st = readWorldState();
      const wcfg = readWorldConfig();
      const now = Date.now();
      if (settleArrivals(st, wcfg, now)) writeWorldState(st);
      const qf = u.searchParams.get('q'), rf = u.searchParams.get('r');
      const out = [];
      for (const [key, row] of Object.entries(st.hexes || {})) {
        for (const pr of hexProjects(row)) {
          if (qf !== null && rf !== null && !(pr.q === Number(qf) && pr.r === Number(rf))) continue;
          const recipe = Construction.getRecipe(pr.recipeKey);
          // live builder count = members of the project's group standing on the hex assigned to this job type.
          const g = st.groups[pr.groupId];
          let builders = 0;
          if (g && !g.inTransit) {
            const jobMap = g.home ? homeJobMap() : (g.assignments || {});
            const wantJob = pr.kind === 'clear' ? 'clear' : 'build';
            for (const id of (g.members || [])) if (jobMap[String(id)] === wantJob) builders++;
          }
          out.push({
            ...pr, recipeName: recipe ? recipe.name : pr.recipeKey, emoji: recipe ? recipe.emoji : '🔨',
            builders, etaDays: Construction.daysToFinish(pr.laborDaysTotal, builders, pr.laborDone),
            pct: Math.round((pr.laborDone / Math.max(1, pr.laborDaysTotal)) * 100),
          });
        }
      }
      return sendJson(res, 200, { projects: out });
    }
    // START a project: {group, q, r, cell, recipe} (recipe='clear_site' for a clear → targetResource from the cell).
    if (p === '/api/construction/start' && req.method === 'POST') {
      const wcfg = readWorldConfig();
      const st = readWorldState();
      const now = Date.now();
      if (settleArrivals(st, wcfg, now)) writeWorldState(st);
      let body; try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'bad json' }); }
      const gid = String(body.group || '');
      const g = st.groups[gid];
      if (!g) return sendJson(res, 400, { error: 'no such group' });
      const q = Number(body.q), r = Number(body.r), cell = Number(body.cell);
      const recipeKey = String(body.recipe || '');
      if (!Number.isFinite(q) || !Number.isFinite(r) || !Number.isFinite(cell)) return sendJson(res, 400, { error: 'q, r, cell required' });
      // the group must be STANDING on this hex (a traveling group has no standing hex — construction.js gates it too).
      const w = Travel.workHexOf(g, now);
      const groupStanding = (!w.isMoving && w.standingHex && w.standingHex.q === q && w.standingHex.r === r) ? w.standingHex : null;
      if (!groupStanding) return sendJson(res, 400, { error: 'the group must be standing on this hex to build (not moving / not here)' });
      // resolve the clicked cell's kind (clear vs wild vs built vs camp) from the canonical layout + state.
      const ck = cellKindAt(wcfg, st, q, r, cell);
      if (ck.kind === 'built') return sendJson(res, 400, { error: 'that cell already has a building' });
      if (ck.kind === 'camp') return sendJson(res, 400, { error: 'that is the camp centre' });
      const stock = groupBuildStock(st, g);
      // validate via the engine (clear ground for structures; wild cell for clears; affordability; standing).
      const v = Construction.validateStart({ recipeKey, cellKind: ck.kind, stock, groupStanding });
      if (v.error) return sendJson(res, 400, { error: v.error, shortfalls: v.shortfalls, gated: v.gated, gateItem: v.gateItem });
      const row = materializeHex(st, q, r, 'build:' + gid);
      // no two projects on the same cell
      if (hexProjects(row).some((pr) => pr.cell === cell && (pr.status === 'active' || pr.status === 'stalled')))
        return sendJson(res, 400, { error: 'a project is already underway on that cell' });
      const project = Construction.newProject({
        recipeKey, groupId: gid, q, r, cell,
        targetResource: ck.kind === 'wild' ? ck.resource : null, nowMs: now,
      });
      hexProjects(row).push(project);
      writeWorldState(st);
      return sendJson(res, 200, { ok: true, project, cellKind: ck.kind });
    }
    // CANCEL a project: {group, q, r, cell} — abandon an active project (materials already pulled are spent).
    if (p === '/api/construction/cancel' && req.method === 'POST') {
      const st = readWorldState();
      let body; try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'bad json' }); }
      const key = Number(body.q) + ',' + Number(body.r);
      const row = st.hexes[key];
      if (!row) return sendJson(res, 400, { error: 'no such hex' });
      const before = hexProjects(row).length;
      row.projects = hexProjects(row).filter((pr) => !(pr.cell === Number(body.cell) && (pr.status === 'active' || pr.status === 'stalled')));
      if (row.projects.length === before) return sendJson(res, 400, { error: 'no active project on that cell' });
      writeWorldState(st);
      return sendJson(res, 200, { ok: true });
    }

    // ══════════════════════════════════════════════════════════════════════════════════════
    //  CITIZEN NAMES API — the auto-namer is pure math (client resolves it from worldSeed+collection+
    //  tokenId); these endpoints expose the CUSTOM-NAME registry (owner renames) stored in world-state.
    // ══════════════════════════════════════════════════════════════════════════════════════
    // the custom-name registry + the inputs the client needs to compute auto-names (worldSeed, collection).
    // Also returns hexNames (location christening registry) so the map can render settlement labels.
    if (p === '/api/citizens' && req.method === 'GET') {
      const wcfg = readWorldConfig();
      const st = readWorldState();
      let collection = '';
      try { collection = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')).clan.collection; } catch {}
      return sendJson(res, 200, { worldSeed: wcfg.worldSeed, collection, names: st.names || {}, hexNames: st.hexNames || {} });
    }
    // CHRISTEN / RENAME a hex: {q, r, name} — persist a location name (empty clears it). Place registry.
    if (p === '/api/hex/name' && req.method === 'POST') {
      const st = readWorldState();
      let body; try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'bad json' }); }
      const q = Number(body.q), r = Number(body.r);
      if (!Number.isFinite(q) || !Number.isFinite(r)) return sendJson(res, 400, { error: 'q, r required' });
      const key = q + ',' + r;
      st.hexNames = st.hexNames || {};
      const raw = body.name == null ? '' : String(body.name);
      if (!raw.trim()) { delete st.hexNames[key]; writeWorldState(st); return sendJson(res, 200, { ok: true, cleared: true, key }); }
      const v = Names.validateName(raw);
      if (!v.ok) return sendJson(res, 400, { error: v.error });
      st.hexNames[key] = v.name;
      writeWorldState(st);
      return sendJson(res, 200, { ok: true, key, name: v.name });
    }
    // RENAME a citizen: {tokenId, name} — persist a custom override (empty name clears back to the auto-name).
    if (p === '/api/citizens/name' && req.method === 'POST') {
      const st = readWorldState();
      let body; try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'bad json' }); }
      const tokenId = String(body.tokenId == null ? '' : body.tokenId).trim();
      if (!tokenId) return sendJson(res, 400, { error: 'tokenId required' });
      st.names = st.names || {};
      const raw = body.name == null ? '' : String(body.name);
      if (!raw.trim()) { delete st.names[tokenId]; writeWorldState(st); return sendJson(res, 200, { ok: true, cleared: true, tokenId }); }
      const v = Names.validateName(raw);
      if (!v.ok) return sendJson(res, 400, { error: v.error });
      st.names[tokenId] = v.name;
      writeWorldState(st);
      return sendJson(res, 200, { ok: true, tokenId, name: v.name });
    }

    // ── API ──
    if (p === '/api/config' && req.method === 'GET') {
      return sendJson(res, 200, JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')));
    }
    if (p === '/api/assignments' && req.method === 'GET') {
      return sendJson(res, 200, JSON.parse(fs.readFileSync(ASSIGN_PATH, 'utf8')));
    }
    if (p === '/api/assignments' && req.method === 'POST') {
      const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      let obj; try { obj = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'bad json' }); }
      const err = validateAssignments(obj, cfg);
      if (err) return sendJson(res, 400, { error: err });
      obj.updatedUtc = new Date().toISOString();
      fs.writeFileSync(ASSIGN_PATH, JSON.stringify(obj, null, 2));
      return sendJson(res, 200, { ok: true, savedUtc: obj.updatedUtc });
    }
    if (p === '/api/ledger/latest' && req.method === 'GET') {
      const f = latestLedgerFile();
      if (!f) return sendJson(res, 200, { empty: true });
      return sendJson(res, 200, JSON.parse(fs.readFileSync(f, 'utf8')));
    }
    if (p === '/api/tick' && req.method === 'POST') {
      // run ONE tick as a child process. fork by default; a real broadcast needs MODE=live + FLOAT_WALLET_KEY
      // in THIS server's env (never from the page). The page only triggers; the keeper owns the clearance gate.
      const mode = (process.env.MODE || 'fork').toLowerCase();
      const child = spawn('node', [KEEPER], { cwd: KEEPERS_DIR, env: { ...process.env }, windowsHide: true });
      let out = '', errOut = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { errOut += d; });
      child.on('close', (code) => sendJson(res, code === 0 ? 200 : 500, { mode, exit: code, out: out.slice(-6000), err: errOut.slice(-2000) }));
      return;
    }
    // ── kingdom-art (character art, sibling dir — see the kingdom-art repo) — read-only image serving for the child sprite etc ──
    if (p.startsWith('/kingdom-art/')) {
      const ART_DIR = path.resolve(WEB_DIR, '..', 'kingdom-art');
      const rel = path.normalize(p.replace('/kingdom-art/', '')).replace(/^(\.\.[/\\])+/, '');
      const full = path.join(ART_DIR, rel);
      if (!full.startsWith(ART_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); return res.end('no art yet'); }
      const ext = path.extname(full).toLowerCase();
      const imgMime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
      res.writeHead(200, { 'Content-Type': imgMime[ext] || 'application/octet-stream' });
      return fs.createReadStream(full).pipe(res);
    }
    // ── static ──
    let file = p === '/' ? '/live.html' : p;
    file = path.normalize(file).replace(/^(\.\.[/\\])+/, '');
    const full = path.join(WEB_DIR, file);
    if (!full.startsWith(WEB_DIR)) { res.writeHead(403); return res.end('forbidden'); }
    if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    return fs.createReadStream(full).pipe(res);
  } catch (e) {
    return sendJson(res, 500, { error: e.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`KINGDOM LIVE dashboard → http://${HOST}:${PORT}`);
  console.log('  assignments:', ASSIGN_PATH);
  console.log('  config     :', CONFIG_PATH);
  console.log('  ledgers    :', LEDGER_DIR);
  console.log('  tick mode  :', (process.env.MODE || 'fork').toLowerCase(), '(set MODE=live + FLOAT_WALLET_KEY for a real broadcast)');
});
