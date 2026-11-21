'use strict';
// ============================================================================================
//  construction.js — THE CITY BUILDER for the KINGDOM BUILDER (founder roadmap step ②: "get the
//  city builder built and then add in dangers"). Groups build structures on CLEAR building-hexes
//  and CLEAR wild sites for salvage. Pure, deterministic, node-testable (no I/O, no baked clocks) —
//  so the server validates/starts projects and the keeper's work phase progresses them off the SAME
//  math. Built ON TOP of travel.js/world.js (nomad build); breaks nothing (its 165 tests stay green).
//
//  Construction recipes, pacing, and material math for the Kingdom Builder.
//
//  KEY CANON LAWS ENCODED HERE:
//   • CONSTRUCTION = THE WORK LAW APPLIED TO BUILDING (§4 "work is where your flow goes"): a member
//     on a 'build' job redirects their yield-flow into PROJECT LABOR; a 'clear' job redirects it into
//     clearing a wild site. The keeper captures the flow; this file holds the pacing + material math.
//   • LABOR IN GROUP-DAYS (§3 "subsistence-crew pacing: construction labor in worker-days at flow-
//     derived rates; the GROUP-DAY anchor; fire pit ≈ 2 days for a starter tribe's spare hands"):
//     every project costs `laborDays` WORKER-DAYS. One assigned builder, working one tick (= one day),
//     contributes 1.0 worker-day of labor (flow-derived — the keeper scales by the worker's actual
//     captured flow; at MVP a working builder = 1 full worker-day/tick, documented below). N builders
//     finish an L-worker-day project in ceil(L/N) days. The fire pit's L is tuned so a 2-builder
//     starter crew finishes in ~2 days (2 builders × 2 days = 4 worker-days ≈ the 2-day fire-pit check).
//   • MATERIAL PULL-AS-YOU-GO (the pull-model, mirrors the mill's "pull-from-storage JIT, no bulk
//     lock"): materials are NOT all-locked at start, NOR all-charged at completion — they PULL from
//     the group's stock PROPORTIONALLY as labor-days accrue (the honest shape: a half-built fire pit
//     has consumed half its stone+sticks; abandon it and only half was spent). Reserved-ledger kept
//     on the project so the stock can never be double-spent. See pullForProgress().
//   • CLEAR GROUND ONLY for new builds (§4 "construction CAN use clear ground freely; the MIN-20 rule
//     governs NATURE's occupancy only") — a build goes on a CLEAR building-hex; CLEARING frees a WILD
//     building-hex. Construction is never limited by MIN-20 (that caps nature, not the player).
//   • CLEARING MINTS SALVAGE (§4, founder 11-21 "cleared out with labor time; divert yields to mint
//     what they get from clearing"): a clear project's labor → salvage items minted to the group's
//     stock (grove→logs/sticks, outcrop→stones, thicket→thatch — the SALVAGE_TABLE, site-appropriate),
//     and the wild cell becomes clear ground.
//   • MOBILE / WORK-LOCK (§3 mobile list = fire + tents + portable craft; "portable stations move OR
//     work, never both — the work-lock law"): mobile structures are flagged; a station that's mid-build
//     (or hosting a running job) is WORK-LOCKED and cannot travel — noted here, enforced by the caller.
//   • STONE IS NEVER MOBILE (§3 "material = mobility; stone buildings even small ones are non-mobile").
//   • TENTS / HOUSES RAISE BEDS (§3 tent-capacity ruling: clear ground sleeps 2; crude tent sleeps 3;
//     +1 resident every OTHER quality tier; small house sleeps 3 +1/tier, morale>tent, items>tent).
//   • STOREROOM = +ITEM-SLOT CAPACITY (§3 "storeroom/warehouse = +item-slot capacity").
//   • TRAVELING GROUP CANNOT BUILD — a group with no standing hex (in transit) has no site to build on;
//     the caller gates this (same work-gate as gathering). Arrival then build works.
//
//  USAGE (node + browser): module.exports (CJS) AND a global (window.Construction) for the pages.
// ============================================================================================

