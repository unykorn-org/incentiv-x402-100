// The receipt verification policy, with no Node import: Node (src/index.mjs), the offline CLI
// (bin/verify-receipt.mjs) and the static verify page (verify-page/) all run this one file. The WASM module is
// injected (`dna`: the verify-only build of @unykorn/dna-v2, Node or web entry), so no cryptography is written here.
//
// Rules (ADR-0014 sections 7a, 7b):
// - A receipt proves a SPECIFIC payment or nothing: `expect` must name payer, payee, amount, asset, network, request id.
// - The age check never skips: the clock defaults to the current time, and a clock (`now`, `clock()`) that is not
//   finite milliseconds or a valid Date, or a `maxAgeSeconds` that is not a finite number 0 or more, is refused.
// - Nothing says ok about what it did not check: settlement is unchecked unless a chain check is given, and an
//   unchecked item is refused unless the caller opts out of exactly that item (`allowUnchecked`).

/** The paid-body member that carries the attestation text. */
export const RECEIPT_FIELD = 'receipt_pq';
/** `check` value of a refusal made by this kit's policy (the crate's rules are 1 to 6; 0 is bad input). */
export const KIT_CHECK = 8;
/** Allowed clock difference when a receipt's `created_at` is ahead of now. */
export const FUTURE_SKEW_SECONDS = 60;
/** The payment facts `expect` must name, and the payload field each is compared with. */
export const REQUIRED_EXPECT = Object.freeze({
  payer: 'payer',
  payee: 'payee',
  amount: 'amount',
  asset: 'asset',
  network: 'network',
  requestId: 'request_id',
});
/** Facts `expect` may name as well. */
export const OPTIONAL_EXPECT_KEYS = Object.freeze(['resource', 'settlementTx', 'scheme', 'protocol', 'receiptId']);
const OPTIONAL_EXPECT = Object.freeze({
  settlementTx: ['settlement_tx', 'receipt settlement transaction differs'],
  scheme: ['scheme', 'receipt scheme differs'],
  protocol: ['protocol', 'receipt protocol differs'],
  receiptId: ['receipt_id', 'receipt id differs'],
});
const MISMATCH = {
  payer: 'receipt payer differs',
  payee: 'receipt payee differs',
  amount: 'receipt amount differs',
  asset: 'receipt asset differs',
  network: 'receipt network differs',
  requestId: 'receipt request id differs',
};

export const refuse = (reason, check = KIT_CHECK) => ({ ok: false, reason, check });
/** `0x` hex values have one spelling: lowercase (ADR-0014 section 4.1). Anything else is compared as written. */
export const lc = (x) => (typeof x === 'string' && /^0x[0-9a-fA-F]+$/.test(x) ? x.toLowerCase() : x);

const JSON_WS = new Set([' ', '\t', '\n', '\r']);

/**
 * The member names of a JSON object text's TOP level, in order, each DECODED (`"receipt_pq"` is `receipt_pq`),
 * duplicates kept. Nested objects and string contents are skipped. Exact for any text JSON.parse accepts; for any other
 * text the result does not matter, because JSON.parse refuses it next. A text that is not an object gives [].
 */
export function topLevelMemberNames(text) {
  const s = String(text);
  const n = s.length;
  let i = 0;
  const ws = () => {
    while (i < n && JSON_WS.has(s[i])) i += 1;
  };
  // At a `"`: return the raw string token (quotes included) and move past it.
  const str = () => {
    const start = i;
    i += 1;
    while (i < n && s[i] !== '"') i += s[i] === '\\' ? 2 : 1;
    i += 1;
    return s.slice(start, i);
  };
  // Skip one value: stop at the `,` or `}` that ends it at depth 0.
  const value = () => {
    let depth = 0;
    while (i < n) {
      const c = s[i];
      if (c === '"') {
        str();
        continue;
      }
      if (c === '{' || c === '[') depth += 1;
      else if (c === '}' || c === ']') {
        if (depth === 0) return;
        depth -= 1;
      } else if (c === ',' && depth === 0) return;
      i += 1;
    }
  };
  const names = [];
  ws();
  if (s[i] !== '{') return names;
  i += 1;
  for (;;) {
    ws();
    if (i >= n || s[i] !== '"') return names; // `}` (empty object) or not JSON
    let name;
    try {
      name = JSON.parse(str());
    } catch {
      return names; // a bad string: not JSON, refused by JSON.parse next
    }
    names.push(name);
    ws();
    if (s[i] !== ':') return names;
    i += 1;
    value();
    if (s[i] !== ',') return names;
    i += 1;
  }
}

/**
 * How many TOP-LEVEL `receipt_pq` members a JSON text carries, by decoded name (JSON.parse keeps the last duplicate;
 * other parsers keep the first). A member named `receipt_pq` nested inside the answer's data is not counted.
 */
