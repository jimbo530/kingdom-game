// KINGDOM BUILDER — crude game v0.2 — pure logic (runs in browser AND node)
// THE RULED OPENING (foundation doc 2026-11-20): tribe of 10 · subsistence-crew law (6 glean to
// feed 10 → ~4 spare hands) · baseline 1 material/worker/day, hunting slower (0.5 hide/day, spear-
// gated) · fire pit = 3 stone + 5 sticks (≈2 days of spare labor) · cooking needs the fire and burns
// 1 stick fuel per pot (fuel always additional) · tents = 6 sticks + 4 hides, sleep 4 · raws never
// merge, dishes climb the 9-tier ladder · champion eats up to 5 meals/day, backing = power.
// All local/simulated — no chain, no money.

const TIERS = [
  { name: 'crude',       color: '#8d7b6c' },
  { name: 'shoddy',      color: '#a89a7e' },
  { name: 'poor',        color: '#b0b0b0' },
  { name: 'average',     color: '#7fa56f' },
  { name: 'good',        color: '#5f9ea0' },
  { name: 'fine',        color: '#6a7fc1' },
  { name: 'great',       color: '#9b6ac1' },
  { name: 'exceptional', color: '#c16a9b' },
  { name: 'masterwork',  color: '#d4af37' },
];

const FOODS = {
  grub:  { name: 'Grub',       emoji: '\u{1F41B}', dish: 'Grub Soup',    dishEmoji: '\u{1F372}', stat: 'STR' },
  root:  { name: 'Wild Root',  emoji: '\u{1F955}', dish: 'Root Stew',    dishEmoji: '\u{1F963}', stat: 'CON' },
  grain: { name: 'Wild Grain', emoji: '\u{1F33E}', dish: 'Bread',        dishEmoji: '\u{1F35E}', stat: 'INT' },
  hopper:{ name: 'Hopper',     emoji: '\u{1F997}', dish: 'Roast Hopper', dishEmoji: '\u{1F356}', stat: 'DEX' },
};

const AREAS = {
  west:  { name: 'Westwood',   terrain: 'forest',    food: 'grub',   material: 'stick',  deco: '\u{1F332}' },
  north: { name: 'Northhills', terrain: 'hills',     food: 'root',   material: 'stone',  deco: '⛰️' },
  east:  { name: 'Eastfield',  terrain: 'grassland', food: 'grain',  material: 'thatch', deco: '\u{1F33F}' },
  south: { name: 'Southreach', terrain: 'dry grass', food: 'hopper', material: 'hide',   deco: '\u{1F335}' },
};

const MATERIALS = {
  stick:  { name: 'Stick',  emoji: '\u{1FAB5}' },
  stone:  { name: 'Stone',  emoji: '\u{1FAA8}' },
  thatch: { name: 'Thatch', emoji: '\u{1F33E}' },
  hide:   { name: 'Hide',   emoji: '\u{1F9F6}' },
};

// Jobs: glean feeds the tribe; others gather materials. Hunt is skilled + spear-gated.
const JOBS = {
  glean: { name: 'Glean food',    rate: 5 / 3, out: 'food' },   // 6 gleaners feed 10 exactly
  stick: { name: 'Gather sticks', rate: 1,     out: 'stick' },
  stone: { name: 'Gather stones', rate: 1,     out: 'stone' },
  thatch:{ name: 'Cut thatch',    rate: 1,     out: 'thatch' },
  hunt:  { name: 'Hunt (spear)',  rate: 0.5,   out: 'hide' },   // skilled: slower, needs a spear each
};

const PROJECTS = {
  fire:  { name: 'Fire pit',    emoji: '\u{1F525}', cost: { stone: 3, stick: 5 }, repeat: false },
  spear: { name: 'Stick spear', emoji: '\u{1F531}', cost: { stick: 1, stone: 1 }, repeat: true  },
  tent:  { name: 'Crude tent',  emoji: '\u{26FA}',  cost: { stick: 6, hide: 4 },  repeat: true  },
};

const TRIBE_SIZE = 10;
const TENT_SLEEPS = 4;
const MERGE_N = 3;
const COOK_N = 3;
const COOK_FUEL = 1;            // sticks per pot — fuel is always additional
const MEAL_CAP = 5;
const PEASANT_BASE_TIN = 10000; // $0.10 at 1 TIN = $0.00001

