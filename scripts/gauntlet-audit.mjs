/**
 * Institutional Audit Gauntlet for `incentiv-x402-100`.
 * Usage:
 *   node scripts/gauntlet-audit.mjs --offline   # Stages 1-3 (CI-safe, no live RPC required)
 *   node scripts/gauntlet-audit.mjs             # Stages 1-4 (includes full 100/100 live Incentiv Mainnet sweep)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { encodeFunctionData, keccak256, parseAbi } from 'viem';
import { ENDPOINTS, buildManifest } from '../src/catalog.mjs';
import { createServer } from '../src/server.mjs';
import { CANONICAL_TOKENS, INCENTIV_CHAIN } from '../src/registry/mainnet.mjs';
import { markerAddress } from '../src/lib/x402-gate.mjs';

const offline = process.argv.includes('--offline');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAYTO = '0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9';

let totalPass = 0;
let totalFail = 0;
const pass = (stage, name) => { totalPass++; console.log(`PASS [${stage}] ${name}`); };
const fail = (stage, name, err) => { totalFail++; console.error(`FAIL [${stage}] ${name} :: ${err}`); };

// ================= STAGE 1: GOVERNANCE, MATH & HYGIENE =================
console.log('\n=== STAGE 1: Governance, Catalog & Secret Hygiene ===');
try {
  assert.equal(ENDPOINTS.length, 100);
  const m = buildManifest();
  assert.equal(Object.keys(m.domains).length, 10);
  for (const [d, c] of Object.entries(m.domains)) assert.equal(c, 10, `${d} count=${c}`);
  pass('S1', '100 endpoints across 10 Incentiv domains (10 each)');
} catch (e) { fail('S1', 'catalog invariants', e.message); }

try {
  const walk = (dir) => {
    const out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === '.env') continue;
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) out.push(...walk(p));
      else if (/\.(mjs|json|md|yml)$/i.test(ent.name)) out.push(p);
    }
    return out;
  };
  const files = walk(root);
  const badHits = [];
  for (const f of files) {
    if (path.basename(f) === 'gauntlet-audit.mjs') continue;
    const txt = fs.readFileSync(f, 'utf8');
    if (/C:\/Users\/Kevan|C:\\Users\\Kevan|apostle|x407|vault-lib|ssh:\/\//i.test(txt)) {
      badHits.push(path.relative(root, f));
    }
  }
  assert.deepEqual(badHits, [], `Forbidden strings in: ${badHits.join(', ')}`);
  pass('S1', `Secret & path hygiene across ${files.length} files`);
} catch (e) { fail('S1', 'hygiene scan', e.message); }

// ================= STAGE 2: ERC-8004, A2A, MCP & AGENT-READY DISCOVERY =================
console.log('\n=== STAGE 2: ERC-8004 & Agent-Ready Discovery ===');
const srvPaid = createServer({
  payTo: PAYTO,
  useropEnabled: true,
  freePreview: false,
  settleFn: async (payment, req) => ({
    ok: true,
    receipt: {
      success: true,
      transaction: keccak256(payment.payload.signedTransaction),
      network: INCENTIV_CHAIN.network,
      payer: '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB',
      amount: req.amount
    }
  })
});
await new Promise((r) => srvPaid.listen(0, '127.0.0.1', r));
const paidBase = `http://127.0.0.1:${srvPaid.address().port}`;

try {
  const rRoot = await fetch(`${paidBase}/`);
  assert.equal(rRoot.status, 200);
  assert.ok(rRoot.headers.get('link')?.includes('rel="api-catalog"'));
  pass('S2', 'GET / + RFC 8288 Link headers');

  const rReg = await fetch(`${paidBase}/.well-known/agent-registration.json`);
  const reg = await rReg.json();
  assert.equal(rReg.status, 200);
  assert.equal(reg.type, 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1');
  assert.equal(reg.x402Support, true);
  assert.ok(reg.registrations.length === 1 && reg.registrations[0].agentId === 95721);
  pass('S2', 'GET /.well-known/agent-registration.json (EIP-8004 #95721)');

  const rA2a = await fetch(`${paidBase}/.well-known/agent-card.json`);
  const a2a = await rA2a.json();
  assert.equal(rA2a.status, 200);
  assert.equal(a2a.skills.length, 100);
  assert.equal(a2a.erc8004.agent_id, 95721);
  pass('S2', 'GET /.well-known/agent-card.json (A2A v1.0, 100 skills)');

  const rWkInc = await fetch(`${paidBase}/.well-known/x402-incentiv`);
  assert.deepEqual(await rWkInc.json(), { network: 'eip155:24101', payTo: [PAYTO] });
  pass('S2', 'GET /.well-known/x402-incentiv');

  const rApiCat = await fetch(`${paidBase}/.well-known/api-catalog`);
  assert.equal(rApiCat.status, 200);
  assert.ok(rApiCat.headers.get('content-type').includes('application/linkset+json'));
  pass('S2', 'GET /.well-known/api-catalog (RFC 9727)');

  const rMcp = await fetch(`${paidBase}/.well-known/mcp/server-card.json`);
  const mcp = await rMcp.json();
  assert.equal(mcp.tools.length, 100);
  pass('S2', 'GET /.well-known/mcp/server-card.json (100 tools)');

  const rSkills = await fetch(`${paidBase}/.well-known/agent-skills/index.json`);
  const skills = await rSkills.json();
  const rSkillMd = await fetch(`${paidBase}/.well-known/agent-skills/incentiv-x402-100/SKILL.md`);
  assert.equal(skills.version, '0.2.0');
  assert.equal(rSkillMd.status, 200);
  pass('S2', 'Agent Skills Discovery 0.2.0 + SKILL.md');

  for (const p of ['/llms.txt', '/robots.txt', '/sitemap.xml', '/openapi.json', '/catalog', '/receipts/keys']) {
    const r = await fetch(`${paidBase}${p}`);
    assert.equal(r.status, 200, `${p} returned ${r.status}`);
  }
  pass('S2', 'GET /llms.txt, /robots.txt, /sitemap.xml, /openapi.json, /catalog, /receipts/keys');
} catch (e) {
  fail('S2', 'discovery suite', e.message);
}

// ================= STAGE 3: ADVERSARIAL x402, SIGNED RECEIPTS & 409 REPLAY =================
console.log('\n=== STAGE 3: Adversarial x402, Ed25519 Signed Receipts & 409 Replay ===');
try {
  // Check ALL 100 endpoints return 402 + PAYMENT-REQUIRED + both schemes + ERC-8004 seller block
  for (const ep of ENDPOINTS) {
    const r = await fetch(`${paidBase}${ep.path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 402, `${ep.path} expected 402`);
    assert.ok(r.headers.get('payment-required'), `${ep.path} missing PAYMENT-REQUIRED`);
    const j = await r.json();
    assert.equal(j.accepts.length, 2, `${ep.path} accepts length`);
    assert.equal(j.seller.agent_id, 95721, `${ep.path} missing ERC-8004 seller`);
  }
  pass('S3', 'All 100/100 endpoints return valid 402 challenge + PAYMENT-REQUIRED + ERC-8004 seller');

  // Signed happy path on deterministic endpoint + X-AGENT-ID + Ed25519 verify + 409 replay rejection
  const testPath = '/incentiv/staking/build-wrap-wcent';
  const ep = ENDPOINTS.find((e) => e.path === testPath);
  const c402 = await (await fetch(`${paidBase}${testPath}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
  const req = c402.accepts[0];
  const acct = privateKeyToAccount(generatePrivateKey());
  const nowS = Math.floor(Date.now() / 1000);

  const signFor = async (opts = {}) => {
    const rawTx = await acct.signTransaction({
      type: 'eip1559',
      chainId: opts.chainId ?? INCENTIV_CHAIN.id,
      to: CANONICAL_TOKENS.USDC.address,
      value: 0n,
      nonce: opts.nonce ?? 0,
      gas: 100000n,
      maxFeePerGas: 10_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
      data: encodeFunctionData({
        abi: parseAbi(['function transfer(address,uint256)']),
        functionName: 'transfer',
        args: [opts.payTo ?? PAYTO, BigInt(opts.amount ?? req.amount)]
      }),
      accessList: [{ address: markerAddress(opts.validUntil ?? (nowS + 90)), storageKeys: [] }]
    });
    return Buffer.from(JSON.stringify({ x402Version: 2, accepted: req, payload: { signedTransaction: rawTx } })).toString('base64');
  };

  // Adversarial rejections (must fail closed with 402, charged: false)
  const badCases = [
    ['tampered amount', await signFor({ amount: '1' })],
    ['tampered payTo', await signFor({ payTo: acct.address })],
    ['wrong chainId', await signFor({ chainId: 8453 })],
    ['expired deadline', await signFor({ validUntil: nowS - 10 })],
    ['malformed base64', '!!!not-base64!!!']
  ];
  for (const [label, hdr] of badCases) {
    const r = await fetch(`${paidBase}${testPath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'payment-signature': hdr },
      body: JSON.stringify(ep.exampleInput)
    });
    assert.equal(r.status, 402, `${label} expected 402 got ${r.status}`);
    const j = await r.json();
    assert.equal(j.charged, false, `${label} charged must be false`);
  }
  pass('S3', 'Adversarial rejections (tampered amount/payTo, wrong chainId, expired deadline, malformed header)');

  // Happy path + Ed25519 receipt + X-AGENT-ID
  const goodSig = await signFor({ nonce: 1 });
  const rOk = await fetch(`${paidBase}${testPath}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'payment-signature': goodSig, 'x-agent-id': '95721' },
    body: JSON.stringify(ep.exampleInput)
  });
  assert.equal(rOk.status, 200);
  const okBody = await rOk.json();
  assert.ok(okBody.signed_receipt && okBody.signed_receipt.signature);
  assert.equal(okBody.signed_receipt.receipt.buyer_agent_id, '95721');

  const rVerify = await fetch(`${paidBase}/receipts/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ receipt: okBody.signed_receipt.receipt, signature: okBody.signed_receipt.signature })
  });
  assert.equal(rVerify.status, 200);
  assert.equal((await rVerify.json()).valid, true);
  pass('S3', 'Signed Ed25519 receipt issued with X-AGENT-ID=95721 and verified offline via /receipts/verify');

  // Replay same payment -> 409
  const rReplay = await fetch(`${paidBase}${testPath}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'payment-signature': goodSig },
    body: JSON.stringify(ep.exampleInput)
  });
  assert.equal(rReplay.status, 409);
  assert.equal((await rReplay.json()).error, 'payment_already_settled');
  pass('S3', 'Replay protection rejects duplicate payment proof with HTTP 409 payment_already_settled');
} catch (e) {
  fail('S3', 'adversarial / receipt / replay suite', e.message);
} finally {
  srvPaid.close();
}

// ================= STAGE 4: FULL 100/100 LIVE INCENTIV MAINNET SWEEP =================
if (!offline) {
  console.log('\n=== STAGE 4: Full 100/100 Live Sweep on Incentiv Mainnet (24101) ===');
  const srvLive = createServer({ freePreview: true });
  await new Promise((r) => srvLive.listen(0, '127.0.0.1', r));
  const liveBase = `http://127.0.0.1:${srvLive.address().port}`;
  const results = [];

  try {
    for (const ep of ENDPOINTS) {
      const t0 = Date.now();
      try {
        const r = await fetch(`${liveBase}${ep.path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(ep.exampleInput || {}),
          signal: AbortSignal.timeout(30000)
        });
        const ms = Date.now() - t0;
        const j = await r.json();
        if (r.status === 200 && /^sha256:[0-9a-f]{64}$/.test(j.evidence_hash || '')) {
          pass('S4', `${ep.path} (${ms} ms)`);
          results.push({ id: ep.id, domain: ep.domain, path: ep.path, status: r.status, ms, ok: true, evidence_hash: j.evidence_hash });
        } else {
          fail('S4', ep.path, `HTTP ${r.status}: ${JSON.stringify(j).slice(0, 180)}`);
          results.push({ id: ep.id, domain: ep.domain, path: ep.path, status: r.status, ms, ok: false, error: JSON.stringify(j).slice(0, 180) });
        }
      } catch (e) {
        const ms = Date.now() - t0;
        fail('S4', ep.path, e.message);
        results.push({ id: ep.id, domain: ep.domain, path: ep.path, status: 0, ms, ok: false, error: e.message });
      }
    }
  } finally {
    srvLive.close();
  }

  const passedLive = results.filter((r) => r.ok).length;
  const failedLive = results.filter((r) => !r.ok).length;
  const reportLines = [
    '# Live Verification Report — `incentiv-x402-100`',
    '',
    `- **Timestamp (UTC):** ${new Date().toISOString()}`,
    `- **Network:** Incentiv Mainnet (\`eip155:24101\`)`,
    `- **Total Endpoints Swept:** ${results.length}`,
    `- **Passed (HTTP 200 + SHA-256 evidence):** ${passedLive}`,
    `- **Failed:** ${failedLive}`,
    '',
    '| # | Domain | Endpoint | HTTP | Latency | Evidence Hash / Error |',
    '|---|---|---|---|---|---|'
  ];
  results.forEach((r, idx) => {
    reportLines.push(`| ${idx + 1} | ${r.domain} | \`${r.path}\` | ${r.status} | ${r.ms} ms | ${r.ok ? `\`${r.evidence_hash.slice(0, 22)}...\`` : r.error} |`);
  });
  reportLines.push('');
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'VERIFICATION-REPORT.md'), reportLines.join('\n'));
  console.log(`\nWrote docs/VERIFICATION-REPORT.md (${passedLive}/${results.length} passed).`);
}

console.log(`\nGAUNTLET SUMMARY: ${totalPass} passed, ${totalFail} failed.`);
process.exitCode = totalFail ? 1 : 0;
