'use strict';
// ============================================================================================
//  construction.serve.test.js — boots serve-live.cjs and exercises the CITY BUILDER API end-to-end
//  against the real world-state.json (BACKED UP + RESTORED so the live state is untouched).
//
//  PROVES: /api/construction/recipes (PROPOSED flagged, affordability, PLANK gate) → start a build on a
//  CLEAR cell → reject on a WILD cell / when materials short / when the group isn't standing there →
//  start a CLEAR on a wild cell (salvage target from the cell) → /api/construction/projects lists it →
//  /api/world/hex returns the cell layout + project overlay + structure effects → cancel.
//
//  RUN: node construction.serve.test.js    (uses PORT 8979 to avoid other test ports)
// ============================================================================================
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const World = require('./world.js');

const DIR = __dirname;
const PORT = 8979;
const BASE = `http://127.0.0.1:${PORT}`;
const STATE = path.join(DIR, 'world-state.json');
const BACKUP = path.join(DIR, 'world-state.backup.ctest.json');
const CFG = JSON.parse(fs.readFileSync(path.join(DIR, 'world.config.json'), 'utf8'));
const SEED = CFG.worldSeed;

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function req(method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(BASE + p, { method, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, (res) => {
      let d = ''; res.on('data', (c) => d += c); res.on('end', () => { let j; try { j = JSON.parse(d); } catch { j = d; } resolve({ status: res.statusCode, body: j }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}

// find a CLEAR cell index and a WILD cell index on the origin hex via the canonical layout (camp at 0).
function originCells() {
  const lay = World.localCellLayout(SEED, 0, 0, true);  // origin has a camp
  const clearCell = lay.clearCells[0];
  const wildCell = lay.wildCells[0];
  const wildRes = lay.cells[wildCell] ? lay.cells[wildCell].resource : null;
  return { clearCell, wildCell, wildRes };
}

async function main() {
  fs.copyFileSync(STATE, BACKUP);
  // seed the granary so the home group can afford a fire pit (3 stone + 5 sticks) and a wood-house check.
  {
    const st = JSON.parse(fs.readFileSync(STATE, 'utf8'));
    st.granary = { STONE: 20, STICK: 20, HIDE: 20, THATCH: 20, LOG: 20, MEAT: 50 };
    fs.writeFileSync(STATE, JSON.stringify(st, null, 2));
  }

  const srv = spawn('node', [path.join(DIR, 'serve-live.cjs')], { cwd: DIR, env: { ...process.env, PORT: String(PORT) }, windowsHide: true });
  srv.stderr.on('data', (d) => process.stderr.write('[srv] ' + d));
  for (let i = 0; i < 40; i++) { try { const r = await req('GET', '/api/world/config'); if (r.status === 200) break; } catch {} await sleep(150); }

  try {
    const { clearCell, wildCell, wildRes } = originCells();

    console.log('\n── RECIPES (BUILD MENU): PROPOSED flagged, affordability, PLANK gate ──');
    {
      const r = await req('GET', '/api/construction/recipes?group=home');
      ok('recipes endpoint 200', r.status === 200 && Array.isArray(r.body.recipes), r.status);
      const fire = r.body.recipes.find((x) => x.key === 'campfire');
      ok('campfire present, 3 stone + 5 stick', fire && fire.materials.STONE === 3 && fire.materials.STICK === 5, fire);
      ok('campfire flagged PROPOSED', fire && fire.proposed === true);
      ok('campfire affordable (granary seeded)', fire && fire.affordable === true, fire);
      ok('campfire daysEstimate present (labor pacing)', fire && typeof fire.daysEstimate === 'number');
      const wood = r.body.recipes.find((x) => x.key === 'small_house_wood');
      ok('wood house GATED (needs planks — no PLANK in granary)', wood && wood.gated === true && wood.gateItem === 'PLANK', wood);
      const foundry = r.body.recipes.find((x) => x.key === 'foundry');
      ok('foundry present (the capstone) but unaffordable', foundry && foundry.affordable === false, foundry && foundry.affordable);
      ok('ALL recipes flagged PROPOSED', r.body.recipes.every((x) => x.proposed === true));
    }

    console.log('\n── START a build on a CLEAR cell (home at origin) ──');
    {
      const r = await req('POST', '/api/construction/start', { group: 'home', q: 0, r: 0, cell: clearCell, recipe: 'campfire' });
      ok('build started on a clear cell', r.status === 200 && r.body.ok && r.body.project.recipeKey === 'campfire', r.body);
      ok('project kind = structure', r.body.ok && r.body.cellKind === 'clear', r.body.cellKind);
      // a second project on the same cell is rejected
      const dup = await req('POST', '/api/construction/start', { group: 'home', q: 0, r: 0, cell: clearCell, recipe: 'tent' });
      ok('second project on the same cell rejected', dup.status === 400, dup.body);
    }

    console.log('\n── REJECTIONS (wild cell / short stock / not standing here) ──');
    {
      const onWild = await req('POST', '/api/construction/start', { group: 'home', q: 0, r: 0, cell: wildCell, recipe: 'campfire' });
      ok('cannot build a structure on a WILD cell', onWild.status === 400, onWild.body);

      // drain the granary stone so the next build is unaffordable
      const st = JSON.parse(fs.readFileSync(STATE, 'utf8')); st.granary.STONE = 0; fs.writeFileSync(STATE, JSON.stringify(st, null, 2));
      const broke = await req('POST', '/api/construction/start', { group: 'home', q: 0, r: 0, cell: clearCell + 1, recipe: 'campfire' });
      ok('build rejected when stock short (shortfalls)', broke.status === 400 && broke.body.shortfalls, broke.body);
      // restore stone
      st.granary.STONE = 20; fs.writeFileSync(STATE, JSON.stringify(st, null, 2));

      // a group NOT standing on the hex cannot build there (home is at origin; try (3,0))
      const away = await req('POST', '/api/construction/start', { group: 'home', q: 3, r: 0, cell: 5, recipe: 'campfire' });
      ok('cannot build on a hex the group is not standing on', away.status === 400, away.body);
    }

    console.log('\n── START a CLEAR on a WILD cell (salvage target from the cell) ──');
    {
      const r = await req('POST', '/api/construction/start', { group: 'home', q: 0, r: 0, cell: wildCell, recipe: 'clear_site' });
      ok('clear started on a wild cell', r.status === 200 && r.body.ok && r.body.project.kind === 'clear', r.body);
      ok('clear project carries the cell\'s resource as salvage target', r.body.ok && r.body.project.targetResource === wildRes, r.body.project && r.body.project.targetResource);
      // clearing a CLEAR cell is rejected
      const onClear = await req('POST', '/api/construction/start', { group: 'home', q: 0, r: 0, cell: clearCell + 2, recipe: 'clear_site' });
      ok('cannot clear a CLEAR cell (nothing to clear)', onClear.status === 400, onClear.body);
    }

    console.log('\n── PROJECTS list + HEX overlay (cells / project / structure effects) ──');
    {
      const pr = await req('GET', '/api/construction/projects?q=0&r=0');
      ok('projects endpoint lists the 2 active projects', pr.status === 200 && pr.body.projects.length === 2, pr.body.projects && pr.body.projects.length);
      ok('each project reports pct + etaDays', pr.body.projects.every((x) => typeof x.pct === 'number' && 'etaDays' in x));

      const hx = await req('GET', '/api/world/hex?q=0&r=0');
      ok('hex returns the 50-cell layout', hx.status === 200 && Array.isArray(hx.body.cells) && hx.body.cells.length === 50, hx.body.cells && hx.body.cells.length);
      const buildCell = hx.body.cells.find((c) => c.cell === clearCell);
      ok('the build cell shows its project (scaffold + pct)', buildCell && buildCell.project && buildCell.project.recipeKey === 'campfire', buildCell);
      const clearCellRow = hx.body.cells.find((c) => c.cell === wildCell);
      ok('the clearing cell shows its clear project', clearCellRow && clearCellRow.project && clearCellRow.project.kind === 'clear', clearCellRow);
      ok('hex returns structureEffects (beds/itemSlots/cooking/roughSleepers)', hx.body.structureEffects && 'roughSleepers' in hx.body.structureEffects, hx.body.structureEffects);
      // no built structures yet → 0 beds, members all rough (home has 10 members)
      ok('no beds yet → rough sleepers = memberCount', hx.body.structureEffects.beds === 0 && hx.body.structureEffects.roughSleepers === hx.body.memberCount, hx.body.structureEffects);
    }

    console.log('\n── CANCEL a project (abandon) ──');
    {
      const c = await req('POST', '/api/construction/cancel', { q: 0, r: 0, cell: wildCell });
      ok('cancel the clear project', c.status === 200 && c.body.ok, c.body);
      const pr = await req('GET', '/api/construction/projects?q=0&r=0');
      ok('projects list down to 1 after cancel', pr.body.projects.length === 1, pr.body.projects.length);
      // cancel a cell with no project → 400
      const none = await req('POST', '/api/construction/cancel', { q: 0, r: 0, cell: wildCell });
      ok('cancel with no active project rejected', none.status === 400, none.body);
    }

    console.log('\n── SERVE: the new static assets 200 ──');
    {
      for (const [p, label] of [['/construction.js', 'construction.js'], ['/local.html', 'local.html'], ['/local.js', 'local.js']]) {
        const r = await req('GET', p);
        ok('serves ' + label + ' (200)', r.status === 200, r.status);
      }
    }
  } finally {
    srv.kill();
    fs.copyFileSync(BACKUP, STATE); fs.unlinkSync(BACKUP);
    console.log('\n(world-state.json restored from backup)');
  }

  console.log(`\n════════════  ${pass} PASS / ${fail} FAIL  ════════════\n`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error('CTEST FATAL:', e); try { fs.copyFileSync(BACKUP, STATE); fs.unlinkSync(BACKUP); } catch {} process.exit(1); });