// ---- labor pacing anchor (canon: fire pit ≈ 2 days for a starter tribe's spare hands) ----
//   A project costs `laborDays` WORKER-DAYS. One assigned, able builder contributes ONE worker-day per
//   tick (one tick = one day). The keeper scales this by the builder's actual captured flow, but the
//   GAME-LAYER pacing model is clean integers: builders × days = worker-days. So:
//     fire pit (2 builders, ~2 days)  ⇒  laborDays ≈ 4   (2 builders × 2 days = 4 worker-days)
//   This is the GROUP-DAY anchor: every big recipe's laborDays is calibrated in low-level group-days.
const WORKER_DAY_PER_BUILDER_TICK = 1.0;   // one able builder, one tick = one worker-day (flow-derived; see keeper)

// ============================================================================================
//  PROJECT / RECIPE TABLE — the buildable things. Each row:
//    key:        stable id
//    name:       display
//    kind:       'structure' | 'clear'  (clear = remove a wild site for salvage)
//    size:       'camp'|'small'|'medium'|'large'|'huge' (building-size axis) — null for clear
//    materials:  { sym: wholeUnits }  — pulled from the group's stock AS labor progresses (pull-model)
//    laborDays:  worker-days to finish (the GROUP-DAY anchor)
//    mobile:     true = packs & travels (the mobile list: fire + tents + portable craft) → work-lock applies
//    stone:      true = masonry → NEVER mobile (material=mobility law) — informational (mobile already false)
//    effects:    what the finished structure does to the hex's live numbers:
//                  { beds, itemSlots, cooking, morale }  (beds raise sleeping; itemSlots raise storage cap;
//                   cooking=true flags the hex's group as cooking-enabled; morale = display-level delta)
//    emoji:      fallback glyph (art slot building-<key>.png renders over it)
//    needs:      optional gate (e.g. 'planks') — greyed in UI until the gating item exists in-game
//    proposed:   true = a PROPOSED recipe flagged for founder canon (not yet founder-ruled numbers)
//    note:       canon pointer / flag reason
//
//  ⭐ PROPOSED ROWS ARE FLAGGED (proposed:true). The canon gives these as PROPOSED STARTER RECIPES and
//     PROPOSED buildings (storeroom, foundry, houses' patterns) — the numbers are the doc's proposals,
//     not yet founder-canonized. They BUILD and TEST; the founder ratifies the numbers at review.
// ============================================================================================
const RECIPES = {
  // ── THE CAMP (mobile list: fire + tents) — the nomad's whole architecture ──
  campfire: {
    key: 'campfire', name: 'Fire pit', kind: 'structure', size: 'camp',
    materials: { STONE: 3, STICK: 5 },   // canon PROPOSED STARTER: "campfire 3 stone + 5 sticks"
    laborDays: 4,                         // GROUP-DAY anchor: 2 builders × 2 days (the 2-day fire-pit check)
    mobile: true, stone: false,
    effects: { beds: 0, itemSlots: 0, cooking: true, morale: 1 },  // lights cooking for the hex's group
    emoji: '\u{1F525}',                   // 🔥
    proposed: true, note: 'canon PROPOSED STARTER RECIPE (campfire 3 stone + 5 sticks); mobile; cooking-enable',
  },
  tent: {
    key: 'tent', name: 'Tent', kind: 'structure', size: 'small',
    materials: { STICK: 6, HIDE: 4 },     // canon: "tents 6 sticks + 4 hides sleep 3 (+1 per 2 quality tiers)"
    laborDays: 3,                         // PROPOSED: a tent raises a crude shelter in ~1.5 days for a 2-crew
    mobile: true, stone: false,
    effects: { beds: 3, itemSlots: 1, cooking: false, morale: 1 },  // crude tent sleeps 3 (quality +1/2 tiers later)
    emoji: '⛺',
    proposed: true, note: 'canon: tent 6 sticks+4 hides sleeps 3; mobile; beds>clear-ground baseline(2)',
  },
  bedroll: {
    key: 'bedroll', name: 'Bedroll', kind: 'structure', size: 'small',
    materials: { HIDE: 2, THATCH: 3 },    // canon PROPOSED STARTER: "bedroll 2 hide + 3 thatch"
    laborDays: 1,
    mobile: true, stone: false,
    effects: { beds: 1, itemSlots: 0, cooking: false, morale: 0 },  // a single rough bed (a packable bunk)
    emoji: '\u{1F6CF}',                   // 🛏
    proposed: true, note: 'canon PROPOSED STARTER RECIPE (bedroll 2 hide + 3 thatch); mobile',
  },

  // ── PORTABLE TRIBAL CRAFT STATIONS (mobile list; work-lock when a job runs) ──
  knapping_spot: {
    key: 'knapping_spot', name: 'Knapping spot', kind: 'structure', size: 'small',
    materials: { STONE: 2, STICK: 2 }, laborDays: 1, mobile: true, stone: false,
    effects: { beds: 0, itemSlots: 0, cooking: false, morale: 0 },
    emoji: '\u{1FAA8}',                   // 🪨
    proposed: true, note: 'canon MOBILE craft station (stone tools); WORK-LOCK: cannot move while a job runs',
  },
  hide_rack: {
    key: 'hide_rack', name: 'Hide rack', kind: 'structure', size: 'small',
    materials: { STICK: 4, HIDE: 1 }, laborDays: 1, mobile: true, stone: false,
    effects: { beds: 0, itemSlots: 0, cooking: false, morale: 0 },
    emoji: '\u{1F9F6}',                   // 🧶 (hide-working)
    proposed: true, note: 'canon MOBILE craft station (hide-working); WORK-LOCK applies',
  },
  drying_rack: {
    key: 'drying_rack', name: 'Drying rack', kind: 'structure', size: 'small',
    materials: { STICK: 4, THATCH: 2 }, laborDays: 1, mobile: true, stone: false,
    effects: { beds: 0, itemSlots: 0, cooking: false, morale: 0 },
    emoji: '\u{1F961}',                   // placeholder (food preserving)
    proposed: true, note: 'canon MOBILE craft station (food preserving); WORK-LOCK applies',
  },
  spit: {
    key: 'spit', name: 'Cook spit', kind: 'structure', size: 'small',
    materials: { STICK: 3, STONE: 1 }, laborDays: 1, mobile: true, stone: false,
    effects: { beds: 0, itemSlots: 0, cooking: true, morale: 0 },  // the cookfire's crafting face
    emoji: '\u{1F356}',                   // 🍖
    proposed: true, note: 'canon MOBILE craft station (the cookfire\'s crafting face); cooking; WORK-LOCK',
  },

  // ── SETTLED: SMALL HOUSE (wood & stone). Wood needs PLANKS → naturally gated until the mill runs ──
  small_house_stone: {
    key: 'small_house_stone', name: 'Stone hut (small house)', kind: 'structure', size: 'small',
    materials: { STONE: 12, LOG: 4 }, laborDays: 8, mobile: false, stone: true,
    effects: { beds: 3, itemSlots: 3, cooking: false, morale: 3 },  // small house sleeps 3 +1/tier; morale>tent; items>tent
    emoji: '\u{1F6D6}',                   // 🛖
    proposed: true, note: 'canon SMALL HOUSE pattern (sleeps 3 +1/tier, morale>tent, items>tent); STONE = non-mobile',
  },
  small_house_wood: {
    key: 'small_house_wood', name: 'Wooden house (small house)', kind: 'structure', size: 'small',
    materials: { PLANK: 10, LOG: 2 }, laborDays: 7, mobile: false, stone: false,
    effects: { beds: 3, itemSlots: 3, cooking: false, morale: 3 },
    emoji: '\u{1F3E0}',                   // 🏠
    needs: 'PLANK',                       // ⭐ wood house needs PLANKS → greyed "needs planks" until the mill runs
    proposed: true, note: 'canon SMALL HOUSE (wood); NEEDS PLANKS (naturally gated until the mill runs) — greyed until PLANK exists',
  },

  // ── STOREROOM / WAREHOUSE = +ITEM-SLOT CAPACITY ──
  storeroom: {
    key: 'storeroom', name: 'Storeroom', kind: 'structure', size: 'medium',
    materials: { LOG: 8, STONE: 4 }, laborDays: 10, mobile: false, stone: false,
    effects: { beds: 0, itemSlots: 20, cooking: false, morale: 0 },  // canon PROPOSED: 8 logs+4 stone = +20 item slots
    emoji: '\u{1F3EA}',                   // 🏪
    proposed: true, note: 'canon PROPOSED storeroom (8 logs+4 stone = +20 item slots)',
  },

  // ── THE FOUNDRY — the capstone (buildable; era-gating later) ──
  foundry: {
    key: 'foundry', name: 'The foundry', kind: 'structure', size: 'huge',
    materials: { STONE: 300, LOG: 40 }, laborDays: 120, mobile: false, stone: true,
    effects: { beds: 0, itemSlots: 10, cooking: false, morale: 5 },
    emoji: '\u{1F3ED}',                   // 🏭
    proposed: true, note: 'canon CAPSTONE (~300 stone + timber frame); buildable now, era-gating later',
  },

  // ── CLEARING — wild sites cleared with labor-time → salvage minted, cell freed (§4) ──
  //   kind='clear'; the TARGET wild resource picks the salvage (SALVAGE_TABLE below). No materials in;
  //   salvage OUT. laborDays = the clearing effort (PROPOSED — short, it's grunt work).
  clear_site: {
    key: 'clear_site', name: 'Clear this site', kind: 'clear', size: null,
    materials: {}, laborDays: 2, mobile: false, stone: false,
    effects: null,
    emoji: '\u{1FA93}',                   // 🪓
    proposed: true, note: 'canon CLEARING (§4): labor-time removes a wild site; diverted flow MINTS the salvage',
  },
};

