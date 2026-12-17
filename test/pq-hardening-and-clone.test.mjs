import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { encodeFunctionData, keccak256, parseAbi } from 'viem';
import { createServer, DEFAULT_PAYTO, DENIED_PAYTO_ADDRESSES } from '../src/server.mjs';
import { CANONICAL_TOKENS, INCENTIV_CHAIN } from '../src/registry/mainnet.mjs';
import { markerAddress } from '../src/lib/x402-gate.mjs';
import {
  PQ_SUITE,
  PQ_TYPE,
  createPqReceiptEngine,
  createPqReceiptStore,
  generatePqSeedAndKeys,
  verifyPqReceipt
} from '../src/lib/pq-receipts.mjs';
import { verifyReceipt as verifyWithReferenceKit } from '../demo/settlement-ladder/vendor/pq-verify/src/index.mjs';
import { cloneAgentSuite } from '../scripts/clone-agent-suite.mjs';

const DENIED_ADDR = '0xFCc1D28Ad797d65CDDb2A7219c5BE6B062653cb3';
const CLEAN_PAYTO = '0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9';

async function buildSignedEoaHeader(buyer, req, payTo = CLEAN_PAYTO) {
  const validUntil = Math.floor(Date.now() / 1000) + 90;
  const signedTransaction = await buyer.signTransaction({
    type: 'eip1559',
    chainId: INCENTIV_CHAIN.id,
    to: CANONICAL_TOKENS.USDC.address,
    value: 0n,
    nonce: 0,
    gas: 100000n,
    maxFeePerGas: 10_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
    data: encodeFunctionData({
      abi: parseAbi(['function transfer(address,uint256)']),
      functionName: 'transfer',
      args: [payTo, BigInt(req.amount)]
    }),
    accessList: [{ address: markerAddress(validUntil), storageKeys: [] }]
  });
  const requestId = keccak256(signedTransaction).toLowerCase();
  const header = Buffer.from(
    JSON.stringify({ x402Version: 2, accepted: req, payload: { signedTransaction } })
  ).toString('base64');
  return { signedTransaction, requestId, header };
}

test('createServer enforces fail-closed DENY-LIST on compromised payTo and defaults to clean 0x8F6D merchant', () => {
  assert.equal(DEFAULT_PAYTO, CLEAN_PAYTO);
  assert.ok(DENIED_PAYTO_ADDRESSES.has(DENIED_ADDR.toLowerCase()));
  assert.throws(() => createServer({ payTo: DENIED_ADDR }), /Refusing deny-listed compromised INCENTIV_PAYTO/);
  assert.throws(() => createServer({ payTo: DENIED_ADDR.toLowerCase() }), /Refusing deny-listed compromised INCENTIV_PAYTO/);
});

