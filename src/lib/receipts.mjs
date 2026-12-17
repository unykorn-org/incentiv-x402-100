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
 * In-memory replay protection for settled, in-flight, and uncertain payment proofs.
 */
export function createReplayGuard({ maxEntries = 50_000, uncertainTtlMs = 3_600_000 } = {}) {
  const claimed = new Map();
  const inFlight = new Map();
  const uncertain = new Map();
  const limit = Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : 50_000;
  const ttlMs = Number.isFinite(uncertainTtlMs) && uncertainTtlMs > 0 ? uncertainTtlMs : 3_600_000;

  function normKey(key) {
    if (key === null || key === undefined) return null;
    const s = String(key).trim().toLowerCase();
    return s || null;
  }

  function pruneUncertain(now = Date.now()) {
    for (const [k, v] of uncertain) {
      if (v.expires_at_ms <= now) uncertain.delete(k);
    }
  }

  function boundMap(map) {
    while (map.size >= limit) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  return {
    has(key) {
      const k = normKey(key);
      if (!k) return false;
      return claimed.has(k);
    },
    get(key) {
      const k = normKey(key);
      if (!k) return null;
      return claimed.get(k) || null;
    },
    tryBegin(key) {
      const k = normKey(key);
      if (!k) return { ok: false, status: 'invalid_key' };
      pruneUncertain();
      if (claimed.has(k)) return { ok: false, status: 'settled', prior: claimed.get(k) };
      if (uncertain.has(k)) return { ok: false, status: 'uncertain', prior: uncertain.get(k) };
      if (inFlight.has(k)) return { ok: false, status: 'in_flight' };
      inFlight.set(k, { started_at: new Date().toISOString() });
      return { ok: true };
    },
    release(key) {
      const k = normKey(key);
      if (!k) return false;
      return inFlight.delete(k);
    },
    markUncertain(key, meta = {}) {
      const k = normKey(key);
      if (!k) return false;
      inFlight.delete(k);
      const now = Date.now();
      pruneUncertain(now);
      boundMap(uncertain);
      uncertain.set(k, {
        ...meta,
        marked_at: new Date(now).toISOString(),
        expires_at_ms: now + ttlMs
      });
      return true;
    },
    claim(key, meta = {}) {
      const k = normKey(key);
      if (!k) return false;
      inFlight.delete(k);
      uncertain.delete(k);
      if (claimed.has(k)) return false;
      boundMap(claimed);
      claimed.set(k, { ...meta, claimed_at: new Date().toISOString() });
      return true;
    },
    stats() {
      pruneUncertain();
      return {
        total_settled_receipts: claimed.size,
        in_flight_payments: inFlight.size,
        uncertain_settlements: uncertain.size
      };
    }
  };
}
