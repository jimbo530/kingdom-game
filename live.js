// KINGDOM BUILDER — LIVE dashboard logic. Reads the chain (read-only, RPC fallbacks, read-paced per the
// slow-is-fine law) + the local serve-live API (config/assignments/ledger/tick). NO KEYS in the page.
'use strict';

const RPCS = [
  'https://mainnet.base.org',
  'https://base.llamarpc.com',
  'https://base-rpc.publicnode.com',
  'https://base.drpc.org',
];
const WAD = 10n ** 18n;
const RAY = 10n ** 27n;
// ⭐ CHILD-DISPLAY LAW (founder 11-20: "vault < $0.10 → child sprite"): any peasant/child with backing below
// WORKING_STRENGTH is shown as a CHILD (born-small, being raised to working strength). $0.10 = 100000 USDC-wei.
const WORKING_STRENGTH_USDC = 100_000n;

const FACE = ['\u{1F9D1}‍\u{1F33E}', '\u{1F468}‍\u{1F33E}', '\u{1F469}‍\u{1F33E}', '\u{1F9D4}']; // peasant faces
const CHILD_FACE = '\u{1F9D2}'; // 🧒 the child sprite (until founder drops child-01.png into orktober/kingdom-art/)
const JOB_EMOJI = { hunt: '\u{1F3F9}', forage: '\u{1F344}', gather: '\u{1FAB5}', quarry: '\u{1FAA8}', dig: '\u{1F955}', herb: '\u{1F33F}', socialize: '\u{1F495}', mill: '\u{1FA93}', idle: '\u{1F4A4}' };
const FOOD_EMOJI = { MEAT: '\u{1F356}', STICK: '\u{1FAB5}', STONE: '\u{1FAA8}', THATCH: '\u{1F33E}', HIDE: '\u{1F9F6}', LOG: '\u{1FAB5}', MOREL: '\u{1F344}', CHANT: '\u{1F344}', PORC: '\u{1F344}', RAMPS: '\u{1F33F}', NETTL: '\u{1F33F}', DAND: '\u{1F33C}', BURD: '\u{1F955}', WCAR: '\u{1F955}', CATT: '\u{1F33E}' };

const VAULT_ABI = [
  'function stomachOf(address,uint256) view returns (bool,uint256,uint256,uint8)',
  'function baseGrowthOf(address,uint256) view returns (uint256,uint256)',
  'function level(address,uint256) view returns (uint256)',
  'function keyOf(address,uint256) view returns (bytes32)',
  'function mealsToday(bytes32) view returns (uint256)',
  'function mealDay(bytes32) view returns (uint256)',
];
const NFT_ABI = ['function ownerOf(uint256) view returns (address)'];
const ERC20_ABI = ['function balanceOf(address) view returns (uint256)'];
const AAVE_ABI = ['function getReserveData(address) view returns (tuple(uint256 configuration,uint128 liquidityIndex,uint128 currentLiquidityRate,uint128 variableBorrowIndex,uint128 currentVariableBorrowRate,uint128 currentStableBorrowRate,uint40 lastUpdateTimestamp,uint16 id,address aTokenAddress,address stableDebtTokenAddress,address variableDebtTokenAddress,address interestRateStrategyAddress,uint128 accruedToTreasury,uint128 unbacked,uint128 isolationModeTotalDebt))'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (id) => document.getElementById(id);

const state = {
  cfg: null,
  assign: null,
  provider: null,
  aaveRateRay: 0n,
  wallet: '',
  foodMeta: [], // [{sym, token, wei, stat, floatBal}]
};

async function api(path, opts) {
  const r = await fetch(path, opts);
  if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || ('HTTP ' + r.status)); }
  return r.json();
}

async function getProvider() {
  if (state.provider) return state.provider;
  for (const url of RPCS) {
    try { const p = new ethers.JsonRpcProvider(url, undefined, { staticNetwork: true }); await p.getBlockNumber(); state.provider = p; $('chainstat').textContent = 'rpc: ' + url.replace('https://', ''); return p; }
    catch { /* next */ }
  }
  throw new Error('no reachable Base RPC');
}

// flow-derived gather rate: units/day for a given stomach backing on a 1-item job (wei = USDC-wei/unit).
// workerStream/day = backing × rate / 365. units = floor(stream / itemWei). 0.1% buffer (shown <= real).
function estUnitsPerDay(backing, itemWei) {
  if (state.aaveRateRay === 0n || itemWei === 0n) return 0n;
  const dailyReal = (backing * state.aaveRateRay) / (RAY * 365n);
  const shown = dailyReal - (dailyReal / 1000n); // 0.1% buffer
  return shown / itemWei;
}

