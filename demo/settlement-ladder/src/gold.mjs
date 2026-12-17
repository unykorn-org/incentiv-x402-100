// The gold ball (top rung): the golden post-quantum ERC-8004 identity, using the dry-run clone payload
// (data/golden/gold-ball.payload.json, schema genesis402.gold-ball.v1, from /workspace/golden-dryrun). PREVIEW ONLY:
// minted:false, nothing on any live chain, entropy labelled public-beacon-not-quantum. This module only VERIFIES.
// Checks: template offline verifier over the register() calldata incl. BOTH halves of the native A+attest birth
// attestation; every Merkle leaf proof vs birthRoot; pinned keys vs card; the dual-signed x402 receipt with the public
// 402-truth kit (request_id = keccak256(card)); entropy label; settlement payee not on VAULT_NON_PAYTO_DENYLIST; no-mint status.
import { readFileSync, readdirSync } from 'node:fs';
import { verifyCalldata } from '../vendor/golden-identity/src/verify.js';
import { verifyProof } from '../vendor/golden-identity/src/merkle.js';
import { fromHex, toHex } from '../vendor/golden-identity/src/bytes.js';
import { sha256 } from '../vendor/golden-identity/src/hash.js';
import { verifyReceipt } from '../vendor/pq-verify/src/index.mjs';
import { DENIED } from './denylist.mjs';

const G = new URL('../data/golden/', import.meta.url);
const J = (f) => JSON.parse(readFileSync(new URL(f, G), 'utf8'));

export async function runGold(emit) {
  const T0 = Date.now();
  const P = J('gold-ball.payload.json');
  const att = J('gold-dryrun-002.birth-attestation.json');
  const calldata = readFileSync(new URL('gold-dryrun-002.register.calldata.txt', G), 'utf8').trim();
  const card = P.identity.card;
  const checks = [];
  const add = (name, ok, detail = '') => { const c = { name, ok: !!ok, detail }; checks.push(c); emit('gold-check', c); };
  emit('gold-start', { label: 'PREVIEW · DRY-RUN CLONE · minted: false · not live', name: P.identity.name, owner: P.identity.owner, registry: P.identity.agentRegistry,
    form: P.identity.birthForm, suite: P.keys.suite, entropy: P.entropy, birthRoot: P.merkle.birthRoot, display: P.display, status: P.status,
    source: P.template.repo + ' @ ' + P.template.commit.slice(0, 8) + ' (PR #2) · payload ' + P.schema + ' ' + P.generatedAt });
  add('status: dry run, not minted, not live (labels kept)', P.status.dryRun === true && P.status.minted === false && P.status.live === false && P.goldenInstanceDryRun.mintedOnChain === false, P.status.note);
  const keys = P.verifier.pinnedKeys;
  const v = verifyCalldata(calldata, { attestation: att, keys });
  for (const c of v.checks) add('template verifier: ' + c.name, c.ok, c.detail);
  const root = fromHex(P.merkle.birthRoot);
  const okLeaves = P.merkle.leaves.filter((l) => verifyProof(l.proof.map(fromHex), root, fromHex(l.leaf))).length;
  add('Merkle anchor: all ' + P.merkle.leafCount + ' leaf proofs verify against birthRoot (recomputed here)', okLeaves === P.merkle.leaves.length && okLeaves === P.merkle.leafCount,
    okLeaves + '/' + P.merkle.leafCount + ' · root ' + P.merkle.birthRoot.slice(0, 18) + '… · leaves: ' + P.merkle.leaves.map((l) => l.name).join(', '));
  add('pinned keys match the card (Ed25519 key, SHA-256 of ML-DSA-87 key)', keys.ed25519_hex === card.receiptSigning.ed25519.publicKeyHex && toHex(sha256(fromHex(keys.mldsa87_hex))) === card.receiptSigning.mldsa87.publicKeySha256,
    'Ed25519 …' + keys.ed25519_hex.slice(-8) + ' · ML-DSA-87 sha256 …' + card.receiptSigning.mldsa87.publicKeySha256.slice(-8) + ' · fresh keys, not published (dry run)');
  const facts = JSON.parse(P.verifier.receipt_pq).payload;
  const rv = await verifyReceipt(P.verifier.receipt_pq, { facilitatorKeys: keys, allowUnchecked: ['settlement'],
    expect: { payer: facts.payer, payee: facts.payee, asset: facts.asset, amount: P.verifier.expect.amount, network: P.verifier.expect.network, requestId: P.identity.cardKeccak256 } });
  add('402-truth kit @703f983e: dual-signed receipt (ML-DSA-87 + Ed25519) bound to this card PASS', rv.ok, rv.ok ? 'request_id = keccak256(card) ' + P.identity.cardKeccak256.slice(0, 14) + '… · settlement unchecked (no money moved)' : rv.reason);
  const tampered = P.verifier.receipt_pq.replace(/"amount":"0"/, '"amount":"1"');
  const tv = await verifyReceipt(tampered, { facilitatorKeys: keys, allowUnchecked: ['settlement'], expect: { payer: facts.payer, payee: facts.payee, asset: facts.asset, amount: '1', network: P.verifier.expect.network, requestId: P.identity.cardKeccak256 } });
  add('tampered receipt is refused', !tv.ok, tv.reason || '');
  add('entropy leaf: honest label, swappable module', P.entropy.label === 'public-beacon-not-quantum' && P.entropy.quantum === false && card.birth.entropy.label === 'public-beacon-not-quantum',
    'module ' + P.entropy.module + ' · swappable: ' + P.entropy.swappableModules.map((m) => (typeof m === 'string' ? m : m.variant || m.id || m.name || JSON.stringify(m))).join(', ') + ' · public beacon, NOT quantum');
  add('settlement payee not on VAULT_NON_PAYTO_DENYLIST (Vault isolated from merchant payTo)', !DENIED.has(String(facts.payee || '').toLowerCase()), 'payee ' + String(facts.payee || '').slice(0, 6) + '…' + String(facts.payee || '').slice(-4));
  add('registration only on a local anvil fork + Base Sepolia eth_call simulation; nothing broadcast', /local anvil fork/.test(P.registration.kind) && P.registration.baseSepoliaSimulation.callOk === true,
    P.registration.kind + ' · Base Sepolia simulation gas ' + P.registration.baseSepoliaSimulation.gas + ' (not sent)');
  const ok = checks.every((c) => c.ok);
  const out = { verdict: ok ? 'PASS' : 'FAIL', checks: checks.length, passed: checks.filter((c) => c.ok).length, birthRoot: P.merkle.birthRoot, ms: Date.now() - T0, minted: false, mode: 'preview-dry-run', entropy_label: P.entropy.label };
  emit('gold', out);
  return out;
}
