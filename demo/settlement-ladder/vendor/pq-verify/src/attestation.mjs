// Verify-only ADR-0014 attestation checker for the x402-receipt type (suite sha512-mldsa87-ed25519).
//
// This file holds NO signing code and NO seed handling: it only reads public keys and checks signatures.
// It is a JavaScript port of the verification path of the Rust reference (unykorn-dna-engine
// crates/unydna-v2/src/attest.rs, rules 1 to 6) built on the public @noble libraries. The port is tested against the
// reference's own published vectors (test/fixtures/attestation-vectors.json): every valid receipt must pass and every
// negative vector for this type must fail with the same rule and reason as the reference.
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';

const enc = new TextEncoder();
const MAX_BYTES = 32768;
const MAX_DEPTH = 8;
const SUITE = 'sha512-mldsa87-ed25519';
const ML_SIG_LEN = 4627;
const ED_SIG_LEN = 64;
const ML_PK_LEN = 2592;
const ED_PK_LEN = 32;
const MLDSA_CONTEXT = enc.encode('UNYKORN-V2');
const D = (s) => enc.encode(s + '\0');
const DOM = {
  keyfp: D('UNYKORN-V2/KEYFP'),
  payload: D('UNYKORN-V2/ATTEST-PAYLOAD'),
  digest: D('UNYKORN-V2/ATTEST-DIGEST'),
  'x402-receipt': D('UNYKORN-V2/ATTEST/X402-RECEIPT'),
  'erc8004-validation': D('UNYKORN-V2/ATTEST/ERC8004-VALIDATION'),
  'agent-pq-key': D('UNYKORN-V2/ATTEST/AGENT-PQ-KEY'),
  'rail-receipt': D('UNYKORN-V2/ATTEST/RAIL-RECEIPT'),
};
const TYPES = Object.keys(DOM).filter((k) => !['keyfp', 'payload', 'digest'].includes(k));

const R = {
  TOO_LARGE: [1, 'attestation exceeds the maximum size'],
  BOM: [1, 'attestation starts with a byte-order mark'],
  NOT_UTF8: [1, 'attestation is not valid UTF-8'],
  LONE: [1, 'attestation contains a lone surrogate escape'],
  DEEP: [1, 'attestation nesting depth exceeds 8'],
  SCHEMA: [1, 'attestation does not match the schema'],
  CANON: [1, 'attestation is not canonical JSON'],
  VERSION: [1, 'unsupported attestation version'],
  SUITE: [1, 'unsupported attestation suite'],
  NOT_ATT: [1, 'not an attestation'],
  UNKNOWN_TYPE: [1, 'unknown attestation type'],
  UNKNOWN_ALG: [1, 'unknown signature algorithm'],
  DUP: [1, 'duplicate signer'],
  SIG_MISSING: [1, 'signature missing'],
  SIG_ORDER: [1, 'signatures not in canonical order'],
  KEY_ID: [1, 'signature key_id does not match signer'],
  ML_LEN: [1, 'ml-dsa-87 signature must be 4627 bytes'],
  ED_LEN: [1, 'ed25519 signature must be 64 bytes'],
  SHAPE: [1, 'attestation payload does not match its type'],
  FIELD: [1, 'attestation field malformed'],
  AMOUNT: [1, 'amount is not a decimal string'],
  PAYLOAD_DIGEST: [2, 'attestation payload digest mismatch'],
  ATT_DIGEST: [2, 'attestation digest mismatch'],
  KEYS_MISSING: [3, 'signer keys not given'],
  KEYS_MISMATCH: [3, 'signer does not match the given keys'],
  ML_BAD: [5, 'ml-dsa-87 signature invalid'],
  ED_BAD: [6, 'ed25519 signature invalid'],
};
const fail = ([check, reason]) => ({ ok: false, reason, check });

const toHex = (u) => Array.from(u, (b) => b.toString(16).padStart(2, '0')).join('');
const isLowerHex = (s, n) => typeof s === 'string' && s.length === n && /^[0-9a-f]*$/.test(s);
const fromHex = (s) => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));
const cat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
const len32 = (b) => new Uint8Array([(b.length >>> 24) & 255, (b.length >>> 16) & 255, (b.length >>> 8) & 255, b.length & 255]);
const ctEq = (a, b) => {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
};

