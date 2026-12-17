/**
 * Unified ADR-0014 Post-Quantum Payment Receipts (`type: "x402-receipt"`, `suite: "sha512-mldsa87-ed25519"`).
 *
 * Dual-signs every settled x402 payment with FIPS 204 ML-DSA-87 (4627 B sig, 2592 B pubkey, context "UNYKORN-V2")
 * and Ed25519 (64 B sig, 32 B pubkey) over RFC 8785 JCS canonical settlement facts.
 *
 * Wire-compatible across:
 *   - Core Rail (`twin.unykorn.org` & `rail-v2.unykorn.org`)
 *   - Incentiv 100 Suite (`incentiv.genesis402.com` & `incentiv.digitalgiant.xyz`)
 *   - Offline ADR-0014 verifiers (`unydna-v2`, `pq-verify`, `incentiv-genesis402-kit`)
 *
 * Security & fail-safe rules:
 *   - OFF unless `RECEIPT_PQ=on` (or `opts.enabled === true`).
 *   - Reads 64-byte seed (`ed25519_seed (32 B) || mldsa87_xi (32 B)`, 128 hex) from owner-only `RECEIPT_PQ_SEED_FILE`
 *     and verifies exact match against `RECEIPT_PQ_PUBLIC_KEYS_FILE`. Never logs or exposes seed material.
 *   - Refuses world/group-readable seed files and `DEV KEY` labels (unless `RECEIPT_PQ_ALLOW_DEV_KEY=on` in tests).
 *   - `finalize()` NEVER throws and NEVER blocks a settled HTTP 200 delivery: any problem degrades to Ed25519-only
 *     and sets `status().status = "degraded"` loudly in `/health` and `/status.json`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';

export const PQ_SUITE = 'sha512-mldsa87-ed25519';
export const PQ_TYPE = 'x402-receipt';
export const PQ_FIELD = 'receipt_pq';
export const RECEIPT_ID_RE = /^(?:rcpt_[0-9a-f]{32}|g402-[0-9a-f]{16})$/;

const SEED_RE = /^[0-9a-fA-F]{128}$/;
const DEV_KEY_RE = /dev[\s_-]*key/i;
const ML_SIG_LEN = 4627;
const ED_SIG_LEN = 64;
const ML_PK_LEN = 2592;
const ED_PK_LEN = 32;
const FUTURE_SKEW_SECONDS = 60;
const WINDOWS_ALLOWED = Object.freeze([
  'nt authority\\system',
  'builtin\\administrators',
  'owner rights',
  's-1-5-18',
  's-1-5-32-544',
  's-1-3-4'
]);

const enc = new TextEncoder();
const MLDSA_CONTEXT = enc.encode('UNYKORN-V2');
const D = (s) => enc.encode(s + '\0');
const DOM = Object.freeze({
  keyfp: D('UNYKORN-V2/KEYFP'),
  payload: D('UNYKORN-V2/ATTEST-PAYLOAD'),
  digest: D('UNYKORN-V2/ATTEST-DIGEST'),
  receipt: D('UNYKORN-V2/ATTEST/X402-RECEIPT')
});

const hex = (u) => Buffer.from(u).toString('hex');
const unhex = (s) => Uint8Array.from(Buffer.from(s, 'hex'));
const isLowerHex = (s, n) => typeof s === 'string' && s.length === n && /^[0-9a-f]+$/.test(s);
const lcHex = (x) => (typeof x === 'string' && /^0x[0-9a-fA-F]+$/.test(x) ? x.toLowerCase() : x);

function cat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

const len32 = (b) => new Uint8Array([
  (b.length >>> 24) & 255,
  (b.length >>> 16) & 255,
  (b.length >>> 8) & 255,
  b.length & 255
]);

function ctEq(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** RFC 8785 JCS canonical JSON serializer for ADR-0014 records. */
export function jcs(v) {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v);
  if (typeof v === 'number') {
    if (!Number.isSafeInteger(v)) throw new Error('non-integer number in JCS');
    return String(v);
  }
  if (Array.isArray(v)) return '[' + v.map(jcs).join(',') + ']';
  const keys = Object.keys(v).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + jcs(v[k])).join(',') + '}';
}

