# Kingdom Game — hex client for the on-chain Kingdom Builder

A pure HTML5 + vanilla-JS game client for an endless, seed-generated hex world. Part of the
on-chain **Kingdom Builder** on Base. The whole world is deterministic: terrain and resources
are pure seed-math (no `Math.random` anywhere), so every player renders the same continent
forever. Game-layer state (claims, camps, groups, construction) materializes per-hex on first
touch and persists in `world-state.json`.

Live demo: https://tasern.quest/kingdom/show/

## What's in here

| Area | Files |
|------|-------|
| **Seed world** | `world.js` — deterministic terrain + wild-building layout from a single `worldSeed` |
| **Travel / nomad** | `travel.js` — groups, straight-line paths, continuous position-at-time (30 min/hex), ETA, presence claims, fog-lift |
| **City builder** | `construction.js` — project recipes, pull-as-you-go material math, labor pacing, clearing salvage, structure effects |
| **Citizen names** | `names.js` — deterministic auto-namer (`worldSeed`+collection+tokenId → stable name) + custom overrides + place names |
| **Screens** | `map.html`/`map.js` (world map), `local.html`/`local.js` (local hex zone), `travel.html`/`travel.js`, `live.html`/`live.js` (management dashboard) |
| **Server** | `serve-live.cjs` — localhost static + tiny JSON API |
| **Tests** | `*.test.js` — 200+ node assertions across the seed world, travel, construction, and names |

## Run it locally

```
node serve-live.cjs
```

Then open **http://127.0.0.1:8899**. The server binds `127.0.0.1` only and holds no keys —
reads are chain-free game-layer state. (Set `PORT=9000 node serve-live.cjs` to change the port.)

### Run the tests

```
node names.test.js
node world.test.js
node travel.test.js
node construction.test.js
```

## Config

- `world.config.json` — the `worldSeed` (the constant the whole world derives from — never change
  it on a live world or terrain regenerates), the origin hex, and your clan wallet.
- `world-state.json` — the materialized per-hex registry + groups. Ships with a sample starting
  state (origin + 6 neighbors). The clan wallet is a placeholder address — set it to your own.

### Keeper (optional, for live ticks)

`POST /api/tick` shells a server-side keeper child process. By default it runs in **fork** mode
(a dry simulation — no broadcast). A real on-chain tick requires `MODE=live` plus the float key
in the server env, and the keeper itself (`kingdom-tick.cjs`). The keeper directory defaults to
`./keepers` and is overridable via the `KINGDOM_KEEPERS` env var. The keeper is not bundled in
this client repo — the client runs fully for the game UI without it.

## Character art

The `/kingdom-art/*` image routes serve character sprites from a sibling directory. See the
companion **kingdom-art** repo for the sprite sheets and tile art. Without it the client falls
back to emoji/shape placeholders.

## License

MIT — see [LICENSE](./LICENSE).
