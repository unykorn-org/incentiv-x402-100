// Dual signature: Ed25519 + ML-DSA-87 over the same 64-byte SHA-512 message, suite sha512-mldsa87-ed25519.
// Same primitives, ML-DSA context ("UNYKORN-V2") and key-fingerprint formula as the verify-only 402-truth kit
// (vendor/pq-verify). Signing is only used for an optional birth attestation; seeds are read from files outside the repo.
import { ed25519 } from '@noble/curves/ed25519.js';
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { sha512 } from './hash.js';
import { concat, eq, fromHex, toHex, utf8 } from './bytes.js';
import { jcs } from './jcs.js';
import { keyFingerprint } from '../vendor/pq-verify/src/index.mjs';

export const SUITE = 'sha512-mldsa87-ed25519';
const MLDSA_CONTEXT = utf8('UNYKORN-V2');
const DOM_ATTEST = utf8('g402.birth.v1/ATTEST\0');

/** The 64-byte message both algorithms sign. */
export const attestMessage = (rootA, cardHash) => sha512(concat(DOM_ATTEST, rootA, cardHash));

export function keypairFromSeeds(edSeed32, mlSeed32) {
  if (edSeed32.length !== 32 || mlSeed32.length !== 32) throw new Error('seeds must be 32 bytes');
  const edPk = ed25519.getPublicKey(edSeed32);
  const ml = ml_dsa87.keygen(mlSeed32);
  return { edSeed: edSeed32, edPk, mlSk: ml.secretKey, mlPk: ml.publicKey };
}

export function signAttestation(kp, rootA, cardHash) {
  const msg = attestMessage(rootA, cardHash);
  const mlSig = ml_dsa87.sign(msg, kp.mlSk, { context: MLDSA_CONTEXT });
  const edSig = ed25519.sign(msg, kp.edSeed);
  return {
    v: 1,
    type: 'birth-attestation',
    suite: SUITE,
    rootA: toHex(rootA),
    cardHash: toHex(cardHash),
    signer: toHex(keyFingerprint(kp.edPk, kp.mlPk)),
    signatures: [{ alg: 'ml-dsa-87', sig: toHex(mlSig) }, { alg: 'ed25519', sig: toHex(edSig) }],
  };
}

/** Verify BOTH halves against pinned public keys. Returns { ok, ed25519, mldsa87, reason }. */
export function verifyAttestation(att, { ed25519Hex, mldsa87Hex }) {
  const out = { ok: false, ed25519: false, mldsa87: false, reason: null };
  try {
    if (att.suite !== SUITE || att.type !== 'birth-attestation') { out.reason = 'wrong suite or type'; return out; }
    const edPk = fromHex(ed25519Hex); const mlPk = fromHex(mldsa87Hex);
    if (edPk.length !== 32 || mlPk.length !== 2592) { out.reason = 'bad public key length'; return out; }
    if (att.signer !== toHex(keyFingerprint(edPk, mlPk))) { out.reason = 'signer fingerprint does not match the pinned keys'; return out; }
    if (att.signatures.length !== 2 || att.signatures[0].alg !== 'ml-dsa-87' || att.signatures[1].alg !== 'ed25519') { out.reason = 'signatures must be [ml-dsa-87, ed25519]'; return out; }
    const msg = attestMessage(fromHex(att.rootA), fromHex(att.cardHash));
    out.mldsa87 = ml_dsa87.verify(fromHex(att.signatures[0].sig), msg, mlPk, { context: MLDSA_CONTEXT });
    out.ed25519 = ed25519.verify(fromHex(att.signatures[1].sig), msg, edPk, { zip215: false });
    out.ok = out.mldsa87 && out.ed25519;
    if (!out.ok) out.reason = 'a signature half failed';
  } catch (e) { out.reason = 'malformed attestation: ' + e.message; }
  return out;
}
export { jcs, eq };