function isoSeconds(d) {
  const t = new Date(d);
  if (!Number.isFinite(t.getTime())) throw new Error('settled time is not a valid date');
  return t.toISOString().replace(/\.\d+Z$/, 'Z');
}

const isDevLabel = (label) => typeof label === 'string' && DEV_KEY_RE.test(label.trim());

/** Derive Ed25519 + ML-DSA-87 key material and UNYKORN-V2 key fingerprint from a 128-hex seed. */
export function deriveKeysFromSeed(seedHex) {
  if (typeof seedHex !== 'string' || !SEED_RE.test(seedHex)) {
    throw new Error('PQ seed must be 128 hex characters (32B Ed25519 seed || 32B ML-DSA-87 xi)');
  }
  const raw = unhex(seedHex.toLowerCase());
  const edSeed = raw.slice(0, 32);
  const mlXi = raw.slice(32, 64);
  const edPk = ed25519.getPublicKey(edSeed);
  const mlKp = ml_dsa87.keygen(mlXi);
  const fp = hex(sha512(cat(DOM.keyfp, edPk, mlKp.publicKey)));
  return {
    edSeed,
    mlSecretKey: mlKp.secretKey,
    ed25519_hex: hex(edPk),
    mldsa87_hex: hex(mlKp.publicKey),
    key_fingerprint: fp
  };
}

/** Generate a fresh cryptographically random 64-byte facilitator PQ seed and pinned public keyset. */
export function generatePqSeedAndKeys() {
  const seedHex = crypto.randomBytes(64).toString('hex');
  const k = deriveKeysFromSeed(seedHex);
  return {
    seed_hex: seedHex,
    public_keys: {
      type: PQ_TYPE,
      suite: PQ_SUITE,
      key_fingerprint: k.key_fingerprint,
      ed25519_hex: k.ed25519_hex,
      mldsa87_hex: k.mldsa87_hex
    }
  };
}

export function resourceSha512(resourceUrl) {
  if (typeof resourceUrl !== 'string' || !resourceUrl) throw new Error('resourceUrl must be a non-empty string');
  return hex(sha512(enc.encode(resourceUrl)));
}

/** Sign ADR-0014 `x402-receipt` settlement facts with ML-DSA-87 + Ed25519. */
export function signPqReceiptFacts(facts, derivedKeys, { createdAt = new Date() } = {}) {
  const resSha = facts.resourceSha512 || resourceSha512(facts.resource);
  const header = {
    v: 2,
    suite: PQ_SUITE,
    kind: 'attestation',
    type: PQ_TYPE,
    created_at: typeof createdAt === 'string' ? createdAt : isoSeconds(createdAt),
    signer: derivedKeys.key_fingerprint
  };
  const payload = {
    protocol: String(facts.protocol || 'x402/2'),
    scheme: String(facts.scheme),
    network: String(facts.network),
    asset: String(facts.asset).toLowerCase(),
    amount: String(facts.amount),
    payer: String(facts.payer).toLowerCase(),
    payee: String(facts.payee).toLowerCase(),
    settlement_tx: facts.settlementTx ? String(facts.settlementTx).toLowerCase() : null,
    request_id: String(facts.requestId).toLowerCase(),
    receipt_id: facts.receiptId ? String(facts.receiptId) : null,
    resource_sha512: resSha,
    settled_at: typeof facts.settledAt === 'string' ? isoSeconds(facts.settledAt) : isoSeconds(facts.settledAt || createdAt)
  };
  const pd = sha512(cat(DOM.payload, enc.encode(jcs(payload))));
  const hj = enc.encode(jcs(header));
  const msg = sha512(cat(DOM.receipt, len32(hj), hj, pd));
  const signatures = [
    {
      alg: 'ml-dsa-87',
      key_id: derivedKeys.key_fingerprint,
      sig: hex(ml_dsa87.sign(msg, derivedKeys.mlSecretKey, { context: MLDSA_CONTEXT }))
    },
    {
      alg: 'ed25519',
      key_id: derivedKeys.key_fingerprint,
      sig: hex(ed25519.sign(msg, derivedKeys.edSeed))
    }
  ];
  const sj = enc.encode(jcs(signatures));
  const ad = hex(sha512(cat(DOM.digest, len32(hj), hj, pd, len32(sj), sj)));
  const attestation = jcs({
    attestation_digest: ad,
    header,
    payload,
    payload_digest: hex(pd),
    signatures
  });
  return { ok: true, attestation, attestation_digest: ad, facts: payload };
}