// ============================================================================================
//  SALVAGE TABLE — clearing a wild site mints site-appropriate materials to the clearers' stock
//  (canon §4: "grove→logs/sticks, outcrop→stones, thicket→thatch — the work law mints the salvage").
//  Keyed by the WILD resource key (world.js RESOURCE_META keys). MVP: a simple site→materials table;
//  divert-yield mints per the work law (the keeper funds the mint from the clearers' captured flow).
//  PROPOSED amounts (flagged) — the founder ratifies yields at canon review.
// ============================================================================================
const SALVAGE_TABLE = {
  // forest timber/forage
  logs:      { LOG: 3, STICK: 2 },
  sticks:    { STICK: 4 },
  grubs:     { STICK: 1 },            // grub log cleared → some wood
  mushrooms: { THATCH: 1 },
  herbs:     { THATCH: 1 },
  // hills / mountains stone + roots
  stone:     { STONE: 4 },
  roots:     { THATCH: 1 },
  // grassland / river reeds + grain
  grain:     { THATCH: 2 },
  thatch:    { THATCH: 4 },
  // hunting grounds / dry grass
  game:      { HIDE: 1 },
  hides:     { HIDE: 1 },
  hoppers:   { THATCH: 1 },
  cactus:    { STICK: 1 },
  fish:      { THATCH: 1 },
  // geology: ore/gem deposits clear to stone (the overburden) — the DEPOSIT itself is better DEVELOPED than cleared
  tin_ore:   { STONE: 3 },
  copper_ore:{ STONE: 3 },
  iron_ore:  { STONE: 3 },
  gems:      { STONE: 2 },
  alluvial:  { STONE: 1 },
};
// salvage for a wild resource key (default = a little thatch if the site is unknown — never nothing silently).
function salvageFor(resource) {
  return SALVAGE_TABLE[resource] || { THATCH: 1 };
}

