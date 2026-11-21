'use strict';
// ============================================================================================
//  travel.keeper.test.js — proves the KEEPER'S GAME-LAYER ROUTING (the part kingdom-tick.cjs adds for
//  groups/travel) WITHOUT a chain fork. It re-implements the keeper's exact routing decisions over the
//  SAME travel.js primitives the keeper calls, then asserts the outcomes the keeper must produce:
//    • a MOVING group's members produce nothing (work-gated) and are skipped by the work loop;
//    • a STOPPED group's members take their GROUP's job + gather to their GROUP's stock
//      (home → granary; expedition → loadout);
//    • FEED routes each member to its own stock with its own levers; an expedition member eats from the
//      loadout earmark (decrementing it) and goes HUNGRY when the loadout is empty.
//  The on-chain eat()/mill/breeding are UNCHANGED by the travel build — this covers only the new routing.
//  Run: node travel.keeper.test.js
// ============================================================================================
const T = require('./travel.js');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}

// ---- the keeper's config shape (foods + jobs), trimmed to what the routing touches ----
const foods = { MEAT: { wei: 1 }, STICK: { wei: 1 }, LOG: { wei: 5 } };
const jobs = {
  gather: { name: 'Gathering', yields: ['STICK', 'LOG'] },
  hunt: { name: 'Hunting', yields: ['MEAT'] },
  idle: { name: 'Idle', yields: [] },
};
const foodsByQuality = Object.entries(foods).map(([sym, f]) => ({ sym, ...f })).sort((a, b) => a.wei - b.wei);

// ---- re-implement the keeper's group-map build (copied decision logic over travel.js) ----
function buildPeasantGroup(worldState, assignments, nowMs) {
  const peasantGroup = {}; const loadoutLedger = {};
  for (const [gid, g] of Object.entries(worldState.groups)) {
    const w = T.workHexOf(g, nowMs);
    if (!g.home) loadoutLedger[gid] = Object.fromEntries(Object.entries(g.loadout || {}).map(([s, n]) => [s, Number(n) || 0]));
    for (const id of (g.members || [])) {
      peasantGroup[String(id)] = {
        groupId: gid, name: g.name, home: !!g.home,
        isMoving: w.isMoving, standingHex: w.standingHex,
        job: g.home ? ((assignments.peasants || {})[String(id)] || {}).job : ((g.assignments || {})[String(id)] || 'idle'),
        stock: g.home ? 'granary' : 'loadout',
        levers: g.levers || null,
      };
    }
  }
  return { peasantGroup, loadoutLedger };
}

// ---- re-implement the keeper's WORK gather routing (per peasant) ----
function workTick(peasantIds, peasantGroup, streamWeiById) {
  const earnedByGroup = {}; const produced = {}; // produced[id] = {sym:units} (0 if gated)
  for (const id of peasantIds) {
    const grp = peasantGroup[String(id)];
    const job = grp ? grp.job || 'idle' : 'idle';
    const movingGated = !!(grp && grp.isMoving);
    const jobDef = jobs[job] || { yields: [] };
    const assignedToWork = job !== 'idle' && jobDef.yields.length > 0 && !movingGated;
    produced[id] = {};
    if (!assignedToWork) continue;
    const stream = streamWeiById[id] || 0n;
    const yields = jobDef.yields.filter((s) => foods[s]);
    const per = stream / BigInt(yields.length || 1);
    for (const sym of yields) {
      const units = per / BigInt(foods[sym].wei);
      if (units > 0n) {
        produced[id][sym] = units;
        const gid = grp ? grp.groupId : 'home';
        earnedByGroup[gid] = earnedByGroup[gid] || {};
        earnedByGroup[gid][sym] = (earnedByGroup[gid][sym] || 0n) + units;
      }
    }
  }
  return { earnedByGroup, produced };
}

