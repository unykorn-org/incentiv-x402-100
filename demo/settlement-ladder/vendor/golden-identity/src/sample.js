// FIXTURE ONLY. A complete, deterministic sample birth used by tests, 'npm run verify' and the gas estimate.
// Nothing here is real: the verifier commit, the entropy record and the owner are made up so the shape and size match a real card.
import { readFileSync } from 'node:fs';
import { sha256 } from './hash.js';
import { toHex, utf8 } from './bytes.js';

export const sampleShared = () => ({ ...JSON.parse(readFileSync(new URL('../config/shared.json', import.meta.url), 'utf8')), verifier: { kit: 'https://github.com/FTHTrading/402-truth/tree/main/pq', commit: '0123456789abcdef0123456789abcdef01234567', license: 'MIT', scope: 'verify-only' } });
export const sampleAgent = (n = 1) => ({
  slug: 'sample-agent-' + n, name: 'Sample Agent ' + n,
  description: 'Fixture agent used by tests and the gas estimate. Pay-per-call APIs for AI agents over x402. Every paid call returns a receipt dual-signed with Ed25519 and ML-DSA-87 over a SHA-512 digest. Both public keys are published at the key URL and anyone can verify receipts with the open-source verify-only kit. UnyKorn LLC (Wyoming).',
  image: 'https://twin.unykorn.org/agents/95721/avatar.jpg',
  owner: '0x' + (n.toString(16).padStart(40, '1')), declaredBirthTime: 1797000000 + n, quantumNative: true,
});
export function sampleEntropy(quantum = true) {
  const raw = toHex(sha256(utf8('fixture-batch')));
  const record = { v: 1, label: quantum ? 'quantum-hardware' : 'public-beacon-not-quantum',
    sources: [{ id: quantum ? 'ibm' : 'nist-beacon', kind: quantum ? 'quantum-hardware' : 'public-beacon', provider: quantum ? 'fixture-ibm' : 'nist-beacon' }],
    ...(quantum ? { batch: { bits: 1000000, rawSha256: raw }, validator: { name: 'fixture', commit: 'fixture-commit', exitCode: 0, passed: true } } : {}),
    beacon: { provider: 'fixture-beacon', chainIndex: 2, pulseIndex: 1, timeStamp: '2026-12-14T13:40:00.000Z', outputValue: raw + raw }, seedSha256: raw };
  return { record, label: record.label, quantum };
}