// ============================================================================================
//  RECIPE HELPERS
// ============================================================================================
function getRecipe(key) { return RECIPES[key] || null; }
// list all recipes (optionally only buildable structures, or only clears). Returns array of rows.
function listRecipes(filter) {
  const all = Object.values(RECIPES);
  if (filter === 'structure') return all.filter((r) => r.kind === 'structure');
  if (filter === 'clear') return all.filter((r) => r.kind === 'clear');
  return all;
}
// total material units a recipe costs (for display / provisioning).
function materialTotal(recipe) {
  return Object.values(recipe.materials || {}).reduce((a, n) => a + Number(n || 0), 0);
}

// ============================================================================================
//  AFFORDABILITY — can `stock` cover a recipe's materials, and is the recipe GATED (needs:'PLANK')?
//   Returns { ok, shortfalls:{sym:missing}, gated, gateItem }.
//   gated = the recipe needs an item class that isn't in-game yet (PLANK until the mill runs) OR the
//   stock simply lacks the materials. 'needs' is the HARD gate (greyed "needs planks"); shortfalls is
//   the soft gate (gather more). A recipe with needs:'PLANK' is gated UNLESS the stock actually has PLANK.
// ============================================================================================
function affordability(recipe, stock) {
  const s = stock || {};
  const shortfalls = {};
  for (const [sym, need] of Object.entries(recipe.materials || {})) {
    const have = Number(s[sym] || 0);
    if (have < Number(need)) shortfalls[sym] = Number(need) - have;
  }
  // HARD gate: a recipe that needs an item class absent from the stock entirely (e.g. PLANK before the mill)
  const gated = !!(recipe.needs && !(Number(s[recipe.needs] || 0) > 0));
  return { ok: Object.keys(shortfalls).length === 0 && !gated, shortfalls, gated, gateItem: recipe.needs || null };
}

