'use strict';
// ============================================================================================
//  construction.test.js — node tests for THE CITY BUILDER (construction.js). Run: node construction.test.js
//
//  PROVES (per the task's PROVE list):
//   1. RECIPE TABLE — starter recipes present with the canon material costs; PROPOSED rows flagged;
//      wood house gated on PLANK ("needs planks"); stone never mobile.
//   2. AFFORDABILITY — ok / shortfalls / hard-gate (PLANK) computed honestly.
//   3. LABOR PACING — the GROUP-DAY anchor: the fire pit (laborDays 4) finishes in ~2 DAYS for a
//      2-builder starter crew (the 2-day fire-pit check); daysToFinish math for N builders.
//   4. MATERIAL PULL-AS-YOU-GO HONESTY — materials pull PROPORTIONALLY as labor accrues (half-built =
//      half the materials spent), never all-at-once; a stock shortfall STALLS labor (can't outrun inputs);
//      a completed build has pulled 100% of its materials.
//   5. CLEARING SALVAGE — labor on a wild site mints site-appropriate salvage proportionally to the
//      clearers' stock; completion flags done so the caller frees the cell.
//   6. STRUCTURE EFFECTS — beds (tents/houses), item-slot capacity (storerooms), cooking (fire pit),
//      rough-sleeper count (members − beds, floor 0).
//   7. WORK-LOCK — a mobile station mid-build is work-locked (cannot travel); the law surfaced.
//   8. TRAVEL-BUILD INTERACTION — a traveling group (no standing hex) cannot start a build; arrival
//      (standing hex set) then build works.
// ============================================================================================
const C = require('./construction.js');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}

console.log('\n── 1. RECIPE TABLE (canon costs; PROPOSED flagged; PLANK gate; stone non-mobile) ──');
{
  const fire = C.getRecipe('campfire');
  ok('campfire = 3 stone + 5 sticks (canon starter)', fire.materials.STONE === 3 && fire.materials.STICK === 5, fire.materials);
  ok('campfire is mobile (the fire — mobile list)', fire.mobile === true);
  ok('campfire lights cooking', fire.effects.cooking === true);
  ok('campfire flagged PROPOSED', fire.proposed === true);

  const bed = C.getRecipe('bedroll');
  ok('bedroll = 2 hide + 3 thatch (canon starter)', bed.materials.HIDE === 2 && bed.materials.THATCH === 3, bed.materials);

  const tent = C.getRecipe('tent');
  ok('tent = 6 sticks + 4 hides sleeps 3 (canon)', tent.materials.STICK === 6 && tent.materials.HIDE === 4 && tent.effects.beds === 3, tent);

  const wood = C.getRecipe('small_house_wood');
  ok('wood house NEEDS PLANK (gated until the mill runs)', wood.needs === 'PLANK');
  ok('wood house is NOT mobile', wood.mobile === false);

  const stoneHut = C.getRecipe('small_house_stone');
  ok('stone hut is STONE → non-mobile (material=mobility)', stoneHut.stone === true && stoneHut.mobile === false);

  const store = C.getRecipe('storeroom');
  ok('storeroom gives +20 item slots (canon PROPOSED)', store.effects.itemSlots === 20, store.effects);

  const foundry = C.getRecipe('foundry');
  ok('foundry = the capstone (~300 stone)', foundry.materials.STONE === 300 && foundry.size === 'huge', foundry.materials);

  // every structure recipe that is PROPOSED carries the flag (founder-canon review gate)
  const allProposed = C.listRecipes().every((r) => r.proposed === true);
  ok('ALL recipes flagged PROPOSED (founder canon pending)', allProposed === true);

  // listRecipes filters
  ok('listRecipes("structure") excludes the clear job', C.listRecipes('structure').every((r) => r.kind === 'structure'));
  ok('listRecipes("clear") = the clear job', C.listRecipes('clear').length === 1 && C.listRecipes('clear')[0].kind === 'clear');
}

