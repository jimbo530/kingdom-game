'use strict';
// ============================================================================================
//  travel.js — THE NOMAD / TRAVEL ENGINE for the KINGDOM BUILDER (groups move; stop to work).
//
//  Pure, deterministic, node-testable. No I/O, no clocks baked in (every time-dependent function
//  takes `nowMs` explicitly) — so the server can compute a group's LIVE position on every request
//  (real-time, not tick-gated: the player watches the dots move).
//
//  KEY CANON LAWS ENCODED HERE:
//   • TRAVEL ≈ 30 MIN PER HEX (founder "they may travel days"). Position computed CONTINUOUSLY from
//     departedAtMs — the server reads current hex + ETA per request (not tick-gated).
//   • STOP TO WORK — a moving group produces nothing; jobs read the hex you STAND on (§4 "they need to
//     stop to work the area"). Enforced in the keeper; the math here exposes isMoving / currentHex.
//   • CLAIM-BY-PRESENCE — a PARKED group claims its hex (kind='presence'); a PASSING group claims
//     nothing; BUILDINGS OUTRANK wagons (a hex already held by a settlement/building is not overridden
//     by presence — presenceClaimOutcome() decides). Released on departure.
//   • CARAVAN STOPPING RULE (§4, founder 11-21) — a group may only STOP where the hex has OPEN slots
//     >= its FOOTPRINT (camp deploys into real building-hexes). MIN-20 open everywhere makes this
//     trivially true now, but it is ENFORCED anyway (the routing dimension is real).
//   • LOADOUT = a SECOND STOCK with the same feeding levers (§3 "if a hero or caravan leaves the clan's
//     resource network they choose a loadout"). Home eats from the GRANARY; an expedition eats from its
//     LOADOUT; empty loadout => those members unfed => hunger carry-over (same as the home granary runs dry).
//   • MATERIALIZATION ON FIRST TOUCH — arrival into an un-materialized hex returns a first-touch state row
//     (the server writes it to world-state.json). Origin + its 6 neighbors pre-exist (world-state init).
//   • CLEAR GROUND SLEEPS 2 — the baseline shelter (world.js CLEAR_GROUND_SLEEPS); a group's footprint
//     uses the same bedding math (members bedded 2/clear-hex until tents are built).
//
//  USAGE (node + browser): module.exports (CJS) AND a global (window.Travel) for the browser pages.
// ============================================================================================

// ---- time constants (canon: ~30 min per hex) ----
const MINUTES_PER_HEX = 30;
const MS_PER_HEX = MINUTES_PER_HEX * 60 * 1000;      // 1,800,000 ms to cross one hex edge

// ---- footprint / bedding (canon: clear ground sleeps 2; camp deploys into real slots) ----
// ⭐ INVENTED-FOR-CANON (flagged): the exact camp FOOTPRINT formula is not numerically pinned in the
//    canon. The canon fixes the INPUTS (campfire + tents deploy into real slots; clear ground sleeps 2;
//    a crude tent sleeps 3; footprint <= open slots to stop). I use the simplest honest model:
//      footprint = 1 (the campfire's own slot) + ceil(members / BEDS_PER_CLEAR_HEX)
//    i.e. one slot for the fire plus one clear building-hex per 2 sleepers (the clear-ground baseline —
//    tents only RAISE beds/slot, so clear-ground bedding is the worst case = the safe footprint floor).
//    A lone scout = 1 fire-slot + 1 bed-slot = 2; ten members = 1 + 5 = 6. Always well under MIN-20.
//    Tent-quality bedding (3..7/tent) is a later refinement; this floor never under-reserves. See canon §3.
const BEDS_PER_CLEAR_HEX = 2;   // mirrors world.js CLEAR_GROUND_SLEEPS (the shelter baseline)
const CAMPFIRE_SLOTS = 1;       // the fire takes one building-hex (a mobile building, canon mobile list)

// ---- axial hex helpers (match world.js geometry exactly: pointy-top, axial q,r) ----
function cube(q, r) { return { x: q, z: r, y: -q - r }; }
function hexDistance(aq, ar, bq, br) {
  const as = -aq - ar, bs = -bq - br;
  return (Math.abs(aq - bq) + Math.abs(ar - br) + Math.abs(as - bs)) / 2;
}
function cubeRound(x, y, z) {
  let rx = Math.round(x), ry = Math.round(y), rz = Math.round(z);
  const dx = Math.abs(rx - x), dy = Math.abs(ry - y), dz = Math.abs(rz - z);
  if (dx > dy && dx > dz) rx = -ry - rz;
  else if (dy > dz) ry = -rx - rz;
  else rz = -rx - ry;
  return { q: rx, r: rz };
}
function lerp(a, b, t) { return a + (b - a) * t; }
function cubeLerp(a, b, t) { return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t) }; }