// ============================================================================================
//  LABOR PACING — days to finish with N builders (ceil(laborDays / N)); and the per-tick increment.
//   worker-days of labor added this tick = builders × WORKER_DAY_PER_BUILDER_TICK (flow-derived in the
//   keeper; here = clean integers). daysToFinish = how many ticks N builders need.
// ============================================================================================
function laborAddedThisTick(builderCount) {
  return Math.max(0, Number(builderCount) || 0) * WORKER_DAY_PER_BUILDER_TICK;
}
function daysToFinish(laborDaysTotal, builderCount, laborDone) {
  const remaining = Math.max(0, Number(laborDaysTotal) - Number(laborDone || 0));
  const per = laborAddedThisTick(builderCount);
  if (per <= 0) return Infinity;
  return Math.ceil(remaining / per);
}

// ============================================================================================
//  PULL-AS-YOU-GO MATERIAL MODEL — the honest pull-model. A project tracks how much of each material
//  it has PULLED so far; the TARGET pulled amount at any labor fraction = ceil(need × fraction). Each
//  progress step pulls the DELTA (newTarget − alreadyPulled), capped by what the stock can cover. A
//  project that can't pull its due materials STALLS (labor can't outrun its inputs) — never silent.
//
//   project: { recipeKey, laborDaysTotal, laborDone, pulled:{sym:units}, ... }
//   stock:   { sym: units }   (the group's stock — granary for home, loadout for an expedition)
//
//  pullForProgress(recipe, project, newLaborDone, stock) → {
//     pulled:{sym:delta}, stock:(after), pulledTotal:{sym:cumulative}, stalled:bool, laborDone:(clamped)
//   }
//  The laborDone is CLAMPED so labor never exceeds what materials could be pulled for (honest: you can't
//  build past your materials). Pure — inputs not mutated.
// ============================================================================================
function targetPulledAt(need, fraction) {
  // the whole-unit amount that SHOULD be consumed by this labor fraction (proportional, ceil so the last
  // labor-day finishes the last unit — a fully-built thing has pulled 100% of its materials).
  const f = Math.max(0, Math.min(1, fraction));
  return Math.ceil(Number(need) * f);
}
function pullForProgress(recipe, project, newLaborDone, stock) {
  const total = Number(recipe.laborDays) || 1;
  const pulledSoFar = { ...(project.pulled || {}) };
  const s = { ...(stock || {}) };
  const delta = {};
  let stalled = false;
  let achievable = Math.min(total, Math.max(Number(project.laborDone || 0), Number(newLaborDone)));

  // compute, per material, the target pulled at the PROPOSED new fraction; pull the delta from stock.
  // if the stock can't cover a material's delta, clamp the achievable labor to what it CAN cover (stall).
  for (const [sym, need] of Object.entries(recipe.materials || {})) {
    const fracNew = achievable / total;
    const want = targetPulledAt(need, fracNew);
    const already = Number(pulledSoFar[sym] || 0);
    let need2 = want - already;
    if (need2 <= 0) continue;
    const have = Number(s[sym] || 0);
    if (need2 > have) {
      // can only pull `have` units of this material → find the labor fraction that costs exactly (already+have)
      const affordableUnits = already + have;
      // invert targetPulledAt: the max fraction whose ceil(need*frac) <= affordableUnits.
      // ceil(need*f) <= affordableUnits  ⇒  need*f <= affordableUnits (for integers, f <= affordableUnits/need).
      const maxFrac = Number(need) > 0 ? affordableUnits / Number(need) : 1;
      const maxLabor = Math.min(achievable, maxFrac * total);
      if (maxLabor < achievable) { achievable = maxLabor; stalled = true; }
    }
  }
  // now pull every material's delta at the (possibly clamped) achievable labor.
  const fracFinal = achievable / total;
  for (const [sym, need] of Object.entries(recipe.materials || {})) {
    const want = targetPulledAt(need, fracFinal);
    const already = Number(pulledSoFar[sym] || 0);
    let d = want - already;
    if (d <= 0) continue;
    const have = Number(s[sym] || 0);
    d = Math.min(d, have);               // never pull more than the stock holds (safety; the clamp above handles labor)
    if (d > 0) {
      s[sym] = have - d;
      pulledSoFar[sym] = already + d;
      delta[sym] = (delta[sym] || 0) + d;
    }
  }
  return { pulled: delta, stock: s, pulledTotal: pulledSoFar, stalled, laborDone: achievable };
}

