# Incentiv × Genesis402 — 100-Endpoint x402 API Suite (`eip155:24101`)

**100 non-custodial, integer-math x402 APIs built specifically for every core system on Incentiv Mainnet (`eip155:24101`).**

---

## 10 Incentiv Systems × 10 Live Endpoints = 100 Services

| # | Domain | Base Path | Count | Live Incentiv Contracts & Systems Wired |
|---|---|---|---|---|
| **1** | Account Abstraction (ERC-4337 v0.7) | `/incentiv/aa/*` | 10 | `AccountFactory`, `AccountBeacon`, `AccountImplementation`, `EntryPoint v0.7`, `bundler.incentiv.io` |
| **2** | Unified Token Paymaster & Gas | `/incentiv/paymaster/*` | 10 | `UnifiedTokenPaymaster`, `MinBaseFeeGovernor`, live `requiredPaymentUsdc`, DEX `CENT/USD` cost comparison |
| **3** | TransferGate Compliance & Escrow | `/incentiv/gate/*` | 10 | `TransferGate` (`checkApproval`, `globalBlacklist`, 7 `ApprovalResult` codes) |
| **4** | Agent Registry & `incentiv-mcp` | `/incentiv/agents/*` | 10 | `AgentRegistry` (`parentOf`, `agentsOf`, EIP-712 link digests, events), `incentiv-mcp` v0.4.0 policy validator/generator |
| **5** | Native DEX, Swaps & Liquidity | `/incentiv/dex/*` | 10 | `SwapRouter`, `QuoterV3`, `DEX Factory`, `PositionManager`, 5 canonical 0.3% pools |
| **6** | Hyperlane Cross-Chain Bridge | `/incentiv/bridge/*` | 10 | `Hyperlane Mailbox` + live `quoteTransferRemote` across Ethereum, Base, Arbitrum, Optimism, BSC, Polygon |
| **7** | CENT Staking & Incentiv+ | `/incentiv/staking/*` | 10 | `StakingRewards`, `StakingRouter`, `WCENT`, `FeeDistributor` |
| **8** | Explorer, Lending & Oracles | `/incentiv/chain/*` | 10 | `BulkBalanceReader`, `ContractRegistry`, Blockscout v2 API, Finant reserves, RedStone ETH/BTC feeds |
| **9** | x402 Protocol & Bazaar Discovery | `/incentiv/x402/*` | 10 | `https://x402.incentiv.io` (`/health`, `/supported`, `/discovery/resources`), `/.well-known/x402-incentiv` linter, SPEC.md s4.3 verifier |
| **10** | Chain Intelligence & Planners | `/incentiv/ai/*` | 10 | Live-grounded portfolio briefs, UserOp debugger, swap/bridge/staking advisors, integration generator, ecosystem snapshot |

---

## Quickstart

```bash
npm install
npm run manifest
npm test
```

### Live Verification Against Incentiv Mainnet (`24101`)

Boots the server in local `freePreview` mode and verifies live read-only endpoints across all 10 Incentiv systems:

```bash
npm run verify:live
```

### Run Paid x402 Mode

```bash
INCENTIV_PAYTO=0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9 \
INCENTIV_USEROP_ENABLED=true \
npm start
```

Free discovery, identity & receipt endpoints:
- `GET /` (RFC 8288 `Link` headers)
- `GET /health`
- `GET /.well-known/x402-incentiv` (Incentiv origin ownership proof)
- `GET /.well-known/x402` (x402 v2 catalog + ERC-8004 `seller` block)
- `GET /.well-known/agent-registration.json` (EIP-8004 `registration-v1`, agent `#95721`, cross-linked to Incentiv `AgentRegistry`)
- `GET /.well-known/agent-card.json` (A2A v1.0 AgentCard exposing all 100 skills)
- `GET /.well-known/api-catalog` (RFC 9727 `application/linkset+json`)
- `GET /.well-known/mcp/server-card.json` (MCP Server Card with 100 tools)
- `GET /.well-known/agent-skills/index.json` & `SKILL.md` (Agent Skills Discovery 0.2.0)
- `GET /openapi.json`, `/catalog`, `/llms.txt`, `/robots.txt`, `/sitemap.xml`
- `GET /receipts/keys`, `GET /receipts/stats`, `POST /receipts/verify` (Ed25519 signed receipts + `409` replay protection)

### Run Audit Gauntlet & Real-Money Proof

```bash
# Offline CI gauntlet (governance, discovery, adversarial x402, Ed25519 receipts, 409 replay)
npm run gauntlet:offline

# Full 100/100 live sweep against Incentiv Mainnet (24101) — generates docs/VERIFICATION-REPORT.md
npm run gauntlet

# Owner-interactive real-money proof call (moves real USDC, verifies balance delta on-chain)
node scripts/live-paid-proof.mjs --url https://twin.unykorn.org/v1/chat/completions --dry-run
```

See [catalog/incentiv-100-manifest.json](catalog/incentiv-100-manifest.json) and [docs/VERIFICATION-REPORT.md](docs/VERIFICATION-REPORT.md).

---

<sub>Non-custodial software infrastructure by UnyKorn LLC. All financial arithmetic uses integer atomic BigInt units with zero floating-point math.</sub>