// ============================================================================================
//  PATH — the straight-line axial hex path from (fromQ,fromR) to (toQ,toR), inclusive of both ends.
//  (Fancy pathfinding = later; canon: "axial line; pathfinding fancy = later".) N hexes = distance+1.
//  Legs = distance (= the number of 30-min edges). A zero-distance path = [start] (already there).
// ============================================================================================
function linePath(fromQ, fromR, toQ, toR) {
  const dist = hexDistance(fromQ, fromR, toQ, toR);
  const a = cube(fromQ, fromR), b = cube(toQ, toR);
  if (dist === 0) return [{ q: fromQ, r: fromR }];
  const out = [];
  for (let i = 0; i <= dist; i++) {
    const t = i / dist;
    const c = cubeLerp(a, b, t);
    const { q, r } = cubeRound(c.x, c.y, c.z);
    out.push({ q, r });
  }
  // dedupe any accidental repeats from rounding on near-tangent lines (keeps legs == distance honest)
  const seen = new Set(); const clean = [];
  for (const h of out) { const k = h.q + ',' + h.r; if (!seen.has(k)) { seen.add(k); clean.push(h); } }
  return clean;
}

// path length in LEGS (edges) and hex count. legs = hops to cross; hexCount = tiles touched incl. ends.
function pathLegs(path) { return Math.max(0, path.length - 1); }

// total travel time (ms) for a path at 30 min/hex.
function travelDurationMs(path) { return pathLegs(path) * MS_PER_HEX; }

// ETA (absolute ms) given a departure time.
function etaMs(departedAtMs, path) { return departedAtMs + travelDurationMs(path); }

// ============================================================================================
//  POSITION-AT-TIME — the heart of the live dots. Given a transit (path + departedAtMs) and nowMs,
//  returns where the group IS right now:
//    { arrived, currentHex{q,r}, nextHex|null, legIndex, legFraction, etaMs, remainingMs }
//  arrived=true once nowMs >= eta (clamped to the destination). legFraction ∈ [0,1) is progress across
//  the current edge (for interpolating the dot's pixel position between two hex centres).
// ============================================================================================
function positionAtTime(transit, nowMs) {
  const path = transit.path || [];
  const departedAtMs = Number(transit.departedAtMs);
  const legs = pathLegs(path);
  const eta = etaMs(departedAtMs, path);
  if (legs === 0) {
    const h = path[0] || { q: 0, r: 0 };
    return { arrived: true, currentHex: h, nextHex: null, legIndex: 0, legFraction: 0, etaMs: eta, remainingMs: 0 };
  }
  const elapsed = Math.max(0, nowMs - departedAtMs);
  if (nowMs >= eta) {
    const dest = path[path.length - 1];
    return { arrived: true, currentHex: dest, nextHex: null, legIndex: legs - 1, legFraction: 1, etaMs: eta, remainingMs: 0 };
  }
  const progressHexes = elapsed / MS_PER_HEX;     // how many edges crossed (float)
  const legIndex = Math.floor(progressHexes);     // 0-based edge we're on
  const legFraction = progressHexes - legIndex;   // [0,1) across that edge
  const currentHex = path[legIndex];              // the hex we've most recently departed/are leaving
  const nextHex = path[legIndex + 1] || null;
  return { arrived: false, currentHex, nextHex, legIndex, legFraction, etaMs: eta, remainingMs: eta - nowMs };
}

// the hex a group "stands on" RIGHT NOW for WORK purposes: a moving group occupies NO workable hex
// (must stop to work — canon). At rest (atHex set / arrived) it stands on that hex.
//   group: { atHex:{q,r}|null, inTransit:{path,departedAtMs}|null }
// returns { standingHex:{q,r}|null, isMoving:bool, pos|null }  (standingHex=null while moving).
function workHexOf(group, nowMs) {
  if (group.atHex && !group.inTransit) return { standingHex: group.atHex, isMoving: false, pos: null };
  if (group.inTransit) {
    const pos = positionAtTime(group.inTransit, nowMs);
    if (pos.arrived) return { standingHex: pos.currentHex, isMoving: false, pos };     // arrival: now at rest
    return { standingHex: null, isMoving: true, pos };                                 // moving: works nothing
  }
  return { standingHex: group.atHex || null, isMoving: false, pos: null };
}

// ============================================================================================
//  FOOTPRINT + STOPPING RULE — a group may STOP where OPEN slots >= its footprint (canon §4).
// ============================================================================================
function footprintOf(memberCount) {
  const beds = Math.ceil(Math.max(0, memberCount) / BEDS_PER_CLEAR_HEX);
  return CAMPFIRE_SLOTS + beds;
}
// can this group stop on a hex with `openSlots` clear building-hexes? (MIN-20 makes this ~always true,
// enforced anyway.) Returns { ok, footprint, openSlots, reason }.
function canStop(memberCount, openSlots) {
  const footprint = footprintOf(memberCount);
  const ok = openSlots >= footprint;
  return { ok, footprint, openSlots, reason: ok ? '' : `needs ${footprint} open slots, hex has ${openSlots}` };
}