/**
 * Offline ADR-0014 `x402-receipt` verifier: checks canonical JSON, SHA-512 digests, key fingerprint binding,
 * BOTH ML-DSA-87 and Ed25519 signatures, clock skew, and required payment expectations.
 */
export function verifyPqReceipt(attestationText, policy = {}) {
  if (typeof attestationText !== 'string' || attestationText.length === 0 || attestationText.length > 32768) {
    return { ok: false, reason: 'invalid attestation text', check: 1 };
  }
  let v;
  try {
    v = JSON.parse(attestationText);
  } catch {
    return { ok: false, reason: 'attestation is not valid JSON', check: 1 };
  }
  let canon;
  try {
    canon = jcs(v);
  } catch {
    return { ok: false, reason: 'attestation cannot be canonicalized', check: 1 };
  }
  if (canon !== attestationText) return { ok: false, reason: 'attestation is not canonical JSON', check: 1 };
  const h = v?.header;
  if (!h || h.v !== 2 || h.suite !== PQ_SUITE || h.kind !== 'attestation' || h.type !== PQ_TYPE || !isLowerHex(h.signer, 128)) {
    return { ok: false, reason: 'invalid attestation header', check: 1 };
  }
  if (!Array.isArray(v.signatures) || v.signatures.length !== 2) {
    return { ok: false, reason: 'expected exactly 2 signatures (ml-dsa-87, ed25519)', check: 1 };
  }
  const [mlEntry, edEntry] = v.signatures;
  if (mlEntry?.alg !== 'ml-dsa-87' || edEntry?.alg !== 'ed25519') {
    return { ok: false, reason: 'signatures not in canonical order', check: 1 };
  }
  if (mlEntry.key_id !== h.signer || edEntry.key_id !== h.signer) {
    return { ok: false, reason: 'signature key_id does not match signer', check: 1 };
  }
  if (!isLowerHex(mlEntry.sig, ML_SIG_LEN * 2) || !isLowerHex(edEntry.sig, ED_SIG_LEN * 2)) {
    return { ok: false, reason: 'signature byte length mismatch', check: 1 };
  }
  const pd = sha512(cat(DOM.payload, enc.encode(jcs(v.payload))));
  if (!isLowerHex(v.payload_digest, 128) || !ctEq(pd, unhex(v.payload_digest))) {
    return { ok: false, reason: 'attestation payload digest mismatch', check: 2 };
  }
  const hj = enc.encode(jcs(h));
  const sj = enc.encode(jcs(v.signatures));
  const ad = sha512(cat(DOM.digest, len32(hj), hj, pd, len32(sj), sj));
  if (!isLowerHex(v.attestation_digest, 128) || !ctEq(ad, unhex(v.attestation_digest))) {
    return { ok: false, reason: 'attestation digest mismatch', check: 2 };
  }
  const fk = policy.facilitatorKeys;
  if (!fk || !isLowerHex(String(fk.ed25519_hex || '').toLowerCase(), ED_PK_LEN * 2) || !isLowerHex(String(fk.mldsa87_hex || '').toLowerCase(), ML_PK_LEN * 2)) {
    return { ok: false, reason: 'signer keys not given or malformed', check: 3 };
  }
  const edPk = unhex(fk.ed25519_hex.toLowerCase());
  const mlPk = unhex(fk.mldsa87_hex.toLowerCase());
  const expectedFp = sha512(cat(DOM.keyfp, edPk, mlPk));
  if (!ctEq(expectedFp, unhex(h.signer))) {
    return { ok: false, reason: 'signer does not match the given keys', check: 3 };
  }
  const msg = sha512(cat(DOM.receipt, len32(hj), hj, pd));
  let mlOk = false;
  try {
    mlOk = ml_dsa87.verify(unhex(mlEntry.sig), msg, mlPk, { context: MLDSA_CONTEXT });
  } catch {
    mlOk = false;
  }
  if (!mlOk) return { ok: false, reason: 'ml-dsa-87 signature invalid', check: 5 };
  let edOk = false;
  try {
    edOk = ed25519.verify(unhex(edEntry.sig), msg, edPk, { zip215: false });
  } catch {
    edOk = false;
  }
  if (!edOk) return { ok: false, reason: 'ed25519 signature invalid', check: 6 };

  const exp = policy.expect || {};
  const reqMap = [
    ['payer', 'payer'],
    ['payee', 'payee'],
    ['amount', 'amount'],
    ['asset', 'asset'],
    ['network', 'network'],
    ['requestId', 'request_id']
  ];
  for (const [ek, pk] of reqMap) {
    if (exp[ek] === undefined || exp[ek] === null) {
      return { ok: false, reason: `receipt expectation missing: ${ek}`, check: 8 };
    }
    if (lcHex(String(exp[ek])) !== v.payload[pk]) {
      return { ok: false, reason: `receipt ${ek} differs`, check: 8 };
    }
  }
  if (exp.settlementTx !== undefined && lcHex(String(exp.settlementTx)) !== v.payload.settlement_tx) {
    return { ok: false, reason: 'receipt settlement transaction differs', check: 8 };
  }
  if (exp.resource !== undefined && resourceSha512(exp.resource) !== v.payload.resource_sha512) {
    return { ok: false, reason: 'receipt resource differs', check: 8 };
  }
  const nowMs = policy.now instanceof Date ? policy.now.getTime() : (policy.now ?? Date.now());
  const createdMs = Date.parse(h.created_at);
  if (!Number.isFinite(nowMs) || !Number.isFinite(createdMs)) {
    return { ok: false, reason: 'invalid timestamp in verification policy', check: 8 };
  }
  if (createdMs - nowMs > FUTURE_SKEW_SECONDS * 1000) {
    return { ok: false, reason: 'receipt is dated in the future', check: 8 };
  }
  const allowed = new Set(policy.allowUnchecked || []);
  if (!allowed.has('settlement')) {
    return { ok: false, reason: 'settlement not checked: pass allowUnchecked: ["settlement"] for offline verification', check: 8 };
  }
  return {
    ok: true,
    reason: null,
    check: null,
    facts: v.payload,
    attestation_digest: v.attestation_digest,
    signer: h.signer,
    unchecked: ['settlement']
  };
}

