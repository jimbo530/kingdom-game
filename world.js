'use strict';
// ============================================================================================
//  world.js — THE SEED ENGINE for the KINGDOM BUILDER endless world (surfaces 1-2 of the canon).
//
//  Pure, deterministic, node-testable. Given (worldSeed, q, r) it returns a hex's TERRAIN and its
//  RESOURCE ENDOWMENTS + WILD-BUILDING LAYOUT — the same answer forever (no Math.random anywhere;
//  everything derives from a seeded hash).
//
//  KEY CANON LAWS ENCODED HERE:
//   • ENDLESS WORLD — terrain "exists" everywhere for free (pure math on demand). STATE (claims, camps)
//     materializes per-hex on first touch (that's world-state.json, NOT this file). This file is the
//     seed-math layer: it renders viewsheds cheaply and never changes.
//   • AXIAL COORDS (q,r). POINTY-TOP hexes (see HEX_GEOMETRY note at bottom; map.html renders to match).
//   • RESOURCE DISTRIBUTION LAW (§4/§5): a TYPICAL hex carries 1-2 resource KINDS repeated across its
//     wild-building slots (monotone-but-deep). VARIETY (3+ kinds) is RARE. VARIETY+RICH is RAREST
//     (the jackpot/city-site hexes). BIOME GATES POSSIBILITY — each terrain has a possible-resource
//     table and the seed draws only from it (no fish in the desert).
//   • ORE & GEM GEOLOGY (§5): HILLS = low ore chance · MOUNTAINS = high ore + rare GEM VEINS ·
//     RIVERS = ALLUVIAL gems ONLY when a mountain is within ALLUVIAL_RANGE upstream-ish (adjacency proxy).
//   • NATURE'S PREBUILT WORKSHOPS (§4): wild buildings occupy building-hexes; 2 worker slots each; the
//     rest is clear ground (sleeps 2). TERRAIN SLOT-DENSITY: forest densest → grassland mid → desert
//     sparsest (fewer nature-occupied slots = more open camping room).
//   • 50 building-hexes per world hex (THE SLOT ARITHMETIC, §4).
//
//  USAGE (node + browser): module.exports (CJS) AND a global (window.World) for the browser pages.
// ============================================================================================

// ---- 50 building-hexes per world hex (canon: "each world hex has 50 building hexes in it") ----
const BUILDING_HEXES = 50;
const WILD_WORKER_SLOTS = 2;       // wild buildings = 2 worker slots each (canon)
const CLEAR_GROUND_SLEEPS = 2;     // every clear building hex sleeps 2 rough (canon tent-capacity ruling)

// ============================================================================================
//  DETERMINISTIC HASH — the whole engine's randomness source. A 32-bit mix (xmur3-style) seeded by
//  the worldSeed and the coords, then drawn via a mulberry32 PRNG. Stable forever on any machine/node.
// ============================================================================================
function hash32(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^= h >>> 16) >>> 0;
}
// a tiny seeded PRNG factory: give it a numeric seed, get a function → float in [0,1).
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// a per-hex, per-channel RNG: (seed, q, r, channel) → an independent deterministic stream. Using
// named channels keeps terrain/resource/layout draws from correlating (standard proc-gen hygiene).
function rngFor(worldSeed, q, r, channel) {
  return mulberry32(hash32(`${worldSeed}|${q}|${r}|${channel}`));
}

// ============================================================================================
//  BIOMES — the terrain field. A smooth-ish low-freq value-noise picks a biome per hex so biomes
//  cluster (forests next to forests) instead of salt-and-pepper. Mountains/rivers are rarer bands.
// ============================================================================================
const BIOMES = ['forest', 'hills', 'grassland', 'dry_grass', 'mountains', 'river', 'desert'];

