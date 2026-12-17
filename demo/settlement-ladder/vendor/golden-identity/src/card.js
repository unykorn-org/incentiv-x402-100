import { readFileSync } from 'node:fs';
import { validate } from './schema.js';
import { jcs } from './jcs.js';

const schema = JSON.parse(readFileSync(new URL('../schema/agent-card.schema.json', import.meta.url), 'utf8'));
const iso = (sec) => new Date(sec * 1000).toISOString().replace('.000Z', 'Z');

/** Build the registration card for one agent. Pure: same inputs always give the same card. */
export function buildCard(shared, agent, entropy, form = 'A') {
  const keys = agent.keys ?? null; // only used in per-agent key mode
  const ed = keys ? keys.ed25519Hex : shared.signingKeys.ed25519Hex;
  const mlSha = keys ? keys.mldsa87Sha256 : shared.signingKeys.mldsa87Sha256;
  return {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name: agent.name,
    description: agent.description,
    image: agent.image,
    services: [...shared.services, ...(agent.extraServices ?? [])],
    x402Support: true,
    active: false,
    supportedTrust: shared.supportedTrust,
    provider: shared.provider,
    receiptSigning: {
      suite: shared.suite,
      mode: 'dual-sign-required',
      publicKeys: keys?.publicKeysUrl ?? shared.signingKeys.publicKeysUrl,
      digest: 'SHA-512',
      ed25519: { publicKeyHex: ed },
      mldsa87: { standard: 'FIPS 204 ML-DSA-87', publicKeyBytes: shared.signingKeys.mldsa87Bytes, publicKeySha256: mlSha },
      verifier: { kit: shared.verifier.kit, commit: shared.verifier.commit, license: shared.verifier.license, scope: shared.verifier.scope },
    },
    birth: {
      domain: 'g402.birth.v1',
      metadataKey: 'birthRoot',
      form,
      owner: agent.owner,
      declaredBirthTime: agent.declaredBirthTime,
      declaredAt: iso(agent.declaredBirthTime),
      registry: 'eip155:' + shared.base.chainId + ':' + shared.registry.address,
      quantumNative: agent.quantumNative,
      entropy: entropy.classicalOverride
        ? { label: entropy.label, quantum: entropy.quantum, classicalOverride: true }
        : { label: entropy.label, quantum: entropy.quantum },
    },
    updatedAt: iso(agent.declaredBirthTime),
  };
}

export const validateCard = (card) => validate(schema, card);
export const cardBytes = (card) => new TextEncoder().encode(jcs(card));
