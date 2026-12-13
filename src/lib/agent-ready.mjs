import { INCENTIV_CHAIN } from '../registry/mainnet.mjs';
import { formatAtomic } from './math.mjs';

const SKILL_NAME = 'incentiv-x402-100';
export const SKILL_PATH = `/.well-known/agent-skills/${SKILL_NAME}/SKILL.md`;
export const API_CATALOG_CONTENT_TYPE = 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"';

export function linkHeader(origin) {
  const o = String(origin).replace(/\/+$/, '');
  return [
    `<${o}/.well-known/api-catalog>; rel="api-catalog"`,
    `<${o}/openapi.json>; rel="service-desc"; type="application/json"`,
    `<${o}/llms.txt>; rel="service-doc"; type="text/plain"`,
    `<${o}/.well-known/agent-card.json>; rel="describedby"; type="application/json"`
  ].join(', ');
}

export function apiCatalog(origin) {
  const o = String(origin).replace(/\/+$/, '');
  return {
    linkset: [{
      anchor: `${o}/`,
      'service-desc': [{ href: `${o}/openapi.json`, type: 'application/json' }],
      'service-doc': [
        { href: `${o}/llms.txt`, type: 'text/plain' },
        { href: `${o}/catalog`, type: 'application/json' }
      ],
      status: [{ href: `${o}/health`, type: 'application/json' }]
    }]
  };
}

export function mcpServerCard(origin, endpoints, cfg = {}) {
  const o = String(origin).replace(/\/+$/, '');
  return {
    $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
    name: 'org.unykorn.incentiv/incentiv-x402-100',
    title: 'Incentiv x402 100-Endpoint API Suite',
    version: '1.0.0',
    description:
      `100 non-custodial pay-per-call tools for Incentiv Mainnet (${INCENTIV_CHAIN.network}): ` +
      'Account Abstraction, Unified Token Paymaster, TransferGate, AgentRegistry, Native DEX, Hyperlane Bridge, ' +
      'CENT Staking, Explorer/Oracles, x402 Bazaar, and Chain Intelligence.',
    websiteUrl: `${o}/catalog`,
    non_custodial: true,
    x402: {
      network: INCENTIV_CHAIN.network,
      facilitator: INCENTIV_CHAIN.facilitatorUrl,
      discovery: `${o}/.well-known/x402`,
      well_known_incentiv: `${o}/.well-known/x402-incentiv`
    },
    tools: endpoints.map((ep) => ({
      name: ep.id,
      title: ep.title,
      description: ep.description,
      endpoint: `${o}${ep.path}`,
      inputSchema: ep.inputSchema
    }))
  };
}

export function agentSkillsIndex(origin) {
  const o = String(origin).replace(/\/+$/, '');
  return {
    version: '0.2.0',
    skills: [{
      name: SKILL_NAME,
      description: 'Call any of 100 Incentiv Mainnet (eip155:24101) x402 v2 endpoints using incentiv-eoa-tx or incentiv-userop.',
      url: `${o}${SKILL_PATH}`
    }]
  };
}

export function agentSkillMd(origin) {
  const o = String(origin).replace(/\/+$/, '');
  return [
    '---',
    `name: ${SKILL_NAME}`,
    `description: Pay-per-call Incentiv Mainnet (eip155:24101) APIs at ${o} over x402 v2 (incentiv-eoa-tx and incentiv-userop).`,
    '---',
    '',
    `# ${SKILL_NAME}`,
    '',
    `1. Discover endpoints at \`${o}/.well-known/x402\` or \`${o}/catalog\`.`,
    '2. POST JSON params to any `/incentiv/<domain>/<action>` route without payment to receive HTTP `402` + `PAYMENT-REQUIRED`.',
    '3. Sign a USDC payment (`incentiv-eoa-tx` or `incentiv-userop`) and retry once with `PAYMENT-SIGNATURE`.',
    '4. Optional: include `X-AGENT-ID` header with your ERC-8004 or Incentiv AgentRegistry identifier.',
    `5. Verify the returned Ed25519 \`signed_receipt\` at \`${o}/receipts/verify\` or inspect keys at \`${o}/receipts/keys\`.`,
    ''
  ].join('\n');
}

export function llmsTxt(origin, endpoints) {
  const o = String(origin).replace(/\/+$/, '');
  const lines = [
    '# Incentiv x402 100-Endpoint API Suite',
    '',
    `Origin: ${o}`,
    `Network: ${INCENTIV_CHAIN.network} (Chain ID ${INCENTIV_CHAIN.id})`,
    `Facilitator: ${INCENTIV_CHAIN.facilitatorUrl}`,
    '',
    '## Discovery & Receipts',
    `- Health: ${o}/health`,
    `- Incentiv Origin Proof: ${o}/.well-known/x402-incentiv`,
    `- x402 Discovery: ${o}/.well-known/x402`,
    `- ERC-8004 Card: ${o}/.well-known/agent-registration.json`,
    `- A2A Agent Card: ${o}/.well-known/agent-card.json`,
    `- API Catalog (RFC 9727): ${o}/.well-known/api-catalog`,
    `- MCP Server Card: ${o}/.well-known/mcp/server-card.json`,
    `- OpenAPI 3.1: ${o}/openapi.json`,
    `- Ed25519 Receipt Keys: ${o}/receipts/keys`,
    '',
    '## 100 Paid Endpoints (POST JSON, USDC on eip155:24101)'
  ];
  for (const ep of endpoints) {
    lines.push(`- \`${ep.path}\` ($${formatAtomic(BigInt(ep.priceAtomic), 6, 6)} USDC) — ${ep.title}`);
  }
  lines.push('');
  return lines.join('\n');
}

export function robotsTxt(origin) {
  const o = String(origin).replace(/\/+$/, '');
  return [
    `# Incentiv x402 100-Endpoint API Suite (${o})`,
    'User-agent: *',
    'Content-Signal: search=yes, ai-input=yes, ai-train=yes',
    'Allow: /',
    '',
    `Sitemap: ${o}/sitemap.xml`,
    ''
  ].join('\n');
}

export function sitemapXml(origin) {
  const o = String(origin).replace(/\/+$/, '');
  const paths = [
    '/', '/health', '/catalog', '/openapi.json', '/llms.txt',
    '/.well-known/x402-incentiv', '/.well-known/x402',
    '/.well-known/agent-registration.json', '/.well-known/agent-card.json',
    '/.well-known/api-catalog', '/.well-known/mcp/server-card.json',
    '/.well-known/agent-skills/index.json', SKILL_PATH, '/receipts/keys'
  ];
  const entries = paths.map((p) => `  <url><loc>${o}${p}</loc></url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`;
}