test('Run-Before-Settle: invalid handler params return HTTP 400 charged:false WITHOUT calling settleFn', async () => {
  const buyer = privateKeyToAccount(generatePrivateKey());
  let settleCalls = 0;
  const srv = createServer({
    payTo: CLEAN_PAYTO,
    useropEnabled: true,
    freePreview: false,
    settleFn: async () => {
      settleCalls += 1;
      return { ok: true, receipt: { success: true, transaction: '0x' + 'aa'.repeat(32) } };
    }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const epPath = '/incentiv/staking/build-wrap-wcent';
    const c402 = await (await fetch(`${base}${epPath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    })).json();
    const req = c402.accepts[0];
    const { header } = await buildSignedEoaHeader(buyer, req);

    // Missing required `amountWei` triggers ValidationError inside ep.handler BEFORE settlement!
    const badRes = await fetch(`${base}${epPath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'payment-signature': header },
      body: JSON.stringify({})
    });
    assert.equal(badRes.status, 400);
    const badJson = await badRes.json();
    assert.equal(badJson.charged, false);
    assert.equal(settleCalls, 0, 'settleFn MUST NOT be called when ep.handler throws ValidationError');

    // Now send valid params with the exact same payment header (never claimed!) -> settles cleanly once!
    const okRes = await fetch(`${base}${epPath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'payment-signature': header },
      body: JSON.stringify({ amountWei: '1000000000000000000' })
    });
    assert.equal(okRes.status, 200);
    assert.equal(settleCalls, 1);
  } finally {
    srv.close();
  }
});

test('Unified ADR-0014 PQ receipts (sha512-mldsa87-ed25519): dual-signs paid response, serves /receipts/pq-keys & /receipts/:id/pq, and passes reference pq-verify', async () => {
  const buyer = privateKeyToAccount(generatePrivateKey());
  const generated = generatePqSeedAndKeys();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inc-pq-test-'));
  const storeFile = path.join(tmpDir, 'receipt-pq.jsonl');
  const deferred = [];

  const pqEngine = createPqReceiptEngine({
    enabled: true,
    seedHex: generated.seed_hex,
    env: { RECEIPT_PQ: 'on', RECEIPT_PQ_ALLOW_DEV_KEY: 'on' },
    store: createPqReceiptStore(storeFile)
  });

  const srv = createServer({
    payTo: CLEAN_PAYTO,
    publicOrigin: 'https://incentiv.genesis402.com',
    useropEnabled: true,
    freePreview: false,
    pqReceipts: pqEngine,
    pqDeps: { defer: (fn) => deferred.push(fn) },
    settleFn: async (payment, req) => ({
      ok: true,
      receipt: {
        success: true,
        transaction: keccak256(payment.payload.signedTransaction),
        network: INCENTIV_CHAIN.network,
        payer: buyer.address,
        amount: req.amount
      }
    })
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    // 1. Check /health telemetry parity (build_sha, code_fingerprint, receipt_pq)
    const health = await (await fetch(`${base}/health`)).json();
    assert.equal(health.status, 'ok');
    assert.equal(typeof health.build_sha, 'string');
    assert.equal(typeof health.code_fingerprint?.sha256, 'string');
    assert.equal(health.code_fingerprint.sha256.length, 16);
    assert.equal(health.receipt_pq.status, 'ok');
    assert.equal(health.receipt_pq.suite, PQ_SUITE);

    // 2. Check /receipts/pq-keys exact schema
    const keysRes = await fetch(`${base}/receipts/pq-keys`);
    assert.equal(keysRes.status, 200);
    const keys = await keysRes.json();
    assert.equal(keys.type, PQ_TYPE);
    assert.equal(keys.suite, PQ_SUITE);
    assert.equal(keys.ed25519_hex.length, 64);
    assert.equal(keys.mldsa87_hex.length, 5184);
    assert.equal(keys.key_fingerprint, generated.public_keys.key_fingerprint);

    // 3. Execute a paid call and verify inline `receipt_pq`
    const epPath = '/incentiv/staking/build-wrap-wcent';
    const challenge = await (await fetch(`${base}${epPath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    })).json();
    const req = challenge.accepts[0];
    const { requestId, header } = await buildSignedEoaHeader(buyer, req);

    const paidRes = await fetch(`${base}${epPath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'payment-signature': header },
      body: JSON.stringify({ amountWei: '1000000000000000000' })
    });
    assert.equal(paidRes.status, 200);
    const paidBody = await paidRes.json();
    assert.equal(typeof paidBody.receipt_pq, 'string');
    const recId = paidBody.signed_receipt.receipt.receipt_id;

    // Flush deferred self-verify
    while (deferred.length) deferred.shift()();
    const afterHealth = await (await fetch(`${base}/health`)).json();
    assert.equal(afterHealth.receipt_pq.attached, 1);
    assert.equal(afterHealth.receipt_pq.stored, 1);
    assert.equal(afterHealth.receipt_pq.self_verified, 1);
    assert.equal(afterHealth.receipt_pq.self_verify_failed, 0);

    // 4. Verify against BOTH built-in verifyPqReceipt AND the Rust-ported reference `pq-verify` kit!
    const policy = {
      facilitatorKeys: { ed25519_hex: keys.ed25519_hex, mldsa87_hex: keys.mldsa87_hex },
      expect: {
        payer: buyer.address,
        payee: CLEAN_PAYTO,
        amount: req.amount,
        asset: CANONICAL_TOKENS.USDC.address,
        network: INCENTIV_CHAIN.network,
        requestId,
        resource: `https://incentiv.genesis402.com${epPath}`
      },
      allowUnchecked: ['settlement']
    };
    const vLocal = verifyPqReceipt(paidBody.receipt_pq, policy);
    assert.equal(vLocal.ok, true, vLocal.reason || '');

    const vRef = await verifyWithReferenceKit(paidBody.receipt_pq, policy);
    assert.equal(vRef.ok, true, vRef.reason || '');

    // Tamper check: flipping 1 digit in amount breaks verification
    const tampered = paidBody.receipt_pq.replace(`"amount":"${req.amount}"`, '"amount":"999999"');
    const vTampered = await verifyWithReferenceKit(tampered, {
      ...policy,
      expect: { ...policy.expect, amount: '999999' }
    });
    assert.equal(vTampered.ok, false);

    // 5. Verify persistent retrieval at GET /receipts/:id/pq and HTTP verifier at POST /receipts/pq-verify
    const storedRes = await fetch(`${base}/receipts/${recId}/pq`);
    assert.equal(storedRes.status, 200);
    const storedJson = await storedRes.json();
    assert.equal(storedJson.receipt_id, recId);
    assert.equal(storedJson.receipt_pq, paidBody.receipt_pq);

    const httpVer = await fetch(`${base}/receipts/pq-verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ receipt_pq: paidBody.receipt_pq, expect: policy.expect })
    });
    assert.equal(httpVer.status, 200);
    assert.equal((await httpVer.json()).ok, true);
  } finally {
    srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Cookie-Cutter Clone CLI refuses deny-listed payTo and clones a clean hardened PQ agent scaffold', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'inc-clone-test-'));
  const targetDir = path.join(tmpRoot, 'cloned-agent');
  const secretsDir = path.join(tmpRoot, 'pq-secrets');
  try {
    assert.throws(
      () => cloneAgentSuite({ target: targetDir, name: 'bad-clone', payTo: DENIED_ADDR }),
      /Refusing deny-listed compromised/
    );
    assert.throws(
      () => cloneAgentSuite({ target: targetDir, name: 'inside-secrets', payTo: CLEAN_PAYTO, genPqKeysDir: path.join(targetDir, 'secrets') }),
      /OUTSIDE --target/
    );

    const res = cloneAgentSuite({
      target: targetDir,
      name: 'partner-incentiv-agent',
      payTo: CLEAN_PAYTO,
      origin: 'https://partner.example.org',
      agentId: '95721',
      port: '4055',
      genPqKeysDir: secretsDir
    });
    assert.equal(res.ok, true);
    assert.ok(fs.existsSync(path.join(targetDir, 'package-lock.json')), 'clone must emit deterministic package-lock.json for npm ci');
    const lock = JSON.parse(fs.readFileSync(path.join(targetDir, 'package-lock.json'), 'utf8'));
    assert.equal(lock.name, 'partner-incentiv-agent');
    assert.equal(lock.packages[''].name, 'partner-incentiv-agent');
    assert.ok(fs.existsSync(path.join(targetDir, 'src', 'server.mjs')));
    assert.ok(fs.existsSync(path.join(targetDir, 'src', 'lib', 'pq-receipts.mjs')));
    assert.ok(fs.existsSync(path.join(targetDir, 'deploy', 'systemd', 'partner-incentiv-agent.service')));
    assert.ok(fs.existsSync(res.pq.seed_file));
    assert.ok(fs.existsSync(res.pq.public_keys_file));
    const pub = JSON.parse(fs.readFileSync(res.pq.public_keys_file, 'utf8'));
    assert.equal(pub.suite, PQ_SUITE);
    assert.equal(pub.ed25519_hex.length, 64);
    assert.equal(pub.mldsa87_hex.length, 5184);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
