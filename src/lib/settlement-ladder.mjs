// Settlement Ladder demo (/watch) mounted on the origin. Preview only: lanes are labelled SIMULATED (Stellar testnet when a
// testnet wallet file is present), receipts are signed with a demo key (never a rail key), nothing pays, nothing is minted.
// Enabled only for the incentiv.genesis402.com and incentiv.digitalgiant.xyz origins (or SETTLEMENT_LADDER=true); SETTLEMENT_LADDER=false turns it off.
// Demo modules load lazily, so a problem in the demo can never affect the 100 x402 routes.
import { readFile } from 'node:fs/promises';

export const LADDER_PATHS = new Set(['/watch', '/watch/', '/api/ladder', '/api/counter', '/api/run', '/api/gold']);
const DEMO = new URL('../../demo/settlement-ladder/', import.meta.url);
const MAX_CONCURRENT = 4;
const MAX_PER_MINUTE = 120;

export const LADDER_HOSTS = new Set(['incentiv.genesis402.com', 'incentiv.digitalgiant.xyz']);

export function ladderEnabled(publicOrigin, env = process.env) {
  if (env.SETTLEMENT_LADDER === 'false') return false;
  if (env.SETTLEMENT_LADDER === 'true') return true;
  try { return LADDER_HOSTS.has(new URL(publicOrigin).hostname); } catch { return false; }
}

let mods = null;
async function load() {
  if (!mods) {
    mods = Promise.all([import(new URL('src/ladder.mjs', DEMO).href), import(new URL('src/gold.mjs', DEMO).href)])
      .then(([ladder, gold]) => ({ ...ladder, runGold: gold.runGold }))
      .catch((e) => { mods = null; throw e; });
  }
  return mods;
}
let page = null;
const loadPage = async () => (page ||= await readFile(new URL('public/index.html', DEMO)));

let active = 0;
let windowStart = 0;
let windowCount = 0;
function admit() {
  const now = Date.now();
  if (now - windowStart > 60000) { windowStart = now; windowCount = 0; }
  if (active >= MAX_CONCURRENT || windowCount >= MAX_PER_MINUTE) return false;
  active += 1; windowCount += 1;
  return true;
}

const SEC = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
function json(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SEC });
  res.end(JSON.stringify(obj));
}
function sse(res) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no', ...SEC });
  return (event, data) => res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
}

/** Returns true when the request was handled. Only GET on LADDER_PATHS is ever claimed. */
export async function handleLadder(req, res, p, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (!LADDER_PATHS.has(p)) return false;
  try {
    if (p === '/watch' || p === '/watch/') {
      const html = await loadPage();
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=60', ...SEC });
      res.end(req.method === 'HEAD' ? undefined : html);
      return true;
    }
    const L = await load();
    if (p === '/api/ladder') {
      const X = L.LADDER;
      json(res, 200, {
        preview: true, real_money_moved: false, chains: X.chains, endpoints_real: X.endpoints_real, settled_on_chain: X.settled_on_chain,
        no_settlement_on_record: X.no_settlement_on_record, blocked: X.blocked, onchain_min_usdc: X.onchain_min_usdc, onchain_max_usdc: X.onchain_max_usdc,
        counter: L.counter(), real_history: L.realHistory(),
        rungs: X.rungs.map((r) => ({ rung: r.rung, gold: !!r.gold, lane: r.lane, endpoint: r.gold ? r.path : r.host + r.path, path_kind: r.path_kind || null,
          blocked: !!r.blocked, blocked_reason: r.blocked_reason || null,
          onchain: r.onchain ? { amount_usdc: r.onchain.amount_usdc, tx: r.onchain.example_tx, settled_type: r.onchain.settled_type, count: r.onchain.settlement_count } : null }))
      });
      return true;
    }
    if (p === '/api/counter') { json(res, 200, { ...L.counter(), real_history: L.realHistory() }); return true; }
    if (!admit()) { json(res, 429, { error: 'busy', message: 'Settlement Ladder is at capacity; try again in a moment' }); return true; }
    const emit = sse(res);
    try {
      if (p === '/api/run') {
        const n = Number(url.searchParams.get('rung'));
        if (!Number.isInteger(n) || n < 1) throw new Error('rung must be a positive integer');
        await L.runRung(n, emit);
      } else {
        const g = await L.runGold(emit);
        if (g && g.verdict === 'PASS') emit('counter', { ...L.bumpGold(), real_history: L.realHistory() });
      }
    } catch (e) {
      emit('error', { message: String(e?.message || e) });
    } finally {
      active -= 1;
      res.end();
    }
    return true;
  } catch (e) {
    if (!res.headersSent) json(res, 503, { error: 'settlement_ladder_unavailable', message: String(e?.message || e) });
    else res.end();
    return true;
  }
}
