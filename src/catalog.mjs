import { endpoints as aa } from './domains/01-aa.mjs';
import { endpoints as pm } from './domains/02-paymaster.mjs';
import { endpoints as gate } from './domains/03-transfergate.mjs';
import { endpoints as agents } from './domains/04-agents.mjs';
import { endpoints as dex } from './domains/05-dex.mjs';
import { endpoints as bridge } from './domains/06-bridge.mjs';
import { endpoints as staking } from './domains/07-staking.mjs';
import { endpoints as chain } from './domains/08-chain.mjs';
import { endpoints as x402 } from './domains/09-x402.mjs';
import { endpoints as ai } from './domains/10-intelligence.mjs';
import { CANONICAL_TOKENS, INCENTIV_CHAIN } from './registry/mainnet.mjs';
import { formatAtomic } from './lib/math.mjs';
import { buildAcceptsForEndpoint } from './lib/x402-gate.mjs';
import { buildSellerBlock } from './lib/erc8004.mjs';

export const ENDPOINTS = Object.freeze([
  ...aa,
  ...pm,
  ...gate,
  ...agents,
  ...dex,
  ...bridge,
  ...staking,
  ...chain,
  ...x402,
  ...ai
]);

if (ENDPOINTS.length !== 100) {
  throw new Error(`Expected exactly 100 endpoints, got ${ENDPOINTS.length}`);
}

export const BY_PATH = new Map();
const seenIds = new Set();
for (const ep of ENDPOINTS) {
  if (seenIds.has(ep.id)) throw new Error(`Duplicate endpoint id: ${ep.id}`);
  if (BY_PATH.has(ep.path)) throw new Error(`Duplicate endpoint path: ${ep.path}`);
  seenIds.add(ep.id);
  BY_PATH.set(ep.path, ep);
}

export function buildWellKnownX402(origin, cfg) {
  const seller = buildSellerBlock(origin, cfg);
  return {
    x402Version: 2,
    network: INCENTIV_CHAIN.network,
    chainId: INCENTIV_CHAIN.id,
    asset: CANONICAL_TOKENS.USDC.address,
    payTo: cfg.payTo,
    facilitator: INCENTIV_CHAIN.facilitatorUrl,
    ...(seller ? { seller } : {}),
    total_endpoints: ENDPOINTS.length,
    services: ENDPOINTS.map((ep) => ({
      id: ep.id,
      domain: ep.domain,
      method: ep.method,
      path: ep.path,
      url: `${origin}${ep.path}`,
      title: ep.title,
      description: ep.description,
      price_usdc: formatAtomic(BigInt(ep.priceAtomic), 6, 6),
      price_atomic: ep.priceAtomic,
      accepts: buildAcceptsForEndpoint(ep, cfg),
      inputSchema: ep.inputSchema,
      exampleInput: ep.exampleInput
    }))
  };
}

export function buildOpenApi(origin, cfg = {}) {
  const paths = {};
  for (const ep of ENDPOINTS) {
    paths[ep.path] = {
      post: {
        operationId: ep.id,
        summary: ep.title,
        description: ep.description,
        tags: [ep.domain],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: ep.inputSchema,
              example: ep.exampleInput
            }
          }
        },
        responses: {
          200: { description: 'Verified result with SHA-256 evidence hash and Ed25519 signed receipt' },
          402: { description: 'x402 v2 payment challenge (eip155:24101 USDC)' },
          409: { description: 'Payment proof already consumed (replay protection)' }
        }
      }
    };
  }
  const seller = buildSellerBlock(origin, cfg);
  return {
    openapi: '3.1.0',
    info: {
      title: 'Incentiv x402 100-Endpoint API Suite',
      version: '1.0.0',
      description: '100 dedicated non-custodial x402 APIs built specifically for Incentiv Mainnet (eip155:24101).'
    },
    servers: [{ url: origin }],
    'x-x402': {
      network: INCENTIV_CHAIN.network,
      discovery: `${origin}/.well-known/x402`,
      well_known_incentiv: `${origin}/.well-known/x402-incentiv`,
      receipts_keys: `${origin}/receipts/keys`
    },
    ...(seller ? { 'x-erc8004': seller } : {}),
    paths
  };
}

export function buildManifest() {
  const domainCounts = {};
  for (const ep of ENDPOINTS) {
    domainCounts[ep.domain] = (domainCounts[ep.domain] || 0) + 1;
  }
  return {
    schema: 'incentiv-x402-100-manifest-v1',
    network: INCENTIV_CHAIN.network,
    chain_id: INCENTIV_CHAIN.id,
    asset: CANONICAL_TOKENS.USDC.address,
    facilitator: INCENTIV_CHAIN.facilitatorUrl,
    total_endpoints: ENDPOINTS.length,
    domains: domainCounts,
    endpoints: ENDPOINTS.map((ep) => ({
      id: ep.id,
      domain: ep.domain,
      method: ep.method,
      path: ep.path,
      title: ep.title,
      description: ep.description,
      price_atomic: ep.priceAtomic,
      price_usdc: formatAtomic(BigInt(ep.priceAtomic), 6, 6),
      tags: ep.tags,
      inputSchema: ep.inputSchema,
      exampleInput: ep.exampleInput
    }))
  };
}
