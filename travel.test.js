'use strict';
// ============================================================================================
//  travel.test.js — node tests for the NOMAD / TRAVEL ENGINE (travel.js). Run: node travel.test.js
//
//  PROVES (per the task's PROVE list):
//   1. PATH — straight-line axial path length / legs / hex count (incl. zero-distance no-op).
//   2. POSITION-AT-TIME — continuous interpolation at 30 min/hex (start, mid-leg, boundary, arrival).
//   3. ETA — departedAtMs + legs*30min; remainingMs decays; arrived flips at eta.
//   4. ARRIVAL MATERIALIZATION — workHexOf flips a moving group to at-rest on the destination at ETA.
//   5. PRESENCE CLAIM / RELEASE — parked claims; passing doesn't; buildings outrank; release on departure.
//   6. LOADOUT MATH — allocate (granary→loadout), over-draw rejected, merge back; eat-from-loadout +
//      empty-loadout hunger (unfed carry).
//   7. STOPPING RULE — footprint vs open slots; MIN-20 always passes; a crowded hex blocks.
//   8. PER-GROUP WORK on a STOPPED hex — workHexOf standing; MOVING produces nothing (standingHex null).
//   9. EXPLORED SET — fog-lift merge (hex + viewshed), de-duped.
//  + serve/page sanity is in a sibling check (travel.serve.test.js) that boots the server.
// ============================================================================================
const T = require('./travel.js');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra !== undefined ? '  → ' + extra : '')); }
}
const HEX = T.MS_PER_HEX; // 30 min in ms

console.log('\n── 1. PATH (straight-line axial) ──');
{
  // origin to a hex 4 away along a straight axial line
  const p = T.linePath(0, 0, 4, 0);
  ok('path (0,0)->(4,0) touches 5 hexes (dist+1)', p.length === 5, p.length);
  ok('path legs = distance (4)', T.pathLegs(p) === 4, T.pathLegs(p));
  ok('path starts at origin', p[0].q === 0 && p[0].r === 0);
  ok('path ends at destination', p[4].q === 4 && p[4].r === 0);
  ok('every step is adjacent (dist 1)', p.every((h, i) => i === 0 || T.hexDistance(p[i - 1].q, p[i - 1].r, h.q, h.r) === 1));

  // a diagonal-ish path
  const d = T.linePath(0, 0, 3, -2);
  ok('diagonal path legs = axial distance', T.pathLegs(d) === T.hexDistance(0, 0, 3, -2), T.pathLegs(d) + ' vs ' + T.hexDistance(0, 0, 3, -2));
  ok('diagonal path has no duplicate hexes', new Set(d.map((h) => h.q + ',' + h.r)).size === d.length);

  // zero-distance = [start], 0 legs (already there)
  const z = T.linePath(5, 5, 5, 5);
  ok('zero-distance path = [start]', z.length === 1 && T.pathLegs(z) === 0);

  // duration + eta
  ok('travelDurationMs = legs * 30min', T.travelDurationMs(p) === 4 * HEX, T.travelDurationMs(p));
  ok('etaMs = departed + duration', T.etaMs(1000, p) === 1000 + 4 * HEX);
}