async function loadConfig() {
  state.cfg = await api('/api/config');
  state.assign = await api('/api/assignments');
  // levers → UI
  const lv = state.assign.levers || { mealsPerDay: 1, pullFrom: 'bottom', autoEat: true };
  $('mealval').textContent = Math.max(1, Math.min(5, lv.mealsPerDay));
  setSeg('pullseg', lv.pullFrom);
  setSeg('autoseg', lv.autoEat === false ? 'off' : 'on');
  // default the wallet input to the clan owner
  if (!$('wallet').value) $('wallet').value = state.cfg.clan.ownerWallet;
}

function setSeg(segId, v) { for (const b of $(segId).querySelectorAll('button')) b.classList.toggle('on', b.dataset.v === v); }
function getSeg(segId) { const b = $(segId).querySelector('button.on'); return b ? b.dataset.v : null; }

async function loadAave() {
  const p = await getProvider();
  try {
    const pool = new ethers.Contract(state.cfg.chain.aave, AAVE_ABI, p);
    const rd = await pool.getReserveData(state.cfg.chain.usdc);
    state.aaveRateRay = BigInt(rd.currentLiquidityRate);
  } catch { state.aaveRateRay = 0n; }
  const pct = Number(state.aaveRateRay) / 1e25;
  $('ratestat').textContent = 'green moon ~' + pct.toFixed(2) + '%';
}

async function loadFloat() {
  const p = await getProvider();
  state.foodMeta = [];
  for (const [sym, f] of Object.entries(state.cfg.foods)) {
    const tok = new ethers.Contract(f.token, ERC20_ABI, p);
    // a dropped balance read degrades VISIBLY to 0 in the granary panel (not a hidden failure) — the row
    // simply shows no stock; the next load re-reads it. RPC flake tolerance, read-paced.
    let bal = 0n; try { bal = await tok.balanceOf(state.cfg.float); } catch (e) { console.warn('float balance read', f.token, e.message); }
    state.foodMeta.push({ sym, token: f.token, wei: BigInt(f.wei), stat: f.stat, floatBal: bal });
    await sleep(60); // read-paced (slow-is-fine)
  }
  renderFloat();
}

function renderFloat() {
  const el = $('mats');
  const withStock = state.foodMeta.filter((f) => f.floatBal > 0n);
  if (!withStock.length) { el.innerHTML = '<span style="font-size:12px;color:var(--dim)">empty float</span>'; return; }
  $('granstacks').textContent = withStock.length;
  el.innerHTML = withStock.map((f) => {
    const whole = f.floatBal / WAD;
    return `<div class="mat">${FOOD_EMOJI[f.sym] || '\u{1F4E6}'} ${f.sym}<b>${whole.toLocaleString()}</b><small>${f.wei} wei ea</small></div>`;
  }).join('');
}

