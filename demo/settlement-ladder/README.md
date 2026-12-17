# Settlement Ladder (`/watch`)

Served live at **https://incentiv.genesis402.com/watch** by `src/lib/settlement-ladder.mjs` (enabled only when
`PUBLIC_ORIGIN` is `https://incentiv.genesis402.com`, or `SETTLEMENT_LADDER=true`; `SETTLEMENT_LADDER=false` disables it).

Routes (GET only, outside the 100-endpoint catalog): `/watch`, `/api/ladder`, `/api/counter`, `/api/run?rung=N` (SSE), `/api/gold` (SSE).

What it is, honestly labelled:
- Each rung is one real Incentiv x402 endpoint from the live Incentiv Bazaar, ordered by the real on-chain USDC amount it settled (Incentiv mainnet explorer, Dec 12-13 operator test traffic).
- A tap does a **live unpaid 402 probe** of the real endpoint (never pays), then one **SIMULATED** settlement on the rung's lane (hashes start with `simulated:`). Stellar testnet settles for real only when a testnet wallet file is present (not on the origin).
- Each rung gets a dual-signed receipt (ML-DSA-87 + Ed25519) from a **fresh in-memory demo key**, never a rail key, verified with the vendored public 402-truth kit @703f983e.
- Rungs whose payTo is on the Vault non-payTo deny-list (`VAULT_NON_PAYTO_DENYLIST` / `0xFCc1…3cb3`, Vault/ERC-8004 owner wallet isolated from merchant payTo settlement) are **BLOCKED** server-side: never probed, never paid.
- Gold ball: verifies the dry-run golden ERC-8004 PQ identity payload (`minted: false`). Nothing is broadcast.
- Counters are in-memory and reset on restart. No real money moves.

Install: `npm ci --prefix demo/settlement-ladder`. Source build: `/workspace/settlement-ladder` (Dec 14 mobile dry run, 100/100 rungs).
