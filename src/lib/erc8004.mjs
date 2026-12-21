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
 * Pointer to the rail's post-quantum receipt keys: suite, where the keys are published, and the public fingerprint.
 * Read at call time from the same `keysRoute()` that serves GET /receipts/pq-keys, so it cannot disagree with that route
 * and nothing is hardcoded. Only the fingerprint is copied; the public keys stay at keysUrl. Returns null (the card then
 * omits the block) when the engine is missing, the route is not 200, the suite is missing, the fingerprint is not 128 hex
 * characters, or anything throws: an absent block is honest, a wrong one is not.
 */
export function pqReceiptKeys(origin, pq) {
  try {
    const r = pq && typeof pq.keysRoute === 'function' ? pq.keysRoute() : null;
    const b = r && r.status === 200 && r.body && typeof r.body === 'object' ? r.body : null;
    if (!b || typeof b.suite !== 'string' || !b.suite) return null;
    if (typeof b.key_fingerprint !== 'string' || !/^[0-9a-fA-F]{128}$/.test(b.key_fingerprint)) return null;
    return { suite: b.suite, keysUrl: `${origin}/receipts/pq-keys`, keyFingerprint: b.key_fingerprint };
  } catch {
    return null;
  }
}

/**
 * Canonical EIP-8004 `registration-v1` card served at `/.well-known/agent-registration.json`.
 */
export function buildRegistrationCard(origin, cfg = {}, env = process.env, pq = undefined) {
  const o = String(origin || cfg.publicOrigin || 'http://127.0.0.1:4021').replace(/\/+$/, '');
  const id = resolveErc8004Config(env);
  const card = {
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
  // Appended last so every existing key keeps its place and value; omitted when there are no keys.
  const pqk = pqReceiptKeys(o, pq);
  if (pqk) card.pqReceiptKeys = pqk;
  return card;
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
 * Canonical A2A v1.0 Agent Card served at `/.well-known/agent-card.json` advertising all 100 Incentiv skills.
 */
export function buildA2AAgentCard(origin, cfg = {}, endpoints = [], env = process.env) {
  const o = String(origin || cfg.publicOrigin || 'http://127.0.0.1:4021').replace(/\/+$/, '');
  const seller = buildSellerBlock(o, cfg, env);
  return {
    protocolVersion: '1.0',
    name: 'Genesis402 x Incentiv (100-Endpoint x402 Suite)',
    description: '100 non-custodial pay-per-call Incentiv Mainnet (eip155:24101) services over x402 v2.',
    url: o,
    documentationUrl: `${o}/llms.txt`,
    provider: { organization: 'UnyKorn LLC', url: 'https://twin.unykorn.org' },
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
