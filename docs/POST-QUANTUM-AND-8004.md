# Post-Quantum Receipts (`ML-DSA-87 + Ed25519`) & ERC-8004 Architecture

This suite pairs non-custodial Incentiv (`eip155:24101`) x402 API execution with verifiable post-quantum dual-sign receipts and on-chain / dry-run ERC-8004 agent identities.

## 1. Live Post-Quantum Receipt Rail (`rail-v2.unykorn.org`)

- **Published Keyset Endpoint:** `https://rail-v2.unykorn.org/receipts/pq-keys` (`GET`, HTTP `200`)
- **Suite:** `sha512-mldsa87-ed25519`
- **Key Sizes:** Ed25519 `32` bytes + FIPS 204 ML-DSA-87 `2592` bytes (with SLH-DSA-SHA2-128s seed binding)
- **Incentiv Settlement Gate:** `POST https://rail-v2.unykorn.org/v1/chat/completions` returns HTTP `402` accepting both `incentiv-eoa-tx` and `incentiv-userop` on `eip155:24101` to `0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB`.
- **Indexer Boundary:** `X-Robots-Tag: noindex, nofollow` enforced on `rail-v2.unykorn.org` while `twin.unykorn.org` remains indexable (`index, follow`).

## 2. Quantum-Native ERC-8004 Identity (`FTHTrading/unykorn-8004-quantum-identity`)

- **Merged `main` Commit:** `a57af1d` (`feat/pq-gap-fixes` + `feat/ibm-entropy` merged with pinned `402-truth` verifier `703f983e95b08398a5e29e421f422782ec2f9982`)
- **IBM Quantum Draw Evidence:** Backend `ibm_kingston`, Job ID `dchj0te3bgfs73dm76k0`, `15,600` bits (`156` qubits, `100` shots), mixed via `drand+nist+ibm+os`, offline `g402 verify` `4/4` PASS (`minted: false` until Base gas funding and explicit sign-off).
- **Live ERC-8004 Footprint:** `325` agent identities (`181` on UnyKorn Record Chain `eip155:37332` + `144` on Base `eip155:8453`), Agent `#95721` registered at `https://incentiv.genesis402.com/.well-known/agent-registration.json`.

## 3. Compromised-Address Deny-List & Endpoint Census

- **Compromised Recipient Guard:** `0xFCc1D28Ad797d65CDDb2A7219c5BE6B062653cb3` is permanently deny-listed (`DENIED_OWNERS`) across the ERC-8004 generator, client SDKs, and `/watch` Settlement Ladder (`demo/settlement-ladder/src/denylist.mjs`). Production `twin.unykorn.org` and `incentiv.genesis402.com` both settle to clean dedicated Incentiv merchant `0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9` (`104/104` runnable rungs on `/watch`).
- **Live Mainnet Ecosystem Scale:** `505` deduplicated live mainnet x402 endpoints (`380` Core Rail on `twin.unykorn.org` + `100` Incentiv-native across `incentiv.genesis402.com` / `incentiv.digitalgiant.xyz` + `8` `otownfinder.com` + `7` `stellar.genesis402.com` + `6` `x402.fthtrading.app` + `2` `btc402.genesis402.com` + `1` `digitalgiant.xyz` + `1` `blockchainfraud.org`), excluding `12` Base Sepolia testnet routes.

## 4. Verification Commands

```bash
npm test
npm run gauntlet:offline
npm run preflight
```
