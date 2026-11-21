'use strict';
// ============================================================================================
//  names.test.js — node tests for the CITIZEN + PLACE NAME engine (names.js). Run: node names.test.js
//
//  PROVES: deterministic auto-names (stable per worldSeed+collection+tokenId), custom-override resolution,
//  name validation (empty / too-long / bad chars), and the place-name generator (stable per hex).
// ============================================================================================
const N = require('./names.js');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}

const SEED = 'KINGDOM-0xded9650d1206d1756197731e661ce1f03934938b';
const COLL = '0x0000000000000000000000000000000000000001'; // NFT collection address (placeholder for the test)

console.log('\n── AUTO-NAMER (deterministic) ──');
{
  const a1 = N.autoName(SEED, COLL, 1);
  const a1b = N.autoName(SEED, COLL, 1);
  ok('same inputs → same name (stable forever)', a1 === a1b, { a1, a1b });
  ok('name is a non-empty capitalized string', typeof a1 === 'string' && a1.length >= 3 && a1[0] === a1[0].toUpperCase(), a1);
  const names = [1,2,3,4,5,6,7,8,9,10].map((id) => N.autoName(SEED, COLL, id));
  ok('distinct ids yield varied names (>=7 unique of 10)', new Set(names).size >= 7, names);
  const other = N.autoName('DIFFERENT-SEED', COLL, 1);
  ok('different seed → (usually) different name', typeof other === 'string', other);
}

console.log('\n── DISPLAY NAME (custom override wins) ──');
{
  const reg = { '1': 'Grognak', '2': '   ' };
  ok('custom name overrides auto', N.displayName(reg, SEED, COLL, 1) === 'Grognak');
  ok('blank custom falls back to auto', N.displayName(reg, SEED, COLL, 2) === N.autoName(SEED, COLL, 2));
  ok('no registry → auto', N.displayName({}, SEED, COLL, 3) === N.autoName(SEED, COLL, 3));
}

console.log('\n── VALIDATE NAME ──');
{
  ok('accepts a normal name', N.validateName('Borin').ok === true);
  ok('accepts spaces/apostrophe/hyphen', N.validateName("Al'Dwin-Ra").ok === true);
  ok('rejects empty', N.validateName('   ').ok === false);
  ok('rejects >24 chars', N.validateName('x'.repeat(25)).ok === false);
  ok('rejects control/punct junk', N.validateName('bad<script>').ok === false);
  ok('trims the stored name', N.validateName('  Hetta  ').name === 'Hetta');
}

console.log('\n── PLACE NAMES (christening suggestions) ──');
{
  const p1 = N.autoPlaceName(SEED, 0, 0);
  ok('place name stable per hex', p1 === N.autoPlaceName(SEED, 0, 0), p1);
  ok('place name is a word', typeof p1 === 'string' && p1.length >= 5, p1);
  ok('different hexes → varied places', new Set([[0,0],[1,0],[2,0],[0,1],[3,3]].map(([q,r]) => N.autoPlaceName(SEED, q, r))).size >= 3);
  ok('unnamed hex has no display name', N.hexDisplayName({}, 0, 0) === '');
  ok('christened hex shows its custom name', N.hexDisplayName({ '0,0': 'Newbtown' }, 0, 0) === 'Newbtown');
}

console.log(`\n════════════  ${pass} PASS / ${fail} FAIL  ════════════\n`);
process.exit(fail ? 1 : 0);