function parseIcacls(text, file) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  if (!lines[0].startsWith(file + ' ')) throw new Error('icacls output does not start with the file path');
  const entries = [];
  for (let n = 0; n < lines.length; n += 1) {
    const line = (n === 0 ? lines[0].slice(file.length) : lines[n]).trim();
    if (line === '') break;
    const m = /^(.+?):((?:\([^()]*\))+)$/.exec(line);
    if (!m) throw new Error('icacls line malformed');
    entries.push({ principal: m[1], rights: m[2] });
  }
  if (!entries.length) throw new Error('icacls listed no ACL entries');
  return entries;
}

function currentWindowsAccount() {
  const user = os.userInfo().username;
  const domain = process.env.USERDOMAIN;
  return domain ? `${domain}\\${user}` : user;
}

function checkSeedPermissions(file, io) {
  if (io.platform === 'win32') {
    const abs = path.win32.resolve(file);
    const out = (io.execFileSync || execFileSync)('icacls', [abs], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10000,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const entries = parseIcacls(out, abs);
    const me = String((io.currentUser || currentWindowsAccount)() || '').trim().toLowerCase();
    const allowed = new Set([...WINDOWS_ALLOWED, me]);
    const others = entries
      .map((e) => String(e.principal || '').trim())
      .filter((who) => !allowed.has(who.toLowerCase()));
    if (others.length > 0) {
      throw new Error(`RECEIPT_PQ_SEED_FILE is readable by others (ACL grants: ${others.join(', ')})`);
    }
    return 'windows-acl';
  }
  const st = io.statSync(file);
  if ((st.mode & 0o077) !== 0) {
    throw new Error('RECEIPT_PQ_SEED_FILE is readable by others; make it owner-only (chmod 600)');
  }
  return 'posix-mode';
}

function readSeedFile(file, env, io) {
  const text = String(io.readFileSync(file, 'utf8')).trim();
  let seed = null;
  let label = null;
  if (SEED_RE.test(text)) {
    seed = text.toLowerCase();
  } else {
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { parsed = null; }
    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.seed_hex === 'string' && SEED_RE.test(parsed.seed_hex)) seed = parsed.seed_hex.toLowerCase();
      if (typeof parsed.label === 'string') label = parsed.label;
    }
  }
  if (!seed) throw new Error('RECEIPT_PQ_SEED_FILE is not a valid 128-hex seed file');
  if (isDevLabel(label) && env.RECEIPT_PQ_ALLOW_DEV_KEY !== 'on') {
    throw new Error('RECEIPT_PQ_SEED_FILE holds a DEV KEY label');
  }
  return seed;
}