console.log('\n── 2. AFFORDABILITY (ok / shortfalls / PLANK hard-gate) ──');
{
  const fire = C.getRecipe('campfire');
  const rich = C.affordability(fire, { STONE: 10, STICK: 10 });
  ok('affordable when stock covers materials', rich.ok === true && Object.keys(rich.shortfalls).length === 0, rich);

  const short = C.affordability(fire, { STONE: 1, STICK: 2 });
  ok('shortfalls computed (need 3 stone have 1 → short 2)', short.ok === false && short.shortfalls.STONE === 2 && short.shortfalls.STICK === 3, short);

  const wood = C.getRecipe('small_house_wood');
  const noPlank = C.affordability(wood, { LOG: 100 });   // no PLANK in-game
  ok('wood house GATED when no PLANK in stock ("needs planks")', noPlank.gated === true && noPlank.gateItem === 'PLANK', noPlank);
  const withPlank = C.affordability(wood, { PLANK: 20, LOG: 100 });
  ok('wood house un-gated once PLANK exists in stock', withPlank.gated === false && withPlank.ok === true, withPlank);
}

console.log('\n── 3. LABOR PACING (the GROUP-DAY anchor; the 2-day fire-pit check) ──');
{
  const fire = C.getRecipe('campfire');
  ok('fire pit laborDays = 4 worker-days', fire.laborDays === 4);
  // ⭐ THE 2-DAY FIRE-PIT CHECK: a 2-builder starter crew finishes the fire pit in 2 days.
  //   2 builders × 2 days = 4 worker-days = laborDays. daysToFinish(4, 2, 0) === 2.
  ok('2 builders finish the fire pit in 2 DAYS (the canon anchor)', C.daysToFinish(fire.laborDays, 2, 0) === 2, C.daysToFinish(fire.laborDays, 2, 0));
  ok('1 builder finishes the fire pit in 4 days', C.daysToFinish(fire.laborDays, 1, 0) === 4);
  ok('4 builders finish the fire pit in 1 day', C.daysToFinish(fire.laborDays, 4, 0) === 1);
  ok('labor added per tick = builders × 1 worker-day', C.laborAddedThisTick(3) === 3);
  ok('zero builders → never finishes (Infinity days)', C.daysToFinish(4, 0, 0) === Infinity);

  // the foundry at starter scale is a long haul (capstone feel)
  ok('foundry (120 wd) with 5 builders = 24 days', C.daysToFinish(C.getRecipe('foundry').laborDays, 5, 0) === 24);
}

console.log('\n── 4. MATERIAL PULL-AS-YOU-GO HONESTY ──');
{
  const fire = C.getRecipe('campfire');   // 3 STONE + 5 STICK, 4 laborDays
  const stock0 = { STONE: 3, STICK: 5 };
  // START a project, advance ONE tick with 2 builders → +2 worker-days = HALFWAY (2/4).
  let proj = C.newProject({ recipeKey: 'campfire', groupId: 'home', q: 0, r: 0, cell: 5, nowMs: 1000 });
  const step1 = C.advance(fire, proj, 2, stock0, 2000);
  ok('tick1 (2 builders) → labor 2/4 (halfway)', step1.project.laborDone === 2, step1.project.laborDone);
  // half the materials pulled: ceil(3*.5)=2 stone, ceil(5*.5)=3 stick
  ok('half-built → ~half the materials pulled (2 stone, 3 stick)', step1.project.pulled.STONE === 2 && step1.project.pulled.STICK === 3, step1.project.pulled);
  ok('stock debited by exactly what was pulled', step1.stock.STONE === 1 && step1.stock.STICK === 2, step1.stock);
  ok('NOT complete at halfway', step1.completed === false);
  ok('inputs not mutated (pure)', stock0.STONE === 3 && proj.laborDone === 0);

  // tick2 → +2 → labor 4/4, materials fully pulled, COMPLETE.
  const step2 = C.advance(fire, step1.project, 2, step1.stock, 3000);
  ok('tick2 → labor 4/4 (done)', step2.project.laborDone === 4);
  ok('completed build pulled 100% of materials (3 stone, 5 stick)', step2.project.pulled.STONE === 3 && step2.project.pulled.STICK === 5, step2.project.pulled);
  ok('stock fully debited (0 stone, 0 stick)', step2.stock.STONE === 0 && step2.stock.STICK === 0, step2.stock);
  ok('build COMPLETE', step2.completed === true && step2.project.status === 'done');

  // ABANDON HONESTY: a half-built project consumed only half its materials (step1 proved it). Total pulled
  // across the two ticks == the recipe cost — never more (no double-spend).
  const totalStone = step1.project.pulled.STONE + (step2.project.pulled.STONE - step1.project.pulled.STONE);
  ok('total stone pulled == recipe cost (no double-spend)', step2.project.pulled.STONE === fire.materials.STONE);

  // STALL: a stock that can't cover the materials clamps labor (can't outrun inputs).
  let proj2 = C.newProject({ recipeKey: 'campfire', groupId: 'home', q: 0, r: 0, cell: 6, nowMs: 1000 });
  const poor = { STONE: 1, STICK: 5 };   // only 1 stone — can cover ceil(3*f)<=1 ⇒ f<=1/3 ⇒ labor <= 4/3
  const stall = C.advance(fire, proj2, 4, poor, 2000);  // 4 builders want to finish in 1 tick
  ok('stock shortfall STALLS labor (clamped below full)', stall.stalled === true && stall.project.laborDone < 4, stall.project.laborDone);
  ok('stall pulled only what the stock held (1 stone)', stall.project.pulled.STONE === 1, stall.project.pulled);
  ok('stall marks project stalled (visible, never silent)', stall.project.status === 'stalled');
}

