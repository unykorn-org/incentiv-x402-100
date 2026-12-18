import test from 'node:test';
import assert from 'node:assert/strict';
import { BY_PATH } from '../src/catalog.mjs';
import { createServer } from '../src/server.mjs';
import { verifyPaymentPayloadLocally } from '../src/lib/x402-gate.mjs';

const VERIFY = BY_PATH.get('/incentiv/x402/verify-userop-offline');
const FORENSICS = BY_PATH.get('/incentiv/chain/userop-forensics');
const clone = (o) => JSON.parse(JSON.stringify(o));
const run = async (input) => (await VERIFY.handler(input, {})).data;

test('the offline payment checker sample is a payment that passes every offline check', async () => {
  const d = await run(clone(VERIFY.exampleInput));
  assert.equal(d.ok, true, JSON.stringify(d));
  assert.equal(d.checked_as_of, VERIFY.exampleInput.asOf);
  assert.equal(d.userOpHash, VERIFY.exampleInput.paymentPayload.payload.userOpHash);
  assert.match(d.signature_check, /format only/);
});

test('the sample still fails when any money field, the hash or the signature is changed', async () => {
  const P = VERIFY.exampleInput, other = '0x' + '11'.repeat(20);
  const cases = {
    amount_mismatch: (i) => { i.paymentPayload.accepted.amount = i.paymentRequirements.amount = '1999'; },
    payto_mismatch: (i) => { i.paymentPayload.accepted.payTo = i.paymentRequirements.payTo = other; },
    asset_mismatch: (i) => { i.paymentPayload.accepted.asset = i.paymentRequirements.asset = other; },
    userop_hash_mismatch: (i) => { i.paymentPayload.payload.userOperation.callGasLimit = '0x1'; },
    userop_nonce_mismatch: (i) => { i.paymentPayload.payload.validUntil += 1; },
    missing_userop_signature: (i) => { delete i.paymentPayload.payload.userOperation.signature; }
  };
  for (const [reason, change] of Object.entries(cases)) { const i = clone(P); change(i); const d = await run(i); assert.equal(d.ok, false, reason); assert.equal(d.reason, reason); }
});

test('without asOf the checker uses the current time, so an old payment is expired', async () => {
  const i = clone(VERIFY.exampleInput); delete i.asOf; const before = Math.floor(Date.now() / 1000), d = await run(i);
  assert.equal(d.ok, false); assert.equal(d.reason, 'payment_expired'); assert.ok(d.checked_as_of >= before);
});

test('asOf past the deadline is expired, and a malformed asOf is refused', async () => {
  const i = clone(VERIFY.exampleInput); i.asOf = i.paymentPayload.payload.validUntil; assert.equal((await run(i)).reason, 'payment_expired');
  for (const bad of ['abc', -1, 0, 1.5, 1e12, true, [1765000000], {}]) await assert.rejects(() => VERIFY.handler({ ...clone(VERIFY.exampleInput), asOf: bad }, {}), (e) => e.name === 'ValidationError' || e.code === 'invalid_params' || /asOf/.test(e.message), JSON.stringify(bad));
});

test('asOf never reaches the payment gate: an expired payment cannot buy anything with it', async () => {
  const P = VERIFY.exampleInput, acc = P.paymentPayload.accepted; let settled = 0;
  const srv = createServer({ payTo: acc.payTo, useropEnabled: true, freePreview: false, settleFn: async () => { settled++; return { ok: false, charged: false, status: 402 }; } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const target = [...BY_PATH.values()].find((e) => e.priceAtomic === acc.amount && Object.keys(e.exampleInput).length === 0) || [...BY_PATH.values()].find((e) => e.priceAtomic === acc.amount);
    const header = Buffer.from(JSON.stringify({ ...P.paymentPayload, asOf: P.asOf, payload: { ...P.paymentPayload.payload, asOf: P.asOf } })).toString('base64');
    const r = await fetch(`http://127.0.0.1:${srv.address().port}${target.path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'payment-signature': header }, body: JSON.stringify({ ...target.exampleInput, asOf: P.asOf }) });
    const b = await r.json(); assert.equal(r.status, 402); assert.equal(b.reason, 'payment_expired', JSON.stringify(b).slice(0, 300)); assert.equal(settled, 0);
    assert.equal((await verifyPaymentPayloadLocally(P.paymentPayload, acc)).reason, 'payment_expired');
  } finally { srv.close(); }
});

test('the sample signature is a plain placeholder, not a real one', () => { assert.match(VERIFY.exampleInput.paymentPayload.payload.userOperation.signature, /^0x(00)+$/); });

test('the smart-account lookup sample names a real operation, not the zero hash', () => {
  assert.match(FORENSICS.exampleInput.userOpHash, /^0x[0-9a-f]{64}$/); assert.notEqual(BigInt(FORENSICS.exampleInput.userOpHash), 0n);
});

test('402 quotes stay small enough for ordinary HTTP clients', async () => {
  const srv = createServer({ payTo: VERIFY.exampleInput.paymentPayload.accepted.payTo, useropEnabled: true, freePreview: false });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try { const r = await fetch(`http://127.0.0.1:${srv.address().port}${VERIFY.path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); assert.equal(r.status, 402); const n = [...r.headers].reduce((t, [k, v]) => t + k.length + v.length, 0); assert.ok(n < 8192, `headers are ${n} bytes`); } finally { srv.close(); }
});