const BIOME_META = {
  forest:    { label: 'Forest',     color: '#2f5a33', emoji: '\u{1F332}', slotDensity: 'dense'  },
  hills:     { label: 'Hills',      color: '#6b6a42', emoji: '⛰',    slotDensity: 'mid'    },
  grassland: { label: 'Grassland',  color: '#6f8f3f', emoji: '\u{1F33E}', slotDensity: 'mid'    },
  dry_grass: { label: 'Dry grass',  color: '#9c8f4a', emoji: '\u{1F33E}', slotDensity: 'mid'    },
  mountains: { label: 'Mountains',  color: '#7d7d85', emoji: '\u{1F3D4}', slotDensity: 'sparse' },
  river:     { label: 'River',      color: '#3f6f8f', emoji: '\u{1F30A}', slotDensity: 'mid'    },
  desert:    { label: 'Desert',     color: '#b89b5e', emoji: '\u{1F3DC}', slotDensity: 'sparse' },
};

// value-noise: hash a lattice of integer cells and bilinearly blend, so nearby hexes share biome bias.
function valueNoise(worldSeed, x, y, freq, channel) {
  const fx = x * freq, fy = y * freq;
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const tx = fx - x0, ty = fy - y0;
  const corner = (cx, cy) => (hash32(`${worldSeed}|${channel}|${cx}|${cy}`) >>> 0) / 4294967296;
  const s = (t) => t * t * (3 - 2 * t); // smoothstep
  const sx = s(tx), sy = s(ty);
  const a = corner(x0, y0), b = corner(x0 + 1, y0), c = corner(x0, y0 + 1), d = corner(x0 + 1, y0 + 1);
  return (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy;
}

// pick the biome for a hex. Two noise fields: an elevation field (desert↔mountain) and a moisture field
// (forest↔grass); rivers are a thin high-moisture/low-elevation band so they snake. Origin is pinned forest
// (the founder's starting hex = a rich forest clan start, canon West/forest).
function biomeAt(worldSeed, q, r) {
  if (q === 0 && r === 0) return 'forest';
  const elev = valueNoise(worldSeed, q, r, 0.14, 'elev');
  const moist = valueNoise(worldSeed, q, r, 0.17, 'moist');
  const riverN = valueNoise(worldSeed, q, r, 0.33, 'river');

  // rivers: a narrow band where the river-noise sits mid AND moisture is not bone-dry (they wind through).
  if (riverN > 0.47 && riverN < 0.53 && moist > 0.3) return 'river';

  if (elev > 0.80) return 'mountains';
  if (elev > 0.64) return 'hills';
  if (elev < 0.22 && moist < 0.4) return 'desert';

  if (moist > 0.62) return 'forest';
  if (moist > 0.40) return 'grassland';
  return 'dry_grass';
}

// ============================================================================================
//  RESOURCE TABLES — BIOME GATES POSSIBILITY. Each biome lists the resource kinds that can occur on it
//  (and only those). Weights bias which repeat in a typical hex. 'ore'/'gem'/'fish' are special-gated
//  below (geology) — they are NOT in these base tables so they can never leak into the wrong biome.
//  Resource keys map to the live job/food system (kingdom.config.json) where they overlap.
// ============================================================================================
const RESOURCE_META = {
  // key        label             job (for the LOCAL screen's job→site mapping)   emoji
  sticks:   { label: 'Stick grove',   job: 'gather',    emoji: '\u{1FAB5}' },
  logs:     { label: 'Timber stand',  job: 'gather',    emoji: '\u{1F332}' },
  grubs:    { label: 'Grub log',      job: 'forage',    emoji: '\u{1FAB1}' },
  mushrooms:{ label: 'Mushroom ring',  job: 'forage',   emoji: '\u{1F344}' },
  game:     { label: 'Game trail',     job: 'hunt',     emoji: '\u{1F98C}' },
  stone:    { label: 'Stone outcrop',  job: 'quarry',   emoji: '\u{1FAA8}' },
  roots:    { label: 'Root patch',     job: 'dig',      emoji: '\u{1F955}' },
  herbs:    { label: 'Herb thicket',   job: 'herb',     emoji: '\u{1F33F}' },
  grain:    { label: 'Wild grain',     job: 'gather',   emoji: '\u{1F33E}' },
  thatch:   { label: 'Reed stand',     job: 'gather',   emoji: '\u{1F33E}' },
  hides:    { label: 'Hunting ground', job: 'hunt',     emoji: '\u{1F3F9}' },
  hoppers:  { label: 'Hopper field',   job: 'hunt',     emoji: '\u{1F997}' },
  cactus:   { label: 'Cactus stand',   job: 'forage',   emoji: '\u{1F335}' },
  // ⭐ METAL ORE DEPOSITS (founder 11-21) — per-metal species, placed by geology (hills low, mountains high).
  //    A deposit site = a wild building (workable / clearable / developable-into-a-MINE, per canon).
  tin_ore:  { label: 'Tin deposit',    job: 'quarry',   emoji: '⚒', metal: 'tin'    },
  copper_ore:{ label: 'Copper deposit', job: 'quarry',  emoji: '⚒', metal: 'copper' },
  iron_ore: { label: 'Iron deposit',   job: 'quarry',   emoji: '⚒', metal: 'iron'   },
  gems:     { label: 'Gem vein',       job: 'quarry',   emoji: '\u{1F48E}' },
  alluvial: { label: 'Alluvial gravel',job: 'quarry',   emoji: '\u{1F48E}' }, // panning (LUCK) — river gems
  fish:     { label: 'Fishing hole',   job: 'forage',   emoji: '\u{1F41F}' },
};

// BIOME_RESOURCES: the possibility table (canon "areas would only have certain resources possible").
// weight = relative frequency when drawing the hex's common kind(s).
const BIOME_RESOURCES = {
  forest:    [['sticks', 5], ['logs', 4], ['grubs', 4], ['mushrooms', 3], ['game', 2], ['herbs', 2]],
  hills:     [['stone', 5], ['roots', 4], ['herbs', 2], ['game', 1]],
  // founder 11-21: "a stone pile can apear in a grass or dry grass area lower odds than hills or
  // mountains. a stone pile in grass land is rare" — stone enters the grass tables at LOW weight.
  grassland: [['grain', 5], ['thatch', 4], ['game', 2], ['herbs', 2], ['roots', 1]],
  dry_grass: [['hoppers', 5], ['thatch', 4], ['hides', 3], ['herbs', 1]],
  mountains: [['stone', 5], ['roots', 1]],
  river:     [['fish', 5], ['thatch', 4], ['grain', 2], ['herbs', 2]],
  desert:    [['cactus', 4], ['stone', 2], ['hides', 1]],
};

// ============================================================================================
//  GEOLOGY — ore / gems / alluvial, gated so they NEVER appear off their legal biomes (test-proven).
//   HILLS  → low ore chance (ORE_CHANCE.hills). no gems.
//   MOUNTAINS → high ore chance + rare gem veins (GEM_VEIN_CHANCE). the deep primary gem source.
//   RIVER → alluvial gems ONLY when a mountain lies within ALLUVIAL_RANGE (rivers carry gems downstream).
//  Everything else → zero ore/gem possibility.
//
//  ⭐ METAL ORE SPECIES (founder 11-21: "make the metal ores and be able to find them in generation"):
//     tin → copper → iron in ascending RARITY (tin commonest, iron rarest — the tech ladder's natural
//     scarcity; coin ladder TIN<COPPER). Mountains carry the richer/rarer metals more; hills trend tin.
//     The species is a deterministic draw per deposit (seed,q,r,slot) so a given hex's metal is stable.
//
//  ⭐ MINE GEM-PROSPECT (founder 11-21: "mines roll a GEM SPECIES at creation, seeded per-hex"): every ore
//     deposit carries a DETERMINISTIC future-gem species (derive from (seed,q,r)) — what a MINE built here
//     (future build) would hit as its gem lottery. Prospectable: the deposit already knows its gem.
// ============================================================================================
// founder 11-21: "a ore pile in grass land would be ultra rare" — grass biomes get an ultra-rare roll.
const ORE_CHANCE = { hills: 0.22, mountains: 0.70, grassland: 0.001, dry_grass: 0.001 };
// founder 11-21: "stone like 1% and ore like 0.1%" in grass country — stone = its own rare geo-roll.
const GRASS_STONE_CHANCE = 0.01;
const GEM_VEIN_CHANCE = 0.12;       // mountains only, per gem-geology §5
const ALLUVIAL_RANGE = 2;           // a river hex within this many hexes of a mountain gets alluvial gems
const ALLUVIAL_CHANCE = 0.30;       // chance the qualifying river hex actually shows a gravel bed

// metal species rarity weights, per biome (hills skew tin; mountains spread toward iron).
const METAL_WEIGHTS = {
  hills:     [['tin_ore', 7], ['copper_ore', 2], ['iron_ore', 1]],
  mountains: [['tin_ore', 5], ['copper_ore', 4], ['iron_ore', 3]],
  // founder 11-21: ultra-rare lowland veins — surface finds skew tin; no deep iron in grass (PROPOSED)
  grassland: [['tin_ore', 8], ['copper_ore', 2]],
  dry_grass: [['tin_ore', 8], ['copper_ore', 2]],
};
// the coin-ladder gem species a mine here would prospect (AME/EME/RUBY/DIA + the lower tiers).
const GEM_SPECIES = ['amethyst', 'emerald', 'ruby', 'diamond', 'topaz', 'sapphire', 'garnet'];
// pick the metal species for a deposit on this hex (deterministic).
function metalSpeciesAt(worldSeed, q, r, biome) {
  const table = METAL_WEIGHTS[biome];
  if (!table) return null;
  const rng = rngFor(worldSeed, q, r, 'metal');
  return weightedPick(table, rng());
}
// the deterministic future-gem species a mine built on this hex would roll (prospectable).
function gemProspectAt(worldSeed, q, r) {
  const rng = rngFor(worldSeed, q, r, 'gemprospect');
  return GEM_SPECIES[Math.floor(rng() * GEM_SPECIES.length)];
}

// axial hex distance
function hexDistance(aq, ar, bq, br) {
  const as = -aq - ar, bs = -bq - br;
  return (Math.abs(aq - bq) + Math.abs(ar - br) + Math.abs(as - bs)) / 2;
}
// is there a mountain within range of (q,r)? (pure seed-math lookup — no state)
function mountainWithin(worldSeed, q, r, range) {
  for (let dq = -range; dq <= range; dq++) {
    for (let dr = -range; dr <= range; dr++) {
      if (hexDistance(q, r, q + dq, r + dr) > range) continue;
      if (dq === 0 && dr === 0) continue;
      if (biomeAt(worldSeed, q + dq, r + dr) === 'mountains') return true;
    }
  }
  return false;
}

// ============================================================================================
//  WILD-BUILDING LAYOUT — nature's prebuilt workshops. How many of the 50 building-hexes nature
//  occupies, and with which resource sites. TERRAIN SLOT-DENSITY: forest densest, desert sparsest.
// ============================================================================================
// density → the range of OCCUPIED building-hexes (the rest = clear ground for camps).
// MIN-20 OPEN RULE (founder 2026-11-21): every hex keeps >=20 of 50 building-hexes clear —
// nature's occupancy caps at 30 even in the thickest forest, so clear-ground sleeping (2/space)
// gives ~40 rough sleepers anywhere. No hex ever turns a tribe away for want of bare earth.
const DENSITY_RANGE = {
  dense:  [22, 30],  // forest: nature crowds the slots (rich forage, tight camping) — capped by MIN-20
  mid:    [12, 22],  // grassland/hills/river/dry grass
  sparse: [4, 12],   // desert/mountains: nearly empty, room for the biggest caravans
};

// weighted pick from a [[key,weight],...] table using a 0..1 roll.
function weightedPick(table, roll) {
  const total = table.reduce((s, [, w]) => s + w, 0);
  let acc = roll * total;
  for (const [key, w] of table) { acc -= w; if (acc <= 0) return key; }
  return table[table.length - 1][0];
}

// ============================================================================================
//  THE RESOURCE DISTRIBUTION LAW — decide this hex's resource KINDS and richness.
//   • COMMON (typical): 1-2 kinds repeated. (~ VARIETY_COMMON share)
//   • RARE variety: 3+ kinds. (VARIETY_RARE share)
//   • RAREST variety+rich: 3+ kinds AND a richness multiplier (the jackpot/city sites).
//  Draws are from the biome's gated table; geology kinds (ore/gem/alluvial) are ADDED per geology.
// ============================================================================================
const P_VARIETY = 0.16;     // chance a hex has 3+ kinds (RARE) — tuned to canon "variety is rare"
const P_RICH_GIVEN_VARIETY = 0.22; // of those, the chance it's ALSO rich (RAREST — variety+rich)

function endowmentAt(worldSeed, q, r, biome) {
  const rng = rngFor(worldSeed, q, r, 'endow');
  const table = BIOME_RESOURCES[biome] || [];
  const kinds = {}; // key → count (how many wild-building sites of this kind)

  // --- variety tier ---
  const varietyRoll = rng();
  let targetKinds;
  let rich = false;
  if (varietyRoll < P_VARIETY) {
    rich = rng() < P_RICH_GIVEN_VARIETY;
    targetKinds = 3 + Math.floor(rng() * 2); // 3 or 4 kinds
  } else {
    targetKinds = 1 + Math.floor(rng() * 2); // 1 or 2 kinds (the monotone-but-deep typical hex)
  }
  targetKinds = Math.min(targetKinds, table.length || 1);

  // --- how many wild-building slots this hex gets (density by terrain) ---
  const density = BIOME_META[biome].slotDensity;
  const [lo, hi] = DENSITY_RANGE[density];
  let occupied = lo + Math.floor(rng() * (hi - lo + 1));
  occupied = Math.min(occupied, BUILDING_HEXES);

  // --- pick the KINDS (distinct) from the gated table ---
  const chosen = [];
  const pool = table.slice();
  for (let i = 0; i < targetKinds && pool.length; i++) {
    const key = weightedPick(pool, rng());
    chosen.push(key);
    const idx = pool.findIndex(([k]) => k === key);
    if (idx >= 0) pool.splice(idx, 1);
  }
  if (!chosen.length && table.length) chosen.push(table[0][0]);
  // FOREST GUARANTEE (founder 11-21: "there should be places to collect logs... logs are for
  // building and sticks would be for fuel so more sticks places than log places"): every forest
  // carries deadfall AND timber — sticks + logs always present, sticks FIRST (dominant kind, so
  // stick sites outnumber log sites via the first-kind distribution bias).
  if (biome === 'forest') {
    if (!chosen.includes('logs')) chosen.push('logs');
    if (!chosen.includes('sticks')) chosen.unshift('sticks');
    else if (chosen[0] !== 'sticks') { chosen.splice(chosen.indexOf('sticks'), 1); chosen.unshift('sticks'); }
  }

  // --- GEOLOGY: add metal-ore / gems / alluvial where legal (these ADD a kind + sites) ---
  const geoRng = rngFor(worldSeed, q, r, 'geo');
  let metal = null;
  if (biome === 'hills' && geoRng() < ORE_CHANCE.hills) metal = metalSpeciesAt(worldSeed, q, r, biome);
  // grass-country geology (founder 11-21: stone ~1%, ore ~0.1%) — both as rare geo-rolls
  if (biome === 'grassland' || biome === 'dry_grass') {
    if (geoRng() < GRASS_STONE_CHANCE) chosen.push('stone');
    if (geoRng() < ORE_CHANCE[biome]) metal = metalSpeciesAt(worldSeed, q, r, biome);
  }
  if (biome === 'mountains') {
    if (geoRng() < ORE_CHANCE.mountains) metal = metalSpeciesAt(worldSeed, q, r, biome);
    if (geoRng() < GEM_VEIN_CHANCE) chosen.push('gems');
  }
  if (metal) chosen.push(metal);
  if (biome === 'river' && geoRng() < ALLUVIAL_CHANCE && mountainWithin(worldSeed, q, r, ALLUVIAL_RANGE)) {
    chosen.push('alluvial');
  }

  // --- DISTRIBUTE the occupied slots across the chosen kinds (repetition = the monotone depth) ---
  // the FIRST kind dominates (repeated across most slots); later kinds get fewer sites. richness
  // multiplier fattens total site count on the jackpot hexes.
  const richMult = rich ? 1.6 : 1.0;
  const slots = Math.max(chosen.length, Math.round(occupied * richMult));
  const effSlots = Math.min(slots, BUILDING_HEXES);
  for (const k of chosen) kinds[k] = 0;
  for (let i = 0; i < effSlots; i++) {
    // bias toward the first kind (dominant), tail-off for the rest
    const biasRng = rngFor(worldSeed, q, r, 'dist' + i);
    const pick = chosen[Math.min(chosen.length - 1, Math.floor(Math.pow(biasRng(), 1.7) * chosen.length))];
    kinds[pick] = (kinds[pick] || 0) + 1;
  }

  const totalSites = Object.values(kinds).reduce((s, n) => s + n, 0);
  const hasOre = chosen.some((k) => k === 'tin_ore' || k === 'copper_ore' || k === 'iron_ore');
  return {
    kinds,                         // { resourceKey: siteCount }
    kindCount: chosen.length,
    // variety = rolled kinds beyond the biome's forced baseline (forest's sticks+logs don't count as variety)
    variety: chosen.length >= (biome === 'forest' ? 4 : 3),   // RARE
    rich,                          // RAREST (only meaningful with variety)
    jackpot: chosen.length >= (biome === 'forest' ? 4 : 3) && rich,
    totalWildSites: totalSites,    // how many of the 50 building-hexes nature occupies
    clearGround: Math.max(0, BUILDING_HEXES - totalSites), // open hexes for camps (each sleeps 2)
    metal: metal || null,          // the metal-ore species present (tin/copper/iron) or null
    // the deterministic future-gem a MINE built on an ore deposit here would prospect (only meaningful if hasOre)
    gemProspect: hasOre ? gemProspectAt(worldSeed, q, r) : null,
  };
}

// ============================================================================================
//  PUBLIC API
// ============================================================================================

// hexSeed(worldSeed, q, r) → the full, stable, display-ready terrain + endowment for ONE hex.
// This is pure seed-math — it says what COULD be there. STATE (who claimed it, camps) lives in
// world-state.json and is layered on top by the server/pages, never here.
function hexSeed(worldSeed, q, r) {
  const biome = biomeAt(worldSeed, q, r);
  const meta = BIOME_META[biome];
  const endow = endowmentAt(worldSeed, q, r, biome);

  // build the flat site list (for the LOCAL screen): one entry per wild-building site.
  const sites = [];
  for (const [key, n] of Object.entries(endow.kinds)) {
    const rm = RESOURCE_META[key] || { label: key, job: 'gather', emoji: '❓' };
    const isOre = key === 'tin_ore' || key === 'copper_ore' || key === 'iron_ore';
    for (let i = 0; i < n; i++) {
      const site = { resource: key, label: rm.label, job: rm.job, emoji: rm.emoji, workerSlots: WILD_WORKER_SLOTS };
      if (isOre) { site.metal = rm.metal; site.gemProspect = endow.gemProspect; } // deposit → future-mine gem
      sites.push(site);
    }
  }

  return {
    q, r, biome,
    label: meta.label,
    color: meta.color,
    emoji: meta.emoji,
    slotDensity: meta.slotDensity,
    buildingHexes: BUILDING_HEXES,
    endowment: endow,       // { kinds, kindCount, variety, rich, jackpot, totalWildSites, clearGround }
    sites,                  // [{resource,label,job,emoji,workerSlots}] — one per wild building
    clearGround: endow.clearGround,
    clearGroundSleeps: endow.clearGround * CLEAR_GROUND_SLEEPS,
  };
}

// viewshed(worldSeed, centerQ, centerR, radius) → every hex seed within `radius` rings (for the map).
function viewshed(worldSeed, centerQ, centerR, radius) {
  const out = [];
  for (let dq = -radius; dq <= radius; dq++) {
    for (let dr = -radius; dr <= radius; dr++) {
      if (hexDistance(centerQ, centerR, centerQ + dq, centerR + dr) > radius) continue;
      out.push(hexSeed(worldSeed, centerQ + dq, centerR + dr));
    }
  }
  return out;
}

// neighbors of a hex (axial, pointy-top 6-neighborhood) — used to materialize origin + 6 at init.
const AXIAL_DIRS = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
function neighbors(q, r) { return AXIAL_DIRS.map(([dq, dr]) => ({ q: q + dq, r: r + dr })); }

// ============================================================================================
//  LOCAL CELL LAYOUT — the authoritative map from the 50 building-hex CELL INDICES to their content
//  (wild site / camp-centre / clear ground). THE CITY BUILDER needs the server + the local page to AGREE
//  on which cell is CLEAR (buildable) vs WILD (clearable) vs the camp centre — so this is the single
//  source of truth both consume (local.js renders it; serve-live.cjs resolves a clicked cell's kind +
//  the salvage target for a clear). Deterministic from (worldSeed,q,r): a seeded Fisher-Yates scatters
//  the hex's wild sites across cells 1..49, the camp (if any) sits at cell 0, the rest is clear ground.
//
//  cellSpiral(count) = the SAME spiral of 50 axial building-hex cells the page draws (center-out rings).
//  localCellLayout(worldSeed, q, r, hasCamp) → {
//     cells: [{ cell, type:'camp'|'wild'|'clear', resource?, label?, job?, emoji?, metal?, gemProspect? }],
//     wildCells:[idx...], clearCells:[idx...], campCell:0|null
//   }
//  NOTE: the content LIST (which wild sites exist) is pure seed-math (hexSeed); this only decides WHERE
//  each lands on the 50-grid. Built structures (world-state) are overlaid by the caller on clear cells.
// ============================================================================================
function cellSpiral(count) {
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
function localCellLayout(worldSeed, q, r, hasCamp) {
  const seedHex = hexSeed(worldSeed, q, r);
  const n = BUILDING_HEXES;
  // flatten wild sites into a list (one entry per site instance, matching hexSeed.sites order)
  const wildSites = seedHex.sites.map((s) => ({
    type: 'wild', resource: s.resource, label: s.label, job: s.job, emoji: s.emoji,
    metal: s.metal || null, gemProspect: s.gemProspect || null,
  }));
  // seeded shuffle of cells 1..n-1 (cell 0 reserved for the camp centre) — IDENTICAL to local.js's draw.
  let shuffleState = ((q * 374761393 + r * 668265263) ^ 0x5bf03635) >>> 0;
  const srand = () => {
    shuffleState ^= shuffleState << 13; shuffleState >>>= 0;
    shuffleState ^= shuffleState >> 17;
    shuffleState ^= shuffleState << 5; shuffleState >>>= 0;
    return shuffleState / 4294967296;
  };
  const order = [];
  for (let i = 1; i < n; i++) order.push(i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(srand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const cells = new Array(n).fill(null).map((_, i) => ({ cell: i, type: 'clear' }));
  let wi = 0;
  for (const idx of order) {
    if (wi >= wildSites.length) break;
    cells[idx] = { cell: idx, ...wildSites[wi++] };
  }
  if (hasCamp) cells[0] = { cell: 0, type: 'camp' };
  const wildCells = cells.filter((c) => c.type === 'wild').map((c) => c.cell);
  const clearCells = cells.filter((c) => c.type === 'clear').map((c) => c.cell);
  return { cells, wildCells, clearCells, campCell: hasCamp ? 0 : null };
}

// ============================================================================================
//  HEX_GEOMETRY — the one geometry choice, documented so the renderer (map.html) matches exactly.
//  POINTY-TOP, axial (q,r). Pixel center for a pointy-top hex of `size` (center-to-corner):
//     x = size * sqrt(3) * (q + r/2)
//     y = size * 3/2 * r
//  The map renders with these formulas; changing them here changes the render, nothing in the math.
// ============================================================================================
const HEX_GEOMETRY = { orientation: 'pointy-top', coords: 'axial-qr' };
function hexToPixel(q, r, size) {
  return { x: size * Math.sqrt(3) * (q + r / 2), y: size * (3 / 2) * r };
}

const API = {
  BUILDING_HEXES, WILD_WORKER_SLOTS, CLEAR_GROUND_SLEEPS,
  BIOMES, BIOME_META, RESOURCE_META, BIOME_RESOURCES,
  ORE_CHANCE, GEM_VEIN_CHANCE, ALLUVIAL_RANGE, METAL_WEIGHTS, GEM_SPECIES,
  hash32, rngFor, biomeAt, endowmentAt, metalSpeciesAt, gemProspectAt,
  hexSeed, viewshed, neighbors, hexDistance,
  cellSpiral, localCellLayout,
  HEX_GEOMETRY, hexToPixel,
};

// CJS export (node) + browser global (window.World)
if (typeof module !== 'undefined' && module.exports) module.exports = API;
if (typeof window !== 'undefined') window.World = API;
