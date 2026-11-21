'use strict';
// ============================================================================================
//  world.test.js — node tests for the SEED ENGINE (world.js). Run: node world.test.js
//
//  PROVES (per the task's PROVE list):
//   1. DETERMINISM — same (seed,q,r) = identical output forever (deep-equal + re-run).
//   2. DISTRIBUTION SANITY over 10k hexes — % with 1-2 kinds vs variety vs rich matches the law.
//   3. BIOME GATING — no fish off rivers; no gems off mountains/rivers; no ore off hills/mountains.
//   4. SLOT-DENSITY — forest densest, desert sparsest (mean wild-site occupancy ordering).
//   5. 50 building-hexes invariant — wild sites + clear ground = 50 on every hex.
//   6. STATE/SEED separation — world-state.json materializes origin + 6 neighbors, no terrain stored.
// ============================================================================================
const fs = require('fs');
const path = require('path');
const W = require('./world.js');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
}

const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'world.config.json'), 'utf8'));
const SEED = cfg.worldSeed;

console.log('\n── 1. DETERMINISM ──');
{
  // same coords, two calls → byte-identical
  const a = W.hexSeed(SEED, 7, -4);
  const b = W.hexSeed(SEED, 7, -4);
  ok('hexSeed(7,-4) identical across calls', JSON.stringify(a) === JSON.stringify(b));

  // a spread of coords, all stable
  let allStable = true;
  for (const [q, r] of [[0, 0], [3, 3], [-9, 2], [100, -50], [-1000, 777]]) {
    if (JSON.stringify(W.hexSeed(SEED, q, r)) !== JSON.stringify(W.hexSeed(SEED, q, r))) allStable = false;
  }
  ok('spread of coords all stable', allStable);

  // the seed-of-record resolves origin to the documented biome (forest, pinned)
  ok('origin (0,0) = forest (pinned)', W.hexSeed(SEED, 0, 0).biome === 'forest', W.hexSeed(SEED, 0, 0).biome);

  // a different seed produces a different world (origin forced forest, so sample a non-origin hex)
  const other = W.hexSeed('A-DIFFERENT-SEED', 7, -4);
  ok('different seed → different hex (7,-4)', JSON.stringify(a) !== JSON.stringify(other));

  // hash32 is stable (the determinism root)
  ok('hash32 stable', W.hash32('kingdom') === W.hash32('kingdom'));
}

console.log('\n── 2. DISTRIBUTION SANITY (10k hexes) ──');
{
  const N = 10000;
  let mono = 0, variety = 0, rich = 0, jackpot = 0;
  const biomeCount = {};
  for (let i = 0; i < N; i++) {
    // deterministic spread of coords (not random — derived from i so the test itself is stable)
    const q = ((i * 73) % 400) - 200;
    const r = ((i * 149) % 400) - 200;
    const h = W.hexSeed(SEED, q, r);
    biomeCount[h.biome] = (biomeCount[h.biome] || 0) + 1;
    // typical = NOT variety (biome-aware: forest's forced sticks+logs baseline doesn't count)
    if (!h.endowment.variety) mono++;
    if (h.endowment.variety) variety++;
    if (h.endowment.rich) rich++;
    if (h.endowment.jackpot) jackpot++;
  }
  const pMono = mono / N, pVar = variety / N, pRich = rich / N, pJack = jackpot / N;
  console.log(`  biomes: ${Object.entries(biomeCount).map(([k, v]) => k + ':' + (v / N * 100).toFixed(0) + '%').join('  ')}`);
  console.log(`  1-2 kinds (typical): ${(pMono * 100).toFixed(1)}%   variety(3+): ${(pVar * 100).toFixed(1)}%   rich: ${(pRich * 100).toFixed(1)}%   jackpot(var+rich): ${(pJack * 100).toFixed(2)}%`);

  // LAW: typical hex = 1-2 kinds (the overwhelming majority). variety is RARE. jackpot is RAREST.
  ok('typical (1-2 kinds) is the majority (>70%)', pMono > 0.70, (pMono * 100).toFixed(1) + '%');
  ok('variety (3+) is rare (<30%)', pVar < 0.30, (pVar * 100).toFixed(1) + '%');
  ok('mono + variety ≈ 100% (partition)', Math.abs((pMono + pVar) - 1) < 1e-9);
  ok('jackpot (variety+rich) is rarest (< variety)', pJack < pVar);
  ok('jackpot is genuinely rare (<10%)', pJack < 0.10, (pJack * 100).toFixed(2) + '%');
  ok('jackpot still occurs (>0)', jackpot > 0, jackpot + ' of ' + N);
}