// ============================================================================================
//  CLAIM-BY-PRESENCE — a PARKED group claims its hex; a PASSING group claims nothing; BUILDINGS OUTRANK.
//   existingClaim: null | { clan, kind }   (kind: 'settlement'|'building'|'presence'|...)
//   arriver:       { clan }
//  Returns { claim, released, note }:
//   • if the hex has a BUILDING/SETTLEMENT claim by ANOTHER clan → presence does NOT override (claim kept).
//   • else → the arriver takes a 'presence' claim (own-clan buildings are kept, not downgraded).
//  Buildings are permanent; presence is transient (released on departure — see releasePresence()).
// ============================================================================================
const BUILDING_KINDS = new Set(['settlement', 'building', 'town', 'camp']); // outrank presence (permanent)
function presenceClaimOutcome(existingClaim, arriver) {
  if (existingClaim && BUILDING_KINDS.has(existingClaim.kind)) {
    if (existingClaim.clan === arriver.clan) {
      // own building here — keep the stronger building claim, note presence resident
      return { claim: existingClaim, released: false, note: 'own building present — claim unchanged (resident by presence)' };
    }
    // another clan's building outranks a passing/parking wagon — no presence claim taken
    return { claim: existingClaim, released: false, note: "another clan's building outranks presence — no claim taken" };
  }
  // unclaimed, or only a presence claim here → the parked group takes presence
  return { claim: { clan: arriver.clan, kind: 'presence' }, released: false, note: 'presence claim recorded (parked group holds its hex)' };
}
// on DEPARTURE: release a presence claim (buildings are never released this way).
function releasePresence(existingClaim, departingClan) {
  if (existingClaim && existingClaim.kind === 'presence' && existingClaim.clan === departingClan) {
    return { claim: null, released: true, note: 'presence released on departure' };
  }
  return { claim: existingClaim, released: false, note: 'no presence to release (building or other clan)' };
}

// ============================================================================================
//  LOADOUT MATH — the expedition's SECOND STOCK. Allocation is a LEDGER-SIDE transfer from the clan
//  granary into the group's loadout; return/arrival-at-origin re-merges. Items are whole-unit counts
//  keyed by food symbol (same symbols as kingdom.config foods). Negative/over-draw is rejected.
// ============================================================================================
// transfer `items` {sym:count} from a granary stock into a loadout stock. Returns the NEW stocks
// (pure — inputs not mutated) or { error } if the granary can't cover a line.
function allocateLoadout(granary, loadout, items) {
  const g = { ...granary }, l = { ...loadout };
  for (const [sym, n] of Object.entries(items)) {
    const want = Number(n);
    if (!(want > 0)) continue;
    const have = Number(g[sym] || 0);
    if (want > have) return { error: `granary has ${have} ${sym}, cannot allocate ${want}` };
    g[sym] = have - want;
    l[sym] = Number(l[sym] || 0) + want;
  }
  return { granary: g, loadout: l };
}
// re-merge a loadout back into the granary (return / arrival-at-origin). Pure.
function mergeLoadout(granary, loadout) {
  const g = { ...granary };
  for (const [sym, n] of Object.entries(loadout || {})) g[sym] = Number(g[sym] || 0) + Number(n || 0);
  return { granary: g, loadout: {} };
}

// EAT FROM A STOCK — the per-group feed step (same levers as home). Given a stock {sym:count}, a
// pull order (array of food syms, bottom→top or top→bottom already resolved), a per-member meal target,
// and a member count, returns { stock (after), meals: {memberIndex:n}, unfed: [idx...], consumed:{sym:n} }.
// A member gets up to `mealsPerMember` meals IF the stock has units; when the stock runs dry the REMAINING
// members this round go UNFED (hunger carry-over — identical to the home granary running out). 1 unit = 1 meal.
function eatFromStock(stock, feedOrder, mealsPerMember, memberCount) {
  const s = { ...stock };
  const meals = {}; const unfed = []; const consumed = {};
  const target = Math.max(0, Math.floor(mealsPerMember));
  for (let i = 0; i < memberCount; i++) {
    let landed = 0;
    for (let m = 0; m < target; m++) {
      // find a food with stock per the pull order
      let picked = null;
      for (const sym of feedOrder) { if (Number(s[sym] || 0) > 0) { picked = sym; break; } }
      if (!picked) break;               // stock dry — stop feeding this member
      s[picked] = Number(s[picked]) - 1;
      consumed[picked] = (consumed[picked] || 0) + 1;
      landed++;
    }
    meals[i] = landed;
    if (landed === 0) unfed.push(i);    // zero meals this tick → inactive next tick (hunger carry)
  }
  return { stock: s, meals, unfed, consumed };
}

