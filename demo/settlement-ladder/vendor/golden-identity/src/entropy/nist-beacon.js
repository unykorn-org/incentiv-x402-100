// NIST Randomness Beacon 2.0 backend. Public randomness, NOT quantum: tagged quantum=false.
import { fromHex, toHex } from '../bytes.js';
import { EntropyUnavailableError } from './errors.js';

export const BEACON_URL = 'https://beacon.nist.gov/beacon/2.0/pulse/last';

export function createNistBeaconProvider({ fetchImpl = globalThis.fetch, url = BEACON_URL } = {}) {
  return {
    id: 'nist-beacon',
    quantum: false,
    async draw() {
      let res;
      try { res = await fetchImpl(url, { headers: { accept: 'application/json' } }); }
      catch (e) { throw new EntropyUnavailableError('nist-beacon', 'beacon unreachable: ' + e.message); }
      if (!res.ok) throw new EntropyUnavailableError('nist-beacon', 'beacon answered HTTP ' + res.status);
      const { pulse } = await res.json();
      if (!pulse || typeof pulse.outputValue !== 'string' || pulse.outputValue.length !== 128) throw new EntropyUnavailableError('nist-beacon', 'unexpected beacon pulse shape');
      if (pulse.statusCode !== 0) throw new EntropyUnavailableError('nist-beacon', 'beacon pulse status ' + pulse.statusCode);
      const bytes = fromHex(pulse.outputValue);
      return {
        bytes,
        provenance: { provider: 'nist-beacon', quantum: false, chainIndex: pulse.chainIndex, pulseIndex: pulse.pulseIndex, timeStamp: pulse.timeStamp, collectedAt: new Date().toISOString() },
        evidence: { outputValue: pulse.outputValue, signatureValue: pulse.signatureValue ?? null, certificateId: pulse.certificateId ?? null, uri: pulse.uri ?? null, note: 'pulse signature is recorded, not verified here' },
      };
    },
  };
}
export { toHex };