/** RFC 8785 canonical JSON text (attestations carry only strings, null, objects, arrays and small integers). */
export function jcs(v) {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v);
  if (typeof v === 'number') {
    if (!Number.isSafeInteger(v)) throw new Error('non-integer number');
    return String(v);
  }
  if (Array.isArray(v)) return '[' + v.map(jcs).join(',') + ']';
  const keys = Object.keys(v).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)); // UTF-16 code unit order
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + jcs(v[k])).join(',') + '}';
}

/** Lone-surrogate escape and nesting depth, as the reference scans the raw text. */
function scanText(text) {
  let depth = 0, max = 0, inStr = false, lone = false;
  const hex4 = (i) => (/^[0-9a-fA-F]{4}$/.test(text.slice(i, i + 4)) ? parseInt(text.slice(i, i + 4), 16) : null);
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    if (inStr) {
      if (c === '"') inStr = false;
      else if (c === '\\') {
        if (text[i + 1] === 'u') {
          const cp = hex4(i + 2);
          if (cp !== null) {
            if (cp >= 0xd800 && cp <= 0xdbff) {
              const lo = text[i + 6] === '\\' && text[i + 7] === 'u' ? hex4(i + 8) : null;
              if (lo !== null && lo >= 0xdc00 && lo <= 0xdfff) { i += 12; continue; }
              lone = true;
            } else if (cp >= 0xdc00 && cp <= 0xdfff) lone = true;
            i += 6;
            continue;
          }
        }
        i += 2;
        continue;
      }
    } else if (c === '"') inStr = true;
    else if (c === '{' || c === '[') { depth++; max = Math.max(max, depth); }
    else if (c === '}' || c === ']') depth = Math.max(0, depth - 1);
    i++;
  }
  return [lone, max];
}

const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const exactKeys = (o, keys) => isObj(o) && Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
function validCreatedAt(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?Z$/.exec(s);
  if (!m) return false;
  const [y, mo, d, h, mi, se] = m.slice(1, 7).map(Number);
  const dim = [1, 3, 5, 7, 8, 10, 12].includes(mo) ? 31 : [4, 6, 9, 11].includes(mo) ? 30 : mo === 2 ? (isLeap(y) ? 29 : 28) : 0;
  return dim > 0 && d >= 1 && d <= dim && h <= 23 && mi <= 59 && se <= 59;
}

