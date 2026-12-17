// Public entry point of the verify-only Genesis402 post-quantum receipt checker.
import attestation, { jcs, keyFingerprint, resourceDigest, verifyAttestation } from './attestation.mjs';
import { createVerifier } from './verify-core.mjs';

export { createVerifier, jcs, keyFingerprint, resourceDigest, verifyAttestation };
export { parseExpect, parseKeys, missingExpect, verdictLines, verdictView } from './offline.mjs';
/** The verification module that createVerifier takes (no signing functions exist in it). */
export const dna = attestation;
/** verifyReceipt(attestation, policy) and verifyPaidText(bodyText, policy), bound to this package's verifier. */
export const { verifyReceipt, verifyPaidText } = createVerifier(dna);
