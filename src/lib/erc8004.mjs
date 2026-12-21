import { CANONICAL_TOKENS, CONTRACTS, INCENTIV_CHAIN } from '../registry/mainnet.mjs';

export const DEFAULT_ERC8004_AGENT_ID = '95721';
export const DEFAULT_ERC8004_REGISTRY = 'eip155:8453:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432';
export const INCENTIV_AGENT_REGISTRY = CONTRACTS.agentRegistryProxy.address;

/**
 * Parse ERC-8004 registration config (canonical decimal agentId + CAIP-10 registry).
 * Never emits malformed or zero-address registrations.
 */
export function resolveErc8004Config(env = process.env) {
  const rawId = env.ERC8004_AGENT_ID !== undefined ? String(env.ERC8004_AGENT_ID).trim() : DEFAULT_ERC8004_AGENT_ID;
  if (!rawId || !/^(0|[1-9]\d{0,29})$/.test(rawId)) return null;
  const reg = String(env.ERC8004_REGISTRY || DEFAULT_ERC8004_REGISTRY).trim();
  const m = /^eip155:(\d{1,10}):(0x[0-9a-fA-F]{40})$/.exec(reg);
  if (!m || /^0x0{40}$/i.test(m[2])) return null;
  return {
    agentId: Number.isSafeInteger(Number(rawId)) ? Number(rawId) : rawId,
    registry: reg,
    chainId: m[1],
    registryAddress: m[2]
  };
}

/**
 * Canonical EIP-8004 `registration-v1` card served at `/.well-known/agent-registration.json`.
 */
export function buildRegistrationCard(origin, cfg = {}, env = process.env) {
  const o = String(origin || cfg.publicOrigin || 'http://127.0.0.1:4021').replace(/\/+$/, '');
  const id = resolveErc8004Config(env);
  return {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name: 'Genesis402 x Incentiv (100-Endpoint x402 Suite)',
    description:
      '100 non-custodial pay-per-call x402 APIs built specifically for Incentiv Mainnet (eip155:24101): ' +
      'ERC-4337 v0.7 Account Abstraction, Unified Token Paymaster, TransferGate compliance, AgentRegistry, ' +
      'Native Uniswap V3 DEX, Hyperlane Bridge, CENT Staking, Explorer/Oracles, x402 Bazaar Auditing, and Chain Intelligence. ' +
      'Every paid response issues an Ed25519-signed receipt.',
    x402Support: true,
    active: true,
    services: [
      { name: 'web', endpoint: `${o}/`, version: '1.0.0' },
      { name: 'A2A', endpoint: `${o}/.well-known/agent-card.json`, version: '1.0' },
      { name: 'MCP', endpoint: `${o}/.well-known/mcp/server-card.json`, version: '2025-11-25' },
      { name: 'x402-discovery', endpoint: `${o}/.well-known/x402`, version: '2' },
      { name: 'incentiv-discovery', endpoint: `${o}/.well-known/x402-incentiv`, version: '1' },
      { name: 'openapi', endpoint: `${o}/openapi.json`, version: '3.1.0' },
      { name: 'receipts', endpoint: `${o}/receipts/keys`, version: '1' }
    ],
    incentiv: {
      network: INCENTIV_CHAIN.network,
      chain_id: INCENTIV_CHAIN.id,
      usdc: CANONICAL_TOKENS.USDC.address,
      payTo: cfg.payTo || null,
      facilitator: INCENTIV_CHAIN.facilitatorUrl,
      agent_registry: INCENTIV_AGENT_REGISTRY
    },
    registrations: id ? [{ agentId: id.agentId, agentRegistry: id.registry }] : [],
    supportedTrust: ['reputation', 'crypto-economic']
  };
}

/**
 * Concise ERC-8004 `seller` block attached to 402 challenges, `/.well-known/x402`, and `/openapi.json`.
 */
