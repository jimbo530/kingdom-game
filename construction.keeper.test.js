'use strict';
// ============================================================================================
//  construction.keeper.test.js — proves the KEEPER'S GAME-LAYER CONSTRUCTION ROUTING (the part
//  kingdom-tick.cjs adds for build/clear jobs) WITHOUT a chain fork. It re-implements the keeper's
//  exact construction-phase decisions over the SAME construction.js + travel.js primitives the keeper
//  calls, then asserts the outcomes the keeper must produce:
//    • BUILDERS are grouped by (groupId, hex, job); only ABLE builders standing on the project's hex
//      advance it (moving/hungry/wrong-hex builders don't);
//    • a STRUCTURE project pulls materials from the RIGHT stock (home→granary, expedition→loadout) as
//      labor accrues, and on completion records the building on the hex + prunes the project;
//    • a CLEAR project mints salvage to the stock + marks the cell cleared on completion;
//    • the 2-day fire-pit anchor holds end-to-end (2 builders × 2 ticks completes 4-worker-day fire pit).
//  The on-chain eat()/mill/breeding are UNCHANGED by the city builder — this covers only the new routing.
//  Run: node construction.keeper.test.js
// ============================================================================================
const C = require('./construction.js');
const T = require('./travel.js');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}

// ---- re-implement the keeper's builder collection (over travel.js workHexOf, same inactive/moving gates) ----
//  builders[] = { id, groupId, job, standingHex } for each ABLE member on a build/clear job.
function collectBuilders(worldState, assignments, nowMs, inactiveSet) {
  const builders = [];
  for (const [gid, g] of Object.entries(worldState.groups)) {
    const w = T.workHexOf(g, nowMs);
    const jobMap = g.home
      ? Object.fromEntries(Object.entries(assignments.peasants || {}).map(([id, a]) => [id, a && a.job]))
      : (g.assignments || {});
    for (const id of (g.members || [])) {
      const job = jobMap[String(id)];
      if (job !== 'build' && job !== 'clear') continue;
      const movingGated = w.isMoving;
      const inactive = inactiveSet.has(String(id));
      if (movingGated || inactive) continue;        // moving / hungry builders don't work (keeper gate)
      builders.push({ id, groupId: gid, job, standingHex: w.standingHex });
    }
  }
  return builders;
}

// ---- re-implement the keeper's CONSTRUCTION phase (the exact block added to kingdom-tick.cjs) ----
function constructionTick(worldState, builders, nowMs) {
  const buildEvents = [];
  const crews = {};
  for (const b of builders) {
    if (!b.standingHex) continue;
    crews[`${b.groupId}|${b.standingHex.q},${b.standingHex.r}|${b.job}`] = (crews[`${b.groupId}|${b.standingHex.q},${b.standingHex.r}|${b.job}`] || 0) + 1;
  }
  for (const [hexKey, row] of Object.entries(worldState.hexes)) {
    const projects = Array.isArray(row.projects) ? row.projects : [];
    const active = projects.filter((pr) => pr.status === 'active' || pr.status === 'stalled');
    if (!active.length) continue;
    for (const pr of active) {
      const recipe = C.getRecipe(pr.recipeKey);
      const g = worldState.groups[pr.groupId];
      if (!recipe || !g) continue;
      const wantJob = pr.kind === 'clear' ? 'clear' : 'build';
      const crew = crews[`${pr.groupId}|${hexKey}|${wantJob}`] || 0;
      if (crew <= 0) continue;
      const stock = g.home ? (worldState.granary = worldState.granary || {}) : (g.loadout = g.loadout || {});
      const result = C.advance(recipe, pr, crew, stock, nowMs);
      Object.assign(pr, result.project);
      if (g.home) worldState.granary = result.stock; else g.loadout = result.stock;
      if (result.completed) {
        if (recipe.kind === 'clear') {
          row.clearedCells = Array.isArray(row.clearedCells) ? row.clearedCells : [];
          if (!row.clearedCells.includes(pr.cell)) row.clearedCells.push(pr.cell);
          pr.status = 'done';
          buildEvents.push({ hex: hexKey, cell: pr.cell, recipe: pr.recipeKey, completed: true, cleared: true, salvage: pr.salvageMinted });
        } else {
          row.buildings = Array.isArray(row.buildings) ? row.buildings : [];
          row.buildings.push({ kind: pr.recipeKey, cell: pr.cell, builtAt: 't', groupId: pr.groupId, materialsLocked: { ...pr.pulled } });
          pr.status = 'done';
          buildEvents.push({ hex: hexKey, cell: pr.cell, recipe: pr.recipeKey, completed: true, effects: recipe.effects });
        }
      } else {
        buildEvents.push({ hex: hexKey, cell: pr.cell, recipe: pr.recipeKey, completed: false, stalled: result.stalled, laborDone: pr.laborDone });
      }
    }
    row.projects = projects.filter((pr) => pr.status === 'active' || pr.status === 'stalled');
  }
  return buildEvents;
}

