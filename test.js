// node test.js — proves the v0.2 opening: subsistence crew -> fire (2 days) -> spear -> hunt -> tent,
// plus cook/merge/feed and the fed-to-work law. No browser needed.
const g = require('./game.js');
let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; } else { fail++; console.log('FAIL: ' + msg); } }

const S = g.newGame();

// day-1 default plan: 6 glean + 4 gathering = all 10 assigned
ok(g.assigned(S) === 10, 'default plan assigns all 10');
ok(S.assignment.glean === 6, 'six on food per the subsistence-crew law');

// hunters are spear-gated from the start
ok(g.setAssignment(S, 'hunt', 1) === false, 'hunting refused with no spears');

// --- DAY 1: 6 glean (10 food), 3 sticks, 1 stone — the day's catch IS dinner ---
g.nextDay(S);
ok(S.day === 2, 'day advanced');
ok(S.active === 10, 'everyone ate from the day\'s gleaning');
ok(S.materials.stick === 3 && S.materials.stone === 1, 'day 1: 3 sticks + 1 stone gathered');
ok(g.canBuild(S, 'fire') === false, 'fire not buildable after day 1 (needs 3 stone + 5 stick)');
ok(g.totalRawFood(S) === 0, 'granary breaks even at subsistence (10 gleaned, 10 eaten)');

// --- DAY 2: reassign the haul (2 sticks + 2 stones) to complete the fire ---
g.setAssignment(S, 'stick', 2);
g.setAssignment(S, 'stone', 2);
g.nextDay(S);
ok(S.materials.stick >= 5 && S.materials.stone >= 3, 'day 2: fire materials complete');
ok(g.canBuild(S, 'fire') === true, 'fire pit buildable on day 2 — the ruled 2-day opening');
ok(g.build(S, 'fire') === true, 'fire pit raised');
ok(S.fire === true && g.canBuild(S, 'fire') === false, 'fire is one-time');

// cooking needs fire AND fuel
for (let i = 0; i < 3; i++) g.gather(S, 'west');
S.materials.stick = 2;
ok(g.cook(S, 'grub') === true, 'cooking works with fire + fuel');
ok(S.materials.stick === 1, 'cooking burned 1 stick of fuel');
ok(g.count(S, 'grub', 'dish', 0) === 1, 'crude Grub Soup in the pot');

// no-fuel cook refused
S.materials.stick = 0;
for (let i = 0; i < 3; i++) g.gather(S, 'west');
ok(g.cook(S, 'grub') === false, 'cooking refused without fuel');
S.materials.stick = 2;

// raws never merge; dishes do
ok(g.merge(S, 'grub', 'raw', 0) === false, 'raw grubs refuse to merge');
g.cook(S, 'grub');
for (let i = 0; i < 6; i++) g.gather(S, 'west');
g.cook(S, 'grub');
ok(g.count(S, 'grub', 'dish', 0) === 3, 'three crude soups');
ok(g.merge(S, 'grub', 'dish', 0) === true, '3 crude soups -> 1 shoddy');
ok(g.itemValueTin('dish', 1) === 9, 'shoddy soup carries 9 TIN');

// champion growth meals + cap
g.feed(S, 'grub', 'dish', 1);
ok(S.champion.backingTin === 9 && S.champion.mealsToday === 1, 'champion ate the shoddy soup: +9 TIN');
for (let i = 0; i < 8; i++) g.gather(S, 'west');
for (let i = 0; i < 4; i++) g.feed(S, 'grub', 'raw', 0);
ok(S.champion.mealsToday === 5, 'at the 5-meal cap');
ok(g.feed(S, 'grub', 'raw', 0) === false, 'sixth growth meal refused');
ok(Math.abs(g.level(S) - S.champion.backingTin / 10000) < 1e-12, 'level = backing / 10,000 TIN');

// spears unlock hunting; tents shelter 4
S.materials.stick += 1; S.materials.stone += 1;
ok(g.build(S, 'spear') === true, 'spear crafted');
ok(S.spears === 1, 'one spear in camp');
g.setAssignment(S, 'stick', 1); // free a slot for the hunter
ok(g.setAssignment(S, 'hunt', 1) === true, 'one hunter allowed per spear');
S.materials.stick += 6; S.materials.hide += 4;
ok(g.build(S, 'tent') === true, 'tent raised');
ok(g.sheltered(S) === 4, 'one tent shelters 4 of 10');

// hunger law: nobody gleans -> nobody eats -> nobody works the day after
const T = g.newGame();
g.setAssignment(T, 'glean', 0);
g.setAssignment(T, 'stick', 4);
g.setAssignment(T, 'stone', 4);
g.setAssignment(T, 'thatch', 2);
g.nextDay(T); // all hands hauled, nothing gleaned, granary empty
ok(T.active === 0, 'unfed tribe: 0 able workers tomorrow');
const sticksT = T.materials.stick;
g.nextDay(T);
ok(T.materials.stick === sticksT, 'hungry tribe produced nothing');

console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