function readPinnedKeysFile(file, env, io) {
  let parsed;
  try {
    parsed = JSON.parse(String(io.readFileSync(file, 'utf8')));
  } catch {
    throw new Error('RECEIPT_PQ_PUBLIC_KEYS_FILE is missing or invalid JSON');
  }
  const ed = String(parsed?.ed25519_hex || '').toLowerCase();
  const ml = String(parsed?.mldsa87_hex || '').toLowerCase();
  if (!isLowerHex(ed, ED_PK_LEN * 2) || !isLowerHex(ml, ML_PK_LEN * 2)) {
    throw new Error('RECEIPT_PQ_PUBLIC_KEYS_FILE requires ed25519_hex (64 hex) and mldsa87_hex (5184 hex)');
  }
  if (isDevLabel(parsed?.label) && env.RECEIPT_PQ_ALLOW_DEV_KEY !== 'on') {
    throw new Error('RECEIPT_PQ_PUBLIC_KEYS_FILE holds a DEV KEY label');
  }
  return { ed25519_hex: ed, mldsa87_hex: ml };
}

/**
 * Bounded in-memory + optional append-only JSONL store for issued `receipt_pq` attestations.
 * Supports multi-process append catch-up when two processes share one JSONL file.
 */
export function createPqReceiptStore(file = process.env.RECEIPT_PQ_STORE || null, opts = {}) {
  const fsImpl = opts.fs || fs;
  const maxEntries = opts.maxEntries || 10000;
  const byId = new Map();
  let offset = 0;
  let partial = '';
  let writes = 0;
  let failures = 0;
  let lastError = null;

  function setBounded(id, row) {
    if (!byId.has(id) && byId.size >= maxEntries) {
      const oldest = byId.keys().next().value;
      if (oldest) byId.delete(oldest);
    }
    byId.set(id, row);
  }

  function catchUp() {
    if (!file) return;
    let st;
    try { st = fsImpl.statSync(file); } catch { return; }
    if (st.size < offset) {
      byId.clear();
      offset = 0;
      partial = '';
    }
    if (st.size === offset) return;
    const fd = fsImpl.openSync(file, 'r');
    try {
      const len = st.size - offset;
      const buf = Buffer.alloc(len);
      fsImpl.readSync(fd, buf, 0, len, offset);
      offset = st.size;
      const lines = (partial + buf.toString('utf8')).split('\n');
      partial = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const r = JSON.parse(line);
          if (r && typeof r.receipt_id === 'string' && typeof r.receipt_pq === 'string') {
            setBounded(r.receipt_id, r);
          }
        } catch { /* skip damaged JSONL line */ }
      }
    } finally {
      fsImpl.closeSync(fd);
    }
  }

  function put(rec) {
    if (!rec || !RECEIPT_ID_RE.test(String(rec.receipt_id))) {
      throw new Error('pq receipt store: invalid receipt_id');
    }
    if (typeof rec.receipt_pq !== 'string' || !rec.receipt_pq.length) {
      throw new Error('pq receipt store: empty attestation');
    }
    const row = {
      receipt_id: rec.receipt_id,
      at: rec.at || new Date().toISOString(),
      network: rec.network || null,
      scheme: rec.scheme || null,
      attestation_digest: rec.attestation_digest || null,
      receipt_pq: rec.receipt_pq
    };
    if (file) {
      try {
        fsImpl.mkdirSync(path.dirname(file), { recursive: true });
        fsImpl.appendFileSync(file, JSON.stringify(row) + '\n', { encoding: 'utf8', mode: 0o644 });
      } catch (e) {
        failures += 1;
        lastError = String(e?.message || e).slice(0, 200);
        throw e;
      }
    }
    setBounded(row.receipt_id, row);
    writes += 1;
    return row;
  }

  function get(id) {
    if (!RECEIPT_ID_RE.test(String(id))) return null;
    if (!byId.has(id)) catchUp();
    return byId.get(id) || null;
  }

  function stats() {
    catchUp();
    return {
      mode: file ? 'jsonl+memory' : 'memory',
      file: file || null,
      records: byId.size,
      writes,
      write_failures: failures,
      last_write_error: lastError
    };
  }

  return { put, get, stats };
}