// ============================================================================================
//  PROJECT LIFECYCLE
// ============================================================================================
// validate a start request. Returns { error } or { ok, recipe, builderHexCell }.
//   kind-specific checks:
//    • structure: the target building-hex cell must be CLEAR (not a wild site, not already built).
//    • clear:     the target building-hex cell must be a WILD site (there's something to clear).
//   affordability is checked against the group's stock (the recipe must be START-able: at least SOME
//   material present and not hard-gated). A build on a traveling group is rejected (no standing hex).
function validateStart(opts) {
  const { recipeKey, cellKind, stock, groupStanding } = opts;
  const recipe = getRecipe(recipeKey);
  if (!recipe) return { error: 'unknown recipe: ' + recipeKey };
  if (!groupStanding) return { error: 'a traveling group cannot build — stop first' };
  if (recipe.kind === 'structure') {
    if (cellKind !== 'clear') return { error: 'can only build on CLEAR ground (this cell is ' + cellKind + ')' };
    const aff = affordability(recipe, stock);
    if (aff.gated) return { error: 'recipe needs ' + aff.gateItem + ' — not available in-game yet (gated)', gated: true, gateItem: aff.gateItem };
    // allow starting even if short SOME materials? No — require the FULL materials present at start is too strict for
    // pull-as-you-go, but require at least that the recipe is not fully unaffordable: need the FIRST unit of each mat.
    // We require the full affordability at START (clean UX; the pull happens over time but you must have the stock).
    if (!aff.ok) return { error: 'not enough materials', shortfalls: aff.shortfalls };
  } else if (recipe.kind === 'clear') {
    if (cellKind !== 'wild') return { error: 'clearing targets a WILD site (this cell is ' + cellKind + ')' };
  }
  return { ok: true, recipe };
}