console.log('\n── 3. BIOME GATING ──');
{
  const N = 20000;
  const ORE = ['tin_ore', 'copper_ore', 'iron_ore'];
  let fishOffRiver = 0, gemsOffMtnRiver = 0, oreOffHillMtn = 0, cactusOffDesert = 0, alluvialViolation = 0;
  for (let i = 0; i < N; i++) {
    const q = ((i * 53) % 600) - 300;
    const r = ((i * 97) % 600) - 300;
    const h = W.hexSeed(SEED, q, r);
    const kinds = Object.keys(h.endowment.kinds);
    if (kinds.includes('fish') && h.biome !== 'river') fishOffRiver++;
    if (kinds.includes('gems') && !(h.biome === 'mountains')) gemsOffMtnRiver++;
    // founder 11-21: grass country may carry ULTRA-RARE ore — legal biomes widen to the four.
    if (kinds.some((k) => ORE.includes(k)) && !['hills', 'mountains', 'grassland', 'dry_grass'].includes(h.biome)) oreOffHillMtn++;
    if (kinds.includes('cactus') && h.biome !== 'desert') cactusOffDesert++;
    // alluvial legal ONLY on river hexes with a mountain within range (re-derive locally from biomeAt)
    if (kinds.includes('alluvial')) {
      let nearMtn = false;
      for (let dq = -W.ALLUVIAL_RANGE; dq <= W.ALLUVIAL_RANGE; dq++)
        for (let dr = -W.ALLUVIAL_RANGE; dr <= W.ALLUVIAL_RANGE; dr++)
          if (W.hexDistance(q, r, q + dq, r + dr) <= W.ALLUVIAL_RANGE && W.biomeAt(SEED, q + dq, r + dr) === 'mountains') nearMtn = true;
      if (h.biome !== 'river' || !nearMtn) alluvialViolation++;
    }
  }
  ok('NO fish off rivers', fishOffRiver === 0, fishOffRiver + ' violations');
  ok('NO gems off mountains', gemsOffMtnRiver === 0, gemsOffMtnRiver + ' violations');
  ok('NO ore off hills/mountains', oreOffHillMtn === 0, oreOffHillMtn + ' violations');
  ok('NO cactus off desert', cactusOffDesert === 0, cactusOffDesert + ' violations');
  ok('alluvial gems only on rivers near mountains', alluvialViolation === 0, alluvialViolation + ' violations');
}

console.log('\n── 4. SLOT-DENSITY ordering (forest densest → desert sparsest) ──');
{
  // sample many hexes per biome, average wild-site occupancy
  const sums = {}, counts = {};
  const N = 40000;
  for (let i = 0; i < N; i++) {
    const q = ((i * 31) % 800) - 400;
    const r = ((i * 71) % 800) - 400;
    const h = W.hexSeed(SEED, q, r);
    sums[h.biome] = (sums[h.biome] || 0) + h.endowment.totalWildSites;
    counts[h.biome] = (counts[h.biome] || 0) + 1;
  }
  const mean = (b) => counts[b] ? sums[b] / counts[b] : 0;
  const mForest = mean('forest'), mGrass = mean('grassland'), mDesert = mean('desert');
  console.log(`  mean wild sites — forest:${mForest.toFixed(1)}  grassland:${mGrass.toFixed(1)}  desert:${mDesert.toFixed(1)}`);
  ok('forest denser than grassland', mForest > mGrass, `${mForest.toFixed(1)} > ${mGrass.toFixed(1)}`);
  ok('grassland denser than desert', mGrass > mDesert, `${mGrass.toFixed(1)} > ${mDesert.toFixed(1)}`);
}