// ============================================================================================
//  SET-DESTINATION — the validated transition a server applies when the founder commits a travel.
//  Given a group's current standing hex, a destination, and the destination's open-slot count, returns
//  either { error } (blocked by the stopping rule / already moving) or a ready inTransit block to persist.
//  nowMs is the departure stamp. A zero-distance move (already there) is a no-op success (stays atHex).
// ============================================================================================
function planTravel(group, destQ, destR, destOpenSlots, nowMs) {
  const standing = group.atHex;
  if (!standing) return { error: 'group is already in transit — cannot re-route mid-move (stop first)' };
  if (group.inTransit) return { error: 'group is already in transit' };
  const memberCount = (group.members || []).length;
  const stop = canStop(memberCount, destOpenSlots);
  if (!stop.ok) return { error: 'destination cannot host the camp: ' + stop.reason, stop };
  const path = linePath(standing.q, standing.r, destQ, destR);
  if (pathLegs(path) === 0) return { noop: true, note: 'already at the destination', atHex: standing };
  const inTransit = { from: { q: standing.q, r: standing.r }, to: { q: destQ, r: destR }, path, departedAtMs: Number(nowMs) };
  return {
    inTransit,
    legs: pathLegs(path),
    durationMs: travelDurationMs(path),
    etaMs: etaMs(nowMs, path),
    footprint: stop.footprint,
  };
}

// a convenience readout for the UI's travel-confirm dialog: distance, hours, and the FOOD NEEDED estimate
// for the journey vs what the loadout carries. foodNeeded = legs(days aren't ticks, but the UI shows the
// provisioning estimate) — here expressed as (meals the trip will demand) = legs * members * mealsPerDay-ish.
// This is a DISPLAY estimate only; the keeper does the real per-tick feed. durationHours = legs * 0.5.
function travelEstimate(group, destQ, destR, mealsPerDay) {
  const standing = group.atHex || (group.inTransit ? group.inTransit.to : { q: 0, r: 0 });
  const path = linePath(standing.q, standing.r, destQ, destR);
  const legs = pathLegs(path);
  const members = (group.members || []).length;
  const hours = legs * (MINUTES_PER_HEX / 60);
  const days = hours / 24;
  // provisioning estimate: a day's meals per member across the journey's days (canon: travel burns food).
  const foodNeeded = Math.ceil(Math.max(1, days)) * members * Math.max(1, Number(mealsPerDay || 1));
  const loadoutUnits = Object.values(group.loadout || {}).reduce((a, n) => a + Number(n || 0), 0);
  return { legs, hexCount: path.length, hours, days, foodNeeded, loadoutUnits, provisioned: loadoutUnits >= foodNeeded, path };
}

// ============================================================================================
//  EXPLORED SET — fog lifts permanently for visited hexes + their viewshed (persist per clan so the map
//  remembers the founder's walks, canon §5). mergeExplored returns a NEW set (array) with the hex + a
//  viewshed radius of neighbors added (display fog-lift; terrain is still free seed-math).
// ============================================================================================
function viewshedKeys(q, r, radius) {
  const out = [];
  for (let dq = -radius; dq <= radius; dq++)
    for (let dr = -radius; dr <= radius; dr++)
      if (hexDistance(q, r, q + dq, r + dr) <= radius) out.push((q + dq) + ',' + (r + dr));
  return out;
}
// add a visited hex (and its viewshed) to an explored key-list; returns the de-duped NEW list + how many added.
function mergeExplored(exploredList, q, r, radius) {
  const set = new Set(exploredList || []);
  let added = 0;
  for (const k of viewshedKeys(q, r, radius)) { if (!set.has(k)) { set.add(k); added++; } }
  return { explored: [...set], added };
}

// ============================================================================================
//  PUBLIC API
// ============================================================================================
const API = {
  MINUTES_PER_HEX, MS_PER_HEX, BEDS_PER_CLEAR_HEX, CAMPFIRE_SLOTS, BUILDING_KINDS,
  hexDistance, linePath, pathLegs, travelDurationMs, etaMs,
  positionAtTime, workHexOf,
  footprintOf, canStop,
  presenceClaimOutcome, releasePresence,
  allocateLoadout, mergeLoadout, eatFromStock,
  planTravel, travelEstimate,
  viewshedKeys, mergeExplored,
};

if (typeof module !== 'undefined' && module.exports) module.exports = API;
if (typeof window !== 'undefined') window.Travel = API;