// build a fresh project record (persisted in world-state per hex). nowMs stamps the start.
//   cell = the building-hex cell index within the 50-slot local grid (the clicked cell).
//   targetResource = (clear only) the wild resource being cleared (drives salvage).
function newProject(opts) {
  const { recipeKey, groupId, q, r, cell, targetResource, nowMs } = opts;
  const recipe = getRecipe(recipeKey);
  return {
    recipeKey, kind: recipe.kind, groupId,
    q, r, cell,
    targetResource: targetResource || null,
    laborDaysTotal: recipe.laborDays,
    laborDone: 0,
    pulled: {},                 // {sym: cumulative units pulled} (pull-as-you-go ledger)
    salvageMinted: {},          // (clear) {sym: units minted so far} — minted proportionally like materials pull
    status: 'active',           // 'active' | 'done' | 'stalled'
    startedAtMs: Number(nowMs) || 0,
    updatedAtMs: Number(nowMs) || 0,
  };
}

// is a project finished? (labor reached the total AND — for structures — materials fully pulled).
function isComplete(recipe, project) {
  if (Number(project.laborDone) < Number(recipe.laborDays)) return false;
  if (recipe.kind === 'structure') {
    for (const [sym, need] of Object.entries(recipe.materials || {})) {
      if (Number((project.pulled || {})[sym] || 0) < Number(need)) return false;
    }
  }
  return true;
}

// ============================================================================================
//  ADVANCE — the keeper's per-tick step for ONE project. Given the recipe, the project, the number of
//  ABLE builders assigned to it this tick, and the group's stock, returns the new project + stock + the
//  material pull / salvage mint this tick + completion flag. Pure — caller persists.
//
//   advance(recipe, project, builderCount, stock, nowMs) → {
//     project:(after), stock:(after), pulled:{sym:n}, salvage:{sym:n}, completed:bool, stalled:bool
//   }
//
//  STRUCTURE: labor += builders; materials pull-as-you-go from stock; complete → status 'done'.
//  CLEAR:     labor += builders; SALVAGE mints proportionally to the clearers' stock; complete → 'done'
//             (the caller then frees the wild cell). No materials pulled (clearing consumes none).
// ============================================================================================
function advance(recipe, project, builderCount, stock, nowMs) {
  const proj = { ...project, pulled: { ...(project.pulled || {}) }, salvageMinted: { ...(project.salvageMinted || {}) } };
  const addLabor = laborAddedThisTick(builderCount);
  if (addLabor <= 0) {
    return { project: proj, stock: { ...(stock || {}) }, pulled: {}, salvage: {}, completed: false, stalled: false, idle: true };
  }
  const proposedLabor = Math.min(Number(recipe.laborDays), Number(proj.laborDone) + addLabor);

  if (recipe.kind === 'structure') {
    const pr = pullForProgress(recipe, proj, proposedLabor, stock);
    proj.laborDone = pr.laborDone;        // clamped to what materials could cover (honest pull-model)
    proj.pulled = pr.pulledTotal;
    proj.updatedAtMs = Number(nowMs) || proj.updatedAtMs;
    const completed = isComplete(recipe, proj);
    proj.status = completed ? 'done' : (pr.stalled ? 'stalled' : 'active');
    return { project: proj, stock: pr.stock, pulled: pr.pulled, salvage: {}, completed, stalled: pr.stalled };
  }

  // CLEAR: no materials pulled; SALVAGE mints proportionally to progress. Salvage is MINTED (not pulled
  // from stock) — the clearers' diverted flow funds the mint (the keeper does the mint; here we compute
  // the whole-unit salvage that this progress earns, into the group's stock).
  const total = Number(recipe.laborDays) || 1;
  proj.laborDone = proposedLabor;
  proj.updatedAtMs = Number(nowMs) || proj.updatedAtMs;
  const frac = proj.laborDone / total;
  const table = salvageFor(proj.targetResource);
  const s = { ...(stock || {}) };
  const minted = {};
  for (const [sym, totalUnits] of Object.entries(table)) {
    const want = targetPulledAt(totalUnits, frac);        // same proportional-ceil shape as material pull
    const already = Number(proj.salvageMinted[sym] || 0);
    const d = want - already;
    if (d > 0) {
      proj.salvageMinted[sym] = already + d;
      s[sym] = Number(s[sym] || 0) + d;
      minted[sym] = (minted[sym] || 0) + d;
    }
  }
  const completed = proj.laborDone >= total;
  proj.status = completed ? 'done' : 'active';
  return { project: proj, stock: s, pulled: {}, salvage: minted, completed, stalled: false };
}