/**
 * Create a self-contained ADR-0014 post-quantum dual-signing controller for an x402 server.
 */
export function createPqReceiptEngine(opts = {}) {
  const env = opts.env || process.env;
  const io = {
    readFileSync: opts.readFileSync || fs.readFileSync,
    statSync: opts.statSync || fs.statSync,
    platform: opts.platform || process.platform,
    execFileSync: opts.execFileSync || execFileSync,
    currentUser: opts.currentUser || currentWindowsAccount
  };
  const store = opts.store || createPqReceiptStore(opts.storeFile !== undefined ? opts.storeFile : (env.RECEIPT_PQ_STORE || null));
  const clock = opts.now || (() => new Date());

  let derived = null;
  const state = {
    requested: env.RECEIPT_PQ === 'on' || opts.enabled === true,
    enabled: false,
    reason: 'not initialised',
    seedFileCheck: null,
    attached: 0,
    problems: 0,
    stored: 0,
    storeFailures: 0,
    selfVerified: 0,
    selfVerifyFailed: 0,
    lastProblem: null,
    lastProblemAt: null,
    lastAttachedAt: null,
    seq: 0,
    problemSeq: 0,
    attachSeq: 0
  };

  function noteProblem(why) {
    state.lastProblem = String(why).slice(0, 300);
    state.lastProblemAt = new Date().toISOString();
    state.seq += 1;
    state.problemSeq = state.seq;
  }

  if (!state.requested) {
    state.reason = 'RECEIPT_PQ is not "on"';
  } else if (opts.seedHex && SEED_RE.test(opts.seedHex) && env.RECEIPT_PQ_ALLOW_DEV_KEY === 'on') {
    // Ephemeral in-memory test mode (requires explicit RECEIPT_PQ_ALLOW_DEV_KEY=on)
    try {
      derived = deriveKeysFromSeed(opts.seedHex);
      state.seedFileCheck = 'ephemeral-test';
      state.enabled = true;
      state.reason = 'on';
    } catch (e) {
      state.reason = String(e?.message || e);
      noteProblem('init: ' + state.reason);
    }
  } else {
    const seedFile = opts.seedFile || env.RECEIPT_PQ_SEED_FILE;
    const pubFile = opts.publicKeysFile || env.RECEIPT_PQ_PUBLIC_KEYS_FILE;
    if (!seedFile || !pubFile) {
      state.reason = !seedFile ? 'RECEIPT_PQ_SEED_FILE is not set' : 'RECEIPT_PQ_PUBLIC_KEYS_FILE is not set';
      noteProblem('init: ' + state.reason);
    } else {
      try {
        const pinned = readPinnedKeysFile(pubFile, env, io);
        state.seedFileCheck = checkSeedPermissions(seedFile, io);
        const seedHex = readSeedFile(seedFile, env, io);
        const k = deriveKeysFromSeed(seedHex);
        if (k.ed25519_hex !== pinned.ed25519_hex || k.mldsa87_hex !== pinned.mldsa87_hex) {
          throw new Error('RECEIPT_PQ_SEED_FILE derived keys do not match RECEIPT_PQ_PUBLIC_KEYS_FILE');
        }
        derived = k;
        state.enabled = true;
        state.reason = 'on';
      } catch (e) {
        derived = null;
        state.enabled = false;
        state.reason = String(e?.message || e);
        noteProblem('init: ' + state.reason);
      }
    }
  }

  function status() {
    const degraded = state.requested && (!state.enabled || state.problemSeq > state.attachSeq);
    return {
      status: !state.requested ? 'off' : degraded ? 'degraded' : 'ok',
      suite: PQ_SUITE,
      requested: state.requested,
      enabled: state.enabled,
      reason: state.reason,
      seed_file_check: state.seedFileCheck,
      ...(derived ? { key_fingerprint: derived.key_fingerprint } : {}),
      attached: state.attached,
      problems: state.problems,
      stored: state.stored,
      store_failures: state.storeFailures,
      self_verified: state.selfVerified,
      self_verify_failed: state.selfVerifyFailed,
      last_problem: state.lastProblem,
      last_problem_at: state.lastProblemAt,
      last_attached_at: state.lastAttachedAt,
      store: store.stats()
    };
  }

  function keysRoute() {
    if (!derived) {
      return {
        status: 404,
        body: { error: 'pq_receipts_off', message: 'Post-quantum receipts are not enabled on this server.' }
      };
    }
    return {
      status: 200,
      body: {
        type: PQ_TYPE,
        suite: PQ_SUITE,
        ed25519_hex: derived.ed25519_hex,
        mldsa87_hex: derived.mldsa87_hex,
        key_fingerprint: derived.key_fingerprint
      }
    };
  }

  function getStored(receiptId) {
    return store.get(receiptId);
  }

  function finalize(body, ctx, deps = {}) {
    if (!state.enabled || !derived) return body;
    const defer = typeof deps.defer === 'function' ? deps.defer : (fn) => setImmediate(fn);
    const log = typeof deps.log === 'function' ? deps.log : () => {};
    try {
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new Error('paid body is not a JSON object');
      }
      if (Object.prototype.hasOwnProperty.call(body, PQ_FIELD)) {
        throw new Error(`paid body already carries ${PQ_FIELD}`);
      }
      const signed = signPqReceiptFacts({
        protocol: ctx.protocol || 'x402/2',
        scheme: ctx.scheme,
        network: ctx.network,
        asset: ctx.asset,
        amount: ctx.amount,
        payer: ctx.payer,
        payee: ctx.payee,
        settlementTx: ctx.txHash,
        requestId: ctx.requestId,
        receiptId: ctx.receiptId,
        resource: ctx.resourceUrl,
        settledAt: ctx.settledAt || clock()
      }, derived, { createdAt: clock() });

      const out = { ...body, [PQ_FIELD]: signed.attestation };
      state.attached += 1;
      state.lastAttachedAt = new Date().toISOString();
      state.seq += 1;
      state.attachSeq = state.seq;

      if (ctx.receiptId) {
        try {
          store.put({
            receipt_id: ctx.receiptId,
            at: signed.facts.settled_at,
            network: signed.facts.network,
            scheme: signed.facts.scheme,
            attestation_digest: signed.attestation_digest,
            receipt_pq: signed.attestation
          });
          state.stored += 1;
        } catch (storeErr) {
          state.storeFailures += 1;
          noteProblem('store: ' + String(storeErr?.message || storeErr));
          log(`RECEIPT_PQ STORE FAILED receipt=${ctx.receiptId} err=${state.lastProblem}`);
        }
      }

      const pinned = { ed25519_hex: derived.ed25519_hex, mldsa87_hex: derived.mldsa87_hex };
      const att = signed.attestation;
      const f = signed.facts;
      defer(() => {
        const v = verifyPqReceipt(att, {
          facilitatorKeys: pinned,
          expect: {
            payer: f.payer,
            payee: f.payee,
            amount: f.amount,
            asset: f.asset,
            network: f.network,
            requestId: f.request_id,
            settlementTx: f.settlement_tx || undefined
          },
          allowUnchecked: ['settlement'],
          now: clock()
        });
        if (v.ok) {
          state.selfVerified += 1;
        } else {
          state.selfVerifyFailed += 1;
          noteProblem('self-verify: ' + v.reason);
          log(`RECEIPT_PQ SELF-VERIFY FAILED receipt=${ctx.receiptId} reason=${v.reason}`);
        }
      });

      return out;
    } catch (e) {
      state.problems += 1;
      noteProblem(String(e?.message || e));
      log(`RECEIPT_PQ NOT ATTACHED receipt=${ctx?.receiptId || 'unknown'} problem=${state.lastProblem}`);
      return body;
    }
  }

  return { status, keysRoute, getStored, finalize, verify: verifyPqReceipt };
}
