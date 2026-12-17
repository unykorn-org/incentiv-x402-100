// Dual-signed (ML-DSA-87 + Ed25519, suite sha512-mldsa87-ed25519) x402 receipts for the Settlement Ladder, and their
// verification with the vendored public 402-truth verify-only kit (pq/ at 703f983e). Same receipt format and domain
// strings as the rail-v2 signer adapter (rail-key-v2-kit.mjs). Runs in Node and in Workers (no Buffer).
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { verifyReceipt } from '../vendor/pq-verify/src/index.mjs';

const enc = new TextEncoder();
export const hex = (u) => Array.from(u, (b) => b.toString(16).padStart(2, '0')).join('');
export const unhex = (s) => Uint8Array.from(s.match(/../g) || [], (x) => parseInt(x, 16));
const D = (s) => enc.encode(s + '\0');
const cat = (...p) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
const len32 = (b) => new Uint8Array([(b.length >>> 24) & 255, (b.length >>> 16) & 255, (b.length >>> 8) & 255, b.length & 255]);
export function jcs(v) {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v);
  if (typeof v === 'number') { if (!Number.isSafeInteger(v)) throw new Error('non-integer number'); return String(v); }
  if (Array.isArray(v)) return '[' + v.map(jcs).join(',') + ']';
  return '{' + Object.keys(v).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((k) => JSON.stringify(k) + ':' + jcs(v[k])).join(',') + '}';
}
const isoSeconds = (d) => new Date(d).toISOString().replace(/\.\d+Z$/, 'Z');

const cache = new Map();
export function keysFromSeed(seedHex) {
  if (!/^[0-9a-f]{128}$/i.test(seedHex || '')) throw new Error('receipt seed must be 128 hex (ed25519 seed || ml-dsa-87 xi)');
  const tag = hex(sha512(enc.encode('cache|' + seedHex))).slice(0, 32);
  if (cache.has(tag)) return cache.get(tag);
  const b = unhex(seedHex.toLowerCase());
  const edSeed = b.slice(0, 32), kp = ml_dsa87.keygen(b.slice(32, 64)), edPk = ed25519.getPublicKey(edSeed);
  const k = { edSeed, mlSk: kp.secretKey, ed25519_hex: hex(edPk), mldsa87_hex: hex(kp.publicKey), fingerprint: hex(sha512(cat(D('UNYKORN-V2/KEYFP'), edPk, kp.publicKey))) };
  cache.set(tag, k);
  return k;
}

/** settlement: { protocol, scheme, network, asset, amount, payer, payee, settlementTx|null, requestId, receiptId, resource, settledAt } */
export function signReceipt(s, seedHex) {
  const k = keysFromSeed(seedHex);
  const now = isoSeconds(new Date());
  const header = { v: 2, suite: 'sha512-mldsa87-ed25519', kind: 'attestation', type: 'x402-receipt', created_at: now, signer: k.fingerprint };
  const payload = { protocol: s.protocol, scheme: s.scheme, network: s.network, asset: s.asset, amount: s.amount, payer: s.payer, payee: s.payee,
    settlement_tx: s.settlementTx ?? null, request_id: s.requestId, receipt_id: s.receiptId ?? null, resource_sha512: hex(sha512(enc.encode(s.resource))), settled_at: s.settledAt || now };
  const pd = sha512(cat(D('UNYKORN-V2/ATTEST-PAYLOAD'), enc.encode(jcs(payload))));
  const hj = enc.encode(jcs(header));
  const msg = sha512(cat(D('UNYKORN-V2/ATTEST/X402-RECEIPT'), len32(hj), hj, pd));
  const signatures = [
    { alg: 'ml-dsa-87', key_id: k.fingerprint, sig: hex(ml_dsa87.sign(msg, k.mlSk, { context: enc.encode('UNYKORN-V2') })) },
    { alg: 'ed25519', key_id: k.fingerprint, sig: hex(ed25519.sign(msg, k.edSeed)) },
  ];
  const sj = enc.encode(jcs(signatures));
  const ad = hex(sha512(cat(D('UNYKORN-V2/ATTEST-DIGEST'), len32(hj), hj, pd, len32(sj), sj)));
  return { attestation: jcs({ attestation_digest: ad, header, payload, payload_digest: hex(pd), signatures }), attestation_digest: ad, keys: { ed25519_hex: k.ed25519_hex, mldsa87_hex: k.mldsa87_hex } };
}

/** Verify with the public 402-truth kit. checkSettlement (async facts => bool) given for real testnet settlements. */
export async function verify(attestation, keys, s, checkSettlement) {
  const policy = { facilitatorKeys: keys, maxAgeSeconds: 600,
    expect: { payer: s.payer, payee: s.payee, amount: s.amount, asset: s.asset, network: s.network, requestId: s.requestId, resource: s.resource, settlementTx: s.settlementTx ?? undefined } };
  if (checkSettlement) policy.checkSettlement = checkSettlement; else policy.allowUnchecked = ['settlement'];
  const v = await verifyReceipt(attestation, policy);
  return { verdict: v.ok ? 'PASS' : 'FAIL', reason: v.reason || null, settlement_checked: !!v.settlement_checked, unchecked: v.unchecked || [], kit: '402-truth pq@703f983e' };
}