// ============================================================================================
//  STRUCTURE EFFECTS — fold a hex's built structures into its live numbers. Given the list of built
//  structures on a hex (each { kind } where kind is a recipe key) + member count, returns:
//    { beds, itemSlots, cooking, morale, roughSleepers, housed }
//   beds        = Σ recipe.effects.beds (tents/bedrolls/houses raise beds)
//   itemSlots   = Σ recipe.effects.itemSlots (storerooms/houses raise storage capacity)
//   cooking     = any structure flags cooking (the fire pit built = cooking enabled for the hex's group)
//   morale      = Σ recipe.effects.morale (display-level at MVP)
//   housed      = min(members, beds)        (how many sleep in a bed)
//   roughSleepers = max(0, members − beds)  (members − beds, floored at 0 — the homelessness count)
//
//  CLEAR-GROUND BEDDING is NOT added here (travel.js owns the clear-ground footprint/bedding baseline).
//  These effects are the BUILT-structure deltas the local zone displays (beds raise the bed count,
//  storerooms raise the storage cap, the fire pit lights cooking, rough-sleeper count updates).
// ============================================================================================
function structureEffects(builtStructures, memberCount) {
  let beds = 0, itemSlots = 0, cooking = false, morale = 0;
  for (const st of (builtStructures || [])) {
    const recipe = getRecipe(st.kind);
    if (!recipe || !recipe.effects) continue;
    beds += Number(recipe.effects.beds || 0);
    itemSlots += Number(recipe.effects.itemSlots || 0);
    if (recipe.effects.cooking) cooking = true;
    morale += Number(recipe.effects.morale || 0);
  }
  const m = Math.max(0, Number(memberCount) || 0);
  const housed = Math.min(m, beds);
  const roughSleepers = Math.max(0, m - beds);
  return { beds, itemSlots, cooking, morale, housed, roughSleepers };
}

// ============================================================================================
//  WORK-LOCK — a mobile station cannot travel while it is WORK-LOCKED (mid-build, or hosting a running
//  job). The caller (server/keeper) consults this before allowing a group with a mobile station to move.
//  canStationMove(recipe) = true for a finished non-busy station; here we expose the predicate pieces:
//   isMobile(recipeKey), isWorkLocked(project) — a project that is 'active'/'stalled' locks its station.
//  (Full station-job tracking is a later refinement; this is the law surfaced + the hook.)
// ============================================================================================
function isMobile(recipeKey) { const r = getRecipe(recipeKey); return !!(r && r.mobile); }
function isStone(recipeKey) { const r = getRecipe(recipeKey); return !!(r && r.stone); }
// a group is BUILD-BUSY (work-locked for travel) if it has any ACTIVE/STALLED project. Mobile stations
// mid-build especially cannot pack (the work-lock law). Returns { locked, reasons:[...] }.
function travelLockOf(activeProjects) {
  const reasons = [];
  for (const pr of (activeProjects || [])) {
    if (pr.status === 'active' || pr.status === 'stalled') {
      const r = getRecipe(pr.recipeKey);
      reasons.push(`${r ? r.name : pr.recipeKey} under construction${r && r.mobile ? ' (mobile station work-locked)' : ''}`);
    }
  }
  return { locked: reasons.length > 0, reasons };
}

// ============================================================================================
//  PUBLIC API
// ============================================================================================
const API = {
  WORKER_DAY_PER_BUILDER_TICK, RECIPES, SALVAGE_TABLE,
  getRecipe, listRecipes, materialTotal, salvageFor,
  affordability, laborAddedThisTick, daysToFinish,
  targetPulledAt, pullForProgress,
  validateStart, newProject, isComplete, advance,
  structureEffects,
  isMobile, isStone, travelLockOf,
};

if (typeof module !== 'undefined' && module.exports) module.exports = API;
if (typeof window !== 'undefined') window.Construction = API;