function key(foodId, kind, tier) { return foodId + ':' + kind + ':' + tier; }
function itemValueTin(kind, tier) { return kind === 'raw' ? 1 : Math.pow(MERGE_N, tier + 1); }
function itemLabel(foodId, kind, tier) {
  const f = FOODS[foodId];
  return kind === 'raw' ? f.name : (TIERS[tier].name + ' ' + f.dish);
}

function newGame() {
  return {
    day: 1,
    granary: {},                 // { "foodId:kind:tier": count } — the tribe's shared food
    gleanPool: 0,                // fractional accumulation (6 gleaners × 5/3 = exactly 10/day)
    gleanIdx: 0,                 // round-robin food variety on extraction
    materials: { stick: 0, stone: 0, thatch: 0, hide: 0 },
    fire: false,
    spears: 0,
    tents: 0,
    assignment: { glean: 6, stick: 3, stone: 1, thatch: 0, hunt: 0 }, // day-1 plan: food floor + fire haul
    active: TRIBE_SIZE,          // workers who ate yesterday (all fed on arrival)
    champion: { backingTin: 0, mealsToday: 0 },
    log: ['Day 1. Ten souls, empty land, no fire. Six must glean or the tribe starves; the spare hands haul for the fire pit.'],
  };
}

function count(state, foodId, kind, tier) { return state.granary[key(foodId, kind, tier)] || 0; }

function add(state, foodId, kind, tier, n) {
  const k = key(foodId, kind, tier);
  state.granary[k] = (state.granary[k] || 0) + n;
  if (state.granary[k] <= 0) delete state.granary[k];
}

function totalRawFood(state) {
  let t = 0;
  for (const f of Object.keys(FOODS)) t += count(state, f, 'raw', 0);
  return t;
}

function assigned(state) {
  return Object.values(state.assignment).reduce((a, b) => a + b, 0);
}

function setAssignment(state, job, n) {
  if (!(job in JOBS) || n < 0) return false;
  const others = assigned(state) - state.assignment[job];
  if (others + n > TRIBE_SIZE) return false;
  if (job === 'hunt' && n > state.spears) { state.log.push('Hunters need spears — craft more.'); return false; }
  state.assignment[job] = n;
  return true;
}

function gather(state, areaId) { // manual gleaning click — active play on top of assignments
  const area = AREAS[areaId];
  if (!area) return false;
  add(state, area.food, 'raw', 0, 1);
  state.log.push('You glean a ' + FOODS[area.food].name + ' in ' + area.name + '.');
  return true;
}

function canBuild(state, projectId) {
  const p = PROJECTS[projectId];
  if (!p) return false;
  if (projectId === 'fire' && state.fire) return false;
  return Object.entries(p.cost).every(([m, n]) => state.materials[m] >= n);
}

function build(state, projectId) {
  const p = PROJECTS[projectId];
  if (!canBuild(state, projectId)) { state.log.push('Not enough materials for the ' + (p ? p.name : projectId) + '.'); return false; }
  for (const [m, n] of Object.entries(p.cost)) state.materials[m] -= n;
  if (projectId === 'fire') { state.fire = true; state.log.push('\u{1F525} The fire pit is raised! The tribe can cook now (1 stick of fuel per pot).'); }
  if (projectId === 'spear') { state.spears++; state.log.push('\u{1F531} A stick spear is ready — a hunter can work Southreach (spears: ' + state.spears + ').'); }
  if (projectId === 'tent') { state.tents++; state.log.push('\u{26FA} A crude tent stands — sleeps ' + TENT_SLEEPS + ' (' + sheltered(state) + '/' + TRIBE_SIZE + ' sheltered).'); }
  return true;
}

function sheltered(state) { return Math.min(TRIBE_SIZE, state.tents * TENT_SLEEPS); }

function cook(state, foodId) {
  if (!state.fire) { state.log.push('No fire — raise the fire pit before cooking.'); return false; }
  if (!FOODS[foodId]) return false;
  if (count(state, foodId, 'raw', 0) < COOK_N) { state.log.push('Need ' + COOK_N + ' raw ' + FOODS[foodId].name + 's to cook.'); return false; }
  if (state.materials.stick < COOK_FUEL) { state.log.push('No fuel — cooking burns ' + COOK_FUEL + ' stick per pot.'); return false; }
  state.materials.stick -= COOK_FUEL;
  add(state, foodId, 'raw', 0, -COOK_N);
  add(state, foodId, 'dish', 0, 1);
  state.log.push(COOK_N + ' ' + FOODS[foodId].name + 's + ' + COOK_FUEL + ' stick of fuel → 1 crude ' + FOODS[foodId].dish + '.');
  return true;
}