// ---- re-implement the keeper's FEED routing (per peasant) ----
function feedTick(peasantIds, peasantGroup, loadoutLedger, floatBal) {
  const fed = {}; const hunger = [];
  for (const id of peasantIds) {
    const grp = peasantGroup[String(id)];
    const lv = (grp && grp.levers) || { mealsPerDay: 1, pullFrom: 'bottom', autoEat: true };
    if (lv.autoEat === false) { fed[id] = 0; hunger.push(id); continue; }
    const order = lv.pullFrom === 'top' ? [...foodsByQuality].reverse() : foodsByQuality;
    const onLoadout = !!(grp && grp.stock === 'loadout');
    const ledger = onLoadout ? (loadoutLedger[grp.groupId] || {}) : null;
    let landed = 0;
    for (let m = 0; m < Math.max(1, lv.mealsPerDay); m++) {
      let chosen = null;
      for (const f of order) {
        if ((floatBal[f.sym] || 0) <= 0) continue;
        if (onLoadout && !(Number(ledger[f.sym] || 0) > 0)) continue;
        chosen = f; break;
      }
      if (!chosen) break;
      floatBal[chosen.sym] -= 1;
      if (onLoadout) ledger[chosen.sym] = Number(ledger[chosen.sym] || 0) - 1;
      landed++;
    }
    fed[id] = landed;
    if (landed === 0) hunger.push(id);
  }
  return { fed, hunger };
}

const now = Date.now();
console.log('\n── WORLD: home@origin + a MOVING expedition + a STOPPED expedition ──');
const worldState = {
  granary: {},
  groups: {
    home: { name: 'Home', home: true, members: [1, 2], atHex: { q: 0, r: 0 }, inTransit: null, loadout: {}, levers: { mealsPerDay: 1, pullFrom: 'bottom', autoEat: true } },
    scouts: { name: 'Scouts', home: false, members: [3, 4], atHex: null, inTransit: { from: { q: 0, r: 0 }, to: { q: 3, r: 0 }, path: T.linePath(0, 0, 3, 0), departedAtMs: now - 10 * 60000 }, loadout: { MEAT: 5 }, levers: { mealsPerDay: 1, pullFrom: 'bottom', autoEat: true }, assignments: { 3: 'gather', 4: 'gather' } },
    farmers: { name: 'Farmers', home: false, members: [5], atHex: { q: 1, r: 0 }, inTransit: null, loadout: { MEAT: 2 }, levers: { mealsPerDay: 1, pullFrom: 'bottom', autoEat: true }, assignments: { 5: 'gather' } },
  },
};
const assignments = { peasants: { 1: { job: 'gather' }, 2: { job: 'hunt' } } };
const { peasantGroup, loadoutLedger } = buildPeasantGroup(worldState, assignments, now);

ok('home members routed to granary stock', peasantGroup['1'].stock === 'granary' && peasantGroup['2'].stock === 'granary');
ok('home job comes from assignments.json', peasantGroup['1'].job === 'gather' && peasantGroup['2'].job === 'hunt');
ok('moving scouts are isMoving (work-gated)', peasantGroup['3'].isMoving === true && peasantGroup['4'].isMoving === true);
ok('stopped farmers not moving, standing (1,0)', peasantGroup['5'].isMoving === false && peasantGroup['5'].standingHex.q === 1);
ok('expedition job comes from group.assignments', peasantGroup['5'].job === 'gather' && peasantGroup['3'].job === 'gather');

console.log('\n── WORK: moving produces nothing; stopped routes to the group stock ──');
const streams = { 1: 10n, 2: 10n, 3: 10n, 4: 10n, 5: 10n }; // wei/day each
const { earnedByGroup, produced } = workTick([1, 2, 3, 4, 5], peasantGroup, streams);
ok('MOVING scouts produced nothing (#3,#4 empty)', Object.keys(produced[3]).length === 0 && Object.keys(produced[4]).length === 0);
ok('scouts contributed ZERO to any stock', !earnedByGroup.scouts);
ok('home gather (#1) produced to the HOME group', !!earnedByGroup.home && (earnedByGroup.home.STICK > 0n || earnedByGroup.home.LOG > 0n), earnedByGroup.home);
ok('stopped farmers (#5) produced to the FARMERS group', !!earnedByGroup.farmers && (earnedByGroup.farmers.STICK > 0n || earnedByGroup.farmers.LOG > 0n), earnedByGroup.farmers);
ok('home hunt (#2) earned MEAT to home', earnedByGroup.home.MEAT > 0n, earnedByGroup.home.MEAT && earnedByGroup.home.MEAT.toString());

