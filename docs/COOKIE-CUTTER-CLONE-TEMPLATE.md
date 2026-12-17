# Cookie-Cutter Agent & Unified Post-Quantum Receipt Clone Standard

This repository serves as the reference cookie-cutter blueprint for cloning hardened, non-custodial **x402 v2 + ERC-8004 + ADR-0014 Post-Quantum (`sha512-mldsa87-ed25519`)** agent services across Incentiv (`eip155:24101`) and EVM settlement lanes.

## 1. Non-Negotiable Architectural Guarantees

Every service cloned from this blueprint inherits five production invariants:

1. **Rails, Not Vaults:** Zero custody, zero pooled balances, and integer-only minor-unit (`BigInt`) settlement math.
2. **Run-Before-Settle (`0.000%` Post-Settlement Handler Failure Rate):**
   - Requests carrying `PAYMENT-SIGNATURE` (or `X-PAYMENT`) first pass local cryptographic verification (`verifyPaymentPayloadLocally`) and replay checks (`409` if already claimed).
   - The endpoint handler executes **before** `settleViaFacilitator` broadcasts the payment.
   - Any `ValidationError` (`400`), `UpstreamError` (`502`), or runtime fault (`500`) returns `charged: false` without broadcasting the buyer's transaction or charging USDC.
3. **Fail-Closed `payTo` Deny-List Guard:** Server startup and the clone CLI both reject Vault/ERC-8004 owner addresses isolated from merchant `payTo` settlement (`VAULT_NON_PAYTO_DENYLIST`) before binding any socket.
4. **Unified ADR-0014 Post-Quantum Dual-Signed Receipts (`sha512-mldsa87-ed25519`):**
   - Every settled HTTP `200` response carries both `signed_receipt` (Ed25519) and `receipt_pq` (RFC 8785 JCS canonical attestation dual-signed with **FIPS 204 ML-DSA-87** + **Ed25519** under domain context `UNYKORN-V2`).
   - Public key discovery at `GET /receipts/pq-keys` (`32 B` Ed25519 + `2592 B` ML-DSA-87 + `SHA-512` `UNYKORN-V2/KEYFP` fingerprint), persistent lookup at `GET /receipts/:id/pq`, and verification at `POST /receipts/pq-verify`.
   - Byte-for-byte compatible with `twin.unykorn.org`, `rail-v2.unykorn.org`, `incentiv.genesis402.com`, `incentiv.digitalgiant.xyz`, and `incentiv-genesis402-kit`.
5. **Runtime Parity Fingerprinting:** `GET /health` and `GET /status.json` publish `build_sha`, `code_fingerprint` (`sha256` + per-file digests), and `receipt_pq` status (`ok` | `degraded` | `off`).

---

## 2. One-Command Agent Clone Workflow

Generate a fresh cloned agent service (and an optional out-of-repo `0600` PQ keypair) in one command:

```bash
npm run clone:agent -- \
  --target /srv/agents/partner-x402-suite \
  --name partner-x402-suite \
  --pay-to 0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9 \
  --origin https://partner.example.org \
  --agent-id 95721 \
  --port 4031 \
  --gen-pq-keys /etc/partner-x402-suite/pq
```

Then install dependencies and start the cloned service:

```bash
cd /srv/agents/partner-x402-suite
npm ci --omit=dev
RECEIPT_PQ=on \
RECEIPT_PQ_SEED_FILE=/etc/partner-x402-suite/pq/receipt-pq-seed.json \
RECEIPT_PQ_PUBLIC_KEYS_FILE=/etc/partner-x402-suite/pq/pq-keys.json \
INCENTIV_PAYTO=0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9 \
PUBLIC_ORIGIN=https://partner.example.org \
PORT=4031 \
npm start
```

---

## 3. Verifying a Cloned Agent

```bash
# 1. Runtime health, code fingerprint, and PQ engine status
curl -fsS http://127.0.0.1:4031/health | jq .

# 2. Pinned ML-DSA-87 (2592 B) + Ed25519 (32 B) keyset
curl -fsS http://127.0.0.1:4031/receipts/pq-keys | jq '{type, suite, key_fingerprint}'

# 3. Unpaid x402 v2 challenge + ERC-8004 seller block
curl -i -X POST http://127.0.0.1:4031/incentiv/chain/network-stats \
  -H 'content-type: application/json' -d '{}'
```
