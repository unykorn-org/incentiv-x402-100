import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import { INCENTIV_CHAIN } from '../registry/mainnet.mjs';

function canonicalJson(obj) {
  if (Array.isArray(obj)) return '[' + obj.map(canonicalJson).join(',') + ']';
  if (obj && typeof obj === 'object') {
    return '{' + Object.keys(obj).sort().map((k) => JSON.stringify(k) + ':' + canonicalJson(obj[k])).join(',') + '}';
  }
  return JSON.stringify(obj);
}

/**
 * Ed25519 receipt signer for settled x402 calls (`genesis402-incentiv-receipt-v1`).
 * Keys stay inside the closure; only public key material is exposed.
 */
export function createReceiptSigner(privateKeyPem = process.env.RECEIPT_ED25519_PRIVATE_KEY_PEM) {
  let privateKey;
  let publicKey;
  if (privateKeyPem && String(privateKeyPem).includes('BEGIN PRIVATE KEY')) {
    privateKey = createPrivateKey(String(privateKeyPem));
    publicKey = createPublicKey(privateKey);
  } else {
    const pair = generateKeyPairSync('ed25519');
    privateKey = pair.privateKey;
    publicKey = pair.publicKey;
  }

  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const publicKeyJwk = publicKey.export({ format: 'jwk' });
  const keyId = 'ed25519-' + createHash('sha256').update(publicKeyPem).digest('hex').slice(0, 16);

  return {
    keyId,
    publicKeyInfo() {
      return {
        key_id: keyId,
        algorithm: 'Ed25519',
        format: 'genesis402-incentiv-receipt-v1',
        public_key_pem: publicKeyPem,
        public_key_jwk: publicKeyJwk
      };
    },
    issueReceipt({ txHash, network = INCENTIV_CHAIN.network, scheme, payer, payTo, amountAtomic, endpoint, evidenceHash, buyerAgentId = null }) {
      const receipt = {
        format: 'genesis402-incentiv-receipt-v1',
        receipt_id: 'rcpt_' + randomUUID().replace(/-/g, ''),
        key_id: keyId,
        issued_at: new Date().toISOString(),
        network,
        scheme,
        tx_hash: txHash,
        payer,
        pay_to: payTo,
        amount_atomic: String(amountAtomic),
        endpoint,
        evidence_hash: evidenceHash,
        ...(buyerAgentId ? { buyer_agent_id: String(buyerAgentId) } : {})
      };
      const bytes = Buffer.from(canonicalJson(receipt), 'utf8');
      const signature = sign(null, bytes, privateKey).toString('base64');
      return { receipt, signature, key_id: keyId };
    },
    verifyReceipt(receipt, signatureB64) {
      if (!receipt || typeof receipt !== 'object' || typeof signatureB64 !== 'string') {
        return { valid: false, reason: 'invalid_input', key_id: keyId };
      }
      try {
        const bytes = Buffer.from(canonicalJson(receipt), 'utf8');
        const sig = Buffer.from(signatureB64, 'base64');
        const ok = verify(null, bytes, publicKey, sig);
        return { valid: ok, key_id: keyId, receipt_id: receipt.receipt_id || null };
      } catch {
        return { valid: false, reason: 'verification_error', key_id: keyId };
      }
    }
  };
}

/**
 * In-memory replay protection for settled payment proofs / transaction hashes.
 */
export function createReplayGuard() {
  const claimed = new Map();
  return {
    has(key) {
      return claimed.has(String(key).toLowerCase());
    },
    get(key) {
      return claimed.get(String(key).toLowerCase()) || null;
    },
    claim(key, meta = {}) {
      const k = String(key).toLowerCase();
      if (claimed.has(k)) return false;
      claimed.set(k, { ...meta, claimed_at: new Date().toISOString() });
      return true;
    },
    stats() {
      return { total_settled_receipts: claimed.size };
    }
  };
}
