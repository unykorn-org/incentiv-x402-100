import test from 'node:test';
import assert from 'node:assert/strict';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { encodeFunctionData, parseAbi } from 'viem';
import { ENDPOINTS, BY_PATH, buildManifest } from '../src/catalog.mjs';
import { createServer } from '../src/server.mjs';
import { CANONICAL_TOKENS, INCENTIV_CHAIN } from '../src/registry/mainnet.mjs';
import { formatAtomic, mulDiv, parseDecimalToAtomic, reqSafeHttpsUrl } from '../src/lib/math.mjs';
import { buildAcceptsForEndpoint, markerAddress, verifyPaymentPayloadLocally } from '../src/lib/x402-gate.mjs';

test('catalog defines exactly 100 unique endpoints (10 domains x 10) with integer atomic prices', () => {
  assert.equal(ENDPOINTS.length, 100);
  const manifest = buildManifest();
  assert.equal(manifest.total_endpoints, 100);
  const domainEntries = Object.entries(manifest.domains);
  assert.equal(domainEntries.length, 10);
  for (const [domain, count] of domainEntries) {
    assert.equal(count, 10, `Domain ${domain} should have 10 endpoints`);
  }
  for (const ep of ENDPOINTS) {
    assert.match(ep.path, /^\/incentiv\/[a-z0-9-]+\/[a-z0-9-]+$/);
    assert.match(ep.priceAtomic, /^[1-9][0-9]*$/);
    assert.ok(BigInt(ep.priceAtomic) > 0n);
    assert.equal(BY_PATH.get(ep.path), ep);
  }
});

test('integer BigInt math and SSRF protections behave strictly', () => {
  assert.equal(parseDecimalToAtomic('0.0025', 6), 2500n);
  assert.equal(parseDecimalToAtomic('1.5', 18), 1_500_000_000_000_000_000n);
  assert.equal(formatAtomic(2500n, 6, 6), '0.002500');
  assert.equal(mulDiv(1000n, 9700n, 10000n), 970n);
  assert.throws(() => parseDecimalToAtomic('-1', 6));
  assert.throws(() => parseDecimalToAtomic('1e-3', 6));
  assert.throws(() => parseDecimalToAtomic('0.0000001', 6));

  assert.equal(reqSafeHttpsUrl({ u: 'https://twin.unykorn.org/health' }, 'u'), 'https://twin.unykorn.org/health');
  assert.throws(() => reqSafeHttpsUrl({ u: 'http://twin.unykorn.org' }, 'u'));
  assert.throws(() => reqSafeHttpsUrl({ u: 'https://127.0.0.1/x' }, 'u'));
  assert.throws(() => reqSafeHttpsUrl({ u: 'https://169.254.169.254/latest' }, 'u'));
  assert.throws(() => reqSafeHttpsUrl({ u: 'https://10.0.0.1/internal' }, 'u'));
});

test('server serves discovery metadata, /.well-known/x402-incentiv, and x402 402 challenges', async () => {
  const srv = createServer({ payTo: '0xFCc1D28Ad797d65CDDb2A7219c5BE6B062653cb3', useropEnabled: true, freePreview: false });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const h = await (await fetch(`${base}/health`)).json();
    assert.equal(h.total_endpoints, 100);
    assert.deepEqual(h.schemes, ['incentiv-eoa-tx', 'incentiv-userop']);

    const wk = await (await fetch(`${base}/.well-known/x402-incentiv`)).json();
    assert.deepEqual(wk, { network: 'eip155:24101', payTo: ['0xFCc1D28Ad797d65CDDb2A7219c5BE6B062653cb3'] });

    const cat = await (await fetch(`${base}/catalog`)).json();
    assert.equal(cat.total_endpoints, 100);

    const oapi = await (await fetch(`${base}/openapi.json`)).json();
    assert.equal(Object.keys(oapi.paths).length, 100);

    const c402 = await fetch(`${base}/incentiv/aa/derive-smart-account`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(c402.status, 402);
    assert.ok(c402.headers.get('payment-required'));
    const body402 = await c402.json();
    assert.equal(body402.accepts.length, 2);
    assert.equal(body402.accepts[0].scheme, 'incentiv-eoa-tx');
    assert.equal(body402.accepts[1].scheme, 'incentiv-userop');
  } finally {
    srv.close();
  }
});

test('local EOA payment verifier validates signed EIP-1559 transfer + x402 marker and rejects tampering', async () => {
  const acct = privateKeyToAccount(generatePrivateKey());
  const payTo = '0xFCc1D28Ad797d65CDDb2A7219c5BE6B062653cb3';
  const req = buildAcceptsForEndpoint(BY_PATH.get('/incentiv/aa/derive-smart-account'), { payTo, useropEnabled: false })[0];
  const nowS = Math.floor(Date.now() / 1000);
  const validUntil = nowS + 90;
  const signedTransaction = await acct.signTransaction({
    type: 'eip1559',
    chainId: INCENTIV_CHAIN.id,
    to: CANONICAL_TOKENS.USDC.address,
    value: 0n,
    nonce: 0,
    gas: 100000n,
    maxFeePerGas: 10_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
    data: encodeFunctionData({ abi: parseAbi(['function transfer(address,uint256)']), functionName: 'transfer', args: [payTo, BigInt(req.amount)] }),
    accessList: [{ address: markerAddress(validUntil), storageKeys: [] }]
  });
  const okRes = await verifyPaymentPayloadLocally({ x402Version: 2, accepted: req, payload: { signedTransaction } }, req, nowS);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.payer, acct.address.toLowerCase());

  const badRes = await verifyPaymentPayloadLocally(
    { x402Version: 2, accepted: { ...req, amount: '999999' }, payload: { signedTransaction } },
    req,
    nowS
  );
  assert.equal(badRes.ok, false);
});

test('offline deterministic endpoints execute cleanly via HTTP in freePreview mode', async () => {
  const srv = createServer({ freePreview: true });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (path, body) => {
    const r = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json() };
  };
  try {
    const dec = await call('/incentiv/aa/decode-userop-calldata', { callData: BY_PATH.get('/incentiv/aa/decode-userop-calldata').exampleInput.callData });
    assert.equal(dec.status, 200);
    assert.equal(dec.json.data.canonical, true);

    const pol = await call('/incentiv/agents/generate-mcp-policy', { maxUsdcPerCall: '0.05', dailyUsdcCap: '1.00', validDays: 14 });
    assert.equal(pol.status, 200);
    const val = await call('/incentiv/agents/validate-mcp-policy', { policy: pol.json.data.policy });
    assert.equal(val.status, 200);
    assert.equal(val.json.data.valid, true);

    const wrap = await call('/incentiv/staking/build-wrap-wcent', { amountWei: '1000000000000000000' });
    assert.equal(wrap.status, 200);
    assert.equal(wrap.json.data.value, '1000000000000000000');

    const gen = await call('/incentiv/ai/x402-integration-gen', { payTo: '0xFCc1D28Ad797d65CDDb2A7219c5BE6B062653cb3', routePath: '/api/infer', priceUsd: '0.005' });
    assert.equal(gen.status, 200);
    assert.equal(gen.json.data.well_known_x402_incentiv.network, 'eip155:24101');
  } finally {
    srv.close();
  }
});
