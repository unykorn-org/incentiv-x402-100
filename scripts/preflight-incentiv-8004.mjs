#!/usr/bin/env node
/**
 * preflight-incentiv-8004.mjs — read-only live verification of Incentiv (eip155:24101),
 * /watch Settlement Ladder, twin.unykorn.org Core Rail, btc402 full node, Incentiv Bazaar,
 * and rail-v2.unykorn.org Post-Quantum (sha512-mldsa87-ed25519) keyset. Exits 1 on any failure.
 *
 * Expected Incentiv Merchant Receivers (M-3):
 *   - 0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9 (twin.unykorn.org, incentiv.genesis402.com, rail-v2.unykorn.org)
 *   - 0x96c3153f5fAeAD667059d1cDf162a7fE1dcAA226 (incentiv.digitalgiant.xyz — FTH agent fth-records)
 */
// Vault/ERC-8004 owner wallet isolated from merchant payTo settlement
const VAULT_NON_PAYTO_DENYLIST = new Set(['0xfcc1d28ad797d65cddb2a7219c5be6b062653cb3']);
export const EXPECTED_MERCHANT_PAYTOS = {
  'twin.unykorn.org': '0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9',
  'incentiv.genesis402.com': '0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9',
  'rail-v2.unykorn.org': '0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9',
  'incentiv.digitalgiant.xyz': '0x96c3153f5fAeAD667059d1cDf162a7fE1dcAA226' // FTH agent fth-records
};
// Every Incentiv offer must pay one of the two expected merchant receivers, and never the Vault wallet above.
const EXPECTED_MERCHANT_SET = new Set(Object.values(EXPECTED_MERCHANT_PAYTOS).map((x) => x.toLowerCase()));
function assertMerchantPayTo(host, offers) {
  const want = EXPECTED_MERCHANT_PAYTOS[host];
  for (const a of offers) {
    const got = String(a.payTo || '').toLowerCase();
    if (VAULT_NON_PAYTO_DENYLIST.has(got)) throw new Error(`non-payTo Vault address ${a.payTo}`);
    if (!EXPECTED_MERCHANT_SET.has(got)) throw new Error(`payTo ${a.payTo} is not an expected Incentiv merchant receiver`);
    if (want && got !== want.toLowerCase()) throw new Error(`payTo ${a.payTo} != expected ${want} for ${host}`);
  }
}
const checks = [];

async function check(name, fn) {
  try {
    const detail = await fn();
    console.log(`[PASS] ${name} — ${detail}`);
    checks.push({ name, ok: true });
  } catch (err) {
    console.error(`[FAIL] ${name} — ${err.message}`);
    checks.push({ name, ok: false });
  }
}

async function fetchJson(url, opts = {}) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000), ...opts });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-json */ }
  return { status: res.status, headers: res.headers, json, text };
}

function decodePaymentRequired(res) {
  const hdr = res.headers.get('payment-required');
  if (!hdr) throw new Error('missing payment-required header');
  return JSON.parse(Buffer.from(hdr, 'base64').toString('utf8'));
}

await check('incentiv.genesis402.com /status.json & 402 gate', async () => {
  const st = await fetchJson('https://incentiv.genesis402.com/status.json');
  if (st.status !== 200 || !st.json?.guardian?.ok) throw new Error(`HTTP ${st.status}`);
  const p = await fetch('https://incentiv.genesis402.com/incentiv/chain/network-stats', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(15000) });
  if (p.status !== 402) throw new Error(`expected 402, got ${p.status}`);
  const ch = decodePaymentRequired(p);
  const inc = (ch.accepts || []).filter((a) => a.network === 'eip155:24101');
  if (!inc.length) throw new Error('no eip155:24101 offer');
  assertMerchantPayTo('incentiv.genesis402.com', inc);
  return `block=${st.json.guardian.chain_block}, schemes=${inc.map((x) => x.scheme).join(',')}`;
});

await check('incentiv.digitalgiant.xyz /status.json & 402 gate', async () => {
  const st = await fetchJson('https://incentiv.digitalgiant.xyz/status.json');
  if (st.status !== 200 || !st.json?.guardian?.ok) throw new Error(`HTTP ${st.status}`);
  const p = await fetch('https://incentiv.digitalgiant.xyz/incentiv/aa/derive-smart-account', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(15000) });
  if (p.status !== 402) throw new Error(`expected 402, got ${p.status}`);
  const ch = decodePaymentRequired(p);
  const inc = (ch.accepts || []).filter((a) => a.network === 'eip155:24101');
  if (!inc.length) throw new Error('no eip155:24101 offer');
  assertMerchantPayTo('incentiv.digitalgiant.xyz', inc);
  return `block=${st.json.guardian.chain_block}, payTo=${inc[0].payTo}`;
});

