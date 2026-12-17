# Incentiv Bazaar Discovery & Multi-Domain Deployment Guide

## 1. Architecture & Non-Custodial Key Hygiene

The Incentiv x402 facilitator (`https://x402.incentiv.io`) catalogs routes on Incentiv Bazaar (`https://x402.incentiv.io/discovery/resources`) when:

1. The resource origin serves `GET https://<host>/.well-known/x402-incentiv` with HTTP `200` `application/json`, **zero redirects**, and **zero bot-challenge HTML**:
   ```json
   {
     "network": "eip155:24101",
     "payTo": ["0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9"]
   }
   ```
2. A paid request settles through `https://x402.incentiv.io/settle` carrying both:
   - `extensions.bazaar`: schema-safe HTTP discovery metadata (`checkBazaarSchema` rejects `$ref`, `$id`, `pattern`, `patternProperties`).
   - `extensions["incentiv-listing"]`: an EIP-712 `Listing` signature from the `payTo` address over domain `{ name: "Incentiv Bazaar Listing", version: "1", chainId: 24101 }`.

**Zero private keys on web hosts:**
The web server (`src/server.mjs`) never holds any `payTo` or buyer private key. Instead:
- `src/server.mjs` serves `/.well-known/x402-incentiv`, emits compliant `extensions.bazaar` inside every `402` challenge, and forwards facilitator `EXTENSION-RESPONSES` (`X-Incentiv-Bazaar-Status`).
- The operator runs `scripts/bazaar-register.mjs` from a hardware/sealed-vault workstation to sign the 300-second EIP-712 `Listing` proofs and trigger initial paid settlements.

---

## 2. Multi-Domain Slot Strategy (Bazaar Caps)

Incentiv's facilitator enforces two catalog caps (`CATALOG_LIMITS`):
- **50 listings per `payTo` address**
- **50 listings per registrable domain (`eTLD+1`)**

Recommended layout:
1. **`https://twin.unykorn.org`** (Genesis402 primary rail) — top 50 flagship routes under its domain quota.
2. **`https://incentiv.genesis402.com`** — `incentiv-x402-100` routes 1–50 (`--preset incentiv-100-part1`, 50/50 domain slots).
3. **`https://incentiv.unykorn.ai`** — `incentiv-x402-100` routes 51–100 (`--preset incentiv-100-part2`, 50/50 domain slots), optionally using a dedicated sweepable `payTo` if registering alongside `genesis402.com` in the same catalog.

---

## 3. Deploying `incentiv-x402-100` Behind Cloudflare Tunnel

1. Install service files on the host (`ubuntu`):
   ```bash
   sudo mkdir -p /opt/incentiv-x402-100
   sudo rsync -av --exclude .git . /opt/incentiv-x402-100/
   sudo cp deploy/systemd/incentiv-x402-100.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now incentiv-x402-100.service
   ```
2. Add Cloudflare Tunnel ingress rules pointing `incentiv.genesis402.com` (and optionally `incentiv.unykorn.ai`) to `http://127.0.0.1:4021`.
3. Verify direct origin proof without redirects:
   ```bash
   curl -fsS https://incentiv.genesis402.com/.well-known/x402-incentiv
   curl -fsS https://incentiv.genesis402.com/health
   ```

---

## 4. Bazaar Registration Commands (Dry-Run First, Real-Money Second)

Dry-run verification (zero spend, validates `/.well-known/x402-incentiv`, `402` schemas, and EIP-712 digest calculation):

```bash
node scripts/bazaar-register.mjs --origin https://incentiv.genesis402.com --preset incentiv-100-part1 --dry-run
node scripts/bazaar-register.mjs --origin https://twin.unykorn.org --preset twin-flagship --dry-run
```

Live registration (requires both buyer signer module `INCENTIV_BUYER_SIGNER_MODULE` and merchant `payTo` EIP-712 signer module `INCENTIV_MERCHANT_SIGNER_MODULE`):

```bash
node scripts/bazaar-register.mjs --origin https://incentiv.genesis402.com --preset incentiv-100-part1 --live --max-total-usdc 0.15
```

Verify live listings directly from Incentiv's Bazaar:

```bash
curl -fsS "https://x402.incentiv.io/discovery/resources?payTo=0x8F6DB4e660c37A60dbeDED5D7Bf1716B9468f4b9&limit=100"
```
