import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { encodeFunctionData, keccak256, parseAbi } from 'viem';
import { createServer, DEFAULT_PAYTO, VAULT_NON_PAYTO_DENYLIST } from '../src/server.mjs';
import { CANONICAL_TOKENS, CONTRACTS, INCENTIV_CHAIN } from '../src/registry/mainnet.mjs';
import {
  computeUserOpHash,
  markerAddress,
  paymentNonceKey,
  verifyPaymentPayloadLocally
} from '../src/lib/x402-gate.mjs';
import { createReplayGuard } from '../src/lib/receipts.mjs';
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

function buildValidUserOpPayment(buyerAddr, req, { signature = '0x' + '11'.repeat(65), nonceOverride = null } = {}) {
  const validUntil = Math.floor(Date.now() / 1000) + 90;
  const paymentId = '0x' + '22'.repeat(32);
  const nonceKey = paymentNonceKey(paymentId, validUntil);
  const nonce = nonceOverride !== null ? nonceOverride : (nonceKey << 64n);
  const callData = encodeFunctionData({
    abi: parseAbi(['function executeBatch(address[] dest, uint256[] value, bytes[] func)']),
    functionName: 'executeBatch',
    args: [
      [CANONICAL_TOKENS.USDC.address],
      [0n],
      [encodeFunctionData({
        abi: parseAbi(['function transfer(address to, uint256 amount)']),
        functionName: 'transfer',
        args: [CLEAN_PAYTO, BigInt(req.amount)]
      })]
    ]
  });
  const op = {
    sender: buyerAddr,
    nonce: typeof nonce === 'bigint' ? nonce : 0n,
    callData,
    callGasLimit: 120000n,
    verificationGasLimit: 120000n,
    preVerificationGas: 50000n,
    maxFeePerGas: 10_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
    signature
  };
  const userOpHash = computeUserOpHash(op);
  return {
    x402Version: 2,
    accepted: req,
    payload: {
      validUntil,
      paymentId,
      userOpHash,
      userOperation: {
        sender: buyerAddr,
        nonce: typeof nonce === 'bigint' ? nonce.toString() : nonce,
        callData,
        callGasLimit: op.callGasLimit.toString(),
        verificationGasLimit: op.verificationGasLimit.toString(),
        preVerificationGas: op.preVerificationGas.toString(),
        maxFeePerGas: op.maxFeePerGas.toString(),
        maxPriorityFeePerGas: op.maxPriorityFeePerGas.toString(),
        signature
      }
    }
  };
}