// ---- x402-receipt payload field rules (attest.rs check_payload) ----
const safe = (s, min, max) => typeof s === 'string' && s.length >= min && s.length <= max && /^[\x21-\x7e]*$/.test(s) && !/["\\]/.test(s);
const oneSpelling = (s) => !s.startsWith('0x') || /^0x[0-9a-f]+$/.test(s);
const safeX = (s, max) => safe(s, 1, max) && oneSpelling(s);
const optSafeX = (v, max) => v === null || safeX(v, max);
const caip2 = (s) => {
  const m = /^([-a-z0-9]{3,8}):([-_a-zA-Z0-9]{1,32})$/.exec(s);
  return !!m && (m[1] !== 'eip155' || (/^[0-9]+$/.test(m[2]) && !m[2].startsWith('0')));
};
const token = (s, extra) => typeof s === 'string' && new RegExp('^[a-z0-9][a-z0-9' + extra + ']{0,31}$').test(s);
const decimal = (s) => /^(0|[1-9][0-9]{0,77})(\.[0-9]{1,36})?$/.test(s);
const X402_SPEC = {
  amount: 's', asset: 's', network: 's', payee: 's', payer: 's', protocol: 's', receipt_id: 'o',
  request_id: 's', resource_sha512: 's', scheme: 's', settled_at: 's', settlement_tx: 'o',
};
function checkX402Payload(p) {
  const keys = Object.keys(X402_SPEC);
  if (!exactKeys(p, keys)) return R.SHAPE;
  for (const k of keys) {
    const ok = X402_SPEC[k] === 's' ? typeof p[k] === 'string' : typeof p[k] === 'string' || p[k] === null;
    if (!ok) return R.SHAPE;
  }
  const checks = [
    [decimal(p.amount), R.AMOUNT],
    [safeX(p.asset, 128), R.FIELD],
    [caip2(p.network), R.FIELD],
    [safeX(p.payee, 128), R.FIELD],
    [safeX(p.payer, 128), R.FIELD],
    [token(p.protocol, './-'), R.FIELD],
    [optSafeX(p.receipt_id, 128), R.FIELD],
    [safeX(p.request_id, 128), R.FIELD],
    [isLowerHex(p.resource_sha512, 128), R.FIELD],
    [token(p.scheme, '_-'), R.FIELD],
    [validCreatedAt(p.settled_at), R.FIELD],
    [optSafeX(p.settlement_tx, 128), R.FIELD],
  ];
  const bad = checks.find(([ok]) => !ok);
  return bad ? bad[1] : null;
}

export const keyFingerprint = (edPk, mlPk) => sha512(cat(DOM.keyfp, edPk, mlPk));

/** SHA-512 of the exact resource string bytes: { sha512: <128 hex> }. */
export function resourceDigest(resource) {
  if (typeof resource !== 'string') return { ok: false, reason: 'resource must be a string', check: 0 };
  return { ok: true, sha512: toHex(sha512(enc.encode(resource))) };
}

function parseKeys(keys) {
  if (!isObj(keys) || !isLowerHex(keys.ed25519_hex, 64) || !isLowerHex(keys.mldsa87_hex, 5184)) return null;
  return { ed: fromHex(keys.ed25519_hex), ml: fromHex(keys.mldsa87_hex) };
}

/**
 * Verify one x402-receipt attestation (its exact canonical text) under the facilitator's pinned public keys
 * { ed25519_hex, mldsa87_hex }. Returns { ok:true, ... } or { ok:false, reason, check } with the reference's rule
 * numbers: 1 shape, 2 digests, 3 signer binding, 5 ML-DSA-87, 6 Ed25519. Both signatures must verify.
 */
export function verifyAttestation(attestation, keys, expectType = 'x402-receipt') {
  let bytes;
  if (typeof attestation === 'string') bytes = enc.encode(attestation);
  else if (attestation instanceof Uint8Array) bytes = attestation;
  else return { ok: false, reason: 'record must be the exact canonical JSON text (a string or a Uint8Array of UTF-8)', check: 0 };
  if (expectType !== 'x402-receipt') return { ok: false, reason: 'this verifier checks x402-receipt attestations only', check: 0 };

  if (bytes.length > MAX_BYTES) return fail(R.TOO_LARGE);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return fail(R.BOM);
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return fail(R.NOT_UTF8);
  }
  const [lone, depth] = scanText(text);
  if (lone) return fail(R.LONE);
  if (depth > MAX_DEPTH) return fail(R.DEEP);
  let v;
  try {
    v = JSON.parse(text);
  } catch {
    return fail(R.SCHEMA);
  }
  if (!isObj(v)) return fail(R.SCHEMA);
  let canon;
  try {
    canon = jcs(v);
  } catch {
    return fail(R.SCHEMA);
  }
  if (canon !== text) return fail(R.CANON);
  const version = isObj(v.header) ? v.header.v : v.header === undefined ? v.v : undefined;
  if (v.header !== undefined && !isObj(v.header)) return fail(R.SCHEMA);
  if (version !== 2) return fail(R.VERSION);
  if (!isObj(v.header)) return fail(R.SCHEMA);
  const h = v.header;
  if (h.suite !== SUITE) return fail(R.SUITE);
  if (h.kind !== 'attestation') return fail(R.NOT_ATT);
  if (!TYPES.includes(h.type)) return fail(R.UNKNOWN_TYPE);
  const headerOk = exactKeys(h, ['created_at', 'kind', 'signer', 'suite', 'type', 'v']) && typeof h.created_at === 'string' && validCreatedAt(h.created_at) && isLowerHex(h.signer, 128);
  const topOk = exactKeys(v, ['attestation_digest', 'header', 'payload', 'payload_digest', 'signatures']) && isLowerHex(v.payload_digest, 128) && isLowerHex(v.attestation_digest, 128) && isObj(v.payload);
  if (!headerOk || !topOk) return fail(R.SCHEMA);
  // signature list (verify.rs check_signatures)
  if (!Array.isArray(v.signatures)) return fail(R.SCHEMA);
  let ml = false, ed = false;
  for (const e of v.signatures) {
    if (!exactKeys(e, ['alg', 'key_id', 'sig'])) return fail(R.SCHEMA);
    if (typeof e.alg !== 'string') return fail(R.SCHEMA);
    if (e.alg === 'ml-dsa-87') { if (ml) return fail(R.DUP); ml = true; }
    else if (e.alg === 'ed25519') { if (ed) return fail(R.DUP); ed = true; }
    else return fail(R.UNKNOWN_ALG);
  }
  if (!(ml && ed)) return fail(R.SIG_MISSING);
  if (v.signatures[0].alg !== 'ml-dsa-87' || v.signatures[1].alg !== 'ed25519') return fail(R.SIG_ORDER);
  for (const e of v.signatures) {
    if (typeof e.key_id !== 'string') return fail(R.SCHEMA);
    if (e.key_id !== h.signer) return fail(R.KEY_ID);
  }
  for (const [e, want, why] of [[v.signatures[0], ML_SIG_LEN, R.ML_LEN], [v.signatures[1], ED_SIG_LEN, R.ED_LEN]]) {
    if (typeof e.sig !== 'string' || e.sig.length % 2 !== 0 || !/^[0-9a-f]*$/.test(e.sig)) return fail(R.SCHEMA);
    if (e.sig.length / 2 !== want) return fail(why);
  }
  if (h.type !== expectType) return { ok: false, reason: 'attestation is not of the expected type', check: 0 };
  const shape = checkX402Payload(v.payload);
  if (shape) return fail(shape);

  // rule 2: digests
  const pd = sha512(cat(DOM.payload, enc.encode(jcs(v.payload))));
  if (!ctEq(pd, fromHex(v.payload_digest))) return fail(R.PAYLOAD_DIGEST);
  const hj = enc.encode(jcs(h));
  const sj = enc.encode(jcs(v.signatures));
  const ad = sha512(cat(DOM.digest, len32(hj), hj, pd, len32(sj), sj));
  if (!ctEq(ad, fromHex(v.attestation_digest))) return fail(R.ATT_DIGEST);

  // rule 3: signer binding to the pinned keys
  if (keys === null || keys === undefined) return fail(R.KEYS_MISSING);
  const k = parseKeys(keys);
  if (!k || k.ed.length !== ED_PK_LEN || k.ml.length !== ML_PK_LEN) return fail(R.KEYS_MISMATCH);
  if (!ctEq(keyFingerprint(k.ed, k.ml), fromHex(h.signer))) return fail(R.KEYS_MISMATCH);

  // rules 5 and 6: both signatures over the 64-byte signing message
  const msg = sha512(cat(DOM[h.type], len32(hj), hj, pd));
  let mlOk = false;
  try {
    mlOk = ml_dsa87.verify(fromHex(v.signatures[0].sig), msg, k.ml, { context: MLDSA_CONTEXT });
  } catch {
    mlOk = false;
  }
  if (!mlOk) return fail(R.ML_BAD);
  let edOk = false;
  try {
    edOk = ed25519.verify(fromHex(v.signatures[1].sig), msg, k.ed, { zip215: false });
  } catch {
    edOk = false;
  }
  if (!edOk) return fail(R.ED_BAD);
  return {
    ok: true,
    reason: null,
    check: null,
    type: h.type,
    signer: h.signer,
    created_at: h.created_at,
    payload_digest: v.payload_digest,
    attestation_digest: v.attestation_digest,
    unchecked: ['settlement'],
  };
}

export default { verifyAttestation, resourceDigest, keyFingerprint };