async function loadClan() {
  const p = await getProvider();
  const wallet = $('wallet').value.trim();
  if (!ethers.isAddress(wallet)) { alert('paste a valid wallet address'); return; }
  state.wallet = wallet;
  const cfg = state.cfg;
  const vault = new ethers.Contract(cfg.vault, VAULT_ABI, p);
  const nft = new ethers.Contract(cfg.clan.collection, NFT_ABI, p);

  const el = $('peasants'); el.innerHTML = '<div style="color:var(--dim);font-size:12px">reading the chain…</div>';
  const rows = [];
  let totalLvl = 0n, able = 0;
  for (const id of cfg.clan.peasantIds) {
    let owner = null; try { owner = await nft.ownerOf(id); } catch { continue; } // not minted / burned
    if (owner.toLowerCase() !== wallet.toLowerCase()) continue; // only THIS clan's peasants
    const [exists, principal] = await vault.stomachOf(cfg.clan.collection, id);
    if (!exists) continue;
    const [base, growth] = await vault.baseGrowthOf(cfg.clan.collection, id);
    const lvl = await vault.level(cfg.clan.collection, id);
    const key = await vault.keyOf(cfg.clan.collection, id);
    const md = await vault.mealDay(key);
    const dayNow = BigInt(Math.floor((await p.getBlock('latest')).timestamp / 86400));
    const meals = (BigInt(md) === dayNow) ? await vault.mealsToday(key) : 0n;
    const a = (state.assign.peasants || {})[String(id)] || { job: 'idle' };
    totalLvl += lvl; if (Number(meals) >= 1 || true) able++; // able unless marked inactive by the ledger (set below)
    rows.push({ id, owner, principal, base, growth, lvl, meals, job: a.job });
    await sleep(60); // read-paced
  }
  // mark inactive from the latest ledger (hunger carry-over)
  let inactive = new Set();
  // the inactive/hunger marks are an OPTIONAL enrichment from the last tick's ledger — if no tick has run
  // yet (or the ledger read drops) the clan just renders with everyone able; logged, never silently hidden.
  try { const led = await api('/api/ledger/latest'); if (led && led.kingdom) inactive = new Set((led.kingdom.inactiveNextTick || []).map(String)); } catch (e) { console.warn('ledger enrich skipped', e.message); }

  $('pcount').textContent = rows.length;
  $('active').textContent = rows.filter((r) => !inactive.has(String(r.id))).length;
  $('totlvl').textContent = totalLvl.toString();
  $('day').textContent = BigInt(Math.floor(Date.now() / 86400000)).toString();

  if (!rows.length) { el.innerHTML = '<div style="color:var(--dim);font-size:12px">no clan peasants held by this wallet (mint 10 to your clan wallet, or paste the right address).</div>'; return; }

  el.innerHTML = '';
  for (const r of rows) {
    const isIdle = inactive.has(String(r.id));
    // ⭐ CHILD-DISPLAY LAW: backing < $0.10 working strength → render the CHILD sprite (born-small, raising).
    const isChild = r.principal < WORKING_STRENGTH_USDC;
    const div = document.createElement('div');
    div.className = 'pe' + (isIdle ? ' inactive' : '') + (isChild ? ' child' : '');
    // child art slot: orktober/kingdom-art/child-01.png (served by serve-live) with an emoji fallback on error.
    const face = isChild
      ? `<img class="art" src="/kingdom-art/child-01.png" alt="child" onerror="this.replaceWith(document.createTextNode('${CHILD_FACE}'))">`
      : FACE[r.id % FACE.length];
    const mealsHtml = Array.from({ length: 5 }, (_, i) => `<span class="${i < Number(r.meals) ? 'full' : ''}"></span>`).join('');
    // for a child, a raise-to-working-strength progress readout ($0.01 → $0.10 = level 1 → 10).
    const growToWork = isChild
      ? ` <span class="child-badge">child · raising ${r.lvl}/10</span>`
      : '';
    // est/day readout for this peasant's current job (flow-derived, first yield item)
    const jobDef = (state.cfg.jobs || {})[r.job] || { yields: [] };
    let estLine = '—';
    if (jobDef.yields.length) {
      const parts = jobDef.yields.map((sym) => {
        const fm = state.foodMeta.find((f) => f.sym === sym);
        const units = fm ? estUnitsPerDay(r.principal, fm.wei) : 0n;
        return (units > 0n ? units.toString() : '~0') + ' ' + (FOOD_EMOJI[sym] || sym);
      });
      estLine = parts.join(' ');
    } else if (jobDef.mills) {
      // ⭐ MILLER est/day: the worker's own stream mills PLANKs — batches/day = flow/day ÷ timeShareWei,
      //   planks/day = batches × planksPerLog. Same flow-derived primitive as gathering (est <= real).
      const m = state.cfg.mill || { timeShareWei: 5, planksPerLog: 2 };
      const batches = estUnitsPerDay(r.principal, BigInt(m.timeShareWei || 5)); // flow/day ÷ 5 wei
      const planks = batches * BigInt(m.planksPerLog || 2);
      estLine = (planks > 0n ? planks.toString() : '~0') + ' \u{1FAB5}→\u{1FA93}'; // logs→planks
    } else if (jobDef.breeds) {
      estLine = '\u{1F495} socializing';
    }
    const jobOpts = Object.entries(state.cfg.jobs).map(([j, d]) => `<option value="${j}" ${j === r.job ? 'selected' : ''}>${JOB_EMOJI[j] || ''} ${d.name}</option>`).join('');
    div.innerHTML = `
      <div class="face">${face}</div>
      <div class="nm">
        <div>${isChild ? 'Child' : 'Peasant'} <b>#${r.id}</b> <small>lvl ${r.lvl}</small>${growToWork}${isIdle ? ' <span class="warn">— hungry, idle next tick</span>' : ''}</div>
        <div class="meals">${mealsHtml} <span class="meta">${Number(r.meals)}/5 meals today</span></div>
        <div class="jobsel"><select data-id="${r.id}">${jobOpts}</select></div>
      </div>
      <div class="est">est/day<br>${estLine}</div>`;
    el.appendChild(div);
  }
  // wire job selects → write to assignments (and re-render est on change)
  for (const sel of el.querySelectorAll('select[data-id]')) {
    sel.addEventListener('change', () => {
      const id = sel.dataset.id;
      state.assign.peasants = state.assign.peasants || {};
      state.assign.peasants[id] = { job: sel.value };
      loadClan(); // re-read est for the new job
    });
  }
  await loadLedgerLog();
}

