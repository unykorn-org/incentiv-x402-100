import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGold } from '../demo/settlement-ladder/src/gold.mjs';
import { DENIED } from '../demo/settlement-ladder/src/denylist.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DENIED_ADDR = '0xfcc1d28ad797d65cddb2a7219c5be6b062653cb3';
const CLEAN_TWIN_PAYTO = '0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9';

test('systemd service template never uses Vault/ERC-8004 non-payTo address', () => {
  const unit = readFileSync(path.join(ROOT, 'deploy/systemd/incentiv-x402-100.service'), 'utf8');
  assert.ok(!unit.toLowerCase().includes(DENIED_ADDR), 'systemd template must not assign Vault non-payTo address');
  assert.ok(unit.includes(`INCENTIV_PAYTO=${CLEAN_TWIN_PAYTO}`));
});

test('settlement-ladder data/ladder.json has zero blocked rungs and uses rotated payTo on twin.unykorn.org', () => {
  const ladder = JSON.parse(readFileSync(path.join(ROOT, 'demo/settlement-ladder/data/ladder.json'), 'utf8'));
  assert.deepEqual(ladder.blocked, []);
  assert.ok(DENIED.has(DENIED_ADDR));
  for (const r of ladder.rungs) {
    assert.equal(Boolean(r.blocked), false, `rung ${r.rung} must not be blocked`);
    if (!r.gold) {
      assert.ok(!DENIED.has(String(r.payTo || '').toLowerCase()), `rung ${r.rung} payTo must not be deny-listed`);
    }
    if (r.host === 'twin.unykorn.org') {
      assert.equal(r.payTo, CLEAN_TWIN_PAYTO);
    }
  }
});

test('settlement-ladder Gold Ball dry-run verifies ML-DSA-87 + Ed25519 PQ receipt, Merkle proofs, and tamper rejection offline', async () => {
  const events = [];
  const result = await runGold((ev, data) => events.push({ ev, data }));
  assert.equal(result.verdict, 'PASS');
  assert.equal(result.passed, result.checks);
  assert.equal(result.minted, false);
  assert.ok(result.checks >= 12);
});