// route earned → stocks (the keeper's persistence step)
for (const [gid, syms] of Object.entries(earnedByGroup)) {
  const g = worldState.groups[gid];
  const dest = (g && !g.home) ? (g.loadout = g.loadout || {}) : (worldState.granary = worldState.granary || {});
  for (const [sym, u] of Object.entries(syms)) dest[sym] = Number(dest[sym] || 0) + Number(u);
}
ok('home earns landed in the GRANARY', Number(worldState.granary.STICK || 0) + Number(worldState.granary.MEAT || 0) > 0, worldState.granary);
ok('farmers earns landed in the FARMERS loadout', Number(worldState.groups.farmers.loadout.STICK || 0) + Number(worldState.groups.farmers.loadout.LOG || 0) > 0, worldState.groups.farmers.loadout);
ok('scouts loadout UNCHANGED (still 5 MEAT — they produced nothing while moving)', worldState.groups.scouts.loadout.MEAT === 5);

console.log('\n── FEED: home from granary; expedition from its loadout; empty loadout = hunger ──');
// a plentiful float (physical food); expeditions still gated by their loadout earmark.
const floatBal = { MEAT: 1000, STICK: 1000, LOG: 1000 };
// farmers loadout has MEAT:2 (+ any gathered) → feeds; make a BROKE expedition to prove hunger.
worldState.groups.wanderers = { name: 'Wanderers', home: false, members: [6], atHex: { q: 2, r: 0 }, inTransit: null, loadout: {}, levers: { mealsPerDay: 1, pullFrom: 'bottom', autoEat: true }, assignments: { 6: 'gather' } };
const bg2 = buildPeasantGroup(worldState, assignments, now);
const { fed, hunger } = feedTick([1, 2, 5, 6], bg2.peasantGroup, bg2.loadoutLedger, floatBal);
ok('home member #1 fed from granary (float plentiful)', fed[1] === 1);
ok('farmers member #5 fed from its loadout', fed[5] === 1);
ok('farmers loadout decremented by the meal', bg2.loadoutLedger.farmers.MEAT === (Number(worldState.groups.farmers.loadout.MEAT || 0) - 1), bg2.loadoutLedger.farmers);
ok('EMPTY-loadout wanderer #6 goes HUNGRY despite full float', fed[6] === 0 && hunger.includes(6));

console.log('\n── FEED levers per-group: a top-pull / 2-meal expedition behaves independently ──');
worldState.groups.gluttons = { name: 'Gluttons', home: false, members: [7], atHex: { q: 1, r: 0 }, inTransit: null, loadout: { MEAT: 10, LOG: 10 }, levers: { mealsPerDay: 2, pullFrom: 'top', autoEat: true }, assignments: { 7: 'gather' } };
const bg3 = buildPeasantGroup(worldState, assignments, now);
const f3 = feedTick([7], bg3.peasantGroup, bg3.loadoutLedger, { MEAT: 1000, LOG: 1000, STICK: 1000 });
ok('2-meal expedition eats 2', f3.fed[7] === 2, f3.fed[7]);
ok('top-pull ate the BEST food first (LOG before MEAT)', bg3.loadoutLedger.gluttons.LOG < 10, bg3.loadoutLedger.gluttons);

console.log(`\n════════════  ${pass} PASS / ${fail} FAIL  ════════════\n`);
process.exit(fail ? 1 : 0);