async function loadLedgerLog() {
  const log = $('log');
  try {
    const led = await api('/api/ledger/latest');
    if (led.empty) { log.innerHTML = '<div>— no ticks run yet —</div>'; return; }
    const lines = [];
    lines.push(`<div class="ok">day ${led.dayIndexUtc} · ${led.clan} clan · green moon ${Number(led.aaveSupplyRatePct || 0).toFixed(2)}%</div>`);
    lines.push(`<div>levers: ${led.levers.mealsPerDay} meals/day · pull ${led.levers.pullFrom} · autoEat ${led.levers.autoEat}</div>`);
    const earned = Object.entries(led.kingdom.earnedThisTick || {}).map(([s, v]) => v + ' ' + s).join(', ');
    lines.push(`<div>WORK — ${earned || '(nothing gathered)'}</div>`);
    // ⭐ SOCIALIZE + BIRTHS — the warm population-growth chronicle lines
    const socs = led.kingdom.socializers || [];
    if (socs.length) {
      const prog = (led.kingdom.birthProgressAfter != null) ? led.kingdom.birthProgressAfter : 0;
      lines.push(`<div>SOCIALIZE — ${socs.length} courting (${socs.join(', ')}) · birth progress ${(prog * 100).toFixed(0)}%</div>`);
    }
    for (const b of (led.kingdom.birthsThisTick || [])) {
      if (b.staged) lines.push(`<div class="ok">\u{1F476} A CHILD IS DUE — mint staged (${b.reason || 'child deploy pending'})</div>`);
      else lines.push(`<div class="ok">\u{1F476} A CHILD IS BORN — Child #${b.tokenId} joins the clan ($0.01, to be raised). The tribe grows.</div>`);
    }
    // ⭐ THE MILL — the production-line chronicle (logs → planks)
    const millers = led.kingdom.millers || [];
    if (millers.length) {
      const evs = led.kingdom.millEventsThisTick || [];
      const milledTotal = evs.filter((e) => e.planks && e.planks !== '0').reduce((a, e) => a + Number(e.planks), 0);
      if (led.kingdom.millMintable === false) {
        lines.push(`<div class="ok">\u{1FA93} MILL — ${millers.length} milling (staged: ${led.kingdom.millStageReason || 'mill deploy pending'})</div>`);
      } else if (milledTotal > 0) {
        lines.push(`<div class="ok">\u{1FA93} MILL — ${millers.length} milling · ${milledTotal} PLANK cut this day (1 log + a log of time → 2 planks)</div>`);
      } else {
        lines.push(`<div>\u{1FA93} MILL — ${millers.length} milling · flow building toward the next batch</div>`);
      }
    }
    lines.push(`<div>FEED — ${led.kingdom.mealsLandedThisTick} meals landed</div>`);
    if ((led.kingdom.inactiveNextTick || []).length) lines.push(`<div class="warn">HUNGER — inactive next tick: ${led.kingdom.inactiveNextTick.join(', ')}</div>`);
    lines.push(`<div class="meta">game buffer (0.1% house margin, visible): $${(Number(led.kingdom.gameBufferUsdc) / 1e6).toFixed(8)}</div>`);
    for (const r of led.peasants) {
      if (!r.exists) continue;
      lines.push(`<div>#${r.id} ${r.jobName} · lvl ${r.levelAfter || r.level} · growth ${r.growthUsdc || '0'} wei · meals ${r.mealsTodayAfter || '0'}/5${r.inactiveNextTick ? ' <span class="warn">(hungry)</span>' : ''}</div>`);
    }
    log.innerHTML = lines.join('');
    log.scrollTop = log.scrollHeight;
  } catch (e) { log.innerHTML = `<div class="err">ledger read: ${e.message}</div>`; }
}