test('createServer enforces fail-closed VAULT_NON_PAYTO_DENYLIST on 0xFCc1 and defaults to clean 0x8F6D merchant', () => {
  assert.equal(DEFAULT_PAYTO, CLEAN_PAYTO);
  assert.ok(VAULT_NON_PAYTO_DENYLIST.has(DENIED_ADDR.toLowerCase()));
  assert.throws(() => createServer({ payTo: DENIED_ADDR }), /Refusing Vault\/ERC-8004 owner address isolated from merchant payTo settlement/);
  assert.throws(() => createServer({ payTo: DENIED_ADDR.toLowerCase() }), /Refusing Vault\/ERC-8004 owner address isolated from merchant payTo settlement/);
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

test('Cookie-Cutter Clone CLI refuses Vault non-payTo and clones a clean hardened PQ agent scaffold with runnable smoke test', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'inc-clone-test-'));
  const targetDir = path.join(tmpRoot, 'cloned-agent');
  const secretsDir = path.join(tmpRoot, 'pq-secrets');
  try {
    assert.throws(
      () => cloneAgentSuite({ target: targetDir, name: 'bad-clone', payTo: DENIED_ADDR }),
      /Refusing Vault\/ERC-8004 owner address isolated from merchant payTo settlement/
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
    const clonedPkg = JSON.parse(fs.readFileSync(path.join(targetDir, 'package.json'), 'utf8'));
    assert.equal(clonedPkg.scripts.test, 'node --test test/smoke.test.mjs');
    assert.ok(fs.existsSync(path.join(targetDir, 'test', 'smoke.test.mjs')), 'clone must emit test/smoke.test.mjs');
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

    // Execute cloned smoke test offline via local node_modules junction
    const repoModules = path.resolve('node_modules');
    if (fs.existsSync(repoModules)) {
      fs.symlinkSync(repoModules, path.join(targetDir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
      execFileSync(process.execPath, ['--test', 'test/smoke.test.mjs'], {
        cwd: targetDir,
        stdio: 'pipe',
        timeout: 30000
      });
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('H-1: malformed RLP, malformed UserOp BigInt, and empty UserOp.signature return 402 charged:false cleanly', async () => {
  const buyer = privateKeyToAccount(generatePrivateKey());
  const srv = createServer({
    payTo: CLEAN_PAYTO,
    useropEnabled: true,
    freePreview: false,
    verifyFn: async () => {
      throw new Error('verifyFn must not be called for locally invalid payloads');
    },
    settleFn: async () => {
      throw new Error('settleFn must not be called for locally invalid payloads');
    }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const epPath = '/incentiv/aa/derive-smart-account';
    const c402 = await (await fetch(`${base}${epPath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    })).json();
    const eoaReq = c402.accepts.find((a) => a.scheme === 'incentiv-eoa-tx');
    const uopReq = c402.accepts.find((a) => a.scheme === 'incentiv-userop');

    // 1. Malformed EOA RLP
    const badRlp = await verifyPaymentPayloadLocally({
      x402Version: 2,
      accepted: eoaReq,
      payload: { signedTransaction: '0x02deadbeefcafe' }
    }, eoaReq);
    assert.equal(badRlp.ok, false);
    assert.equal(badRlp.reason, 'invalid_payload');

    const rBadRlp = await fetch(`${base}${epPath}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'payment-signature': Buffer.from(JSON.stringify({
          x402Version: 2,
          accepted: eoaReq,
          payload: { signedTransaction: '0x02deadbeefcafe' }
        })).toString('base64')
      },
      body: '{}'
    });
    assert.equal(rBadRlp.status, 402);
    const jBadRlp = await rBadRlp.json();
    assert.equal(jBadRlp.charged, false);
    assert.equal(jBadRlp.reason, 'invalid_payload');

    // 2. Empty UserOp.signature ('0x')
    const emptySigPayload = buildValidUserOpPayment(buyer.address, uopReq, { signature: '0x' });
    const emptySigLocal = await verifyPaymentPayloadLocally(emptySigPayload, uopReq);
    assert.equal(emptySigLocal.ok, false);
    assert.equal(emptySigLocal.reason, 'missing_userop_signature');

    const rEmptySig = await fetch(`${base}${epPath}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'payment-signature': Buffer.from(JSON.stringify(emptySigPayload)).toString('base64')
      },
      body: '{}'
    });
    assert.equal(rEmptySig.status, 402);
    const jEmptySig = await rEmptySig.json();
    assert.equal(jEmptySig.charged, false);
    assert.equal(jEmptySig.reason, 'missing_userop_signature');

    // 3. Malformed UserOp BigInt nonce
    const badBigIntPayload = buildValidUserOpPayment(buyer.address, uopReq, { nonceOverride: 'not-a-bigint' });
    const badBigIntLocal = await verifyPaymentPayloadLocally(badBigIntPayload, uopReq);
    assert.equal(badBigIntLocal.ok, false);
    assert.equal(badBigIntLocal.reason, 'invalid_payload');

    const rBadBigInt = await fetch(`${base}${epPath}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'payment-signature': Buffer.from(JSON.stringify(badBigIntPayload)).toString('base64')
      },
      body: '{}'
    });
    assert.equal(rBadBigInt.status, 402);
    const jBadBigInt = await rBadBigInt.json();
    assert.equal(jBadBigInt.charged, false);
    assert.equal(jBadBigInt.reason, 'invalid_payload');
  } finally {
    srv.close();
  }
});

test('H-1: verifyFn runs BEFORE ep.handler, rejects unfunded/unverified callers with 402 charged:false, and releases replay lock', async () => {
  const buyer = privateKeyToAccount(generatePrivateKey());
  let verifyCalls = 0;
  let allowVerify = false;
  let settleCalls = 0;
  const srv = createServer({
    payTo: CLEAN_PAYTO,
    useropEnabled: true,
    freePreview: false,
    verifyFn: async () => {
      verifyCalls += 1;
      if (!allowVerify) {
        return { ok: false, status: 402, charged: false, detail: { invalidReason: 'insufficient_balance' } };
      }
      return { ok: true };
    },
    settleFn: async (payment, req) => {
      settleCalls += 1;
      return {
        ok: true,
        receipt: {
          success: true,
          transaction: keccak256(payment.payload.signedTransaction),
          network: INCENTIV_CHAIN.network,
          payer: buyer.address,
          amount: req.amount
        }
      };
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
    const { header } = await buildSignedEoaHeader(buyer, c402.accepts[0]);

    // Invalid params `{}` WOULD return 400 if ep.handler ran, proving verifyFn ran first -> 402!
    const rUnverified = await fetch(`${base}${epPath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'payment-signature': header },
      body: '{}'
    });
    assert.equal(rUnverified.status, 402);
    const jUnverified = await rUnverified.json();
    assert.equal(jUnverified.charged, false);
    assert.equal(jUnverified.reason, 'insufficient_balance');
    assert.equal(verifyCalls, 1);
    assert.equal(settleCalls, 0);

    // Replay lock was released so once verifyFn allows, the same proof settles cleanly
    allowVerify = true;
    const rOk = await fetch(`${base}${epPath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'payment-signature': header },
      body: JSON.stringify({ amountWei: '1000000000000000000' })
    });
    assert.equal(rOk.status, 200);
    assert.equal(verifyCalls, 2);
    assert.equal(settleCalls, 1);
  } finally {
    srv.close();
  }
});

test('M-6: concurrent replay returns 409 payment_in_flight, charged:unknown marks settlement_uncertain, and guard bounds memory', async () => {
  const guard = createReplayGuard({ maxEntries: 2, uncertainTtlMs: 40 });
  assert.equal(guard.tryBegin(null).ok, false);
  assert.equal(guard.tryBegin('').ok, false);
  assert.equal(guard.has(null), false);
  assert.equal(guard.get(null), null);

  assert.equal(guard.tryBegin('k1').ok, true);
  assert.equal(guard.tryBegin('k1').status, 'in_flight');
  assert.equal(guard.markUncertain('k1', { detail: 'timeout' }), true);
  assert.equal(guard.tryBegin('k1').status, 'uncertain');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(guard.tryBegin('k1').ok, true);
  guard.release('k1');

  // Bounded claimed map eviction at maxEntries=2
  assert.equal(guard.claim('c1', { id: 1 }), true);
  assert.equal(guard.claim('c2', { id: 2 }), true);
  assert.equal(guard.claim('c3', { id: 3 }), true);
  assert.equal(guard.stats().total_settled_receipts, 2);

  // Concurrent request test over HTTP
  const buyer = privateKeyToAccount(generatePrivateKey());
  let settleCalls = 0;
  let releaseGate;
  const gatePromise = new Promise((resolve) => { releaseGate = resolve; });
  let mode = 'slow_ok';

  const srv = createServer({
    payTo: CLEAN_PAYTO,
    useropEnabled: true,
    freePreview: false,
    verifyFn: async () => ({ ok: true }),
    settleFn: async (payment, req) => {
      settleCalls += 1;
      if (mode === 'slow_ok') {
        await gatePromise;
        return {
          ok: true,
          receipt: {
            success: true,
            transaction: keccak256(payment.payload.signedTransaction),
            network: INCENTIV_CHAIN.network,
            payer: buyer.address,
            amount: req.amount
          }
        };
      }
      return { ok: false, status: 503, charged: 'unknown', detail: { reason: 'rpc_timeout' } };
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
    const { header: hdr1 } = await buildSignedEoaHeader(buyer, c402.accepts[0]);

    const p1 = fetch(`${base}${epPath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'payment-signature': hdr1 },
      body: JSON.stringify({ amountWei: '1000000000000000000' })
    });
    await new Promise((r) => setTimeout(r, 40));

    const rConcurrent = await fetch(`${base}${epPath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'payment-signature': hdr1 },
      body: JSON.stringify({ amountWei: '1000000000000000000' })
    });
    assert.equal(rConcurrent.status, 409);
    const jConcurrent = await rConcurrent.json();
    assert.equal(jConcurrent.error, 'payment_in_flight');
    assert.equal(jConcurrent.charged, false);

    releaseGate();
    const r1 = await p1;
    assert.equal(r1.status, 200);
    assert.equal(settleCalls, 1);

    // Uncertain settlement test with fresh signed tx
    mode = 'uncertain';
    const buyer2 = privateKeyToAccount(generatePrivateKey());
    const { header: hdr2 } = await buildSignedEoaHeader(buyer2, c402.accepts[0]);
    const rUncertain = await fetch(`${base}${epPath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'payment-signature': hdr2 },
      body: JSON.stringify({ amountWei: '1000000000000000000' })
    });
    assert.equal(rUncertain.status, 503);
    assert.equal((await rUncertain.json()).charged, 'unknown');

    const rRetry = await fetch(`${base}${epPath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'payment-signature': hdr2 },
      body: JSON.stringify({ amountWei: '1000000000000000000' })
    });
    assert.equal(rRetry.status, 409);
    const jRetry = await rRetry.json();
    assert.equal(jRetry.error, 'settlement_uncertain');
    assert.equal(jRetry.charged, false);
  } finally {
    srv.close();
  }
});

test('H-1: per-IP sliding-window rate limiter limits payment-bearing requests (preferring cf-connecting-ip) while allowing 100 unpaid and 100 freePreview requests', async () => {
  const srv = createServer({
    payTo: CLEAN_PAYTO,
    useropEnabled: true,
    freePreview: false,
    rateLimitPerMinute: 3,
    settleFn: async () => ({ ok: true, receipt: { success: true, transaction: '0x' + 'bb'.repeat(32) } })
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const epPath = '/incentiv/aa/derive-smart-account';
    // 1. 100 unpaid POSTs from 127.0.0.1 MUST all return 402 (never 429)
    for (let i = 0; i < 100; i += 1) {
      const r = await fetch(`${base}${epPath}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}'
      });
      assert.equal(r.status, 402, `unpaid request #${i} should be 402, got ${r.status}`);
    }

    // 2. Payment-bearing requests from same cf-connecting-ip (even with spoofed rotating x-forwarded-for) hit 429 after 3
    for (let i = 0; i < 3; i += 1) {
      const r = await fetch(`${base}${epPath}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'payment-signature': 'bm90LWpzb24=',
          'cf-connecting-ip': '203.0.113.10',
          'x-forwarded-for': `198.51.100.${i + 1}`
        },
        body: '{}'
      });
      assert.equal(r.status, 402);
    }
    const r429 = await fetch(`${base}${epPath}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'payment-signature': 'bm90LWpzb24=',
        'cf-connecting-ip': '203.0.113.10',
        'x-forwarded-for': '198.51.100.99'
      },
      body: '{}'
    });
    assert.equal(r429.status, 429);
    const j429 = await r429.json();
    assert.equal(j429.error, 'rate_limited');
    assert.equal(j429.charged, false);
  } finally {
    srv.close();
  }

  // 3. 100 freePreview POSTs MUST NOT hit 429 even when rateLimitPerMinute is 3
  const srvFree = createServer({ payTo: CLEAN_PAYTO, freePreview: true, rateLimitPerMinute: 3 });
  await new Promise((r) => srvFree.listen(0, '127.0.0.1', r));
  const freeBase = `http://127.0.0.1:${srvFree.address().port}`;
  try {
    for (let i = 0; i < 100; i += 1) {
      const r = await fetch(`${freeBase}/incentiv/staking/build-wrap-wcent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ amountWei: '1000000000000000000' })
      });
      assert.equal(r.status, 200, `freePreview request #${i} should be 200, got ${r.status}`);
    }
  } finally {
    srvFree.close();
  }
});