console.log('\n── 2. POSITION-AT-TIME (continuous, 30 min/hex) ──');
{
  const path = T.linePath(0, 0, 4, 0); // 4 legs, 5 hexes
  const dep = 1_000_000;
  const transit = { path, departedAtMs: dep };

  // t=0 → on hex 0, fraction 0
  const p0 = T.positionAtTime(transit, dep);
  ok('t=0 at start hex (0,0)', p0.currentHex.q === 0 && p0.currentHex.r === 0 && !p0.arrived);
  ok('t=0 legFraction 0', p0.legFraction === 0);
  ok('t=0 remainingMs = full duration', p0.remainingMs === 4 * HEX, p0.remainingMs);

  // half a leg in → still hex 0, fraction 0.5, nextHex hex 1
  const pHalf = T.positionAtTime(transit, dep + HEX / 2);
  ok('mid-leg currentHex still (0,0)', pHalf.currentHex.q === 0, pHalf.currentHex.q);
  ok('mid-leg legFraction ~0.5', Math.abs(pHalf.legFraction - 0.5) < 1e-9, pHalf.legFraction);
  ok('mid-leg nextHex is (1,0)', pHalf.nextHex && pHalf.nextHex.q === 1);

  // exactly 1 leg → on hex 1, fraction 0
  const p1 = T.positionAtTime(transit, dep + HEX);
  ok('1 leg → currentHex (1,0)', p1.currentHex.q === 1 && p1.legFraction === 0, JSON.stringify(p1.currentHex));

  // 2.5 legs → hex 2, fraction .5
  const p25 = T.positionAtTime(transit, dep + 2.5 * HEX);
  ok('2.5 legs → currentHex (2,0) frac .5', p25.currentHex.q === 2 && Math.abs(p25.legFraction - 0.5) < 1e-9, p25.currentHex.q + ' ' + p25.legFraction);

  // at ETA → arrived, clamped to destination
  const pEnd = T.positionAtTime(transit, dep + 4 * HEX);
  ok('at ETA → arrived', pEnd.arrived === true);
  ok('at ETA → currentHex = destination (4,0)', pEnd.currentHex.q === 4 && pEnd.currentHex.r === 0);
  ok('at ETA → remainingMs 0', pEnd.remainingMs === 0);

  // past ETA → still clamped arrived
  const pPast = T.positionAtTime(transit, dep + 10 * HEX);
  ok('past ETA → still arrived at destination', pPast.arrived && pPast.currentHex.q === 4);

  // remaining decays monotonically
  const r1 = T.positionAtTime(transit, dep + HEX).remainingMs;
  const r2 = T.positionAtTime(transit, dep + 2 * HEX).remainingMs;
  ok('remainingMs decays', r1 > r2 && r2 === 2 * HEX, r1 + ' > ' + r2);
}

console.log('\n── 3/4. ARRIVAL MATERIALIZATION via workHexOf ──');
{
  const path = T.linePath(0, 0, 2, 1); // 3 legs
  const dep = 5_000_000;
  const moving = { atHex: null, inTransit: { path, departedAtMs: dep } };

  // mid-move → standingHex null (works nothing — must stop to work)
  const mid = T.workHexOf(moving, dep + 1.5 * HEX);
  ok('moving group: isMoving true', mid.isMoving === true);
  ok('moving group: standingHex null (produces nothing)', mid.standingHex === null);

  // at ETA → flips to at-rest on destination (arrival materializes the hex server-side)
  const arr = T.workHexOf(moving, dep + 3 * HEX);
  ok('at ETA: isMoving false (arrived)', arr.isMoving === false);
  ok('at ETA: standingHex = destination (2,1)', arr.standingHex && arr.standingHex.q === 2 && arr.standingHex.r === 1, JSON.stringify(arr.standingHex));

  // a settled group (atHex, no transit) stands on its hex
  const home = T.workHexOf({ atHex: { q: 0, r: 0 }, inTransit: null }, dep);
  ok('settled group stands on atHex', !home.isMoving && home.standingHex.q === 0 && home.standingHex.r === 0);
}