export function countReceiptMembers(text) {
  return topLevelMemberNames(text).filter((k) => k === RECEIPT_FIELD).length;
}

/** The policy clock as finite milliseconds, or null. A Date is converted; a string, NaN or anything else is not. */
function clockMs(policy) {
  const raw = policy.now ?? (typeof policy.clock === 'function' ? policy.clock() : Date.now());
  const ms = raw instanceof Date ? raw.getTime() : raw;
  return typeof ms === 'number' && Number.isFinite(ms) ? ms : null;
}

/** The attestation text in a parsed paid body, or null. */
export function receiptFromBody(body) {
  const t = body?.[RECEIPT_FIELD];
  return typeof t === 'string' ? t : null;
}

/**
 * The verifier bound to a WASM module. `dna` needs `verifyAttestation(text, keys, type)` and `resourceDigest(str)`.
 * Returns `{ verifyReceipt, verifyPaidText }`.
 */
export function createVerifier(dna) {
  if (!dna || typeof dna.verifyAttestation !== 'function' || typeof dna.resourceDigest !== 'function') {
    throw new Error('createVerifier needs the @unykorn/dna-v2 module');
  }

  /**
   * Verify a receipt against the payment the caller made. See src/index.mjs `verifyReceipt` for the policy fields.
   * Resolves to `{ ok, reason, check, facts, attestation_digest, unchecked, settlement_checked }`.
   */
  async function verifyReceipt(attestation, policy = {}) {
    // The age check never skips: a clock or a maximum age that is not a usable number is refused, not ignored (I-3).
    const now = clockMs(policy);
    if (now === null) return refuse('policy clock is not usable: now / clock() must give finite milliseconds or a valid Date');
    const maxAge = policy.maxAgeSeconds;
    if (maxAge !== undefined && !(typeof maxAge === 'number' && Number.isFinite(maxAge) && maxAge >= 0)) {
      return refuse('policy maxAgeSeconds must be a finite number of seconds, 0 or more');
    }
    const v = dna.verifyAttestation(attestation, policy.facilitatorKeys ?? null, 'x402-receipt');
    if (!v.ok) return v;
    const facts = JSON.parse(typeof attestation === 'string' ? attestation : new TextDecoder().decode(attestation)).payload;
    const e = policy.expect ?? {};
    for (const [k, field] of Object.entries(REQUIRED_EXPECT)) {
      if (e[k] === undefined || e[k] === null) return refuse(`receipt expectation missing: ${k}`);
      if (lc(e[k]) !== facts[field]) return refuse(MISMATCH[k]);
    }
    for (const [k, [field, why]] of Object.entries(OPTIONAL_EXPECT)) {
      if (e[k] !== undefined && lc(e[k]) !== facts[field]) return refuse(why);
    }
    if (e.resource !== undefined && dna.resourceDigest(e.resource).sha512 !== facts.resource_sha512) {
      return refuse('receipt resource differs');
    }
    const created = Date.parse(v.created_at);
    if (!Number.isFinite(created)) return refuse('receipt created_at is not a time');
    if (created - now > FUTURE_SKEW_SECONDS * 1000) return refuse('receipt is dated in the future');
    if (maxAge !== undefined && now - created > maxAge * 1000) return refuse('receipt is older than allowed');

    let settlementChecked = false;
    if (typeof policy.checkSettlement === 'function') {
      let confirmed = false;
      try {
        confirmed = (await policy.checkSettlement(facts)) === true;
      } catch {
        confirmed = false;
      }
      if (!confirmed) return refuse('settlement not confirmed by the chain check');
      settlementChecked = true;
    }
    const unchecked = settlementChecked ? [] : ['settlement'];
    const allowed = new Set(policy.allowUnchecked ?? []);
    if (!settlementChecked && !allowed.has('settlement')) return refuse('settlement not checked: no chain check given');
    return {
      ok: true,
      reason: null,
      check: null,
      facts,
      attestation_digest: v.attestation_digest,
      unchecked,
      settlement_checked: settlementChecked,
    };
  }

  /** Verify the receipt in a paid body given as its raw JSON text (duplicates refused before parsing). */
  async function verifyPaidText(text, policy) {
    // JSON.parse keeps the last duplicate and another parser may keep the first: refuse the ambiguity (m-10). Members
    // are counted at the top level by decoded name, so an escaped spelling counts (I-2) and nested data does not (M-3).
    if (countReceiptMembers(text) > 1) return refuse('paid body carries more than one receipt_pq');
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return refuse('paid response body is not JSON');
    }
    const t = receiptFromBody(body);
    if (t === null) return refuse('paid response carries no post-quantum receipt');
    return verifyReceipt(t, policy);
  }

  return { verifyReceipt, verifyPaidText };
}
