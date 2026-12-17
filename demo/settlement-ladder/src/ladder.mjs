// Settlement Ladder core: one rung = live 402 probe of the real endpoint (unpaid) + one settlement on the rung's lane
// (Stellar testnet = real testnet tx; other lanes = labelled local simulation) + a dual-signed receipt + public-kit verify.
import { readFileSync, existsSync } from 'node:fs';
import { signReceipt, verify } from './receipt.mjs';
import { simulated, stellarTestnet } from './lanes.mjs';
import { isDenied, DENIED } from './denylist.mjs';

const ROOT = new URL('../', import.meta.url);
export const LADDER = JSON.parse(readFileSync(new URL('data/ladder.json', ROOT), 'utf8'));
const SECURE = process.env.LADDER_SECURE_DIR || '/home/box/secure/settlement-ladder';
// Demo receipt key (NOT a rail key): LADDER_RECEIPT_SEED env, else the local wallet file, else a fresh random key held in
// memory for this process only. Nothing is written to disk and the seed is never logged or returned.
let EPHEMERAL = null;
const seedHex = () => {
  if (/^[0-9a-f]{128}$/i.test(process.env.LADDER_RECEIPT_SEED || '')) return process.env.LADDER_RECEIPT_SEED;
  const f = SECURE + '/testnet-wallets.json';
  if (existsSync(f)) { try { return JSON.parse(readFileSync(f, 'utf8')).ladder_receipt_key.seed_hex; } catch {} }
  if (!EPHEMERAL) EPHEMERAL = Array.from(crypto.getRandomValues(new Uint8Array(64)), (b) => b.toString(16).padStart(2, '0')).join('');
  return EPHEMERAL;
};
const UA = 'settlement-ladder/0.1 (+https://incentiv.genesis402.com/watch; unpaid 402 probe, never pays)';

const fresh = () => ({ testnet: { settlements: 0, amount_atomic: '0' }, simulated: { settlements: 0, amount_atomic: '0' }, gold_previews: 0, updated_at: null });
let COUNTER = null;
export function counter() { return (COUNTER ||= fresh()); }
function bump(mode, atomic) {
  const c = counter(); const b = c[mode];
  b.settlements += 1; b.amount_atomic = String(BigInt(b.amount_atomic) + BigInt(atomic || 0)); c.updated_at = new Date().toISOString();
  return c;
}
export function bumpGold() { const c = counter(); c.gold_previews += 1; c.updated_at = new Date().toISOString(); return c; }
export const realHistory = () => {
  const h = Object.values(LADDER.onchain_hosts).filter((x) => !isDenied(x.payTo)); const n = h.reduce((s, x) => s + x.transfers_in, 0);
  const a = h.reduce((s, x) => s + BigInt(x.total_atomic), 0n);
  return { settlements: n, amount_atomic: String(a), network: 'Incentiv mainnet (eip155:24101)', excluded: 'twin payTo 0xFCc1…3cb3 (Vault/ERC-8004 owner wallet isolated from merchant payTo settlement) not counted', note: 'real on-chain USDC into our two Incentiv-host payTo wallets, all from our own operator test wallets (Dec 12-13); read from the Incentiv explorer' };
};

async function probe(r) {
  const t0 = Date.now();
  try {
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 3500);
    const res = await fetch(r.resource, { method: r.method || 'POST', headers: { 'content-type': 'application/json', 'user-agent': UA }, body: JSON.stringify(r.example_body || {}), signal: ctl.signal });
    clearTimeout(to);
    let offer = null; const pr = res.headers.get('payment-required');
    if (pr) { try { const j = JSON.parse(atob(pr)); const a = (j.accepts || []).find((x) => x.network === 'eip155:24101') || (j.accepts || [])[0]; offer = a ? { scheme: a.scheme, network: a.network, amount: a.amount, payTo: a.payTo } : null; } catch {} }
    return { status: res.status, offer, ms: Date.now() - t0 };
  } catch (e) { return { status: 0, error: String(e.name || e), ms: Date.now() - t0 }; }
}

export async function runRung(n, emit) {
  const T0 = Date.now();
  const r = LADDER.rungs.find((x) => x.rung === n);
  if (!r || r.gold) throw new Error('no such paid rung ' + n);
  if (r.blocked || isDenied(r.payTo)) { emit('blocked', { rung: n, reason: r.blocked_reason || 'payTo on deny-list' }); return { rung: n, blocked: true }; }
  const chain = LADDER.chains[r.lane];
  const amount = r.onchain ? r.onchain.amount_atomic : '0';
  emit('start', { rung: n, lane: r.lane, chain: chain.label, color: chain.color, endpoint: r.host + r.path, path_kind: r.path_kind,
    onchain: r.onchain ? { amount_usdc: r.onchain.amount_usdc, tx: r.onchain.example_tx, block: r.onchain.example_block, settled_type: r.onchain.settled_type, count: r.onchain.settlement_count } : 'no settlement on record' });
  const pP = probe(r).then((p) => (emit('probe', p), p));
  emit('settling', { lane: r.lane, mode: r.lane === 'stellar' ? 'testnet' : 'simulated' });
  const laneKey = r.path_kind === 'erc4337-gasless' ? 'incentiv-4337' : r.lane;
  const st = r.lane === 'stellar' ? await stellarTestnet(chain, amount, 'ladder r' + n) : await simulated(laneKey, chain, amount);
  if (isDenied(st.payee)) throw new Error('refusing: settlement payee is on the deny-list');
  emit('settled', { mode: st.mode, chain: st.chain, hash: st.hash, block: st.block, explorer: st.explorer, note: st.note, ms: Date.now() - T0 });
  const facts = { protocol: st.mode === 'testnet' ? 'x402-settlement-ladder-testnet' : 'x402-settlement-ladder-simulated', scheme: r.path_kind === 'erc4337-gasless' ? 'incentiv-userop' : 'exact',
    network: st.network, asset: st.asset, amount: st.amount, payer: st.payer, payee: st.payee, settlementTx: st.settlementTx,
    requestId: '0x' + Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join(''),
    receiptId: 'ladder-r' + n + '-' + Date.now().toString(36), resource: r.resource, settledAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z') };
  const rc = signReceipt(facts, seedHex());
  emit('receipt', { receipt_id: facts.receiptId, attestation_digest: rc.attestation_digest.slice(0, 24) + '…', suite: 'sha512-mldsa87-ed25519', settlement_tx: facts.settlementTx });
  const v = await verify(rc.attestation, rc.keys, facts, st.checkSettlement);
  emit('verify', { ...v, ms: Date.now() - T0 });
  const c = bump(st.mode, st.mode === 'testnet' ? amount : amount); // counted in the rung's USDC-equivalent atomic units, per mode
  const p = await pP;
  emit('counter', { ...c, real_history: realHistory() });
  const out = { rung: n, lane: r.lane, chain: st.chain, mode: st.mode, hash: st.hash, block: st.block, explorer: st.explorer, verdict: v.verdict, settlement_checked: v.settlement_checked,
    probe_status: p.status, live_offer: p.offer || null, onchain_amount_usdc: r.onchain ? r.onchain.amount_usdc : null, total_ms: Date.now() - T0 };
  emit('done', out);
  return out;
}