console.log('\n── 5. PRESENCE CLAIM / RELEASE (buildings outrank) ──');
{
  // unclaimed hex → arriver takes presence
  const u = T.presenceClaimOutcome(null, { clan: 'starter' });
  ok('unclaimed → presence claim recorded', u.claim.kind === 'presence' && u.claim.clan === 'starter');

  // another clan's settlement → presence does NOT override
  const b = T.presenceClaimOutcome({ clan: 'rival', kind: 'settlement' }, { clan: 'starter' });
  ok("other clan's building outranks presence", b.claim.clan === 'rival' && b.claim.kind === 'settlement');

  // own building here → keep the building claim (resident by presence)
  const own = T.presenceClaimOutcome({ clan: 'starter', kind: 'settlement' }, { clan: 'starter' });
  ok('own building kept (not downgraded)', own.claim.kind === 'settlement' && own.claim.clan === 'starter');

  // existing presence by same clan → re-presence (idempotent)
  const re = T.presenceClaimOutcome({ clan: 'starter', kind: 'presence' }, { clan: 'starter' });
  ok('own presence → presence (idempotent)', re.claim.kind === 'presence');

  // RELEASE on departure: a presence claim is cleared; a building is not
  const relP = T.releasePresence({ clan: 'starter', kind: 'presence' }, 'starter');
  ok('presence released on departure', relP.claim === null && relP.released === true);
  const relB = T.releasePresence({ clan: 'starter', kind: 'settlement' }, 'starter');
  ok('building NOT released by departure', relB.claim && relB.claim.kind === 'settlement' && relB.released === false);
  // passing group claims nothing: a group that never parked never calls presenceClaimOutcome — asserted by
  // the keeper/server (only at-rest groups claim). Here we assert release is a no-op for another clan.
  const relOther = T.releasePresence({ clan: 'rival', kind: 'presence' }, 'starter');
  ok('cannot release another clan\'s presence', relOther.released === false);
}

console.log('\n── 6. LOADOUT MATH (allocate / over-draw / merge / eat / hunger) ──');
{
  const granary = { MEAT: 100, STICK: 50, LOG: 10 };
  // allocate a loadout
  const a = T.allocateLoadout(granary, {}, { MEAT: 30, STICK: 10 });
  ok('allocate moves items granary→loadout', a.loadout.MEAT === 30 && a.loadout.STICK === 10);
  ok('allocate debits the granary', a.granary.MEAT === 70 && a.granary.STICK === 40);
  ok('allocate leaves untouched items', a.granary.LOG === 10);
  ok('allocate does not mutate inputs', granary.MEAT === 100);

  // over-draw rejected
  const over = T.allocateLoadout(granary, {}, { MEAT: 999 });
  ok('over-draw rejected with error', !!over.error, over.error);

  // merge back (return / arrival at origin)
  const m = T.mergeLoadout(a.granary, a.loadout);
  ok('merge returns loadout to granary', m.granary.MEAT === 100 && m.granary.STICK === 50);
  ok('merge empties the loadout', Object.keys(m.loadout).length === 0);

  // eat from loadout: 3 members, 2 meals each, loadout has only 5 MEAT → 5 meals land, then dry
  const feedOrder = ['MEAT', 'STICK']; // bottom-first order already resolved
  const e = T.eatFromStock({ MEAT: 5 }, feedOrder, 2, 3);
  const totalMeals = Object.values(e.meals).reduce((x, n) => x + n, 0);
  ok('eat lands exactly the stock (5 meals from 5 MEAT)', totalMeals === 5, totalMeals);
  ok('eat consumes the MEAT', e.consumed.MEAT === 5 && (e.stock.MEAT || 0) === 0);
  // member 0 gets 2, member 1 gets 2, member 2 gets 1 → nobody fully unfed here
  ok('members fed in order until dry', e.meals[0] === 2 && e.meals[1] === 2 && e.meals[2] === 1, JSON.stringify(e.meals));
  ok('no member fully unfed (all got >=1)', e.unfed.length === 0);

  // EMPTY LOADOUT → hunger: 2 members, empty stock → both unfed (hunger carry)
  const h = T.eatFromStock({}, feedOrder, 1, 2);
  ok('empty loadout → all members unfed (hunger)', h.unfed.length === 2 && h.meals[0] === 0 && h.meals[1] === 0);
  ok('empty loadout consumes nothing', Object.keys(h.consumed).length === 0);

  // partial: 4 members, 1 meal each, 2 units → first 2 fed, last 2 unfed
  const pr = T.eatFromStock({ MEAT: 2 }, feedOrder, 1, 4);
  ok('partial stock → first-come fed, rest hunger', pr.meals[0] === 1 && pr.meals[1] === 1 && pr.unfed.length === 2 && pr.unfed[0] === 2);
}

