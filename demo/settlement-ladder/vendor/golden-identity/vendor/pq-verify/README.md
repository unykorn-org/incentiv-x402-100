# pq/: verify-only checker for post-quantum x402 receipts

Checks the **ML-DSA-87 + Ed25519** dual signature (suite `sha512-mldsa87-ed25519`) on a Genesis402 / UnyKorn
x402 receipt, offline, with public keys only.

- **Verify-only.** There is no signing code, no seed handling and no key generation in this folder. It reads public
  keys and checks signatures. It never reads a chain and never makes a network call.
- **Both halves must pass.** A receipt passes only if the ML-DSA-87 signature and the Ed25519 signature both verify
  over the same 64-byte signing message, under the public keys you pin.
- **Public dependencies only:** `@noble/post-quantum` 0.8.0 (ML-DSA-87, FIPS 204), `@noble/curves` 2.0.1 (Ed25519) and
  `@noble/hashes` 2.0.1 (SHA-512), all MIT and pinned. Node 20 or newer.

## The live public key

| | |
|---|---|
| Where the rail publishes it | https://twin.unykorn.org/receipts/pq-keys |
| Suite | `sha512-mldsa87-ed25519` |
| ML-DSA-87 public key | 2,592 bytes (5,184 hex characters) |
| **SHA-256 of the ML-DSA-87 public key** | `6b75b01902f58b924c3a0a774bf6c2728856da4174f98362cd174c8035a5dfe2` |
| Ed25519 public key | `ee773564f52cead2f80f26800b8ce3f33b97ab24aa698fc098be28b7a986e369` |
| Fingerprint of the key pair (SHA-512 over a domain tag, the Ed25519 key and the ML-DSA key) | `61962137da3de04aa814d246770a5cb0867e1f09df18a3c01c8f6d4c4c95f986c092e66a895384819f7a31cfd2fe5e6d9e2f7ec30b79013f51dafd299830c63e` |

A copy of that response, as read on 2026-12-14, is in [`keys/live-twin-pq-keys.2026-12-14.json`](keys/live-twin-pq-keys.2026-12-14.json).
**Do not trust the copy: pin the key yourself.** Fetch the URL, compute the SHA-256 of the ML-DSA key bytes, compare it
with the value above, and save the file you checked:

~~~bash
curl -s https://twin.unykorn.org/receipts/pq-keys -o pq-keys.json
node -e "const j=require('./pq-keys.json');console.log(require('crypto').createHash('sha256').update(Buffer.from(j.mldsa87_hex,'hex')).digest('hex'), Buffer.from(j.mldsa87_hex,'hex').length)"
# expect: 6b75b019...5dfe2  2592
~~~

## Install and test

~~~bash
cd pq
npm ci
npm test
~~~

The tests run the reference implementation's published attestation vectors (see below) and the CLI.

## Verify a receipt

A paid response from the rail carries the receipt as its `receipt_pq` member. A receipt proves **a specific payment
or nothing**, so you must say what you paid: payer, payee, amount (atomic units), asset, network and request id.

~~~bash
node bin/verify-receipt.mjs paid-body.json \
  --expect payer=0x...,payee=0x...,amount=5000,asset=0x...,network=eip155:8453,requestId=0x... \
  --facilitator-keys pq-keys.json
~~~

Exit code 0 is PASS, 1 is FAIL, 2 is a usage error. Add `--json` for one JSON object, `--max-age <seconds>` to refuse
old receipts, `--now <ISO time>` to check as of a time.

A runnable example with the **reference test vectors** (a TEST key, not the live key):

~~~bash
node bin/verify-receipt.mjs test/fixtures/example-paid-body.json \
  --expect payer=0x1111111111111111111111111111111111111111,payee=0x2222222222222222222222222222222222222222,amount=5000000,asset=0x833589fcd6edb6e08f4c7c32d4f71b54bda02913,network=eip155:8453,requestId=0x3333333333333333333333333333333333333333333333333333333333333333 \
  --facilitator-keys test/fixtures/example-test-keys.json --now 2026-12-04T12:00:01Z
# PASS: the facilitator key you pinned signed this receipt, unchanged, for the payment you named.
~~~

From code:

~~~js
import { verifyPaidText } from './src/index.mjs';
const verdict = await verifyPaidText(bodyText, {
  facilitatorKeys: { ed25519_hex, mldsa87_hex },          // the pinned public keys
  expect: { payer, payee, amount, asset, network, requestId },
  allowUnchecked: ['settlement'],
});
// verdict.ok === true only when both signatures verify and the payment facts match
~~~

## What a PASS does not mean

- **Settlement is not checked.** A receipt is the facilitator's signed statement about a payment. Look up the
  settlement transaction on the network yourself (the verdict lists `settlement` as UNCHECKED).
- It proves who signed which statement, not that the statement is true.
- This verifier checks `x402-receipt` attestations only (ADR-0014 of the reference implementation). Other attestation
  types are refused.

## Where this code comes from

- The verification policy (`src/verify-core.mjs`, `src/offline.mjs`) and the CLI are copied from the verify side of
  the UnyKorn kit `kits/x402-pq-receipts` (FTHTrading/unykorn-dna-engine, main 7febf3f), which ran them on a Rust
  WebAssembly build.
- `src/attestation.mjs` is a JavaScript port of the Rust reference's verification path (`crates/unydna-v2/src/attest.rs`,
  rules 1 to 6, `MLDSA87_CONTEXT = "UNYKORN-V2"`) on the public noble libraries, so it builds and runs from this repository alone.
- `test/fixtures/attestation-vectors.json` holds the reference's public attestation vectors (public keys, signed
  attestations and refusals; the vector seeds are not copied). The port passes every valid x402-receipt vector and
  refuses every negative vector; 15 negative vectors are included and each fails with exactly the reference's rule and reason (the
  reference has 46; the rest target other attestation types, which this checker refuses as out of scope).
- ML-DSA-87 verification is also covered by the NIST ACVP vectors that run in the reference repository's CI.

Status: the checker is published and tested against reference vectors. No dual-signed live receipt has been verified with
it yet; see https://twin.unykorn.org/receipts for the current rail state. Not independently audited.

## License

MIT, as the rest of this repository. See [`LICENSE`](LICENSE).