console.log('\n── 5. CLEARING SALVAGE (labor mints site-appropriate materials; cell frees) ──');
{
  const clear = C.getRecipe('clear_site');   // laborDays 2
  // clear a GROVE (logs) → salvage LOG:3, STICK:2
  let proj = C.newProject({ recipeKey: 'clear_site', groupId: 'scouts', q: 2, r: 0, cell: 7, targetResource: 'logs', nowMs: 1000 });
  const stock0 = { MEAT: 50 };
  // tick1: 1 builder → labor 1/2 (half) → half the salvage minted: ceil(3*.5)=2 LOG, ceil(2*.5)=1 STICK
  const s1 = C.advance(clear, proj, 1, stock0, 2000);
  ok('clear tick1 → labor 1/2', s1.project.laborDone === 1);
  ok('half-cleared mints ~half salvage (2 LOG, 1 STICK)', s1.salvage.LOG === 2 && s1.salvage.STICK === 1, s1.salvage);
  ok('salvage MINTED to the clearers\' stock (not pulled)', s1.stock.LOG === 2 && s1.stock.STICK === 1 && s1.stock.MEAT === 50, s1.stock);
  ok('clearing consumes NO materials (pulled empty)', Object.keys(s1.pulled).length === 0);
  ok('not complete at half', s1.completed === false);
  // tick2: finish → full salvage minted (LOG total 3, STICK total 2), complete → caller frees the cell
  const s2 = C.advance(clear, s1.project, 1, s1.stock, 3000);
  ok('clear tick2 → labor 2/2 (done)', s2.project.laborDone === 2 && s2.completed === true);
  ok('full salvage minted (3 LOG, 2 STICK total)', s2.stock.LOG === 3 && s2.stock.STICK === 2, s2.stock);

  // outcrop → stones ; thicket(thatch) → thatch ; unknown → thatch default (never nothing)
  ok('stone outcrop salvages STONE', JSON.stringify(C.salvageFor('stone')) === JSON.stringify({ STONE: 4 }));
  ok('reed stand salvages THATCH', C.salvageFor('thatch').THATCH === 4);
  ok('ore deposit salvages STONE overburden', C.salvageFor('tin_ore').STONE === 3);
  ok('unknown site → thatch default (never silent nothing)', C.salvageFor('???').THATCH === 1);
}