console.log('\n── 7. STOPPING RULE (footprint vs open slots; MIN-20 passes) ──');
{
  ok('footprint of 1 member = 2 (fire + 1 bed)', T.footprintOf(1) === 2, T.footprintOf(1));
  ok('footprint of 10 members = 6 (fire + 5 beds)', T.footprintOf(10) === 6, T.footprintOf(10));
  ok('footprint of 0 members = 1 (just the fire)', T.footprintOf(0) === 1);

  // MIN-20 open everywhere → a 10-member group (footprint 6) always fits
  const minOpen = T.canStop(10, 20);
  ok('MIN-20 open hosts a 10-member camp', minOpen.ok === true, JSON.stringify(minOpen));

  // a crowded hex (only 3 open) blocks a 10-member group (needs 6)
  const crowded = T.canStop(10, 3);
  ok('crowded hex (3 open) blocks 10-member camp', crowded.ok === false, crowded.reason);

  // exactly-enough boundary
  const exact = T.canStop(10, 6);
  ok('exactly footprint open → ok', exact.ok === true);
  const oneShort = T.canStop(10, 5);
  ok('one short → blocked', oneShort.ok === false);
}

console.log('\n── 8. planTravel + travelEstimate (per-group transition) ──');
{
  const group = { members: [1, 2, 3], atHex: { q: 0, r: 0 }, inTransit: null, loadout: { MEAT: 50 } };
  const dep = 9_000_000;

  // plan a travel to (3,0) with plenty of open slots
  const plan = T.planTravel(group, 3, 0, 25, dep);
  ok('planTravel returns a transit block', !!plan.inTransit && plan.legs === 3, JSON.stringify(plan.legs));
  ok('planTravel ETA = dep + 3*30min', plan.etaMs === dep + 3 * HEX);
  ok('planTravel footprint = 1 + ceil(3/2) = 3', plan.footprint === 3, plan.footprint);

  // blocked by stopping rule (destination has 0 open)
  const blocked = T.planTravel(group, 3, 0, 0, dep);
  ok('planTravel blocked when dest full', !!blocked.error, blocked.error);

  // a group already in transit cannot re-route
  const mover = { members: [1], atHex: null, inTransit: { path: T.linePath(0, 0, 2, 0), departedAtMs: dep } };
  ok('in-transit group cannot plan a new travel', !!T.planTravel(mover, 5, 5, 25, dep).error);

  // zero-distance = noop
  const noop = T.planTravel(group, 0, 0, 25, dep);
  ok('zero-distance travel is a no-op', noop.noop === true);

  // travelEstimate: distance/hours/food-needed vs loadout
  const est = T.travelEstimate(group, 3, 0, 1);
  ok('estimate legs = 3', est.legs === 3);
  ok('estimate hours = 1.5 (3 * 0.5)', est.hours === 1.5, est.hours);
  ok('estimate reports loadout units', est.loadoutUnits === 50);
  ok('estimate provisioned flag computed', typeof est.provisioned === 'boolean');
}

console.log('\n── 9. EXPLORED SET (fog-lift merge, de-duped) ──');
{
  // first visit adds the hex + a radius-1 viewshed (7 keys)
  const m1 = T.mergeExplored([], 0, 0, 1);
  ok('radius-1 viewshed adds 7 keys', m1.added === 7 && m1.explored.length === 7, m1.added);

  // re-visiting the same hex adds nothing new
  const m2 = T.mergeExplored(m1.explored, 0, 0, 1);
  ok('re-visit adds 0 (de-duped)', m2.added === 0 && m2.explored.length === 7);

  // an overlapping neighbor adds only the non-overlapping ring
  const m3 = T.mergeExplored(m1.explored, 1, 0, 1);
  ok('adjacent visit adds only new keys', m3.added > 0 && m3.added < 7, m3.added);
  ok('explored grows monotonically', m3.explored.length === 7 + m3.added);

  // viewshedKeys count for radius r = 3r^2+3r+1 (hex area)
  ok('radius-2 viewshed = 19 keys', T.viewshedKeys(0, 0, 2).length === 19, T.viewshedKeys(0, 0, 2).length);
}

console.log(`\n════════════  ${pass} PASS / ${fail} FAIL  ════════════\n`);
process.exit(fail ? 1 : 0);