function merge(state, foodId, kind, tier) {
  if (kind !== 'dish') { state.log.push("Raw food doesn't merge — cook it first."); return false; }
  if (tier >= TIERS.length - 1) { state.log.push('Masterwork is the top tier.'); return false; }
  if (count(state, foodId, 'dish', tier) < MERGE_N) { state.log.push('Need ' + MERGE_N + ' ' + TIERS[tier].name + ' to merge.'); return false; }
  add(state, foodId, 'dish', tier, -MERGE_N);
  add(state, foodId, 'dish', tier + 1, 1);
  state.log.push(MERGE_N + ' ' + TIERS[tier].name + ' ' + FOODS[foodId].dish + 's locked into 1 ' + TIERS[tier + 1].name + '.');
  return true;
}

function feed(state, foodId, kind, tier) { // champion growth meals
  if (state.champion.mealsToday >= MEAL_CAP) { state.log.push('Your champion is full — ' + MEAL_CAP + ' meals a day.'); return false; }
  if (count(state, foodId, kind, tier) < 1) return false;
  add(state, foodId, kind, tier, -1);
  const v = itemValueTin(kind, tier);
  state.champion.backingTin += v;
  state.champion.mealsToday++;
  state.log.push('Champion eats a ' + itemLabel(foodId, kind, tier) + ': +' + v + ' TIN backing (meal ' + state.champion.mealsToday + '/' + MEAL_CAP + ').');
  return true;
}

function nextDay(state) {
  // 1) PRODUCTION — only workers who ate yesterday work today, capped by assignment
  let hands = Math.min(state.active, assigned(state));
  const report = [];
  for (const [job, n] of Object.entries(state.assignment)) {
    const working = Math.min(n, hands);
    hands -= working;
    if (!working) continue;
    const def = JOBS[job];
    if (def.out === 'food') {
      state.gleanPool += def.rate * working; // one shared pool — 6 gleaners = exactly 10 meals/day
      report.push(working + ' gleaning');
    } else {
      state.materials[def.out] += def.rate * working;
      report.push(working + ' on ' + def.out + 's');
    }
  }
  {
    const foods = Object.keys(FOODS);
    let whole = Math.floor(state.gleanPool + 1e-9);
    state.gleanPool -= whole;
    while (whole-- > 0) { // variety via round-robin
      add(state, foods[state.gleanIdx % foods.length], 'raw', 0, 1);
      state.gleanIdx++;
    }
  }
  for (const m of Object.keys(state.materials)) state.materials[m] = Math.round(state.materials[m] * 100) / 100;

  // 2) FEEDING — everyone eats 1 raw meal from the granary (cheapest first); unfed can't work tomorrow
  let fed = 0;
  for (let i = 0; i < TRIBE_SIZE; i++) {
    const f = Object.keys(FOODS).find(x => count(state, x, 'raw', 0) >= 1);
    if (f) { add(state, f, 'raw', 0, -1); fed++; }
  }
  state.active = fed;
  const line = 'Day ' + state.day + ': ' + (report.join(', ') || 'nobody assigned') + ' · ' + fed + '/' + TRIBE_SIZE + ' ate.';
  state.log.push(fed < TRIBE_SIZE ? line + ' ⚠️ The hungry cannot work tomorrow.' : line);

  state.champion.mealsToday = 0;
  state.day++;
  state.log.push('Day ' + state.day + ' dawns.' + (state.fire ? '' : ' Still no fire.'));
  return state;
}

function level(state) { return state.champion.backingTin / PEASANT_BASE_TIN; }

if (typeof module !== 'undefined') {
  module.exports = { TIERS, FOODS, AREAS, MATERIALS, JOBS, PROJECTS, TRIBE_SIZE, TENT_SLEEPS,
    MERGE_N, COOK_N, COOK_FUEL, MEAL_CAP, PEASANT_BASE_TIN,
    key, itemValueTin, itemLabel, newGame, count, add, totalRawFood, assigned, setAssignment,
    gather, canBuild, build, sheltered, cook, merge, feed, nextDay, level };
}