console.log('\n── 5. 50 building-hexes invariant ──');
{
  let bad = 0;
  const N = 5000;
  for (let i = 0; i < N; i++) {
    const q = ((i * 41) % 500) - 250;
    const r = ((i * 83) % 500) - 250;
    const h = W.hexSeed(SEED, q, r);
    if (h.endowment.totalWildSites + h.clearGround !== W.BUILDING_HEXES) bad++;
    if (h.endowment.totalWildSites > W.BUILDING_HEXES) bad++;
  }
  ok('wild sites + clear ground = 50 on every hex', bad === 0, bad + ' violations');
  ok('BUILDING_HEXES constant = 50', W.BUILDING_HEXES === 50);
  ok('wild buildings = 2 worker slots', W.WILD_WORKER_SLOTS === 2);
  ok('clear ground sleeps 2', W.CLEAR_GROUND_SLEEPS === 2);
}

console.log('\n── 5b. METAL ORES (tin/copper/iron) — presence mountains > hills, absent elsewhere ──');
{
  const ORE = ['tin_ore', 'copper_ore', 'iron_ore'];
  const N = 40000;
  let mtnHexes = 0, hillHexes = 0, mtnOre = 0, hillOre = 0, oreElsewhere = 0, grassHexes = 0, grassOre = 0;
  const metalTally = { tin: 0, copper: 0, iron: 0 };
  let gemProspectSet = 0, oreHexes = 0;
  for (let i = 0; i < N; i++) {
    const q = ((i * 31) % 800) - 400;
    const r = ((i * 71) % 800) - 400;
    const h = W.hexSeed(SEED, q, r);
    const kinds = Object.keys(h.endowment.kinds);
    const hasOre = kinds.some((k) => ORE.includes(k));
    if (h.biome === 'mountains') { mtnHexes++; if (hasOre) mtnOre++; }
    else if (h.biome === 'hills') { hillHexes++; if (hasOre) hillOre++; }
    else if (h.biome === 'grassland' || h.biome === 'dry_grass') { grassHexes++; if (hasOre) grassOre++; }
    else if (hasOre) oreElsewhere++;
    if (hasOre) {
      oreHexes++;
      if (h.endowment.metal) metalTally[W.RESOURCE_META[h.endowment.metal].metal]++;
      if (h.endowment.gemProspect) gemProspectSet++;
    }
  }
  const mtnRate = mtnOre / Math.max(1, mtnHexes), hillRate = hillOre / Math.max(1, hillHexes);
  console.log(`  ore rate — mountains:${(mtnRate * 100).toFixed(0)}%  hills:${(hillRate * 100).toFixed(0)}%  elsewhere:${oreElsewhere}`);
  console.log(`  metal mix — tin:${metalTally.tin}  copper:${metalTally.copper}  iron:${metalTally.iron}`);
  ok('mountains have ore more than hills', mtnRate > hillRate, `${(mtnRate * 100).toFixed(0)}% > ${(hillRate * 100).toFixed(0)}%`);
  ok('hills have SOME ore (low chance)', hillOre > 0);
  ok('NO ore outside hills/mountains/grass (founder: grass = ultra-rare)', oreElsewhere === 0, oreElsewhere + ' violations');
  ok('grass ore is ULTRA-RARE (<4% of grass hexes)', grassHexes > 0 && grassOre / grassHexes < 0.04, `${grassOre}/${grassHexes}`);
  ok('grass ore rarer than hills', (grassOre / Math.max(1, grassHexes)) < hillRate, `${(100 * grassOre / Math.max(1, grassHexes)).toFixed(1)}% < ${(hillRate * 100).toFixed(0)}%`);
  ok('tin is the commonest metal', metalTally.tin > metalTally.copper && metalTally.tin >= metalTally.iron);
  ok('iron is rarest (or tied-rare)', metalTally.iron <= metalTally.copper);
  ok('every ore hex has a gem-prospect set', gemProspectSet === oreHexes, `${gemProspectSet}/${oreHexes}`);
}

