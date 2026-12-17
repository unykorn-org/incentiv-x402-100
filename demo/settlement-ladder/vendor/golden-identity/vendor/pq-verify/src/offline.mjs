// Parsers and the verdict text shared by the offline CLI (bin/verify-receipt.mjs) and the static verify page
// (verify-page/). No Node import, no network.

import { OPTIONAL_EXPECT_KEYS, REQUIRED_EXPECT } from './verify-core.mjs';

const REQUIRED_KEYS = Object.keys(REQUIRED_EXPECT);
const ALL_KEYS = [...REQUIRED_KEYS, ...OPTIONAL_EXPECT_KEYS];
// A key starts the string or follows a comma, and is followed by `=`. Values may contain commas and `=` (URLs do).
const KEY_AT = new RegExp(`(?:^|,)(${ALL_KEYS.join('|')}|[A-Za-z_][A-Za-z0-9_]*)=`, 'g');

/**
 * `payer=0x..,payee=0x..,amount=1000,asset=0x..,network=eip155:8453,requestId=0x..[,resource=..]` to an object.
 * Throws on an unknown name, a name given twice or an empty value. Does not require any name (see `missingExpect`).
 */
export function parseExpect(text) {
  const s = String(text ?? '').trim();
  const marks = [];
  for (const m of s.matchAll(KEY_AT)) {
    // A name that is not ours inside a value (for example `b=` in a query string) is part of that value.
    if (!ALL_KEYS.includes(m[1]) && marks.length > 0) continue;
    marks.push({ key: m[1], at: m.index, valueAt: m.index + m[0].length });
  }
  if (marks.length === 0 || marks[0].at !== 0) {
    throw new Error('expectations must be name=value pairs separated by commas');
  }
  const out = {};
  marks.forEach((m, i) => {
    if (!ALL_KEYS.includes(m.key)) throw new Error(`unknown expectation: ${m.key}`);
    if (Object.prototype.hasOwnProperty.call(out, m.key)) throw new Error(`expectation named twice: ${m.key}`);
    const value = s.slice(m.valueAt, i + 1 < marks.length ? marks[i + 1].at : s.length);
    if (value === '') throw new Error(`empty value: ${m.key}`);
    out[m.key] = value;
  });
  return out;
}

/** The required payment facts an expectation object does not name, in the kit's order. */
export function missingExpect(expect) {
  return REQUIRED_KEYS.filter((k) => expect?.[k] === undefined || expect?.[k] === null || expect?.[k] === '');
}

/** The inverse of `parseExpect`. */
export function formatExpect(expect) {
  return ALL_KEYS.filter((k) => expect[k] !== undefined).map((k) => `${k}=${expect[k]}`).join(',');
}

/** The facilitator's pinned public keys from a JSON text: `{ ed25519_hex, mldsa87_hex }` (other members ignored). */
export function parseKeys(text) {
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error('facilitator keys file is not JSON');
  }
  if (!j || typeof j !== 'object') throw new Error('facilitator keys must be a JSON object');
  if (typeof j.ed25519_hex !== 'string' || !/^[0-9a-f]{64}$/.test(j.ed25519_hex)) {
    throw new Error('facilitator keys: ed25519_hex must be 64 lowercase hex characters');
  }
  if (typeof j.mldsa87_hex !== 'string' || !/^[0-9a-f]{5184}$/.test(j.mldsa87_hex)) {
    throw new Error('facilitator keys: mldsa87_hex must be 5184 lowercase hex characters (ML-DSA-87 public key)');
  }
  return { ed25519_hex: j.ed25519_hex, mldsa87_hex: j.mldsa87_hex };
}

/** A verdict from the kit as a plain object for display: `{ result, reason, check, unchecked, facts, digest }`. */
export function verdictView(v) {
  if (v.ok) {
    return { result: 'PASS', reason: null, check: null, unchecked: v.unchecked ?? [], facts: v.facts, attestation_digest: v.attestation_digest };
  }
  return { result: 'FAIL', reason: v.reason, check: v.check, unchecked: [], facts: null, attestation_digest: null };
}

const FACT_ORDER = ['protocol', 'scheme', 'network', 'asset', 'amount', 'payer', 'payee', 'request_id', 'settlement_tx', 'receipt_id', 'settled_at', 'resource_sha512'];

/** The verdict as lines of text (the CLI prints them; the page shows them). */
export function verdictLines(view) {
  const lines = [];
  if (view.result === 'PASS') {
    lines.push('PASS: the facilitator key you pinned signed this receipt, unchanged, for the payment you named.');
    for (const item of view.unchecked) {
      if (item === 'settlement') {
        lines.push('UNCHECKED: settlement. This check reads no chain. Look up settlement_tx on the network below yourself;');
        lines.push('           the receipt is the facilitator\'s signed statement that it settled, not proof that it did.');
      } else {
        lines.push(`UNCHECKED: ${item}`);
      }
    }
    lines.push('facts:');
    for (const k of FACT_ORDER) {
      if (view.facts && k in view.facts) lines.push(`  ${k.padEnd(15)} ${view.facts[k] === null ? '(none)' : view.facts[k]}`);
    }
    lines.push(`  ${'digest'.padEnd(15)} ${view.attestation_digest}`);
  } else {
    lines.push('FAIL: this receipt does not prove the payment you named.');
    lines.push(`reason: ${view.reason}`);
    lines.push(`check: ${view.check}`);
  }
  return lines;
}