console.log('\n── 6. STRUCTURE EFFECTS (beds / item slots / cooking / rough sleepers) ──');
{
  // a hex with a fire pit + a tent, 5 members
  const built = [{ kind: 'campfire' }, { kind: 'tent' }];
  const e = C.structureEffects(built, 5);
  ok('tent raises beds to 3', e.beds === 3, e.beds);
  ok('fire pit lights cooking', e.cooking === true);
  ok('item slots from tent (1)', e.itemSlots === 1, e.itemSlots);
  ok('5 members, 3 beds → 2 rough sleepers (members − beds, floor 0)', e.roughSleepers === 2 && e.housed === 3, e);

  // add a storeroom → +20 item slots, beds unchanged
  const e2 = C.structureEffects([{ kind: 'campfire' }, { kind: 'tent' }, { kind: 'storeroom' }], 5);
  ok('storeroom adds +20 item slots (total 21)', e2.itemSlots === 21, e2.itemSlots);
  ok('storeroom adds no beds', e2.beds === 3);

  // enough beds → zero rough sleepers (floor at 0, never negative)
  const e3 = C.structureEffects([{ kind: 'small_house_stone' }, { kind: 'tent' }], 4);  // 3 + 3 = 6 beds, 4 members
  ok('beds >= members → 0 rough sleepers (floored)', e3.roughSleepers === 0 && e3.housed === 4, e3);

  // no structures → 0 beds, all rough
  const e0 = C.structureEffects([], 3);
  ok('no structures → 0 beds, 3 rough sleepers', e0.beds === 0 && e0.roughSleepers === 3 && e0.cooking === false);
}

console.log('\n── 7. WORK-LOCK (mobile station mid-build cannot travel) ──');
{
  ok('campfire is mobile (isMobile)', C.isMobile('campfire') === true);
  ok('stone hut is NOT mobile', C.isMobile('small_house_stone') === false);
  ok('stone hut is stone (isStone)', C.isStone('small_house_stone') === true);

  // an ACTIVE project work-locks the group's travel
  const active = [{ recipeKey: 'tent', status: 'active' }];
  const lock = C.travelLockOf(active);
  ok('active build work-locks travel', lock.locked === true && lock.reasons.length === 1, lock);
  ok('mobile station work-lock noted in the reason', /work-locked/.test(lock.reasons[0]), lock.reasons[0]);

  // a DONE project does not lock
  const done = [{ recipeKey: 'tent', status: 'done' }];
  ok('finished build does NOT lock travel', C.travelLockOf(done).locked === false);

  // a STALLED project still locks (it's mid-build)
  ok('stalled build still locks travel', C.travelLockOf([{ recipeKey: 'campfire', status: 'stalled' }]).locked === true);
}

console.log('\n── 8. TRAVEL-BUILD INTERACTION (traveling cannot build; arrival then build works) ──');
{
  const fire = C.getRecipe('campfire');
  // TRAVELING: groupStanding = null (a moving group has no standing hex) → start rejected
  const moving = C.validateStart({ recipeKey: 'campfire', cellKind: 'clear', stock: { STONE: 3, STICK: 5 }, groupStanding: null });
  ok('traveling group cannot start a build', !!moving.error && /traveling/.test(moving.error), moving);

  // ARRIVED: groupStanding set, clear cell, enough stock → ok
  const arrived = C.validateStart({ recipeKey: 'campfire', cellKind: 'clear', stock: { STONE: 3, STICK: 5 }, groupStanding: { q: 2, r: 0 } });
  ok('arrived group on clear ground with stock → build allowed', arrived.ok === true, arrived);

  // building on a WILD cell rejected (structures need clear ground)
  const onWild = C.validateStart({ recipeKey: 'campfire', cellKind: 'wild', stock: { STONE: 3, STICK: 5 }, groupStanding: { q: 2, r: 0 } });
  ok('cannot build a structure on a WILD cell (clear ground only)', !!onWild.error, onWild);

  // CLEAR job targets a wild cell (clearing a clear cell rejected)
  const clearWild = C.validateStart({ recipeKey: 'clear_site', cellKind: 'wild', stock: {}, groupStanding: { q: 2, r: 0 } });
  ok('clear job targets a WILD cell → allowed', clearWild.ok === true, clearWild);
  const clearClear = C.validateStart({ recipeKey: 'clear_site', cellKind: 'clear', stock: {}, groupStanding: { q: 2, r: 0 } });
  ok('clear job on CLEAR ground rejected (nothing to clear)', !!clearClear.error, clearClear);

  // insufficient stock at start → rejected with shortfalls
  const broke = C.validateStart({ recipeKey: 'campfire', cellKind: 'clear', stock: { STONE: 1 }, groupStanding: { q: 2, r: 0 } });
  ok('start rejected when stock cannot cover materials', !!broke.error && broke.shortfalls, broke);
}

console.log(`\n════════════  ${pass} PASS / ${fail} FAIL  ════════════\n`);
process.exit(fail ? 1 : 0);