const now = Date.now();
console.log('\n── WORLD: home@origin building a fire pit + an expedition clearing a grove, a MOVING crew ──');
const worldState = {
  granary: { STONE: 10, STICK: 10 },
  groups: {
    home:    { name: 'Home', home: true, members: [1, 2, 3], atHex: { q: 0, r: 0 }, inTransit: null, loadout: {}, levers: {} },
    scouts:  { name: 'Scouts', home: false, members: [4, 5], atHex: { q: 2, r: 0 }, inTransit: null, loadout: { MEAT: 20 }, levers: {}, assignments: { 4: 'clear', 5: 'clear' } },
    movers:  { name: 'Movers', home: false, members: [6], atHex: null, inTransit: { from: { q: 0, r: 0 }, to: { q: 5, r: 0 }, path: T.linePath(0, 0, 5, 0), departedAtMs: now - 10 * 60000 }, loadout: { STONE: 5, STICK: 5 }, levers: {}, assignments: { 6: 'build' } },
  },
  hexes: {
    '0,0': { q: 0, r: 0, claim: { clan: 'starter', kind: 'settlement' }, camp: { kind: 'camp' },
             projects: [ C.newProject({ recipeKey: 'campfire', groupId: 'home', q: 0, r: 0, cell: 5, nowMs: now }) ] },
    '2,0': { q: 2, r: 0, claim: { clan: 'starter', kind: 'presence' }, camp: null,
             projects: [ C.newProject({ recipeKey: 'clear_site', groupId: 'scouts', q: 2, r: 0, cell: 7, targetResource: 'logs', nowMs: now }) ] },
    '5,0': { q: 5, r: 0, projects: [ C.newProject({ recipeKey: 'campfire', groupId: 'movers', q: 5, r: 0, cell: 3, nowMs: now }) ] },
  },
};
// home assigns 2 builders to 'build' (member 3 is on something else — not a builder); scouts both clear.
const assignments = { peasants: { 1: { job: 'build' }, 2: { job: 'build' }, 3: { job: 'idle' } } };
const inactive = new Set();

console.log('\n── collect builders (moving crew excluded; wrong-job member excluded) ──');
const builders = collectBuilders(worldState, assignments, now, inactive);
ok('2 home builders collected (#1,#2)', builders.filter((b) => b.groupId === 'home').length === 2, builders);
ok('idle home member #3 NOT a builder', !builders.some((b) => b.id === 3));
ok('2 scouts clearers collected', builders.filter((b) => b.groupId === 'scouts').length === 2);
ok('MOVING crew #6 excluded (work-gated)', !builders.some((b) => b.id === 6), builders);

console.log('\n── TICK 1: fire pit halfway (2 builders → 2/4 wd, half materials from GRANARY); grove half-cleared ──');
const ev1 = constructionTick(worldState, builders, now);
const fireProj1 = worldState.hexes['0,0'].projects[0];
ok('fire pit labor 2/4 after 1 tick with 2 builders', fireProj1 && fireProj1.laborDone === 2, fireProj1 && fireProj1.laborDone);
ok('fire pit pulled ~half materials from GRANARY (2 stone, 3 stick)', fireProj1.pulled.STONE === 2 && fireProj1.pulled.STICK === 3, fireProj1.pulled);
ok('GRANARY debited by the pull (8 stone, 7 stick left)', worldState.granary.STONE === 8 && worldState.granary.STICK === 7, worldState.granary);
ok('fire pit NOT complete at halfway', !ev1.find((e) => e.hex === '0,0' && e.completed));
// scouts cleared half the grove → salvage minted to the SCOUTS LOADOUT (not granary)
ok('clearing minted salvage to the SCOUTS loadout', (worldState.groups.scouts.loadout.LOG || 0) > 0, worldState.groups.scouts.loadout);
ok('the MOVING crew\'s project at (5,0) got ZERO progress', worldState.hexes['5,0'].projects[0].laborDone === 0);

