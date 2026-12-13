/**
 * Live read-only smoke verification across all 10 Incentiv Mainnet (24101) domains.
 * Boots createServer({ freePreview: true }) on loopback and probes representative
 * live endpoints in every domain against real rpc.incentiv.io, explorer.incentiv.io,
 * bundler.incentiv.io, and x402.incentiv.io.
 */
import assert from 'node:assert/strict';
import { createServer } from '../src/server.mjs';

const PROBES = [
  ['01 AA', '/incentiv/aa/derive-smart-account', { owner: '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB' }],
  ['01 AA', '/incentiv/aa/beacon-version-check', {}],
  ['02 Paymaster', '/incentiv/paymaster/config', {}],
  ['02 Paymaster', '/incentiv/paymaster/health', {}],
  ['03 TransferGate', '/incentiv/gate/policy-report', {}],
  ['03 TransferGate', '/incentiv/gate/check-x402-payment', { payTo: '0xFCc1D28Ad797d65CDDb2A7219c5BE6B062653cb3', amountAtomic: '2000', payer: '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB' }],
  ['04 Agents', '/incentiv/agents/registry-status', {}],
  ['04 Agents', '/incentiv/agents/readiness-audit', { owner: '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB' }],
  ['05 DEX', '/incentiv/dex/pools-overview', {}],
  ['05 DEX', '/incentiv/dex/cent-spot-price', {}],
  ['06 Bridge', '/incentiv/bridge/mailbox-status', {}],
  ['06 Bridge', '/incentiv/bridge/token-parity', {}],
  ['07 Staking', '/incentiv/staking/overview', {}],
  ['07 Staking', '/incentiv/staking/plans', {}],
  ['07 Staking', '/incentiv/staking/fee-distributor', {}],
  ['08 Chain/Oracles', '/incentiv/chain/network-stats', {}],
  ['08 Chain/Oracles', '/incentiv/chain/finant-reserves', {}],
  ['08 Chain/Oracles', '/incentiv/chain/redstone-oracles', {}],
  ['09 x402', '/incentiv/x402/facilitator-health', {}],
  ['09 x402', '/incentiv/x402/bazaar-analytics', {}],
  ['10 AI/Intel', '/incentiv/ai/portfolio-brief', { address: '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB' }],
  ['10 AI/Intel', '/incentiv/ai/ecosystem-snapshot', {}]
];

const srv = createServer({ freePreview: true });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
let passed = 0;
let failed = 0;

try {
  for (const [label, path, body] of PROBES) {
    try {
      const r = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(25000)
      });
      const j = await r.json();
      assert.equal(r.status, 200, `${path} returned HTTP ${r.status}: ${JSON.stringify(j)}`);
      assert.match(j.evidence_hash, /^sha256:[0-9a-f]{64}$/);
      assert.ok(Array.isArray(j.sources) && j.sources.length > 0);
      console.log(`PASS [${label}] ${path}`);
      passed++;
    } catch (e) {
      console.error(`FAIL [${label}] ${path} :: ${e.message}`);
      failed++;
    }
  }
} finally {
  srv.close();
}

console.log(`\nLive verification: ${passed} passed, ${failed} failed across all 10 Incentiv domains.`);
process.exitCode = failed ? 1 : 0;