export function buildSellerBlock(origin, cfg = {}, env = process.env) {
  const o = String(origin || cfg.publicOrigin || 'http://127.0.0.1:4021').replace(/\/+$/, '');
  const id = resolveErc8004Config(env);
  if (!id) return null;
  return {
    agent: 'genesis402-incentiv-100',
    name: 'Genesis402 x Incentiv',
    agent_id: id.agentId,
    registry: id.registry,
    registry_address: id.registryAddress,
    network: INCENTIV_CHAIN.network,
    payTo: cfg.payTo || null,
    card: `${o}/.well-known/agent-registration.json`,
    receipts_keys: `${o}/receipts/keys`,
    incentiv_agent_registry: INCENTIV_AGENT_REGISTRY
  };
}

/**
 * Canonical A2A v1.0 Agent Card served at `/.well-known/agent-card.json` (and alias `/.well-known/agent.json`)
 * advertising all 100 Incentiv skills.
 */
export function buildA2AAgentCard(origin, cfg = {}, endpoints = [], env = process.env, pqReceipts = null) {
  const o = String(origin || cfg.publicOrigin || 'http://127.0.0.1:4021').replace(/\/+$/, '');
  const seller = buildSellerBlock(o, cfg, env);
  const schemes = cfg.useropEnabled ? ['incentiv-eoa-tx', 'incentiv-userop'] : ['incentiv-eoa-tx'];
  let pqReceiptKeys = null;
  if (pqReceipts && typeof pqReceipts.keysRoute === 'function') {
    try {
      const k = pqReceipts.keysRoute();
      if (k && k.status === 200 && k.body && k.body.suite && /^[0-9a-f]{128}$/i.test(String(k.body.key_fingerprint || ''))) {
        pqReceiptKeys = {
          suite: String(k.body.suite),
          keysUrl: `${o}/receipts/pq-keys`,
          keyFingerprint: String(k.body.key_fingerprint)
        };
      }
    } catch {}
  }
  return {
    protocolVersion: '1.0',
    name: 'Genesis402 x Incentiv (100-Endpoint x402 Suite)',
    description:
      '100 non-custodial pay-per-call Incentiv Mainnet (eip155:24101) services over x402 v2 ' +
      '(incentiv-eoa-tx + incentiv-userop ERC-4337 paymaster) with hybrid Ed25519 + ML-DSA-87 (sha512-mldsa87-ed25519) receipts.',
    url: o,
    documentationUrl: `${o}/llms.txt`,
    provider: { organization: 'UnyKorn LLC', url: 'https://genesis402.com', email: 'support@unykorn.org' },
    payTo: cfg.payTo || null,
    schemes,
    discovery: {
      x402: `${o}/.well-known/x402`,
      x402_incentiv: `${o}/.well-known/x402-incentiv`,
      erc8004: `${o}/.well-known/agent-registration.json`,
      openapi: `${o}/openapi.json`,
      audit: 'https://audit.genesis402.com',
      receipt_keys: `${o}/receipts/keys`,
      receipt_pq_keys: `${o}/receipts/pq-keys`
    },
    capabilities: { streaming: false, pushNotifications: false, stateTransitionHistory: false },
    defaultInputModes: ['application/json'],
    defaultOutputModes: ['application/json'],
    securitySchemes: {
      x402: {
        type: 'http',
        scheme: 'x402',
        description: 'x402 v2 payment on eip155:24101 USDC (incentiv-eoa-tx or incentiv-userop)'
      }
    },
    ...(seller ? { erc8004: seller } : {}),
    ...(pqReceiptKeys ? { pqReceiptKeys } : {}),
    skills: endpoints.map((ep) => ({
      id: ep.id,
      name: ep.title,
      description: ep.description,
      tags: ep.tags,
      endpoint: `${o}${ep.path}`,
      method: ep.method,
      price_atomic: ep.priceAtomic,
      price_usdc: (BigInt(ep.priceAtomic) / 1_000_000n).toString() + '.' + (BigInt(ep.priceAtomic) % 1_000_000n).toString().padStart(6, '0'),
      examples: [JSON.stringify(ep.exampleInput)]
    }))
  };
}