console.log('\n── TICK 2: fire pit completes (STANDS!); grove fully cleared (cell freed) ──');
const ev2 = constructionTick(worldState, builders, now);
ok('fire pit project pruned from the hex (completed)', (worldState.hexes['0,0'].projects || []).length === 0, worldState.hexes['0,0'].projects);
ok('fire pit recorded as a BUILDING on the hex', worldState.hexes['0,0'].buildings && worldState.hexes['0,0'].buildings[0].kind === 'campfire', worldState.hexes['0,0'].buildings);
ok('⭐ THE 2-DAY FIRE-PIT CHECK: 2 builders, 2 ticks → the fire pit STANDS', !!ev2.find((e) => e.hex === '0,0' && e.recipe === 'campfire' && e.completed));
ok('fire pit locked its full materials (3 stone, 5 stick)', worldState.hexes['0,0'].buildings[0].materialsLocked.STONE === 3 && worldState.hexes['0,0'].buildings[0].materialsLocked.STICK === 5, worldState.hexes['0,0'].buildings[0].materialsLocked);
ok('GRANARY fully debited for the fire pit (7 stone, 5 stick remain after)', worldState.granary.STONE === 7 && worldState.granary.STICK === 5, worldState.granary);

// grove clear completes on tick2 → cell 7 marked cleared, salvage fully minted
ok('grove CLEARED → cell 7 freed (clearedCells)', (worldState.hexes['2,0'].clearedCells || []).includes(7), worldState.hexes['2,0'].clearedCells);
ok('grove clear project pruned', (worldState.hexes['2,0'].projects || []).length === 0);
ok('full grove salvage in scouts loadout (3 LOG, 2 STICK)', worldState.groups.scouts.loadout.LOG === 3 && worldState.groups.scouts.loadout.STICK === 2, worldState.groups.scouts.loadout);

console.log('\n── TICK 3: no active projects left on worked hexes → no-op (idempotent) ──');
const ev3 = constructionTick(worldState, builders, now);
ok('no further structure/clear events (done)', ev3.filter((e) => e.completed).length === 0, ev3);

console.log('\n── STALL: a builder crew outruns a short granary → labor clamps, project marked stalled ──');
{
  const ws = {
    granary: { STONE: 1, STICK: 5 },   // only 1 stone — cannot fund a full fire pit
    groups: { home: { name: 'Home', home: true, members: [1, 2, 3, 4], atHex: { q: 0, r: 0 }, inTransit: null, loadout: {}, levers: {} } },
    hexes: { '0,0': { q: 0, r: 0, projects: [ C.newProject({ recipeKey: 'campfire', groupId: 'home', q: 0, r: 0, cell: 9, nowMs: now }) ] } },
  };
  const asg = { peasants: { 1: { job: 'build' }, 2: { job: 'build' }, 3: { job: 'build' }, 4: { job: 'build' } } };
  const b = collectBuilders(ws, asg, now, new Set());
  ok('4 builders on a short-stock fire pit', b.length === 4);
  const ev = constructionTick(ws, b, now);
  const proj = ws.hexes['0,0'].projects[0];
  ok('labor CLAMPED below full (stock short)', proj && proj.laborDone < 4, proj && proj.laborDone);
  ok('project marked STALLED (visible)', proj && proj.status === 'stalled');
  ok('only the affordable stone pulled (1)', proj.pulled.STONE === 1, proj.pulled);
  ok('stall event surfaced', !!ev.find((e) => e.stalled));
}

console.log(`\n════════════  ${pass} PASS / ${fail} FAIL  ════════════\n`);
process.exit(fail ? 1 : 0);
