// Entropy orchestration: pick a provider, draw, validate, build the entropy record that leaf 10 commits to.
import { sha256 } from '../hash.js';
import { concat, fromHex, toHex, utf8 } from '../bytes.js';
import { jcs } from '../jcs.js';
import { assertProvider } from './provider.js';
import { createIbmProvider } from './ibm.js';
import { createNistBeaconProvider } from './nist-beacon.js';
import { ClassicalEntropyRefused, EntropyUnavailableError } from './errors.js';

export const DEFAULT_BITS = 1_000_000;
export const SEED_DOMAIN = 'g402.birth.v1:entropy';
export { ClassicalEntropyRefused, EntropyUnavailableError };

export function defaultProviders(opts = {}) {
  return { ibm: createIbmProvider(opts.ibm), 'nist-beacon': createNistBeaconProvider(opts.beacon) };
}

/**
 * Draw the entropy for one agent and return { record, label, quantum, classicalOverride, seed }.
 * quantumNative agents REFUSE a quantum=false source unless allowClassical is true; then the label says so.
 */
export async function drawAgentEntropy({ agent, suite, providers = defaultProviders(), providerId, allowClassical = false, bits = DEFAULT_BITS, now = () => new Date() }) {
  const id = providerId ?? (agent.quantumNative ? 'ibm' : 'nist-beacon');
  const primary = assertProvider(providers[id] ?? (() => { throw new Error('unknown entropy provider ' + id); })());
  if (agent.quantumNative && !primary.quantum && !allowClassical) {
    throw new ClassicalEntropyRefused('agent "' + agent.slug + '" is quantumNative and provider "' + id + '" is not quantum (quantum=false). Refusing. Pass --allow-classical-entropy to proceed; the card and leaf will then say public-beacon-not-quantum.');
  }
  const beaconProvider = assertProvider(providers['nist-beacon']);
  const owner = fromHex(agent.owner);
  const sources = []; let batch = null; let validator = null; let label; let quantum;
  let batchSha = null;
  if (primary.quantum) {
    const draw = await primary.draw({ bits });
    if (typeof primary.validate !== 'function') throw new EntropyUnavailableError(id, 'quantum provider has no validation step');
    validator = await primary.validate(draw);
    if (!validator.passed) throw new EntropyUnavailableError('validator', 'validator did not pass (exit ' + validator.exitCode + '); refusing to bind this draw');
    batchSha = sha256(draw.bytes);
    sources.push({ id, kind: 'quantum-hardware', ...draw.provenance });
    batch = { bits: draw.bytes.length * 8, rawSha256: toHex(batchSha) };
    label = 'quantum-hardware'; quantum = true;
  } else {
    label = 'public-beacon-not-quantum'; quantum = false;
  }
  // The beacon pulse is taken AFTER the batch hash is fixed (commit first, then the pulse).
  const pulse = await beaconProvider.draw({ bits: 512 });
  sources.push({ id: 'nist-beacon', kind: 'public-beacon', ...pulse.provenance });
  const seed = sha256(concat(utf8(SEED_DOMAIN), batchSha ?? new Uint8Array(0), pulse.bytes, owner, utf8(suite)));
  const record = {
    v: 1, label, sources, batch, validator,
    beacon: { provider: 'NIST Randomness Beacon 2.0', chainIndex: pulse.provenance.chainIndex, pulseIndex: pulse.provenance.pulseIndex, timeStamp: pulse.provenance.timeStamp, outputValue: pulse.evidence.outputValue },
    seedSha256: toHex(seed),
    seedDerivation: 'sha256(' + SEED_DOMAIN + ' || batchSha256 || beaconOutput || owner20 || suite)',
    owner: agent.owner, suite,
  };
  // batch / validator are null for a beacon-only record; drop them so no null is committed
  if (!batch) { delete record.batch; delete record.validator; }
  const classicalOverride = agent.quantumNative && !primary.quantum && allowClassical;
  return { record, label, quantum, classicalOverride, seed };
}
export const recordSha256 = (record) => sha256(utf8(jcs(record)));