await check('/watch Settlement Ladder (blocked: [])', async () => {
  const l = await fetchJson('https://incentiv.genesis402.com/api/ladder');
  if (l.status !== 200 || !Array.isArray(l.json?.rungs)) throw new Error(`HTTP ${l.status}`);
  if ((l.json.blocked || []).length !== 0) throw new Error(`blocked count=${l.json.blocked.length}`);
  const bad = l.json.rungs.filter((r) => r.blocked);
  if (bad.length) throw new Error(`rungs still blocked: ${bad.map((x) => x.rung).join(',')}`);
  return `rungs=${l.json.rungs.length}, blocked=0`;
});

await check('twin.unykorn.org /status (380/380 & owed_open=0) & Incentiv 402 gate', async () => {
  const st = await fetchJson('https://twin.unykorn.org/status');
  if (st.status !== 200 || !st.json?.healthy) throw new Error(`healthy=${st.json?.healthy}`);
  if (st.json.endpoints?.payable !== st.json.endpoints?.advertised) throw new Error(`payable=${st.json.endpoints?.payable}/${st.json.endpoints?.advertised}`);
  if (st.json.make_good?.owed_open !== 0) throw new Error(`owed_open=${st.json.make_good?.owed_open}`);
  const p = await fetch('https://twin.unykorn.org/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(15000) });
  if (p.status !== 402) throw new Error(`expected 402, got ${p.status}`);
  const ch = decodePaymentRequired(p);
  const inc = (ch.accepts || []).filter((a) => a.network === 'eip155:24101');
  if (!inc.length) throw new Error('no eip155:24101 offer');
  assertMerchantPayTo('twin.unykorn.org', inc);
  return `payable=${st.json.endpoints.payable}/${st.json.endpoints.advertised}, owed_open=0, payTo=${inc[0].payTo}`;
});

for (const origin of [
  'https://twin.unykorn.org',
  'https://rail-v2.unykorn.org',
  'https://incentiv.genesis402.com',
  'https://incentiv.digitalgiant.xyz'
]) {
  const host = new URL(origin).host;
  await check(`${host} PQ keyset & runtime health (sha512-mldsa87-ed25519)`, async () => {
    const k = await fetchJson(`${origin}/receipts/pq-keys`);
    if (k.status !== 200 || k.json?.suite !== 'sha512-mldsa87-ed25519') {
      throw new Error(`status=${k.status} suite=${k.json?.suite}`);
    }
    if ((k.json.ed25519_hex || '').length !== 64) {
      throw new Error(`ed25519_hex len=${(k.json.ed25519_hex || '').length}`);
    }
    if ((k.json.mldsa87_hex || '').length !== 5184) {
      throw new Error(`mldsa87_hex len=${(k.json.mldsa87_hex || '').length}`);
    }
    const h = await fetchJson(`${origin}/health`);
    if (h.status !== 200 || h.json?.status !== 'ok') {
      throw new Error(`/health status=${h.status} body.status=${h.json?.status}`);
    }
    const sha = h.json?.build_sha || 'unknown';
    const fp = h.json?.code_fingerprint?.sha256 || 'none';
    const pqSt = h.json?.receipt_pq?.status || h.json?.pq || 'unknown';
    if (pqSt !== 'ok') throw new Error(`/health receipt_pq=${pqSt}`);
    return `suite=${k.json.suite}, build_sha=${sha}, code_fp=${fp}, ed25519=32B, mldsa87=2592B`;
  });
}

await check('btc402.genesis402.com /health', async () => {
  const h = await fetchJson('https://btc402.genesis402.com/health');
  if (h.status !== 200 || !h.json?.synced) throw new Error(`status=${h.status} synced=${h.json?.synced}`);
  return `blocks=${h.json.blocks}, tier=${h.json.service_tier}`;
});

await check('Incentiv Bazaar (>=100 UnyKorn/Genesis402 listings)', async () => {
  const all = [];
  for (let offset = 0; offset < 300; offset += 100) {
    const page = await fetchJson(`https://x402.incentiv.io/discovery/resources?limit=100&offset=${offset}`);
    if (page.status !== 200) throw new Error(`HTTP ${page.status}`);
    const items = page.json?.items || page.json?.resources || [];
    all.push(...items);
    if (items.length < 100) break;
  }
  const ours = all.filter((x) => /incentiv\.genesis402\.com|incentiv\.digitalgiant\.xyz|twin\.unykorn\.org/.test(x.resource));
  if (ours.length < 100) throw new Error(`expected >=100 ours, got ${ours.length}`);
  return `ours=${ours.length}, total=${all.length}`;
});

const failed = checks.filter((c) => !c.ok).length;
console.log(`\nSummary: ${checks.length - failed}/${checks.length} CHECKS PASSED`);
if (failed) process.exit(1);