console.log('\n── 5c. GEM-PROSPECT determinism (prospectable mine gem) ──');
{
  // the future-mine gem for a hex is deterministic and in the species list
  const g1 = W.gemProspectAt(SEED, 12, -5), g2 = W.gemProspectAt(SEED, 12, -5);
  ok('gemProspectAt stable', g1 === g2, g1 + ' vs ' + g2);
  ok('gemProspect is a known species', W.GEM_SPECIES.includes(g1), g1);
  // metalSpeciesAt is deterministic and only returns legal keys
  const m1 = W.metalSpeciesAt(SEED, 40, -12, 'mountains');
  const m2 = W.metalSpeciesAt(SEED, 40, -12, 'mountains');
  ok('metalSpeciesAt stable', m1 === m2);
  ok('metalSpeciesAt null off ore biomes', W.metalSpeciesAt(SEED, 1, 1, 'desert') === null);
}

console.log('\n── 6. STATE / SEED separation (world-state.json) ──');
{
  const st = JSON.parse(fs.readFileSync(path.join(__dirname, 'world-state.json'), 'utf8'));
  const keys = Object.keys(st.hexes);
  ok('world-state seed matches config', st.worldSeed === SEED);
  ok('7 hexes materialized (origin + 6)', keys.length === 7, keys.length + ' hexes');
  ok('origin (0,0) materialized', !!st.hexes['0,0']);
  // all 6 neighbors present
  const nb = W.neighbors(0, 0).map((n) => n.q + ',' + n.r);
  ok('all 6 neighbors materialized', nb.every((k) => !!st.hexes[k]), nb.join(' '));
  ok('origin has the founder claim', st.hexes['0,0'].claim && st.hexes['0,0'].claim.clan === 'starter');
  // founder 11-21: 'in the starting space i would have no buildings' — the tribe starts with NOTHING built.
  ok('origin starts with NO buildings (empty-map law)', !st.hexes['0,0'].camp);
  // STATE stores NO terrain — terrain must come from the seed only
  const originState = st.hexes['0,0'];
  ok('state stores no terrain/biome field', !originState.biome && !originState.sites && !originState.endowment);
}

console.log('\n── 7. LOCAL CELL LAYOUT (the city builder\'s cell→kind map; server+page agree) ──');
{
  // 50-cell layout, deterministic, camp at centre
  const lay = W.localCellLayout(SEED, 0, 0, true);
  ok('layout has 50 cells', lay.cells.length === 50, lay.cells.length);
  ok('camp sits at cell 0 when hasCamp', lay.cells[0].type === 'camp' && lay.campCell === 0);
  // wild + clear + camp = 50 (every cell accounted for)
  const wild = lay.cells.filter((c) => c.type === 'wild').length;
  const clear = lay.cells.filter((c) => c.type === 'clear').length;
  const camp = lay.cells.filter((c) => c.type === 'camp').length;
  ok('wild + clear + camp = 50', wild + clear + camp === 50, `${wild}+${clear}+${camp}`);
  // wild cell count == the hex's seeded wild-site count (layout places exactly the seed's sites)
  const seedSites = W.hexSeed(SEED, 0, 0).sites.length;
  ok('wild cells == seeded site count', wild === Math.min(seedSites, 49), `${wild} vs ${seedSites}`);
  ok('wildCells / clearCells lists match the cells', lay.wildCells.length === wild && lay.clearCells.length === clear);

  // DETERMINISTIC: same inputs → identical layout (byte-equal)
  const a = W.localCellLayout(SEED, 3, -2, false);
  const b = W.localCellLayout(SEED, 3, -2, false);
  ok('layout deterministic (same seed,q,r → identical)', JSON.stringify(a) === JSON.stringify(b));
  ok('no camp → cell 0 is NOT camp (clear or wild)', a.cells[0].type !== 'camp');

  // a wild cell carries its resource (for the clear-salvage target)
  const aWild = a.cells.find((c) => c.type === 'wild');
  if (aWild) ok('wild cell carries its resource + job', !!aWild.resource && !!aWild.job, aWild);
  else ok('wild cell carries its resource (hex had none — trivially ok)', true);
}

console.log(`\n════════════  ${pass} PASS / ${fail} FAIL  ════════════\n`);
process.exit(fail ? 1 : 0);
