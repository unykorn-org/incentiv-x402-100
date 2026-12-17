/**
 * Entropy provider interface.
 *
 * @typedef {Object} Draw
 * @property {Uint8Array} bytes        raw bytes drawn
 * @property {Object} provenance       who produced it: { provider, backend, jobIds?, collectedAt, ... }
 * @property {Object} evidence         anything a third party needs to re-check it (job ids, pulse, hashes)
 *
 * @typedef {Object} Provider
 * @property {string} id               'ibm' | 'nist-beacon' | your own
 * @property {boolean} quantum         true ONLY for a real quantum hardware source
 * @property {(opts: { bits: number }) => Promise<Draw>} draw
 * @property {(draw: Draw) => Promise<Object>} [validate]   statistical validation step (required for quantum providers)
 */
export const assertProvider = (p) => {
  if (!p || typeof p.id !== 'string' || typeof p.quantum !== 'boolean' || typeof p.draw !== 'function') throw new Error('invalid entropy provider');
  return p;
};