// ── GROUP CARDS (shared visual language) — navigational: the three task buttons deep-link into the World
//    map's guided flows (map.html?group=<id>&do=travel|assign|food). The dashboard keeps its deep per-peasant
//    management below; these cards make the two lost flows (travel / assign) one click away up top too.
async function loadGroupCards() {
  const el = $('groupcards'); if (!el || !window.GroupCards) return;
  let data, assign, cfg;
  try {
    data = await api('/api/groups');
    cfg = state.cfg || await api('/api/config');
    assign = await api('/api/assignments').catch(() => ({ peasants: {} }));
  } catch (e) { el.innerHTML = `<span style="color:#c97b7b;font-size:12px">groups: ${e.message}</span>`; return; }
  const jobNames = {}; for (const [k, v] of Object.entries(cfg.jobs || {})) jobNames[k] = v.name;
  const homeJobMap = {}; for (const [k, v] of Object.entries((assign && assign.peasants) || {})) homeJobMap[k] = v && v.job;
  el.innerHTML = '';
  const go = (id, task) => { location.href = `map.html?group=${encodeURIComponent(id)}&do=${task}`; };
  for (const [id, g] of Object.entries(data.groups || {})) {
    const jobMap = g.home ? homeJobMap : (g.assignments || {});
    const card = window.GroupCards.renderCard(document, id, g, {
      jobNames, granary: data.granary || {}, jobMap,
      onSelect: () => go(id, 'travel'),
      onTravel: () => go(id, 'travel'),
      onAssign: () => go(id, 'assign'),
      onFood: () => go(id, 'food'),
    });
    el.appendChild(card);
  }
}

// ── levers UI ──
function wireLevers() {
  $('mealminus').addEventListener('click', () => { const v = Math.max(1, Number($('mealval').textContent) - 1); $('mealval').textContent = v; });
  $('mealplus').addEventListener('click', () => { const v = Math.min(5, Number($('mealval').textContent) + 1); $('mealval').textContent = v; });
  for (const b of $('pullseg').querySelectorAll('button')) b.addEventListener('click', () => setSeg('pullseg', b.dataset.v));
  for (const b of $('autoseg').querySelectorAll('button')) b.addEventListener('click', () => setSeg('autoseg', b.dataset.v));
  $('savebtn').addEventListener('click', saveSetup);
}

async function saveSetup() {
  const obj = {
    levers: {
      mealsPerDay: Number($('mealval').textContent),
      pullFrom: getSeg('pullseg') || 'bottom',
      autoEat: getSeg('autoseg') !== 'off',
    },
    peasants: state.assign.peasants || {},
  };
  try {
    const r = await api('/api/assignments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });
    state.assign = obj;
    $('savenote').innerHTML = `<span class="ok">saved ${new Date(r.savedUtc).toLocaleTimeString()}</span>`;
  } catch (e) { $('savenote').innerHTML = `<span class="err">save failed: ${e.message}</span>`; }
}

// ── Run Day Tick ──
async function runTick() {
  const btn = $('tickbtn'); btn.disabled = true; btn.textContent = 'running the day…';
  $('ticknote').textContent = '';
  try {
    const r = await api('/api/tick', { method: 'POST' });
    const tail = (r.out || '').split('\n').filter(Boolean).slice(-6).join(' | ');
    $('ticknote').innerHTML = r.exit === 0
      ? `<span class="ok">tick ok (${r.mode})</span> — ${tail}`
      : `<span class="err">tick exit ${r.exit}</span> — ${(r.err || r.out || '').slice(-300)}`;
    await loadFloat();
    await loadClan();
  } catch (e) { $('ticknote').innerHTML = `<span class="err">tick failed: ${e.message}</span>`; }
  btn.disabled = false; btn.textContent = '\u{1F319} Run Day Tick';
}

// ── boot ──
(async () => {
  wireLevers();
  $('loadbtn').addEventListener('click', loadClan);
  $('tickbtn').addEventListener('click', runTick);
  try {
    await loadConfig();
    await loadGroupCards();
    await loadAave();
    await loadFloat();
    await loadLedgerLog();
  } catch (e) {
    $('chainstat').innerHTML = `<span style="color:#c97b7b">boot: ${e.message} — is serve-live.cjs running?</span>`;
  }
})();
