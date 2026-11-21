'use strict';
// ============================================================================================
//  names.js — CITIZEN NAMES (founder 11-21: "we can have an auto namer and to also let people name
//  citezens"). Two layers:
//    • AUTO-NAMER — a deterministic name per citizen, seeded from worldSeed + collection + tokenId, so
//      every citizen has a stable tribal/earthy name FOREVER with zero storage (pure math; same inputs →
//      same name on every surface + the chronicle). Style FLAGGED PROPOSED for founder canon.
//    • CUSTOM OVERRIDE — the owner may rename a citizen; the custom name is stored in world-state
//      (names registry, {tokenId: "Name"}) and overrides the auto-name. autoName() is the fallback.
//
//  Pure + node-testable; CJS export + window.Names for the browser. No I/O here (the registry is passed in).
// ============================================================================================

// ⭐ PROPOSED name style (founder-canon pending): a small syllable table, ~40 parts, tribal/earthy.
//   A name = PREFIX + MIDDLE? + SUFFIX, chosen by the seeded hash. Two-syllable most of the time,
//   an occasional three-syllable for texture. Examples it yields: Borin, Hetta, Dunmar, Orsa, Kelvan.
const PREFIX = ['Bor', 'Het', 'Dun', 'Ors', 'Kel', 'Tar', 'Mag', 'Ven', 'Hal', 'Gor', 'Ash', 'Rok', 'Fen', 'Lur', 'Bran', 'Sel', 'Tov', 'Dre', 'Wul', 'Kar'];
const MIDDLE = ['a', 'e', 'o', 'u', 'ia', 'en', 'ar', 'or']; // optional connective
const SUFFIX = ['in', 'ta', 'mar', 'sa', 'van', 'ric', 'da', 'gan', 'eth', 'wyn', 'dor', 'la', 'muk', 'ves', 'nar', 'is', 'old', 'ry', 'un', 'ka'];

// FNV-1a 32-bit — a tiny, dependency-free, stable string hash (same everywhere).
function hash32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

// the deterministic AUTO name for a citizen. seed = worldSeed (+ collection ties it to this clan's NFTs).
function autoName(worldSeed, collection, tokenId) {
  const h = hash32(String(worldSeed) + '|' + String(collection || '') + '|' + String(tokenId));
  const p = PREFIX[h % PREFIX.length];
  const useMiddle = ((h >>> 8) & 3) === 0;           // ~25% get a connective syllable (three-syllable feel)
  const m = useMiddle ? MIDDLE[(h >>> 5) % MIDDLE.length] : '';
  const s = SUFFIX[(h >>> 11) % SUFFIX.length];
  const raw = p + m + s;
  return raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase();
}

// resolve the DISPLAY name: a custom override (registry) wins; else the auto name.
//   registry = { [tokenId]: "Custom Name" } (from world-state.names). Returns the string to show.
function displayName(registry, worldSeed, collection, tokenId) {
  const custom = registry && registry[String(tokenId)];
  if (custom && String(custom).trim()) return String(custom).trim();
  return autoName(worldSeed, collection, tokenId);
}

// ⭐ PLACE NAMES (founder 11-21 "if a town gets enough buildings it needs a name") — a deterministic
//   auto-suggestion for a HEX, flavored for settlements: ROOT + TAIL (Bramblestead, Stonereach, …).
//   Seeded by worldSeed + q,r so a given hex always suggests the same name. Style FLAGGED PROPOSED.
const PLACE_ROOT = ['Bramble', 'Stone', 'Oak', 'Fern', 'Ash', 'Thorn', 'Mire', 'Elder', 'Rook', 'Hollow', 'Grey', 'Fox', 'Wind', 'Moss', 'Crag', 'Bright', 'Deep', 'Raven', 'Willow', 'Frost'];
const PLACE_TAIL = ['stead', 'reach', 'hollow', 'ford', 'barrow', 'gate', 'mere', 'wick', 'hold', 'crest', 'vale', 'bury', 'march', 'fall', 'haven', 'rest'];
function autoPlaceName(worldSeed, q, r) {
  const h = hash32(String(worldSeed) + '|hex|' + q + ',' + r);
  const root = PLACE_ROOT[h % PLACE_ROOT.length];
  const tail = PLACE_TAIL[(h >>> 9) % PLACE_TAIL.length];
  return root + tail;
}
// the DISPLAY name for a hex: custom override (registry {"q,r":"Name"}) wins; else '' (unnamed until christened).
function hexDisplayName(hexNames, q, r) {
  const custom = hexNames && hexNames[q + ',' + r];
  return (custom && String(custom).trim()) ? String(custom).trim() : '';
}

// validate a proposed custom name (owner rename). Returns { ok, name } | { ok:false, error }.
function validateName(input) {
  const name = String(input == null ? '' : input).trim();
  if (!name) return { ok: false, error: 'name cannot be empty' };
  if (name.length > 24) return { ok: false, error: 'name too long (max 24)' };
  if (!/^[\p{L}\p{N} '\-]+$/u.test(name)) return { ok: false, error: 'letters, numbers, space, apostrophe, hyphen only' };
  return { ok: true, name };
}

const API = { autoName, displayName, validateName, hash32, PREFIX, MIDDLE, SUFFIX, autoPlaceName, hexDisplayName, PLACE_ROOT, PLACE_TAIL };
if (typeof module !== 'undefined' && module.exports) module.exports = API;
if (typeof window !== 'undefined') window.Names = API;
