import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../src/server.mjs';
import { buildRegistrationCard } from '../src/lib/erc8004.mjs';
import { createPqReceiptEngine, createPqReceiptStore, generatePqSeedAndKeys } from '../src/lib/pq-receipts.mjs';

const ORIGIN = 'https://incentiv.genesis402.com';
const CFG = { payTo: '0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9', publicOrigin: ORIGIN };
const FP = 'a'.repeat(128);
const okPq = (over = {}) => ({
  keysRoute: () => ({
    status: 200,
    body: { type: 'x', suite: 'sha512-mldsa87-ed25519', ed25519_hex: 'aa', mldsa87_hex: 'bb', key_fingerprint: FP, ...over }
  })
});

const EXISTING_KEYS = [
  'type', 'name', 'description', 'x402Support', 'active', 'services', 'incentiv', 'registrations', 'supportedTrust'
];

test('registration card: pqReceiptKeys block present, correct shape, appended last', () => {
  const card = buildRegistrationCard(ORIGIN, CFG, {}, okPq());
  assert.deepEqual(card.pqReceiptKeys, {
    suite: 'sha512-mldsa87-ed25519',
    keysUrl: `${ORIGIN}/receipts/pq-keys`,
    keyFingerprint: FP
  });
  const keys = Object.keys(card);
  assert.equal(keys[keys.length - 1], 'pqReceiptKeys');
});

test('registration card: block omitted for every malformed/failed case', () => {
  const cases = {
    'no engine': undefined,
    'status 404': { keysRoute: () => ({ status: 404, body: { error: 'pq_receipts_off' } }) },
    'status 500': { keysRoute: () => ({ status: 500, body: {} }) },
    'suite missing': okPq({ suite: undefined }),
    'suite empty': okPq({ suite: '' }),
    'fingerprint missing': okPq({ key_fingerprint: undefined }),
    'fingerprint too short': okPq({ key_fingerprint: 'a'.repeat(127) }),
    'fingerprint too long': okPq({ key_fingerprint: 'a'.repeat(129) }),
    'fingerprint not hex': okPq({ key_fingerprint: 'z'.repeat(128) }),
    'fingerprint not string': okPq({ key_fingerprint: 12345 }),
    'body null': { keysRoute: () => ({ status: 200, body: null }) },
    'result null': { keysRoute: () => null },
    'throws': { keysRoute: () => { throw new Error('boom'); } },
    'no keysRoute fn': {}
  };
  for (const [name, pq] of Object.entries(cases)) {
    const card = buildRegistrationCard(ORIGIN, CFG, {}, pq);
    assert.equal('pqReceiptKeys' in card, false, `block must be absent: ${name}`);
  }
});

test('registration card: every pre-existing key and value is unchanged by the block', () => {
  const without = buildRegistrationCard(ORIGIN, CFG, {});
  const withPq = buildRegistrationCard(ORIGIN, CFG, {}, okPq());
  assert.deepEqual(Object.keys(without), EXISTING_KEYS);
  const { pqReceiptKeys, ...rest } = withPq;
  assert.ok(pqReceiptKeys);
  assert.deepEqual(rest, without);
  assert.equal(without.name, 'Genesis402 x Incentiv (100-Endpoint x402 Suite)');
  assert.equal(without.services.find((s) => s.name === 'receipts').endpoint, `${ORIGIN}/receipts/keys`);
});

test('served card: fingerprint equals /receipts/pq-keys key_fingerprint; absent when PQ off', async () => {
  const gen = generatePqSeedAndKeys();
  const engine = createPqReceiptEngine({
    enabled: true,
    seedHex: gen.seed_hex,
    env: { RECEIPT_PQ: 'on', RECEIPT_PQ_ALLOW_DEV_KEY: 'on' },
    store: createPqReceiptStore(null)
  });
  const on = createServer({ ...CFG, pqReceipts: engine, freePreview: false });
  const off = createServer({ ...CFG, pqOptions: { env: {} } });
  await Promise.all([on, off].map((s) => new Promise((r) => s.listen(0, '127.0.0.1', r))));
  try {
    const b = `http://127.0.0.1:${on.address().port}`;
    const keys = await (await fetch(`${b}/receipts/pq-keys`)).json();
    const card = await (await fetch(`${b}/.well-known/agent-registration.json`)).json();
    assert.match(keys.key_fingerprint, /^[0-9a-f]{128}$/);
    assert.equal(card.pqReceiptKeys.keyFingerprint, keys.key_fingerprint);
    assert.equal(card.pqReceiptKeys.suite, keys.suite);
    assert.equal(card.pqReceiptKeys.keysUrl, `${ORIGIN}/receipts/pq-keys`);

    const b2 = `http://127.0.0.1:${off.address().port}`;
    const card2 = await (await fetch(`${b2}/.well-known/agent-registration.json`)).json();
    assert.equal('pqReceiptKeys' in card2, false);
    assert.equal(card2.name, 'Genesis402 x Incentiv (100-Endpoint x402 Suite)');
  } finally {
    on.close();
    off.close();
  }
});
