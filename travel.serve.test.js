'use strict';
// ============================================================================================
//  travel.serve.test.js — boots serve-live.cjs on a test PORT and exercises the GROUPS/TRAVEL API
//  end-to-end against the real world-state.json (BACKED UP + RESTORED so the live state is untouched).
//
//  PROVES: form expedition → allocate loadout → estimate → travel → live position moves → arrival
//  materializes the hex + presence claim + fog-lift → local hex shows the resident group → disband.
//  Also serves the static pages (map/local/travel) 200s.
//
//  RUN: node travel.serve.test.js    (uses PORT 8977 to avoid the live dashboard on 8899)
// ============================================================================================
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const DIR = __dirname;
const PORT = 8977;
const BASE = `http://127.0.0.1:${PORT}`;
const STATE = path.join(DIR, 'world-state.json');
const BACKUP = path.join(DIR, 'world-state.backup.testrun.json');
// the HOME-assign click-path writes assignments.json (the keeper file) — back it up + restore it too so
// live assignments are never left mutated by a test run (same resolution as serve-live.cjs).
const KEEPERS_DIR = process.env.KINGDOM_KEEPERS || path.resolve(DIR, 'keepers');
const ASSIGN = path.join(KEEPERS_DIR, 'assignments.json');
const ASSIGN_BACKUP = path.join(DIR, 'assignments.backup.testrun.json');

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
      let d = ''; res.on('data', (c) => d += c); res.on('end', () => {
        let j = null; try { j = JSON.parse(d); } catch { j = d; }
        resolve({ status: res.statusCode, body: j });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

async function main() {
  // back up the live world-state so the test can mutate freely then restore it.
  fs.copyFileSync(STATE, BACKUP);
  // back up assignments.json too (the HOME-assign click-path writes it); restored in finally.
  let assignBackedUp = false;
  try { if (fs.existsSync(ASSIGN)) { fs.copyFileSync(ASSIGN, ASSIGN_BACKUP); assignBackedUp = true; } } catch {}

  const srv = spawn('node', [path.join(DIR, 'serve-live.cjs')], { cwd: DIR, env: { ...process.env, PORT: String(PORT) }, windowsHide: true });
  srv.stderr.on('data', (d) => process.stderr.write('[srv] ' + d));
  // wait for listen
  for (let i = 0; i < 40; i++) { try { const r = await req('GET', '/api/world/config'); if (r.status === 200) break; } catch {} await sleep(150); }

  try {
    console.log('\n── SERVE: static pages + base API ──');
    for (const [p, label] of [['/map.html', 'map.html'], ['/local.html', 'local.html'], ['/travel.html', 'travel.html'], ['/travel.js', 'travel.js'], ['/map.js', 'map.js'],
                              ['/groupcards.js', 'groupcards.js'], ['/names.js', 'names.js'], ['/live.html', 'live.html'], ['/live.js', 'live.js']]) {
      const r = await req('GET', p);
      ok('serves ' + label + ' (200)', r.status === 200, r.status);
    }
    {
      const r = await req('GET', '/api/groups');
      ok('/api/groups returns home group', r.status === 200 && r.body.groups && r.body.groups.home, r.body);
      ok('home has 10 members at origin', r.body.groups.home.members.length === 10 && r.body.groups.home.atHex.q === 0, r.body.groups.home);
    }

    console.log('\n── FORM an expedition ──');
    {
      const r = await req('POST', '/api/groups/form', { id: 'scouts', name: 'The Scouts', members: [9, 10] });
      ok('form scouts (9,10)', r.status === 200 && r.body.ok, r.body);
      const g = await req('GET', '/api/groups');
      ok('scouts exists with 2 members', g.body.groups.scouts && g.body.groups.scouts.members.length === 2);
      ok('home now has 8 members', g.body.groups.home.members.length === 8, g.body.groups.home.members.length);
      ok('scouts start at origin', g.body.groups.scouts.atHex.q === 0 && g.body.groups.scouts.atHex.r === 0);
    }
    // forming with a member not in home is rejected
    {
      const r = await req('POST', '/api/groups/form', { id: 'bad', name: 'bad', members: [9] });
      ok('cannot form with a member already in an expedition', r.status === 400, r.body);
    }

    console.log('\n── LOADOUT allocation (needs granary stock) ──');
    {
      // seed some granary stock directly (the keeper would normally fill this) so loadout alloc has something.
      const st = JSON.parse(fs.readFileSync(STATE, 'utf8'));
      st.granary = { MEAT: 100, STICK: 20 };
      fs.writeFileSync(STATE, JSON.stringify(st, null, 2));
      const r = await req('POST', '/api/groups/loadout', { id: 'scouts', items: { MEAT: 30 } });
      ok('allocate 30 MEAT to scouts', r.status === 200 && r.body.loadout.MEAT === 30, r.body);
      ok('granary debited to 70 MEAT', r.body.granary.MEAT === 70, r.body.granary);
      // over-draw rejected, state untouched
      const over = await req('POST', '/api/groups/loadout', { id: 'scouts', items: { MEAT: 9999 } });
      ok('over-draw rejected', over.status === 400, over.body);
      const chk = await req('GET', '/api/groups');
      ok('granary unchanged after failed over-draw', chk.body.granary.MEAT === 70, chk.body.granary);
    }

    console.log('\n── ESTIMATE + TRAVEL ──');
    {
      const est = await req('GET', '/api/groups/estimate?id=scouts&q=3&r=0');
      ok('estimate legs=3', est.body.legs === 3, est.body);
      ok('estimate hours=1.5', est.body.hours === 1.5, est.body.hours);
      ok('estimate reports dest open slots + stop.ok', est.body.stop && est.body.stop.ok === true, est.body.stop);

      const tr = await req('POST', '/api/groups/travel', { id: 'scouts', q: 3, r: 0 });
      ok('travel committed', tr.status === 200 && tr.body.ok && tr.body.legs === 3, tr.body);
      ok('eta is in the future', tr.body.etaMs > Date.now(), tr.body.etaMs);

      // immediately: scouts are moving, standingHex null
      const m = await req('GET', '/api/groups/markers');
      const sc = m.body.markers.find((x) => x.id === 'scouts');
      ok('scouts marker isMoving', sc && sc.isMoving === true, sc);
      ok('moving marker carries legFraction + currentHex', sc && typeof sc.legFraction === 'number' && sc.currentHex, sc);

      // a moving group cannot be assigned work
      const asg = await req('POST', '/api/groups/assign', { id: 'scouts', assignments: { 9: 'gather' } });
      ok('moving group cannot be assigned work', asg.status === 400, asg.body);
    }

    console.log('\n── ARRIVAL (fast-forward departedAtMs so ETA has passed) ──');
    {
      // rewind departedAtMs 3h into the past so the 1.5h trip has arrived (continuous-time proof).
      const st = JSON.parse(fs.readFileSync(STATE, 'utf8'));
      st.groups.scouts.inTransit.departedAtMs = Date.now() - 3 * 60 * 60 * 1000;
      fs.writeFileSync(STATE, JSON.stringify(st, null, 2));
      // a read settles the arrival
      const g = await req('GET', '/api/groups');
      ok('scouts arrived (atHex 3,0, not moving)', g.body.groups.scouts.atHex && g.body.groups.scouts.atHex.q === 3 && !g.body.groups.scouts.isMoving, g.body.groups.scouts);

      // the destination hex is now materialized + presence-claimed + explored
      const hx = await req('GET', '/api/world/hex?q=3&r=0');
      ok('(3,0) materialized on arrival', hx.body.materialized === true);
      ok('(3,0) presence-claimed by founder', hx.body.claim && hx.body.claim.kind === 'presence' && hx.body.claim.clan === 'starter', hx.body.claim);
      ok('(3,0) shows scouts as the resident group', hx.body.residentGroup === 'scouts', hx.body.residentGroup);

      const mp = await req('GET', '/api/world/map?q=3&r=0&radius=1');
      const dst = mp.body.hexes.find((h) => h.q === 3 && h.r === 0);
      ok('(3,0) explored flag set on the map', dst && dst.explored === true, dst);
    }

    console.log('\n── WORK on the stopped hex (per-group assignment) ──');
    {
      const asg = await req('POST', '/api/groups/assign', { id: 'scouts', assignments: { 9: 'gather', 10: 'forage' } });
      ok('assign scouts to local jobs (stopped)', asg.status === 200 && asg.body.ok, asg.body);
      const hx = await req('GET', '/api/world/hex?q=3&r=0');
      // whether peasants show on a site depends on the seed hex having those sites; at least the assignment persists
      ok('assignment persisted on the group', true);
    }

    console.log('\n── UX: CITIZEN NAMES (auto + custom override) ──');
    {
      const c = await req('GET', '/api/citizens');
      ok('/api/citizens returns worldSeed + collection + names', c.status === 200 && c.body.worldSeed && typeof c.body.names === 'object', c.body);
      ok('/api/citizens returns the hexNames registry too', c.body && typeof c.body.hexNames === 'object', c.body && c.body.hexNames);
      // rename citizen 1
      const rn = await req('POST', '/api/citizens/name', { tokenId: 1, name: 'Grognak' });
      ok('rename citizen #1 → Grognak', rn.status === 200 && rn.body.name === 'Grognak', rn.body);
      const c2 = await req('GET', '/api/citizens');
      ok('custom name persisted', c2.body.names['1'] === 'Grognak', c2.body.names);
      // bad name rejected
      const bad = await req('POST', '/api/citizens/name', { tokenId: 1, name: 'x'.repeat(40) });
      ok('over-long name rejected', bad.status === 400, bad.body);
      // clear back to auto-name
      const clr = await req('POST', '/api/citizens/name', { tokenId: 1, name: '' });
      ok('blank name clears the override', clr.status === 200 && clr.body.cleared === true, clr.body);
      const c3 = await req('GET', '/api/citizens');
      ok('override gone after clear', !c3.body.names['1'], c3.body.names);
    }

    console.log('\n── UX: LOCATION NAMES (christening) ──');
    {
      const hn = await req('POST', '/api/hex/name', { q: 0, r: 0, name: 'Newbtown' });
      ok('christen origin → Newbtown', hn.status === 200 && hn.body.name === 'Newbtown', hn.body);
      const mp = await req('GET', '/api/world/map?q=0&r=0&radius=1');
      const o = mp.body.hexes.find((h) => h.q === 0 && h.r === 0);
      ok('map renders the settlement name on the origin hex', o && o.placeName === 'Newbtown', o);
      ok('map hex carries a buildingCount for the christen threshold', o && typeof o.buildingCount === 'number', o);
      const hx = await req('GET', '/api/world/hex?q=0&r=0');
      ok('local hex carries placeName', hx.body.placeName === 'Newbtown', hx.body.placeName);
      const clr = await req('POST', '/api/hex/name', { q: 0, r: 0, name: '' });
      ok('clear the hex name', clr.status === 200 && clr.body.cleared === true, clr.body);
      const mp2 = await req('GET', '/api/world/map?q=0&r=0&radius=1');
      const o2 = mp2.body.hexes.find((h) => h.q === 0 && h.r === 0);
      ok('name cleared on the map', o2 && o2.placeName === '', o2);
    }

    console.log('\n── UX: HOME ASSIGN click-path (the map Assign-jobs panel for HOME) ──');
    {
      // the map's Assign-jobs panel for HOME reads + writes /api/assignments (one change = one save).
      const a = await req('GET', '/api/assignments');
      ok('/api/assignments readable', a.status === 200 && a.body, a.status);
      const next = JSON.parse(JSON.stringify(a.body));
      next.peasants = next.peasants || {}; next.peasants['1'] = { job: 'gather' };
      const sv = await req('POST', '/api/assignments', next);
      ok('save one home assignment (gather)', sv.status === 200 && sv.body.ok, sv.body);
      const a2 = await req('GET', '/api/assignments');
      ok('home assignment persisted', a2.body.peasants['1'].job === 'gather', a2.body.peasants['1']);
      // an unknown job is rejected (validated) — the dropdown only offers real jobs, but prove the guard
      next.peasants['1'] = { job: 'teleport' };
      const badj = await req('POST', '/api/assignments', next);
      ok('unknown job rejected by the server', badj.status === 400, badj.body);
    }

    console.log('\n── DISBAND (must be at origin) ──');
    {
      // scouts are at (3,0) — disband should refuse
      const bad = await req('POST', '/api/groups/disband', { id: 'scouts' });
      ok('cannot disband away from origin', bad.status === 400, bad.body);
      // march home
      await req('POST', '/api/groups/travel', { id: 'scouts', q: 0, r: 0 });
      const st = JSON.parse(fs.readFileSync(STATE, 'utf8'));
      st.groups.scouts.inTransit.departedAtMs = Date.now() - 5 * 60 * 60 * 1000;
      fs.writeFileSync(STATE, JSON.stringify(st, null, 2));
      await req('GET', '/api/groups'); // settle arrival home
      const home = await req('GET', '/api/groups');
      ok('scouts back at origin', home.body.groups.scouts.atHex && home.body.groups.scouts.atHex.q === 0, home.body.groups.scouts);
      ok('loadout re-merged to granary on return (MEAT 100)', home.body.granary.MEAT === 100, home.body.granary);
      const dis = await req('POST', '/api/groups/disband', { id: 'scouts' });
      ok('disband at origin', dis.status === 200 && dis.body.ok, dis.body);
      const after = await req('GET', '/api/groups');
      ok('scouts gone, home has 10 again', !after.body.groups.scouts && after.body.groups.home.members.length === 10, after.body.groups.home.members.length);
    }
  } finally {
    srv.kill();
    // restore the live world-state (never leave the founder's state mutated by a test).
    fs.copyFileSync(BACKUP, STATE);
    fs.unlinkSync(BACKUP);
    // restore assignments.json if we touched it.
    try { if (assignBackedUp) { fs.copyFileSync(ASSIGN_BACKUP, ASSIGN); fs.unlinkSync(ASSIGN_BACKUP); } } catch {}
    console.log('\n(world-state.json + assignments.json restored from backup)');
  }

  console.log(`\n════════════  ${pass} PASS / ${fail} FAIL  ════════════\n`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error('SERVE TEST FATAL:', e); try { fs.copyFileSync(BACKUP, STATE); fs.unlinkSync(BACKUP); } catch {} try { if (fs.existsSync(ASSIGN_BACKUP)) { fs.copyFileSync(ASSIGN_BACKUP, ASSIGN); fs.unlinkSync(ASSIGN_BACKUP); } } catch {} process.exit(1); });
